import { add, addDays, compare, divide, germanNumber, isZero, multiply, negate, round, taxRateOn, toCsv, type Issue, type TaxClass } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { actorName, today } from "../finance/base.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { assertVersion } from "../rest.ts";
import { priceFor } from "../sales/pricing.ts";
import { charged, netOf, shopOffer } from "./price.ts";

// Aktionen: mehrere Artikel mit gemeinsamem Zeitraum. Erst die Freigabe legt Ladenpreise an; danach stehen Artikel und Preise fest.

export type PromotionStatus = "draft" | "planned" | "active" | "ended";
export interface PromotionItem {
  id: string; productId: string; number: string; plu: string; gtin: string; name: string; unit: string; group: string; gross: string; regular: string; /** niedrigster Endpreis der 30 Tage vor Beginn */ lowest: string;
  /** Ersparnis in Prozent zum Normalpreis */ percent: string; planned: string | null; available: string | null; problem: string | null; /** andere Aktion im selben Zeitraum */ conflict: string | null;
}
export interface Promotion { id: string; title: string; validFrom: string; validTo: string; note: string; status: PromotionStatus; count: number; releasedAt: Date | null; releasedBy: string; createdBy: string; version: number }
const LOOK_BACK = 30, MAX_ITEMS = 500;

const STATUS = `CASE WHEN a.status = 'draft' THEN 'draft' WHEN a.valid_to < $1 THEN 'ended' WHEN a.valid_from > $1 THEN 'planned' ELSE 'active' END`;
const VIEW = `SELECT a.id, a.title, a.valid_from::text AS "validFrom", a.valid_to::text AS "validTo", a.note, ${STATUS} AS status, (SELECT count(*)::int FROM shop_promotion_item i WHERE i.promotion_id = a.id) AS count,
  a.released_at AS "releasedAt", a.released_by_name AS "releasedBy", a.created_by_name AS "createdBy", a.version FROM shop_promotion a`;
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

export const listPromotions = async (c: Client, q: { q: string; status: string | null }, page: string): Promise<Promotion[]> => (await c.query(
  `SELECT * FROM (${VIEW}) v WHERE ($2 = '' OR title ILIKE $3 OR note ILIKE $3 OR EXISTS (SELECT 1 FROM shop_promotion_item i JOIN product p ON p.id = i.product_id WHERE i.promotion_id = v.id AND (p.name ILIKE $3 OR p.number ILIKE $3 OR p.plu = $2 OR p.gtin = $2)))
     AND ($4::text IS NULL OR status = $4) ORDER BY array_position(ARRAY['active', 'planned', 'draft', 'ended'], status), "validFrom" DESC, lower(title), id ${page}`, [today(), q.q, like(q.q), q.status])).rows;
async function head(c: Client, id: string, lock = false): Promise<Promotion> {
  if (lock) await c.query("SELECT 1 FROM shop_promotion WHERE id = $1 FOR UPDATE", [id]);
  const r = (await c.query(`${VIEW} WHERE a.id = $2`, [today(), id])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  return r;
}

interface Priced { id: string; sales_price: string; tax_class: string }
/** Normalpreis ohne Aktionen: der dauerhafte Ladenpreis, sonst der Verkaufspreis mit Steuer */
async function regularOf(c: Client, r: Priced, day: string, rate: string): Promise<string> {
  const lasting = (await c.query("SELECT gross::text FROM shop_price WHERE product_id = $1 AND valid_to IS NULL AND valid_from <= $2 ORDER BY valid_from DESC, created_at DESC LIMIT 1", [r.id, day])).rows[0];
  return charged(lasting ? netOf(lasting.gross, rate) : (await priceFor(c, r, null, "1", day)).net, rate);
}
/** Niedrigster Endpreis der 30 Tage vor Beginn aus Ladenpreisen und Normalpreis. Frühere Verkaufspreise am Artikel selbst kennt Nexora hier nicht. */
async function lowestOf(c: Client, r: Priced, from: string, rate: string, regular: string, own: string): Promise<string> {
  const rows = (await c.query("SELECT gross::text FROM shop_price WHERE product_id = $1 AND promotion_id IS DISTINCT FROM $4 AND valid_from < $3::date AND (valid_to IS NULL OR valid_to >= $2::date)", [r.id, addDays(from, -LOOK_BACK), from, own])).rows as { gross: string }[];
  return rows.map((x) => charged(netOf(x.gross, rate), rate)).reduce((a, b) => (compare(b, a) < 0 ? b : a), regular);
}
const savedPercent = (regular: string, gross: string) => (compare(regular, gross) > 0 ? round(divide(multiply([add(regular, negate(gross)), "100"], 4), regular, 2), 0) : "0");

export async function viewPromotion(c: Client, id: string): Promise<Promotion & { items: PromotionItem[] }> {
  const a = await head(c, id), small = await smallBusinessOn(c, a.validFrom);
  const rows = (await c.query(
    `SELECT i.id, i.product_id AS "productId", p.number, coalesce(p.plu, '') AS plu, coalesce(p.gtin, '') AS gtin, p.name, p.unit, coalesce(g.name, '') AS "group", i.gross::text, i.planned::text, i.regular_gross::text AS regular, i.lowest_gross::text AS lowest, p.sales_price::text, p.tax_class, p.active AND p.for_shop AS sold,
       CASE WHEN p.stocked THEN (SELECT s.available::text FROM stock_product_list s WHERE s.id = p.id) END AS available,
       (SELECT coalesce(o.title, nullif(x.note, ''), '–') FROM shop_price x LEFT JOIN shop_promotion o ON o.id = x.promotion_id WHERE x.product_id = p.id AND x.promotion_id IS DISTINCT FROM i.promotion_id AND x.valid_to IS NOT NULL AND x.valid_from <= $3 AND x.valid_to >= $2 ORDER BY x.valid_from LIMIT 1) AS conflict
     FROM shop_promotion_item i JOIN product p ON p.id = i.product_id LEFT JOIN product_group g ON g.id = p.group_id WHERE i.promotion_id = $1 ORDER BY g.name IS NULL, lower(g.name), lower(p.name), p.id`, [id, a.validFrom, a.validTo])).rows;
  const items: PromotionItem[] = [];
  for (const { sales_price, tax_class, sold, ...x } of rows) {
    const rate = small ? "0" : taxRateOn(tax_class as TaxClass, a.validFrom), priced = { id: x.productId as string, sales_price, tax_class }, gross = charged(netOf(x.gross, rate), rate);
    const regular: string = x.regular ?? await regularOf(c, priced, a.validFrom, rate), lowest: string = x.lowest ?? await lowestOf(c, priced, a.validFrom, rate, regular, id), draft = a.status === "draft";
    items.push({ ...x, gross, regular, lowest, percent: savedPercent(regular, gross), conflict: draft ? x.conflict : null, problem: !draft ? null : !sold ? "PRODUCT_NOT_SHOP" : x.conflict ? "PROMOTION_OVERLAP" : compare(gross, regular) >= 0 ? "PROMOTION_NOT_CHEAPER" : null });
  }
  return { ...a, items };
}

// ── Pflege ──
export interface PromotionInput { title?: string; validFrom?: string; validTo?: string; note?: string }
const checkSpan = (from: string, to: string) => {
  if (from < today()) throw validationError([{ field: "validFrom", code: "SHOP_PRICE_PAST" }]);
  if (to < from) throw validationError([{ field: "validTo", code: "INVALID_VALUE" }]);
  if (to > addDays(from, 366)) throw validationError([{ field: "validTo", code: "PROMOTION_TOO_LONG" }]);
};
const titleOf = (v: string) => { if (!v.trim()) throw validationError([{ field: "title", code: "REQUIRED" }]); return v.trim(); };
export async function addPromotion(c: Client, p: Principal, b: Required<Pick<PromotionInput, "title" | "validFrom" | "validTo">> & PromotionInput, from?: string) {
  checkSpan(b.validFrom, b.validTo);
  const { id } = (await c.query("INSERT INTO shop_promotion (tenant_id, title, valid_from, valid_to, note, created_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, titleOf(b.title), b.validFrom, b.validTo, b.note?.trim() ?? "", await actorName(c, p)])).rows[0];
  // Vorlage: Artikel und Preise einer früheren Aktion; was nicht mehr im Laden verkauft wird, bleibt weg
  if (from) { await head(c, from); await c.query("INSERT INTO shop_promotion_item (tenant_id, promotion_id, product_id, gross, planned) SELECT i.tenant_id, $2, i.product_id, i.gross, i.planned FROM shop_promotion_item i JOIN product p ON p.id = i.product_id AND p.active AND p.for_shop WHERE i.promotion_id = $1", [from, id]); }
  return viewPromotion(c, id as string);
}
/** Sperrt die Aktion, prüft den Stand und auf Wunsch, dass sie noch Entwurf ist */
async function open(c: Client, id: string, match: string | undefined, draft = true) {
  const a = await head(c, id, true);
  assertVersion(match, a.version);
  if (draft && a.status !== "draft") throw new AppError(409, "PROMOTION_RELEASED");
  return a;
}
const bump = (c: Client, id: string) => c.query("UPDATE shop_promotion SET updated_at = now() WHERE id = $1", [id]);
export async function changePromotion(c: Client, id: string, match: string | undefined, b: PromotionInput) {
  const a = await open(c, id, match, b.validFrom !== undefined || b.validTo !== undefined), from = b.validFrom ?? a.validFrom, to = b.validTo ?? a.validTo;
  if (b.validFrom !== undefined || b.validTo !== undefined) checkSpan(from, to);
  await c.query("UPDATE shop_promotion SET title = $2, valid_from = $3, valid_to = $4, note = coalesce($5, note) WHERE id = $1", [id, b.title === undefined ? a.title : titleOf(b.title), from, to, b.note?.trim() ?? null]);
  return viewPromotion(c, id);
}
export async function dropPromotion(c: Client, id: string, match: string | undefined) { await open(c, id, match); await c.query("DELETE FROM shop_promotion WHERE id = $1", [id]); }

export interface ItemsInput { productIds?: string[]; /** Strichcode, PLU oder Artikelnummer */ code?: string; groupId?: string; gross?: string; percent?: string; /** Cent am Ende, etwa 99 */ ending?: string | null; planned?: string | null }
/** Höchster Preis, der nicht über dem Ziel liegt, auf die gewünschten Cent endet und an der Kasse genau so berechnet wird. */
export function reduced(regular: string, percent: string, ending: string | null, rate: string): string {
  const cents = (v: string) => Math.round(Number(round(v)) * 100), text = (n: number) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
  let n = cents(divide(multiply([regular, add("100", negate(percent))], 4), "100", 4));
  if (ending !== null) { const e = Number(ending), down = n - (((n - e) % 100) + 100) % 100; if (down > 0) n = down; }
  // Nicht jeder Endpreis ist von netto aus erreichbar; dann der nächste darunter
  for (let at = n; at > 0 && at > n - 3; at--) if (charged(netOf(text(at), rate), rate) === text(at)) return text(at);
  return text(Math.max(1, n));
}
const SHOP = "p.active AND p.for_shop AND p.kind <> 'bundle'";
export async function addItems(c: Client, p: Principal, id: string, match: string | undefined, b: ItemsInput) {
  const a = await open(c, id, match), small = await smallBusinessOn(c, a.validFrom);
  if ([b.productIds, b.code, b.groupId].filter((x) => x !== undefined).length !== 1) throw validationError([{ field: "productIds", code: "REQUIRED" }]);
  if ((b.gross === undefined) === (b.percent === undefined)) throw validationError([{ field: "gross", code: "PRICE_OR_DISCOUNT" }]);
  if (b.gross !== undefined && compare(b.gross, "0") <= 0) throw validationError([{ field: "gross", code: "INVALID_VALUE" }]);
  if (b.percent !== undefined && (compare(b.percent, "0") <= 0 || compare(b.percent, "100") >= 0)) throw validationError([{ field: "percent", code: "INVALID_VALUE" }]);
  const where = b.productIds ? "p.id = ANY($1::uuid[])" : b.code !== undefined ? "p.id = (SELECT x.id FROM product x WHERE x.active AND (x.gtin = $1 OR x.plu = $1 OR upper(x.number) = upper($1) OR x.manufacturer_key = nullif(regexp_replace(lower($1), '[^a-z0-9]', '', 'g'), '')) ORDER BY x.plu = $1 DESC NULLS LAST, x.gtin = $1 DESC NULLS LAST, upper(x.number) = upper($1) DESC LIMIT 1)" : "(p.group_id = $1 OR p.group_id IN (SELECT id FROM product_group WHERE parent_id = $1))";
  const found = (await c.query(`SELECT p.id, p.sales_price::text, p.tax_class, p.kind, ${SHOP} AS ok FROM product p WHERE ${where} LIMIT ${MAX_ITEMS + 1}`, [b.productIds ?? b.code?.trim() ?? b.groupId])).rows as (Priced & { kind: string; ok: boolean })[];
  const field = b.code !== undefined ? "code" : b.groupId ? "groupId" : "productIds", rows = found.filter((x) => x.ok);
  if (!rows.length) throw validationError([{ field, code: !found.length ? (b.groupId ? "PROMOTION_GROUP_EMPTY" : "PRODUCT_UNKNOWN") : found[0]!.kind === "bundle" ? "CASH_BUNDLE_FIXED" : "PRODUCT_NOT_SHOP" }]);
  if (a.count + rows.length > MAX_ITEMS) throw new AppError(422, "PROMOTION_FULL");
  for (const r of rows) {
    const rate = small ? "0" : taxRateOn(r.tax_class as TaxClass, a.validFrom), regular = await regularOf(c, r, a.validFrom, rate);
    // Ohne Verkaufspreis gibt es nichts zu ermäßigen
    if (b.percent !== undefined && isZero(regular)) { if (rows.length === 1) throw validationError([{ field, code: "LABEL_NO_PRICE" }]); continue; }
    await c.query("INSERT INTO shop_promotion_item (tenant_id, promotion_id, product_id, gross, planned) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, promotion_id, product_id) DO UPDATE SET gross = excluded.gross, planned = coalesce(excluded.planned, shop_promotion_item.planned)",
      [p.tenantId, id, r.id, b.gross ?? reduced(regular, b.percent!, b.ending ?? null, rate), b.planned ?? null]);
  }
  await bump(c, id);
  return viewPromotion(c, id);
}
export async function changeItem(c: Client, id: string, itemId: string, match: string | undefined, b: { gross?: string; planned?: string | null }) {
  await open(c, id, match);
  if (b.gross !== undefined && compare(b.gross, "0") <= 0) throw validationError([{ field: "gross", code: "INVALID_VALUE" }]);
  if (b.planned && compare(b.planned, "0") <= 0) throw validationError([{ field: "planned", code: "INVALID_VALUE" }]);
  const done = await c.query("UPDATE shop_promotion_item SET gross = coalesce($3, gross), planned = CASE WHEN $4 THEN $5::numeric ELSE planned END WHERE id = $2 AND promotion_id = $1", [id, itemId, b.gross ?? null, b.planned !== undefined, b.planned ?? null]);
  if (!done.rowCount) throw new AppError(404, "NOT_FOUND");
  await bump(c, id);
  return viewPromotion(c, id);
}
export async function dropItem(c: Client, id: string, itemId: string, match: string | undefined) {
  await open(c, id, match);
  if (!(await c.query("DELETE FROM shop_promotion_item WHERE id = $2 AND promotion_id = $1", [id, itemId])).rowCount) throw new AppError(404, "NOT_FOUND");
  await bump(c, id);
  return viewPromotion(c, id);
}

export async function releasePromotion(c: Client, p: Principal, id: string, match: string | undefined) {
  const a = await open(c, id, match);
  checkSpan(a.validFrom, a.validTo);
  // Zwei Freigaben zur selben Zeit könnten sich sonst überschneiden, ohne es zu merken
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 28))", [p.tenantId]);
  const { items } = await viewPromotion(c, id);
  if (!items.length) throw new AppError(422, "PROMOTION_EMPTY");
  const issues: Issue[] = items.flatMap((x) => (x.problem ? [{ field: `items/${x.number}`, code: x.problem }] : []));
  if (issues.length) throw validationError(issues);
  for (const x of items) await c.query("UPDATE shop_promotion_item SET regular_gross = $2, lowest_gross = $3 WHERE id = $1", [x.id, x.regular, x.lowest]);
  const name = await actorName(c, p);
  await c.query("INSERT INTO shop_price (tenant_id, product_id, gross, valid_from, valid_to, note, created_by, created_by_name, promotion_id) SELECT i.tenant_id, i.product_id, i.gross, $2, $3, $4, $5, $6, $1 FROM shop_promotion_item i WHERE i.promotion_id = $1", [id, a.validFrom, a.validTo, a.title, p.userId, name]);
  await c.query("UPDATE shop_promotion SET status = 'released', released_at = now(), released_by_name = $2 WHERE id = $1", [id, name]);
  return viewPromotion(c, id);
}
/** Eine laufende Aktion endet mit dem heutigen Tag, weil heute schon dazu verkauft worden sein kann; eine geplante wird wieder Entwurf. */
export async function endPromotion(c: Client, id: string, match: string | undefined) {
  const a = await open(c, id, match, false);
  if (a.status === "planned") {
    await c.query("DELETE FROM shop_price WHERE promotion_id = $1", [id]);
    await c.query("UPDATE shop_promotion SET status = 'draft', released_at = NULL, released_by_name = '' WHERE id = $1", [id]);
    await c.query("UPDATE shop_promotion_item SET regular_gross = NULL, lowest_gross = NULL WHERE promotion_id = $1", [id]);
  } else if (a.status === "active") {
    await c.query("UPDATE shop_price SET valid_to = $2 WHERE promotion_id = $1", [id, today()]);
    await c.query("UPDATE shop_promotion SET valid_to = $2 WHERE id = $1", [id, today()]);
  } else throw new AppError(409, "INVALID_STATE");
  return viewPromotion(c, id);
}

// ── Kurznummern (PLU) ──
/** Vergibt die nächsten freien Nummern, für genannte Artikel oder für alle Kassenartikel ohne PLU. Vorhandene bleiben. */
export async function assignPlu(c: Client, p: Principal, b: { productIds?: string[]; start?: number }) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 29))", [p.tenantId]);
  const rows = (await c.query(
    `WITH want AS (SELECT id, row_number() OVER (ORDER BY lower(name), id) AS n FROM product WHERE plu IS NULL AND active AND for_shop AND ($1::uuid[] IS NULL OR id = ANY($1))),
       free AS (SELECT x, row_number() OVER (ORDER BY x) AS n FROM generate_series($2::int, 99999) x WHERE NOT EXISTS (SELECT 1 FROM product q WHERE q.plu = x::text) LIMIT (SELECT count(*) FROM want))
     UPDATE product t SET plu = free.x::text FROM want JOIN free USING (n) WHERE t.id = want.id RETURNING t.id, t.number, t.name, t.plu`, [b.productIds ?? null, b.start ?? 1])).rows as { id: string; number: string; name: string; plu: string }[];
  return rows.sort((x, y) => Number(x.plu) - Number(y.plu));
}

// ── Angebotsbericht ──
export interface ReportRow {
  promotionId: string; promotion: string; number: string; plu: string; name: string; unit: string; gross: string; regular: string; planned: string | null; quantity: string; revenue: string; saved: string; before: string; revenueBefore: string; change: string | null; available: string | null;
  cost?: string | null; margin?: string | null; marginPercent?: string | null;
}
export interface PromotionReport { title: string; from: string; to: string; /** letzter ausgewerteter Tag, bei laufenden Aktionen heute */ until: string; days: number; beforeFrom: string; beforeTo: string; rows: ReportRow[]; totals: Pick<ReportRow, "quantity" | "revenue" | "saved" | "before" | "revenueBefore" | "change" | "cost" | "margin" | "marginPercent">; receipts: number; /** Positionen ohne bekannten Einkaufspreis */ withoutCost?: number }

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
/** Echte Verkäufe: Rückgaben und Stornos gehen ab, Übungen zählen nicht. */
const sold = `SELECT l.product_id, r.id AS receipt_id, l.quantity, l.gross, l.net, (r.finished_at AT TIME ZONE 'Europe/Berlin')::date AS day, r.invoice_id, r.kind FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id
  WHERE NOT r.training AND r.status = 'finished' AND r.kind IN ('sale', 'void', 'return') AND l.business_case = 'Umsatz' AND l.product_id IS NOT NULL`;
const changeOf = (now: string, before: string) => (compare(before, "0") > 0 ? round(multiply([divide(add(now, negate(before)), before, 4), "100"], 4), 1) : null);

/** Eine Aktion oder alle eines Zeitraums. Verglichen wird mit ebenso vielen Tagen direkt davor. */
export async function promotionReport(c: Client, p: Principal, scope: { id: string } | { from: string; to: string }): Promise<PromotionReport> {
  const day = today(), single = "id" in scope, a = single ? await head(c, scope.id) : null;
  if (a?.status === "draft") throw new AppError(409, "PROMOTION_DRAFT");
  const from = a ? a.validFrom : (scope as { from: string }).from, to = a ? a.validTo : (scope as { to: string }).to;
  if (to < from) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
  const until = to > day ? (from > day ? from : day) : to, internal = p.permissions.has("sales.internal");
  const rows = (await c.query(
    `WITH s AS (${sold}), item AS (SELECT i.*, a.title, greatest(a.valid_from, $2::date) AS d1, least(a.valid_to, $3::date) AS d2 FROM shop_promotion_item i JOIN shop_promotion a ON a.id = i.promotion_id WHERE a.status = 'released' AND ($1::uuid IS NULL OR a.id = $1) AND a.valid_from <= $3 AND a.valid_to >= $2)
     SELECT i.promotion_id AS "promotionId", i.title AS promotion, p.number, coalesce(p.plu, '') AS plu, p.name, p.unit, i.gross::text, i.regular_gross::text AS regular, i.planned::text, p.tax_class, i.d1::text AS d1,
       coalesce(n.quantity, 0)::text AS quantity, coalesce(n.gross, 0)::numeric(14,2)::text AS revenue, coalesce(n.net, 0)::numeric(14,2)::text AS net, coalesce(b.quantity, 0)::text AS before, coalesce(b.gross, 0)::numeric(14,2)::text AS "revenueBefore",
       CASE WHEN p.stocked THEN (SELECT x.available::text FROM stock_product_list x WHERE x.id = p.id) END AS available,
       -- Einkaufspreis: was die verkaufte Ware laut Buchung gekostet hat, sonst der Preis am Artikel
       coalesce((SELECT sum(v.cost_amount) / nullif(sum(v.quantity), 0) FROM invoice_item t JOIN billable_item v ON v.id = t.billable_item_id WHERE v.product_id = i.product_id AND v.cost_amount IS NOT NULL AND v.quantity > 0
         AND t.invoice_id IN (SELECT s.invoice_id FROM s WHERE s.product_id = i.product_id AND s.kind = 'sale' AND s.day BETWEEN i.d1 AND i.d2)), p.purchase_price)::numeric(14,4)::text AS cost
     FROM item i JOIN product p ON p.id = i.product_id
       LEFT JOIN LATERAL (SELECT sum(quantity) AS quantity, sum(gross) AS gross, sum(net) AS net FROM s WHERE s.product_id = i.product_id AND s.day BETWEEN i.d1 AND i.d2) n ON true
       LEFT JOIN LATERAL (SELECT sum(quantity) AS quantity, sum(gross) AS gross FROM s WHERE s.product_id = i.product_id AND s.day BETWEEN i.d1 - (i.d2 - i.d1 + 1) AND i.d1 - 1) b ON true
     ORDER BY i.d1 DESC, lower(i.title), i.promotion_id, coalesce(n.gross, 0) DESC, lower(p.name)`, [single ? scope.id : null, from, until])).rows;
  const receipts = (await c.query(`WITH s AS (${sold}) SELECT count(DISTINCT s.receipt_id)::int AS n FROM s JOIN shop_promotion_item i ON i.product_id = s.product_id JOIN shop_promotion a ON a.id = i.promotion_id WHERE s.kind = 'sale' AND a.status = 'released' AND ($1::uuid IS NULL OR a.id = $1) AND s.day BETWEEN greatest(a.valid_from, $2::date) AND least(a.valid_to, $3::date)`, [single ? scope.id : null, from, until])).rows[0].n as number;
  const small = await smallBusinessOn(c, from), net: string[] = [], out = rows.map((r): ReportRow => {
    const { net: n, cost: unit, tax_class, d1, ...x } = r, rate = small ? "0" : taxRateOn(tax_class as TaxClass, d1 as string), cost = unit === null ? null : round(multiply([unit, x.quantity], 4)), margin = cost === null ? null : add(n, negate(cost));
    if (cost !== null) net.push(n);
    return {
      ...x, gross: charged(netOf(x.gross, rate), rate), saved: round(add(multiply([x.regular, x.quantity], 4), negate(x.revenue))), change: changeOf(x.quantity, x.before),
      ...(internal ? { cost, margin, marginPercent: margin === null || compare(n, "0") <= 0 ? null : round(multiply([divide(margin, n, 4), "100"], 4), 1) } : {}),
    };
  });
  const sum = (list: string[]) => list.reduce((x, y) => add(x, y), "0"), money = (list: string[]) => round(sum(list)), quantity = sum(out.map((x) => x.quantity)), before = sum(out.map((x) => x.before));
  const margin = money(out.flatMap((x) => x.margin ?? [])), known = money(net), days = daysBetween(from, until);
  return {
    title: a?.title ?? "", from, to, until, days, beforeFrom: addDays(from, -days), beforeTo: addDays(from, -1), rows: out, receipts,
    totals: { quantity, revenue: money(out.map((x) => x.revenue)), saved: money(out.map((x) => x.saved)), before, revenueBefore: money(out.map((x) => x.revenueBefore)), change: changeOf(quantity, before), ...(internal ? { cost: money(out.flatMap((x) => x.cost ?? [])), margin, marginPercent: compare(known, "0") > 0 ? round(multiply([divide(margin, known, 4), "100"], 4), 1) : null } : {}) },
    ...(internal ? { withoutCost: out.filter((x) => x.cost === null && !isZero(x.quantity)).length } : {}),
  };
}
export function reportCsv(r: PromotionReport): string {
  const internal = r.withoutCost !== undefined, n = (v: string | null | undefined, scale = 0) => (v === null || v === undefined ? "" : germanNumber(v, scale).replaceAll(".", ""));
  return `\uFEFF${toCsv([
    ["Aktion", "PLU", "Artikelnummer", "Bezeichnung", "Einheit", "Aktionspreis", "Normalpreis", "Geplant", "Verkauft", "Umsatz brutto", "Nachlass", "Verkauft davor", "Umsatz davor", "Veränderung %", "Bestand", ...(internal ? ["Wareneinsatz", "Rohertrag", "Rohertrag %"] : [])],
    ...r.rows.map((x) => [x.promotion, x.plu, x.number, x.name, x.unit, n(x.gross, 2), n(x.regular, 2), n(x.planned), n(x.quantity), n(x.revenue, 2), n(x.saved, 2), n(x.before), n(x.revenueBefore, 2), n(x.change), n(x.available), ...(internal ? [n(x.cost, 2), n(x.margin, 2), n(x.marginPercent)] : [])]),
  ])}`;
}

// ── Scanliste ──
export interface ScanRow { productId: string; plu: string; number: string; gtin: string; name: string; unit: string; group: string; gross: string; regular: string | null; until: string | null; /** Inhalt des Strichcodes: GTIN, sonst Artikelnummer */ code: string }
export interface ScanListInput { groupId?: string; promotionId?: string; ids?: string; withoutGtin?: string }
export async function scanList(c: Client, b: ScanListInput): Promise<{ title: string; promotion: Promotion | null; day: string; rows: ScanRow[] }> {
  const a = b.promotionId ? await head(c, b.promotionId) : null, now = today(), day = a && a.validFrom > now ? a.validFrom : now, small = await smallBusinessOn(c, day);
  const rows = (await c.query(
    `SELECT p.id, p.number, coalesce(p.plu, '') AS plu, coalesce(p.gtin, '') AS gtin, p.name, p.unit, coalesce(g.name, '') AS "group", p.sales_price::text, p.tax_class, i.gross::text AS offer, i.regular_gross::text AS was
     FROM product p LEFT JOIN product_group g ON g.id = p.group_id LEFT JOIN shop_promotion_item i ON i.product_id = p.id AND i.promotion_id = $1
     WHERE p.active AND p.for_shop AND ($1::uuid IS NULL OR i.id IS NOT NULL) AND ($2::text IS NULL OR coalesce(p.group_id::text, 'none') = $2 OR p.group_id IN (SELECT id FROM product_group WHERE parent_id::text = $2)) AND ($3::uuid[] IS NULL OR p.id = ANY($3)) AND (NOT $4 OR p.gtin IS NULL)
     ORDER BY g.name IS NULL, lower(g.name), lower(p.name), p.id LIMIT 2001`, [b.promotionId ?? null, b.groupId ?? null, b.ids?.split(",") ?? null, b.withoutGtin === "true"])).rows;
  if (rows.length > 2000) throw new AppError(422, "SCAN_LIST_LONG");
  const out: ScanRow[] = [];
  for (const { id, sales_price, tax_class, offer, was, ...x } of rows) {
    const priced = { id, sales_price, tax_class }, rate = small ? "0" : taxRateOn(tax_class as TaxClass, day);
    const price = offer ? { gross: charged(netOf(offer, rate), rate), regular: (was ?? await regularOf(c, priced, day, rate)) as string, until: a!.validTo } : await shopOffer(c, priced, day, small);
    out.push({ productId: id, ...x, ...price, code: x.gtin || x.number });
  }
  return { title: a?.title ?? "", promotion: a, day, rows: out };
}
