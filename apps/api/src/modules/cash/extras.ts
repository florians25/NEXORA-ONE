import { add, compare, divide, germanNumber, isEmail, isZero, negate } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { hashPassword, verifyPassword } from "../../crypto.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { assertDeliverable } from "../communication/bounce.ts";
import { effectiveMode, loadSettings, queueMail } from "../communication/mail.ts";
import { loadIssuer } from "../letterhead.ts";
import { viewReceipt } from "./core.ts";
import { bonPdf, receiptBon } from "./print.ts";
import { openVouchers } from "./vouchers.ts";

// Bon per E-Mail, Auswertung und die PIN zum schnellen Entsperren

export async function mailReceipt(db: Database, config: Config, p: Principal, receiptId: string, m: { operationId: string; recipient: string; confirmUndeliverable?: boolean }): Promise<{ status: string; recipient: string }> {
  return db.asPrincipal(p, async (c) => {
    const settings = await loadSettings(c), recipient = m.recipient.trim().toLowerCase(), eventKey = `cash_receipt:${receiptId}:${m.operationId}`;
    const r = await viewReceipt(c, receiptId);
    if (r.status !== "finished") throw new AppError(409, "CASH_RECEIPT_OPEN");
    if (effectiveMode(settings, config) === "off") throw new AppError(409, "MAIL_OFF");
    if (!isEmail(recipient)) throw validationError([{ field: "recipient", code: "INVALID_EMAIL" }]);
    const queued = async () => (await c.query("SELECT id, status, recipient FROM mail_outbound WHERE event_key = $1", [eventKey])).rows[0];
    const before = await queued();
    if (before) return { status: before.status, recipient: before.recipient };
    await assertDeliverable(c, recipient, m.confirmUndeliverable);
    const bon = await receiptBon(c, p, r), file = await bonPdf(bon), number = `${r.registerCode}-${r.number}`;
    await queueMail(c, settings, config, {
      template: "cash_receipt_sent", eventKey, recipient: { address: recipient, name: r.partnerName, language: null }, ...(r.partnerId ? { partnerId: r.partnerId } : {}),
      values: { "company.name": (await loadIssuer(c, p)).name, "document.number": number, "receipt.total": `${germanNumber(r.gross, 2)} €` },
    });
    const mail = await queued();
    await c.query("INSERT INTO cash_receipt_mail (tenant_id, receipt_id, mail_id, name, file) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, r.id, mail.id, `${bon.title}.pdf`, file]);
    return { status: mail.status as string, recipient };
  });
}

/** Umsätze eines Zeitraums. Rückgaben und Stornos zählen negativ; eine Kasse im Übungsbetrieb zeigt ihre Übungen. */
export async function cashReport(c: Client, registerId: string, from: string, to: string) {
  const register = (await c.query("SELECT mode FROM cash_register WHERE id = $1", [registerId])).rows[0];
  if (!register) throw new AppError(404, "NOT_FOUND");
  const list = async (sql: string) => (await c.query(
    `WITH r AS (SELECT x.*, (x.finished_at AT TIME ZONE 'Europe/Berlin') AS local FROM cash_receipt x WHERE x.register_id = $1 AND x.training = $4 AND x.status = 'finished' AND x.kind IN ('sale', 'void', 'return')
         AND EXISTS (SELECT 1 FROM cash_receipt_line u WHERE u.receipt_id = x.id AND u.business_case IN ('Umsatz', 'Anzahlungseinstellung', 'Anzahlungsaufloesung'))
         AND x.finished_at >= $2::date::timestamp AT TIME ZONE 'Europe/Berlin' AND x.finished_at < ($3::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin'),
       l AS (SELECT l.*, r.kind, r.local, r.operator_name FROM cash_receipt_line l JOIN r ON r.id = l.receipt_id WHERE l.business_case IN ('Umsatz', 'Anzahlungseinstellung', 'Anzahlungsaufloesung')) ${sql}`, [registerId, from, to, register.mode === "training"])).rows;
  const [sums] = await list("SELECT coalesce(sum(gross), 0)::numeric(14,2)::text AS revenue, coalesce(sum(net), 0)::numeric(14,2)::text AS net, coalesce(sum(gross) FILTER (WHERE kind <> 'sale'), 0)::numeric(14,2)::text AS back, count(DISTINCT receipt_id) FILTER (WHERE kind = 'sale')::int AS sales FROM l");
  const paid = await list("SELECT m.method, sum(m.amount)::text AS amount FROM cash_receipt_payment m JOIN r ON r.id = m.receipt_id GROUP BY m.method"), by = (method: string) => add("0.00", paid.find((x) => x.method === method)?.amount ?? "0");
  const sold = add(sums.revenue, negate(sums.back));
  return {
    revenue: sums.revenue as string, net: sums.net as string, sales: sums.sales as number, average: sums.sales && compare(sold, "0") > 0 ? divide(sold, String(sums.sales), 2) : "0.00", cash: by("cash"), card: by("card"), returns: isZero(sums.back) ? "0.00" : negate(sums.back),
    hours: await list("SELECT extract(hour FROM local)::int AS hour, sum(gross)::text AS gross, count(DISTINCT receipt_id) FILTER (WHERE kind = 'sale')::int AS sales FROM l GROUP BY 1 ORDER BY 1"),
    days: await list("SELECT local::date::text AS day, sum(gross)::text AS gross, count(DISTINCT receipt_id) FILTER (WHERE kind = 'sale')::int AS sales FROM l GROUP BY 1 ORDER BY 1"),
    groups: await list("SELECT coalesce(g.name, '') AS name, sum(l.gross)::text AS gross FROM l LEFT JOIN product p ON p.id = l.product_id LEFT JOIN product_group g ON g.id = p.group_id GROUP BY 1 ORDER BY sum(l.gross) DESC, 1"),
    operators: await list("SELECT operator_name AS name, sum(gross)::text AS gross, count(DISTINCT receipt_id) FILTER (WHERE kind = 'sale')::int AS sales FROM l GROUP BY 1 ORDER BY sum(gross) DESC, 1"),
    sellers: await list("SELECT s.created_by_name AS name, sum(l.gross)::text AS gross, count(DISTINCT l.receipt_id)::int AS sales FROM l JOIN cash_slip s ON s.receipt_id = l.receipt_id GROUP BY 1 ORDER BY sum(l.gross) DESC, 1"),
    vouchers: await openVouchers(c, register.mode === "training"),
    products: await list("SELECT article AS number, name, sum(quantity)::text AS quantity, unit, sum(gross)::text AS gross FROM l GROUP BY 1, 2, 4 HAVING sum(quantity) <> 0 OR sum(gross) <> 0 ORDER BY sum(gross) DESC, 2 LIMIT 15"),
  };
}

// ── PIN ──
const TRIES = 5;
const weak = (pin: string) => { const steps = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]))); return steps.size === 1 && [0, 1, -1].includes([...steps][0]!); };
export async function setPin(db: Database, p: Principal, pin: string | null) {
  if (pin !== null && weak(pin)) throw new AppError(422, "CASH_PIN_WEAK");
  const hash = pin === null ? null : await hashPassword(pin);
  await db.asPrincipal(p, (c) => (hash === null ? c.query("DELETE FROM cash_pin WHERE user_id = $1", [p.userId])
    : c.query("INSERT INTO cash_pin (tenant_id, user_id, pin_hash) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET pin_hash = excluded.pin_hash, failed = 0", [p.tenantId, p.userId, hash])));
}
export const hasPin = async (db: Database, p: Principal): Promise<boolean> => (await db.asPrincipal(p, (c) => c.query("SELECT 1 FROM cash_pin WHERE user_id = $1 AND failed < $2", [p.userId, TRIES]))).rowCount === 1;
/** Prüft die PIN. Jeder Versuch zählt schon vor der Prüfung, damit gleichzeitige Versuche die Grenze nicht umgehen. `blocked` heißt: Das Gerät muss sich neu anmelden. */
export async function checkPin(db: Database, p: Principal, pin: string): Promise<"ok" | "wrong" | "blocked"> {
  const row = await db.asPrincipal(p, async (c) => {
    const known = (await c.query("SELECT pin_hash, failed FROM cash_pin WHERE user_id = $1 FOR UPDATE", [p.userId])).rows[0] as { pin_hash: string; failed: number } | undefined;
    if (!known) throw new AppError(409, "CASH_PIN_MISSING");
    if (known.failed < TRIES) await c.query("UPDATE cash_pin SET failed = failed + 1 WHERE user_id = $1", [p.userId]);
    return known;
  });
  if (row.failed >= TRIES) return "blocked";
  if (!(await verifyPassword(pin, row.pin_hash))) return row.failed + 1 >= TRIES ? "blocked" : "wrong";
  await db.asPrincipal(p, (c) => c.query("UPDATE cash_pin SET failed = 0 WHERE user_id = $1", [p.userId]));
  return "ok";
}
