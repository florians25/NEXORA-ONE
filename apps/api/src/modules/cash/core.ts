import { add, cashSummary, compare, divide, isZero, negate, type CashSumLine, type CashTaxKey } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { actorName, today } from "../finance/base.ts";
import { post } from "../finance/ledger.ts";
import { finishTransaction, openTse, startTransaction, TseError, type TseContent, type TseInfo, type TseTarget } from "./tse.ts";

// Registrierkasse: Belege, Kassentag und Signatur. Jede Kasse bucht nacheinander: Wer sie ändert, sperrt zuerst ihre Zeile.

export interface Register {
  id: string; code: string; name: string; serial_number: string; mode: "training" | "live"; active: boolean; receipt_footer: string; tse_provider: string; tse_environment: string; tse_ready: boolean;
  tse_id: string | null; tse_client_id: string | null; tse_key: string; tse_secret: string; tse_admin: string; tse_info: Partial<TseInfo>; last_receipt: number; last_shift: number; version: number; tenant_id: string;
}
export interface Shift { id: string; number: number; training: boolean; opened_at: Date; opened_by_name: string; opening_amount: string; closed_at: Date | null }
export type ReceiptKind = "sale" | "invoice_payment" | "void" | "return" | "opening" | "deposit" | "withdrawal" | "difference";
export type Method = "cash" | "card";
export interface ReceiptRow {
  id: string; register_id: string; shift_id: string; number: number | null; kind: ReceiptKind; status: "open" | "finished" | "aborted"; training: boolean; request_hash: string; started_at: Date; finished_at: Date | null; gross: string;
  partner_id: string | null; partner_name: string; invoice_id: string | null; invoice_number: string; tse_state: "none" | "pending" | "signed" | "failed"; tse_revision: number;
}
export interface LineInput { businessCase: string; productId?: string | null; article?: string; name: string; quantity: string; unit?: string; net: string; tax: string; gross: string; /** Nachlass an der Kasse, im Betrag schon abgezogen */ discount?: string; taxRate: string; taxKey: CashTaxKey; /** zurückgegebene Position des Verkaufs */ returns?: number; voucherId?: string | null }

export async function lockRegister(c: Client, id: string, use = true): Promise<Register> {
  const r = (await c.query("SELECT * FROM cash_register WHERE id = $1 FOR UPDATE", [id])).rows[0] as Register | undefined;
  if (!r) throw new AppError(404, "NOT_FOUND");
  if (use && !r.active) throw new AppError(409, "CASH_INACTIVE");
  return r;
}
export const openShift = async (c: Client, registerId: string): Promise<Shift | null> => (await c.query("SELECT * FROM cash_shift WHERE register_id = $1 AND closed_at IS NULL", [registerId])).rows[0] ?? null;
export async function requireShift(c: Client, registerId: string): Promise<Shift> {
  const s = await openShift(c, registerId);
  if (!s) throw new AppError(409, "CASH_SHIFT_CLOSED");
  return s;
}

/** Beleg beginnen; eine Wiederholung liefert den vorhandenen. Die Uhrzeit setzt immer der Server. */
export async function beginReceipt(c: Client, p: Principal, r: Register, s: Shift, id: string, kind: ReceiptKind, reversesId: string | null = null): Promise<ReceiptRow> {
  const back = kind === "return";
  await c.query(
    `INSERT INTO cash_receipt (id, tenant_id, register_id, shift_id, kind, training, operator_id, operator_name, tse_state, reverses_id, returns_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [id, p.tenantId, r.id, s.id, kind, s.training, p.userId, await actorName(c, p), r.tse_ready ? "pending" : "none", back ? null : reversesId, back ? reversesId : null]);
  const row = (await c.query("SELECT * FROM cash_receipt WHERE id = $1 FOR UPDATE", [id])).rows[0] as ReceiptRow | undefined;
  if (!row || row.register_id !== r.id) throw new AppError(409, "OPERATION_REUSED");
  return row;
}

export interface Finish {
  kind: ReceiptKind; hash: string; lines: LineInput[]; payments: { method: Method; amount: string; paymentId?: string | null }[]; tendered?: string | null; partnerId?: string | null; partnerName?: string; invoiceId?: string | null; invoiceNumber?: string; note?: string;
}
/** Schließt einen Beleg ab: Nummer, Positionen und Zahlung in einem Zug. Danach ändert ihn nichts mehr außer der Signatur. */
export async function finishReceipt(c: Client, p: Principal, r: Register, receipt: ReceiptRow, x: Finish): Promise<number> {
  for (const [i, l] of x.lines.entries())
    await c.query(
      `INSERT INTO cash_receipt_line (tenant_id, receipt_id, position, business_case, product_id, article, name, quantity, unit, unit_gross, net, tax, gross, tax_rate, tax_key, returns_position, discount, voucher_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [p.tenantId, receipt.id, i + 1, l.businessCase, l.productId ?? null, l.article ?? "", l.name.slice(0, 255), l.quantity, l.unit ?? "", isZero(l.quantity) ? "0" : divide(l.gross, l.quantity, 5), l.net, l.tax, l.gross, l.taxRate, l.taxKey, l.returns ?? null, x.kind === "sale" ? l.discount ?? "0" : "0", l.voucherId ?? null]);
  for (const m of x.payments) if (!isZero(m.amount)) await c.query("INSERT INTO cash_receipt_payment (tenant_id, receipt_id, method, amount, payment_id) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, receipt.id, m.method, m.amount, m.paymentId ?? null]);
  const number = await nextReceipt(c, r);
  await c.query(
    `UPDATE cash_receipt SET kind = $2, status = 'finished', number = $3, finished_at = now(), request_hash = $4, gross = $5, tendered = $6, partner_id = $7, partner_name = $8, invoice_id = $9, invoice_number = $10, note = $11 WHERE id = $1`,
    [receipt.id, x.kind, number, x.hash, add("0.00", ...x.lines.map((l) => l.gross)), x.tendered ?? null, x.partnerId ?? null, x.partnerName ?? "", x.invoiceId ?? null, x.invoiceNumber ?? "", x.note?.trim() ?? ""]);
  return number;
}
const nextReceipt = async (c: Client, r: Register): Promise<number> => (await c.query("UPDATE cash_register SET last_receipt = last_receipt + 1 WHERE id = $1 RETURNING last_receipt", [r.id])).rows[0].last_receipt as number;
/** Abgebrochene Vorgänge bleiben als Beleg ohne Umsatz stehen (Aufzeichnungspflicht) */
export async function abortReceipt(c: Client, r: Register, id: string) {
  await c.query("UPDATE cash_receipt SET status = 'aborted', number = $2, finished_at = now() WHERE id = $1 AND status = 'open'", [id, await nextReceipt(c, r)]);
}

export interface ShiftData { lines: CashSumLine[]; payments: { method: string; amount: string; kind: string }[] }
export async function shiftData(c: Client, shiftId: string): Promise<ShiftData> {
  return {
    lines: (await c.query(
      `SELECT r.kind, l.business_case AS "businessCase", CASE WHEN l.business_case IN ('Umsatz', 'Anzahlungseinstellung', 'Anzahlungsaufloesung') THEN '' ELSE l.name END AS name, l.tax_key AS "taxKey", l.tax_rate::text AS "taxRate", l.net::text, l.tax::text, l.gross::text
       FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id WHERE r.shift_id = $1 AND r.status = 'finished' ORDER BY r.number, l.position`, [shiftId])).rows,
    payments: (await c.query("SELECT r.kind, m.method, m.amount::text FROM cash_receipt_payment m JOIN cash_receipt r ON r.id = m.receipt_id WHERE r.shift_id = $1 AND r.status = 'finished' ORDER BY r.number", [shiftId])).rows,
  };
}
/** Bargeld, das jetzt in der Lade liegen muss */
export const cashIn = async (c: Client, shiftId: string): Promise<string> => cashSummary([], (await shiftData(c, shiftId)).payments).cash;
export async function assertCash(c: Client, shiftId: string, amount: string) {
  if (compare(await cashIn(c, shiftId), amount) < 0) throw new AppError(409, "CASH_BALANCE");
}

/** Buchung im Journal, wenn die Buchführung eingeschaltet ist. Übungen buchen nie. */
export const journal = (c: Client, p: Principal, r: Register, receiptId: string, number: number, text: string, accounts: [string, string], amount: string, key = "") => post(c, p, {
  day: today(), source: "cash", sourceId: receiptId, sourceKey: key, document: `${r.code}-${number}`, text,
  lines: [{ role: accounts[0], debit: amount, credit: "0" }, { role: accounts[1], debit: "0", credit: amount }] as never,
});

// ── Signatur ──
export const targetOf = (config: Config, r: Register): TseTarget | null => r.tse_ready && r.tse_id && r.tse_client_id
  ? { access: { key: openTse(r.tse_key, r.tenant_id, config), secret: openTse(r.tse_secret, r.tenant_id, config) }, tseId: r.tse_id, clientId: r.tse_client_id } : null;

/** Meldet der TSE den Beginn. Gelingt es nicht, holt der Abschluss den Beginn nach; verkauft wird trotzdem. */
export async function announce(db: Database, config: Config, p: Principal, receiptId: string) {
  const found = await db.asPrincipal(p, async (c) => (await c.query("SELECT x.tse_state, x.tse_revision, row_to_json(r) AS register FROM cash_receipt x JOIN cash_register r ON r.id = x.register_id WHERE x.id = $1", [receiptId])).rows[0]);
  const target = found?.tse_state === "pending" && found.tse_revision === 0 ? targetOf(config, found.register as Register) : null;
  if (!target) return;
  try { await startTransaction(config, target, receiptId); } catch (e) { if (e instanceof TseError) return; throw e; }
  await db.asPrincipal(p, (c) => c.query("UPDATE cash_receipt SET tse_revision = 1 WHERE id = $1 AND tse_state = 'pending' AND tse_revision = 0", [receiptId]));
}

/** Signiert einen abgeschlossenen Beleg außerhalb der Buchung: Fällt die TSE aus, bleibt der Verkauf bestehen, und der Bon weist den Ausfall aus. */
export async function sign(db: Database, config: Config, p: Principal, receiptId: string) {
  const x = await db.asPrincipal(p, async (c) => {
    const row = (await c.query("SELECT x.status, x.training, x.tse_state, x.tse_revision, row_to_json(r) AS register FROM cash_receipt x JOIN cash_register r ON r.id = x.register_id WHERE x.id = $1", [receiptId])).rows[0];
    if (!row || row.status === "open" || row.tse_state !== "pending") return null;
    const vat = (await c.query(`SELECT tax_key AS "taxKey", sum(gross)::text AS amount FROM cash_receipt_line WHERE receipt_id = $1 GROUP BY tax_key ORDER BY tax_key`, [receiptId])).rows as { taxKey: number; amount: string }[];
    const payments = (await c.query("SELECT method, amount::text FROM cash_receipt_payment WHERE receipt_id = $1 ORDER BY method", [receiptId])).rows as TseContent["payments"];
    return { target: targetOf(config, row.register as Register), revision: row.tse_revision as number, content: { type: row.training ? "TRAINING" : row.status === "aborted" ? "ABORT" : "RECEIPT", vat, payments } satisfies TseContent as TseContent };
  });
  if (!x) return;
  try {
    if (!x.target) throw new TseError("Keine TSE angebunden");
    if (x.revision === 0) await startTransaction(config, x.target, receiptId);
    const s = await finishTransaction(config, x.target, receiptId, 2, x.content);
    await db.asPrincipal(p, (c) => c.query(
      `UPDATE cash_receipt SET tse_state = 'signed', tse_revision = 2, tse_number = $2, tse_started_at = $3, tse_finished_at = $4, tse_counter = $5, tse_signature = $6, tse_qr = $7 WHERE id = $1 AND tse_state = 'pending'`,
      [receiptId, s.number, s.startedAt, s.finishedAt, s.counter, s.signature, s.qr]));
  } catch (e) {
    if (!(e instanceof TseError)) throw e;
    await db.asPrincipal(p, (c) => c.query("UPDATE cash_receipt SET tse_state = 'failed', tse_error = $2 WHERE id = $1 AND tse_state = 'pending'", [receiptId, e.message]));
  }
}

// ── Ansicht ──
export async function viewReceipt(c: Client, id: string) {
  const r = (await c.query(
    `SELECT x.id, x.number, x.kind, x.status, x.training, x.started_at AS "startedAt", x.finished_at AS "finishedAt", x.operator_name AS operator, x.gross::text, x.tendered::text, x.partner_id AS "partnerId", x.partner_name AS "partnerName",
       x.invoice_id AS "invoiceId", x.invoice_number AS "invoiceNumber", coalesce(x.reverses_id, x.returns_id) AS "reversesId", o.number AS "reversesNumber", (SELECT v.number FROM cash_receipt v WHERE v.reverses_id = x.id) AS "voidedBy", x.note, coalesce((SELECT b.email FROM business_partner b WHERE b.id = x.partner_id AND NOT b.counter_customer), '') AS email, x.register_id AS "registerId", g.code AS "registerCode",
       g.serial_number AS "registerSerial", s.id AS "shiftId", s.number AS "shiftNumber", json_build_object('state', x.tse_state, 'number', x.tse_number::text, 'startedAt', x.tse_started_at, 'finishedAt', x.tse_finished_at, 'counter', x.tse_counter::text, 'signature', x.tse_signature, 'qr', x.tse_qr,
       'serial', coalesce(g.tse_info ->> 'serial', '')) AS tse
     FROM cash_receipt x JOIN cash_register g ON g.id = x.register_id JOIN cash_shift s ON s.id = x.shift_id LEFT JOIN cash_receipt o ON o.id = coalesce(x.reverses_id, x.returns_id) WHERE x.id = $1`, [id])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  const lines = (await c.query(`SELECT position, business_case AS "businessCase", product_id AS "productId", article, name, quantity::text, unit, unit_gross::text AS "unitGross", net::text, tax::text, gross::text, discount::text, tax_rate::text AS "taxRate", tax_key AS "taxKey",
       CASE WHEN $2 = 'sale' AND l.business_case = 'Umsatz' THEN (l.quantity + coalesce((SELECT sum(b.quantity) FROM cash_receipt_line b JOIN cash_receipt r ON r.id = b.receipt_id WHERE r.returns_id = $1 AND b.returns_position = l.position), 0))::text ELSE '0' END AS left,
       ARRAY(SELECT s.number FROM invoice_item i JOIN billable_item v ON v.id = i.billable_item_id AND v.source_type = 'delivery_item' JOIN delivery_item_serial x ON x.item_id = v.source_id JOIN stock_serial s ON s.id = x.serial_id
         WHERE $2 = 'sale' AND i.invoice_id = $3 AND i.position = l.position AND s.status IN ('delivered', 'installed') ORDER BY s.number) AS serials
     FROM cash_receipt_line l WHERE receipt_id = $1 ORDER BY position`, [id, r.kind, r.invoiceId])).rows;
  const payments = (await c.query("SELECT method, amount::text FROM cash_receipt_payment WHERE receipt_id = $1 ORDER BY method", [id])).rows as { method: Method; amount: string }[];
  const returned = lines.some((l) => r.kind === "sale" && l.businessCase === "Umsatz" && compare(l.left, l.quantity) !== 0), free = r.status === "finished" && r.voidedBy === null;
  const cash = payments.find((m) => m.method === "cash")?.amount;
  const vouchers = (await c.query(`SELECT v.id, l.position, l.business_case = 'MehrzweckgutscheinKauf' AS sold, '… ' || right(v.code, 4) AS hint, l.gross::text AS amount, v.balance::text, v.expires_on::text AS "expiresOn" FROM cash_receipt_line l JOIN cash_voucher v ON v.id = l.voucher_id WHERE l.receipt_id = $1 ORDER BY l.position`, [id])).rows as ReceiptView["vouchers"];
  const shop = (await c.query(
    `SELECT (SELECT json_build_object('title', u.title, 'hint', u.hint, 'amount', u.amount::text) FROM cash_coupon_use u WHERE u.receipt_id = $1) AS coupon, (SELECT count(*)::int FROM cash_coupon_print o JOIN cash_coupon a ON a.id = o.coupon_id AND a.kind = 'coupon' WHERE o.receipt_id = $1) AS coupons,
       (SELECT json_build_object('id', a.id, 'number', a.number, 'status', a.status) FROM cash_pickup a WHERE a.receipt_id = $1) AS pickup, (SELECT json_build_object('id', s.id, 'number', s.number, 'seller', s.created_by_name) FROM cash_slip s WHERE s.receipt_id = $1) AS slip,
       (SELECT d.number FROM invoice i JOIN sales_document d ON d.id = i.reference_id AND i.reference_type = 'order' AND NOT d.from_delivery WHERE i.id = $2) AS "orderNumber"`, [id, r.invoiceId])).rows[0];
  // Was Ware und verkaufte Gutscheine kosten, bevor eingelöste Gutscheine abgehen
  const total = add("0.00", ...lines.filter((l) => l.businessCase !== "MehrzweckgutscheinEinloesung").map((l) => l.gross));
  return { ...r, ...shop, total, vouchers, lines, payments, discount: add("0.00", ...lines.map((l) => l.discount)), change: r.tendered && cash ? add(r.tendered, negate(cash)) : null, voidable: free && !returned && (r.kind === "sale" || r.kind === "invoice_payment"), returnable: free && r.kind === "sale" && lines.some((l) => !isZero(l.left)) } as ReceiptView;
}
export interface ReceiptView {
  id: string; number: number | null; kind: ReceiptKind; status: string; training: boolean; startedAt: Date; finishedAt: Date | null; operator: string; gross: string; /** Nachlass aller Positionen */ discount: string; tendered: string | null; change: string | null; partnerId: string | null; partnerName: string;
  invoiceId: string | null; invoiceNumber: string; reversesId: string | null; reversesNumber: number | null; voidedBy: number | null; note: string; registerId: string; registerCode: string; registerSerial: string; shiftId: string; shiftNumber: number; voidable: boolean; returnable: boolean; email: string;
  tse: { state: string; number: string | null; startedAt: string | null; finishedAt: string | null; counter: string | null; signature: string; qr: string; serial: string };
  lines: { position: number; businessCase: string; productId: string | null; article: string; name: string; quantity: string; unit: string; unitGross: string; net: string; tax: string; gross: string; discount: string; taxRate: string; taxKey: number; left: string; serials: string[] }[];
  payments: { method: Method; amount: string }[];
  /** vor eingelösten Gutscheinen */ total: string; vouchers: { id: string; position: number; /** auf diesem Beleg ausgegeben, sonst eingelöst */ sold: boolean; hint: string; amount: string; balance: string; expiresOn: string }[];
  /** eingelöster Coupon; der Betrag steckt schon im Nachlass der Positionen */ coupon: { title: string; hint: string; amount: string } | null; /** so viele Coupons stehen auf diesem Bon */ coupons: number;
  pickup: { id: string; number: string; status: string } | null; slip: { id: string; number: string; seller: string } | null; /** Kundenauftrag, zu dem Ware oder Anzahlung gehört */ orderNumber: string | null;
}
