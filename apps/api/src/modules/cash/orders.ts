import { add, compare, divide, isZero, multiply, salesTotals, taxRateOn, type TaxClass } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { createDraft, deductAdvances, insertItem, recalculate, smallBusinessOn } from "../finance/invoices.ts";
import { saleLines, type Item, type SaleDiscount } from "../mobile/counter.ts";
import { createWalkIn, type NewCustomer } from "../repair/intake.ts";
import { loadItems, lockDocument, toLine, transferItems } from "../sales/documents.ts";
import { completeDelivery, openOrder, resolveLines } from "../supply/deliveries.ts";
import { coverOrder } from "../supply/parts-flow.ts";
import { today } from "../supply/core.ts";

// Ware für Kunden bestellen und später an der Kasse abrechnen. Der Kundenauftrag ist derselbe wie im Vertrieb:
// Reservierung, Bestellvorschlag, Wareneingang und Lieferung laufen dort weiter; hier kommen nur Anzahlung und Zahlung bei Abholung dazu.

export interface ShopOrderInput { partnerId?: string; customer?: NewCustomer; items: Item[]; discount?: SaleDiscount; deliveryDate?: string | null; note?: string }
export async function createShopOrder(odata: ODataService, c: Client, p: Principal, b: ShopOrderInput): Promise<string> {
  // Ohne Namen weiß später niemand, für wen die Ware ist
  if (!b.partnerId && !b.customer) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
  if (b.items.some((i) => i.serials?.length)) throw validationError([{ field: "items", code: "CASH_ORDER_SERIAL" }]);
  const partnerId = b.partnerId ?? (await createWalkIn(odata, c, p, b.customer!)).partnerId;
  const partner = (await c.query("SELECT payment_term_id FROM business_partner WHERE id = $1 AND is_customer AND status = 'active' AND merged_into_id IS NULL AND NOT counter_customer", [partnerId])).rows[0];
  if (!partner) throw validationError([{ field: "partnerId", code: "REFERENCE_INVALID" }]);
  const day = await today(c), { lines } = await saleLines(c, b, partnerId, day);
  const order = await openOrder(c, p, { partnerId, title: "Bestellung im Laden", paymentTermId: partner.payment_term_id, day }, lines);
  // Die Ware kommt erst noch: ein gewöhnlicher Kundenauftrag, kein Nebenprodukt einer Lieferung
  await c.query("UPDATE sales_document SET from_delivery = false, delivery_date = $2, internal_note = $3 WHERE id = $1", [order.id, b.deliveryDate ?? null, b.note?.trim() ?? ""]);
  await coverOrder(c, p, order.id, order.number, partnerId, "Bestellung im Laden");
  return order.id;
}

const ADVANCES = `SELECT a.id, a.number, a.gross_total::text AS gross, coalesce(o.open_amount, 0)::text AS open FROM invoice a LEFT JOIN open_item o ON o.invoice_id = a.id
  WHERE a.kind = 'advance' AND a.status = 'issued' AND a.reference_type = 'order' AND a.reference_id = $1 AND NOT EXISTS (SELECT 1 FROM invoice_deduction d WHERE d.advance_id = a.id AND d.released_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM invoice s WHERE s.corrects_id = a.id AND s.status = 'issued' AND s.kind = 'cancellation') ORDER BY a.number`;
const LIST = `SELECT d.id, d.number, b.id AS "partnerId", b.name AS "partnerName", b.phone, d.document_date::text AS date, d.delivery_date::text AS "deliveryDate", 
    EXISTS (SELECT 1 FROM sales_item_supply s WHERE s.document_id = d.id AND s.open > 0) AS goods,
    coalesce((SELECT bool_and(s.open <= s.reserved) FROM sales_item_supply s WHERE s.document_id = d.id AND s.open > 0), false) AS ready
  FROM sales_document d JOIN business_partner b ON b.id = d.partner_id WHERE d.kind = 'order' AND d.status = 'open'`;
export async function listShopOrders(c: Client, q: string, page: string) {
  return grossed(c, (await c.query(`${LIST} AND ($1 = '' OR d.number ILIKE $2 OR b.name ILIKE $2 OR b.customer_number ILIKE $2 OR b.phone ILIKE $2) ORDER BY ready DESC, d.delivery_date NULLS LAST, d.number DESC ${page}`, [q, `%${q.replace(/[\\%_]/g, "\\$&")}%`])).rows);
}
/** Endbetrag mit Steuer wie auf der Auftragsbestätigung */
async function grossed<T extends { id: string }>(c: Client, rows: T[]): Promise<(T & { gross: string })[]> {
  const out = [];
  for (const r of rows) { const d = (await c.query("SELECT discount_percent::text, coalesce(delivery_date, document_date)::text AS day FROM sales_document WHERE id = $1", [r.id])).rows[0] as { discount_percent: string; day: string };
    out.push({ ...r, gross: salesTotals((await loadItems(c, r.id)).map(toLine), d.discount_percent, d.day, await smallBusinessOn(c, d.day)).gross }); }
  return out;
}
export interface ShopOrder { id: string; number: string; partnerId: string; partnerName: string; phone: string; date: string; deliveryDate: string | null; gross: string; goods: boolean; ready: boolean; items: { id: string; productId: string | null; number: string; name: string; unit: string; serial: boolean; quantity: string; delivered: string; /** noch zu liefern */ open: string; /** davon jetzt da: reserviert oder frei */ ready: string; onOrder: string; expectedOn: string | null }[]; advances: { id: string; number: string; gross: string; open: string }[] }
export async function viewShopOrder(c: Client, id: string): Promise<ShopOrder> {
  const [d] = await grossed(c, (await c.query(`${LIST} AND d.id = $1`, [id])).rows as Omit<ShopOrder, "gross" | "items" | "advances">[]);
  if (!d) throw new AppError(404, "NOT_FOUND");
  const items = (await c.query(
    `SELECT i.id, i.product_id AS "productId", coalesce(a.number, '') AS number, i.name, i.unit, coalesce(a.tracking = 'serial', false) AS serial, i.quantity::text, coalesce(s.delivered, 0)::text AS delivered, coalesce(s.open, 0)::text AS open,
       least(coalesce(s.open, 0), coalesce(s.reserved, 0) + greatest(coalesce((SELECT available FROM stock_product_list l WHERE l.id = i.product_id), 0), 0))::text AS ready, coalesce(s.on_order, 0)::text AS "onOrder",
       (SELECT min(coalesce(x.expected_on, o.expected_on))::text FROM purchase_order_item x JOIN purchase_order o ON o.id = x.order_id WHERE x.sales_item_id = i.id AND o.status NOT IN ('completed', 'cancelled')) AS "expectedOn"
     FROM sales_item i LEFT JOIN product a ON a.id = i.product_id LEFT JOIN sales_item_supply s ON s.id = i.id WHERE i.document_id = $1 AND i.kind = 'item' AND (NOT i.optional OR i.selected) ORDER BY i.position`, [id])).rows;
  return { ...d, items, advances: (await c.query(ADVANCES, [id])).rows };
}

const payable = (c: Client, id: string, payment: string) => c.query("UPDATE invoice SET ship_to_country = 'DE', payment_method = $2, net_days = 0, discount_days = 0, terms_discount_percent = 0 WHERE id = $1", [id, payment]);

export interface OrderSale { orderId: string; items?: { salesItemId: string; quantity: string; serials?: string[] }[] }
/** Ware eines Kundenauftrags herausgeben und abrechnen: Lieferung, Rechnungsentwurf und der Abzug geleisteter Anzahlungen, sobald alles geliefert ist. */
export async function orderInvoice(c: Client, p: Principal, b: OrderSale, payment: string): Promise<{ invoiceId: string }> {
  const d = await lockDocument(c, b.orderId, "order"), day = await today(c);
  if (d.status !== "open") throw new AppError(409, "SALES_LOCKED");
  const order = await viewShopOrder(c, d.id);
  const goods: { salesItemId: string; quantity: string; serials?: string[] }[] = b.items ?? order.items.filter((i) => !isZero(i.ready)).map((i) => ({ salesItemId: i.id, quantity: i.ready }));
  for (const [i, x] of goods.entries()) {
    const line = order.items.find((o) => o.id === x.salesItemId);
    if (!line) throw validationError([{ field: `order/items/${i}/salesItemId`, code: "REFERENCE_INVALID" }]);
    if (line.serial && compare(x.quantity, String(x.serials?.length ?? 0)) !== 0) throw validationError([{ field: `order/items/${i}/serials`, code: "SERIAL_REQUIRED" }]);
  }
  // Leistungen des Auftrags, etwa die Einrichtung, rechnet die Kasse mit ab
  if ((await c.query("SELECT 1 FROM sales_item i JOIN sales_item_progress g ON g.id = i.id LEFT JOIN product a ON a.id = i.product_id WHERE i.document_id = $1 AND i.kind = 'item' AND (NOT i.optional OR i.selected) AND NOT coalesce(a.stocked, false) AND g.billed_quantity < i.quantity AND g.billed_percent = 0 LIMIT 1", [d.id])).rowCount)
    await transferItems(c, p, d, "rest", day, day);
  if (goods.length) await completeDelivery(c, p, { partnerId: d.partner_id, siteId: null, salesDocumentId: d.id, deliveredOn: day, shipping: "pickup", items: await resolveLines(c, p, [d.id], goods) });
  const billables = (await c.query("SELECT id FROM billable_item WHERE reference_type = 'order' AND reference_id = $1 AND status = 'open' ORDER BY created_at, id", [d.id])).rows.map((r) => r.id as string);
  if (!billables.length) throw new AppError(409, "CASH_ORDER_EMPTY");
  const advances = (await c.query(ADVANCES, [d.id])).rows as ShopOrder["advances"], rest = (await c.query("SELECT 1 FROM sales_item_supply WHERE document_id = $1 AND open > 0 LIMIT 1", [d.id])).rowCount;
  // Eine nicht bezahlte Anzahlung wird nicht abgezogen; sie ist zuerst zu kassieren
  if (!rest && advances.some((a) => !isZero(a.open))) throw new AppError(409, "CASH_ORDER_ADVANCE");
  const deduct = !rest && advances.length > 0;
  const invoiceId = await createDraft(c, p, { partnerId: d.partner_id, kind: deduct ? "final" : "invoice", title: `Auftrag ${d.number}`, billableItemIds: billables, reference: { type: "order", id: d.id, label: d.number } });
  await payable(c, invoiceId, payment);
  if (deduct) await deductAdvances(c, p, { id: invoiceId, partner_id: d.partner_id }, advances.map((a) => a.id));
  await recalculate(c, p, invoiceId);
  return { invoiceId };
}

/** Anzahlung als Abschlagsrechnung: Die Umsatzsteuer entsteht mit der Zahlung, die Schlussrechnung zieht beides wieder ab. */
export async function depositInvoice(c: Client, p: Principal, b: { orderId: string; gross: string }, payment: string): Promise<{ invoiceId: string }> {
  const d = await lockDocument(c, b.orderId, "order"), day = await today(c), field = "deposit/gross";
  if (d.status !== "open") throw new AppError(409, "SALES_LOCKED");
  const classes = (await c.query("SELECT DISTINCT tax_class FROM sales_item WHERE document_id = $1 AND kind = 'item' AND (NOT optional OR selected)", [d.id])).rows.map((r) => r.tax_class as TaxClass);
  // Bei gemischten Steuersätzen müsste die Anzahlung aufgeteilt werden; das entscheidet eine Abschlagsrechnung im Büro
  if (classes.length !== 1) throw new AppError(422, "CASH_DEPOSIT_TAX");
  const order = await viewShopOrder(c, d.id), before = add("0.00", ...order.advances.map((a) => a.gross));
  if (compare(b.gross, "0") <= 0) throw validationError([{ field, code: "INVALID_VALUE" }]);
  if (compare(add(before, b.gross), order.gross) > 0) throw validationError([{ field, code: "CASH_DEPOSIT_HIGH" }]);
  const rate = (await smallBusinessOn(c, day)) ? "0" : taxRateOn(classes[0]!, day);
  const invoiceId = await createDraft(c, p, { partnerId: d.partner_id, kind: "advance", title: `Anzahlung zum Auftrag ${d.number}`, reference: { type: "order", id: d.id, label: d.number } });
  await insertItem(c, p, invoiceId, d.partner_id, { position: 1, name: `Anzahlung zum Auftrag ${d.number}`, quantity: "1", unit: "pauschal", unitCode: "LS", unitPrice: divide(multiply([b.gross, "100"]), add("100", rate), 2), serviceFrom: day, serviceTo: day, taxClass: classes[0]!, supply: "goods" });
  await payable(c, invoiceId, payment);
  await recalculate(c, p, invoiceId);
  return { invoiceId };
}
