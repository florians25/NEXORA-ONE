import { randomInt } from "node:crypto";
import { add, compare, isZero, negate, subtract, voucherExpiry } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { today } from "../finance/base.ts";
import { journal, type LineInput, type Method, type Register } from "./core.ts";

// Mehrzweckgutscheine: Der Verkauf ist nicht steuerbar, Steuer entsteht erst mit der Ware beim Einlösen (§ 3 Abs. 15 UStG).
// Das Guthaben führt die Datenbank aus den Buchungen; die Anwendung schreibt nie selbst einen Stand.

/** 16 Ziffern: für Scanner und Zifferntastatur, zu lang zum Raten und verschieden von jeder GTIN */
const newCode = () => `98${Array.from({ length: 14 }, () => randomInt(10)).join("")}`;
/** Gedruckt in Vierergruppen; Leerzeichen und Striche stören beim Eintippen nicht */
export const voucherCode = (input: string) => { const code = input.replace(/[\s-]/g, ""); return /^98\d{14}$/.test(code) ? code : null; };
export const MASKED = "'… ' || right(v.code, 4)";

export interface Redeemed { id: string; code: string; balance: string; /** hier eingelöst */ amount: string; left: string }
/** Gutscheine in der Reihenfolge der Eingabe bis zum offenen Betrag. Was übrig bleibt, behält der Gutschein. */
export async function planRedemption(c: Client, codes: string[], due: string, training: boolean): Promise<Redeemed[]> {
  const out: Redeemed[] = [], refuse = (i: number, code: string) => validationError([{ field: `vouchers/${i}`, code }]), wanted = codes.map(voucherCode);
  // Gesperrt wird in fester Reihenfolge, damit sich zwei Kassen nicht blockieren
  const rows = new Map((await c.query("SELECT id, code, training, balance::text, blocked, expires_on::text AS expires FROM cash_voucher WHERE code = ANY($1) ORDER BY id FOR UPDATE", [wanted.filter(Boolean)])).rows.map((r) => [r.code as string, r]));
  let rest = due;
  for (const [i, code] of wanted.entries()) {
    const v = code && rows.get(code);
    if (!v || v.training !== training) throw refuse(i, "CASH_VOUCHER_UNKNOWN");
    if (wanted.indexOf(code) !== i) throw refuse(i, "DUPLICATE");
    if (v.blocked) throw refuse(i, "CASH_VOUCHER_BLOCKED");
    if (v.expires < today()) throw refuse(i, "CASH_VOUCHER_EXPIRED");
    if (isZero(v.balance)) throw refuse(i, "CASH_VOUCHER_EMPTY");
    // Ein Gutschein kauft Ware, keinen anderen Gutschein
    if (compare(rest, "0") <= 0) throw refuse(i, "CASH_VOUCHER_UNUSED");
    const amount = compare(v.balance, rest) > 0 ? rest : v.balance as string;
    rest = subtract(rest, amount);
    out.push({ id: v.id, code: v.code, balance: v.balance, amount, left: subtract(v.balance, amount) });
  }
  return out;
}

export async function bookVoucher(c: Client, p: Principal, voucherId: string, receiptId: string, amount: string) {
  await c.query("INSERT INTO cash_voucher_entry (tenant_id, voucher_id, receipt_id, amount) VALUES ($1,$2,$3,$4)", [p.tenantId, voucherId, receiptId, amount]);
}
export async function issueVoucher(c: Client, p: Principal, x: { amount: string; origin: "sale" | "refund"; receiptId: string; training: boolean }): Promise<string> {
  const id = (await c.query("INSERT INTO cash_voucher (tenant_id, code, training, origin, amount, receipt_id, expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, newCode(), x.training, x.origin, x.amount, x.receiptId, voucherExpiry(today())])).rows[0].id as string;
  await bookVoucher(c, p, id, x.receiptId, x.amount);
  return id;
}

const line = (name: string, businessCase: string, voucherId: string | null, amount: string): LineInput => ({ businessCase, name, quantity: "1", net: amount, tax: "0.00", gross: amount, taxRate: "0", taxKey: 5, voucherId });
export const soldLine = (voucherId: string | null, amount: string) => line("Gutschein", "MehrzweckgutscheinKauf", voucherId, amount);
export const redeemedLine = (v: { id: string; amount: string }) => line("Gutschein eingelöst", "MehrzweckgutscheinEinloesung", v.id, negate(v.amount));

/** Verkaufte Gutscheine im Journal: Geld gegen die Verbindlichkeit */
export async function postVoucherSale(c: Client, p: Principal, r: Register, receiptId: string, number: number, parts: { method: Method; amount: string }[], back = false) {
  for (const m of parts) {
    if (isZero(m.amount)) continue;
    const money = m.method === "cash" ? "cash" : "transit";
    await journal(c, p, r, receiptId, number, back ? "Gutschein zurückgenommen" : "Gutschein verkauft", back ? ["voucher", money] : [money, "voucher"], m.amount, `voucher/${m.method}`);
  }
}

// ── Ansicht ──
const VOUCHER = `SELECT v.id, ${MASKED} AS hint, v.training, v.origin, v.amount::text, v.balance::text, v.expires_on::text AS "expiresOn", v.blocked, v.note, v.version, v.created_at AS "createdAt", g.code || '-' || r.number AS receipt, v.receipt_id AS "receiptId",
  CASE WHEN v.blocked THEN 'blocked' WHEN v.balance = 0 THEN 'empty' WHEN v.expires_on < (now() AT TIME ZONE 'Europe/Berlin')::date THEN 'expired' ELSE 'active' END AS status
  FROM cash_voucher v JOIN cash_receipt r ON r.id = v.receipt_id JOIN cash_register g ON g.id = r.register_id`;
export interface VoucherView { id: string; hint: string; training: boolean; origin: string; amount: string; balance: string; expiresOn: string; blocked: boolean; note: string; version: number; createdAt: Date; receipt: string; receiptId: string; status: string; entries: { receiptId: string; receipt: string; kind: string; at: Date; amount: string; operator: string }[] }
export async function viewVoucher(c: Client, where: { id: string } | { code: string }): Promise<VoucherView> {
  const v = "id" in where ? (await c.query(`${VOUCHER} WHERE v.id = $1`, [where.id])).rows[0] : (await c.query(`${VOUCHER} WHERE v.code = $1`, [voucherCode(where.code)])).rows[0];
  if (!v) throw new AppError(404, "CASH_VOUCHER_UNKNOWN");
  const entries = (await c.query(`SELECT e.receipt_id AS "receiptId", g.code || '-' || r.number AS receipt, r.kind, e.created_at AS at, e.amount::text, r.operator_name AS operator FROM cash_voucher_entry e JOIN cash_receipt r ON r.id = e.receipt_id JOIN cash_register g ON g.id = r.register_id WHERE e.voucher_id = $1 ORDER BY e.created_at, e.id`, [v.id])).rows;
  return { ...v, entries };
}
/** Den ganzen Code sieht nur, wer den Gutschein in der Hand hält oder druckt; die Liste zeigt die letzten vier Ziffern. */
export async function listVouchers(c: Client, q: string, page: string): Promise<VoucherView[]> {
  return (await c.query(`${VOUCHER} WHERE ($1 = '' OR right(v.code, 4) = $1 OR v.code = $2 OR g.code || '-' || r.number = upper($1) OR v.note ILIKE $3) ORDER BY v.created_at DESC, v.id ${page}`, [q, voucherCode(q), `%${q.replace(/[\\%_]/g, "\\$&")}%`])).rows;
}
/** Ausstehende Gutscheine: was der Betrieb noch schuldet */
export const openVouchers = async (c: Client, training: boolean) => (await c.query("SELECT count(*)::int AS count, coalesce(sum(balance), 0)::text AS balance FROM cash_voucher WHERE training = $1 AND balance > 0 AND expires_on >= (now() AT TIME ZONE 'Europe/Berlin')::date", [training])).rows[0] as { count: number; balance: string };
export const total = (rows: readonly { amount: string }[]) => add("0.00", ...rows.map((r) => r.amount));
