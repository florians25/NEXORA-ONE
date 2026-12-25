import type { FastifyInstance } from "fastify";
import { add, compare, isPrice, isQuantity, localDay, netUnitPrice, round, subtract, type StockState } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { elevated } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { addBillable, linkDocuments } from "../erp.ts";
import { flag, nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "../rest.ts";
import {
  actorName, at, batchId, batchSchema, book, creditBillable, day, findSerials, guid, int, invalid, listSet, loadProduct, lockReservation, noteSchema, nullableUuid, once, openReservations, percentSchema, priceSchema, quantitySchema,
  releaseReservation, requirePermission, reserveStock, serialsSchema, str, suggestPicks, takeStock, today, totalCost, trimReservations, type BatchInput, type Booking, type Demand, type MovementKind, type StockProduct,
} from "./core.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";

export const deliveryModel: Model = {
  Fulfilments: listSet("Fulfilments", "Fulfilment", "fulfilment_list", "stock.read", ["Number", "Title", "PartnerName"], "DocumentDate desc", {
    Number: str("number", 20), Title: str("title"), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), Status: str("status", 20), DocumentDate: day("document_date"), DeliveryDate: day("delivery_date"), Items: int("items"), OpenItems: int("open_items"),
    Ready: flag("ready"), Uncovered: flag("uncovered"), DeliveredPercent: int("delivered_percent"),
  }),
  Deliveries: listSet("Deliveries", "Delivery", "delivery_list", "stock.read", ["Number", "PartnerName", "OrderNumber", "TrackingNumber"], "CreatedAt desc", {
    Number: str("number", 20), Kind: str("kind", 20), Status: str("status", 20), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), SalesDocumentID: guid("sales_document_id"), OrderNumber: str("order_number", 20), Shipping: str("shipping", 20),
    Carrier: str("carrier"), TrackingNumber: str("tracking_number"), DeliveredOn: day("delivered_on"), Items: int("items"), HandedOver: flag("handed_over"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHIPPING: Record<string, string> = { own: "eigene Zustellung", carrier: "Versanddienst", pickup: "Abholung", direct: "direkt vom Lieferanten" };

interface Delivery { id: string; number: string; kind: string; partner_id: string; site_id: string | null; sales_document_id: string | null; status: string; version: number }
async function lockDelivery(c: Client, deliveryId: string, ifMatch: string | undefined): Promise<Delivery> {
  const { rows } = await c.query("SELECT id, number, kind, partner_id, site_id, sales_document_id, status, version FROM delivery WHERE id = $1 FOR UPDATE", [deliveryId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, rows[0].version);
  return rows[0];
}
/** Sperrt den Kundenauftrag: Reservierung, Lieferung und Retoure eines Auftrags laufen nacheinander. */
async function lockSales(c: Client, documentId: string, open = true) {
  const { rows } = await c.query("SELECT id, number, partner_id, site_id, contact_id, status, discount_percent::text AS discount FROM sales_document WHERE id = $1 AND kind = 'order' FOR UPDATE", [documentId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  if (open && rows[0].status !== "open") throw new AppError(409, "STATE_INVALID");
  return rows[0] as { id: string; number: string; partner_id: string; site_id: string | null; contact_id: string | null; status: string; discount: string };
}

interface Line { salesItemId: string; product: StockProduct; quantity: string; locationId: string; batchId: string | null; serialIds: string[] }
async function writeLines(c: Client, p: Principal, delivery: { id: string; partner_id: string }, lines: Line[]) {
  for (const [index, x] of lines.entries()) {
    const { rows } = await c.query(
      `INSERT INTO delivery_item (tenant_id, partner_id, delivery_id, position, sales_item_id, product_id, name, quantity, unit, location_id, batch_id) SELECT $1,$2,$3,$4,id,$6,name,$7,unit,$8,$9 FROM sales_item WHERE id = $5 RETURNING id`,
      [p.tenantId, delivery.partner_id, delivery.id, index + 1, x.salesItemId, x.product.id, x.quantity, x.locationId, x.batchId]);
    for (const serialId of x.serialIds) await c.query("INSERT INTO delivery_item_serial (tenant_id, partner_id, item_id, serial_id) VALUES ($1,$2,$3,$4)", [p.tenantId, delivery.partner_id, rows[0].id, serialId]);
  }
}
/** Ordnet eingegebene Positionen dem Auftrag zu und löst Nummern in Exemplare und Chargen auf. */
async function resolveLines(c: Client, p: Principal, documentId: string, items: { salesItemId: string; quantity: string; locationId: string; serials?: string[]; batch?: string | null }[]): Promise<Line[]> {
  const lines: Line[] = [];
  for (const [index, x] of items.entries()) {
    const supply = (await c.query("SELECT product_id, open::text FROM sales_item_supply WHERE id = $1 AND document_id = $2", [x.salesItemId, documentId])).rows[0];
    if (!supply) throw invalid(`items/${index}/salesItemId`, "REFERENCE_INVALID");
    const wanted = items.filter((i) => i.salesItemId === x.salesItemId).reduce((sum, i) => add(sum, i.quantity), "0");
    if (!isQuantity(x.quantity) || compare(wanted, supply.open) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    const product = await loadProduct(c, supply.product_id);
    lines.push({
      salesItemId: x.salesItemId, product, quantity: x.quantity, locationId: x.locationId, batchId: product.tracking === "batch" ? await batchId(c, p, product.id, x.batch ? { number: x.batch } : undefined) : null,
      serialIds: product.tracking === "serial" && x.serials?.length ? await findSerials(c, product.id, x.serials, x.quantity) : [],
    });
  }
  return lines;
}

const ADDRESS = `SELECT concat_ws(E'\\n', b.name, nullif(b.name_addition, ''), nullif(trim(k.first_name || ' ' || k.last_name), ''), nullif(s.name, ''), nullif(s.street, ''), nullif(trim(coalesce(s.postal_code, '') || ' ' || coalesce(s.city, '')), '')) AS address
  FROM business_partner b LEFT JOIN contact k ON k.id = $3 LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id AND ($2::uuid IS NULL OR s.id = $2) ORDER BY s.is_primary DESC, s.created_at LIMIT 1) s ON true WHERE b.id = $1`;

/** Bucht eine Lieferung: Bestand, Fakturavorrat, Belegfluss und festgeschriebener Lieferschein in einer Transaktion. */
async function post(c: Client, p: Principal, deliveryId: string, deliveredOn: string) {
  const d = (await c.query("SELECT * FROM delivery WHERE id = $1", [deliveryId])).rows[0];
  const order = await lockSales(c, d.sales_document_id);
  const items = (await c.query("SELECT id, sales_item_id, product_id, quantity::text, location_id, batch_id, ARRAY(SELECT serial_id FROM delivery_item_serial s WHERE s.item_id = i.id) AS serials FROM delivery_item i WHERE delivery_id = $1 ORDER BY position", [deliveryId])).rows;
  if (!items.length) throw invalid("items", "REQUIRED");
  for (const i of items) {
    const s = (await c.query(
      `SELECT x.open::text, i.name, i.description, i.unit, i.unit_code, i.unit_price::text, i.discount_percent::text, i.tax_class, i.unit_cost::text FROM sales_item_supply x JOIN sales_item i ON i.id = x.id WHERE x.id = $1`, [i.sales_item_id])).rows[0];
    // Der Entwurf selbst zählt noch nicht; mehrere Positionen derselben Auftragsposition prüft die Summe
    const planned = items.filter((x) => x.sales_item_id === i.sales_item_id).reduce((sum, x) => add(sum, x.quantity), "0");
    if (!s || compare(planned, s.open) > 0) throw new AppError(409, "QUANTITY_EXCEEDED");
    const booked = await takeStock(c, p, {
      kind: "delivery", product: await loadProduct(c, i.product_id), quantity: i.quantity, locationId: i.location_id, batchId: i.batch_id, serialIds: i.serials, demand: { salesItemId: i.sales_item_id }, partnerId: d.partner_id,
      document: { type: "delivery", id: d.id, itemId: i.id }, key: `delivery:${i.id}`,
    });
    await addBillable(c, p, {
      partnerId: d.partner_id, source: { type: "delivery_item", id: i.id }, reference: { type: "order", id: order.id, label: order.number }, productId: i.product_id, name: s.name, 
      // Der Belegrabatt des Auftrags gilt anteilig für jede Teillieferung und steckt deshalb im Einzelpreis
      description: compare(order.discount, "0") > 0 ? `Lieferung ${d.number}, Preis einschließlich ${germanNumber(order.discount)} % Auftragsrabatt` : `Lieferung ${d.number}`, serviceFrom: deliveredOn, serviceTo: deliveredOn,
      quantity: i.quantity, unit: s.unit, unitCode: s.unit_code, unitPrice: netUnitPrice(s.unit_price, order.discount), discountPercent: s.discount_percent, taxClass: s.tax_class, costAmount: totalCost(booked),
    });
    await linkDocuments(c, p, { type: "order", id: order.id, itemId: i.sales_item_id }, { type: "delivery", id: d.id, itemId: i.id }, i.quantity);
  }
  const address = (await c.query(ADDRESS, [d.partner_id, d.site_id, d.contact_id])).rows[0].address;
  await c.query("UPDATE delivery SET status = 'posted', posted_at = now(), posted_by_name = $2, delivered_on = $3, address = $4 WHERE id = $1", [d.id, await actorName(c, p), deliveredOn, address]);
  for (const id of new Set(items.map((i) => i.sales_item_id as string))) await trimReservations(c, p, id);
  await storePaper(c, p, "delivery", d.id, 1, await paper(c, p, d.id, false));
}

/** Lieferung in einem Schritt, z. B. bei Direktlieferung durch den Lieferanten */
export async function completeDelivery(c: Client, p: Principal, d: { partnerId: string; siteId: string | null; salesDocumentId: string; receiptId?: string | null; deliveredOn: string; shipping: string; items: Line[] }): Promise<{ id: string; number: string }> {
  const number = await nextNumber(c, "delivery");
  const id = (await c.query("INSERT INTO delivery (tenant_id, number, partner_id, site_id, sales_document_id, receipt_id, shipping) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, number, d.partnerId, d.siteId, d.salesDocumentId, d.receiptId ?? null, d.shipping])).rows[0].id as string;
  await writeLines(c, p, { id, partner_id: d.partnerId }, d.items);
  await post(c, p, id, d.deliveredOn);
  if (d.receiptId) await linkDocuments(c, p, { type: "goods_receipt", id: d.receiptId }, { type: "delivery", id });
  return { id, number };
}

async function paper(c: Client, p: Principal, deliveryId: string, draft: boolean): Promise<PaperContent> {
  const d = (await c.query(
    `SELECT d.*, d.delivered_on::text AS day, b.customer_number, s.number AS order_number, s.customer_reference, r.number AS origin, h.name AS receiver, h.handed_over_at, h.note AS handover_note, h.signature FROM delivery d JOIN business_partner b ON b.id = d.partner_id
     LEFT JOIN sales_document s ON s.id = d.sales_document_id LEFT JOIN delivery r ON r.id = d.returns_id LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.id = $1`, [deliveryId])).rows[0];
  const items = (await c.query(
    `SELECT i.position, p.number, i.name, i.quantity::text AS quantity, i.unit, b.number AS batch, ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number) AS serials
     FROM delivery_item i JOIN product p ON p.id = i.product_id LEFT JOIN stock_batch b ON b.id = i.batch_id WHERE i.delivery_id = $1 ORDER BY i.position`, [deliveryId])).rows;
  const tenant = await paperTenant(c, p), back = d.kind === "return";
  return {
    title: back ? "Rücknahmeschein" : "Lieferschein", number: d.number, draft, createdAt: new Date(), createdBy: draft ? "" : d.posted_by_name || (await actorName(c, p)), tenant,
    recipient: d.address || (await c.query(ADDRESS, [d.partner_id, d.site_id, d.contact_id])).rows[0].address,
    facts: [[back ? "Zurück am" : "Lieferdatum", germanDay(d.day)], ["Kundennummer", d.customer_number ?? ""], ["Auftrag", d.order_number ?? ""], ["Ihre Bestellung", d.customer_reference ?? ""], ["Zu Lieferung", d.origin ?? ""], ["Versand", back ? "" : SHIPPING[d.shipping] ?? ""],
      ["Dienstleister", d.carrier], ["Sendung", d.tracking_number], ["Packstücke", d.packages ? String(d.packages) : ""]],
    intro: d.note, columns: [{ title: "Pos.", width: 0.08 }, { title: "Artikel", width: 0.72 }, { title: "Menge", width: 0.2, align: "right" }],
    rows: items.map((i) => [String(i.position), [i.name, `Artikelnummer ${i.number}`, i.batch && `Charge ${i.batch}`, i.serials.length && `Seriennummern: ${i.serials.join(", ")}`].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`]),
    totals: [], closing: [back && d.reason ? `Grund: ${d.reason}` : "", "Dieser Beleg ist keine Rechnung."],
    sign: { intro: back ? "Ware vollständig zurückgegeben." : "Ware vollständig und ohne erkennbare Mängel erhalten.", labels: ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift"] },
    signature: d.receiver ? { name: d.receiver, at: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: tenant.timeZone }).format(d.handed_over_at), note: d.handover_note, image: d.signature } : undefined,
  };
}

/** Beendet Gerätezuordnungen zurückgenommener Exemplare; das Gerät bleibt mit seiner Historie beim Kunden sichtbar. */
async function endAssets(c: Client, serialIds: string[]) {
  if (!serialIds.length) return;
  await withCiReason(c, { reason: "Zurückgeliefert" }, () => c.query("UPDATE configuration_item SET status = 'retired', contact_id = NULL, version = version + 1 WHERE present AND id IN (SELECT ci_id FROM serial_asset WHERE serial_id = ANY($1::uuid[]) AND ended_at IS NULL)", [serialIds]));
  await c.query("UPDATE serial_asset SET ended_at = now() WHERE serial_id = ANY($1::uuid[]) AND ended_at IS NULL", [serialIds]);
}

interface ReturnInput { operationId: string; replacement?: boolean; credit?: boolean; reason: string; items: { itemId: string; quantity: string; locationId: string; state?: "available" | "blocked" | "defective"; serials?: string[] }[] }
/** Retoure als Gegenbeleg. Mit Ersatzlieferung wird die ursprüngliche Berechnung immer zurückgenommen, weil die Ersatzlieferung neu berechnet wird. */
async function returnDelivery(c: Client, p: Principal, deliveryId: string, b: ReturnInput) {
  const d = (await c.query("SELECT * FROM delivery WHERE id = $1", [deliveryId])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  if (d.kind !== "delivery" || d.status !== "posted") throw new AppError(409, "STATE_INVALID");
  if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
  await lockSales(c, d.sales_document_id, false);
  const number = await nextNumber(c, "delivery"), on = await today(c), replacement = b.replacement ?? false, credit = replacement || (b.credit ?? true);
  const id = (await c.query(
    `INSERT INTO delivery (tenant_id, number, kind, partner_id, site_id, contact_id, sales_document_id, returns_id, address, replacement, credit, reason) VALUES ($1,$2,'return',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.tenantId, number, d.partner_id, d.site_id, d.contact_id, d.sales_document_id, d.id, d.address, replacement, credit, b.reason.trim()])).rows[0].id as string;
  const back: string[] = [];
  for (const [index, x] of b.items.entries()) {
    const i = (await c.query(
      `SELECT i.*, i.quantity::text AS quantity, (SELECT coalesce(sum(r.quantity), 0)::text FROM delivery_item r JOIN delivery h ON h.id = r.delivery_id WHERE r.returns_item_id = i.id AND h.status = 'posted') AS returned FROM delivery_item i WHERE i.id = $1 AND i.delivery_id = $2`, [x.itemId, d.id])).rows[0];
    if (!i) throw invalid(`items/${index}/itemId`, "REFERENCE_INVALID");
    const same = b.items.filter((o) => o.itemId === x.itemId).reduce((sum, o) => add(sum, o.quantity), "0");
    if (!isQuantity(x.quantity) || compare(same, subtract(i.quantity, i.returned)) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    const product = await loadProduct(c, i.product_id), state: StockState = x.state ?? "blocked";
    const serials = product.tracking === "serial" ? await findSerials(c, product.id, x.serials ?? [], x.quantity) : [];
    // Nur Exemplare dieser Lieferung, die noch bei diesem Kunden sind
    if (serials.length && (await c.query("SELECT count(*)::int AS n FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = $1 AND x.serial_id = ANY($2::uuid[]) AND s.partner_id = $3 AND s.status IN ('delivered', 'installed')", [i.id, serials, d.partner_id])).rows[0].n !== serials.length)
      throw invalid(`items/${index}/serials`, "SERIAL_UNKNOWN");
    const line = (await c.query(
      `INSERT INTO delivery_item (tenant_id, partner_id, delivery_id, position, sales_item_id, returns_item_id, product_id, name, quantity, unit, location_id, batch_id, state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [p.tenantId, d.partner_id, id, index + 1, i.sales_item_id, i.id, product.id, i.name, x.quantity, i.unit, x.locationId, i.batch_id, state])).rows[0].id as string;
    for (const serialId of serials) await c.query("INSERT INTO delivery_item_serial (tenant_id, partner_id, item_id, serial_id) VALUES ($1,$2,$3,$4)", [p.tenantId, d.partner_id, line, serialId]);
    const origins = (await c.query("SELECT id, serial_id, unit_cost::text AS cost FROM stock_movement WHERE document_type = 'delivery' AND document_item_id = $1 AND kind = 'delivery' ORDER BY seq", [i.id])).rows;
    await book(c, p, (serials.length ? serials : [null]).map((serialId): Booking => {
      const origin = origins.find((o) => o.serial_id === serialId) ?? origins[0];
      return { kind: "delivery_return", productId: product.id, quantity: serialId ? "1" : x.quantity, to: { locationId: x.locationId, state }, serialId, batchId: i.batch_id, partnerId: d.partner_id, unitCost: origin?.cost ?? null, originId: origin?.id ?? null,
        document: { type: "delivery", id, itemId: line }, reason: b.reason, key: `delivery:${line}:${serialId ?? ""}` };
    }));
    if (credit) await creditBillable(c, p, { type: "delivery_item", id: i.id }, { type: "delivery_item", id: line }, x.quantity, on);
    back.push(...serials);
  }
  await endAssets(c, back);
  await linkDocuments(c, p, { type: "delivery", id: d.id }, { type: "delivery", id });
  await c.query("UPDATE delivery SET status = 'posted', posted_at = now(), posted_by_name = $2, delivered_on = $3 WHERE id = $1", [id, await actorName(c, p), on]);
  await storePaper(c, p, "delivery", id, 1, await paper(c, p, id, false));
  return { id, number };
}

// ── Material am Serviceauftrag ──
/** Material eines Serviceauftrags ohne Kosten, abzüglich Rückgaben; auch Grundlage für den Leistungsnachweis */
export async function orderMaterial(c: Client, orderId: string): Promise<{ description: string; quantity: string; unit: string; day: string }[]> {
  return (await c.query(
    `SELECT p.name || CASE WHEN m.serial_id IS NOT NULL THEN ' (SN ' || s.number || ')' ELSE '' END || CASE m.kind WHEN 'issue_warranty' THEN ' – Garantie' ELSE '' END AS description,
            sum(m.quantity - coalesce(r.quantity, 0))::text AS quantity, m.unit, min(m.created_at AT TIME ZONE 'Europe/Berlin')::date::text AS day
     FROM stock_movement m JOIN product p ON p.id = m.product_id LEFT JOIN stock_serial s ON s.id = m.serial_id LEFT JOIN LATERAL (SELECT sum(quantity) AS quantity FROM stock_movement x WHERE x.origin_id = m.id AND x.kind = 'issue_return') r ON true
     WHERE m.document_type = 'service_order' AND m.document_id = $1 AND m.kind IN ('issue_service', 'issue_warranty') GROUP BY p.name, m.kind, m.serial_id, s.number, m.unit HAVING sum(m.quantity - coalesce(r.quantity, 0)) > 0 ORDER BY min(m.seq)`, [orderId])).rows;
}
interface Withdrawal { operationId: string; kind: MovementKind; productId: string; quantity: string; locationId: string; serials?: string[]; batch?: BatchInput; reason?: string; billable?: boolean; unitPrice?: string; discountPercent?: string }
async function serviceOrder(c: Client, orderId: string) {
  const { rows } = await c.query("SELECT id, number, title, partner_id, status FROM service_order WHERE id = $1 FOR UPDATE", [orderId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0] as { id: string; number: string; title: string; partner_id: string; status: string };
}
export async function withdraw(c: Client, p: Principal, orderId: string, b: Withdrawal) {
  const order = await serviceOrder(c, orderId), product = await loadProduct(c, b.productId);
  if (!product.stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
  if (b.kind !== "issue_service" && !b.reason?.trim()) throw invalid("reason", "REASON_REQUIRED");
  if (b.unitPrice !== undefined || b.discountPercent !== undefined) requirePermission(p, "sales.write");
  const serialIds = product.tracking === "serial" ? await findSerials(c, product.id, b.serials ?? [], b.quantity) : [];
  const batch = product.tracking === "batch" ? await batchId(c, p, product.id, b.batch) : null;
  const booked = await takeStock(c, p, {
    kind: b.kind, product, quantity: b.quantity, locationId: b.locationId, batchId: batch, serialIds, demand: { serviceOrderId: order.id }, partnerId: order.partner_id, document: { type: "service_order", id: order.id }, reason: b.reason ?? "", key: `service_order:${b.operationId}`,
  });
  // Garantie, Verbrauchsmaterial und Verlust gehen zulasten des Betriebs
  if (b.kind === "issue_service" && b.billable !== false) for (const m of booked) {
    const on = await today(c);
    await addBillable(c, p, {
      partnerId: order.partner_id, source: { type: "stock_movement", id: m.id }, reference: { type: "service_order", id: order.id, label: order.number }, productId: product.id, name: product.name, description: `Material zu ${order.number}`, serviceFrom: on, serviceTo: on,
      quantity: m.quantity, unit: product.unit, unitCode: product.unit_code, unitPrice: b.unitPrice ?? product.sales_price, discountPercent: b.discountPercent ?? "0", taxClass: product.tax_class, costAmount: totalCost([m]),
    });
  }
  return { movementIds: booked.map((m) => m.id) };
}
async function giveBack(c: Client, p: Principal, orderId: string, b: { operationId: string; movementId: string; quantity: string; locationId: string; state?: StockState; reason?: string }) {
  const order = await serviceOrder(c, orderId);
  const m = (await c.query(
    `SELECT m.*, m.quantity::text AS quantity, m.unit_cost::text AS unit_cost, (SELECT coalesce(sum(quantity), 0)::text FROM stock_movement x WHERE x.origin_id = m.id AND x.kind = 'issue_return') AS returned FROM stock_movement m
     WHERE m.id = $1 AND m.document_type = 'service_order' AND m.document_id = $2 AND m.kind IN ('issue_service', 'issue_warranty', 'issue_consumable')`, [b.movementId, orderId])).rows[0];
  if (!m) throw new AppError(404, "NOT_FOUND");
  if (!isQuantity(b.quantity) || compare(b.quantity, subtract(m.quantity, m.returned)) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
  const [done] = await book(c, p, [{
    kind: "issue_return", productId: m.product_id, quantity: b.quantity, to: { locationId: b.locationId, state: b.state ?? "available" }, serialId: m.serial_id, batchId: m.batch_id, partnerId: order.partner_id, unitCost: m.unit_cost, originId: m.id,
    document: { type: "service_order", id: orderId }, reason: b.reason ?? "", key: `service_order:${b.operationId}`,
  }]);
  const billing = await creditBillable(c, p, { type: "stock_movement", id: m.id }, { type: "stock_movement", id: done!.id }, b.quantity, await today(c));
  if (m.serial_id) await endAssets(c, [m.serial_id]);
  return { movementId: done!.id, billing };
}

const itemsSchema = { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["salesItemId", "quantity", "locationId"], properties: { salesItemId: uuid, quantity: quantitySchema, locationId: uuid, serials: serialsSchema, batch: { type: ["string", "null"], maxLength: 100 } } } } as const;
const headProperties = { siteId: nullableUuid, contactId: nullableUuid, note: noteSchema, internalNote: noteSchema, shipping: { type: "string", enum: ["own", "carrier", "pickup"] }, carrier: { type: "string", maxLength: 100 }, trackingNumber: { type: "string", maxLength: 100 }, packages: { type: ["integer", "null"], minimum: 1, maximum: 9999 } } as const;
interface Head { siteId?: string | null; contactId?: string | null; note?: string; internalNote?: string; shipping?: string; carrier?: string; trackingNumber?: string; packages?: number | null }
const headValues = (b: Head) => [b.siteId ?? null, b.contactId ?? null, b.note ?? "", b.internalNote ?? "", b.shipping ?? "own", b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? "", b.packages ?? null];

// ── Kommissionierung und Übergabe; dieselben Funktionen hinter REST-Route und App-Vorgang ──
export interface PickEntry { id: string; quantity?: string; locationId?: string; batch?: string | null; serials?: string[]; reason?: string }
const pickEntry = { type: "object", additionalProperties: false, required: ["id"], properties: { id: uuid, quantity: quantitySchema, locationId: uuid, batch: { type: ["string", "null"], maxLength: 100 }, serials: serialsSchema, reason: { type: "string", maxLength: 500 } } } as const;
export const PICK_BODY = { type: "object", additionalProperties: false, properties: { items: { type: "array", maxItems: 300, items: pickEntry } } } as const;
/**
 * Bestätigt, was tatsächlich zusammengestellt wurde. Nicht genannte Positionen gelten wie geplant; mehrere Einträge je Position stehen für mehrere Entnahmeorte.
 * Weniger als geplant verlangt einen Grund: Die Fehlmenge bleibt am Auftrag offen und steht in der internen Notiz. Geprüft wird sofort, ob die Ware dort liegt.
 */
export async function pickDelivery(c: Client, p: Principal, deliveryId: string, ifMatch: string | undefined, given: PickEntry[]): Promise<{ version: number; status: string }> {
  const d = await lockDelivery(c, deliveryId, ifMatch);
  if (!["draft", "picked"].includes(d.status) || !d.sales_document_id) throw new AppError(409, "DOCUMENT_FINAL");
  const order = await lockSales(c, d.sales_document_id);
  const items = (await c.query(
    `SELECT i.id, i.sales_item_id, i.product_id, i.name, i.unit, i.quantity::text, i.location_id, i.batch_id, ARRAY(SELECT serial_id FROM delivery_item_serial s WHERE s.item_id = i.id) AS serials FROM delivery_item i WHERE i.delivery_id = $1 ORDER BY i.position`, [d.id])).rows;
  const unknown = given.findIndex((g) => !items.some((i) => i.id === g.id));
  if (unknown >= 0) throw invalid(`items/${unknown}/id`, "REFERENCE_INVALID");
  const lines: Line[] = [], short: string[] = [];
  for (const i of items) {
    const product = await loadProduct(c, i.product_id), entries = given.map((g, index) => ({ ...g, index })).filter((g) => g.id === i.id);
    const line = { salesItemId: i.sales_item_id as string, product };
    if (!entries.length) {
      if (product.tracking === "serial" && compare(i.quantity, String(i.serials.length)) !== 0) throw invalid("serials", "SERIAL_COUNT");
      lines.push({ ...line, quantity: i.quantity, locationId: i.location_id, batchId: i.batch_id, serialIds: i.serials });
      continue;
    }
    const sum = entries.reduce((total, e) => add(total, e.quantity ?? i.quantity), "0"), first = entries[0]!.index;
    if (compare(sum, i.quantity) > 0) throw invalid(`items/${first}/quantity`, "QUANTITY_EXCEEDED");
    if (compare(sum, i.quantity) < 0) {
      const reason = entries.map((e) => e.reason?.trim()).find(Boolean);
      if (!reason) throw invalid(`items/${first}/reason`, "REASON_REQUIRED");
      short.push(`Fehlmenge ${i.name}: ${germanNumber(sum)} statt ${germanNumber(i.quantity)} ${i.unit} – ${reason}`);
    }
    for (const e of entries) {
      const quantity = e.quantity ?? (i.quantity as string);
      if (compare(quantity, "0") === 0) continue;
      const batch = product.tracking !== "batch" ? null : e.batch ? await batchId(c, p, product.id, { number: e.batch }) : i.batch_id;
      const serialIds = product.tracking !== "serial" ? [] : e.serials ? await findSerials(c, product.id, e.serials, quantity) : i.serials;
      if (product.tracking === "serial" && compare(quantity, String(serialIds.length)) !== 0) throw invalid(`items/${e.index}/serials`, "SERIAL_COUNT");
      lines.push({ ...line, quantity, locationId: e.locationId ?? i.location_id, batchId: batch, serialIds });
    }
  }
  if (!lines.length) throw invalid("items", "REQUIRED");
  const used = lines.flatMap((x) => x.serialIds);
  if (new Set(used).size !== used.length) throw invalid("serials", "SERIAL_DUPLICATE");
  for (const x of lines) {
    if (x.serialIds.length) {
      // Am genannten Ort, eigen, frei oder für genau diesen Auftrag zurückgelegt
      const { n } = (await c.query(
        `SELECT count(*)::int AS n FROM stock_serial s WHERE s.id = ANY($1::uuid[]) AND s.location_id = $2 AND s.owner_id IS NULL AND (s.state = 'available' OR s.state = 'reserved' AND EXISTS (
           SELECT 1 FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id WHERE r.serial_id = s.id AND r.open_quantity > 0 AND i.document_id = $3))`, [x.serialIds, x.locationId, order.id])).rows[0];
      if (n !== x.serialIds.length) throw new AppError(409, "SERIAL_ELSEWHERE");
      continue;
    }
    const wanted = lines.filter((o) => o.product.id === x.product.id && o.locationId === x.locationId && o.batchId === x.batchId).reduce((total, o) => add(total, o.quantity), "0");
    const { there } = (await c.query(
      `SELECT (coalesce((SELECT sum(quantity) FROM stock_balance WHERE product_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3 AND state = 'available' AND owner_id IS NULL), 0)
         + coalesce((SELECT sum(r.open_quantity) FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id WHERE r.product_id = $1 AND r.location_id = $2 AND r.batch_id IS NOT DISTINCT FROM $3 AND i.document_id = $4), 0))::text AS there`,
      [x.product.id, x.locationId, x.batchId, order.id])).rows[0];
    if (compare(wanted, there) > 0) throw new AppError(409, "STOCK_INSUFFICIENT", { hint: x.product.name });
  }
  if (given.length) {
    await c.query("DELETE FROM delivery_item_serial WHERE item_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1)", [d.id]);
    await c.query("DELETE FROM delivery_item WHERE delivery_id = $1", [d.id]);
    await writeLines(c, p, d, lines);
  }
  return (await c.query("UPDATE delivery SET status = 'picked', internal_note = concat_ws(E'\\n', nullif(internal_note, ''), $2::text) WHERE id = $1 RETURNING version, status", [d.id, short.length ? short.join("\n") : null])).rows[0];
}

export const DELIVERY_HANDOVER_BODY = { type: "object", additionalProperties: false, required: ["name", "handedOverAt"], properties: { name: { type: "string", minLength: 1, maxLength: 200 }, handedOverAt: instant, note: noteSchema, signature: { type: "string", maxLength: 400000 } } } as const;
export const DELIVERY_POST_BODY = { type: "object", additionalProperties: false, properties: { deliveredOn: { type: "string", format: "date" }, shipping: headProperties.shipping, carrier: headProperties.carrier, trackingNumber: headProperties.trackingNumber, packages: headProperties.packages } } as const;
export interface PostInput { deliveredOn?: string; shipping?: string; carrier?: string; trackingNumber?: string; packages?: number | null }
/** Bucht eine kommissionierte Lieferung, wahlweise mit den Versandangaben vom Packtisch. */
export async function postDelivery(c: Client, p: Principal, deliveryId: string, ifMatch: string | undefined, b: PostInput): Promise<{ version: number; status: string }> {
  const d = await lockDelivery(c, deliveryId, ifMatch), now = await today(c), on = b.deliveredOn ?? now;
  if (!["draft", "picked"].includes(d.status)) throw new AppError(409, "DOCUMENT_FINAL");
  if (on > now) throw invalid("deliveredOn");
  if (b.shipping !== undefined)
    await c.query("UPDATE delivery SET shipping = $2, carrier = $3, tracking_number = $4, packages = $5 WHERE id = $1", [d.id, b.shipping, b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? "", b.packages ?? null]);
  await post(c, p, d.id, on);
  return (await c.query("SELECT version, status FROM delivery WHERE id = $1", [d.id])).rows[0];
}

export interface DeliveryHandover { name: string; handedOverAt: string; note?: string; signature?: string }
/** Einfacher Übergabenachweis; der Lieferschein erhält eine neue Fassung. */
export async function handOverDelivery(c: Client, p: Principal, deliveryId: string, b: DeliveryHandover): Promise<void> {
  const image = b.signature ? Buffer.from(b.signature.replace(/^data:image\/png;base64,/, ""), "base64") : null;
  if (image && !image.subarray(0, 8).equals(PNG)) throw invalid("signature");
  if (new Date(b.handedOverAt).getTime() > Date.now() + 5 * 60_000) throw invalid("handedOverAt");
  if (!b.name.trim()) throw invalid("name", "REQUIRED");
  const d = (await c.query("SELECT partner_id, kind, status FROM delivery WHERE id = $1 FOR UPDATE", [deliveryId])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  if (d.status !== "posted" || d.kind !== "delivery") throw new AppError(409, "STATE_INVALID");
  await c.query("INSERT INTO delivery_handover (tenant_id, partner_id, delivery_id, name, handed_over_at, note, signature) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, d.partner_id, deliveryId, b.name.trim(), b.handedOverAt, b.note?.trim() ?? "", image]);
  try { await storePaper(c, p, "delivery", deliveryId, 2, await paper(c, p, deliveryId, false)); }
  catch (e) { if (image && !(e as { code?: string }).code) throw invalid("signature"); throw e; } // beschädigtes Bild
}
/** Übergabe beim Kunden: bucht die Lieferung, falls sie noch nicht gebucht ist, und hält den Empfang fest. */
export async function deliverAndHandOver(c: Client, p: Principal, deliveryId: string, ifMatch: string | undefined, b: DeliveryHandover): Promise<number> {
  const d = await lockDelivery(c, deliveryId, ifMatch);
  if (new Date(b.handedOverAt).getTime() > Date.now() + 5 * 60_000) throw invalid("handedOverAt");
  // Geliefert ist die Ware am Tag der Übergabe, auch wenn das Gerät erst später Verbindung hatte
  const now = await today(c), day = localDay(new Date(b.handedOverAt).getTime(), "Europe/Berlin");
  if (d.status !== "posted") await postDelivery(c, p, d.id, ifMatch, { deliveredOn: day > now ? now : day });
  await handOverDelivery(c, p, d.id, b);
  return (await c.query("SELECT version FROM delivery WHERE id = $1", [d.id])).rows[0].version;
}

export async function deliveriesPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "stock.read" }, write = { permission: "stock.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["deliveries"], summary, ...more });
  const op = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required: ["operationId", ...required], properties: { operationId: uuid, ...properties } });
  const pdf = (reply: import("fastify").FastifyReply, name: string, file: Buffer) =>
    reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").send(file);

  // ── Auftragserfüllung ──
  app.get("/api/v1/fulfilment/:id", { config: read, schema: meta("Kundenauftrag aus Sicht des Lagers: offene, reservierte, bestellte und gelieferte Mengen, ohne Preise", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
    const [d] = await q(
      `SELECT d.id, d.number, d.title, d.partner_id AS "partnerId", b.name AS "partnerName", d.site_id AS "siteId", d.contact_id AS "contactId", d.status, d.document_date::text AS "documentDate", d.delivery_date::text AS "deliveryDate", d.customer_reference AS "customerReference"
       FROM sales_document d JOIN business_partner b ON b.id = d.partner_id WHERE d.id = $1 AND d.kind = 'order'`);
    if (!d) throw new AppError(404, "NOT_FOUND");
    return {
      ...d,
      items: await q(
        `SELECT s.id, i.position, s.product_id AS "productId", p.number AS "productNumber", i.name, i.unit, p.tracking, s.ordered::text, s.delivered::text, s.returned::text, s.open::text, s.reserved::text, s.on_order::text AS "onOrder", s.requested::text,
                (SELECT available::text FROM stock_product_list l WHERE l.id = s.product_id) AS available, greatest(s.open - s.reserved - s.on_order - s.requested, 0)::text AS uncovered FROM sales_item_supply s JOIN sales_item i ON i.id = s.id JOIN product p ON p.id = s.product_id WHERE s.document_id = $1 ORDER BY i.position`),
      reservations: await q(
        `SELECT r.id, r.sales_item_id AS "salesItemId", r.open_quantity::text AS quantity, r.location_id AS "locationId", l.code, l.name AS "locationName", s.number AS serial, x.number AS batch, i.name, i.unit, r.version FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id JOIN stock_location l ON l.id = r.location_id
         LEFT JOIN stock_serial s ON s.id = r.serial_id LEFT JOIN stock_batch x ON x.id = r.batch_id WHERE i.document_id = $1 AND r.open_quantity > 0 ORDER BY i.position, l.code, s.number`),
      deliveries: await q(`SELECT id, number, kind, status, delivered_on::text AS "deliveredOn", handed_over AS "handedOver", created_at AS "createdAt" FROM delivery_list WHERE sales_document_id = $1 ORDER BY created_at`),
      purchases: await q(
        `SELECT DISTINCT o.id, o.number, o.status, b.name AS "supplierName", o.expected_on::text AS "expectedOn", o.ship_partner_id IS NOT NULL AS direct FROM purchase_order o JOIN purchase_order_item i ON i.order_id = o.id JOIN sales_item s ON s.id = i.sales_item_id JOIN business_partner b ON b.id = o.supplier_id WHERE s.document_id = $1 ORDER BY o.number`),
    };
  }));
  app.post("/api/v1/fulfilment/:id/reserve", {
    config: write, schema: meta("Verfügbaren Bestand für den Auftrag reservieren; ohne Positionen alle offenen", { params: idParams, body: op([], { items: { type: "array", maxItems: 300, items: { type: "object", additionalProperties: false, required: ["salesItemId"], properties: { salesItemId: uuid, quantity: quantitySchema, locationId: nullableUuid } } } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; items?: { salesItemId: string; quantity?: string; locationId?: string | null }[] };
    return db.asPrincipal(p, (c) => once(c, p, operationId, "stock.reserve", { order: idOf(req), ...b }, async () => {
      const order = await lockSales(c, idOf(req));
      const items = (await c.query("SELECT id, product_id, greatest(open - reserved, 0)::text AS need FROM sales_item_supply WHERE document_id = $1 ORDER BY product_id, id", [order.id])).rows;
      let reserved = "0", missing = "0";
      for (const wish of b.items ?? items.map((i) => ({ salesItemId: i.id as string, quantity: undefined, locationId: undefined }))) {
        const item = items.find((i) => i.id === wish.salesItemId);
        if (!item) throw new AppError(409, "REFERENCE_INVALID");
        const quantity = wish.quantity ?? item.need;
        if (compare(quantity, item.need) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
        if (compare(quantity, "0") <= 0) continue;
        const product = await loadProduct(c, item.product_id);
        const done = await reserveStock(c, p, product, quantity, { salesItemId: item.id }, order.partner_id, { type: "order", id: order.id, itemId: item.id }, await suggestPicks(c, product, quantity, wish.locationId));
        reserved = add(reserved, done); missing = add(missing, subtract(quantity, done));
      }
      return { reserved: round(reserved, 3), missing: round(missing, 3) };
    }));
  });
  app.post("/api/v1/stock/reservations/:id/release", { config: write, schema: meta("Reservierung freigeben; verlangt If-Match", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const r = await lockReservation(c, idOf(req));
      assertVersion(req.headers["if-match"], r.version);
      if (compare(r.open, "0") <= 0) throw new AppError(409, "STATE_INVALID");
      await releaseReservation(c, p, r);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/fulfilment/:id/release", { config: write, schema: meta("Alle Reservierungen eines Auftrags freigeben, auch nach Stornierung", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const order = await lockSales(c, idOf(req), false);
      let released = 0;
      for (const { id } of (await c.query("SELECT id FROM sales_item WHERE document_id = $1", [order.id])).rows) for (const r of await openReservations(c, { salesItemId: id })) { await releaseReservation(c, p, r); released++; }
      return { released };
    });
  });

  // ── Lieferung ──
  app.post("/api/v1/deliveries", {
    config: write, schema: meta("Lieferung als Entwurf anlegen; ohne Positionen aus den Reservierungen des Auftrags", { body: { type: "object", additionalProperties: false, required: ["salesDocumentId"], properties: { salesDocumentId: uuid, items: itemsSchema, ...headProperties } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Head & { salesDocumentId: string; items?: { salesItemId: string; quantity: string; locationId: string }[] };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const order = await lockSales(c, b.salesDocumentId);
      let lines: Line[];
      if (b.items) lines = await resolveLines(c, p, order.id, b.items);
      else {
        // Offene Reservierungen, die noch keinem anderen Entwurf zugeordnet sind, je Position, Ort und Charge bündeln
        lines = [];
        for (const r of (await c.query(
          `SELECT r.sales_item_id, r.product_id, r.location_id, r.batch_id, sum(r.open_quantity)::text AS quantity, array_remove(array_agg(r.serial_id), NULL) AS serials FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id
           WHERE i.document_id = $1 AND r.open_quantity > 0 AND NOT EXISTS (SELECT 1 FROM delivery_item x JOIN delivery d ON d.id = x.delivery_id WHERE x.sales_item_id = r.sales_item_id AND d.status IN ('draft', 'picked'))
           GROUP BY r.sales_item_id, r.product_id, r.location_id, r.batch_id, i.position ORDER BY i.position`, [order.id])).rows)
          lines.push({ salesItemId: r.sales_item_id, product: await loadProduct(c, r.product_id), quantity: r.quantity, locationId: r.location_id, batchId: r.batch_id, serialIds: r.serials });
        if (!lines.length) throw invalid("items", "REQUIRED");
      }
      const number = await nextNumber(c, "delivery");
      const id = (await c.query(
        `INSERT INTO delivery (tenant_id, number, partner_id, sales_document_id, site_id, contact_id, note, internal_note, shipping, carrier, tracking_number, packages) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [p.tenantId, number, order.partner_id, order.id, ...headValues({ ...b, siteId: b.siteId === undefined ? order.site_id : b.siteId, contactId: b.contactId === undefined ? order.contact_id : b.contactId })])).rows[0].id as string;
      await writeLines(c, p, { id, partner_id: order.partner_id }, lines);
      return { id, number };
    }));
  });
  app.put("/api/v1/deliveries/:id", {
    config: write, schema: meta("Entwurf ändern; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: itemsSchema, ...headProperties } } }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Head & { items: { salesItemId: string; quantity: string; locationId: string }[] };
    return db.asPrincipal(p, async (c) => {
      const d = await lockDelivery(c, idOf(req), req.headers["if-match"]);
      if (!["draft", "picked"].includes(d.status)) throw new AppError(409, "DOCUMENT_FINAL");
      const lines = await resolveLines(c, p, d.sales_document_id!, b.items);
      await c.query("DELETE FROM delivery_item_serial WHERE item_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1)", [d.id]);
      await c.query("DELETE FROM delivery_item WHERE delivery_id = $1", [d.id]);
      await writeLines(c, p, d, lines);
      // Geänderte Mengen müssen erneut kommissioniert werden
      return (await c.query("UPDATE delivery SET status = 'draft', site_id = $2, contact_id = $3, note = $4, internal_note = $5, shipping = $6, carrier = $7, tracking_number = $8, packages = $9 WHERE id = $1 RETURNING version", [d.id, ...headValues(b)])).rows[0];
    });
  });
  app.get("/api/v1/deliveries/:id", { config: read, schema: meta("Lieferung oder Retoure mit Positionen und Serien", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const d = (await c.query(
      `SELECT d.id, d.number, d.kind, d.status, d.version, d.partner_id AS "partnerId", b.name AS "partnerName", d.site_id AS "siteId", s.name AS "siteName", d.contact_id AS "contactId", d.sales_document_id AS "salesDocumentId", o.number AS "orderNumber", d.receipt_id AS "receiptId", r.number AS "receiptNumber",
              d.returns_id AS "returnsId", x.number AS "returnsNumber", d.address, d.note, d.internal_note AS "internalNote", d.shipping, d.carrier, d.tracking_number AS "trackingNumber", d.packages, d.replacement, d.credit, d.reason, d.delivered_on::text AS "deliveredOn",
              d.posted_by_name AS "postedBy", d.posted_at AS "postedAt", d.created_by_name AS "createdBy", d.created_at AS "createdAt", h.name AS "receiver", h.handed_over_at AS "handedOverAt", h.note AS "handoverNote", h.signature IS NOT NULL AS "signed"
       FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN site s ON s.id = d.site_id LEFT JOIN sales_document o ON o.id = d.sales_document_id LEFT JOIN goods_receipt r ON r.id = d.receipt_id LEFT JOIN delivery x ON x.id = d.returns_id
       LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.id = $1`, [idOf(req)])).rows[0];
    if (!d) throw new AppError(404, "NOT_FOUND");
    return {
      ...d,
      items: (await c.query(
        `SELECT i.id, i.position, i.sales_item_id AS "salesItemId", i.product_id AS "productId", p.number AS "productNumber", p.tracking, i.name, i.quantity::text, i.unit, i.location_id AS "locationId", l.code AS location, i.batch_id AS "batchId", b.number AS batch, i.state,
                (SELECT coalesce(sum(r.quantity), 0)::text FROM delivery_item r JOIN delivery h ON h.id = r.delivery_id WHERE r.returns_item_id = i.id AND h.status = 'posted') AS returned,
                ARRAY(SELECT json_build_object('id', s.id, 'number', s.number, 'ciId', a.ci_id, 'ciNumber', g.number, 'here', s.partner_id IS NOT DISTINCT FROM i.partner_id AND s.status IN ('delivered', 'installed')) FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id LEFT JOIN serial_asset a ON a.serial_id = s.id AND a.ended_at IS NULL LEFT JOIN configuration_item g ON g.id = a.ci_id WHERE x.item_id = i.id ORDER BY s.number) AS serials
         FROM delivery_item i JOIN product p ON p.id = i.product_id JOIN stock_location l ON l.id = i.location_id LEFT JOIN stock_batch b ON b.id = i.batch_id WHERE i.delivery_id = $1 ORDER BY i.position`, [d.id])).rows,
      returns: (await c.query(`SELECT id, number, delivered_on::text AS "deliveredOn", reason, replacement, credit FROM delivery WHERE returns_id = $1 ORDER BY created_at`, [d.id])).rows,
    };
  }));
  app.post("/api/v1/deliveries/:id/pick", {
    config: write, schema: meta("Kommissionierung bestätigen, wahlweise mit tatsächlicher Menge, Entnahmeort und Serien je Position; eine Fehlmenge verlangt einen Grund und bleibt am Auftrag offen. Verlangt If-Match", { params: idParams, body: PICK_BODY }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => pickDelivery(c, p, idOf(req), req.headers["if-match"], (req.body as { items?: PickEntry[] }).items ?? []));
  });
  app.post("/api/v1/deliveries/:id/post", {
    config: write, schema: meta("Lieferung buchen: Bestand, Fakturavorrat und Lieferschein; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, properties: { deliveredOn: { type: "string", format: "date" } } } }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => postDelivery(c, p, idOf(req), req.headers["if-match"], (req.body as PostInput | null) ?? {}));
  });
  app.post("/api/v1/deliveries/:id/cancel", { config: write, schema: meta("Entwurf verwerfen; Reservierungen bleiben. Verlangt If-Match", { params: idParams }) }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const d = await lockDelivery(c, idOf(req), req.headers["if-match"]);
      if (!["draft", "picked"].includes(d.status)) throw new AppError(409, "DOCUMENT_FINAL");
      await c.query("UPDATE delivery SET status = 'cancelled' WHERE id = $1", [d.id]);
    });
    return reply.code(204).send();
  });
  app.patch("/api/v1/deliveries/:id/shipping", {
    config: write, schema: meta("Versandangaben ergänzen; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["carrier", "trackingNumber", "packages"], properties: { carrier: headProperties.carrier, trackingNumber: headProperties.trackingNumber, packages: headProperties.packages } } }),
  }, async (req) => {
    const b = req.body as { carrier: string; trackingNumber: string; packages: number | null };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const d = await lockDelivery(c, idOf(req), req.headers["if-match"]);
      if (d.status === "cancelled" || d.kind !== "delivery") throw new AppError(409, "DOCUMENT_FINAL");
      return (await c.query("UPDATE delivery SET carrier = $2, tracking_number = $3, packages = $4 WHERE id = $1 RETURNING version", [d.id, b.carrier.trim(), b.trackingNumber.trim(), b.packages])).rows[0];
    });
  });
  app.post("/api/v1/deliveries/:id/handover", {
    bodyLimit: 512 * 1024, config: write, schema: meta("Übergabe mit Name und wahlweise Unterschrift (PNG, Base64) festhalten; der Lieferschein erhält eine neue Fassung", { params: idParams, body: DELIVERY_HANDOVER_BODY }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => handOverDelivery(c, p, idOf(req), req.body as DeliveryHandover));
    return reply.code(204).send();
  });
  app.post("/api/v1/deliveries/:id/returns", {
    config: write, schema: meta("Retoure als Gegenbeleg buchen und die Berechnung zurücknehmen", { params: idParams, body: op(["items", "reason"], {
      replacement: { type: "boolean" }, credit: { type: "boolean" }, reason: noteSchema, items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["itemId", "quantity", "locationId"], properties: {
        itemId: uuid, quantity: quantitySchema, locationId: uuid, state: { type: "string", enum: ["available", "blocked", "defective"] }, serials: serialsSchema } } } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as ReturnInput, { operationId, ...payload } = b;
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "delivery.return", { delivery: idOf(req), ...payload }, () => returnDelivery(c, p, idOf(req), b))));
  });
  app.get("/api/v1/deliveries/:id/pdf", { config: read, schema: meta("Festgeschriebener Lieferschein, vorher als Entwurf", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM delivery WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const stored = await storedPaper(c, "delivery", idOf(req));
      if (stored) return stored;
      const content = await paper(c, p, idOf(req), true);
      return { number: `${content.number}-Entwurf`, file: await renderPaper(content) };
    });
    return pdf(reply, file.number, file.file);
  });

  // ── Kundenportal: feste Spalten, nur gebuchte Belege des eigenen Unternehmens ──
  const portal = { permission: "order.read" };
  const own = (p: Principal) => { if (!p.partnerId) throw new AppError(403, "FORBIDDEN"); return p.partnerId; };
  app.get("/api/v1/portal/deliveries", { config: portal, schema: { tags: ["portal"], summary: "Eigene Lieferungen und Rücknahmen des angemeldeten Kunden; outstanding nennt bestätigte, noch nicht vollständig gelieferte Aufträge" } }, async (req) => {
    const p = requirePrincipal(req), partnerId = own(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const value = (await c.query(
        `SELECT d.id, d.number, d.kind, d.delivered_on::text AS "deliveredOn", o.number AS "orderNumber", o.customer_reference AS "customerReference", d.shipping, d.carrier, d.tracking_number AS "trackingNumber", h.name AS receiver, h.handed_over_at AS "handedOverAt",
                ARRAY(SELECT json_build_object('position', i.position, 'name', i.name, 'quantity', i.quantity::text, 'unit', i.unit, 'serials', ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number)) FROM delivery_item i WHERE i.delivery_id = d.id ORDER BY i.position) AS items
         FROM delivery d LEFT JOIN sales_document o ON o.id = d.sales_document_id LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.partner_id = $1 AND d.status = 'posted' ORDER BY d.delivered_on DESC, d.number DESC LIMIT 200`, [partnerId])).rows;
      // Erst wenn der Kunde den Auftrag kennt: bestätigt oder schon teilweise geliefert. Bestand und Bestellungen beim Lieferanten bleiben intern
      const outstanding = (await c.query(
        `SELECT o.id, o.number, o.title, o.customer_reference AS "customerReference", o.document_date::text AS "orderedOn", o.delivery_date::text AS "expectedOn",
                json_agg(json_build_object('name', i.name, 'unit', i.unit, 'ordered', s.ordered::text, 'open', s.open::text) ORDER BY i.position) AS items
         FROM sales_document o JOIN sales_item_supply s ON s.document_id = o.id AND s.open > 0 JOIN sales_item i ON i.id = s.id
         WHERE o.kind = 'order' AND o.partner_id = $1 AND o.status = 'open' AND (o.sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM delivery x WHERE x.sales_document_id = o.id AND x.status = 'posted'))
         GROUP BY o.id ORDER BY o.delivery_date NULLS LAST, o.number LIMIT 100`, [partnerId])).rows;
      return { value, outstanding };
    }));
  });
  app.get("/api/v1/portal/deliveries/:id/pdf", { config: portal, schema: { tags: ["portal"], summary: "Lieferschein des angemeldeten Kunden", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = own(p);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () =>
      ((await c.query("SELECT 1 FROM delivery WHERE id = $1 AND partner_id = $2 AND status = 'posted'", [idOf(req), partnerId])).rowCount ? storedPaper(c, "delivery", idOf(req)) : undefined)));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return pdf(reply, file.number, file.file);
  });

  // ── Material am Serviceauftrag ──
  app.get("/api/v1/service-orders/:id/material", { config: read, schema: meta("Entnahmen, Rückgaben und Reservierungen eines Serviceauftrags", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      const [order] = await q("SELECT status FROM service_order WHERE id = $1");
      if (!order) throw new AppError(404, "NOT_FOUND");
      const movements = await q(
        `SELECT m.id, m.kind, m.product_id AS "productId", m.product_number AS "productNumber", m.product_name AS "productName", m.quantity::text, m.unit, coalesce(m.from_code, m.to_code) AS location, coalesce(m.from_location_id, m.to_location_id) AS "locationId", m.serial_id AS "serialId", m.serial_number AS serial, m.batch_number AS batch, m.reason,
                m.created_by_name AS "createdBy", m.created_at AS "createdAt", m.unit_cost::text AS "unitCost", (SELECT coalesce(sum(x.quantity), 0)::text FROM stock_movement x WHERE x.origin_id = m.id) AS returned, b.status AS billing, b.net_amount::text AS "netAmount", a.ci_id AS "ciId"
         FROM stock_movement_list m LEFT JOIN billable_item b ON b.source_type = 'stock_movement' AND b.source_id = m.id LEFT JOIN serial_asset a ON a.serial_id = m.serial_id AND a.ended_at IS NULL
         WHERE m.document_type = 'service_order' AND m.document_id = $1 AND m.kind NOT IN ('reserve', 'release') ORDER BY m.seq DESC`);
      if (!p.permissions.has("purchase.read")) movements.forEach((m) => delete m.unitCost);
      if (!p.permissions.has("sales.read")) movements.forEach((m) => delete m.netAmount);
      return {
        closed: ["completed", "closed", "cancelled"].includes(order.status), movements,
        reservations: await q(`SELECT r.id, r.version, p.number AS "productNumber", p.name AS "productName", r.product_id AS "productId", r.open_quantity::text AS quantity, p.unit, r.location_id AS "locationId", l.code AS location, s.number AS serial FROM stock_reservation r JOIN product p ON p.id = r.product_id JOIN stock_location l ON l.id = r.location_id LEFT JOIN stock_serial s ON s.id = r.serial_id WHERE r.service_order_id = $1 AND r.open_quantity > 0 ORDER BY r.created_at`),
        ownLocationId: (await c.query("SELECT id FROM stock_location WHERE user_id = $1 AND active ORDER BY code LIMIT 1", [p.userId])).rows[0]?.id ?? null,
      };
    });
  });
  app.post("/api/v1/service-orders/:id/material", {
    config: write, schema: meta("Material entnehmen: berechnet, Garantie, Verbrauch oder Verlust; die operationId macht Wiederholungen unschädlich", { params: idParams, body: op(["kind", "productId", "quantity", "locationId"], {
      kind: { type: "string", enum: ["issue_service", "issue_warranty", "issue_consumable", "loss"] }, productId: uuid, quantity: quantitySchema, locationId: uuid, serials: serialsSchema, batch: batchSchema, reason: noteSchema, billable: { type: "boolean" }, unitPrice: priceSchema, discountPercent: percentSchema }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Withdrawal, { operationId, ...payload } = b;
    if (!isQuantity(b.quantity)) throw invalid("quantity");
    if (b.unitPrice !== undefined && !isPrice(b.unitPrice)) throw invalid("unitPrice");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "service.withdraw", { order: idOf(req), ...payload }, () => withdraw(c, p, idOf(req), b))));
  });
  app.post("/api/v1/service-orders/:id/material/return", {
    config: write, schema: meta("Nicht verbrauchtes Material zurücklegen und die Berechnung anteilig zurücknehmen", { params: idParams, body: op(["movementId", "quantity", "locationId"], { movementId: uuid, quantity: quantitySchema, locationId: uuid, state: { type: "string", enum: ["available", "blocked", "defective"] }, reason: noteSchema }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; movementId: string; quantity: string; locationId: string }, { operationId, ...payload } = b;
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "service.return", { order: idOf(req), ...payload }, () => giveBack(c, p, idOf(req), b))));
  });
  app.post("/api/v1/service-orders/:id/material/reserve", {
    config: write, schema: meta("Material für einen Serviceauftrag reservieren", { params: idParams, body: op(["productId", "quantity"], { productId: uuid, quantity: quantitySchema, locationId: nullableUuid }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; productId: string; quantity: string; locationId?: string | null };
    if (!isQuantity(b.quantity)) throw invalid("quantity");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "service.reserve", { order: idOf(req), ...b }, async () => {
      const order = await serviceOrder(c, idOf(req)), product = await loadProduct(c, b.productId), demand: Demand = { serviceOrderId: order.id };
      const reserved = await reserveStock(c, p, product, b.quantity, demand, order.partner_id, { type: "service_order", id: order.id }, await suggestPicks(c, product, b.quantity, b.locationId));
      if (compare(reserved, "0") <= 0) throw new AppError(409, "STOCK_INSUFFICIENT");
      return { reserved: round(reserved, 3), missing: round(subtract(b.quantity, reserved), 3) };
    })));
  });
}
