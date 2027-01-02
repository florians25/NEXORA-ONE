import type { FastifyInstance } from "fastify";
import { add, compare, exceeds, isQuantity, isPrice, lineAmount, netUnitPrice, orderQuantity, percentOf, subtract, TAX_CLASSES, taxRateOn, type TaxClass } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { audit } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { type DocumentRef, linkDocuments } from "../erp.ts";
import { flag, nextNumber, prop } from "../fields.ts";
import { pdfCollection } from "../finance/ledger.ts";
import { PRICED } from "../form.ts";
import { assertVersion, idList, idOf, idParams, uuid } from "../rest.ts";
import { requestDocumentApproval } from "../workflow/approvals.ts";
import { SUPPLIER_HEAD,
  actorName, at, batchId, batchSchema, book, day, findSerials, guid, int, invalid, listSet, loadProduct, locationOfKind, money, newSerials, noteSchema, nullableDay, nullableUuid, once, openReservations, percentSchema, priceSchema, qty,
  quantitySchema, releaseReservation, reserveStock, reverseMovement, serialsSchema, str, today, type BatchInput, type Booking, type StockProduct,
} from "./core.ts";
import { announceArrival } from "./arrival.ts";
import { agreementItems, checkCalled, useAgreements } from "./calloffs.ts";
import { completeDelivery } from "./deliveries.ts";
import { dropAnnounced, expectedInbound, ORDER_INBOUND, reopenInbound, settleInbound } from "./inbound.ts";
import { repairsAfterReceipt } from "../repair/continue.ts";
import { logEvent, touch } from "../repair/core.ts";
import { supplierLink } from "./supplier-link.ts";
import { confirmSchema, mailText, mailToSupplier, supplierAddress, supplyMails } from "./mail.ts";
import { loadReplies } from "./replies.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";

export const purchasingModel: Model = {
  PurchaseOrders: listSet("PurchaseOrders", "PurchaseOrder", "purchase_order_list", "purchase.read", ["Number", "SupplierName", "Reference"], "CreatedAt desc", {
    Number: str("number", 20), Version: prop("version", "Edm.Int32"), Revision: int("revision"), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"), Status: str("status", 20), OrderDate: day("order_date"), ExpectedOn: day("expected_on"), ConfirmedOn: day("confirmed_on"),
    AnnouncedOn: day("announced_on"), NetTotal: money("net_total"), Currency: str("currency", 3), CreatedByName: str("created_by_name"), Direct: flag("direct"), Items: int("items"), OpenItems: int("open_items"), ReceivedPercent: int("received_percent"),
    Overdue: flag("overdue"), Reference: str("reference"), NewReplies: int("new_replies"), Content: str("content"), ConfirmationNumber: str("confirmation_number"), Announced: flag("announced"), CreatedAt: at("created_at"), UpdatedAt: at("updated_at"),
  }),
  PurchaseRequests: listSet("PurchaseRequests", "PurchaseRequest", "purchase_request_list", "stock.read", ["Name", "ProductNumber", "SupplierName", "Reference", "Note"], "CreatedAt desc", {
    ProductID: guid("product_id"), ProductNumber: str("product_number", 20), Name: str("name"), Quantity: qty("quantity"), Unit: str("unit", 20), NeededOn: day("needed_on"), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"),
    Source: str("source", 20), SalesDocumentID: guid("sales_document_id"), ServiceOrderID: guid("service_order_id"), RepairOrderID: guid("repair_order_id"), Reference: str("reference", 20), Note: str("note", 2000), Status: str("status", 20), OrderID: guid("order_id"), OrderNumber: str("order_number", 20), InquiryNumber: str("inquiry_number", 20),
    CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
  GoodsReceipts: listSet("GoodsReceipts", "GoodsReceipt", "goods_receipt_list", "stock.read", ["Number", "OrderNumber", "SupplierName", "SupplierNote"], "CreatedAt desc", {
    Number: str("number", 20), Kind: str("kind", 20), OrderID: guid("order_id"), OrderNumber: str("order_number", 20), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"), SupplierNote: str("supplier_note"), DeliveredOn: day("delivered_on"),
    Items: int("items"), Content: str("content"), Pending: int("pending"), Reversed: flag("reversed"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

interface Order {
  id: string; version: number; number: string; revision: number; supplier_id: string; status: string; net_total: string; created_by: string | null; ship_partner_id: string | null; ship_site_id: string | null; sales_document_id: string | null;
}
export async function lockPurchase(c: Client, orderId: string, ifMatch?: string | undefined, check = true): Promise<Order> {
  const { rows } = await c.query("SELECT *, net_total::text AS net_total FROM purchase_order WHERE id = $1 FOR UPDATE", [orderId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  if (check) assertVersion(ifMatch, rows[0].version);
  return rows[0];
}
const inState = (order: Order, ...states: string[]) => { if (!states.includes(order.status)) throw new AppError(409, "STATE_INVALID"); };

interface ItemInput {
  /** Bestehende Position: behält Kennung, Bedarf und Projektbezug */
  id?: string;
  productId?: string | null; name?: string; description?: string; supplierNumber?: string; manufacturerNumber?: string; quantity: string; unit?: string; unitPrice?: string; discountPercent?: string; taxClass?: TaxClass; expectedOn?: string | null; salesItemId?: string | null; costCenterId?: string | null;
  requestIds?: string[];
  /** Position der Rahmenvereinbarung, aus der abgerufen wird; ohne Angabe bleibt der bisherige Bezug, null löst ihn */
  agreementItemId?: string | null;
}
interface OrderInput {
  supplierId: string; contactId?: string | null; expectedOn?: string | null; paymentTermId?: string | null; note?: string; internalNote?: string; shipPartnerId?: string | null; shipSiteId?: string | null; salesDocumentId?: string | null; items: ItemInput[];
}
type HeadInput = Omit<OrderInput, "items"> & { items?: ItemInput[] };
/** Netto, Umsatzsteuer je Satz und Gesamt einer Bestellung */
function orderTotals(lines: { net: string; taxClass: TaxClass }[], day: string) {
  const nets = new Map<string, string>();
  for (const l of lines) { const rate = taxRateOn(l.taxClass, day); nets.set(rate, add(nets.get(rate) ?? "0.00", l.net)); }
  const taxes = [...nets].filter(([rate]) => rate !== "0").map(([rate, net]) => ({ rate, net, tax: percentOf(net, rate) }));
  const net = add("0.00", ...lines.map((l) => l.net));
  return { net, taxes, gross: add(net, ...taxes.map((x) => x.tax)) };
}
/** Bestellmenge nach Mindestmenge und Verpackung des Lieferanten; null, wenn die Menge schon passt */
const suggestedQuantity = (quantity: string, offer: { minimum: string; pack: string } | undefined) => {
  if (!offer) return null;
  const fits = orderQuantity(quantity, offer.minimum, offer.pack);
  return compare(fits, quantity) === 0 ? null : fits;
};
/**
 * Schreibt die Positionen eines Entwurfs. Genannte Positionen werden fortgeschrieben, damit Bedarf und Projekt weiter auf sie zeigen; die übrigen entfallen.
 * Preis und Nummer kommen ohne Angabe aus dem Lieferantenartikel.
 */
async function writeItems(c: Client, p: Principal, orderId: string, b: OrderInput) {
  const before = new Map((await c.query("SELECT id, product_id, quantity::text, agreement_item_id FROM purchase_order_item WHERE order_id = $1", [orderId])).rows.map((r) => [r.id as string, r]));
  const known = new Set(before.keys()), kept = new Set<string>();
  for (const [index, x] of b.items.entries()) {
    if (!x.id) continue;
    if (!known.has(x.id) || kept.has(x.id)) throw invalid(`items/${index}/id`, "REFERENCE_INVALID");
    kept.add(x.id);
  }
  const gone = [...known].filter((id) => !kept.has(id));
  if (gone.length) {
    if ((await c.query("SELECT 1 FROM project_commitment WHERE order_item_id = ANY($1::uuid[]) UNION ALL SELECT 1 FROM supplier_invoice_item WHERE order_item_id = ANY($1::uuid[]) LIMIT 1", [gone])).rowCount) throw new AppError(409, "PURCHASE_ITEM_USED");
    await c.query("DELETE FROM inbound_delivery_item WHERE order_item_id = ANY($1::uuid[])", [gone]);
    await c.query("UPDATE purchase_request SET status = 'open', order_item_id = NULL WHERE order_item_id = ANY($1::uuid[])", [gone]);
    await c.query("DELETE FROM purchase_order_item WHERE id = ANY($1::uuid[])", [gone]);
  }
  const agreed = await agreementItems(c, b.supplierId, b.items.map((x) => {
    const old = x.id ? before.get(x.id) : undefined;
    return { productId: x.productId ?? null, quantity: x.quantity, wanted: x.agreementItemId, old: old && old.product_id === (x.productId ?? null) ? { itemId: old.agreement_item_id, quantity: old.quantity } : null };
  }));
  let total = "0.00";
  for (const [index, x] of b.items.entries()) {
    if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
    const frame = agreed[index];
    const product = x.productId ? await loadProduct(c, x.productId) : null;
    const name = x.name?.trim() || product?.name;
    if (!name) throw invalid(`items/${index}/name`, "REQUIRED");
    const offer = product ? (await c.query("SELECT supplier_price(id, $3)::text AS price, supplier_number FROM product_supplier WHERE product_id = $1 AND supplier_id = $2", [product.id, b.supplierId, x.quantity])).rows[0] : null;
    const price = x.unitPrice ?? frame?.price ?? offer?.price ?? product?.purchase_price ?? "0", discount = x.discountPercent ?? "0";
    if (!isPrice(price)) throw invalid(`items/${index}/unitPrice`);
    if (x.salesItemId && !(await c.query("SELECT 1 FROM sales_item i JOIN sales_document d ON d.id = i.document_id WHERE i.id = $1 AND d.kind = 'order' AND d.status = 'open' AND i.product_id = $2", [x.salesItemId, x.productId ?? null])).rowCount) throw invalid(`items/${index}/salesItemId`, "REFERENCE_INVALID");
    const net = lineAmount(x.quantity, price, discount);
    total = add(total, net);
    const values = [orderId, index + 1, product?.id ?? null, x.supplierNumber ?? offer?.supplier_number ?? "", name.slice(0, 200), x.description || (x.id ? "" : product?.purchase_text ?? ""), x.quantity, x.unit?.trim() || product?.unit || "Stück", price, discount, net, x.taxClass ?? product?.tax_class ?? "standard",
      x.expectedOn ?? null, x.salesItemId ?? null, x.costCenterId ?? null, (x.manufacturerNumber ?? product?.manufacturer_number ?? "").trim(), frame?.id ?? null];
    // Eine geänderte Fassung ist noch nicht bestätigt
    const { rows } = x.id
      ? await c.query(
        `UPDATE purchase_order_item SET position = $2, product_id = $3, supplier_number = $4, name = $5, description = $6, quantity = $7, unit = $8, unit_price = $9, discount_percent = $10, net_amount = $11, tax_class = $12, expected_on = $13, sales_item_id = $14, cost_center_id = $15, manufacturer_number = $16, agreement_item_id = $17,
                confirmed_quantity = NULL, confirmed_on = NULL, confirmed_price = NULL, closed_quantity = 0, close_reason = '' WHERE order_id = $1 AND id = $18 RETURNING id`, [...values, x.id])
      : await c.query(
        `INSERT INTO purchase_order_item (order_id, position, product_id, supplier_number, name, description, quantity, unit, unit_price, discount_percent, net_amount, tax_class, expected_on, sales_item_id, cost_center_id, manufacturer_number, agreement_item_id, tenant_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`, [...values, p.tenantId]);
    if (x.requestIds?.length) await c.query("UPDATE purchase_request SET status = 'ordered', order_item_id = $2 WHERE id = ANY($1::uuid[]) AND status = 'open'", [x.requestIds, rows[0].id]);
  }
  await checkCalled(c, agreed);
  await c.query("UPDATE purchase_order SET net_total = $2 WHERE id = $1", [orderId, total]);
}
/** Positionen im gespeicherten Stand, um nur den Kopf zu ändern; ein Abruf behält seinen Bezug, solange der Lieferant bleibt */
const currentItems = async (c: Client, orderId: string): Promise<ItemInput[]> => (await c.query(
  `SELECT id, product_id AS "productId", name, description, supplier_number AS "supplierNumber", manufacturer_number AS "manufacturerNumber", quantity::text, unit, unit_price::text AS "unitPrice", discount_percent::text AS "discountPercent", tax_class AS "taxClass", expected_on::text AS "expectedOn", sales_item_id AS "salesItemId", cost_center_id AS "costCenterId"
   FROM purchase_order_item WHERE order_id = $1 ORDER BY position`, [orderId])).rows;
/** Direktlieferung: gleicher Artikel im Kundenauftrag, sonst fehlte der Bezug für Lieferschein und Berechnung */
async function assignSales(c: Client, b: OrderInput) {
  if (!b.shipPartnerId || !b.salesDocumentId) return;
  const { rows } = await c.query("SELECT id, product_id FROM sales_item WHERE document_id = $1 AND product_id IS NOT NULL ORDER BY position", [b.salesDocumentId]);
  for (const [index, x] of b.items.entries()) {
    if (rows.some((r) => r.id === x.salesItemId && r.product_id === x.productId)) continue;
    x.salesItemId = rows.find((r) => r.product_id === x.productId)?.id ?? null;
    if (!x.salesItemId) throw invalid(`items/${index}/salesItemId`, "NOT_IN_SALES_ORDER");
  }
}
async function checkHead(c: Client, b: OrderInput) {
  if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [b.supplierId])).rowCount) throw invalid("supplierId", "REFERENCE_INVALID");
  if (b.shipPartnerId && !b.salesDocumentId) throw invalid("salesDocumentId", "REQUIRED");
  if (!b.shipPartnerId && (b.shipSiteId || b.salesDocumentId)) throw invalid("shipPartnerId", "REQUIRED");
  // Direktlieferung: jede Position gehört zu genau diesem Kundenauftrag, sonst ließe sich die Lieferung nicht zuordnen
  if (b.shipPartnerId && b.items.length) {
    const ids = b.items.map((i) => i.salesItemId);
    const known = ids.every(Boolean) ? (await c.query("SELECT count(DISTINCT id)::int AS n FROM sales_item WHERE document_id = $1 AND partner_id = $2 AND id = ANY($3::uuid[])", [b.salesDocumentId, b.shipPartnerId, ids])).rows[0].n : 0;
    if (known !== new Set(ids).size || !known) throw invalid("items", "REFERENCE_INVALID");
  }
}
export async function createPurchaseOrder(c: Client, p: Principal, b: OrderInput): Promise<{ id: string; number: string }> {
  await assignSales(c, b);
  await checkHead(c, b);
  const number = await nextNumber(c, "purchase_order");
  const { rows } = await c.query(
    `INSERT INTO purchase_order (tenant_id, number, supplier_id, contact_id, order_date, expected_on, payment_term_id, note, internal_note, ship_partner_id, ship_site_id, sales_document_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [p.tenantId, number, b.supplierId, b.contactId ?? null, await today(c), b.expectedOn ?? null, b.paymentTermId ?? null, b.note ?? "", b.internalNote ?? "", b.shipPartnerId ?? null, b.shipSiteId ?? null, b.salesDocumentId ?? null]);
  await writeItems(c, p, rows[0].id, b);
  for (const id of new Set((await c.query("SELECT DISTINCT s.document_id FROM purchase_order_item i JOIN sales_item s ON s.id = i.sales_item_id WHERE i.order_id = $1", [rows[0].id])).rows.map((r) => r.document_id as string)))
    await linkDocuments(c, p, { type: "order", id }, { type: "purchase_order", id: rows[0].id });
  for (const f of (await c.query("SELECT DISTINCT kind, document_id FROM purchase_item_reference WHERE order_id = $1 AND kind <> 'order'", [rows[0].id])).rows) await linkDocuments(c, p, { type: f.kind, id: f.document_id }, { type: "purchase_order", id: rows[0].id });
  for (const f of (await c.query("SELECT DISTINCT a.agreement_id AS id FROM purchase_order_item i JOIN purchase_agreement_item a ON a.id = i.agreement_item_id WHERE i.order_id = $1", [rows[0].id])).rows) await linkDocuments(c, p, { type: "purchase_agreement", id: f.id }, { type: "purchase_order", id: rows[0].id });
  return { id: rows[0].id, number };
}

/** Beendet eine Bestellung ohne offene Menge und öffnet sie wieder, sobald durch Rücksendung oder Storno etwas fehlt. */
export async function refreshOrder(c: Client, orderId: string) {
  await c.query(
    `UPDATE purchase_order o SET status = CASE WHEN x.open THEN 'ordered' ELSE 'completed' END FROM (SELECT coalesce(bool_or(open > 0), false) AS open FROM purchase_order_item_progress WHERE order_id = $1) x
     WHERE o.id = $1 AND o.status IN ('ordered', 'completed') AND (o.status = 'ordered') <> x.open`, [orderId]);
  await dropAnnounced(c, orderId);
}

async function paper(c: Client, p: Principal, orderId: string, draft: boolean): Promise<{ content: PaperContent; revision: number }> {
  const o = (await c.query(
    `SELECT o.*, o.order_date::text AS ordered_on, o.expected_on::text AS expected, o.net_total::text AS net, b.name AS supplier, b.name_addition, b.supplier_number, trim(k.first_name || ' ' || k.last_name) AS contact, t.name AS term, s.street, s.postal_code, s.city, s.country,
            sb.name AS ship_name, ss.name AS ship_site, ss.street AS ship_street, ss.postal_code AS ship_zip, ss.city AS ship_city
     FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id LEFT JOIN contact k ON k.id = o.contact_id LEFT JOIN payment_term t ON t.id = o.payment_term_id
     LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_primary DESC, s.created_at LIMIT 1) s ON true
     LEFT JOIN business_partner sb ON sb.id = o.ship_partner_id LEFT JOIN site ss ON ss.id = o.ship_site_id WHERE o.id = $1`, [orderId])).rows[0];
  const items = (await c.query("SELECT i.*, i.quantity::text AS q, i.unit_price::text AS price, i.discount_percent::text AS discount, i.net_amount::text AS net, i.expected_on::text AS expected, p.number AS own, a.number AS agreement, a.supplier_reference AS theirs FROM purchase_order_item i LEFT JOIN product p ON p.id = i.product_id LEFT JOIN purchase_agreement_item ai ON ai.id = i.agreement_item_id LEFT JOIN purchase_agreement a ON a.id = ai.agreement_id WHERE i.order_id = $1 ORDER BY i.position", [orderId])).rows;
  const agreements = [...new Set(items.filter((i) => i.agreement).map((i) => (i.theirs ? `${i.agreement} (Ihr Zeichen: ${i.theirs})` : i.agreement as string)))];
  const tenant = await paperTenant(c, p);
  const totals = orderTotals(items.map((i) => ({ net: i.net, taxClass: i.tax_class })), o.ordered_on);
  const euro = (v: string) => `${germanNumber(v, 2)} ${o.currency === "EUR" ? "€" : o.currency}`;
  type Line = { net: string; tax_class: TaxClass };
  const rate = (i: Line) => taxRateOn(i.tax_class, o.ordered_on), gross = (i: Line) => add(i.net, percentOf(i.net, rate(i)));
  return { revision: o.revision, content: {
    kind: "purchase_order", title: o.revision > 1 ? "Geänderte Bestellung" : "Bestellung", number: o.revision > 1 ? `${o.number}-${o.revision}` : o.number, draft, createdAt: new Date(), createdBy: draft ? "" : await actorName(c, p), tenant,
    recipient: [o.supplier, o.name_addition, o.contact, o.street, `${o.postal_code ?? ""} ${o.city ?? ""}`.trim()].filter(Boolean).join("\n"),
    facts: [["Datum", germanDay(o.ordered_on)], ["Liefertermin", germanDay(o.expected)], ["Lieferanten-Nummer", o.supplier_number ?? ""], ["Zahlungsziel", o.term ?? ""], ["Bearbeiter", o.created_by_name]],
    intro: o.note, columns: PRICED,
    rows: items.map((i) => [String(i.position), i.supplier_number || i.own || "", [i.name, compare(i.discount, "0") > 0 && `Rabatt: ${germanNumber(i.discount, 2)} %`, i.manufacturer_number && `Herstellerteilenummer: ${i.manufacturer_number}`, i.supplier_number && i.own && `Unsere Nummer: ${i.own}`, i.description, i.expected && `Liefertermin ${germanDay(i.expected)}`].filter(Boolean).join("\n"), `${germanNumber(i.q)} ${i.unit}`,
      germanNumber(i.price, 2), germanNumber(i.net, 2), `${germanNumber(rate(i))} %`, germanNumber(gross(i), 2)]), carry: items.map(gross), net: items.map((i) => i.net),
    totals: [["Gesamtpreis Netto", euro(o.net)], ...totals.taxes.map(({ rate, tax }): [string, string] => [`MwSt. ${rate} %`, euro(tax)]), ["Gesamtpreis Brutto", euro(totals.gross)]],
    closing: [
      o.ship_partner_id ? `Lieferung direkt an unseren Kunden:\n${[o.ship_name, o.ship_site, o.ship_street, `${o.ship_zip ?? ""} ${o.ship_city ?? ""}`.trim()].filter(Boolean).join("\n")}` : `Lieferung an:\n${tenant.name}\n${tenant.address}`,
      `Bitte geben Sie die Bestellnummer ${o.number} auf Auftragsbestätigung, Lieferschein und Rechnung an.`,
      ...(agreements.length ? [`Abruf aus Rahmenvereinbarung ${agreements.join(", ")}.`] : []),
    ],
  } };
}

// ── Wareneingang ──
interface ReceiptInput {
  operationId: string; deliveredOn?: string; supplierNote?: string; note?: string;
  /** Anlieferung, die mit diesem Eingang erledigt ist; Fehlendes bleibt an der Bestellung offen */
  inboundId?: string | null;
  items: { orderItemId: string; quantity: string; condition?: "ok" | "damaged" | "wrong"; inspect?: boolean; locationId?: string | null; serials?: string[]; batch?: BatchInput; reason?: string; warrantyUntil?: string | null }[];
}
interface OrderItem { id: string; product_id: string | null; name: string; quantity: string; closed: string; unit: string; price: string; discount: string; sales_item_id: string | null; received: string; returned: string; replaced: string; open: string }
async function orderItem(c: Client, orderId: string, itemId: string): Promise<OrderItem> {
  const { rows } = await c.query(
    `SELECT i.id, i.product_id, i.name, i.quantity::text, i.closed_quantity::text AS closed, i.unit, i.unit_price::text AS price, i.discount_percent::text AS discount, i.sales_item_id, g.received::text, g.returned::text, g.open::text,
            (g.received - g.returned)::text AS kept, (SELECT coalesce(sum(x.quantity), 0)::text FROM goods_receipt_item x JOIN goods_receipt r ON r.id = x.receipt_id WHERE x.order_item_id = i.id AND r.kind = 'return' AND r.replacement) AS replaced
     FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.order_id = $1 AND i.id = $2`, [orderId, itemId]);
  if (!rows[0]) throw new AppError(409, "REFERENCE_INVALID");
  return rows[0];
}
/** Reserviert eingegangene Ware sofort für die Auftragsposition, für die sie bestellt wurde. */
async function reserveForSale(c: Client, p: Principal, product: StockProduct, salesItemId: string, quantity: string, locationId: string, only: { serials: string[]; batch: string | null }) {
  const s = (await c.query("SELECT partner_id, document_id, least(greatest(open - reserved, 0), $2::numeric)::text AS need FROM sales_item_supply WHERE id = $1", [salesItemId, quantity])).rows[0];
  if (!s || compare(s.need, "0") <= 0) return;
  const count = only.serials.length ? only.serials.slice(0, Number.parseInt(s.need, 10)) : [];
  const picks = only.serials.length ? count.map((serialId) => ({ locationId, batchId: null, serialId, quantity: "1" })) : [{ locationId, batchId: only.batch, serialId: null, quantity: s.need as string }];
  await reserveStock(c, p, product, s.need, { salesItemId }, s.partner_id, { type: "order", id: s.document_id, itemId: salesItemId }, picks);
}

/**
 * Eingetroffene Ware gehört dem, für den sie bestellt wurde: Kundenauftrag, Reparatur oder Serviceauftrag.
 * Teilmengen werden in der Reihenfolge des Bedarfs verteilt; `before` ist, was die Position schon erhalten hat. Der Rest bleibt frei im Lager.
 */
async function reserveForDemand(c: Client, p: Principal, product: StockProduct, item: { id: string; sales_item_id: string | null }, before: string, quantity: string, locationId: string, only: { serials: string[]; batch: string | null }) {
  if (item.sales_item_id) return reserveForSale(c, p, product, item.sales_item_id, quantity, locationId, only);
  const after = add(before, quantity), serials = [...only.serials];
  let start = "0";
  for (const f of (await c.query("SELECT kind, document_id, quantity::text FROM purchase_item_reference WHERE order_item_id = $1 ORDER BY needed_on NULLS LAST, created_at, request_id", [item.id])).rows) {
    const end = add(start, f.quantity), from = compare(before, start) > 0 ? before : start, to = compare(after, end) < 0 ? after : end;
    start = end;
    let share = subtract(to, from), document: DocumentRef = { type: f.kind, id: f.document_id }, partnerId: string;
    if (compare(share, "0") <= 0) continue;
    if (f.kind === "repair") {
      const o = (await c.query("SELECT partner_id, status FROM repair_order WHERE id = $1 FOR UPDATE", [f.document_id])).rows[0];
      const part = (await c.query("SELECT id, greatest(quantity - issued - reserved, 0)::text AS missing FROM repair_part_state WHERE order_id = $1 AND product_id = $2", [f.document_id, product.id])).rows[0];
      if (!part || ["ready", "handed_over", "closed", "cancelled"].includes(o.status)) continue;
      if (compare(share, part.missing) > 0) share = part.missing;
      document = { ...document, itemId: part.id }; partnerId = o.partner_id;
    } else {
      const o = (await c.query("SELECT partner_id, status FROM service_order WHERE id = $1 FOR UPDATE", [f.document_id])).rows[0];
      if (["completed", "closed", "cancelled"].includes(o.status)) continue;
      partnerId = o.partner_id;
    }
    if (compare(share, "0") <= 0) continue;
    const picks = only.serials.length ? serials.splice(0, Number.parseInt(share, 10)).map((serialId) => ({ locationId, batchId: null, serialId, quantity: "1" })) : [{ locationId, batchId: only.batch, serialId: null, quantity: share }];
    await reserveStock(c, p, product, share, f.kind === "repair" ? { repairOrderId: f.document_id } : { serviceOrderId: f.document_id }, partnerId, document, picks);
    if (f.kind === "repair") {
      await logEvent(c, p, f.document_id, "part", `Eingetroffen: ${share} ${product.unit} ${product.name}`);
      await touch(c, f.document_id);
    }
  }
}

/** Lagerartikel, die mit diesem Eingang frei verfügbar wurden */
const receivedProducts = async (c: Client, receiptId: string): Promise<string[]> => (await c.query("SELECT DISTINCT i.product_id FROM goods_receipt_item i JOIN product a ON a.id = i.product_id WHERE i.receipt_id = $1 AND a.stocked AND i.inspection = 'none'", [receiptId])).rows.map((r) => r.product_id);

export async function receive(c: Client, p: Principal, orderId: string, b: ReceiptInput) {
  const order = await lockPurchase(c, orderId, undefined, false);
  inState(order, "ordered");
  const direct = Boolean(order.ship_partner_id), receivedOn = b.deliveredOn ?? (await today(c));
  if (compare("1", String(b.items.length)) > 0) throw invalid("items", "REQUIRED");
  if (receivedOn > (await today(c))) throw invalid("deliveredOn");
  if (b.inboundId) await expectedInbound(c, b.inboundId, orderId);
  const settings = (await c.query("SELECT default_location_id, over_delivery_percent::text AS tolerance FROM supply_settings")).rows[0];
  const number = await nextNumber(c, "goods_receipt");
  const receipt = (await c.query("INSERT INTO goods_receipt (tenant_id, number, order_id, supplier_note, delivered_on, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.tenantId, number, orderId, b.supplierNote?.trim() ?? "", receivedOn, b.note?.trim() ?? ""])).rows[0].id as string;
  await linkDocuments(c, p, { type: "purchase_order", id: orderId }, { type: "goods_receipt", id: receipt });
  if (b.inboundId) await settleInbound(c, p, b.inboundId, receipt);
  const shipped: { salesItemId: string; product: StockProduct; quantity: string; locationId: string; batchId: string | null; serialIds: string[] }[] = [];
  for (const [index, x] of b.items.entries()) {
    if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
    const item = await orderItem(c, orderId, x.orderItemId), condition = x.condition ?? "ok", reason = x.reason?.trim() ?? "";
    const total = subtract(add(item.received, x.quantity), item.replaced);
    if (exceeds(total, subtract(item.quantity, item.closed), settings.tolerance) && !reason) throw new AppError(422, "OVER_DELIVERY", { issues: [{ field: `items/${index}/reason`, code: "OVER_DELIVERY" }] });
    if (condition !== "ok" && !reason) throw invalid(`items/${index}/reason`, "REASON_REQUIRED");
    const product = item.product_id ? await loadProduct(c, item.product_id) : null, stocked = product?.stocked ?? false;
    const quarantined = stocked && (condition !== "ok" || x.inspect === true);
    if (direct && quarantined) throw invalid(`items/${index}/condition`);
    const unitCost = netUnitPrice(item.price, item.discount);
    const planned = stocked && !quarantined && !direct ? x.locationId ?? (await c.query("SELECT location_id FROM product_planning WHERE product_id = $1", [product!.id])).rows[0]?.location_id ?? settings.default_location_id : null;
    if (stocked && !quarantined && !direct && !planned) throw invalid(`items/${index}/locationId`, "REQUIRED");
    const locationId: string | null = !stocked ? null : quarantined ? await locationOfKind(c, "quarantine") : direct ? await locationOfKind(c, "transit") : planned;
    const serials = product?.tracking === "serial" ? await newSerials(c, p, product.id, x.serials ?? [], x.quantity, x.warrantyUntil) : [];
    const batch = product?.tracking === "batch" ? await batchId(c, p, product.id, x.batch) : null;
    const line = (await c.query(
      `INSERT INTO goods_receipt_item (tenant_id, order_id, receipt_id, position, order_item_id, product_id, quantity, condition, location_id, batch_id, unit_cost, reason, inspection) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [p.tenantId, orderId, receipt, index + 1, item.id, item.product_id, x.quantity, condition, locationId, batch, unitCost, reason, quarantined ? "pending" : "none"])).rows[0].id as string;
    if (!stocked || !product || !locationId) continue;
    await book(c, p, (serials.length ? serials : [null]).map((serialId): Booking => ({
      kind: "receipt", productId: product.id, quantity: serialId ? "1" : x.quantity, to: { locationId, state: quarantined ? "blocked" : "available" }, serialId, batchId: batch, unitCost, costBasis: "document",
      document: { type: "goods_receipt", id: receipt, itemId: line }, reason, key: `goods_receipt:${line}:${serialId ?? ""}`,
    })));
    if (direct) shipped.push({ salesItemId: item.sales_item_id!, product, quantity: x.quantity, locationId, batchId: batch, serialIds: serials });
    else if (!quarantined) await reserveForDemand(c, p, product, item, subtract(item.received, item.replaced), x.quantity, locationId, { serials, batch });
  }
  await refreshOrder(c, orderId);
  if (!direct) await repairsAfterReceipt(c, p, await receivedProducts(c, receipt));
  await announceArrival(c, p, receipt);
  // Direktlieferung: mit dem Eingang gilt die Ware als an den Kunden geliefert
  const delivery = shipped.length ? await completeDelivery(c, p, {
    partnerId: order.ship_partner_id!, siteId: order.ship_site_id, salesDocumentId: order.sales_document_id!, receiptId: receipt, deliveredOn: receivedOn, shipping: "direct", items: shipped,
  }) : undefined;
  return { id: receipt, number, ...(delivery ? { deliveryId: delivery.id, deliveryNumber: delivery.number } : {}) };
}

async function reverseReceipt(c: Client, p: Principal, receiptId: string, reason: string) {
  const r = (await c.query("SELECT order_id, kind FROM goods_receipt WHERE id = $1", [receiptId])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  await lockPurchase(c, r.order_id, undefined, false);
  if (r.kind !== "receipt" || (await c.query("SELECT 1 FROM goods_receipt WHERE reverses_id = $1", [receiptId])).rowCount) throw new AppError(409, "MOVEMENT_REVERSED");
  if ((await c.query("SELECT 1 FROM delivery WHERE receipt_id = $1", [receiptId])).rowCount || (await c.query("SELECT 1 FROM goods_receipt_item WHERE receipt_id = $1 AND inspection IN ('passed', 'failed')", [receiptId])).rowCount) throw new AppError(409, "STATE_INVALID");
  // Bereits berechnete Mengen müssten auch auf der Rechnung zurückgenommen werden
  const items = (await c.query("SELECT * FROM goods_receipt_item WHERE receipt_id = $1 ORDER BY position", [receiptId])).rows;
  for (const i of items) {
    const item = await orderItem(c, r.order_id, i.order_item_id);
    if (!i.product_id) continue;
    const demands = item.sales_item_id ? [{ salesItemId: item.sales_item_id }]
      : (await c.query("SELECT DISTINCT kind, document_id FROM purchase_item_reference WHERE order_item_id = $1", [item.id])).rows.map((f) => (f.kind === "repair" ? { repairOrderId: f.document_id } : { serviceOrderId: f.document_id }));
    for (const demand of demands) for (const own of await openReservations(c, demand, i.product_id)) if (own.location_id === i.location_id) await releaseReservation(c, p, own);
  }
  const number = await nextNumber(c, "goods_receipt");
  const id = (await c.query("INSERT INTO goods_receipt (tenant_id, number, kind, order_id, reverses_id, delivered_on, note) VALUES ($1,$2,'reversal',$3,$4,$5,$6) RETURNING id", [p.tenantId, number, r.order_id, receiptId, await today(c), reason.trim()])).rows[0].id as string;
  for (const i of items) await c.query(
    `INSERT INTO goods_receipt_item (tenant_id, order_id, receipt_id, position, order_item_id, product_id, quantity, condition, location_id, batch_id, unit_cost, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [p.tenantId, r.order_id, id, i.position, i.order_item_id, i.product_id, i.quantity, i.condition, i.location_id, i.batch_id, i.unit_cost, reason.trim()]);
  for (const m of (await c.query("SELECT id FROM stock_movement WHERE document_type = 'goods_receipt' AND document_id = $1 ORDER BY seq", [receiptId])).rows) await reverseMovement(c, p, m.id, { type: "goods_receipt", id }, reason);
  await reopenInbound(c, receiptId);
  await refreshOrder(c, r.order_id);
  return { id, number };
}

interface ReturnInput { operationId: string; replacement?: boolean; supplierNote?: string; items: { orderItemId: string; quantity: string; locationId: string; state?: "available" | "blocked" | "defective"; serials?: string[]; batch?: BatchInput; reason: string }[] }
export async function returnToSupplier(c: Client, p: Principal, orderId: string, b: ReturnInput) {
  const order = await lockPurchase(c, orderId, undefined, false);
  inState(order, "ordered", "completed");
  const number = await nextNumber(c, "goods_receipt");
  const id = (await c.query("INSERT INTO goods_receipt (tenant_id, number, kind, order_id, replacement, supplier_note, delivered_on) VALUES ($1,$2,'return',$3,$4,$5,$6) RETURNING id",
    [p.tenantId, number, orderId, b.replacement ?? false, b.supplierNote?.trim() ?? "", await today(c)])).rows[0].id as string;
  for (const [index, x] of b.items.entries()) {
    if (!x.reason.trim()) throw invalid(`items/${index}/reason`, "REASON_REQUIRED");
    const item = await orderItem(c, orderId, x.orderItemId);
    if (!isQuantity(x.quantity) || compare(x.quantity, subtract(item.received, item.returned)) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    const product = item.product_id ? await loadProduct(c, item.product_id) : null;
    if (!product?.stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
    const serials = product.tracking === "serial" ? await findSerials(c, product.id, x.serials ?? [], x.quantity) : [];
    if (serials.length && (await c.query("SELECT count(DISTINCT m.serial_id)::int AS n FROM stock_movement m JOIN goods_receipt r ON r.id = m.document_id WHERE m.document_type = 'goods_receipt' AND r.order_id = $1 AND m.kind = 'receipt' AND m.serial_id = ANY($2::uuid[])", [orderId, serials])).rows[0].n !== serials.length)
      throw invalid(`items/${index}/serials`, "SERIAL_UNKNOWN");
    const batch = product.tracking === "batch" ? await batchId(c, p, product.id, x.batch) : null;
    const line = (await c.query("INSERT INTO goods_receipt_item (tenant_id, order_id, receipt_id, position, order_item_id, product_id, quantity, location_id, batch_id, unit_cost, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
      [p.tenantId, orderId, id, index + 1, item.id, product.id, x.quantity, x.locationId, batch, netUnitPrice(item.price, item.discount), x.reason.trim()])).rows[0].id as string;
    await book(c, p, (serials.length ? serials : [null]).map((serialId): Booking => ({
      kind: "supplier_return", productId: product.id, quantity: serialId ? "1" : x.quantity, from: { locationId: x.locationId, state: x.state ?? "blocked" }, serialId, batchId: batch, unitCost: netUnitPrice(item.price, item.discount),
      document: { type: "goods_receipt", id, itemId: line }, reason: x.reason, key: `goods_receipt:${line}:${serialId ?? ""}`,
    })));
  }
  await refreshOrder(c, orderId);
  return { id, number };
}

/** Prüfergebnis einer Position: angenommen → einlagern, abgelehnt → als defekt in der Quarantäne halten */
async function inspect(c: Client, p: Principal, itemId: string, b: { passed: boolean; locationId?: string | null; note?: string }) {
  const orderId = (await c.query("SELECT order_id FROM goods_receipt_item WHERE id = $1", [itemId])).rows[0]?.order_id;
  if (!orderId) throw new AppError(404, "NOT_FOUND");
  await lockPurchase(c, orderId, undefined, false);
  const i = (await c.query("SELECT g.*, g.quantity::text AS quantity, r.number, o.sales_item_id FROM goods_receipt_item g JOIN goods_receipt r ON r.id = g.receipt_id JOIN purchase_order_item o ON o.id = g.order_item_id WHERE g.id = $1", [itemId])).rows[0];
  if (i.inspection !== "pending" || (await c.query("SELECT 1 FROM goods_receipt WHERE reverses_id = $1", [i.receipt_id])).rowCount) throw new AppError(409, "STATE_INVALID");
  if (!b.passed && !b.note?.trim()) throw invalid("note", "REASON_REQUIRED");
  const product = await loadProduct(c, i.product_id);
  const target = b.passed ? b.locationId ?? (await c.query("SELECT coalesce((SELECT location_id FROM product_planning WHERE product_id = $1), (SELECT default_location_id FROM supply_settings)) AS id", [product.id])).rows[0].id : i.location_id;
  if (!target) throw invalid("locationId", "REQUIRED");
  const serials = (await c.query("SELECT serial_id FROM stock_movement WHERE document_type = 'goods_receipt' AND document_item_id = $1 AND kind = 'receipt' AND serial_id IS NOT NULL", [itemId])).rows.map((r) => r.serial_id as string);
  await book(c, p, (serials.length ? serials : [null]).map((serialId): Booking => ({
    kind: b.passed ? "transfer" : "state_change", productId: product.id, quantity: serialId ? "1" : i.quantity, from: { locationId: i.location_id, state: "blocked" }, to: { locationId: target, state: b.passed ? "available" : "defective" }, serialId, batchId: i.batch_id,
    document: { type: "goods_receipt", id: i.receipt_id, itemId }, reason: b.note ?? "", key: `inspection:${itemId}:${serialId ?? ""}`,
  })));
  await c.query("UPDATE goods_receipt_item SET inspection = $2, inspection_note = $3, inspected_by_name = $4, inspected_at = now() WHERE id = $1", [itemId, b.passed ? "passed" : "failed", b.note?.trim() ?? "", await actorName(c, p)]);
  if (!b.passed) return;
  const item = await orderItem(c, orderId, i.order_item_id);
  await reserveForDemand(c, p, product, item, subtract(subtract(item.received, item.replaced), i.quantity), i.quantity, target, { serials, batch: i.batch_id });
  await repairsAfterReceipt(c, p, [product.id]);
}

/** Schließt einen Entwurf ab und liefert den neuen Status. */
export async function submitPurchaseOrder(c: Client, orderId: string): Promise<string> {
  const { rows } = await c.query(
    `UPDATE purchase_order o SET status = CASE WHEN x.needed THEN 'approval' ELSE 'approved' END, approval_kind = CASE WHEN x.needed THEN NULL ELSE 'none' END
     FROM (SELECT coalesce(o.net_total >= s.approval_limit, false) OR NOT approval_granted('purchase_order', o.id) AS needed FROM purchase_order o, supply_settings s WHERE o.id = $1) x WHERE o.id = $1 RETURNING o.status`, [orderId]);
  // Eine eingerichtete Genehmigungskette läuft zusätzlich zur Freigabe im Einkauf
  if (rows[0].status === "approval") await requestDocumentApproval(c, "purchase_order", orderId, (await c.query("SELECT current_actor() AS id")).rows[0].id);
  return rows[0].status;
}
/** Hält die Bestellung als bestellt fest und schreibt das PDF fest. */
export async function placePurchaseOrder(c: Client, p: Principal, orderId: string): Promise<void> {
  await c.query("UPDATE purchase_order SET status = 'ordered', ordered_at = now(), order_date = (now() AT TIME ZONE 'Europe/Berlin')::date WHERE id = $1", [orderId]);
  const { content, revision } = await paper(c, p, orderId, false);
  await storePaper(c, p, "purchase_order", orderId, revision, content);
}

/** Bedarf `q` steht in einer laufenden Lieferantenanfrage */
export const IN_INQUIRY = "EXISTS (SELECT 1 FROM supplier_inquiry_item ii JOIN supplier_inquiry iq ON iq.id = ii.inquiry_id WHERE ii.id = q.inquiry_item_id AND iq.status IN ('draft', 'open'))";
/** Fasst offene Bedarfe je Lieferant zu Bestellentwürfen zusammen; `chosen` nennt den gewählten Lieferanten, sonst gilt der vorgemerkte. */
export async function collectRequests(c: Client, p: Principal, ids: string[], chosen: (requestId: string) => string | null | undefined): Promise<{ id: string; number: string }[]> {
  const requests = (await c.query(`SELECT id, product_id, name, quantity::text, unit, supplier_id, sales_item_id, needed_on::text, ${IN_INQUIRY} AS asked FROM purchase_request q WHERE id = ANY($1::uuid[]) AND status = 'open' ORDER BY created_at, id FOR UPDATE`, [ids])).rows;
  if (requests.length !== new Set(ids).size) throw new AppError(409, "STATE_INVALID");
  if (requests.some((r) => r.asked)) throw new AppError(409, "REQUEST_IN_INQUIRY");
  const groups = new Map<string, ItemInput[]>();
  for (const r of requests) {
    const supplier = chosen(r.id) ?? r.supplier_id;
    if (!supplier) throw invalid("supplierId", "REQUIRED");
    const items = groups.get(supplier) ?? [];
    groups.set(supplier, items);
    // Gleiche Artikel ohne Kundenbezug werden eine Position; Bedarfe für Aufträge bleiben getrennt nachvollziehbar
    const same = r.product_id && !r.sales_item_id ? items.find((i) => i.productId === r.product_id && !i.salesItemId) : undefined;
    if (same) { same.quantity = add(same.quantity, r.quantity); same.requestIds!.push(r.id); }
    else items.push({ productId: r.product_id, name: r.name, unit: r.unit, quantity: r.quantity, salesItemId: r.sales_item_id, expectedOn: r.needed_on, requestIds: [r.id] });
  }
  const orders: { id: string; number: string }[] = [];
  for (const [supplierId, items] of groups) {
    for (const i of items) if (i.productId && !i.salesItemId) {
      const offer = (await c.query("SELECT minimum_quantity::text AS minimum, pack_size::text AS pack FROM product_supplier WHERE product_id = $1 AND supplier_id = $2", [i.productId, supplierId])).rows[0];
      if (offer) i.quantity = orderQuantity(i.quantity, offer.minimum, offer.pack);
    }
    await useAgreements(c, supplierId, items);
    // Ein an der Auftragsposition vereinbarter Einkaufspreis gilt beim Lieferanten dieser Position; ohne Konditionen dient ihr Einkaufspreis als Vorschlag
    for (const i of items) if (i.salesItemId && !i.agreementItemId) {
      const agreed = (await c.query(
        `SELECT i.unit_cost::text AS price FROM sales_item i LEFT JOIN business_partner b ON b.id = i.supplier_id WHERE i.id = $1 AND i.unit_cost IS NOT NULL
           AND (i.cost_fixed AND coalesce(b.merged_into_id, b.id) = $2 OR NOT EXISTS (SELECT 1 FROM product_supplier s WHERE s.product_id = i.product_id AND s.supplier_id = $2))`, [i.salesItemId, supplierId])).rows[0];
      if (agreed) i.unitPrice = agreed.price;
    }
    orders.push(await createPurchaseOrder(c, p, { supplierId, items }));
  }
  return orders;
}

interface Need { productId: string | null; name: string; unit: string; quantity: string; uncovered: string; salesItemId: string | null; requestIds: string[]; expectedOn: string | null }
/** Gemeldeter Bedarf und, beim Kundenauftrag, was darüber hinaus fehlt. Was gerade angefragt wird, zählt nicht. */
export const purchaseNeeds = async (c: Client, kind: "order" | "repair", id: string): Promise<Need[]> => (await c.query(kind === "repair"
  ? `SELECT q.product_id AS "productId", max(q.name) AS name, max(q.unit) AS unit, sum(q.quantity)::text AS quantity, '0' AS uncovered, NULL::uuid AS "salesItemId", array_agg(q.id) AS "requestIds", min(q.needed_on)::text AS "expectedOn"
     FROM purchase_request q WHERE q.repair_order_id = $1 AND q.status = 'open' AND NOT ${IN_INQUIRY} GROUP BY q.product_id ORDER BY 2`
  : `SELECT i.product_id AS "productId", i.name, i.unit, (n.uncovered + coalesce(r.quantity, 0))::text AS quantity, n.uncovered::text, i.id AS "salesItemId", coalesce(r.ids, '{}') AS "requestIds", i.needed_on::text AS "expectedOn"
     FROM sales_item_supply s JOIN sales_item i ON i.id = s.id CROSS JOIN LATERAL (SELECT greatest(s.open - s.reserved - s.on_order - s.requested, 0) AS uncovered) n
     LEFT JOIN LATERAL (SELECT sum(q.quantity) AS quantity, array_agg(q.id) AS ids FROM purchase_request q WHERE q.sales_item_id = i.id AND q.status = 'open' AND NOT ${IN_INQUIRY}) r ON true
     WHERE s.document_id = $1 AND n.uncovered + coalesce(r.quantity, 0) > 0 ORDER BY i.position`, [id])).rows;

const itemSchema = {
  type: "object", additionalProperties: false, required: ["quantity"], properties: {
    id: uuid, productId: nullableUuid, name: { type: "string", maxLength: 200 }, description: noteSchema, supplierNumber: { type: "string", maxLength: 100 }, manufacturerNumber: { type: "string", maxLength: 100 }, quantity: quantitySchema, unit: { type: "string", maxLength: 20 }, unitPrice: priceSchema, discountPercent: percentSchema,
    taxClass: { type: "string", enum: TAX_CLASSES }, expectedOn: nullableDay, salesItemId: nullableUuid, costCenterId: nullableUuid, requestIds: { type: "array", maxItems: 100, items: uuid }, agreementItemId: nullableUuid },
} as const;
const itemsSchema = { type: "array", maxItems: 300, items: itemSchema } as const;
const orderSchema = {
  type: "object", additionalProperties: false, required: ["supplierId"], properties: {
    supplierId: uuid, contactId: nullableUuid, expectedOn: nullableDay, paymentTermId: nullableUuid, note: noteSchema, internalNote: noteSchema, shipPartnerId: nullableUuid, shipSiteId: nullableUuid, salesDocumentId: nullableUuid,
    items: itemsSchema },
} as const;
const operationBody = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required: ["operationId", ...required], properties: { operationId: uuid, ...properties } });

export async function purchasingPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, approve = { permission: "purchase.approve" }, stock = { permission: "stock.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["purchasing"], summary, ...more });
  const pdf = (reply: import("fastify").FastifyReply, name: string, file: Buffer) =>
    reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").send(file);
  /** Statuswechsel mit Versionsprüfung */
  const change = (path: string, config: { permission: string }, summary: string, body: object | null, run: (c: Client, p: Principal, order: Order, b: Record<string, string>) => Promise<void>) =>
    app.post(`/api/v1/purchase/orders/:id/${path}`, { config, schema: meta(`${summary}; verlangt If-Match`, { params: idParams, ...(body ? { body } : {}) }) }, async (req) => {
      const p = requirePrincipal(req);
      return db.asPrincipal(p, async (c) => {
        await run(c, p, await lockPurchase(c, idOf(req), req.headers["if-match"]), (req.body ?? {}) as Record<string, string>);
        return (await c.query("SELECT status, version FROM purchase_order WHERE id = $1", [idOf(req)])).rows[0];
      });
    });

  // ── Bedarf ──
  app.get("/api/v1/purchase/suggestions", { config: read, schema: meta("Bestellvorschläge aus Mindestbestand, abzüglich zulaufender und schon angeforderter Mengen") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT l.id AS "productId", l.number, l.name, l.unit, l.available::text, l.on_order::text AS "onOrder", l.minimum_stock::text AS "minimumStock", l.target_stock::text AS "targetStock", q.requested::text,
              (l.target_stock - l.available - l.on_order - q.requested)::text AS need, s.supplier_id AS "supplierId", b.name AS "supplierName", s.price::text, s.lead_days AS "leadDays", s.minimum_quantity::text AS minimum, s.pack_size::text AS pack
       FROM stock_product_list l CROSS JOIN LATERAL (SELECT coalesce(sum(quantity), 0) AS requested FROM purchase_request r WHERE r.product_id = l.id AND r.status = 'open' AND r.sales_item_id IS NULL AND r.service_order_id IS NULL AND r.repair_order_id IS NULL) q
       LEFT JOIN LATERAL (SELECT * FROM product_supplier s WHERE s.product_id = l.id AND NOT blocked ORDER BY preferred DESC, price LIMIT 1) s ON true LEFT JOIN business_partner b ON b.id = s.supplier_id
       WHERE l.active AND l.available + l.on_order + q.requested < l.minimum_stock ORDER BY lower(l.name)`));
    return { value: rows.map(({ minimum, pack, ...r }) => ({ ...r, quantity: orderQuantity(r.need, minimum ?? "0.001", pack ?? "0.001") })) };
  });
  app.post("/api/v1/purchase/requests", {
    config: stock, schema: meta("Bedarf melden", { body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", minItems: 1, maxItems: 200, items: {
      type: "object", additionalProperties: false, required: ["quantity"], properties: { productId: nullableUuid, name: { type: "string", maxLength: 200 }, quantity: quantitySchema, unit: { type: "string", maxLength: 20 }, neededOn: nullableDay, supplierId: nullableUuid, note: noteSchema,
        source: { type: "string", enum: ["manual", "minimum_stock", "sales_order", "service_order"] }, salesItemId: nullableUuid, serviceOrderId: nullableUuid } } } } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const items = (req.body as { items: { productId?: string | null; name?: string; quantity: string; unit?: string; neededOn?: string | null; supplierId?: string | null; note?: string; source?: string; salesItemId?: string | null; serviceOrderId?: string | null }[] }).items;
    const ids = await db.asPrincipal(p, async (c) => {
      const out: string[] = [];
      for (const [index, x] of items.entries()) {
        const product = x.productId ? await loadProduct(c, x.productId) : null;
        if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
        if (!product && !x.name?.trim()) throw invalid(`items/${index}/name`, "REQUIRED");
        const source = x.salesItemId ? "sales_order" : x.serviceOrderId ? "service_order" : x.source === "minimum_stock" ? "minimum_stock" : "manual";
        const supplier = x.supplierId ?? (product ? (await c.query("SELECT supplier_id FROM product_supplier WHERE product_id = $1 AND NOT blocked ORDER BY preferred DESC, price LIMIT 1", [product.id])).rows[0]?.supplier_id : null) ?? null;
        out.push((await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, needed_on, supplier_id, source, sales_item_id, service_order_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
          [p.tenantId, product?.id ?? null, x.name?.trim() || product!.name, x.quantity, product?.unit ?? (x.unit?.trim() || "Stück"), x.neededOn ?? null, supplier, source, x.salesItemId ?? null, x.serviceOrderId ?? null, x.note?.trim() ?? ""])).rows[0].id);
      }
      return out;
    });
    return reply.code(201).send({ ids });
  });
  app.post("/api/v1/purchase/requests/cancel", {
    config: stock, schema: meta("Offene Bedarfe verwerfen", { body: { type: "object", additionalProperties: false, required: ["ids"], properties: { ids: { type: "array", minItems: 1, maxItems: 200, items: uuid } } } }),
  }, async (req) => {
    const { rowCount } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("UPDATE purchase_request SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'open'", [(req.body as { ids: string[] }).ids]));
    return { cancelled: rowCount };
  });
  app.post("/api/v1/purchase/requests/order", {
    config: write, schema: meta("Offene Bedarfe zu Bestellentwürfen je Lieferant zusammenfassen", { body: operationBody(["ids"], { ids: { type: "array", minItems: 1, maxItems: 200, items: uuid }, supplierId: nullableUuid }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; ids: string[]; supplierId?: string | null };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "purchase.collect", b, async () => {
      return { orders: await collectRequests(c, p, b.ids, () => b.supplierId) };
    })));
  });

  app.get("/api/v1/purchase/cost-centers", { config: read, schema: meta("Aktive Kostenstellen zur Auswahl") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT id, code, name FROM cost_center WHERE active ORDER BY code"));
    return { value: rows };
  });

  // ── Bestellung ──
  app.get("/api/v1/purchase/needs", {
    config: write, schema: meta("Was für einen Kundenauftrag oder eine Reparatur noch zu bestellen ist, als Vorschlag für Bestellpositionen", { querystring: { type: "object", additionalProperties: false, required: ["kind", "id"], properties: { kind: { type: "string", enum: ["order", "repair"] }, id: uuid } } }),
  }, async (req) => {
    const { kind, id } = req.query as { kind: "order" | "repair"; id: string };
    return { value: (await db.asPrincipal(requirePrincipal(req), (c) => purchaseNeeds(c, kind, id))).map(({ uncovered: _, ...need }) => need) };
  });
  app.post("/api/v1/purchase/orders", { config: write, schema: meta("Bestellung als Entwurf anlegen", { body: orderSchema }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => { const b = req.body as HeadInput; return createPurchaseOrder(c, p, { ...b, items: b.items ?? [] }); }));
  });
  app.put("/api/v1/purchase/orders/:id", { config: write, schema: meta("Entwurf ändern; ohne items bleiben die Positionen; verlangt If-Match", { params: idParams, body: orderSchema }) }, async (req) => {
    const p = requirePrincipal(req), head = req.body as HeadInput;
    return db.asPrincipal(p, async (c) => {
      const order = await lockPurchase(c, idOf(req), req.headers["if-match"]);
      if (order.status !== "draft") throw new AppError(409, "DOCUMENT_FINAL");
      const b: OrderInput = { ...head, items: head.items ?? await currentItems(c, order.id) };
      await assignSales(c, b);
      await checkHead(c, b);
      await c.query("UPDATE purchase_order SET supplier_id = $2, contact_id = $3, expected_on = $4, payment_term_id = $5, note = $6, internal_note = $7, ship_partner_id = $8, ship_site_id = $9, sales_document_id = $10 WHERE id = $1",
        [order.id, b.supplierId, b.contactId ?? null, b.expectedOn ?? null, b.paymentTermId ?? null, b.note ?? "", b.internalNote ?? "", b.shipPartnerId ?? null, b.shipSiteId ?? null, b.salesDocumentId ?? null]);
      await writeItems(c, p, order.id, b);
      return (await c.query("SELECT version FROM purchase_order WHERE id = $1", [order.id])).rows[0];
    });
  });
  app.put("/api/v1/purchase/orders/:id/items", {
    config: write, bodyLimit: 2 * 1024 * 1024, schema: meta("Alle Positionen eines Entwurfs in der übergebenen Reihenfolge sichern; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: itemsSchema } } }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const order = await lockPurchase(c, idOf(req), req.headers["if-match"]);
      if (order.status !== "draft") throw new AppError(409, "DOCUMENT_FINAL");
      const b: OrderInput = { supplierId: order.supplier_id, shipPartnerId: order.ship_partner_id, shipSiteId: order.ship_site_id, salesDocumentId: order.sales_document_id, items: (req.body as { items: ItemInput[] }).items };
      await assignSales(c, b);
      await checkHead(c, b);
      await writeItems(c, p, order.id, b);
      return (await c.query("SELECT version FROM purchase_order WHERE id = $1", [order.id])).rows[0];
    });
  });
  app.post("/api/v1/purchase/calculate", {
    config: write, bodyLimit: 2 * 1024 * 1024, schema: meta("Beträge, Summen und passende Bestellmengen für noch nicht gesicherte Positionen; speichert nichts", { body: { type: "object", additionalProperties: false, required: ["supplierId", "items"], properties: { supplierId: uuid, day: { type: "string", format: "date" }, items: itemsSchema } } }),
  }, async (req) => {
    const b = req.body as { supplierId: string; day?: string; items: ItemInput[] };
    for (const [index, x] of b.items.entries()) {
      if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
      if (!isPrice(x.unitPrice ?? "0")) throw invalid(`items/${index}/unitPrice`);
    }
    const lines = b.items.map((x) => ({ net: lineAmount(x.quantity, x.unitPrice ?? "0", x.discountPercent ?? "0"), taxClass: x.taxClass ?? "standard" as TaxClass }));
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const offers = new Map((await c.query("SELECT product_id AS id, minimum_quantity::text AS minimum, pack_size::text AS pack FROM product_supplier WHERE supplier_id = $1 AND product_id = ANY($2::uuid[])", [b.supplierId, b.items.map((x) => x.productId).filter(Boolean)])).rows.map((r) => [r.id as string, r as { minimum: string; pack: string }]));
      return { nets: lines.map((l) => l.net), suggested: b.items.map((x) => suggestedQuantity(x.quantity, offers.get(x.productId ?? ""))), totals: orderTotals(lines, b.day ?? await today(c)) };
    });
  });
  app.post("/api/v1/purchase/offers", {
    config: read, schema: meta("Konditionen eines Lieferanten je Artikel mit letztem Einkauf und Bestand", { body: { type: "object", additionalProperties: false, required: ["supplierId", "productIds"], properties: { supplierId: uuid, productIds: { type: "array", minItems: 1, maxItems: 300, items: uuid } } } }),
  }, async (req) => {
    const b = req.body as { supplierId: string; productIds: string[] };
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT p.id AS "productId", p.number AS "productNumber", p.name, p.unit, p.stocked, p.tracking, p.tax_class AS "taxClass", coalesce(s.supplier_number, '') AS "supplierNumber", p.manufacturer_number AS "manufacturerNumber", coalesce(s.price, p.purchase_price, 0)::text AS "unitPrice", CASE WHEN s.id IS NULL THEN 'product' ELSE 'supplier' END AS source,
              s.minimum_quantity::text AS minimum, s.pack_size::text AS pack, s.lead_days AS "leadDays", (SELECT coalesce(json_agg(json_build_object('minimum', t.min_quantity::text, 'price', t.price::text) ORDER BY t.min_quantity DESC), '[]') FROM product_supplier_price t WHERE t.offer_id = s.id) AS tiers, p.purchase_text AS "purchaseText",
              l.available::text, l.on_order::text AS "onOrder", x.number AS "lastNumber", x.day::text AS "lastOn", x.price::text AS "lastPrice", x.supplier AS "lastSupplier"
       FROM product p LEFT JOIN product_supplier s ON s.product_id = p.id AND s.supplier_id = $1 LEFT JOIN stock_product_list l ON l.id = p.id
       LEFT JOIN LATERAL (SELECT o.number, o.order_date AS day, round(i.unit_price * (100 - i.discount_percent) / 100, 4) AS price, k.name AS supplier FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id JOIN business_partner k ON k.id = o.supplier_id
                          WHERE i.product_id = p.id AND o.status IN ('ordered', 'completed') ORDER BY o.order_date DESC, o.number DESC LIMIT 1) x ON true
       WHERE p.id = ANY($2::uuid[])`, [b.supplierId, b.productIds]));
    return { value: rows.map(({ minimum, pack, ...r }) => ({ ...r, minimumQuantity: minimum, packSize: pack, quantity: minimum ? orderQuantity("1", minimum, pack) : "1" })) };
  });
  app.get("/api/v1/purchase/orders/:id", { config: read, schema: meta("Bestellung mit Positionen, Fortschritt, Eingängen und Rechnungen", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
    const [o] = await q(
      `SELECT o.id, o.number, o.revision, o.version, o.status, o.supplier_id AS "supplierId", b.name AS "supplierName", ${SUPPLIER_HEAD}, o.contact_id AS "contactId", trim(k.first_name || ' ' || k.last_name) AS "contactName", o.order_date::text AS "orderDate", o.expected_on::text AS "expectedOn",
              o.payment_term_id AS "paymentTermId", t.name AS "paymentTerm", o.currency, o.note, o.internal_note AS "internalNote", o.net_total::text AS "netTotal", o.ship_partner_id AS "shipPartnerId", sb.name AS "shipPartnerName", o.ship_site_id AS "shipSiteId", ss.name AS "shipSiteName",
              o.sales_document_id AS "salesDocumentId", sd.number AS "salesNumber", o.created_by_name AS "createdBy", o.created_at AS "createdAt", o.approved_by_name AS "approvedBy", o.approved_at AS "approvedAt", o.approval_kind AS "approvalKind", o.approval_note AS "approvalNote",
              o.ordered_at AS "orderedAt", o.confirmation_number AS "confirmationNumber", o.confirmed_on::text AS "confirmedOn", o.announced_on::text AS "announcedOn", o.cancel_reason AS "cancelReason", l.overdue, l.received_percent AS "receivedPercent", l.open_items AS "openItems",
              (SELECT approval_limit::text FROM supply_settings) AS "approvalLimit", coalesce(nullif(k.email, ''), ${supplierAddress("o.supplier_id")}) AS "supplierEmail"
       FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id JOIN purchase_order_list l ON l.id = o.id LEFT JOIN contact k ON k.id = o.contact_id LEFT JOIN payment_term t ON t.id = o.payment_term_id LEFT JOIN business_partner sb ON sb.id = o.ship_partner_id
       LEFT JOIN site ss ON ss.id = o.ship_site_id LEFT JOIN sales_document sd ON sd.id = o.sales_document_id WHERE o.id = $1`);
    if (!o) throw new AppError(404, "NOT_FOUND");
    const items = (await c.query(
        `SELECT i.id, i.position, i.product_id AS "productId", p.number AS "productNumber", coalesce(p.tracking, 'none') AS tracking, coalesce(p.stocked, false) AS stocked, i.supplier_number AS "supplierNumber", i.manufacturer_number AS "manufacturerNumber", i.name, i.description, i.quantity::text, i.unit, i.unit_price::text AS "unitPrice",
                i.discount_percent::text AS "discountPercent", i.net_amount::text AS "netAmount", i.tax_class AS "taxClass", i.expected_on::text AS "expectedOn", i.confirmed_quantity::text AS "confirmedQuantity", i.confirmed_on::text AS "confirmedOn", i.confirmed_price::text AS "confirmedPrice",
                i.closed_quantity::text AS "closedQuantity", i.close_reason AS "closeReason", i.sales_item_id AS "salesItemId", d.id AS "salesDocumentId", d.number AS "salesNumber", ai.agreement_id AS "agreementId", ag.number AS "agreementNumber",
                (SELECT json_build_object('id', y.id, 'number', y.number, 'unitPrice', x.unit_price::text) FROM purchase_agreement_item x JOIN purchase_agreement_progress u ON u.id = x.id JOIN purchase_agreement_list y ON y.id = x.agreement_id
                  WHERE i.agreement_item_id IS NULL AND x.product_id = i.product_id AND y.supplier_id = $2 AND y.state IN ('active', 'expiring') AND u.open > 0 ORDER BY x.unit_price LIMIT 1) AS "agreementOffer", (SELECT coalesce(json_agg(json_build_object('kind', f.kind, 'id', f.document_id, 'number', f.number, 'partner', f.partner_name) ORDER BY f.number), '[]') FROM purchase_item_reference f WHERE f.order_item_id = i.id) AS "references", g.received::text, g.returned::text, g.open::text, round(i.net_amount * g.received / i.quantity, 2)::text AS "receivedNet",
                (SELECT coalesce(sum(a.quantity), 0)::text FROM inbound_delivery_item a JOIN inbound_delivery n ON n.id = a.inbound_id WHERE a.order_item_id = i.id AND n.status = 'announced') AS announced, i.cost_center_id AS "costCenterId", kc.code || ' · ' || kc.name AS "costCenter",
                (SELECT coalesce(sum(CASE v.kind WHEN 'invoice' THEN x.quantity ELSE -x.quantity END), 0)::text FROM supplier_invoice_item x JOIN supplier_invoice v ON v.id = x.invoice_id WHERE x.order_item_id = i.id AND v.status NOT IN ('rejected', 'cancelled')) AS invoiced
         FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id LEFT JOIN product p ON p.id = i.product_id LEFT JOIN sales_item s ON s.id = i.sales_item_id LEFT JOIN sales_document d ON d.id = s.document_id LEFT JOIN cost_center kc ON kc.id = i.cost_center_id LEFT JOIN purchase_agreement_item ai ON ai.id = i.agreement_item_id LEFT JOIN purchase_agreement ag ON ag.id = ai.agreement_id WHERE i.order_id = $1 ORDER BY i.position`, [o.id, o.supplierId])).rows;
    return {
      ...o, items, receivedNet: add("0.00", ...items.map((i) => i.receivedNet)),
      invoicedNet: (await q(`SELECT coalesce(sum(CASE v.kind WHEN 'invoice' THEN x.net_amount ELSE -x.net_amount END), 0)::numeric(14,2)::text AS n FROM supplier_invoice_item x JOIN supplier_invoice v ON v.id = x.invoice_id JOIN purchase_order_item i ON i.id = x.order_item_id WHERE i.order_id = $1 AND v.status NOT IN ('rejected', 'cancelled')`))[0].n,
      mails: (await supplyMails(c, "order_id", [o.id])).map(({ ref: _, ...x }) => x), ...(await loadReplies(c, "order_id", [o.id])), totals: orderTotals(items.map((i) => ({ net: i.netAmount, taxClass: i.taxClass })), o.orderDate),
      inbound: await q(`${ORDER_INBOUND} WHERE d.order_id = $1 ORDER BY d.expected_on NULLS LAST, d.number`),
      receipts: await q(
        `SELECT r.id, r.number, r.kind, r.supplier_note AS "supplierNote", r.delivered_on::text AS "deliveredOn", r.reversed, r.pending, r.items, r.created_by_name AS "createdBy", r.created_at AS "createdAt" FROM goods_receipt_list r WHERE r.order_id = $1 ORDER BY r.created_at`),
      invoices: await q(
        `SELECT DISTINCT v.id, v.number, v.kind, v.supplier_number AS "supplierNumber", v.invoice_date::text AS "invoiceDate", v.gross_total::text AS "grossTotal", v.status FROM supplier_invoice v JOIN supplier_invoice_item x ON x.invoice_id = v.id JOIN purchase_order_item i ON i.id = x.order_item_id WHERE i.order_id = $1 ORDER BY v.number`),
    };
  }));

  app.post("/api/v1/purchase/orders/:id/mail", {
    config: write, schema: meta("Bestellung mit PDF per E-Mail an den Lieferanten; nach dem Stornieren die Absage dazu, ohne Anhang. Ob wirklich gesendet wird, bestimmt der Versandmodus des Mandanten; verlangt If-Match", { params: idParams, body: operationBody(["recipient"], { recipient: { type: "string", maxLength: 254 }, message: mailText, noticeLink: { type: "boolean", description: "Link zum Melden der Lieferung anhängen" }, confirmUndeliverable: confirmSchema }) }),
  }, async (req) => {
    const p = requirePrincipal(req), { noticeLink, ...b } = req.body as { noticeLink?: boolean; operationId: string; recipient: string; message?: string; confirmUndeliverable?: boolean };
    return db.asPrincipal(p, async (c) => {
      const order = await lockPurchase(c, idOf(req), req.headers["if-match"]);
      inState(order, "ordered", "cancelled");
      const cancelled = order.status === "cancelled";
      const o = (await c.query(`SELECT o.supplier_id, o.revision, o.order_date::text AS day, coalesce(nullif(trim(k.first_name || ' ' || k.last_name), ''), b.name) AS name
        FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id LEFT JOIN contact k ON k.id = o.contact_id WHERE o.id = $1`, [order.id])).rows[0];
      const message = [b.message?.trim(), noticeLink && !cancelled && `Bitte melden Sie uns Ihre Lieferung hier, ohne Anmeldung:\n${(await supplierLink(c, p, config, order.id)).url}`].filter(Boolean).join("\n\n");
      return mailToSupplier(c, p, config, {
        ...b, message, template: cancelled ? "purchase_order_cancelled" : "purchase_order_sent", type: "purchase_order", documentId: order.id, supplierId: o.supplier_id, field: "recipient", name: o.name,
        values: { "document.type": o.revision > 1 ? "geänderte Bestellung" : "Bestellung", "document.number": o.revision > 1 ? `${order.number}-${o.revision}` : order.number, "document.date": germanDay(o.day) },
      });
    });
  });

  change("submit", write, "Entwurf abschließen; ab der Freigabegrenze folgt eine Freigabe", null, async (c, _p, order) => {
    inState(order, "draft");
    if (!(await c.query("SELECT 1 FROM purchase_order_item WHERE order_id = $1", [order.id])).rowCount) throw invalid("items", "REQUIRED");
    await submitPurchaseOrder(c, order.id);
  });
  // Eigene Freigabe ist im Einpersonenbetrieb nötig; sie wird als solche festgehalten und im Protokoll vermerkt
  change("approve", approve, "Bestellung freigeben", { type: "object", additionalProperties: false, properties: { note: noteSchema } }, async (c, p, order, b) => {
    inState(order, "approval");
    const own = order.created_by === p.userId;
    await c.query("UPDATE purchase_order SET status = 'approved', approved_by_name = $2, approved_at = now(), approval_kind = $3, approval_note = $4 WHERE id = $1", [order.id, await actorName(c, p), own ? "self" : "other", b.note?.trim() ?? ""]);
    if (own) await audit(c, p.tenantId, p.userId, "self_approval", "purchase_order", order.id, { number: order.number, net_total: order.net_total });
  });
  const reasonBody = { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { ...noteSchema, minLength: 1 } } };
  const reasonOf = (b: Record<string, string>) => { if (!b.reason?.trim()) throw invalid("reason", "REASON_REQUIRED"); return b.reason.trim(); };
  change("reject", approve, "Freigabe ablehnen; die Bestellung wird wieder zum Entwurf", reasonBody, async (c, _p, order, b) => {
    inState(order, "approval");
    await c.query("UPDATE purchase_order SET status = 'draft', approval_note = $2 WHERE id = $1", [order.id, reasonOf(b)]);
  });
  change("order", write, "Bestellung als bestellt festhalten und das PDF festschreiben. Der Versand an den Lieferanten erfolgt außerhalb der Anwendung.", null, async (c, p, order) => {
    inState(order, "approved");
    await placePurchaseOrder(c, p, order.id);
  });
  change("revise", write, "Neue Fassung beginnen, solange nichts geliefert ist", null, async (c, _p, order) => {
    inState(order, "approval", "approved", "ordered");
    if ((await c.query("SELECT 1 FROM goods_receipt WHERE order_id = $1 LIMIT 1", [order.id])).rowCount) throw new AppError(409, "STATE_INVALID");
    await c.query("UPDATE purchase_order SET status = 'draft', revision = revision + $2, approval_kind = NULL, approved_by_name = '', approved_at = NULL, ordered_at = NULL WHERE id = $1", [order.id, order.status === "ordered" ? 1 : 0]);
    // Die Ankündigung galt der alten Fassung
    await c.query("UPDATE inbound_delivery SET status = 'cancelled' WHERE order_id = $1 AND status = 'announced'", [order.id]);
  });
  change("cancel", write, "Bestellung stornieren, solange nichts geliefert ist", reasonBody, async (c, _p, order, b) => {
    inState(order, "draft", "approval", "approved", "ordered");
    if ((await c.query("SELECT 1 FROM purchase_order_item_progress WHERE order_id = $1 AND received > 0 LIMIT 1", [order.id])).rowCount) throw new AppError(409, "STATE_INVALID");
    await c.query("UPDATE purchase_order SET status = 'cancelled', cancel_reason = $2 WHERE id = $1", [order.id, reasonOf(b)]);
    await dropAnnounced(c, order.id);
    // Der Bedarf besteht weiter
    await c.query("UPDATE purchase_request SET status = 'open', order_item_id = NULL WHERE order_item_id IN (SELECT id FROM purchase_order_item WHERE order_id = $1)", [order.id]);
  });
  app.put("/api/v1/purchase/orders/:id/confirmation", {
    config: write, schema: meta("Auftragsbestätigung und Liefertermin des Lieferanten festhalten; verlangt If-Match", { params: idParams, body: {
      type: "object", additionalProperties: false, required: ["confirmationNumber"], properties: { confirmationNumber: { type: "string", maxLength: 100 }, confirmedOn: nullableDay, announcedOn: nullableDay,
        items: { type: "array", maxItems: 300, items: { type: "object", additionalProperties: false, required: ["id"], properties: { id: uuid, quantity: { anyOf: [quantitySchema, { type: "null" }] }, on: nullableDay, price: { anyOf: [priceSchema, { type: "null" }] } } } } } } }),
  }, async (req) => {
    const b = req.body as { confirmationNumber: string; confirmedOn?: string | null; announcedOn?: string | null; items?: { id: string; quantity?: string | null; on?: string | null; price?: string | null }[] };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const order = await lockPurchase(c, idOf(req), req.headers["if-match"]);
      inState(order, "ordered");
      await c.query("UPDATE purchase_order SET confirmation_number = $2, confirmed_on = $3, announced_on = $4 WHERE id = $1", [order.id, b.confirmationNumber.trim(), b.confirmedOn ?? null, b.announcedOn ?? null]);
      for (const i of b.items ?? []) if (!(await c.query("UPDATE purchase_order_item SET confirmed_quantity = $3, confirmed_on = $4, confirmed_price = $5 WHERE id = $1 AND order_id = $2", [i.id, order.id, i.quantity ?? null, i.on ?? null, i.price ?? null])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      return (await c.query("SELECT version FROM purchase_order WHERE id = $1", [order.id])).rows[0];
    });
  });
  change("close-items", write, "Offene Restmengen mit Begründung schließen", { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { ...noteSchema, minLength: 1 }, itemIds: { type: "array", minItems: 1, items: uuid } } }, async (c, _p, order, b) => {
    inState(order, "ordered");
    const done = await c.query(
      `UPDATE purchase_order_item i SET closed_quantity = i.closed_quantity + g.open, close_reason = $2 FROM purchase_order_item_progress g WHERE g.id = i.id AND i.order_id = $1 AND g.open > 0 AND ($3::uuid[] IS NULL OR i.id = ANY($3))`,
      [order.id, reasonOf(b), (b as { itemIds?: unknown }).itemIds ?? null]);
    if (!done.rowCount) throw new AppError(409, "STATE_INVALID");
    await c.query("UPDATE purchase_order SET updated_at = now() WHERE id = $1", [order.id]);
    await refreshOrder(c, order.id);
  });
  app.get("/api/v1/purchase/exports/orders", { config: read, schema: meta("Festgeschriebene Bestellungen als PDF in einer ZIP-Datei, höchstens 100; Entwürfe bleiben außen vor", { querystring: idList }) }, async (req, reply) => {
    const p = requirePrincipal(req), ids = (req.query as { ids: string }).ids.split(",");
    return pdfCollection(reply, "Bestellungen", await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query(
        `SELECT f.number || '.pdf' AS name, f.file AS content FROM purchase_order o CROSS JOIN LATERAL (SELECT number, file FROM supply_pdf WHERE document_type = 'purchase_order' AND document_id = o.id ORDER BY revision DESC LIMIT 1) f
         WHERE o.id = ANY($1::uuid[]) AND o.status IN ('ordered', 'completed', 'cancelled') ORDER BY f.number`, [ids]);
      if (rows.length) await audit(c, p.tenantId, p.userId, "export", "purchase_order", null, { files: { new: rows.length } });
      return rows;
    }));
  });
  app.get("/api/v1/purchase/orders/:id/pdf", { config: read, schema: meta("Festgeschriebene Bestellung, vorher als Entwurf", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      const o = (await c.query("SELECT status FROM purchase_order WHERE id = $1", [idOf(req)])).rows[0];
      if (!o) throw new AppError(404, "NOT_FOUND");
      const stored = ["ordered", "completed", "cancelled"].includes(o.status) ? await storedPaper(c, "purchase_order", idOf(req)) : undefined;
      if (stored) return stored;
      const { content } = await paper(c, p, idOf(req), true);
      return { number: `${content.number}-Entwurf`, file: await renderPaper(content) };
    });
    return pdf(reply, file.number, file.file);
  });

  // ── Wareneingang ──
  app.get("/api/v1/purchase/receivable", { config: { permission: "stock.read" }, schema: meta("Bestellungen mit ausstehender Ware für den Wareneingang, ohne Preise") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT id, number, supplier_name AS "supplierName", coalesce(announced_on, confirmed_on, expected_on)::text AS "expectedOn", items, open_items AS "openItems", received_percent AS "receivedPercent", overdue, direct, reference, content, order_date::text AS "orderDate",
              (SELECT count(*)::int FROM inbound_delivery d WHERE d.order_id = purchase_order_list.id AND d.status = 'announced') AS inbound FROM purchase_order_list WHERE status = 'ordered' ORDER BY coalesce(announced_on, confirmed_on, expected_on) NULLS LAST, number LIMIT 200`));
    // Was der Lieferant schon angekündigt hat, steht mit Sendungsdaten für sich
    const announced = (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT id, number, order_id AS "orderId", order_number AS "orderNumber", supplier_name AS "supplierName", expected_on::text AS "expectedOn", overdue, supplier_note AS "supplierNote", carrier, tracking_number AS "trackingNumber", packages, items, content
       FROM inbound_delivery_list WHERE status = 'announced' ORDER BY expected_on NULLS LAST, number LIMIT 200`))).rows;
    return { value: rows, announced };
  });
  app.get("/api/v1/purchase/receivable/:id", { config: { permission: "stock.read" }, schema: meta("Bestellung für den Wareneingang, ohne Preise", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const o = (await c.query(`SELECT o.id, o.number, o.status, b.name AS "supplierName", o.ship_partner_id IS NOT NULL AS direct, (SELECT default_location_id FROM supply_settings) AS "defaultLocationId" FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id WHERE o.id = $1`, [idOf(req)])).rows[0];
    if (!o) throw new AppError(404, "NOT_FOUND");
    const inbound = (await c.query(
      `SELECT d.id, d.number, d.expected_on::text AS "expectedOn", d.supplier_note AS "supplierNote", (SELECT json_agg(json_build_object('orderItemId', i.order_item_id, 'quantity', i.quantity::text)) FROM inbound_delivery_item i WHERE i.inbound_id = d.id) AS items
       FROM inbound_delivery d WHERE d.order_id = $1 AND d.status = 'announced' ORDER BY d.expected_on NULLS LAST, d.number`, [o.id])).rows;
    return { ...o, inbound, items: (await c.query(
      `SELECT i.id, i.position, i.product_id AS "productId", p.number AS "productNumber", i.supplier_number AS "supplierNumber", i.name, i.unit, i.quantity::text, g.received::text, g.returned::text, g.open::text, coalesce(p.tracking, 'none') AS tracking, coalesce(p.stocked, false) AS stocked, (SELECT coalesce(json_agg(json_build_object('kind', f.kind, 'id', f.document_id, 'number', f.number, 'partner', f.partner_name) ORDER BY f.number), '[]') FROM purchase_item_reference f WHERE f.order_item_id = i.id) AS "references",
              (SELECT coalesce(sum(a.quantity), 0)::text FROM inbound_delivery_item a JOIN inbound_delivery d ON d.id = a.inbound_id WHERE a.order_item_id = i.id AND d.status = 'announced') AS announced,
              (SELECT location_id FROM product_planning d WHERE d.product_id = i.product_id) AS "locationId", s.number AS "salesNumber"
       FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id LEFT JOIN product p ON p.id = i.product_id LEFT JOIN sales_item x ON x.id = i.sales_item_id LEFT JOIN sales_document s ON s.id = x.document_id WHERE i.order_id = $1 ORDER BY i.position`, [o.id])).rows };
  }));
  app.post("/api/v1/purchase/orders/:id/receipts", {
    config: stock, schema: meta("Wareneingang mit Teilmengen, Zustand, Serien und Chargen buchen", { params: idParams, body: operationBody(["items"], {
      deliveredOn: { type: "string", format: "date" }, supplierNote: { type: "string", maxLength: 100 }, note: noteSchema, inboundId: nullableUuid, items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["orderItemId", "quantity"], properties: {
        orderItemId: uuid, quantity: quantitySchema, condition: { type: "string", enum: ["ok", "damaged", "wrong"] }, inspect: { type: "boolean" }, locationId: nullableUuid, serials: serialsSchema, batch: batchSchema, reason: noteSchema, warrantyUntil: nullableDay } } } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as ReceiptInput, { operationId, ...payload } = b;
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "goods.receipt", { order: idOf(req), ...payload }, () => receive(c, p, idOf(req), b))));
  });
  app.post("/api/v1/purchase/orders/:id/returns", {
    config: stock, schema: meta("Ware an den Lieferanten zurücksenden, wahlweise mit Ersatzlieferung", { params: idParams, body: operationBody(["items"], {
      replacement: { type: "boolean" }, supplierNote: { type: "string", maxLength: 100 }, items: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["orderItemId", "quantity", "locationId", "reason"], properties: {
        orderItemId: uuid, quantity: quantitySchema, locationId: uuid, state: { type: "string", enum: ["available", "blocked", "defective"] }, serials: serialsSchema, batch: batchSchema, reason: noteSchema } } } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as ReturnInput, { operationId, ...payload } = b;
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "goods.return", { order: idOf(req), ...payload }, () => returnToSupplier(c, p, idOf(req), b))));
  });
  app.get("/api/v1/purchase/receipts/:id", { config: { permission: "stock.read" }, schema: meta("Wareneingang mit Positionen, Serien und Prüfstand", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    // Warenwert und Abrechnung sehen nur, wer den Einkauf sieht
    const money = requirePrincipal(req).permissions.has("purchase.read");
    const r = (await c.query(
      `SELECT r.id, r.number, r.kind, r.order_id AS "orderId", r.order_number AS "orderNumber", r.supplier_id AS "supplierId", r.supplier_name AS "supplierName", ${SUPPLIER_HEAD}, r.supplier_note AS "supplierNote", r.delivered_on::text AS "deliveredOn", r.reversed, r.created_by_name AS "createdBy", r.created_at AS "createdAt", g.note, g.replacement,
              po.order_date::text AS "orderDate", po.created_by_name AS "orderedBy", po.confirmation_number AS "confirmationNumber", pl.reference, v.id AS "inboundId", v.number AS "inboundNumber", v.carrier, v.tracking_number AS "trackingNumber",
              ${money ? `(SELECT coalesce(sum(round(i.quantity * i.unit_cost, 2)), 0)::numeric(14,2)::text FROM goods_receipt_item i WHERE i.receipt_id = r.id)` : "NULL"} AS "netValue",
              ${money ? `NOT EXISTS (SELECT 1 FROM goods_receipt_item i JOIN purchase_order_item_progress u ON u.id = i.order_item_id WHERE i.receipt_id = r.id AND u.received > (SELECT coalesce(sum(CASE h.kind WHEN 'invoice' THEN y.quantity ELSE -y.quantity END), 0) FROM supplier_invoice_item y JOIN supplier_invoice h ON h.id = y.invoice_id WHERE y.order_item_id = i.order_item_id AND h.status NOT IN ('rejected', 'cancelled')))` : "NULL"} AS billed,
              d.id AS "deliveryId", d.number AS "deliveryNumber", x.id AS "reversesId", x.number AS "reversesNumber"
       FROM goods_receipt_list r JOIN goods_receipt g ON g.id = r.id JOIN business_partner b ON b.id = r.supplier_id JOIN purchase_order po ON po.id = r.order_id JOIN purchase_order_list pl ON pl.id = r.order_id
       LEFT JOIN LATERAL (SELECT n.id, n.number, n.carrier, n.tracking_number FROM inbound_delivery n WHERE n.receipt_id = r.id ORDER BY n.number LIMIT 1) v ON true LEFT JOIN delivery d ON d.receipt_id = r.id LEFT JOIN goods_receipt x ON x.id = g.reverses_id WHERE r.id = $1`, [idOf(req)])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    return { ...r, items: (await c.query(
      `SELECT i.id, i.position, i.product_id AS "productId", p.number AS "productNumber", o.supplier_number AS "supplierNumber", o.manufacturer_number AS "manufacturerNumber", o.name, o.unit, i.quantity::text, o.quantity::text AS ordered, u.open::text, i.condition, l.code AS location, b.number AS batch, i.reason, i.inspection, i.inspection_note AS "inspectionNote", i.inspected_by_name AS "inspectedBy",
              ARRAY(SELECT json_build_object('id', s.id, 'number', s.number) FROM stock_movement m JOIN stock_serial s ON s.id = m.serial_id WHERE m.document_type = 'goods_receipt' AND m.document_item_id = i.id AND m.kind IN ('receipt', 'supplier_return') ORDER BY s.number) AS serials,
              ARRAY(SELECT h.number || coalesce(' · ' || t.number, '') FROM goods_receipt_share h LEFT JOIN repair_order ro ON ro.id = h.document_id LEFT JOIN service_order so ON so.id = h.document_id LEFT JOIN task t ON t.id = coalesce(ro.task_id, so.task_id)
                    WHERE h.receipt_item_id = i.id AND coalesce(ro.status, so.status) NOT IN ('closed', 'cancelled') ORDER BY h.number) AS "usedFor",
              ARRAY(SELECT json_build_object('type', h.kind, 'id', h.document_id, 'number', h.number) FROM goods_receipt_share h WHERE h.receipt_item_id = i.id ORDER BY h.number) AS uses
       FROM goods_receipt_item i JOIN purchase_order_item o ON o.id = i.order_item_id JOIN purchase_order_item_progress u ON u.id = o.id LEFT JOIN product p ON p.id = i.product_id LEFT JOIN stock_location l ON l.id = i.location_id LEFT JOIN stock_batch b ON b.id = i.batch_id WHERE i.receipt_id = $1 ORDER BY i.position`, [r.id])).rows };
  }));
  app.post("/api/v1/purchase/receipts/:id/reverse", {
    config: stock, schema: meta("Falsch gebuchten Wareneingang vollständig zurücknehmen", { params: idParams, body: operationBody(["reason"], { reason: { ...noteSchema, minLength: 1 } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, reason } = req.body as { operationId: string; reason: string };
    if (!reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "goods.reverse", { receipt: idOf(req), reason }, () => reverseReceipt(c, p, idOf(req), reason))));
  });
  app.get("/api/v1/purchase/inspections", { config: { permission: "stock.read" }, schema: meta("Offene Prüfungen in der Quarantäne") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT i.id, r.id AS "receiptId", r.number, r.delivered_on::text AS "deliveredOn", b.name AS "supplierName", o.name, o.unit, i.quantity::text, i.condition, i.reason FROM goods_receipt_item i JOIN goods_receipt r ON r.id = i.receipt_id JOIN purchase_order_item o ON o.id = i.order_item_id
       JOIN purchase_order h ON h.id = r.order_id JOIN business_partner b ON b.id = h.supplier_id WHERE i.inspection = 'pending' AND NOT EXISTS (SELECT 1 FROM goods_receipt x WHERE x.reverses_id = r.id) ORDER BY i.created_at`));
    return { value: rows };
  });
  app.post("/api/v1/purchase/receipt-items/:id/inspection", {
    config: stock, schema: meta("Prüfung abschließen: einlagern oder als defekt festhalten", { params: idParams, body: { type: "object", additionalProperties: false, required: ["passed"], properties: { passed: { type: "boolean" }, locationId: nullableUuid, note: noteSchema } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => inspect(c, p, idOf(req), req.body as { passed: boolean }));
    return reply.code(204).send();
  });
}
