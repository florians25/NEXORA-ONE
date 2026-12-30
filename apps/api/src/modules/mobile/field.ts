import type { FastifyInstance } from "fastify";
import { SETTLED_ORDER_STATUSES, subtract } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePermission, requirePrincipal } from "../auth.ts";
import { tellVisitNews } from "../communication/notices.ts";
import { lockOrder } from "../orders.ts";
import { create } from "../repair/intake.ts";
import { idOf, idParams, instant } from "../rest.ts";

// Außendienst in der App: Meldungen von unterwegs, Folgeauftrag, Kundenakte.

// ── „Wir sind unterwegs“ und „Wir verspäten uns“ ──
/** Älter ist die Meldung falsch, etwa wenn das Gerät lange ohne Verbindung war */
const STALE_MS = 30 * 60_000;
export const NOTICE_BODY = {
  type: "object", additionalProperties: false, required: ["kind", "at"],
  properties: {
    kind: { type: "string", enum: ["on_the_way", "delayed"] }, at: { ...instant, description: "Zeitpunkt der Meldung auf dem Gerät" },
    minutes: { type: "integer", minimum: 1, maximum: 480, description: "Minuten bis zur Ankunft oder Verspätung gegenüber dem vereinbarten Beginn; bei delayed erforderlich" },
  },
} as const;
export interface RoadNotice { kind: "on_the_way" | "delayed"; at: string; minutes?: number }

export async function tellFromTheRoad(c: Client, p: Principal, config: Config, orderId: string, b: RoadNotice): Promise<string> {
  const order = await lockOrder(c, orderId), now = Date.now();
  if (SETTLED_ORDER_STATUSES.includes(order.status)) throw new AppError(409, "ORDER_CLOSED");
  if (b.kind === "delayed" && !b.minutes) throw new AppError(400, "BAD_REQUEST", { hint: "minutes" });
  const at = Math.min(Date.parse(b.at), now);
  if (now - at > STALE_MS) throw new AppError(409, "VISIT_NEWS_OLD");
  // Zweimal getippt oder zwei Geräte: Der Kunde bekommt es trotzdem nur einmal
  if ((await c.query("SELECT 1 FROM service_order_notice WHERE order_id = $1 AND kind = $2 AND minutes IS NOT DISTINCT FROM $3 AND created_at > now() - interval '3 minutes'", [orderId, b.kind, b.minutes ?? null])).rowCount) throw new AppError(409, "VISIT_NEWS_REPEATED");
  const id = (await c.query("SELECT gen_random_uuid() AS id")).rows[0].id as string;
  const { outcome, arrival } = await tellVisitNews(c, config, { id, orderId, kind: b.kind, minutes: b.minutes ?? null, at: new Date(at) });
  await c.query("INSERT INTO service_order_notice (id, tenant_id, order_id, kind, minutes, arrival_at, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, p.tenantId, orderId, b.kind, b.minutes ?? null, arrival, outcome]);
  return id;
}

// ── Folgeauftrag ──
export const FOLLOW_UP_BODY = {
  type: "object", additionalProperties: false, required: ["title"],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 200 }, description: { type: "string", maxLength: 10_000 }, internalNote: { type: "string", maxLength: 5000 },
    type: { type: "string", enum: ["remote", "onsite", "installation", "maintenance", "project"] }, dueOn: { type: "string", format: "date" }, plannedMinutes: { type: "integer", minimum: 5, maximum: 14_400 },
    mine: { type: "boolean", description: "Selbst übernehmen; sonst plant ihn die Disposition" }, assets: { type: "boolean", description: "Geräte des Auftrags übernehmen" },
  },
} as const;
export interface FollowUp { title: string; description?: string; internalNote?: string; type?: string; dueOn?: string; plannedMinutes?: number; mine?: boolean; assets?: boolean }

/** Neuer Auftrag für denselben Kunden, Ort, Ansprechpartner und dasselbe Ticket. Der ursprüngliche bleibt, wie er ist. */
export async function followUpOrder(odata: ODataService, c: Client, p: Principal, originId: string, b: FollowUp): Promise<{ id: string; number: string }> {
  const o = await lockOrder(c, originId) as Record<string, unknown> & { id: string; partner_id: string };
  const id = await create(odata, c, p, "ServiceOrders", {
    PartnerID: o.partner_id, SiteID: o.site_id, ContactID: o.contact_id, TicketID: o.task_id, Priority: o.priority, Type: b.type ?? o.type, Title: b.title, Description: b.description ?? "", InternalNote: b.internalNote ?? "",
    ...(b.dueOn ? { DueOn: b.dueOn } : {}), ...(b.plannedMinutes ? { PlannedMinutes: b.plannedMinutes } : {}), ...(b.mine ? { LeadID: p.userId } : {}),
  }, "");
  await c.query("UPDATE service_order SET origin_id = $2 WHERE id = $1", [id, originId]);
  // Die Geräte des Tickets stehen schon daran
  if (b.assets) await c.query(
    `INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) SELECT x.tenant_id, x.partner_id, $1, x.ci_id FROM service_order_ci x WHERE x.order_id = $2
       AND NOT EXISTS (SELECT 1 FROM service_order_ci y WHERE y.order_id = $1 AND y.ci_id = x.ci_id)`, [id, originId]);
  return (await c.query("SELECT id, number FROM service_order WHERE id = $1", [id])).rows[0];
}

// ── Kundenakte für unterwegs ──
const TODAY = "(now() AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = current_tenant()))::date";

async function customerFile(c: Client, p: Principal, id: string) {
  const has = (permission: string) => p.permissions.has(permission), rows = async (sql: string) => (await c.query(sql, [id])).rows as Record<string, unknown>[];
  const partner = (await rows("SELECT id, number, customer_number AS \"customerNumber\", name, phone, email, status = 'blocked' AS blocked FROM business_partner WHERE id = $1"))[0];
  if (!partner) throw new AppError(404, "NOT_FOUND");
  return {
    ...partner,
    contacts: await rows(
      `SELECT k.id, trim(k.first_name || ' ' || k.last_name) AS name, k.job_title AS "jobTitle", k.phone, k.mobile, k.email, k.is_primary AS "isPrimary", s.name AS site
       FROM contact k LEFT JOIN site s ON s.id = k.site_id WHERE k.partner_id = $1 ORDER BY k.is_primary DESC, lower(k.last_name), lower(k.first_name), k.id LIMIT 100`),
    sites: await rows(`SELECT id, name, street, postal_code AS "postalCode", city, phone, access_note AS "accessNote" FROM site WHERE partner_id = $1 ORDER BY is_primary DESC, lower(name), id LIMIT 50`),
    // Letzte Einsätze aller Kolleginnen und Kollegen: Was wurde hier gemacht?
    visits: await rows(
      `SELECT o.id, o.number, o.title, o.type, o.status, o.work_summary AS "workSummary", o.completed_at AS "completedAt", u.display_name AS "leadName"
       FROM service_order o LEFT JOIN app_user u ON u.id = o.lead_id WHERE o.partner_id = $1 AND o.status IN ('completed', 'closed') ORDER BY o.completed_at DESC NULLS LAST, o.id LIMIT 10`),
    orders: await rows(
      `SELECT o.id, o.number, o.title, o.type, o.status, o.due_on::text AS "dueOn", (SELECT min(a.starts_at) FROM appointment a WHERE a.order_id = o.id AND a.status = 'planned' AND a.ends_at > now()) AS "nextAt"
       FROM service_order o WHERE o.partner_id = $1 AND o.status NOT IN ('completed', 'closed', 'cancelled') ORDER BY o.priority, o.due_on NULLS LAST, o.created_at, o.id LIMIT 30`),
    ...(has("ticket.internal") ? { tickets: await rows(
      `SELECT t.id, t.number, t.title, t.status, t.priority, t.due_at AS "dueAt", u.display_name AS "assigneeName" FROM task t LEFT JOIN app_user u ON u.id = t.assignee_id
       WHERE t.partner_id = $1 AND t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled') ORDER BY t.priority, t.due_at NULLS LAST, t.created_at, t.id LIMIT 30`) } : {}),
    ...(has("ci.read") ? { devices: await rows(
      `SELECT i.id, i.number, i.name, i.type, i.serial_number AS "serialNumber", i.warranty_until::text AS "warrantyUntil", s.name AS site FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id
       WHERE i.partner_id = $1 AND i.status NOT IN ('lost', 'retired', 'disposed') ORDER BY i.managed DESC, lower(i.name), i.id LIMIT 200`) } : {}),
    ...(has("contract.read") ? {
      contracts: await rows(`SELECT k.id, k.number, k.title, k.effective_end::text AS "endsOn" FROM contract k WHERE k.partner_id = $1 AND k.status IN ('active', 'terminated') AND ${TODAY} BETWEEN k.start_date AND coalesce(k.effective_end, 'infinity') ORDER BY k.number LIMIT 20`),
      // Zeit in Minuten, Geld in Euro netto; frei ist, was weder verbraucht noch vorgemerkt ist
      accounts: (await rows(
        `SELECT a.id, k.title AS contract, a.name, a.unit, coalesce(sum(e.amount), 0)::numeric(14,2)::text AS balance, coalesce(sum(e.reserved), 0)::numeric(14,2)::text AS reserved, coalesce(a.grant_amount, a.planned_amount)::text AS frame
         FROM contract_account a JOIN contract k ON k.id = a.contract_id LEFT JOIN contract_entry e ON e.account_id = a.id
         WHERE k.partner_id = $1 AND k.status IN ('active', 'terminated') AND a.active AND a.valid_from <= ${TODAY} AND (a.valid_to IS NULL OR a.valid_to >= ${TODAY})
         GROUP BY k.id, a.id ORDER BY k.number, lower(a.name) LIMIT 20`)).map(({ balance, reserved, ...a }) => ({ ...a, free: subtract(balance as string, reserved as string) })),
    } : {}),
    // Vor Ort nur für die, die es auch sonst sehen dürfen
    ...(has("finance.read") ? { finance: (await rows(
      `SELECT coalesce(sum(open_amount), 0)::text AS open, coalesce(sum(open_amount) FILTER (WHERE due_on < ${TODAY} AND open_amount > 0), 0)::text AS overdue FROM open_item WHERE partner_id = $1 AND side = 'receivable'`))[0]! } : {}),
  };
}

export function customerRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/mobile/customers/:id", {
    config: { permission: "order.internal", feature: "mobile_app" },
    schema: {
      tags: ["mobile"], summary: "Kundenakte für unterwegs", params: idParams,
      description: "Ansprechpartner, Standorte, offene und letzte Einsätze; Tickets, Geräte, Kontingente und offene Posten nur mit dem jeweiligen Leserecht. Verlangt zusätzlich partner.read.",
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "partner.read");
    reply.header("cache-control", "private, no-store");
    return db.asPrincipal(p, (c) => customerFile(c, p, idOf(req)));
  });
}
