import { add, compare, divide, multiply, round, taxRateOn, type TaxClass } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { actorName, today } from "../finance/base.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { assertVersion } from "../rest.ts";
import { priceFor } from "../sales/pricing.ts";

// Ladenpreise sind Endpreise. Belege rechnen von netto auf den Cent, darum ist nicht jeder Endpreis erreichbar:
// 9,99 EUR gibt es bei 19 % nicht, nur 9,98 oder 10,00. Angezeigt wird immer der Betrag, den die Kasse wirklich berechnet.

export interface Offer { gross: string; /** Normalpreis während einer Aktion */ regular: string | null; /** letzter Tag der Aktion */ until: string | null }
interface Row { id: string; sales_price: string; tax_class: string }

/** Ladenpreis je Artikel an diesem Tag: eine Aktion geht dem dauerhaften Preis vor, sonst gilt der zuletzt begonnene. */
export async function shopPrices(c: Client, ids: string[], day: string): Promise<Map<string, { gross: string; until: string | null }>> {
  return new Map((await c.query(
    `SELECT DISTINCT ON (product_id) product_id AS id, gross::text, valid_to::text AS until FROM shop_price WHERE product_id = ANY($1) AND valid_from <= $2 AND (valid_to IS NULL OR valid_to >= $2)
     ORDER BY product_id, valid_to IS NULL, valid_from DESC, created_at DESC`, [ids, day])).rows.map((r) => [r.id as string, { gross: r.gross as string, until: r.until as string | null }]));
}
const factor = (rate: string) => add("1", divide(rate, "100", 4));
/** Nettopreis je Einheit zu einem Endpreis */
export const netOf = (gross: string, rate: string) => divide(gross, factor(rate), 4);
/** Betrag, den ein einzelnes Stück an der Kasse kostet */
export const charged = (net: string, rate: string) => round(multiply([round(net), factor(rate)], 4));

/** Preis mit Steuer für Kunden ohne eigene Preise. Kasse und Preisetikett zeigen denselben Betrag. */
export async function shopOffer(c: Client, r: Row, day: string, small?: boolean): Promise<Offer> {
  const rate = small ?? (await smallBusinessOn(c, day)) ? "0" : taxRateOn(r.tax_class as TaxClass, day), list = (await c.query(
    `SELECT gross::text, valid_to::text AS until FROM shop_price WHERE product_id = $1 AND valid_from <= $2 AND (valid_to IS NULL OR valid_to >= $2) ORDER BY valid_to IS NULL, valid_from DESC, created_at DESC`, [r.id, day])).rows as { gross: string; until: string | null }[];
  const [now] = list, lasting = list.find((x) => x.until === null), plain = charged(lasting ? netOf(lasting.gross, rate) : (await priceFor(c, r, null, "1", day)).net, rate);
  if (!now || now.until === null) return { gross: plain, regular: null, until: null };
  const gross = charged(netOf(now.gross, rate), rate);
  return { gross, regular: compare(plain, gross) > 0 ? plain : null, until: now.until };
}
export const shopPrice = async (c: Client, r: Row, day: string, small?: boolean): Promise<string> => (await shopOffer(c, r, day, small)).gross;

// ── Pflege ──
export interface ShopPriceView { id: string; productId: string; number: string; name: string; gross: string; regular: string; validFrom: string; validTo: string | null; status: "active" | "planned" | "ended"; note: string; createdBy: string; /** aus dieser Aktion */ promotionId: string | null; version: number }
const VIEW = `SELECT x.id, x.product_id AS "productId", p.number, p.name, x.gross::text, x.valid_from::text AS "validFrom", x.valid_to::text AS "validTo", x.note, x.created_by_name AS "createdBy", x.promotion_id AS "promotionId", x.version, p.sales_price::text, p.tax_class,
  CASE WHEN x.valid_to < $1 THEN 'ended' WHEN x.valid_from > $1 THEN 'planned' ELSE 'active' END AS status FROM shop_price x JOIN product p ON p.id = x.product_id`;
async function present(c: Client, rows: (ShopPriceView & { sales_price: string; tax_class: string })[]): Promise<ShopPriceView[]> {
  const day = today(), small = await smallBusinessOn(c, day), out: ShopPriceView[] = [];
  for (const { sales_price, tax_class, ...x } of rows) {
    const rate = small ? "0" : taxRateOn(tax_class as TaxClass, day);
    out.push({ ...x, gross: charged(netOf(x.gross, rate), rate), regular: charged((await priceFor(c, { id: x.productId, sales_price }, null, "1", day)).net, rate) });
  }
  return out;
}
export async function listShopPrices(c: Client, q: { q: string; status: string | null; productId?: string }, page: string) {
  return present(c, (await c.query(`SELECT * FROM (${VIEW}) v WHERE ($2 = '' OR number ILIKE $3 OR name ILIKE $3 OR note ILIKE $3) AND ($4::text IS NULL OR status = $4) AND ($5::uuid IS NULL OR "productId" = $5) ORDER BY "validFrom" DESC, name, "validTo" IS NULL, id ${page}`,
    [today(), q.q, `%${q.q.replace(/[\\%_]/g, "\\$&")}%`, q.status, q.productId ?? null])).rows);
}
const one = async (c: Client, id: string) => { const r = (await c.query(`${VIEW} WHERE x.id = $2`, [today(), id])).rows; if (!r[0]) throw new AppError(404, "NOT_FOUND"); return (await present(c, r))[0]!; };
export async function addShopPrice(c: Client, p: Principal, b: { productId: string; gross: string; validFrom: string; validTo?: string | null; note?: string }) {
  const product = (await c.query("SELECT kind FROM product WHERE id = $1 AND active AND for_shop", [b.productId])).rows[0];
  if (!product) throw validationError([{ field: "productId", code: "REFERENCE_INVALID" }]);
  // Ein Paket hat mehrere Zeilen mit eigenen Steuersätzen; sein Preis steckt in den Bestandteilen
  if (product.kind === "bundle") throw validationError([{ field: "productId", code: "CASH_BUNDLE_FIXED" }]);
  if (compare(b.gross, "0") <= 0) throw validationError([{ field: "gross", code: "INVALID_VALUE" }]);
  if (b.validFrom < today()) throw validationError([{ field: "validFrom", code: "SHOP_PRICE_PAST" }]);
  if (b.validTo && b.validTo < b.validFrom) throw validationError([{ field: "validTo", code: "INVALID_VALUE" }]);
  const { id } = (await c.query("INSERT INTO shop_price (tenant_id, product_id, gross, valid_from, valid_to, note, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [p.tenantId, b.productId, b.gross, b.validFrom, b.validTo ?? null, b.note?.trim() ?? "", p.userId, await actorName(c, p)])).rows[0];
  return one(c, id as string);
}
/** Beendet einen laufenden Preis mit dem heutigen Tag; ein geplanter verschwindet. */
export async function endShopPrice(c: Client, id: string, match: string | undefined) {
  const x = await one(c, id);
  assertVersion(match, x.version);
  if (x.status === "ended") throw new AppError(409, "INVALID_STATE");
  // Sonst fehlte der Preis, während die Aktion noch als laufend gilt
  if (x.promotionId) throw new AppError(409, "SHOP_PRICE_PROMOTION");
  // Ab morgen; heute kann schon dazu verkauft worden sein
  if (x.status === "planned") await c.query("DELETE FROM shop_price WHERE id = $1", [id]); else await c.query("UPDATE shop_price SET valid_to = $2 WHERE id = $1", [id, today()]);
}

// ── Kaufnachweis ──
export interface Purchase { receiptId: string; receipt: string; registerId: string; training: boolean; voided: boolean; at: Date; position: number; productId: string | null; number: string; name: string; quantity: string; left: string; unit: string; gross: string; serials: string[]; customer: string; invoice: string; /** letzter Tag der Herstellergarantie laut Artikelstamm */ warrantyUntil: string | null }
/** Verkaufte Positionen zu Seriennummer, Artikel, Kunde, Beleg oder Betrag; jedes Wort muss passen. Hilft, wenn der Kunde den Bon nicht mehr hat. */
export async function findPurchases(c: Client, q: string, page: string): Promise<Purchase[]> {
  const words = q.split(/\s+/).filter(Boolean).slice(0, 6).map((w) => w.replace(/[\\%_]/g, "\\$&"));
  return (await c.query(
    `SELECT r.id AS "receiptId", g.code || '-' || r.number AS receipt, r.register_id AS "registerId", r.training, EXISTS (SELECT 1 FROM cash_receipt v WHERE v.reverses_id = r.id) AS voided, r.finished_at AS at, l.position, l.product_id AS "productId", l.article AS number, l.name, l.quantity::text, l.unit, l.gross::text,
       (l.quantity + coalesce((SELECT sum(b.quantity) FROM cash_receipt_line b JOIN cash_receipt x ON x.id = b.receipt_id WHERE x.returns_id = r.id AND b.returns_position = l.position), 0))::text AS left,
       coalesce(s.list, '{}') AS serials, r.partner_name AS customer, r.invoice_number AS invoice, ((r.finished_at AT TIME ZONE 'Europe/Berlin')::date + make_interval(months => p.warranty_months))::date::text AS "warrantyUntil"
     FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id JOIN cash_register g ON g.id = r.register_id LEFT JOIN product p ON p.id = l.product_id
     LEFT JOIN LATERAL (SELECT array_agg(n.number ORDER BY n.number) AS list FROM invoice_item i JOIN billable_item v ON v.id = i.billable_item_id AND v.source_type = 'delivery_item' JOIN delivery_item_serial x ON x.item_id = v.source_id JOIN stock_serial n ON n.id = x.serial_id WHERE i.invoice_id = r.invoice_id AND i.position = l.position) s ON true
     WHERE r.kind = 'sale' AND r.status = 'finished' AND l.business_case = 'Umsatz'
       AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE NOT (l.name ILIKE '%' || w || '%' OR l.article ILIKE w || '%' OR coalesce(p.gtin, '') = w OR r.partner_name ILIKE '%' || w || '%' OR g.code || '-' || r.number ILIKE w OR coalesce(r.invoice_number, '') = w
         OR array_to_string(coalesce(s.list, '{}'), ' ') ILIKE '%' || w || '%' OR to_char(r.finished_at AT TIME ZONE 'Europe/Berlin', 'DD.MM.YYYY') LIKE w || '%' OR replace(r.gross::text, '.', ',') = w OR replace(l.gross::text, '.', ',') = w))
     ORDER BY r.finished_at DESC, l.position ${page}`, [words])).rows;
}
