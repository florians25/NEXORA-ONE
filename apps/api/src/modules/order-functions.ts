import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import type { ODataService } from "../odata/service.ts";
import { requirePermission, requirePrincipal } from "./auth.ts";
import { linkDocuments } from "./erp.ts";
import { actorName } from "./finance/base.ts";
import { paperTenant } from "./letterhead.ts";
import { renderOrderSheet, type OrderSheet } from "./order-sheet.ts";
import { lockOrder } from "./orders.ts";
import { create } from "./repair/intake.ts";
import { createRepair } from "./repair/orders.ts";
import { idOf, idParams, uuid } from "./rest.ts";

// Was aus einem Serviceauftrag weitergeht: Kopie, Folgeauftrag, Angebot, Reparatur und der Arbeitsauftrag auf Papier.

interface Copy { title?: string; dueOn?: string | null; followUp?: boolean; assets?: boolean; checklist?: boolean }

/** Kopie oder Folgeauftrag: gleicher Kunde, Ort, Ansprechpartner und Angaben für die Rechnung. Zeiten, Material und Nachweise bleiben beim Original. */
async function copyOrder(odata: ODataService, c: Client, p: Principal, orderId: string, b: Copy): Promise<{ id: string; number: string }> {
  const o = await lockOrder(c, orderId) as unknown as Record<string, string | number | null>;
  const id = await create(odata, c, p, "ServiceOrders", {
    PartnerID: o.partner_id, SiteID: o.site_id, ContactID: o.contact_id, ...(b.followUp ? { TicketID: o.task_id } : {}), Type: o.type === "maintenance" ? "onsite" : o.type, Title: b.title?.trim() || o.title, Description: o.description, InternalNote: o.internal_note,
    Priority: o.priority, PlannedMinutes: o.planned_minutes, ...(b.followUp ? { LeadID: o.lead_id } : {}), ...(b.dueOn ? { DueOn: b.dueOn } : {}),
    CustomerOrderNo: o.customer_order_no, CustomerUser: o.customer_user, CustomerCostCenter: o.customer_cost_center,
  }, "");
  if (b.followUp) await c.query("UPDATE service_order SET origin_id = $2 WHERE id = $1", [id, orderId]);
  if (b.assets) await c.query(
    `INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) SELECT x.tenant_id, x.partner_id, $1, x.ci_id FROM service_order_ci x WHERE x.order_id = $2
       AND NOT EXISTS (SELECT 1 FROM service_order_ci y WHERE y.order_id = $1 AND y.ci_id = x.ci_id)`, [id, orderId]);
  // Im Folgeauftrag nur, was offen blieb; in der Kopie alle Aufgaben von vorn
  if (b.checklist) await c.query("INSERT INTO service_order_item (tenant_id, partner_id, order_id, position, kind, title, required) SELECT tenant_id, partner_id, $1, position, kind, title, required FROM service_order_item WHERE order_id = $2 AND (NOT $3::boolean OR state = 'open')", [id, orderId, b.followUp ?? false]);
  return (await c.query("SELECT id, number FROM service_order WHERE id = $1", [id])).rows[0];
}

async function sheet(c: Client, p: Principal, id: string): Promise<OrderSheet> {
  const o = (await c.query(
    `SELECT o.number, o.type, o.title, o.description, o.internal_note AS "internalNote", o.priority, o.due_on::text AS "dueOn", o.planned_minutes AS "plannedMinutes", coalesce(u.display_name, '') AS lead, b.name AS partner, b.customer_number AS "customerNumber", k.number AS ticket,
            coalesce(s.name, '') AS site, coalesce(s.street, '') AS street, trim(coalesce(s.postal_code, '') || ' ' || coalesce(s.city, '')) AS city, coalesce(s.access_note, '') AS "accessNote",
            coalesce(trim(x.first_name || ' ' || x.last_name), '') AS contact, coalesce(nullif(x.mobile, ''), nullif(x.phone, ''), b.phone, '') AS phone, o.customer_order_no AS "customerOrderNo", o.customer_user AS "customerUser", o.customer_cost_center AS "customerCostCenter"
     FROM service_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN task k ON k.id = o.task_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact x ON x.id = o.contact_id LEFT JOIN app_user u ON u.id = o.lead_id WHERE o.id = $1`, [id])).rows[0];
  if (!o) throw new AppError(404, "NOT_FOUND");
  const list = async <T>(sql: string) => (await c.query(sql, [id])).rows as T[];
  return {
    ...o, tenant: await paperTenant(c, p), printedBy: await actorName(c, p),
    appointments: await list(`SELECT a.starts_at AS start, a.ends_at AS "end", coalesce((SELECT string_agg(u.display_name, ', ' ORDER BY lower(u.display_name)) FROM appointment_technician t JOIN app_user u ON u.id = t.user_id WHERE t.appointment_id = a.id), '') AS people FROM appointment a WHERE a.order_id = $1 AND a.status = 'planned' ORDER BY a.starts_at`),
    assets: await list("SELECT i.number, i.name, i.serial_number AS serial FROM service_order_ci x JOIN configuration_item i ON i.id = x.ci_id WHERE x.order_id = $1 ORDER BY lower(i.name)"),
    items: await list("SELECT title, state FROM service_order_item WHERE order_id = $1 ORDER BY position, created_at"),
    material: p.permissions.has("stock.read") ? await list(
      `SELECT a.number, a.name || CASE WHEN s.number IS NULL THEN '' ELSE ' · SN ' || s.number END AS name, r.open_quantity::text AS quantity, a.unit, l.code AS place FROM stock_reservation r JOIN product a ON a.id = r.product_id JOIN stock_location l ON l.id = r.location_id LEFT JOIN stock_serial s ON s.id = r.serial_id
       WHERE r.service_order_id = $1 AND r.open_quantity > 0
       UNION ALL SELECT coalesce(p.number, ''), q.name, q.quantity::text, q.unit, CASE q.status WHEN 'ordered' THEN 'bestellt' ELSE 'zu bestellen' END FROM purchase_request q LEFT JOIN product p ON p.id = q.product_id LEFT JOIN purchase_order_item i ON i.id = q.order_item_id LEFT JOIN purchase_order h ON h.id = i.order_id
       WHERE q.service_order_id = $1 AND q.status <> 'cancelled' AND h.status IS DISTINCT FROM 'completed' ORDER BY 1`) : [],
  };
}

export async function orderFunctionsPlugin(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  const tags = ["orders"], write = { permission: "order.write" }, object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
  const line = (max: number) => ({ type: "string", maxLength: max });

  app.post("/api/v1/service-orders/:id/copy", {
    config: write, schema: { tags, summary: "Auftrag kopieren oder mit followUp als Folgeauftrag weiterführen; verweist dann auf den ursprünglichen Auftrag", params: idParams,
      body: object({ title: line(200), dueOn: { type: ["string", "null"], format: "date" }, followUp: { type: "boolean" }, assets: { type: "boolean" }, checklist: { type: "boolean" } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => copyOrder(odata, c, p, idOf(req), req.body as Copy)));
  });
  app.post("/api/v1/service-orders/:id/quote", {
    config: write, schema: { tags, summary: "Angebot oder Kostenvoranschlag für den Kunden des Auftrags beginnen und mit ihm verknüpfen", params: idParams, body: object({ estimate: { type: "boolean" } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "sales.write");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = (await c.query("SELECT o.id, o.number, o.title, o.partner_id, o.contact_id, o.site_id, o.customer_order_no, b.payment_term_id AS term FROM service_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.id = $1", [idOf(req)])).rows[0];
      if (!o) throw new AppError(404, "NOT_FOUND");
      const id = await create(odata, c, p, "SalesDocuments", { PartnerID: o.partner_id, ContactID: o.contact_id, SiteID: o.site_id, Title: o.title, CustomerReference: o.customer_order_no || o.number, ...(o.term ? { PaymentTermID: o.term } : {}), ...((req.body as { estimate?: boolean }).estimate ? { Estimate: true } : {}) }, "");
      await linkDocuments(c, p, { type: "service_order", id: o.id }, { type: "quote", id });
      return { id };
    }));
  });
  app.post("/api/v1/service-orders/:id/repair", {
    config: write, schema: { tags, summary: "Gerät aus dem Auftrag in die Werkstatt nehmen", params: idParams, body: object({ ciId: { anyOf: [uuid, { type: "null" }] }, deviceName: line(200), serialNumber: line(100), symptom: { ...line(5000), minLength: 1 }, accessories: line(2000) }, ["symptom"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "repair.write");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockOrder(c, idOf(req)) as unknown as Record<string, string | null>;
      return createRepair(c, p, { ...(req.body as object), partnerId: o.partner_id!, siteId: o.site_id!, contactId: o.contact_id!, taskId: o.task_id!, serviceOrderId: o.id!, customerOrderNo: o.customer_order_no!, customerUser: o.customer_user!, customerCostCenter: o.customer_cost_center! });
    }));
  });
  app.get("/api/v1/service-orders/:id/sheet.pdf", {
    config: { permission: "order.internal" }, schema: { tags, summary: "Arbeitsauftrag als PDF für den Einsatz: Anschrift, Zugang, Geräte, Aufgaben, Material und Platz für Zeiten und Unterschrift", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req), content = await db.asPrincipal(p, (c) => sheet(c, p, idOf(req)));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="Arbeitsauftrag-${content.number}.pdf"`).header("x-content-type-options", "nosniff").send(await renderOrderSheet(content));
  });
}
