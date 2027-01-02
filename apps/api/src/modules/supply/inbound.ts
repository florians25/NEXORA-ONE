import type { FastifyInstance } from "fastify";
import { add, compare, isQuantity, subtract } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { flag, nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { SUPPLIER_HEAD, at, day, guid, int, invalid, listSet, noteSchema, nullableDay, quantitySchema, str } from "./core.ts";

export const inboundModel: Model = {
  InboundDeliveries: listSet("InboundDeliveries", "InboundDelivery", "inbound_delivery_list", "stock.read", ["Number", "OrderNumber", "SupplierName", "SupplierNote", "TrackingNumber"], "ExpectedOn asc", {
    Number: str("number", 20), Status: str("status", 20), OrderID: guid("order_id"), OrderNumber: str("order_number", 20), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"), Direct: flag("direct"), ExpectedOn: day("expected_on"), SupplierNote: str("supplier_note"),
    Carrier: str("carrier"), TrackingNumber: str("tracking_number"), Items: int("items"), Content: str("content"), Overdue: flag("overdue"), ReceiptNumber: str("receipt_number", 20), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

interface Head { expectedOn?: string | null; supplierNote?: string; carrier?: string; trackingNumber?: string; packages?: number | null; note?: string }
interface Wish { orderItemId: string; quantity: string }
interface Inbound { id: string; order_id: string; status: string; version: number }
const text = { type: "string", maxLength: 100 } as const;
const headProperties = { expectedOn: nullableDay, supplierNote: text, carrier: text, trackingNumber: text, packages: { type: ["integer", "null"], minimum: 1, maximum: 9999 }, note: noteSchema } as const;
const itemsSchema = { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["orderItemId", "quantity"], properties: { orderItemId: uuid, quantity: quantitySchema } } } as const;
const headValues = (b: Head) => [b.expectedOn ?? null, b.supplierNote?.trim() ?? "", b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? "", b.packages ?? null, b.note?.trim() ?? ""];

/** Sperrt die Bestellung: Ankündigung, Teilung und Wareneingang einer Bestellung laufen nacheinander. */
async function lockOrder(c: Client, orderId: string) {
  const { rows } = await c.query("SELECT id, status FROM purchase_order WHERE id = $1 FOR UPDATE", [orderId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  if (rows[0].status !== "ordered") throw new AppError(409, "STATE_INVALID");
}
/** Sperrt die Anlieferung nach ihrer Bestellung, damit sich zwei Vorgänge nicht gegenseitig blockieren. */
async function lockInbound(c: Client, inboundId: string, ifMatch: string | undefined): Promise<Inbound> {
  const order = (await c.query("SELECT order_id FROM inbound_delivery WHERE id = $1", [inboundId])).rows[0];
  if (!order) throw new AppError(404, "NOT_FOUND");
  await c.query("SELECT 1 FROM purchase_order WHERE id = $1 FOR UPDATE", [order.order_id]);
  const d = (await c.query("SELECT id, order_id, status, version FROM inbound_delivery WHERE id = $1 FOR UPDATE", [inboundId])).rows[0];
  assertVersion(ifMatch, d.version);
  if (d.status !== "announced") throw new AppError(409, "DOCUMENT_FINAL");
  return d;
}
/** Höchstens, was laut Bestellung offen und noch keiner anderen Anlieferung zugeordnet ist */
async function writeItems(c: Client, p: Principal, inbound: { id: string; order_id: string }, items: Wish[]) {
  if (new Set(items.map((i) => i.orderItemId)).size !== items.length) throw invalid("items", "DUPLICATE");
  await c.query("DELETE FROM inbound_delivery_item WHERE inbound_id = $1", [inbound.id]);
  for (const [index, x] of items.entries()) {
    const free = (await c.query(
      `SELECT greatest(g.open - (SELECT coalesce(sum(i.quantity), 0) FROM inbound_delivery_item i JOIN inbound_delivery d ON d.id = i.inbound_id WHERE i.order_item_id = g.id AND d.status = 'announced'), 0)::text AS free
       FROM purchase_order_item_progress g WHERE g.id = $1 AND g.order_id = $2`, [x.orderItemId, inbound.order_id])).rows[0]?.free as string | undefined;
    if (free === undefined) throw invalid(`items/${index}/orderItemId`, "REFERENCE_INVALID");
    if (!isQuantity(x.quantity) || compare(x.quantity, free) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    await c.query("INSERT INTO inbound_delivery_item (tenant_id, order_id, inbound_id, order_item_id, quantity) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, inbound.order_id, inbound.id, x.orderItemId, x.quantity]);
  }
}
/** Kündigt Ware zu einer Bestellung an; ohne Positionen alles, was noch nicht angekündigt ist. */
export async function announce(c: Client, p: Principal, orderId: string, b: Head & { items?: Wish[] }, splitFrom: string | null = null, report: { linkId: string; reportId: string } | null = null): Promise<{ id: string; number: string }> {
  await lockOrder(c, orderId);
  const items = b.items ?? (await c.query(
    `SELECT g.id AS "orderItemId", (g.open - x.planned)::text AS quantity FROM purchase_order_item_progress g JOIN purchase_order_item o ON o.id = g.id
     CROSS JOIN LATERAL (SELECT coalesce(sum(i.quantity), 0) AS planned FROM inbound_delivery_item i JOIN inbound_delivery d ON d.id = i.inbound_id WHERE i.order_item_id = g.id AND d.status = 'announced') x
     WHERE g.order_id = $1 AND g.open > x.planned ORDER BY o.position`, [orderId])).rows as Wish[];
  if (!items.length) throw new AppError(409, "NOTHING_TO_DELIVER");
  const number = await nextNumber(c, "inbound_delivery");
  const id = (await c.query("INSERT INTO inbound_delivery (tenant_id, number, order_id, split_from_id, expected_on, supplier_note, carrier, tracking_number, packages, note, link_id, report_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id",
    [p.tenantId, number, orderId, splitFrom, ...headValues(b), report?.linkId ?? null, report?.reportId ?? null])).rows[0].id as string;
  await writeItems(c, p, { id, order_id: orderId }, items);
  await linkDocuments(c, p, { type: "purchase_order", id: orderId }, { type: "inbound_delivery", id });
  return { id, number };
}

/** Prüft vor dem Buchen, dass die Anlieferung zu dieser Bestellung gehört und noch erwartet wird. */
export async function expectedInbound(c: Client, inboundId: string, orderId: string): Promise<void> {
  const d = (await c.query("SELECT status FROM inbound_delivery WHERE id = $1 AND order_id = $2 FOR UPDATE", [inboundId, orderId])).rows[0];
  if (!d) throw invalid("inboundId", "REFERENCE_INVALID");
  if (d.status !== "announced") throw new AppError(409, "DOCUMENT_FINAL");
}
export async function settleInbound(c: Client, p: Principal, inboundId: string, receiptId: string): Promise<void> {
  await c.query("UPDATE inbound_delivery SET status = 'received', receipt_id = $2 WHERE id = $1", [inboundId, receiptId]);
  await linkDocuments(c, p, { type: "inbound_delivery", id: inboundId }, { type: "goods_receipt", id: receiptId });
}
/** Storno des Wareneingangs: Die Ware wird wieder erwartet. */
export const reopenInbound = (c: Client, receiptId: string) => c.query("UPDATE inbound_delivery SET status = 'announced', receipt_id = NULL WHERE receipt_id = $1", [receiptId]);
/**
 * Hält Ankündigungen im Rahmen des Offenen. Kommt Ware ohne Bezug auf ihre Anlieferung an oder wird ein Rest geschlossen,
 * verringert sich zuerst, was am frühesten erwartet wurde. Erwartet die Bestellung nichts mehr, entfallen alle.
 */
export async function dropAnnounced(c: Client, orderId: string): Promise<void> {
  await c.query(
  "UPDATE inbound_delivery d SET status = 'cancelled' FROM purchase_order o WHERE o.id = d.order_id AND d.order_id = $1 AND d.status = 'announced' AND o.status IN ('completed', 'cancelled')", [orderId]);
  for (const g of (await c.query("SELECT id, open::text FROM purchase_order_item_progress WHERE order_id = $1", [orderId])).rows) {
    const planned = (await c.query(
      "SELECT i.id, i.inbound_id, i.quantity::text FROM inbound_delivery_item i JOIN inbound_delivery d ON d.id = i.inbound_id WHERE i.order_item_id = $1 AND d.status = 'announced' ORDER BY d.expected_on NULLS LAST, d.number", [g.id])).rows;
    let surplus = subtract(planned.reduce((sum, i) => add(sum, i.quantity), "0"), g.open);
    for (const i of planned) {
      if (compare(surplus, "0") <= 0) break;
      if (compare(i.quantity, surplus) > 0) await c.query("UPDATE inbound_delivery_item SET quantity = quantity - $2 WHERE id = $1", [i.id, surplus]);
      else if ((await c.query("SELECT 1 FROM inbound_delivery_item WHERE inbound_id = $1 AND id <> $2 LIMIT 1", [i.inbound_id, i.id])).rowCount) await c.query("DELETE FROM inbound_delivery_item WHERE id = $1", [i.id]);
      else await c.query("UPDATE inbound_delivery SET status = 'cancelled' WHERE id = $1", [i.inbound_id]);
      surplus = subtract(surplus, i.quantity);
    }
  }
}

export const ORDER_INBOUND = `SELECT d.id, d.number, d.status, d.expected_on::text AS "expectedOn", d.supplier_note AS "supplierNote", d.carrier, d.tracking_number AS "trackingNumber", d.overdue, d.items, d.receipt_id AS "receiptId", d.receipt_number AS "receiptNumber",
  (SELECT h.link_id IS NOT NULL FROM inbound_delivery h WHERE h.id = d.id) AS reported FROM inbound_delivery_list d`;

export async function inboundPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "stock.read" }, write = { permission: "stock.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["purchasing"], summary, ...more });
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });

  app.post("/api/v1/purchase/orders/:id/inbound", {
    config: write, schema: meta("Anlieferung zu einer Bestellung ankündigen; ohne Positionen alles noch nicht Angekündigte. Bucht keinen Bestand", { params: idParams, body: body([], { ...headProperties, items: itemsSchema }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => announce(c, p, idOf(req), req.body as Head & { items?: Wish[] })));
  });
  app.get("/api/v1/purchase/inbound/:id", { config: read, schema: meta("Anlieferung mit Angaben zu Lieferant und Bestellung, Positionen und den übrigen Anlieferungen, ohne Preise", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const d = (await c.query(
      `SELECT d.id, d.version, d.number, d.status, d.order_id AS "orderId", d.order_number AS "orderNumber", d.supplier_id AS "supplierId", d.supplier_name AS "supplierName", ${SUPPLIER_HEAD}, po.order_date::text AS "orderDate", po.created_by_name AS "orderedBy", po.confirmation_number AS "confirmationNumber", pl.reference, d.direct, d.expected_on::text AS "expectedOn", d.supplier_note AS "supplierNote", d.carrier, d.tracking_number AS "trackingNumber",
              d.packages, h.note, h.link_id IS NOT NULL AS reported, d.overdue, d.split_from_id AS "splitFromId", s.number AS "splitFromNumber", d.receipt_id AS "receiptId", d.receipt_number AS "receiptNumber", d.created_by_name AS "createdBy", d.created_at AS "createdAt"
       FROM inbound_delivery_list d JOIN inbound_delivery h ON h.id = d.id JOIN business_partner b ON b.id = d.supplier_id JOIN purchase_order po ON po.id = d.order_id JOIN purchase_order_list pl ON pl.id = d.order_id LEFT JOIN inbound_delivery s ON s.id = d.split_from_id WHERE d.id = $1`, [idOf(req)])).rows[0];
    if (!d) throw new AppError(404, "NOT_FOUND");
    return {
      ...d,
      items: (await c.query(
        `SELECT i.id, i.order_item_id AS "orderItemId", o.position, o.product_id AS "productId", p.number AS "productNumber", o.supplier_number AS "supplierNumber", o.manufacturer_number AS "manufacturerNumber", coalesce(p.tracking = 'serial', false) AS serial, (SELECT l.code FROM product_planning e JOIN stock_location l ON l.id = e.location_id WHERE e.product_id = o.product_id) AS location,
                (SELECT string_agg(DISTINCT f.number, ', ' ORDER BY f.number) FROM purchase_item_reference f WHERE f.order_item_id = o.id) AS reference, o.name, o.unit, i.quantity::text, o.quantity::text AS ordered, g.received::text, g.open::text, x.document_id AS "salesDocumentId", s.number AS "salesNumber",
                greatest(g.open - (SELECT coalesce(sum(y.quantity), 0) FROM inbound_delivery_item y JOIN inbound_delivery z ON z.id = y.inbound_id WHERE y.order_item_id = i.order_item_id AND z.status = 'announced' AND z.id <> i.inbound_id), 0)::text AS "maximum"
         FROM inbound_delivery_item i JOIN purchase_order_item o ON o.id = i.order_item_id JOIN purchase_order_item_progress g ON g.id = o.id LEFT JOIN product p ON p.id = o.product_id LEFT JOIN sales_item x ON x.id = o.sales_item_id LEFT JOIN sales_document s ON s.id = x.document_id
         WHERE i.inbound_id = $1 ORDER BY o.position`, [d.id])).rows,
      siblings: (await c.query(`${ORDER_INBOUND} WHERE d.order_id = $1 AND d.id <> $2 ORDER BY d.expected_on NULLS LAST, d.number`, [d.orderId, d.id])).rows,
    };
  }));
  app.put("/api/v1/purchase/inbound/:id", {
    config: write, schema: meta("Anlieferung ändern; verlangt If-Match", { params: idParams, body: body(["items"], { ...headProperties, items: itemsSchema }) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Head & { items: Wish[] };
    return db.asPrincipal(p, async (c) => {
      const d = await lockInbound(c, idOf(req), req.headers["if-match"]);
      await writeItems(c, p, d, b.items);
      return (await c.query("UPDATE inbound_delivery SET expected_on = $2, supplier_note = $3, carrier = $4, tracking_number = $5, packages = $6, note = $7 WHERE id = $1 RETURNING version", [d.id, ...headValues(b)])).rows[0];
    });
  });
  app.post("/api/v1/purchase/inbound/:id/split", {
    config: write, schema: meta("Anlieferung teilen: Die genannten Mengen kommen mit einer eigenen, späteren Anlieferung. Verlangt If-Match", { params: idParams, body: body(["items"], { ...headProperties, items: itemsSchema }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Head & { items: Wish[] };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const d = await lockInbound(c, idOf(req), req.headers["if-match"]);
      const own = (await c.query("SELECT order_item_id, quantity::text FROM inbound_delivery_item WHERE inbound_id = $1", [d.id])).rows as { order_item_id: string; quantity: string }[];
      if (new Set(b.items.map((i) => i.orderItemId)).size !== b.items.length) throw invalid("items", "DUPLICATE");
      const rest = new Map(own.map((i) => [i.order_item_id, i.quantity]));
      for (const [index, x] of b.items.entries()) {
        const there = rest.get(x.orderItemId);
        if (there === undefined) throw invalid(`items/${index}/orderItemId`, "REFERENCE_INVALID");
        if (!isQuantity(x.quantity) || compare(x.quantity, there) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
        rest.set(x.orderItemId, subtract(there, x.quantity));
      }
      if (compare([...rest.values()].reduce((sum, q) => add(sum, q), "0"), "0") <= 0) throw new AppError(409, "SPLIT_EMPTY");
      for (const [orderItemId, quantity] of rest) {
        if (compare(quantity, "0") <= 0) await c.query("DELETE FROM inbound_delivery_item WHERE inbound_id = $1 AND order_item_id = $2", [d.id, orderItemId]);
        else await c.query("UPDATE inbound_delivery_item SET quantity = $3 WHERE inbound_id = $1 AND order_item_id = $2 AND quantity <> $3", [d.id, orderItemId, quantity]);
      }
      await c.query("UPDATE inbound_delivery SET updated_at = now() WHERE id = $1", [d.id]);
      return announce(c, p, d.order_id, b, d.id);
    }));
  });
  app.post("/api/v1/purchase/inbound/:id/cancel", { config: write, schema: meta("Anlieferung verwerfen; die Menge bleibt an der Bestellung offen. Verlangt If-Match", { params: idParams }) }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const d = await lockInbound(c, idOf(req), req.headers["if-match"]);
      await c.query("UPDATE inbound_delivery SET status = 'cancelled' WHERE id = $1", [d.id]);
    });
    return reply.code(204).send();
  });
}
