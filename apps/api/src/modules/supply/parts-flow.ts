import type { FastifyInstance } from "fastify";
import { add, compare, isQuantity, isWhole, round, subtract } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { complete, lockDocument } from "../sales/documents.ts";
import { priceFor } from "../sales/pricing.ts";
import { invalid, loadProduct, once, quantitySchema, requirePermission, reserveStock, today } from "./core.ts";
import { completeDelivery, openOrder, resolveLines } from "./deliveries.ts";
import { collectRequests, IN_INQUIRY, placePurchaseOrder, submitPurchaseOrder } from "./purchasing.ts";

// Teile von Bedarf bis Einbau: eine Sicht über Reparatur, Kundenauftrag und Serviceauftrag. Gebucht wird ausschließlich mit den vorhandenen Vorgängen von Einkauf, Lager und Werkstatt.

type OriginType = "repair" | "order" | "service_order";
interface Purchase { id: string; number: string; status: string; supplierName: string; open: string; expectedOn: string | null }
interface Line {
  origin: { type: OriginType; id: string; number: string }; productId: string; productNumber: string; name: string; unit: string;
  quantity: string; reserved: string; done: string; missing: string; requestIds: string[]; requested: string; asked: boolean; purchases: Purchase[];
}

/** Aufträge am Ticket: direkt angelegt oder aus einem Angebot zum Ticket entstanden */
const TICKET_ORDERS = `WITH RECURSIVE f AS (
  SELECT to_type, to_id FROM document_flow WHERE from_type = 'ticket' AND from_id = $1 AND to_type IN ('quote', 'order')
  UNION SELECT d.to_type, d.to_id FROM document_flow d JOIN f ON d.from_type = f.to_type AND d.from_id = f.to_id AND d.to_type IN ('quote', 'order')) SELECT DISTINCT to_id FROM f WHERE to_type = 'order'`;
const PURCHASE = `json_build_object('id', h.id, 'number', h.number, 'status', h.status, 'supplierName', b.name, 'open', g.open::text, 'expectedOn', coalesce(h.announced_on, i.confirmed_on, i.expected_on, h.expected_on))`;
const PURCHASE_FROM = `JOIN purchase_order_item_progress g ON g.id = i.id JOIN purchase_order h ON h.id = i.order_id AND h.status NOT IN ('completed', 'cancelled') JOIN business_partner b ON b.id = h.supplier_id`;
/** Offener Bedarf und laufende Bestellungen zu einem Vorgang */
const supplyOf = (where: string) => `CROSS JOIN LATERAL (SELECT coalesce(array_agg(q.id ORDER BY q.created_at, q.id) FILTER (WHERE NOT ${IN_INQUIRY}), '{}') AS "requestIds", coalesce(sum(q.quantity), 0)::text AS requested, coalesce(bool_or(${IN_INQUIRY}), false) AS asked FROM purchase_request q WHERE ${where} AND q.status = 'open') r`;
const bought = (where: string) => `(SELECT coalesce(json_agg(x.p ORDER BY x.number), '[]') FROM (SELECT DISTINCT ON (i.id) h.number, ${PURCHASE} AS p FROM purchase_request q JOIN purchase_order_item i ON i.id = q.order_item_id ${PURCHASE_FROM} WHERE ${where} AND q.status = 'ordered' AND g.open > 0) x)`;

async function repairLines(c: Client, where: string, id: string): Promise<Line[]> {
  const own = "q.repair_order_id = s.order_id AND q.product_id = s.product_id";
  return (await c.query(
    `SELECT json_build_object('type', 'repair', 'id', o.id, 'number', o.number) AS origin, s.product_id AS "productId", s.product_number AS "productNumber", s.name, s.unit, s.quantity::text, s.reserved::text, s.issued::text AS done, greatest(s.quantity - s.issued - s.reserved, 0)::text AS missing, r.*, ${bought(own)} AS purchases
     FROM repair_part_state s JOIN repair_order o ON o.id = s.order_id ${supplyOf(own)} WHERE ${where} AND o.status <> 'cancelled' ORDER BY o.number, s.name, s.id`, [id])).rows;
}
async function orderLines(c: Client, taskId: string): Promise<Line[]> {
  return (await c.query(
    `SELECT json_build_object('type', 'order', 'id', d.id, 'number', d.number) AS origin, s.product_id AS "productId", p.number AS "productNumber", i.name, i.unit, (s.ordered - s.closed)::text AS quantity, s.reserved::text, greatest(s.ordered - s.closed - s.open, 0)::text AS done, greatest(s.open - s.reserved, 0)::text AS missing, r.*,
            (SELECT coalesce(json_agg(${PURCHASE} ORDER BY h.number), '[]') FROM purchase_order_item i ${PURCHASE_FROM} WHERE i.sales_item_id = s.id AND g.open > 0) AS purchases
     FROM sales_item_supply s JOIN sales_item i ON i.id = s.id JOIN sales_document d ON d.id = s.document_id JOIN product p ON p.id = s.product_id ${supplyOf("q.sales_item_id = s.id")}
     WHERE d.id IN (${TICKET_ORDERS}) AND d.status <> 'cancelled' AND s.ordered > s.closed ORDER BY d.number, i.position`, [taskId])).rows;
}
/** Ein Serviceauftrag kennt keine Planmenge: Gezeigt wird, was entnommen, zurückgelegt, angefordert oder bestellt ist. */
async function serviceLines(c: Client, taskId: string): Promise<Line[]> {
  const own = "q.service_order_id = o.id AND q.product_id = p.id";
  const rows = (await c.query(
    `SELECT json_build_object('type', 'service_order', 'id', o.id, 'number', o.number) AS origin, p.id AS "productId", p.number AS "productNumber", p.name, p.unit, m.done::text, v.reserved::text, r.*, ${bought(own)} AS purchases
     FROM service_order o JOIN LATERAL (SELECT product_id FROM purchase_request WHERE service_order_id = o.id AND status <> 'cancelled' UNION SELECT product_id FROM stock_reservation WHERE service_order_id = o.id AND open_quantity > 0
       UNION SELECT product_id FROM stock_movement WHERE document_type = 'service_order' AND document_id = o.id AND kind IN ('issue_service', 'issue_warranty', 'issue_consumable')) x ON true JOIN product p ON p.id = x.product_id
     CROSS JOIN LATERAL (SELECT coalesce(sum(CASE kind WHEN 'issue_return' THEN -quantity ELSE quantity END), 0) AS done FROM stock_movement WHERE document_type = 'service_order' AND document_id = o.id AND product_id = p.id AND kind IN ('issue_service', 'issue_warranty', 'issue_consumable', 'issue_return')) m
     CROSS JOIN LATERAL (SELECT coalesce(sum(open_quantity), 0) AS reserved FROM stock_reservation WHERE service_order_id = o.id AND product_id = p.id) v ${supplyOf(own)}
     WHERE o.task_id = $1 AND o.status <> 'cancelled' ORDER BY o.number, p.name`, [taskId])).rows as Omit<Line, "quantity" | "missing">[];
  return rows.map((l) => {
    const missing = l.purchases.reduce((sum, x) => add(sum, x.open), l.requested);
    return { ...l, missing: round(missing, 3), quantity: round(add(add(l.done, l.reserved), missing), 3) };
  });
}

const EMPTY = (q: string) => compare(q, "0") <= 0;
/** Wo das Teil gerade steht; daraus leitet die Oberfläche den nächsten Schritt ab. */
export function stageOf(l: Pick<Line, "quantity" | "reserved" | "done" | "missing" | "requested" | "purchases">): "done" | "ready" | "ordered" | "draft" | "requested" | "missing" {
  if (compare(l.done, l.quantity) >= 0) return "done";
  if (EMPTY(l.missing)) return "ready";
  if (l.purchases.some((x) => x.status === "ordered")) return "ordered";
  if (l.purchases.length) return "draft";
  return EMPTY(l.requested) ? "missing" : "requested";
}

/** Reserviert für den Auftrag, was da ist, und meldet den Rest als Bedarf. */
async function coverOrder(c: Client, p: Principal, orderId: string, number: string, partnerId: string, note: string) {
  for (const s of (await c.query("SELECT id, product_id, open::text FROM sales_item_supply WHERE document_id = $1 ORDER BY product_id, id", [orderId])).rows) {
    const product = await loadProduct(c, s.product_id), reserved = await reserveStock(c, p, product, s.open, { salesItemId: s.id }, partnerId, { type: "order", id: orderId, itemId: s.id }), rest = subtract(s.open, reserved);
    if (EMPTY(rest)) continue;
    await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, supplier_id, source, sales_item_id, note) SELECT $1,$2,$3,$4,$5,(SELECT supplier_id FROM product_supplier WHERE product_id = $2 AND NOT blocked ORDER BY preferred DESC, created_at LIMIT 1),'sales_order',$6,$7",
      [p.tenantId, product.id, product.name, rest, product.unit, s.id, `${note}, ${number}`]);
  }
}

export async function partsFlowPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["supply"], obj = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
  const op = (props: object, required: string[] = []) => obj({ operationId: uuid, ...props }, ["operationId", ...required]);
  const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/parts-flow", {
    config: { permission: "stock.read" }, schema: { tags, summary: "Alle Teile einer Reparatur oder eines Tickets mit Stand von Bedarf bis Einbau, ohne Preise", querystring: obj({ repairId: uuid, ticketId: uuid }) },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), { repairId, ticketId } = req.query as { repairId?: string; ticketId?: string };
    if (!repairId === !ticketId) throw invalid("ticketId");
    return db.asPrincipal(p, async (c) => {
      const may = (x: string) => p.permissions.has(x);
      const lines = repairId ? (requirePermission(p, "repair.read"), await repairLines(c, "o.id = $1", repairId))
        : [...(may("repair.read") ? await repairLines(c, "o.task_id = $1", ticketId!) : []), ...await orderLines(c, ticketId!), ...(may("order.read") ? await serviceLines(c, ticketId!) : [])];
      return { value: lines.map((l) => ({ ...l, stage: stageOf(l) })) };
    });
  });

  app.post("/api/v1/tickets/:id/parts", {
    config: { permission: "stock.write" }, schema: { tags, summary: "Material für den Kunden des Tickets beschaffen: Kundenauftrag zum Ticket, vorhandener Bestand wird reserviert, der Rest als Bedarf gemeldet. Verlangt zusätzlich sales.write", params: idParams,
      body: op({ items: { type: "array", minItems: 1, maxItems: 50, items: obj({ productId: uuid, quantity: quantitySchema }, ["productId", "quantity"]) } }, ["items"]) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId, items } = req.body as { operationId: string; items: { productId: string; quantity: string }[] };
    requirePermission(p, "sales.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "ticket.parts", { ticket: idOf(req), items }, async () => {
      const t = (await c.query("SELECT t.id, t.number, t.title, t.status, t.partner_id, t.site_id, t.contact_id, b.payment_term_id FROM task t JOIN business_partner b ON b.id = t.partner_id WHERE t.id = $1 FOR UPDATE OF t", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      if (["closed", "cancelled"].includes(t.status)) throw new AppError(409, "STATE_INVALID");
      const day = await today(c), lines = [];
      for (const [i, x] of items.entries()) {
        const product = await loadProduct(c, x.productId);
        if (!product.stocked) throw invalid(`items/${i}/productId`, "PRODUCT_NOT_STOCKED");
        if (!isQuantity(x.quantity) || EMPTY(x.quantity) || (product.tracking === "serial" && !isWhole(x.quantity))) throw invalid(`items/${i}/quantity`);
        const price = await priceFor(c, product, t.partner_id, x.quantity, day);
        lines.push(complete({ kind: "item", productId: product.id, name: product.name, description: product.description, quantity: x.quantity, unit: product.unit, unitCode: product.unit_code, taxClass: product.tax_class, unitPrice: price.unitPrice, discountPercent: price.discountPercent }));
      }
      const order = await openOrder(c, p, { partnerId: t.partner_id, contactId: t.contact_id, siteId: t.site_id, title: t.title, customerReference: t.number, paymentTermId: t.payment_term_id, day }, lines);
      await linkDocuments(c, p, { type: "ticket", id: t.id }, { type: "order", id: order.id });
      await coverOrder(c, p, order.id, order.number, t.partner_id, `Ticket ${t.number}`);
      return { id: order.id, number: order.number };
    })));
  });

  app.get("/api/v1/parts-flow/offers", {
    config: { permission: "purchase.read" }, schema: { tags, summary: "Lieferanten mit Preis und Lieferzeit zu offenen Bedarfen", querystring: obj({ requestIds: { type: "string", maxLength: 8000 } }, ["requestIds"]) },
  }, async (req) => {
    const ids = (req.query as { requestIds: string }).requestIds.split(",");
    if (ids.length > 200 || ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) throw invalid("requestIds");
    const { rows } = await db.asPrincipal(internal(requirePrincipal(req)), (c) => c.query(
      `SELECT q.id, q.name, q.quantity::text, q.unit, q.needed_on::text AS "neededOn", q.supplier_id AS "supplierId", (SELECT coalesce(json_agg(json_build_object('supplierId', s.supplier_id, 'name', b.name, 'price', s.price::text, 'leadDays', s.lead_days, 'preferred', s.preferred) ORDER BY s.preferred DESC, s.price, b.name), '[]')
         FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = q.product_id AND NOT s.blocked AND b.status = 'active') AS offers FROM purchase_request q WHERE q.id = ANY($1::uuid[]) AND q.status = 'open' AND NOT ${IN_INQUIRY} ORDER BY q.name, q.id`, [ids]));
    return { value: rows };
  });

  app.post("/api/v1/parts-flow/order", {
    config: { permission: "purchase.write" }, schema: { tags, summary: "Offene Bedarfe bestellen, je Lieferant eine Bestellung; place hält sie gleich als bestellt fest. Ohne Preis oder über der Freigabegrenze bleibt sie davor stehen",
      body: op({ items: { type: "array", minItems: 1, maxItems: 200, items: obj({ requestId: uuid, supplierId: uuid }, ["requestId", "supplierId"]) }, place: { type: "boolean" } }, ["items"]) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId, ...b } = req.body as { operationId: string; items: { requestId: string; supplierId: string }[]; place?: boolean };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "parts.order", b, async () => {
      const supplier = new Map(b.items.map((x) => [x.requestId, x.supplierId])), orders = [];
      for (const o of await collectRequests(c, p, [...supplier.keys()], (id) => supplier.get(id))) {
        let status = "draft";
        const unpriced = !!(await c.query("SELECT 1 FROM purchase_order_item WHERE order_id = $1 AND unit_price = 0 LIMIT 1", [o.id])).rowCount;
        if (b.place && !unpriced) {
          status = await submitPurchaseOrder(c, o.id);
          if (status === "approved") { await placePurchaseOrder(c, p, o.id); status = "ordered"; }
        }
        orders.push({ ...o, status, unpriced });
      }
      return { orders };
    })));
  });

  app.post("/api/v1/parts-flow/hand-over", {
    config: { permission: "stock.write" }, schema: { tags, summary: "Bereitliegende Ware eines Kundenauftrags übergeben: Lieferung mit Lieferschein, Lagerabgang und Fakturavorrat in einem Schritt", body: op({ salesDocumentId: uuid, shipping: { type: "string", enum: ["pickup", "own"] } }, ["salesDocumentId"]) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId, ...b } = req.body as { operationId: string; salesDocumentId: string; shipping?: string };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "parts.hand_over", b, async () => {
      const order = await lockDocument(c, b.salesDocumentId, "order");
      const ready = (await c.query('SELECT id AS "salesItemId", least(reserved, greatest(open - planned, 0))::text AS quantity FROM sales_item_supply WHERE document_id = $1 AND least(reserved, open - planned) > 0 ORDER BY id', [order.id])).rows as { salesItemId: string; quantity: string }[];
      if (!ready.length) throw new AppError(409, "PARTS_NOT_READY");
      return completeDelivery(c, p, { partnerId: order.partner_id, siteId: order.site_id, salesDocumentId: order.id, deliveredOn: await today(c), shipping: b.shipping ?? "pickup", items: await resolveLines(c, p, [order.id], ready) });
    })));
  });
}
