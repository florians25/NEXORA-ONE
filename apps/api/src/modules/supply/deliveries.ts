import type { FastifyInstance } from "fastify";
import { add, compare, isPrice, isQuantity, isWhole, localDay, netUnitPrice, round, subtract, type StockState } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { elevated } from "../../db.ts";
import { signatureImage } from "../png.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { addBillable, linkDocuments } from "../erp.ts";
import { flag, nextNumber } from "../fields.ts";
import { paperText } from "../letterhead.ts";
import { UNPRICED } from "../form.ts";
import { complete, lockDocument, saveItems, settleOrder } from "../sales/documents.ts";
import { priceFor } from "../sales/pricing.ts";
import { assertVersion, idOf, idParams, instant, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import {
  actorName, at, batchId, batchSchema, book, creditBillable, day, findSerials, guid, int, invalid, listSet, loadProduct, lockReservation, noteSchema, nullableDay, nullableUuid, once, openReservations, percentSchema, priceSchema, quantitySchema,
  releaseReservation, requirePermission, reserveStock, serialsSchema, str, suggestPicks, takeStock, today, totalCost, trimReservations, type BatchInput, type Booking, type Demand, type MovementKind, type StockProduct,
} from "./core.ts";
import { ORDER_INBOUND } from "./inbound.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";

export const deliveryModel: Model = {
  Fulfilments: listSet("Fulfilments", "Fulfilment", "fulfilment_list", "stock.read", ["Number", "Title", "PartnerName"], "DocumentDate desc", {
    Number: str("number", 20), Title: str("title"), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), Status: str("status", 20), DocumentDate: day("document_date"), DeliveryDate: day("delivery_date"), Items: int("items"), OpenItems: int("open_items"),
    Ready: flag("ready"), Uncovered: flag("uncovered"), DeliveredPercent: int("delivered_percent"), Partial: flag("partial"), CompleteOnly: flag("complete_only"), OpenDeliveries: int("open_deliveries"),
  }),
  Deliveries: listSet("Deliveries", "Delivery", "delivery_list", "stock.read", ["Number", "PartnerName", "OrderNumber", "TrackingNumber"], "CreatedAt desc", {
    Number: str("number", 20), Kind: str("kind", 20), Status: str("status", 20), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), SalesDocumentID: guid("sales_document_id"), OrderNumber: str("order_number"), Shipping: str("shipping", 20),
    Carrier: str("carrier"), TrackingNumber: str("tracking_number"), DeliveredOn: day("delivered_on"), PlannedOn: day("planned_on"), Overdue: flag("overdue"), Items: int("items"), Content: str("content"), HandedOver: flag("handed_over"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

const ORDER_DELIVERIES = `SELECT id, number, kind, status, planned_on::text AS "plannedOn", overdue, delivered_on::text AS "deliveredOn", handed_over AS "handedOver", items, created_at AS "createdAt" FROM delivery_list`;
/** Lieferungen mit Positionen aus einem der Aufträge in $1 */
const WITH_ORDER = "id IN (SELECT o.delivery_id FROM delivery_order o WHERE o.sales_document_id = ANY($1::uuid[]))";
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
  return rows[0] as SalesOrder;
}
interface SalesOrder { id: string; number: string; partner_id: string; site_id: string | null; contact_id: string | null; status: string; discount: string }
/** Eine Sammellieferung sperrt alle ihre Aufträge, immer in derselben Reihenfolge, damit sich zwei Buchungen nicht gegenseitig blockieren. */
async function lockOrders(c: Client, ids: string[], open = true): Promise<SalesOrder[]> {
  const orders: SalesOrder[] = [];
  for (const id of [...new Set(ids)].sort()) orders.push(await lockSales(c, id, open));
  return orders;
}
/** Aufträge, zu denen die Positionen einer Lieferung gehören; der erste steht auf Position 1 */
const ordersOf = async (c: Client, deliveryId: string): Promise<string[]> => (await c.query("SELECT sales_document_id AS id FROM delivery_order WHERE delivery_id = $1 ORDER BY position", [deliveryId])).rows.map((r) => r.id as string);
/** Aufträge der eingegebenen Positionen; mitliefern lässt sich nur, was demselben Kunden gehört */
async function ordersOfItems(c: Client, partnerId: string, items: { salesItemId: string }[]): Promise<string[]> {
  const rows = (await c.query("SELECT i.id, i.document_id FROM sales_item i JOIN sales_document d ON d.id = i.document_id AND d.kind = 'order' WHERE i.id = ANY($1::uuid[]) AND i.partner_id = $2", [items.map((i) => i.salesItemId), partnerId])).rows as { id: string; document_id: string }[];
  const unknown = items.findIndex((i) => !rows.some((r) => r.id === i.salesItemId));
  if (unknown >= 0) throw invalid(`items/${unknown}/salesItemId`, "REFERENCE_INVALID");
  return rows.map((r) => r.document_id);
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
interface LineInput { salesItemId: string; quantity: string; locationId?: string | undefined; serials?: string[]; batch?: string | null }
/** Reserviertes eines Auftrags, das noch in keinem Entwurf steht, je Position, Ort und Charge gebündelt */
async function freeReservations(c: Client, documentId: string, salesItemId: string | null = null): Promise<{ sales_item_id: string; product_id: string; location_id: string; batch_id: string | null; quantity: string; serials: string[] }[]> {
  return (await c.query(
    `WITH drafted AS (SELECT x.sales_item_id, x.id, x.location_id, x.batch_id, x.quantity FROM delivery_item x JOIN delivery d ON d.id = x.delivery_id JOIN sales_item p ON p.id = x.sales_item_id WHERE p.document_id = $1 AND d.status IN ('draft', 'picked')),
       held AS (SELECT r.sales_item_id, r.product_id, r.location_id, r.batch_id, i.position, sum(r.open_quantity) AS quantity,
                       coalesce(array_agg(r.serial_id ORDER BY r.created_at, r.id) FILTER (WHERE r.serial_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM delivery_item_serial s JOIN drafted x ON x.id = s.item_id WHERE s.serial_id = r.serial_id)), '{}') AS serials
                FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id WHERE i.document_id = $1 AND r.open_quantity > 0 AND ($2::uuid IS NULL OR r.sales_item_id = $2) GROUP BY r.sales_item_id, r.product_id, r.location_id, r.batch_id, i.position)
     SELECT h.sales_item_id, h.product_id, h.location_id, h.batch_id, f.quantity::text, h.serials FROM held h
     CROSS JOIN LATERAL (SELECT h.quantity - coalesce(sum(x.quantity), 0) AS quantity FROM drafted x WHERE x.sales_item_id = h.sales_item_id AND x.location_id = h.location_id AND x.batch_id IS NOT DISTINCT FROM h.batch_id) f
     WHERE f.quantity > 0 ORDER BY h.position, h.location_id`, [documentId, salesItemId])).rows;
}
/** Woher eine Menge kommt, wenn niemand einen Ort nennt: erst aus der Reservierung, dann aus freiem Bestand. undefined, wenn es nicht reicht. */
async function sourceLines(c: Client, product: StockProduct, salesItemId: string, quantity: string, used: Line[]): Promise<Line[] | undefined> {
  const documentId = (await c.query("SELECT document_id FROM sales_item WHERE id = $1", [salesItemId])).rows[0].document_id as string, serial = product.tracking === "serial";
  if (serial && !isWhole(quantity)) return undefined;
  const lines: Line[] = [];
  let rest = quantity;
  const take = (from: { locationId: string; batchId: string | null; quantity: string; serials: string[] }) => {
    if (compare(rest, "0") <= 0 || compare(from.quantity, "0") <= 0) return;
    const part = compare(from.quantity, rest) > 0 ? rest : from.quantity;
    const same = lines.find((l) => l.locationId === from.locationId && l.batchId === from.batchId), serialIds = from.serials.slice(0, Number.parseInt(part, 10));
    if (same) { same.quantity = add(same.quantity, part); same.serialIds.push(...serialIds); }
    else lines.push({ salesItemId, product, quantity: part, locationId: from.locationId, batchId: from.batchId, serialIds });
    rest = subtract(rest, part);
  };
  for (const r of await freeReservations(c, documentId, salesItemId)) take({ locationId: r.location_id, batchId: r.batch_id, quantity: r.quantity, serials: r.serials });
  if (compare(rest, "0") > 0) {
    // Freier Bestand abzüglich dessen, was andere Entwürfe ohne Reservierung schon verplanen
    const taken = new Set([...used, ...lines].flatMap((l) => l.serialIds));
    const drafted = (await c.query("SELECT x.location_id, x.batch_id, sum(greatest(x.quantity - coalesce(r.held, 0), 0))::text AS quantity FROM delivery_item x JOIN delivery d ON d.id = x.delivery_id LEFT JOIN LATERAL (SELECT sum(open_quantity) AS held FROM stock_reservation r WHERE r.sales_item_id = x.sales_item_id AND r.location_id = x.location_id AND r.batch_id IS NOT DISTINCT FROM x.batch_id) r ON true WHERE d.status IN ('draft', 'picked') AND x.product_id = $1 GROUP BY 1, 2", [product.id])).rows;
    const reserved = (await c.query("SELECT s.serial_id FROM delivery_item_serial s JOIN delivery_item x ON x.id = s.item_id JOIN delivery d ON d.id = x.delivery_id WHERE d.status IN ('draft', 'picked') AND x.product_id = $1", [product.id])).rows.map((r) => r.serial_id as string);
    for (const pick of await suggestPicks(c, product, "99999999")) {
      if (pick.serialId) { if (!taken.has(pick.serialId) && !reserved.includes(pick.serialId)) take({ ...pick, serials: [pick.serialId] }); continue; }
      const away = add(drafted.find((x) => x.location_id === pick.locationId && x.batch_id === pick.batchId)?.quantity ?? "0", used.filter((l) => l.product.id === product.id && l.locationId === pick.locationId && l.batchId === pick.batchId).reduce((sum, l) => add(sum, l.quantity), "0"));
      take({ ...pick, quantity: subtract(pick.quantity, away), serials: [] });
    }
  }
  return compare(rest, "0") > 0 ? undefined : lines;
}
/** Nur komplett: Die Lieferung muss alles abdecken, was am Auftrag offen ist. */
async function assertComplete(c: Client, documentId: string, lines: { salesItemId: string; quantity: string }[]) {
  if (!(await c.query("SELECT 1 FROM delivery_rule WHERE sales_document_id = $1 AND complete_only", [documentId])).rowCount) return;
  for (const s of (await c.query("SELECT id, open::text FROM sales_item_supply WHERE document_id = $1 AND open > 0", [documentId])).rows)
    if (compare(lines.filter((l) => l.salesItemId === s.id).reduce((sum, l) => add(sum, l.quantity), "0"), s.open) < 0) throw new AppError(409, "COMPLETE_ONLY");
}
/** Ordnet eingegebene Positionen ihren Aufträgen zu und löst Nummern in Exemplare und Chargen auf. */
export async function resolveLines(c: Client, p: Principal, documentIds: string[], items: LineInput[], deliveryId: string | null = null): Promise<Line[]> {
  const lines: Line[] = [], used: Line[] = [];
  for (const [index, x] of items.entries()) {
    const supply = (await c.query(
      // Was schon in einem anderen Entwurf steht, ist vergeben
      `SELECT product_id, greatest(open - planned + (SELECT coalesce(sum(quantity), 0) FROM delivery_item i WHERE i.sales_item_id = $1 AND i.delivery_id = $3), 0)::text AS free FROM sales_item_supply WHERE id = $1 AND document_id = ANY($2::uuid[])`, [x.salesItemId, documentIds, deliveryId])).rows[0];
    if (!supply) throw invalid(`items/${index}/salesItemId`, "REFERENCE_INVALID");
    const wanted = items.filter((i) => i.salesItemId === x.salesItemId).reduce((sum, i) => add(sum, i.quantity), "0");
    if (!isQuantity(x.quantity) || compare(wanted, supply.free) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    const product = await loadProduct(c, supply.product_id);
    // Genannte Exemplare bestimmen den Ort selbst
    if (!x.locationId && product.tracking === "serial" && x.serials?.length) {
      const ids = await findSerials(c, product.id, x.serials, x.quantity);
      const { rows } = await c.query("SELECT location_id, array_agg(id) AS ids FROM stock_serial WHERE id = ANY($1::uuid[]) AND location_id IS NOT NULL AND state IN ('available', 'reserved') GROUP BY location_id ORDER BY location_id", [ids]);
      if (rows.reduce((n, r) => n + r.ids.length, 0) !== ids.length) throw invalid(`items/${index}/serials`, "SERIAL_ELSEWHERE");
      const found = rows.map((r): Line => ({ salesItemId: x.salesItemId, product, quantity: String(r.ids.length), locationId: r.location_id, batchId: null, serialIds: r.ids }));
      lines.push(...found); used.push(...found);
      continue;
    }
    if (!x.locationId) {
      const found = await sourceLines(c, product, x.salesItemId, x.quantity, used);
      if (!found) throw invalid(`items/${index}/quantity`, "STOCK_INSUFFICIENT");
      lines.push(...found); used.push(...found);
      continue;
    }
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
async function post(c: Client, p: Principal, deliveryId: string, deliveredOn: string, rehearsal = false) {
  const d = (await c.query("SELECT * FROM delivery WHERE id = $1", [deliveryId])).rows[0];
  const orders = await lockOrders(c, await ordersOf(c, deliveryId));
  const items = (await c.query("SELECT id, sales_item_id, (SELECT document_id FROM sales_item o WHERE o.id = i.sales_item_id) AS order_id, product_id, quantity::text, location_id, batch_id, ARRAY(SELECT serial_id FROM delivery_item_serial s WHERE s.item_id = i.id) AS serials FROM delivery_item i WHERE delivery_id = $1 ORDER BY position", [deliveryId])).rows;
  if (!items.length) throw invalid("items", "REQUIRED");
  // Beim Direktversand bestimmt der Lieferant, was er schickt
  if (!d.receipt_id) for (const order of orders) await assertComplete(c, order.id, items.map((i) => ({ salesItemId: i.sales_item_id, quantity: i.quantity })));
  for (const i of items) {
    const order = orders.find((o) => o.id === i.order_id)!;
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
  if (!rehearsal) await storePaper(c, p, "delivery", d.id, 1, await paper(c, p, d.id, false));
  for (const order of orders) await settleOrder(c, order.id);
}

const completeOnly = async (c: Client, documentId: string): Promise<boolean> => Boolean((await c.query("SELECT 1 FROM delivery_rule WHERE sales_document_id = $1 AND complete_only", [documentId])).rowCount);
async function insertDraft(c: Client, p: Principal, order: { id: string; partner_id: string }, head: Head, lines: Line[], split?: { from: string; status: string }): Promise<{ id: string; number: string }> {
  const number = await nextNumber(c, "delivery");
  const id = (await c.query(
    `INSERT INTO delivery (tenant_id, number, partner_id, sales_document_id, site_id, contact_id, note, internal_note, shipping, carrier, tracking_number, packages, planned_on, split_from_id, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [p.tenantId, number, order.partner_id, order.id, ...headValues(head), split?.from ?? null, split?.status ?? "draft"])).rows[0].id as string;
  await writeLines(c, p, { id, partner_id: order.partner_id }, lines);
  return { id, number };
}

interface SplitInput extends Head { items: { itemId: string; quantity: string; serials?: string[] }[] }
/** Teilt einen Entwurf. Orte, Chargen und Exemplare wandern mit; was kommissioniert ist, bleibt kommissioniert. */
async function splitDelivery(c: Client, p: Principal, deliveryId: string, ifMatch: string | undefined, b: SplitInput): Promise<{ id: string; number: string }> {
  const d = await lockDelivery(c, deliveryId, ifMatch);
  if (!["draft", "picked"].includes(d.status) || !d.sales_document_id) throw new AppError(409, "DOCUMENT_FINAL");
  const orders = await lockOrders(c, await ordersOf(c, d.id));
  if (new Set(b.items.map((i) => i.itemId)).size !== b.items.length) throw invalid("items", "DUPLICATE");
  const items = (await c.query(
    "SELECT id, sales_item_id, (SELECT document_id FROM sales_item o WHERE o.id = i.sales_item_id) AS order_id, product_id, quantity::text, location_id, batch_id, ARRAY(SELECT x.serial_id FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number) AS serials FROM delivery_item i WHERE delivery_id = $1 ORDER BY position", [d.id])).rows;
  const unknown = b.items.findIndex((x) => !items.some((i) => i.id === x.itemId));
  if (unknown >= 0) throw invalid(`items/${unknown}/itemId`, "REFERENCE_INVALID");
  const stay: Line[] = [], go: Line[] = [], stayOrders: string[] = [], goOrders: string[] = [];
  for (const i of items) {
    const product = await loadProduct(c, i.product_id), index = b.items.findIndex((x) => x.itemId === i.id), x = b.items[index];
    const line = (quantity: string, serialIds: string[]): Line => ({ salesItemId: i.sales_item_id, product, quantity, locationId: i.location_id, batchId: i.batch_id, serialIds });
    if (!x) { stay.push(line(i.quantity, i.serials)); stayOrders.push(i.order_id); continue; }
    if (!isQuantity(x.quantity) || compare(x.quantity, i.quantity) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    if (product.tracking === "serial" && !isWhole(x.quantity)) throw invalid(`items/${index}/quantity`, "SERIAL_COUNT");
    // Ohne Auswahl gehen die letzten Exemplare mit
    const moved: string[] = !i.serials.length ? [] : x.serials?.length ? await findSerials(c, product.id, x.serials, x.quantity) : (i.serials as string[]).slice(-Number.parseInt(x.quantity, 10));
    if (moved.some((s) => !i.serials.includes(s))) throw invalid(`items/${index}/serials`, "SERIAL_UNKNOWN");
    const left = subtract(i.quantity, x.quantity);
    if (compare(left, "0") > 0) { stay.push(line(left, (i.serials as string[]).filter((s) => !moved.includes(s)))); stayOrders.push(i.order_id); }
    go.push(line(x.quantity, moved)); goOrders.push(i.order_id);
  }
  // Ein Auftrag, der nur komplett geliefert wird, darf als Ganzes umziehen, aber nicht zerteilt werden
  for (const o of orders) if (stayOrders.includes(o.id) && goOrders.includes(o.id) && (await completeOnly(c, o.id))) throw new AppError(409, "COMPLETE_ONLY");
  if (!stay.length) throw new AppError(409, "SPLIT_EMPTY");
  await c.query("DELETE FROM delivery_item_serial WHERE item_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1)", [d.id]);
  await c.query("DELETE FROM delivery_item WHERE delivery_id = $1", [d.id]);
  await writeLines(c, p, d, stay);
  const old = (await c.query('SELECT site_id AS "siteId", contact_id AS "contactId", note, shipping, carrier FROM delivery WHERE id = $1', [d.id])).rows[0] as Head;
  await c.query("UPDATE delivery SET sales_document_id = $2, updated_at = now() WHERE id = $1", [d.id, stayOrders[0]]);
  return insertDraft(c, p, { id: goOrders[0]!, partner_id: d.partner_id }, { ...old, ...b }, go, { from: d.id, status: d.status });
}

interface OrderHead { partnerId: string; contactId?: string | null | undefined; siteId?: string | null | undefined; title: string; customerReference?: string | undefined; paymentTermId: string | null; day: string }
/** Legt im Hintergrund den Auftrag an, zu dem eine Lieferung oder ein Ladenverkauf gehört */
export async function openOrder(c: Client, p: Principal, h: OrderHead, lines: ReturnType<typeof complete>[]): Promise<{ id: string; number: string; items: { id: string; quantity: string }[] }> {
  const text = await paperText(c, "order"), number = await nextNumber(c, "sales_order");
  const id = (await c.query(
    `INSERT INTO sales_document (tenant_id, kind, number, partner_id, contact_id, site_id, title, status, document_date, delivery_date, customer_reference, payment_term_id, owner_id, intro, closing, from_delivery)
     VALUES ($1,'order',$2,$3,$4,$5,$6,'open',$7,$7,$8,$9,$10,$11,$12,true) RETURNING id`,
    [p.tenantId, number, h.partnerId, h.contactId ?? null, h.siteId ?? null, h.title, h.day, h.customerReference?.trim() ?? "", h.paymentTermId, p.userId, text.intro, text.closing])).rows[0].id as string;
  await saveItems(c, p, await lockDocument(c, id, "order"), lines);
  return { id, number, items: (await c.query("SELECT id, quantity::text FROM sales_item WHERE document_id = $1 ORDER BY position", [id])).rows };
}

interface DirectInput extends Head { partnerId: string; free?: boolean; customerReference?: string; items: { productId: string; quantity: string }[] }
/**
 * Lieferung ohne vorherigen Kundenauftrag: Der Auftrag entsteht im Hintergrund mit den Preisen des Kunden. So laufen Bestand, Lieferschein,
 * Abrechnung und Rücknahme wie bei jeder anderen Lieferung. `free` liefert ohne Berechnung.
 */
async function directDelivery(c: Client, p: Principal, b: DirectInput): Promise<{ id: string; number: string; salesDocumentId: string }> {
  const partner = (await c.query("SELECT payment_term_id FROM business_partner WHERE id = $1 AND status <> 'archived'", [b.partnerId])).rows[0], now = await today(c);
  if (!partner) throw invalid("partnerId", "REFERENCE_INVALID");
  if (b.siteId && !(await c.query("SELECT 1 FROM site WHERE id = $1 AND partner_id = $2", [b.siteId, b.partnerId])).rowCount) throw invalid("siteId", "REFERENCE_INVALID");
  const lines = [];
  for (const [index, x] of b.items.entries()) {
    const product = await loadProduct(c, x.productId);
    if (!product.stocked) throw invalid(`items/${index}/productId`, "PRODUCT_NOT_STOCKED");
    if (!isQuantity(x.quantity) || compare(x.quantity, "0") <= 0 || (product.tracking === "serial" && !isWhole(x.quantity))) throw invalid(`items/${index}/quantity`);
    const price = b.free ? { unitPrice: "0", discountPercent: "0" } : await priceFor(c, product, b.partnerId, x.quantity, now);
    lines.push(complete({ kind: "item", productId: product.id, name: product.name, description: product.description, quantity: x.quantity, unit: product.unit, unitCode: product.unit_code, taxClass: product.tax_class, unitPrice: price.unitPrice, discountPercent: price.discountPercent }));
  }
  const { id, items } = await openOrder(c, p, { partnerId: b.partnerId, contactId: b.contactId, siteId: b.siteId, title: b.free ? "Lieferung ohne Berechnung" : "Lieferung ohne Auftrag", customerReference: b.customerReference, paymentTermId: partner.payment_term_id, day: now }, lines);
  const picked = await resolveLines(c, p, [id], items.map((i) => ({ salesItemId: i.id, quantity: i.quantity })));
  return { ...await insertDraft(c, p, { id, partner_id: b.partnerId }, b, picked), salesDocumentId: id };
}

/** Lieferung in einem Schritt, z. B. bei Direktlieferung durch den Lieferanten */
export async function completeDelivery(c: Client, p: Principal, d: { partnerId: string; siteId: string | null; salesDocumentId: string; receiptId?: string | null; deliveredOn: string; shipping: string; items: Line[]; /** Wird gleich zurückgenommen: ohne Lieferschein als PDF */ rehearsal?: boolean }): Promise<{ id: string; number: string }> {
  const number = await nextNumber(c, "delivery");
  const id = (await c.query("INSERT INTO delivery (tenant_id, number, partner_id, site_id, sales_document_id, receipt_id, shipping) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, number, d.partnerId, d.siteId, d.salesDocumentId, d.receiptId ?? null, d.shipping])).rows[0].id as string;
  await writeLines(c, p, { id, partner_id: d.partnerId }, d.items);
  await post(c, p, id, d.deliveredOn, d.rehearsal);
  if (d.receiptId) await linkDocuments(c, p, { type: "goods_receipt", id: d.receiptId }, { type: "delivery", id });
  return { id, number };
}

async function paper(c: Client, p: Principal, deliveryId: string, draft: boolean): Promise<PaperContent> {
  const d = (await c.query(
    `SELECT d.*, d.delivered_on::text AS day, b.customer_number, r.number AS origin, h.name AS receiver, h.handed_over_at, h.note AS handover_note, h.signature FROM delivery d JOIN business_partner b ON b.id = d.partner_id
     LEFT JOIN delivery r ON r.id = d.returns_id LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.id = $1`, [deliveryId])).rows[0];
  const orders = (await c.query('SELECT sales_document_id AS id, number, customer_reference AS reference FROM delivery_order WHERE delivery_id = $1 ORDER BY position', [deliveryId])).rows as { id: string; number: string; reference: string }[], several = orders.length > 1;
  const items = (await c.query(
    `SELECT i.position, i.sales_item_id, (SELECT document_id FROM sales_item o WHERE o.id = i.sales_item_id) AS order_id, p.number, i.name, i.quantity::text AS quantity, i.unit, b.number AS batch, ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number) AS serials
     FROM delivery_item i JOIN product p ON p.id = i.product_id LEFT JOIN stock_batch b ON b.id = i.batch_id WHERE i.delivery_id = $1 ORDER BY i.position`, [deliveryId])).rows;
  const tenant = await paperTenant(c, p), back = d.kind === "return";
  // Stand des Auftrags mit dieser Lieferung; spätere Buchungen ändern eine neue Fassung des Belegs nicht
  const progress = d.status !== "posted" || back || !d.sales_document_id ? [] : (await c.query(
    `SELECT i.id, i.quantity::text AS ordered, x.delivered::text, greatest(i.quantity - x.delivered - (SELECT coalesce(sum(z.quantity), 0) FROM delivery_closure z WHERE z.sales_item_id = i.id AND z.created_at <= $2), 0)::text AS open
     FROM sales_item i JOIN sales_item_supply s ON s.id = i.id CROSS JOIN LATERAL (SELECT coalesce(sum(CASE WHEN l.kind = 'delivery' THEN t.quantity WHEN l.replacement THEN -t.quantity ELSE 0 END), 0) AS delivered
       FROM delivery_item t JOIN delivery l ON l.id = t.delivery_id WHERE t.sales_item_id = i.id AND l.status = 'posted' AND (l.posted_at < $2 OR l.id = $3)) x WHERE i.document_id = ANY($1::uuid[])`, [orders.map((o) => o.id), d.posted_at, d.id])).rows as { id: string; ordered: string; delivered: string; open: string }[];
  const partial = progress.some((x) => compare(x.open, "0") > 0);
  const standing = (i: { sales_item_id: string; quantity: string; unit: string }) => {
    const x = progress.find((y) => y.id === i.sales_item_id);
    return x && compare(x.ordered, i.quantity) !== 0 && `Bestellt ${germanNumber(x.ordered)}, bisher geliefert ${germanNumber(x.delivered)}, noch offen ${germanNumber(x.open)} ${i.unit}`;
  };
  // Bei mehreren Aufträgen nennt jede Position den ihren, mit der Bestellnummer des Kunden
  const belongs = (id: string) => { const o = orders.find((x) => x.id === id); return several && o && `Auftrag ${o.number}${o.reference ? `, Ihre Bestellung ${o.reference}` : ""}`; };
  const numbers = orders.map((o) => o.number).join(", "), references = [...new Set(orders.map((o) => o.reference).filter(Boolean))].join(", ");
  const recipient = d.address || (await c.query(ADDRESS, [d.partner_id, d.site_id, d.contact_id])).rows[0].address;
  const billing = (await c.query(
    `SELECT concat_ws(E'\\n', b.name, nullif(b.name_addition, ''), nullif(s.street, ''), nullif(trim(coalesce(s.postal_code, '') || ' ' || coalesce(s.city, '')), '')) AS address FROM business_partner b
     LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_billing DESC, s.is_primary DESC, s.created_at LIMIT 1) s ON true WHERE b.id = $1`, [d.partner_id])).rows[0];
  return {
    kind: back ? "return" : "delivery", title: back ? "Rücknahmeschein" : partial ? "Lieferschein – Teillieferung" : "Lieferschein", number: d.number, draft, createdAt: new Date(), createdBy: draft ? "" : d.posted_by_name || (await actorName(c, p)), tenant,
    recipient, ...(billing.address !== recipient ? { side: ["Rechnungsanschrift:", billing.address] as [string, string] } : {}),
    codes: [...(several ? [] : [["Auftrags Nr:", numbers || d.origin || ""] as [string, string]]), [back ? "Rücknahme Nr:" : "Lieferschein Nr:", d.number]],
    facts: [["Datum", germanDay(d.day)], [several ? "Aufträge" : "Auftragsnummer", orders.length > 2 ? "siehe Positionen" : numbers], ["Zu Lieferung", d.origin ?? ""], [back ? "Zurück am" : "Lieferdatum", germanDay(d.day)], ["Kunden-Nummer", d.customer_number ?? ""], ["Ihre Bestellung", several ? "" : references], ["Versandart", back ? "" : SHIPPING[d.shipping] ?? ""],
      ["Dienstleister", d.carrier], ["Sendung", d.tracking_number], ["Packstücke", d.packages ? String(d.packages) : ""]],
    intro: d.note, columns: UNPRICED,
    rows: items.map((i) => [String(i.position), i.number, [i.name, belongs(i.order_id), i.batch && `Charge ${i.batch}`, i.serials.length && `Seriennummern: ${i.serials.join(", ")}`, standing(i)].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`]),
    totals: [], closing: [back && d.reason ? `Grund: ${d.reason}` : "", partial ? `Die offenen Mengen ${several ? "Ihrer Aufträge" : "Ihres Auftrags"} liefern wir nach.` : "", "Dieser Beleg ist keine Rechnung."],
    sign: { intro: back ? "Ware vollständig zurückgegeben." : "Ware vollständig und ohne erkennbare Mängel erhalten.", labels: ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift"] },
    signature: d.receiver ? { name: d.receiver, at: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: tenant.timeZone }).format(d.handed_over_at), note: d.handover_note, image: d.signature } : undefined,
  };
}

/** Kommissionierliste: nach Lagerplatz sortiert, mit Feld zum Abhaken. Ein Arbeitspapier, das nirgends festgeschrieben wird. */
async function pickList(c: Client, p: Principal, deliveryId: string): Promise<PaperContent> {
  const d = (await c.query("SELECT kind, status, partner_id, note FROM delivery WHERE id = $1", [deliveryId])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  if (d.kind !== "delivery" || d.status !== "draft") throw new AppError(409, "STATE_INVALID");
  const slip = await paper(c, p, deliveryId, false);
  const items = (await c.query(
    `SELECT i.position, p.number, coalesce(p.gtin, '') AS gtin, i.name, i.quantity::text AS quantity, i.unit, l.code, l.name AS place, b.number AS batch, ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number) AS serials
     FROM delivery_item i JOIN product p ON p.id = i.product_id JOIN stock_location l ON l.id = i.location_id LEFT JOIN stock_batch b ON b.id = i.batch_id WHERE i.delivery_id = $1 ORDER BY l.code, i.position`, [deliveryId])).rows;
  const { kind: _kind, side: _side, signature: _signature, ...rest } = slip;
  return {
    ...rest, title: "Kommissionierliste", createdBy: await actorName(c, p), codes: slip.codes!.map(([label, value]) => [label === "Lieferschein Nr:" ? "Lieferung Nr:" : label, value]),
    facts: slip.facts.filter(([label]) => !["Datum", "Lieferdatum", "Packstücke", "Sendung"].includes(label)),
    columns: [{ title: "Platz", width: 0.17 }, { title: "Artikel", width: 0.13 }, { title: "Bezeichnung", width: 0.46, stack: true }, { title: "Menge", width: 0.14, align: "right" }, { title: "Geholt", width: 0.1, align: "right" }],
    rows: items.map((i) => [i.code, i.number, [i.name, i.place, i.batch && `Charge ${i.batch}`, i.serials.length && `Seriennummern: ${i.serials.join(", ")}`, i.gtin && `GTIN ${i.gtin}`].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`, "____"]),
    closing: ["Kein Lieferschein."], sign: { intro: "Ware vollständig entnommen und geprüft.", labels: ["Datum", "Kommissioniert von", "Geprüft von"] },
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
export async function returnDelivery(c: Client, p: Principal, deliveryId: string, b: ReturnInput) {
  const d = (await c.query("SELECT * FROM delivery WHERE id = $1", [deliveryId])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  if (d.kind !== "delivery" || d.status !== "posted") throw new AppError(409, "STATE_INVALID");
  if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
  const orders = await ordersOf(c, d.id);
  await lockOrders(c, orders, false);
  // Führend ist der Auftrag der ersten zurückgegebenen Position
  const first = (await c.query("SELECT s.document_id AS id FROM delivery_item i JOIN sales_item s ON s.id = i.sales_item_id WHERE i.id = $1 AND i.delivery_id = $2", [b.items[0]?.itemId, d.id])).rows[0]?.id ?? orders[0];
  const number = await nextNumber(c, "delivery"), on = await today(c), replacement = b.replacement ?? false, credit = replacement || (b.credit ?? true);
  const id = (await c.query(
    `INSERT INTO delivery (tenant_id, number, kind, partner_id, site_id, contact_id, sales_document_id, returns_id, address, replacement, credit, reason) VALUES ($1,$2,'return',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.tenantId, number, d.partner_id, d.site_id, d.contact_id, first, d.id, d.address, replacement, credit, b.reason.trim()])).rows[0].id as string;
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
  for (const order of orders) await settleOrder(c, order);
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

const itemsSchema = { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["salesItemId", "quantity"], properties: { salesItemId: uuid, quantity: quantitySchema, locationId: uuid, serials: serialsSchema, batch: { type: ["string", "null"], maxLength: 100 } } } } as const;
const headProperties = { plannedOn: nullableDay, siteId: nullableUuid, contactId: nullableUuid, note: noteSchema, internalNote: noteSchema, shipping: { type: "string", enum: ["own", "carrier", "pickup"] }, carrier: { type: "string", maxLength: 100 }, trackingNumber: { type: "string", maxLength: 100 }, packages: { type: ["integer", "null"], minimum: 1, maximum: 9999 } } as const;
interface Head { plannedOn?: string | null; siteId?: string | null; contactId?: string | null; note?: string; internalNote?: string; shipping?: string; carrier?: string; trackingNumber?: string; packages?: number | null }
const headValues = (b: Head) => [b.siteId ?? null, b.contactId ?? null, b.note ?? "", b.internalNote ?? "", b.shipping ?? "own", b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? "", b.packages ?? null, b.plannedOn ?? null];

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
  const orders = (await lockOrders(c, await ordersOf(c, d.id))).map((o) => o.id);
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
      // Am genannten Ort, eigen, frei oder für einen Auftrag dieser Lieferung zurückgelegt
      const { n } = (await c.query(
        `SELECT count(*)::int AS n FROM stock_serial s WHERE s.id = ANY($1::uuid[]) AND s.location_id = $2 AND s.owner_id IS NULL AND (s.state = 'available' OR s.state = 'reserved' AND EXISTS (
           SELECT 1 FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id WHERE r.serial_id = s.id AND r.open_quantity > 0 AND i.document_id = ANY($3::uuid[])))`, [x.serialIds, x.locationId, orders])).rows[0];
      if (n !== x.serialIds.length) throw new AppError(409, "SERIAL_ELSEWHERE");
      continue;
    }
    const wanted = lines.filter((o) => o.product.id === x.product.id && o.locationId === x.locationId && o.batchId === x.batchId).reduce((total, o) => add(total, o.quantity), "0");
    const { there } = (await c.query(
      `SELECT (coalesce((SELECT sum(quantity) FROM stock_balance WHERE product_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3 AND state = 'available' AND owner_id IS NULL), 0)
         + coalesce((SELECT sum(r.open_quantity) FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id WHERE r.product_id = $1 AND r.location_id = $2 AND r.batch_id IS NOT DISTINCT FROM $3 AND i.document_id = ANY($4::uuid[])), 0))::text AS there`,
      [x.product.id, x.locationId, x.batchId, orders])).rows[0];
    if (compare(wanted, there) > 0) throw new AppError(409, "STOCK_INSUFFICIENT", { hint: x.product.name });
  }
  if (given.length) {
    await c.query("DELETE FROM delivery_item_serial WHERE item_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1)", [d.id]);
    await c.query("DELETE FROM delivery_item WHERE delivery_id = $1", [d.id]);
    await writeLines(c, p, d, lines);
    // Fiel der führende Auftrag durch eine Fehlmenge ganz heraus, führt der nächste
    await c.query("UPDATE delivery SET sales_document_id = $2 WHERE id = $1 AND sales_document_id <> $2", [d.id, (await ordersOf(c, d.id))[0]]);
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
  const image = signatureImage(b.signature);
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
      `SELECT d.id, d.number, d.title, d.partner_id AS "partnerId", b.name AS "partnerName", d.site_id AS "siteId", d.contact_id AS "contactId", d.status, d.document_date::text AS "documentDate", d.delivery_date::text AS "deliveryDate", d.customer_reference AS "customerReference", coalesce(r.complete_only, false) AS "completeOnly", coalesce(r.version, 0) AS "ruleVersion"
       FROM sales_document d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN delivery_rule r ON r.sales_document_id = d.id WHERE d.id = $1 AND d.kind = 'order'`);
    if (!d) throw new AppError(404, "NOT_FOUND");
    return {
      ...d,
      items: await q(
        `SELECT s.id, i.position, s.product_id AS "productId", p.number AS "productNumber", i.name, i.unit, p.tracking, s.ordered::text, s.delivered::text, s.returned::text, s.open::text, s.reserved::text, s.on_order::text AS "onOrder", s.requested::text, s.closed::text, s.planned::text, greatest(s.open - s.planned, 0)::text AS free,
                (SELECT available::text FROM stock_product_list l WHERE l.id = s.product_id) AS available, greatest(s.open - s.reserved - s.on_order - s.requested, 0)::text AS uncovered FROM sales_item_supply s JOIN sales_item i ON i.id = s.id JOIN product p ON p.id = s.product_id WHERE s.document_id = $1 ORDER BY i.position`),
      reservations: await q(
        `SELECT r.id, r.sales_item_id AS "salesItemId", r.open_quantity::text AS quantity, r.location_id AS "locationId", l.code, l.name AS "locationName", s.number AS serial, x.number AS batch, i.name, i.unit, r.version FROM stock_reservation r JOIN sales_item i ON i.id = r.sales_item_id JOIN stock_location l ON l.id = r.location_id
         LEFT JOIN stock_serial s ON s.id = r.serial_id LEFT JOIN stock_batch x ON x.id = r.batch_id WHERE i.document_id = $1 AND r.open_quantity > 0 ORDER BY i.position, l.code, s.number`),
      deliveries: (await c.query(`${ORDER_DELIVERIES} WHERE ${WITH_ORDER} ORDER BY created_at, number`, [[d.id]])).rows,
      // Weitere offene Aufträge desselben Kunden mit demselben Ziel, die sich in einer Lieferung mitgeben lassen
      companions: d.status === "open" ? await q(
        `SELECT o.id, o.number, o.title, coalesce(r.complete_only, false) AS "completeOnly", json_agg(json_build_object('id', s.id, 'productNumber', p.number, 'name', i.name, 'unit', i.unit, 'open', s.open::text, 'reserved', s.reserved::text, 'planned', s.planned::text, 'free', greatest(s.open - s.planned, 0)::text,
                'available', (SELECT available::text FROM stock_product_list l WHERE l.id = s.product_id)) ORDER BY i.position) AS items
         FROM sales_document m JOIN sales_document o ON o.partner_id = m.partner_id AND o.id <> m.id AND o.kind = 'order' AND o.status = 'open' LEFT JOIN LATERAL (SELECT id FROM site WHERE partner_id = m.partner_id ORDER BY is_primary DESC, created_at LIMIT 1) home ON true
           JOIN sales_item_supply s ON s.document_id = o.id AND s.open > s.planned JOIN sales_item i ON i.id = s.id JOIN product p ON p.id = s.product_id LEFT JOIN delivery_rule r ON r.sales_document_id = o.id
         WHERE m.id = $1 AND coalesce(o.site_id, home.id) IS NOT DISTINCT FROM coalesce(m.site_id, home.id) GROUP BY o.id, r.complete_only ORDER BY o.document_date, o.number LIMIT 50`) : [],
      inbound: await q(`${ORDER_INBOUND} WHERE EXISTS (SELECT 1 FROM inbound_delivery_item x JOIN purchase_order_item o ON o.id = x.order_item_id JOIN sales_item s ON s.id = o.sales_item_id WHERE x.inbound_id = d.id AND s.document_id = $1) ORDER BY d.expected_on NULLS LAST, d.number`),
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

  app.put("/api/v1/fulfilment/:id/rule", {
    config: write, schema: meta("Liefervorgabe des Auftrags: Teillieferungen erlaubt oder nur komplett. Verlangt If-Match mit ruleVersion", { params: idParams, body: { type: "object", additionalProperties: false, required: ["completeOnly"], properties: { completeOnly: { type: "boolean" } } } }),
  }, async (req) => {
    const p = requirePrincipal(req), { completeOnly: only } = req.body as { completeOnly: boolean };
    return db.asPrincipal(p, async (c) => {
      const order = await lockSales(c, idOf(req)), known = (await c.query("SELECT id, version FROM delivery_rule WHERE sales_document_id = $1", [order.id])).rows[0];
      assertVersion(req.headers["if-match"], known?.version ?? 0);
      return (await (known ? c.query('UPDATE delivery_rule SET complete_only = $2 WHERE id = $1 RETURNING version AS "ruleVersion", complete_only AS "completeOnly"', [known.id, only])
        : c.query('INSERT INTO delivery_rule (tenant_id, partner_id, sales_document_id, complete_only) VALUES ($1,$2,$3,$4) RETURNING version AS "ruleVersion", complete_only AS "completeOnly"', [p.tenantId, order.partner_id, order.id, only]))).rows[0];
    });
  });
  app.post("/api/v1/fulfilment/:id/close", {
    config: write, schema: meta("Restmengen mit Begründung schließen: Sie werden nicht mehr geliefert und nicht berechnet, Reserviertes wird frei", { params: idParams, body: op(["items", "reason"], { reason: { ...noteSchema, minLength: 1 },
      items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["salesItemId", "quantity"], properties: { salesItemId: uuid, quantity: quantitySchema } } } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; reason: string; items: { salesItemId: string; quantity: string }[] };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, (c) => once(c, p, operationId, "fulfilment.close", { order: idOf(req), ...b }, async () => {
      const order = await lockSales(c, idOf(req));
      if (new Set(b.items.map((i) => i.salesItemId)).size !== b.items.length) throw invalid("items", "DUPLICATE");
      for (const [index, x] of b.items.entries()) {
        const free = (await c.query("SELECT greatest(open - planned, 0)::text AS free FROM sales_item_supply WHERE id = $1 AND document_id = $2", [x.salesItemId, order.id])).rows[0]?.free;
        if (free === undefined) throw invalid(`items/${index}/salesItemId`, "REFERENCE_INVALID");
        // Was in einem Lieferentwurf steht, wird erst dort herausgenommen
        if (!isQuantity(x.quantity) || compare(x.quantity, free) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
        await c.query("INSERT INTO delivery_closure (tenant_id, partner_id, sales_item_id, quantity, reason) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, order.partner_id, x.salesItemId, x.quantity, b.reason.trim()]);
        await trimReservations(c, p, x.salesItemId);
      }
      await settleOrder(c, order.id);
      return { closed: b.items.length };
    }));
  });
  app.post("/api/v1/fulfilment/:id/reopen", {
    config: write, schema: meta("Geschlossene Restmengen einer Position wieder öffnen", { params: idParams, body: op(["salesItemId", "reason"], { salesItemId: uuid, reason: { ...noteSchema, minLength: 1 } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; salesItemId: string; reason: string };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, (c) => once(c, p, operationId, "fulfilment.reopen", { order: idOf(req), ...b }, async () => {
      await c.query("UPDATE sales_document SET status = 'open', auto_completed = false WHERE id = $1 AND auto_completed AND status = 'completed'", [idOf(req)]);
      const order = await lockSales(c, idOf(req));
      const done = await c.query("INSERT INTO delivery_closure (tenant_id, partner_id, sales_item_id, quantity, reason) SELECT $1,$2,id,-closed,$5 FROM sales_item_supply WHERE id = $3 AND document_id = $4 AND closed > 0 RETURNING abs(quantity)::text AS reopened", [p.tenantId, order.partner_id, b.salesItemId, order.id, b.reason.trim()]);
      if (!done.rows[0]) throw new AppError(409, "STATE_INVALID");
      return done.rows[0];
    }));
  });

  // ── Lieferung ──
  app.post("/api/v1/deliveries", {
    config: write, schema: meta("Lieferung als Entwurf anlegen, auch über Teilmengen; ohne Positionen aus den noch nicht eingeplanten Reservierungen, ohne Lagerort aus Reservierung und freiem Bestand. Positionen dürfen aus weiteren offenen Aufträgen desselben Kunden stammen (Sammellieferung). splitBy legt je Lagerort eine eigene Lieferung an", { body: { type: "object", additionalProperties: false, required: ["salesDocumentId"], properties: { salesDocumentId: uuid, items: itemsSchema, splitBy: { type: "string", enum: ["none", "location"] }, ...headProperties } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Head & { salesDocumentId: string; splitBy?: string; items?: LineInput[] };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const lead = (await c.query("SELECT partner_id FROM sales_document WHERE id = $1 AND kind = 'order'", [b.salesDocumentId])).rows[0];
      if (!lead) throw new AppError(404, "NOT_FOUND");
      const orders = await lockOrders(c, [b.salesDocumentId, ...(b.items ? await ordersOfItems(c, lead.partner_id, b.items) : [])]), order = orders.find((o) => o.id === b.salesDocumentId)!;
      let lines: Line[] = [];
      if (b.items) lines = await resolveLines(c, p, orders.map((o) => o.id), b.items);
      else {
        for (const r of await freeReservations(c, order.id)) lines.push({ salesItemId: r.sales_item_id, product: await loadProduct(c, r.product_id), quantity: r.quantity, locationId: r.location_id, batchId: r.batch_id, serialIds: r.serials });
        if (!lines.length) throw invalid("items", "REQUIRED");
      }
      const contents = (await c.query("SELECT id, document_id FROM sales_item WHERE id = ANY($1::uuid[])", [lines.map((l) => l.salesItemId)])).rows as { id: string; document_id: string }[];
      const orderOf = (l: Line) => contents.find((x) => x.id === l.salesItemId)!.document_id;
      for (const o of orders) if (o.id === order.id || lines.some((l) => orderOf(l) === o.id)) await assertComplete(c, o.id, lines);
      const groups = b.splitBy === "location" ? [...Map.groupBy(lines, (l) => l.locationId).values()] : [lines];
      for (const o of orders) if (groups.filter((g) => g.some((l) => orderOf(l) === o.id)).length > 1 && (await completeOnly(c, o.id))) throw new AppError(409, "COMPLETE_ONLY");
      const head = { ...b, siteId: b.siteId === undefined ? order.site_id : b.siteId, contactId: b.contactId === undefined ? order.contact_id : b.contactId }, created: { id: string; number: string }[] = [];
      for (const group of groups) created.push(await insertDraft(c, p, { id: orderOf(group[0]!), partner_id: order.partner_id }, head, group));
      return { ...created[0]!, deliveries: created };
    }));
  });
  app.post("/api/v1/deliveries/direct", {
    config: write, schema: meta("Lieferung ohne vorherigen Kundenauftrag: legt Auftrag und Lieferentwurf in einem Schritt an, Preise wie für den Kunden hinterlegt, mit free ohne Berechnung. Verlangt zusätzlich sales.write", { body: op(["partnerId", "items"], {
      partnerId: uuid, free: { type: "boolean" }, customerReference: { type: "string", maxLength: 100 }, items: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["productId", "quantity"], properties: { productId: uuid, quantity: quantitySchema } } }, ...headProperties }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as DirectInput & { operationId: string };
    requirePermission(p, "sales.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "delivery.direct", b, () => directDelivery(c, p, b))));
  });
  app.post("/api/v1/deliveries/:id/split", {
    config: write, schema: meta("Liefersplit: Die genannten Mengen gehen in eine eigene Lieferung mit eigenem Tag, Ziel und Versand. Verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: {
      items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["itemId", "quantity"], properties: { itemId: uuid, quantity: quantitySchema, serials: serialsSchema } } }, ...headProperties } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as SplitInput;
    return reply.code(201).send(await db.asPrincipal(p, (c) => splitDelivery(c, p, idOf(req), req.headers["if-match"], b)));
  });
  app.put("/api/v1/deliveries/:id", {
    config: write, schema: meta("Entwurf ändern; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: itemsSchema, ...headProperties } } }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Head & { items: LineInput[] };
    return db.asPrincipal(p, async (c) => {
      const d = await lockDelivery(c, idOf(req), req.headers["if-match"]);
      if (!["draft", "picked"].includes(d.status)) throw new AppError(409, "DOCUMENT_FINAL");
      const orders = (await lockOrders(c, [...(await ordersOf(c, d.id)), ...(await ordersOfItems(c, d.partner_id, b.items))])).map((o) => o.id), lines = await resolveLines(c, p, orders, b.items, d.id);
      await c.query("DELETE FROM delivery_item_serial WHERE item_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1)", [d.id]);
      await c.query("DELETE FROM delivery_item WHERE delivery_id = $1", [d.id]);
      await writeLines(c, p, d, lines);
      // Geänderte Mengen müssen erneut kommissioniert werden
      return (await c.query("UPDATE delivery SET status = 'draft', site_id = $2, contact_id = $3, note = $4, internal_note = $5, shipping = $6, carrier = $7, tracking_number = $8, packages = $9, planned_on = $10, sales_document_id = (SELECT document_id FROM sales_item WHERE id = $11) WHERE id = $1 RETURNING version", [d.id, ...headValues(b), lines[0]!.salesItemId])).rows[0];
    });
  });
  app.get("/api/v1/deliveries/:id", { config: read, schema: meta("Lieferung oder Retoure mit Positionen und Serien", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const may = (permission: string) => requirePrincipal(req).permissions.has(permission);
    const d = (await c.query(
      `SELECT d.id, d.number, d.kind, d.status, d.version, d.partner_id AS "partnerId", b.name AS "partnerName", b.customer_number AS "customerNumber", coalesce(nullif(s.phone, ''), b.phone) AS phone, b.email, s.access_note AS "accessNote", so.customer_reference AS "customerReference", so.document_date::text AS "orderDate", so.delivery_date::text AS "deliveryDate",
              (SELECT nullif(round(sum(i.quantity * p.net_weight), 2), 0)::text FROM delivery_item i JOIN product p ON p.id = i.product_id WHERE i.delivery_id = d.id) AS weight, d.site_id AS "siteId", s.name AS "siteName", d.contact_id AS "contactId", d.sales_document_id AS "salesDocumentId", (SELECT string_agg(o.number, ', ' ORDER BY o.position) FROM delivery_order o WHERE o.delivery_id = d.id) AS "orderNumber", d.receipt_id AS "receiptId", r.number AS "receiptNumber",
              d.returns_id AS "returnsId", x.number AS "returnsNumber", d.planned_on::text AS "plannedOn", d.split_from_id AS "splitFromId", f.number AS "splitFromNumber", d.address, d.note, d.internal_note AS "internalNote", d.shipping, d.carrier, d.tracking_number AS "trackingNumber", d.packages, d.replacement, d.credit, d.reason, d.delivered_on::text AS "deliveredOn",
              d.posted_by_name AS "postedBy", d.posted_at AS "postedAt", d.created_by_name AS "createdBy", d.created_at AS "createdAt", h.name AS "receiver", h.handed_over_at AS "handedOverAt", h.note AS "handoverNote", h.signature IS NOT NULL AS "signed"
       FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN site s ON s.id = d.site_id LEFT JOIN sales_document so ON so.id = d.sales_document_id LEFT JOIN goods_receipt r ON r.id = d.receipt_id LEFT JOIN delivery x ON x.id = d.returns_id LEFT JOIN delivery f ON f.id = d.split_from_id
       LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.id = $1`, [idOf(req)])).rows[0];
    if (!d) throw new AppError(404, "NOT_FOUND");
    const orders = (await c.query('SELECT sales_document_id AS id, number FROM delivery_order WHERE delivery_id = $1 ORDER BY position', [d.id])).rows as { id: string; number: string }[];
    return {
      ...d, orders,
      items: (await c.query(
        `SELECT i.id, i.position, i.sales_item_id AS "salesItemId", k.document_id AS "orderId", (SELECT number FROM sales_document o WHERE o.id = k.document_id) AS "orderNumber", i.product_id AS "productId", p.number AS "productNumber", p.tracking, i.name, i.quantity::text, i.unit, i.location_id AS "locationId", l.code AS location, i.batch_id AS "batchId", b.number AS batch, i.state, k.quantity::text AS ordered, u.open::text AS open, (SELECT string_agg(l2.code || ' (' || trim(to_char(s2.quantity, 'FM999990.###'), '.') || ')', ', ' ORDER BY l2.code) FROM stock_balance s2 JOIN stock_location l2 ON l2.id = s2.location_id WHERE s2.product_id = i.product_id AND s2.state = 'available' AND s2.owner_id IS NULL AND s2.quantity > 0) AS stock,
                (SELECT coalesce(sum(r.quantity), 0)::text FROM delivery_item r JOIN delivery h ON h.id = r.delivery_id WHERE r.returns_item_id = i.id AND h.status = 'posted') AS returned,
                ARRAY(SELECT json_build_object('id', s.id, 'number', s.number, 'ciId', a.ci_id, 'ciNumber', g.number, 'here', s.partner_id IS NOT DISTINCT FROM i.partner_id AND s.status IN ('delivered', 'installed')) FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id LEFT JOIN serial_asset a ON a.serial_id = s.id AND a.ended_at IS NULL LEFT JOIN configuration_item g ON g.id = a.ci_id WHERE x.item_id = i.id ORDER BY s.number) AS serials
         FROM delivery_item i JOIN product p ON p.id = i.product_id JOIN stock_location l ON l.id = i.location_id LEFT JOIN stock_batch b ON b.id = i.batch_id LEFT JOIN sales_item k ON k.id = i.sales_item_id LEFT JOIN sales_item_supply u ON u.id = i.sales_item_id WHERE i.delivery_id = $1 ORDER BY i.position`, [d.id])).rows,
      // Alle weiteren Lieferungen derselben Aufträge, damit Teillieferungen im Zusammenhang stehen
      siblings: orders.length ? (await c.query(`${ORDER_DELIVERIES} WHERE ${WITH_ORDER} AND id <> $2 AND kind = 'delivery' ORDER BY created_at, number`, [orders.map((o) => o.id), d.id])).rows : [],
      returns: (await c.query(`SELECT id, number, delivered_on::text AS "deliveredOn", reason, replacement, credit FROM delivery WHERE returns_id = $1 ORDER BY created_at`, [d.id])).rows,
      // Was diese Lieferung abzurechnen gibt; Beträge und Rechnungen nur mit dem passenden Recht
      billables: may("invoice.internal") || may("sales.read") ? (await c.query(
        `SELECT b.id, b.name, b.quantity::text, b.unit, b.net_amount::text AS net, b.status${may("invoice.internal") ? ', v.id AS "invoiceId", v.number AS "invoiceNumber"' : ""}
         FROM billable_item b LEFT JOIN LATERAL (SELECT h.id, h.number FROM invoice_item i JOIN invoice h ON h.id = i.invoice_id WHERE i.billable_item_id = b.id AND h.corrects_id IS NULL ORDER BY h.created_at DESC LIMIT 1) v ON true
         WHERE b.source_id IN (SELECT id FROM delivery_item WHERE delivery_id = $1) AND b.status <> 'cancelled' ORDER BY b.created_at, b.id`, [d.id])).rows : [],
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
      // Der im Hintergrund angelegte Auftrag hat ohne seine Lieferung keinen Zweck; bestätigte oder schon belieferte bleiben
      await c.query(`UPDATE sales_document o SET status = 'cancelled', status_note = 'Lieferung verworfen' WHERE o.id = $1 AND o.from_delivery AND o.status = 'open' AND o.sent_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM delivery_order x JOIN delivery y ON y.id = x.delivery_id WHERE x.sales_document_id = o.id AND y.status <> 'cancelled')`, [d.sales_document_id]);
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
  app.get("/api/v1/deliveries/:id/pick-list", { config: read, schema: meta("Kommissionierliste einer noch nicht gebuchten Lieferung als PDF, nach Lagerplatz sortiert", { params: idParams }) }, async (req, reply) => {
    const list = await db.asPrincipal(requirePrincipal(req), (c) => pickList(c, requirePrincipal(req), idOf(req)));
    return pdf(reply, `Kommissionierliste-${list.number}`, await renderPaper(list));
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
  app.get("/api/v1/portal/deliveries", { config: portal, schema: { tags: ["portal"], summary: "Eigene Lieferungen und Rücknahmen des angemeldeten Kunden; outstanding nennt bestätigte, noch nicht vollständig gelieferte Aufträge", querystring: pageQuery } }, async (req) => {
    const p = requirePrincipal(req), partnerId = own(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const page = paged((await c.query(
        `SELECT d.id, d.number, d.kind, d.delivered_on::text AS "deliveredOn", o.numbers AS "orderNumber", o."references" AS "customerReference", d.shipping, d.carrier, d.tracking_number AS "trackingNumber", h.name AS receiver, h.handed_over_at AS "handedOverAt",
                ARRAY(SELECT json_build_object('position', i.position, 'orderNumber', (SELECT k.number FROM sales_item z JOIN sales_document k ON k.id = z.document_id WHERE z.id = i.sales_item_id), 'name', i.name, 'quantity', i.quantity::text, 'unit', i.unit, 'serials', ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id ORDER BY s.number)) FROM delivery_item i WHERE i.delivery_id = d.id ORDER BY i.position) AS items
         FROM delivery d LEFT JOIN LATERAL (SELECT string_agg(number, ', ' ORDER BY position) AS numbers, string_agg(nullif(customer_reference, ''), ', ' ORDER BY position) AS "references" FROM delivery_order WHERE delivery_id = d.id) o ON true LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE d.partner_id = $1 AND d.status = 'posted' ORDER BY d.delivered_on DESC, d.number DESC ${pageSql(req)}`, [partnerId])).rows);
      // Erst wenn der Kunde den Auftrag kennt: bestätigt oder schon teilweise geliefert. Bestand und Bestellungen beim Lieferanten bleiben intern
      const outstanding = (await c.query(
        `SELECT o.id, o.number, o.title, o.customer_reference AS "customerReference", o.document_date::text AS "orderedOn", o.delivery_date::text AS "expectedOn",
                json_agg(json_build_object('name', i.name, 'unit', i.unit, 'ordered', s.ordered::text, 'open', s.open::text) ORDER BY i.position) AS items
         FROM sales_document o JOIN sales_item_supply s ON s.document_id = o.id AND s.open > 0 JOIN sales_item i ON i.id = s.id
         WHERE o.kind = 'order' AND o.partner_id = $1 AND o.status = 'open' AND (o.sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM delivery_order y JOIN delivery x ON x.id = y.delivery_id WHERE y.sales_document_id = o.id AND x.status = 'posted'))
         GROUP BY o.id ORDER BY o.delivery_date NULLS LAST, o.number LIMIT 100`, [partnerId])).rows;
      return { ...page, outstanding };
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
  app.get("/api/v1/service-orders/:id/material", { config: read, schema: meta("Gemeldeter Bedarf, Entnahmen, Rückgaben und Reservierungen eines Serviceauftrags", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      const [order] = await q("SELECT status FROM service_order WHERE id = $1");
      if (!order) throw new AppError(404, "NOT_FOUND");
      const movements = await q(
        `SELECT m.id, m.kind, m.product_id AS "productId", m.product_number AS "productNumber", m.product_name AS "productName", m.quantity::text, m.unit, coalesce(m.from_code, m.to_code) AS location, coalesce(m.from_location_id, m.to_location_id) AS "locationId", m.serial_id AS "serialId", m.serial_number AS serial, m.batch_number AS batch, m.reason,
                m.created_by_name AS "createdBy", m.created_at AS "createdAt", m.unit_cost::text AS "unitCost", (SELECT coalesce(sum(x.quantity), 0)::text FROM stock_movement x WHERE x.origin_id = m.id) AS returned, billable_state(b.id) AS billing, coalesce((SELECT sum(x.net_amount) FROM billable_item x WHERE (x.id = b.id OR x.split_from = b.id) AND x.status <> 'cancelled'), b.net_amount)::text AS "netAmount", a.ci_id AS "ciId"
         FROM stock_movement_list m LEFT JOIN billable_item b ON b.source_type = 'stock_movement' AND b.source_id = m.id AND b.split_from IS NULL LEFT JOIN serial_asset a ON a.serial_id = m.serial_id AND a.ended_at IS NULL
         WHERE m.document_type = 'service_order' AND m.document_id = $1 AND m.kind NOT IN ('reserve', 'release') ORDER BY m.seq DESC`);
      if (!p.permissions.has("purchase.read")) movements.forEach((m) => delete m.unitCost);
      if (!p.permissions.has("sales.read")) movements.forEach((m) => delete m.netAmount);
      return {
        closed: ["completed", "closed", "cancelled"].includes(order.status), movements,
        reservations: await q(`SELECT r.id, r.version, p.number AS "productNumber", p.name AS "productName", r.product_id AS "productId", r.open_quantity::text AS quantity, p.unit, r.location_id AS "locationId", l.code AS location, s.number AS serial FROM stock_reservation r JOIN product p ON p.id = r.product_id JOIN stock_location l ON l.id = r.location_id LEFT JOIN stock_serial s ON s.id = r.serial_id WHERE r.service_order_id = $1 AND r.open_quantity > 0 ORDER BY r.created_at`),
        requests: await q(`SELECT r.id, r.product_id AS "productId", r.product_number AS "productNumber", r.name, r.quantity::text, r.unit, r.needed_on::text AS "neededOn", r.note, r.status, r.order_id AS "orderId", r.order_number AS "orderNumber", h.status AS "orderStatus", h.expected_on::text AS "expectedOn", r.supplier_name AS supplier, r.inquiry_number AS "inquiryNumber", r.created_by_name AS "createdBy", r.created_at AS "createdAt"
          FROM purchase_request_list r LEFT JOIN purchase_order h ON h.id = r.order_id WHERE r.service_order_id = $1 ORDER BY r.created_at DESC, r.id`),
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
