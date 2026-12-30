import type { FastifyInstance } from "fastify";
import { add, compare, isQuantity, isWhole, round, subtract } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { day, idOf, idParams, uuid } from "../rest.ts";
import { complete, lockDocument } from "../sales/documents.ts";
import { priceFor } from "../sales/pricing.ts";
import { invalid, loadProduct, once, quantitySchema, requirePermission, reserveStock, serialsSchema, today } from "./core.ts";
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
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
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
    `SELECT json_build_object('type', 'repair', 'id', o.id, 'number', o.number) AS origin, s.product_id AS "productId", s.product_number AS "productNumber", s.name, s.unit, s.quantity::text, s.reserved::text, s.issued::text AS done, greatest(s.quantity - s.issued - s.reserved, 0)::text AS missing, s.unused::text, s.unused_reason AS "unusedReason", (SELECT greatest(available, 0)::text FROM stock_product_list a WHERE a.id = s.product_id) AS available, r.*, ${bought(own)} AS purchases
     FROM repair_part_state s JOIN repair_order o ON o.id = s.order_id ${supplyOf(own)} WHERE ${where} AND o.status <> 'cancelled' ORDER BY o.number, s.name, s.id`, [id])).rows;
}
async function orderLines(c: Client, where: string, id: string): Promise<Line[]> {
  return (await c.query(
    `SELECT json_build_object('type', 'order', 'id', d.id, 'number', d.number) AS origin, s.product_id AS "productId", p.number AS "productNumber", i.name, i.unit, (s.ordered - s.closed)::text AS quantity, s.reserved::text, greatest(s.ordered - s.closed - s.open, 0)::text AS done, greatest(s.open - s.reserved, 0)::text AS missing, r.*,
            (SELECT coalesce(json_agg(${PURCHASE} ORDER BY h.number), '[]') FROM purchase_order_item i ${PURCHASE_FROM} WHERE i.sales_item_id = s.id AND g.open > 0) AS purchases,
            s.id AS "salesItemId", s.open::text, s.planned::text, greatest(s.open - s.reserved - s.on_order - s.requested, 0)::text AS uncovered, (SELECT greatest(available, 0)::text FROM stock_product_list a WHERE a.id = s.product_id) AS available,
            -- Exemplare zur Auswahl beim Liefern: die eigenen zuerst, ohne das, was schon in einem Entwurf steht
            CASE WHEN p.tracking = 'serial' THEN ARRAY(SELECT x.number FROM stock_serial x JOIN stock_location l ON l.id = x.location_id LEFT JOIN stock_reservation v ON v.serial_id = x.id AND v.sales_item_id = s.id AND v.open_quantity > 0
              WHERE x.product_id = p.id AND x.owner_id IS NULL AND (v.id IS NOT NULL OR x.state = 'available' AND l.kind NOT IN ('transit', 'quarantine')) AND NOT EXISTS (SELECT 1 FROM delivery_item_serial y JOIN delivery_item z ON z.id = y.item_id JOIN delivery w ON w.id = z.delivery_id WHERE y.serial_id = x.id AND w.status IN ('draft', 'picked'))
              ORDER BY v.id IS NULL, x.created_at, x.number LIMIT 200) ELSE '{}' END AS serials
     FROM sales_item_supply s JOIN sales_item i ON i.id = s.id JOIN sales_document d ON d.id = s.document_id JOIN product p ON p.id = s.product_id ${supplyOf("q.sales_item_id = s.id")}
     WHERE ${where} AND d.status <> 'cancelled' AND s.ordered > s.closed ORDER BY d.number, i.position`, [id])).rows;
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

/** Kundenauftrag zum Ticket: vorhandener Bestand wird reserviert, der Rest als Bedarf gemeldet */
async function supplyTicket(c: Client, p: Principal, taskId: string, items: { productId: string; quantity: string }[], field: (i: number, name: string) => string): Promise<{ id: string; number: string }> {
  const t = (await c.query("SELECT t.id, t.number, t.title, t.status, t.partner_id, t.site_id, t.contact_id, b.payment_term_id FROM task t JOIN business_partner b ON b.id = t.partner_id WHERE t.id = $1 FOR UPDATE OF t", [taskId])).rows[0];
  if (!t) throw new AppError(404, "NOT_FOUND");
  if (["closed", "cancelled"].includes(t.status)) throw new AppError(409, "STATE_INVALID");
  const day = await today(c), lines = [];
  for (const [i, x] of items.entries()) {
    const product = await loadProduct(c, x.productId);
    if (!product.stocked) throw invalid(field(i, "productId"), "PRODUCT_NOT_STOCKED");
    if (!isQuantity(x.quantity) || EMPTY(x.quantity) || (product.tracking === "serial" && !isWhole(x.quantity))) throw invalid(field(i, "quantity"));
    const price = await priceFor(c, product, t.partner_id, x.quantity, day);
    lines.push(complete({ kind: "item", productId: product.id, name: product.name, description: product.description, quantity: x.quantity, unit: product.unit, unitCode: product.unit_code, taxClass: product.tax_class, unitPrice: price.unitPrice, discountPercent: price.discountPercent }));
  }
  const order = await openOrder(c, p, { partnerId: t.partner_id, contactId: t.contact_id, siteId: t.site_id, title: t.title, customerReference: t.number, paymentTermId: t.payment_term_id, day }, lines);
  await linkDocuments(c, p, { type: "ticket", id: t.id }, { type: "order", id: order.id });
  await coverOrder(c, p, order.id, order.number, t.partner_id, `Ticket ${t.number}`);
  return { id: order.id, number: order.number };
}

/** Wo das Teil gerade steht; daraus leitet die Oberfläche den nächsten Schritt ab. */
export function stageOf(l: Pick<Line, "quantity" | "reserved" | "done" | "missing" | "requested" | "purchases">): "done" | "ready" | "ordered" | "draft" | "requested" | "missing" {
  if (compare(l.done, l.quantity) >= 0) return "done";
  if (EMPTY(l.missing)) return "ready";
  if (l.purchases.some((x) => x.status === "ordered")) return "ordered";
  if (l.purchases.length) return "draft";
  return EMPTY(l.requested) ? "missing" : "requested";
}

/** Reserviert für den Auftrag, was da ist, und meldet den Rest als Bedarf. */
export async function coverOrder(c: Client, p: Principal, orderId: string, number: string, partnerId: string, note: string) {
  for (const s of (await c.query(
    `SELECT s.id, s.product_id, (s.open - s.reserved - s.on_order - s.requested)::text AS open, i.sourcing, i.needed_on::text AS needed_on, coalesce(b.merged_into_id, b.id) AS supplier_id
     FROM sales_item_supply s JOIN sales_item i ON i.id = s.id LEFT JOIN business_partner b ON b.id = i.supplier_id WHERE s.document_id = $1 AND s.open > s.reserved + s.on_order + s.requested ORDER BY s.product_id, s.id`, [orderId])).rows) {
    // „Immer bestellen“ lässt den Bestand unberührt
    const product = await loadProduct(c, s.product_id), reserved = s.sourcing === "order" ? "0" : await reserveStock(c, p, product, s.open, { salesItemId: s.id }, partnerId, { type: "order", id: orderId, itemId: s.id }), rest = subtract(s.open, reserved);
    if (EMPTY(rest)) continue;
    await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, supplier_id, source, sales_item_id, note, needed_on) SELECT $1,$2,$3,$4,$5,coalesce($8::uuid, (SELECT supplier_id FROM product_supplier WHERE product_id = $2 AND NOT blocked ORDER BY preferred DESC, created_at LIMIT 1)),'sales_order',$6,$7,$9",
      [p.tenantId, product.id, product.name, rest, product.unit, s.id, [note, number].filter(Boolean).join(", "), s.supplier_id, s.needed_on]);
  }
}

/** Womit der Auftrag nach der Ware weitergeht: offene Lieferentwürfe, Fakturavorrat, Rechnungen und Zahlung */
async function orderProgress(c: Client, p: Principal, id: string) {
  const drafts = (await c.query(`SELECT d.id, d.number, d.status, d.planned_on::text AS "plannedOn" FROM delivery d JOIN delivery_order o ON o.delivery_id = d.id WHERE o.sales_document_id = $1 AND d.kind = 'delivery' AND d.status IN ('draft', 'picked') ORDER BY d.planned_on NULLS FIRST, d.number`, [id])).rows;
  const unbilled = (await c.query("SELECT count(*)::int AS n FROM billable_item WHERE reference_type = 'order' AND reference_id = $1 AND status = 'open'", [id])).rows[0].n as number;
  const invoices = (await c.query(
    `SELECT v.id, v.number, v.kind, v.status, v.gross_total::text AS gross, coalesce(o.open_amount, 0)::text AS open, coalesce(o.due_on, v.due_on)::text AS "dueOn", coalesce(o.open_amount > 0 AND o.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue
     FROM invoice v LEFT JOIN open_item o ON o.invoice_id = v.id
     WHERE v.status IN ('draft', 'issued') AND v.kind NOT IN ('correction', 'cancellation') AND NOT EXISTS (SELECT 1 FROM invoice x WHERE x.corrects_id = v.id AND x.kind = 'cancellation' AND x.status = 'issued')
       AND (EXISTS (SELECT 1 FROM invoice_item i JOIN billable_item b ON b.id = i.billable_item_id WHERE i.invoice_id = v.id AND b.reference_type = 'order' AND b.reference_id = $1) OR (v.reference_type = 'order' AND v.reference_id = $1))
     ORDER BY v.created_at`, [id])).rows as { id: string; status: string; open: string }[];
  const issued = invoices.filter((x) => x.status === "issued");
  // Ohne Leserecht für Rechnungen bleibt nur der Stand, keine Nummer und kein Betrag
  return { drafts, unbilled, invoiceDrafts: invoices.length - issued.length, invoicesIssued: issued.length, paid: issued.length > 0 && issued.every((x) => EMPTY(x.open)), invoices: p.permissions.has("invoice.read") ? invoices : [] };
}

export async function partsFlowPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["supply"], obj = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
  const op = (props: object, required: string[] = []) => obj({ operationId: uuid, ...props }, ["operationId", ...required]);
  const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/parts-flow", {
    config: { permission: "stock.read" }, schema: { tags, summary: "Alle Teile einer Reparatur, eines Tickets oder Kundenauftrags mit Stand von Bedarf bis Einbau oder Lieferung, ohne Preise; am Auftrag dazu Lieferentwürfe, Abrechnung und Zahlung", querystring: obj({ repairId: uuid, ticketId: uuid, orderId: uuid }) },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), { repairId, ticketId, orderId } = req.query as { repairId?: string; ticketId?: string; orderId?: string };
    if ([repairId, ticketId, orderId].filter(Boolean).length !== 1) throw invalid("ticketId");
    return db.asPrincipal(p, async (c) => {
      if (orderId) {
        requirePermission(p, "sales.read");
        if (!(await c.query("SELECT 1 FROM sales_document WHERE id = $1 AND kind = 'order'", [orderId])).rowCount) throw new AppError(404, "NOT_FOUND");
        return { value: (await orderLines(c, "d.id = $1", orderId)).map((l) => ({ ...l, stage: stageOf(l) })), order: await orderProgress(c, p, orderId) };
      }
      const may = (x: string) => p.permissions.has(x);
      const lines = repairId ? (requirePermission(p, "repair.read"), await repairLines(c, "o.id = $1", repairId))
        : [...(may("repair.read") ? await repairLines(c, "o.task_id = $1", ticketId!) : []), ...await orderLines(c, `d.id IN (${TICKET_ORDERS})`, ticketId!), ...(may("order.read") ? await serviceLines(c, ticketId!) : [])];
      return { value: lines.map((l) => ({ ...l, stage: stageOf(l) })) };
    });
  });

  app.get("/api/v1/parts-flow/orders", {
    config: { permission: "stock.read" }, schema: { tags, summary: "Stand mehrerer Kundenaufträge in einem Wort für die Auftragsliste, dazu der erwartete Wareneingang. Verlangt zusätzlich sales.read", querystring: obj({ ids: { type: "string", maxLength: 3700 } }, ["ids"]) },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), ids = (req.query as { ids: string }).ids.split(",").filter(Boolean);
    requirePermission(p, "sales.read");
    if (ids.length > 100 || ids.some((x) => !UUID.test(x))) throw invalid("ids");
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(
      `SELECT d.id, x."expectedOn", CASE
         WHEN coalesce(g.open, false) THEN CASE WHEN f.draft THEN 'planned' WHEN g.ready THEN 'ready' WHEN g.uncovered THEN 'missing' WHEN g.requested THEN 'requested' WHEN x.ordered THEN 'ordered' ELSE 'draft' END
         WHEN b.unbilled THEN 'unbilled' WHEN v.draft THEN 'invoiceDraft' WHEN v.owed THEN 'owed' WHEN v.issued AND d.status = 'completed' THEN 'paid' WHEN d.status = 'open' THEN 'work' ELSE 'done' END AS stage
       FROM sales_document d
       LEFT JOIN LATERAL (SELECT bool_or(s.open > 0) AS open, bool_and(s.reserved + s.free >= s.open) FILTER (WHERE s.open > 0) AS ready, bool_or(s.open > s.reserved + s.free + s.on_order + s.requested) AS uncovered, bool_or(s.requested > 0) AS requested
         FROM (SELECT i.*, greatest((SELECT available FROM stock_product_list a WHERE a.id = i.product_id), 0) AS free FROM sales_item_supply i WHERE i.document_id = d.id) s) g ON true
       CROSS JOIN LATERAL (SELECT count(*) > 0 AS ordered, max(coalesce(i.expected_on, o.expected_on))::text AS "expectedOn" FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id JOIN sales_item s ON s.id = i.sales_item_id WHERE s.document_id = d.id AND o.status = 'ordered' AND coalesce(g.open, false)) x
       CROSS JOIN LATERAL (SELECT count(*) > 0 AS draft FROM delivery l JOIN delivery_order o ON o.delivery_id = l.id WHERE o.sales_document_id = d.id AND l.kind = 'delivery' AND l.status IN ('draft', 'picked')) f
       CROSS JOIN LATERAL (SELECT count(*) > 0 AS unbilled FROM billable_item q WHERE q.reference_type = 'order' AND q.reference_id = d.id AND q.status = 'open') b
       CROSS JOIN LATERAL (SELECT coalesce(bool_or(i.status = 'draft'), false) AS draft, coalesce(bool_or(i.status = 'issued'), false) AS issued, coalesce(bool_or(o.open_amount > 0), false) AS owed FROM invoice i LEFT JOIN open_item o ON o.invoice_id = i.id
         WHERE i.status IN ('draft', 'issued') AND i.kind NOT IN ('correction', 'cancellation') AND EXISTS (SELECT 1 FROM invoice_item y JOIN billable_item q ON q.id = y.billable_item_id WHERE y.invoice_id = i.id AND q.reference_type = 'order' AND q.reference_id = d.id)) v
       WHERE d.id = ANY($1::uuid[]) AND d.kind = 'order' AND d.status <> 'cancelled'`, [ids])).rows }));
  });

  app.post("/api/v1/tickets/:id/parts", {
    config: { permission: "stock.write" }, schema: { tags, summary: "Material für den Kunden des Tickets beschaffen: Kundenauftrag zum Ticket, vorhandener Bestand wird reserviert, der Rest als Bedarf gemeldet. Verlangt zusätzlich sales.write", params: idParams,
      body: op({ items: { type: "array", minItems: 1, maxItems: 50, items: obj({ productId: uuid, quantity: quantitySchema }, ["productId", "quantity"]) } }, ["items"]) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId, items } = req.body as { operationId: string; items: { productId: string; quantity: string }[] };
    requirePermission(p, "sales.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "ticket.parts", { ticket: idOf(req), items }, async () => {
      return supplyTicket(c, p, idOf(req), items, (i, field) => `items/${i}/${field}`);
    })));
  });

  app.post("/api/v1/tickets/:id/materials/supply", {
    config: { permission: "stock.write" }, schema: { tags, summary: "Material der Anforderung besorgen: alle offenen Positionen mit Artikel gehen in einen Kundenauftrag. Verlangt zusätzlich sales.write", params: idParams, body: op({}) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId } = req.body as { operationId: string }, id = idOf(req);
    requirePermission(p, "sales.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "ticket.materials", { ticket: id }, async () => {
      // Das Ticket zuerst sperren: Zwei gleichzeitige Aufrufe bestellten sonst doppelt
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1 FOR UPDATE", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const open = (await c.query(`SELECT id, product_id AS "productId", quantity::text FROM task_material WHERE task_id = $1 AND order_id IS NULL AND product_id IS NOT NULL ORDER BY position FOR UPDATE`, [id])).rows as { id: string; productId: string; quantity: string }[];
      if (!open.length) throw new AppError(409, "MATERIAL_WITHOUT_PRODUCT");
      const order = await supplyTicket(c, p, id, open, (i, field) => `materials/${open[i]!.id}/${field}`);
      await c.query("UPDATE task_material SET order_id = $2 WHERE id = ANY($1::uuid[])", [open.map((x) => x.id), order.id]);
      return order;
    })));
  });

  app.post("/api/v1/parts-flow/cover", {
    config: { permission: "stock.write" }, schema: { tags, summary: "Ware für einen Kundenauftrag sichern: reserviert, was da ist, und meldet den Rest als Bedarf; schon Bestelltes und Angefordertes zählt mit", body: op({ salesDocumentId: uuid }, ["salesDocumentId"]) },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), { operationId, ...b } = req.body as { operationId: string; salesDocumentId: string };
    return db.asPrincipal(p, (c) => once(c, p, operationId, "parts.cover", b, async () => {
      const order = await lockDocument(c, b.salesDocumentId, "order");
      if (order.status !== "open") throw new AppError(409, "STATE_INVALID");
      await coverOrder(c, p, order.id, order.number, order.partner_id, "");
      return { requestIds: (await c.query(`SELECT q.id FROM purchase_request q JOIN sales_item i ON i.id = q.sales_item_id WHERE i.document_id = $1 AND q.status = 'open' AND NOT ${IN_INQUIRY} ORDER BY q.created_at, q.id`, [order.id])).rows.map((x) => x.id as string) };
    }));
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
    config: { permission: "stock.write" }, schema: { tags, summary: "Ware eines Kundenauftrags übergeben oder ausliefern: Lieferung mit Lieferschein, Lagerabgang und Fakturavorrat in einem Schritt. Ohne items geht alles mit, was bereitliegt; mit items auch freier Bestand",
      body: op({ salesDocumentId: uuid, shipping: { type: "string", enum: ["pickup", "own", "carrier"] }, deliveredOn: day, items: { type: "array", minItems: 1, maxItems: 300, items: obj({ salesItemId: uuid, quantity: quantitySchema, serials: serialsSchema }, ["salesItemId", "quantity"]) } }, ["salesDocumentId"]) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { operationId, ...b } = req.body as { operationId: string; salesDocumentId: string; shipping?: string; deliveredOn?: string; items?: { salesItemId: string; quantity: string; serials?: string[] }[] };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "parts.hand_over", b, async () => {
      const order = await lockDocument(c, b.salesDocumentId, "order"), now = await today(c), on = b.deliveredOn ?? now;
      if (on > now) throw invalid("deliveredOn");
      const ready = b.items ?? (await c.query('SELECT id AS "salesItemId", least(reserved, greatest(open - planned, 0))::text AS quantity FROM sales_item_supply WHERE document_id = $1 AND least(reserved, open - planned) > 0 ORDER BY id', [order.id])).rows as { salesItemId: string; quantity: string }[];
      if (!ready.length) throw new AppError(409, "PARTS_NOT_READY");
      return completeDelivery(c, p, { partnerId: order.partner_id, siteId: order.site_id, salesDocumentId: order.id, deliveredOn: on, shipping: b.shipping ?? "pickup", items: await resolveLines(c, p, [order.id], ready) });
    })));
  });
}
