import { randomInt } from "node:crypto";
import { addDays, compare, germanNumber, isZero } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { actorName, today } from "../finance/base.ts";
import type { CouponTerms } from "../mobile/counter.ts";
import { assertVersion } from "../rest.ts";

// Werbetexte und Coupons auf dem Bon. Ein Coupon mindert beim nächsten Einkauf den Preis der Ware, er ist kein Zahlungsmittel:
// Der Nachlass läuft über dieselbe Rechnung wie jeder Rabatt an der Kasse, die Steuer entsteht nur auf den geminderten Betrag.

/** 16 Ziffern, beginnen mit 97: so lang wie ein Gutschein (98…), verschieden von GTIN und Belegnummern */
const newCode = () => `97${Array.from({ length: 14 }, () => randomInt(10)).join("")}`;
/** Einmalcode vom Bon oder gemeinsamer Code wie SOMMER10; Leerzeichen und Striche stören nicht */
export const couponCode = (input: string) => { const code = input.replace(/[\s-]/g, "").toUpperCase(); return /^(97\d{14}|[A-Z][A-Z0-9]{3,15})$/.test(code) ? code : null; };
const hintOf = (code: string) => (/^97\d{14}$/.test(code) ? `… ${code.slice(-4)}` : code);
/** So viele Werbetexte und Coupons stehen höchstens auf einem Bon */
const PER_RECEIPT = 3;

export type CouponState = "planned" | "active" | "ended" | "blocked";
export interface Coupon {
  id: string; kind: "advert" | "coupon"; title: string; text: string; percent: string | null; amount: string | null; minimum: string; groupId: string | null; group: string; excludesReduced: boolean; singleUse: boolean; code: string | null; validDays: number | null; validTo: string | null;
  printFrom: string | null; printTo: string | null; printMinimum: string; status: "active" | "ended" | "blocked"; state: CouponState; /** ausgegeben oder eingelöst: Wert und Bedingungen stehen fest */ fixed: boolean;
  printed: number; used: number; /** gewährter Nachlass */ granted: string; /** Umsatz der Belege mit diesem Coupon */ revenue: string; createdBy: string; version: number;
}
// Übungen und stornierte Belege zählen nicht
const LIVE = "JOIN cash_receipt r ON r.id = u.receipt_id AND NOT r.training AND NOT EXISTS (SELECT 1 FROM cash_receipt v WHERE v.reverses_id = r.id) WHERE u.coupon_id = a.id";
const VIEW = `SELECT a.id, a.kind, a.title, a.text, a.percent::text, a.amount::text, a.minimum_gross::text AS minimum, a.group_id AS "groupId", coalesce(g.name, '') AS "group", a.excludes_reduced AS "excludesReduced", a.single_use AS "singleUse", a.code, a.valid_days AS "validDays", a.valid_to::text AS "validTo",
  a.print_from::text AS "printFrom", a.print_to::text AS "printTo", a.print_minimum::text AS "printMinimum", a.status, a.created_by_name AS "createdBy", a.version,
  CASE WHEN a.status <> 'active' THEN a.status WHEN a.print_from > $1 AND a.single_use THEN 'planned' WHEN greatest(a.print_to, a.valid_to) < $1 THEN 'ended' ELSE 'active' END AS state,
  EXISTS (SELECT 1 FROM cash_coupon_print x WHERE x.coupon_id = a.id) OR EXISTS (SELECT 1 FROM cash_coupon_use x WHERE x.coupon_id = a.id) AS fixed,
  (SELECT count(*)::int FROM cash_coupon_print x WHERE x.coupon_id = a.id AND NOT x.training) AS printed, (SELECT count(*)::int FROM cash_coupon_use u ${LIVE}) AS used,
  (SELECT coalesce(sum(u.amount), 0)::numeric(14,2)::text FROM cash_coupon_use u ${LIVE}) AS granted, (SELECT coalesce(sum(l.gross), 0)::numeric(14,2)::text FROM cash_receipt_line l WHERE l.business_case = 'Umsatz' AND l.receipt_id IN (SELECT u.receipt_id FROM cash_coupon_use u ${LIVE})) AS revenue
  FROM cash_coupon a LEFT JOIN product_group g ON g.id = a.group_id`;

export const listCoupons = async (c: Client, q: { q: string; status: string | null; kind: string | null }, page: string): Promise<Coupon[]> => (await c.query(
  `SELECT * FROM (${VIEW}) v WHERE ($2 = '' OR title ILIKE $3 OR text ILIKE $3 OR code = upper($2)) AND ($4::text IS NULL OR state = $4) AND ($5::text IS NULL OR kind = $5)
     ORDER BY array_position(ARRAY['active', 'planned', 'blocked', 'ended'], state), kind DESC, "printFrom" DESC NULLS LAST, lower(title), id ${page}`, [today(), q.q, `%${q.q.replace(/[\\%_]/g, "\\$&")}%`, q.status, q.kind])).rows;
export async function viewCoupon(c: Client, id: string, lock = false): Promise<Coupon> {
  if (lock) await c.query("SELECT 1 FROM cash_coupon WHERE id = $1 FOR UPDATE", [id]);
  const r = (await c.query(`${VIEW} WHERE a.id = $2`, [today(), id])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  return r;
}

// ── Pflege ──
export interface CouponInput {
  kind?: "advert" | "coupon"; title?: string; text?: string; percent?: string | null; amount?: string | null; minimum?: string; groupId?: string | null; excludesReduced?: boolean; singleUse?: boolean; code?: string | null; validDays?: number | null; validTo?: string | null;
  printFrom?: string | null; printTo?: string | null; printMinimum?: string;
}
type Values = Required<CouponInput>;
const EMPTY: Values = { kind: "advert", title: "", text: "", percent: null, amount: null, minimum: "0", groupId: null, excludesReduced: false, singleUse: true, code: null, validDays: null, validTo: null, printFrom: null, printTo: null, printMinimum: "0" };
function check(v: Values): Values {
  const refuse = (field: string, code: string) => validationError([{ field, code }]), coupon = v.kind === "coupon", code = coupon && !v.singleUse ? couponCode(v.code ?? "") : null;
  if (!v.title.trim()) throw refuse("title", "REQUIRED");
  if (!coupon && !v.printFrom) throw refuse("printFrom", "REQUIRED");
  if (v.printFrom && !v.printTo) throw refuse("printTo", "REQUIRED");
  if (v.printTo && !v.printFrom) throw refuse("printFrom", "REQUIRED");
  if (v.printFrom && v.printTo! < v.printFrom) throw refuse("printTo", "INVALID_VALUE");
  if (coupon) {
    if ((v.percent === null) === (v.amount === null)) throw refuse(v.percent === null ? "percent" : "amount", v.percent === null ? "REQUIRED" : "INVALID_VALUE");
    if (v.percent !== null && (isZero(v.percent) || compare(v.percent, "100") > 0)) throw refuse("percent", "INVALID_VALUE");
    if (v.amount !== null && isZero(v.amount)) throw refuse("amount", "INVALID_VALUE");
    // Ohne Mindesteinkauf in Höhe des Nachlasses bliebe beim kleinen Einkauf ein Rest, den niemand auszahlt
    if (v.amount !== null && compare(v.minimum, v.amount) < 0) throw refuse("minimum", "CASH_COUPON_MINIMUM_LOW");
    if (!v.singleUse && !code) throw refuse("code", v.code ? "CASH_COUPON_CODE_FORMAT" : "REQUIRED");
    if (!v.singleUse && !v.validTo) throw refuse("validTo", "REQUIRED");
    if ((v.validDays === null) === (v.validTo === null)) throw refuse(v.validDays === null ? "validDays" : "validTo", v.validDays === null ? "REQUIRED" : "INVALID_VALUE");
    if (v.validTo && v.validTo < (v.printTo ?? today())) throw refuse("validTo", "CASH_COUPON_ENDS_EARLY");
  }
  const base = { ...v, title: v.title.trim(), text: v.text.trim(), code };
  return coupon ? base : { ...EMPTY, title: base.title, text: base.text, printFrom: v.printFrom, printTo: v.printTo, printMinimum: v.printMinimum };
}
const COLUMNS = ["kind", "title", "text", "percent", "amount", "minimum_gross", "group_id", "excludes_reduced", "single_use", "code", "valid_days", "valid_to", "print_from", "print_to", "print_minimum"];
const cells = (v: Values) => [v.kind, v.title, v.text, v.percent, v.amount, v.minimum, v.groupId, v.excludesReduced, v.singleUse, v.code, v.validDays, v.validTo, v.printFrom, v.printTo, v.printMinimum];
async function free(c: Client, code: string | null, own: string | null) {
  if (code && (await c.query("SELECT 1 FROM cash_coupon WHERE code = $1 AND id IS DISTINCT FROM $2", [code, own])).rowCount) throw validationError([{ field: "code", code: "CASH_COUPON_CODE_TAKEN" }]);
}
export async function addCoupon(c: Client, p: Principal, b: CouponInput): Promise<Coupon> {
  const v = check({ ...EMPTY, ...b });
  await free(c, v.code, null);
  return viewCoupon(c, (await c.query(`INSERT INTO cash_coupon (tenant_id, ${COLUMNS.join(", ")}, created_by_name) VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(", ")}, $${COLUMNS.length + 2}) RETURNING id`, [p.tenantId, ...cells(v), await actorName(c, p)])).rows[0].id as string);
}
async function open(c: Client, id: string, match: string | undefined) { const a = await viewCoupon(c, id, true); assertVersion(match, a.version); return a; }
export async function changeCoupon(c: Client, id: string, match: string | undefined, b: CouponInput): Promise<Coupon> {
  const a = await open(c, id, match), v = check({ ...(Object.fromEntries(Object.keys(EMPTY).map((k) => [k, a[k as keyof Coupon]])) as unknown as Values), ...b });
  await free(c, v.code, id);
  await c.query(`UPDATE cash_coupon SET ${COLUMNS.map((name, i) => `${name} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...cells(v)]);
  return viewCoupon(c, id);
}
/** ended: wird nicht mehr gedruckt, Ausgegebenes gilt weiter. blocked: wird auch nicht mehr angenommen. */
export async function setCouponStatus(c: Client, id: string, match: string | undefined, status: Coupon["status"]): Promise<Coupon> {
  await open(c, id, match);
  await c.query("UPDATE cash_coupon SET status = $2 WHERE id = $1", [id, status]);
  return viewCoupon(c, id);
}
export async function dropCoupon(c: Client, id: string, match: string | undefined) {
  if ((await open(c, id, match)).fixed) throw new AppError(409, "CASH_COUPON_FIXED");
  await c.query("DELETE FROM cash_coupon WHERE id = $1", [id]);
}

// ── Ausgeben ──
interface Due { id: string; title: string; text: string; kind: string; single_use: boolean; code: string | null; valid_days: number | null; valid_to: string | null }
const DUE = "SELECT id, title, text, kind, single_use, code, valid_days, valid_to::text FROM cash_coupon";
async function issue(c: Client, p: Principal, a: Due, receiptId: string | null, training: boolean): Promise<string> {
  const coupon = a.kind === "coupon";
  return (await c.query("INSERT INTO cash_coupon_print (tenant_id, coupon_id, receipt_id, title, text, code, valid_to, training, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
    [p.tenantId, a.id, receiptId, a.title, a.text, coupon ? a.code ?? newCode() : null, coupon ? a.valid_to ?? addDays(today(), a.valid_days!) : null, training, await actorName(c, p)])).rows[0].id as string;
}
/** Werbung und Coupons zu einem abgeschlossenen Verkauf; sie gehören fest zu diesem Bon */
export async function printCoupons(c: Client, p: Principal, receiptId: string, gross: string, training: boolean) {
  const due = (await c.query(`${DUE} WHERE status = 'active' AND print_from <= $1 AND print_to >= $1 AND print_minimum <= $2 AND (valid_to IS NULL OR valid_to >= $1) ORDER BY kind, created_at, id LIMIT ${PER_RECEIPT}`, [today(), gross])).rows as Due[];
  for (const a of due) await issue(c, p, a, receiptId, training);
}
/** Einzelnen Coupon ohne Einkauf ausgeben, etwa als Entschuldigung oder zum Auslegen */
export async function handOutCoupon(c: Client, p: Principal, id: string): Promise<{ id: string }> {
  const v = await viewCoupon(c, id, true);
  if (v.kind !== "coupon") throw new AppError(409, "CASH_COUPON_ADVERT");
  if (v.status !== "active" || (v.validTo && v.validTo < today())) throw new AppError(409, "CASH_COUPON_ENDED");
  return { id: await issue(c, p, (await c.query(`${DUE} WHERE id = $1`, [id])).rows[0], null, false) };
}

export interface CouponPrint { kind: "advert" | "coupon"; title: string; text: string; code: string | null; validTo: string | null; training: boolean; value: string; terms: string[] }
const euro = (v: string) => germanNumber(v, 2);
/** Wortlaut für Bon und Anzeige: Wert und jede Bedingung, damit der Kunde sie vor dem Einkauf kennt */
export const valueOf = (x: { percent: string | null; amount: string | null }) => (x.percent ? `${germanNumber(x.percent)} % Rabatt` : x.amount ? `${euro(x.amount)} EUR Rabatt` : "");
const termsOf = (x: { minimum: string; group: string; excludesReduced: boolean; singleUse: boolean }) => [
  x.group ? `auf ${x.group}` : "", isZero(x.minimum) ? "" : `ab ${euro(x.minimum)} EUR Einkaufswert`, x.excludesReduced ? "nicht auf Aktionsware" : "", x.singleUse ? "einmal einlösbar" : "", "ein Coupon je Einkauf, keine Barauszahlung"].filter(Boolean);
const PRINT = `SELECT a.kind, x.title, x.text, x.code, x.valid_to::text AS "validTo", x.training, a.percent::text, a.amount::text, a.minimum_gross::text AS minimum, coalesce(g.name, '') AS "group", a.excludes_reduced AS "excludesReduced", a.single_use AS "singleUse"
  FROM cash_coupon_print x JOIN cash_coupon a ON a.id = x.coupon_id LEFT JOIN product_group g ON g.id = a.group_id`;
const present = (rows: Record<string, unknown>[]): CouponPrint[] => rows.map((r) => ({ ...r, value: valueOf(r as never), terms: termsOf(r as never) }) as unknown as CouponPrint);
export const couponsOf = async (c: Client, receiptId: string) => present((await c.query(`${PRINT} WHERE x.receipt_id = $1 ORDER BY a.kind, a.created_at, a.id`, [receiptId])).rows);
export async function couponPrint(c: Client, id: string): Promise<CouponPrint> {
  const [x] = present((await c.query(`${PRINT} WHERE x.id = $1`, [id])).rows);
  if (!x) throw new AppError(404, "NOT_FOUND");
  return x;
}

// ── Einlösen ──
export interface Redeemable { terms: CouponTerms; couponId: string; printId: string | null; title: string; hint: string }
interface Found extends CouponPrint { couponId: string; printId: string | null; percent: string | null; amount: string | null; minimum: string; groupId: string | null; group: string; excludesReduced: boolean; singleUse: boolean; problem: string | null; receipt: string | null }
/** Sucht und sperrt den Coupon. Ein Einmalcode gilt nur einmal und nur, solange der Einkauf besteht, der ihn ausgegeben hat. */
async function find(c: Client, input: string, training: boolean | null): Promise<Found> {
  const code = couponCode(input), single = code?.startsWith("97"), head = `a.id AS "couponId", a.kind, a.percent::text, a.amount::text, a.minimum_gross::text AS minimum, a.group_id AS "groupId", coalesce((SELECT name FROM product_group WHERE id = a.group_id), '') AS "group", a.excludes_reduced AS "excludesReduced", a.single_use AS "singleUse", a.status`;
  const r = code && (await c.query(single
    ? `SELECT x.id AS "printId", x.title, x.text, x.code, x.valid_to::text AS "validTo", x.training, ${head}, EXISTS (SELECT 1 FROM cash_receipt v WHERE v.reverses_id = x.receipt_id) AS voided,
         (SELECT g.code || '-' || r.number FROM cash_coupon_use u JOIN cash_receipt r ON r.id = u.receipt_id JOIN cash_register g ON g.id = r.register_id WHERE u.print_id = x.id AND NOT EXISTS (SELECT 1 FROM cash_receipt v WHERE v.reverses_id = r.id) LIMIT 1) AS receipt
       FROM cash_coupon_print x JOIN cash_coupon a ON a.id = x.coupon_id WHERE x.code = $1`
    : `SELECT NULL AS "printId", a.title, a.text, a.code, a.valid_to::text AS "validTo", false AS training, ${head}, false AS voided, NULL AS receipt FROM cash_coupon a WHERE a.code = $1`, [code])).rows[0];
  if (!r || (single && training !== null && r.training !== training)) throw validationError([{ field: "coupon", code: "CASH_COUPON_UNKNOWN" }]);
  const problem = r.status === "blocked" ? "CASH_COUPON_BLOCKED" : r.voided ? "CASH_COUPON_VOIDED" : r.receipt ? "CASH_COUPON_USED" : r.validTo < today() ? "CASH_COUPON_EXPIRED" : null;
  return { ...r, problem, value: valueOf(r), terms: termsOf(r) };
}
/** Coupon für den Warenkorb; gesperrt, damit zwei Kassen denselben Code nicht gleichzeitig annehmen */
export async function takeCoupon(c: Client, input: string, training: boolean): Promise<Redeemable> {
  await c.query("SELECT 1 FROM cash_coupon a WHERE a.code = $1 OR a.id = (SELECT coupon_id FROM cash_coupon_print WHERE code = $1 AND code LIKE '97%') FOR UPDATE", [couponCode(input)]);
  const x = await find(c, input, training);
  if (x.problem) throw validationError([{ field: "coupon", code: x.problem }]);
  return { terms: { percent: x.percent, gross: x.amount, minimum: x.minimum, groupId: x.groupId, excludesReduced: x.excludesReduced }, couponId: x.couponId, printId: x.printId, title: x.title, hint: hintOf(x.code!) };
}
export async function useCoupon(c: Client, p: Principal, x: Redeemable, receiptId: string, amount: string) {
  await c.query("INSERT INTO cash_coupon_use (tenant_id, coupon_id, print_id, receipt_id, title, hint, amount) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, x.couponId, x.printId, receiptId, x.title, x.hint, amount]);
}
/** Auskunft zu einem Code, ohne ihn einzulösen */
export async function lookupCoupon(c: Client, input: string) {
  const { couponId, kind, title, text, value, terms, validTo, training, problem, receipt, code } = await find(c, input, null);
  return { couponId, kind, title, text, value, terms, validTo, training, problem, receipt, hint: hintOf(code!) };
}
