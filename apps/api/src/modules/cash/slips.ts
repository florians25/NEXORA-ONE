import { add, isZero } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { nextNumber } from "../fields.ts";
import type { Item, SaleDiscount } from "../mobile/counter.ts";
import { assertVersion } from "../rest.ts";
import { actorName } from "../finance/base.ts";

// Kaufzettel: Der Verkäufer erfasst im Laden, der Kunde bezahlt mit dem Strichcode an der Kasse.
// Abholschein: bezahlt, aber die Ware gibt erst die Warenausgabe heraus.

export interface SlipInput { partnerId?: string; customerName?: string; pickup?: boolean; note?: string; items: Item[]; discount?: SaleDiscount }
export interface Priced { lines: { item: number; name: string; unit: string; gross: string; discount: string }[]; gross: string }
const given = (v?: string) => (v === undefined || isZero(v) ? null : v);

/** Ein Zettel hält fest, was dem Kunden genannt wurde. Gerechnet und gebucht wird an der Kasse. */
export async function saveSlip(c: Client, p: Principal, b: SlipInput, priced: Priced, unitGross: (string | null)[], known?: { id: string; ifMatch: string | undefined }): Promise<string> {
  let id = known?.id;
  const head = [b.partnerId ?? null, b.customerName?.trim() ?? "", b.pickup ?? false, b.note?.trim() ?? "", given(b.discount?.percent), given(b.discount?.gross), priced.gross];
  if (known) {
    const s = (await c.query("SELECT version, status FROM cash_slip WHERE id = $1 FOR UPDATE", [known.id])).rows[0];
    if (!s) throw new AppError(404, "NOT_FOUND");
    assertVersion(known.ifMatch, s.version);
    if (s.status !== "open") throw new AppError(409, "CASH_SLIP_SETTLED");
    await c.query("DELETE FROM cash_slip_item WHERE slip_id = $1", [known.id]);
    await c.query("UPDATE cash_slip SET partner_id = $2, customer_name = $3, pickup = $4, note = $5, discount_percent = $6, discount_gross = $7, gross = $8 WHERE id = $1", [known.id, ...head]);
  } else id = (await c.query("INSERT INTO cash_slip (tenant_id, number, partner_id, customer_name, pickup, note, discount_percent, discount_gross, gross) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [p.tenantId, await nextNumber(c, "cash_slip"), ...head])).rows[0].id as string;
  for (const [i, x] of b.items.entries()) {
    const own = priced.lines.filter((l) => l.item === i);
    await c.query(
      `INSERT INTO cash_slip_item (tenant_id, slip_id, position, product_id, name, own_name, own_price, quantity, unit, unit_gross, gross, tax_class, discount_percent, discount_gross, serials)
       VALUES ($1,$2,$3,$4, coalesce($5, (SELECT name FROM product WHERE id = $4)), $6,$7,$8, coalesce($9, (SELECT unit FROM product WHERE id = $4), ''), $10, $11::numeric, $12,$13,$14,$15)`,
      [p.tenantId, id, i + 1, x.productId ?? null, x.name?.trim() || null, Boolean(x.productId && x.name?.trim()), Boolean(x.productId && x.gross !== undefined), x.quantity, x.unit?.trim() || (x.productId ? null : "Stück"), x.gross ?? unitGross[i] ?? "0", add("0.00", ...own.map((l) => l.gross)), x.taxClass ?? null, given(x.discountPercent), given(x.discountGross), x.serials ?? []]);
  }
  return id!;
}

const SLIP = `SELECT s.id, s.number, s.status, s.partner_id AS "partnerId", coalesce(b.name, s.customer_name) AS "customerName", b.customer_number AS "customerNumber", s.pickup, s.note, s.discount_percent::text AS "discountPercent", s.discount_gross::text AS "discountGross", s.gross::text, s.created_by_name AS seller, s.created_at AS "createdAt", s.version,
  s.receipt_id AS "receiptId", g.code || '-' || r.number AS receipt, (SELECT count(*)::int FROM cash_slip_item i WHERE i.slip_id = s.id) AS positions FROM cash_slip s LEFT JOIN business_partner b ON b.id = s.partner_id LEFT JOIN cash_receipt r ON r.id = s.receipt_id LEFT JOIN cash_register g ON g.id = r.register_id`;
export interface SlipView { id: string; number: string; status: string; partnerId: string | null; customerName: string; customerNumber: string | null; pickup: boolean; note: string; discountPercent: string | null; discountGross: string | null; gross: string; seller: string; createdAt: Date; version: number; receiptId: string | null; receipt: string | null; positions: number
  items: { position: number; productId: string | null; number: string; gtin: string; name: string; ownName: boolean; ownPrice: boolean; quantity: string; unit: string; unitGross: string; gross: string; taxClass: string | null; discountPercent: string | null; discountGross: string | null; serials: string[]; serial: boolean; available: string | null; location: string }[] }
export async function viewSlip(c: Client, id: string): Promise<SlipView> {
  const s = (await c.query(`${SLIP} WHERE s.id = $1`, [id])).rows[0];
  if (!s) throw new AppError(404, "NOT_FOUND");
  return { ...s, items: (await c.query(
    `SELECT i.position, i.product_id AS "productId", coalesce(a.number, '') AS number, coalesce(a.gtin, '') AS gtin, i.name, i.own_name AS "ownName", i.own_price AS "ownPrice", i.quantity::text, i.unit, i.unit_gross::text AS "unitGross", i.gross::text, i.tax_class AS "taxClass", i.discount_percent::text AS "discountPercent", i.discount_gross::text AS "discountGross", i.serials, coalesce(a.tracking = 'serial', false) AS serial,
       CASE WHEN a.stocked THEN (SELECT available::text FROM stock_product_list l WHERE l.id = a.id) END AS available, ${PLACE("i.product_id")} AS location
     FROM cash_slip_item i LEFT JOIN product a ON a.id = i.product_id WHERE i.slip_id = $1 ORDER BY i.position`, [id])).rows };
}
/** Lagerplatz mit dem größten freien Bestand */
const PLACE = (product: string) => `coalesce((SELECT l.code FROM stock_balance x JOIN stock_location l ON l.id = x.location_id WHERE x.product_id = ${product} AND x.state = 'available' AND x.owner_id IS NULL AND x.quantity > 0 ORDER BY x.quantity DESC, l.code LIMIT 1), '')`;
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
export const listSlips = async (c: Client, q: string, status: string | null, page: string) => (await c.query(
  `${SLIP} WHERE ($1::text IS NULL OR s.status = $1) AND ($2 = '' OR s.number ILIKE $3 OR s.customer_name ILIKE $3 OR b.name ILIKE $3 OR s.created_by_name ILIKE $3) ORDER BY s.created_at DESC, s.id ${page}`, [status, q, like(q)])).rows;
export async function cancelSlip(c: Client, id: string, ifMatch: string | undefined) {
  const s = (await c.query("SELECT version, status FROM cash_slip WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!s) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, s.version);
  if (s.status !== "open") throw new AppError(409, "CASH_SLIP_SETTLED");
  await c.query("UPDATE cash_slip SET status = 'cancelled' WHERE id = $1", [id]);
}

/** Vor dem Buchen: Der Zettel muss offen sein. Zwei Kassen können ihn nicht beide kassieren. */
export async function lockSlip(c: Client, id: string): Promise<{ pickup: boolean; customer_name: string }> {
  const s = (await c.query("SELECT status, pickup, customer_name FROM cash_slip WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!s) throw validationError([{ field: "slipId", code: "REFERENCE_INVALID" }]);
  if (s.status !== "open") throw new AppError(409, "CASH_SLIP_SETTLED");
  return s;
}
/** Solange der ganze Laden übt, gilt ein kassierter Zettel auch dort als abgegolten. Neben einer echten Kasse verbraucht eine Übung keinen Zettel: Der Kunde muss ihn noch bezahlen können. */
export const sellsLive = async (c: Client) => (await c.query("SELECT 1 FROM cash_register WHERE active AND mode = 'live' LIMIT 1")).rowCount! > 0;
export const settleSlip = (c: Client, id: string, receiptId: string) => c.query("UPDATE cash_slip SET status = 'paid', receipt_id = $2 WHERE id = $1", [id, receiptId]);

// ── Abholung ──
export async function createPickup(c: Client, p: Principal, receiptId: string, customerName: string, note: string) {
  await c.query("INSERT INTO cash_pickup (tenant_id, number, receipt_id, customer_name, note) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, await nextNumber(c, "cash_pickup"), receiptId, customerName.trim().slice(0, 200), note.trim()]);
}
const PICKUP = `SELECT a.id, a.number, a.status, a.receipt_id AS "receiptId", g.code || '-' || r.number AS receipt, r.training, a.customer_name AS "customerName", a.note, a.collected_by AS "collectedBy", a.done_at AS "doneAt", a.done_by_name AS "doneBy", a.created_by_name AS "createdBy", a.created_at AS "createdAt", a.version
  FROM cash_pickup a JOIN cash_receipt r ON r.id = a.receipt_id JOIN cash_register g ON g.id = r.register_id`;
export interface PickupView { id: string; number: string; status: string; receiptId: string; receipt: string; training: boolean; customerName: string; note: string; collectedBy: string; doneAt: Date | null; doneBy: string; createdBy: string; createdAt: Date; version: number; items: { position: number; number: string; gtin: string; name: string; quantity: string; unit: string; serials: string[]; location: string }[] }
/** Herausgegeben wird, was verkauft und nicht schon zurückgenommen ist; Leistungen und Gutscheine stehen nicht darauf. */
export async function viewPickup(c: Client, id: string): Promise<PickupView> {
  const a = (await c.query(`${PICKUP} WHERE a.id = $1`, [id])).rows[0];
  if (!a) throw new AppError(404, "NOT_FOUND");
  const items = (await c.query(
    `SELECT * FROM (SELECT l.position, l.article AS number, coalesce(p.gtin, '') AS gtin, l.name, (l.quantity + coalesce((SELECT sum(b.quantity) FROM cash_receipt_line b JOIN cash_receipt r ON r.id = b.receipt_id WHERE r.returns_id = l.receipt_id AND b.returns_position = l.position), 0)) AS amount, l.unit,
       ARRAY(SELECT s.number FROM cash_receipt r JOIN invoice_item i ON i.invoice_id = r.invoice_id AND i.position = l.position JOIN billable_item v ON v.id = i.billable_item_id AND v.source_type = 'delivery_item' JOIN delivery_item_serial x ON x.item_id = v.source_id JOIN stock_serial s ON s.id = x.serial_id WHERE r.id = l.receipt_id ORDER BY s.number) AS serials,
       coalesce((SELECT string_agg(DISTINCT o.code, ', ') FROM cash_receipt r JOIN invoice_item i ON i.invoice_id = r.invoice_id AND i.position = l.position JOIN billable_item v ON v.id = i.billable_item_id AND v.source_type = 'delivery_item' JOIN delivery_item d ON d.id = v.source_id JOIN stock_location o ON o.id = d.location_id WHERE r.id = l.receipt_id), '') AS location
     FROM cash_receipt_line l LEFT JOIN product p ON p.id = l.product_id WHERE l.receipt_id = $1 AND l.business_case = 'Umsatz' AND (p.id IS NULL OR p.kind = 'goods')) x WHERE amount > 0 ORDER BY position`, [a.receiptId])).rows;
  return { ...a, items: items.map(({ amount, ...i }) => ({ ...i, quantity: amount })) };
}
export const listPickups = async (c: Client, q: string, status: string | null, page: string) => (await c.query(`${PICKUP} WHERE ($1::text IS NULL OR a.status = $1) AND ($2 = '' OR a.number ILIKE $3 OR a.customer_name ILIKE $3 OR g.code || '-' || r.number = upper($2)) ORDER BY a.created_at DESC, a.id ${page}`, [status, q, like(q)])).rows;
export async function handOutPickup(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: { collectedBy: string; note?: string }) {
  const a = (await c.query("SELECT version, status, note FROM cash_pickup WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!a) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, a.version);
  if (a.status !== "open") throw new AppError(409, "CASH_PICKUP_DONE");
  await c.query("UPDATE cash_pickup SET status = 'done', done_at = now(), done_by_name = $2, collected_by = $3, note = $4 WHERE id = $1", [id, await actorName(c, p), b.collectedBy.trim(), b.note?.trim() || a.note]);
}
/** Ein stornierter Verkauf wird nicht mehr herausgegeben */
export const cancelPickup = (c: Client, receiptId: string) => c.query("UPDATE cash_pickup SET status = 'cancelled' WHERE receipt_id = $1 AND status = 'open'", [receiptId]);
