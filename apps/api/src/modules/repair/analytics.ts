import type { FastifyInstance } from "fastify";
import { REPAIR_FLOW } from "@nexora/domain";
import type { Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { day } from "../rest.ts";
import { invalid } from "../supply/core.ts";

// Werkstatttafel und Auswertung. Der Zeitraum bezieht sich auf den Tag der Fertigstellung in Europe/Berlin.

export async function repairAnalyticsRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "repair.read" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });

  app.get("/api/v1/repairs/board", { config: read, schema: meta("Werkstatttafel: offene Reparaturen je Status, dringende zuerst", { querystring: { type: "object", additionalProperties: false, properties: { mine: { type: "string", enum: ["true", "false"] } } } }) }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const rows = (await c.query(
        `SELECT l.id, l.number, l.device_name AS device, l.partner_name AS "partnerName", l.status, l.priority, l.promised_on::text AS "promisedOn", l.assignee_name AS "assigneeName", l.overdue, l.parts_missing AS "partsMissing", l.billing, o.storage_place AS "storagePlace",
                (SELECT max(e.created_at) FROM repair_event e WHERE e.order_id = l.id AND e.kind = 'status') AS since
         FROM repair_list l JOIN repair_order o ON o.id = l.id WHERE l.status NOT IN ('handed_over', 'closed', 'cancelled') AND ($1::uuid IS NULL OR l.assignee_id = $1) ORDER BY l.overdue DESC, l.priority, l.promised_on NULLS LAST, l.created_at LIMIT 500`, [(req.query as { mine?: string }).mine === "true" ? p.userId : null])).rows;
      const columns = [...REPAIR_FLOW.filter((s) => !["handed_over", "closed"].includes(s))];
      columns.splice(columns.indexOf("in_repair") + 1, 0, "external");
      return { value: columns.map((status) => ({ status, items: rows.filter((r) => r.status === status) })), overdue: rows.filter((r) => r.overdue).length };
    });
  });

  app.get("/api/v1/repairs/analytics", {
    config: read, schema: meta("Auswertung: Durchlaufzeit, Erstbehebung, wiederkehrende Fehler, Garantiequote, Teile sowie Erlös, Kosten und Ergebnis mit Einzelnachweis", { querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: day, to: day } } }),
  }, async (req) => {
    const p = requirePrincipal(req), { from, to } = req.query as { from: string; to: string };
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (to < from) throw invalid("to");
    return db.asPrincipal(p, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [from, to])).rows;
      const DONE = `done AS (SELECT o.*, (o.finished_at AT TIME ZONE 'Europe/Berlin')::date AS day, extract(epoch FROM o.finished_at - o.received_at) / 86400 AS days FROM repair_order o WHERE o.finished_at IS NOT NULL AND (o.finished_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $1 AND $2)`;
      // Erstbehebung: repariert, nie wieder geöffnet und dasselbe Gerät nicht binnen 90 Tagen erneut da
      const [kpi] = await q(
        `WITH ${DONE} SELECT count(*)::int AS finished, round(avg(days)::numeric, 1)::text AS "averageDays", round((percentile_cont(0.5) WITHIN GROUP (ORDER BY days))::numeric, 1)::text AS "medianDays", count(*) FILTER (WHERE outcome = 'repaired')::int AS repaired, count(*) FILTER (WHERE billing = 'warranty')::int AS warranty,
           count(*) FILTER (WHERE promised_on IS NOT NULL)::int AS promised, count(*) FILTER (WHERE promised_on >= day)::int AS "onTime",
           count(*) FILTER (WHERE outcome = 'repaired' AND billing_generation = 0 AND NOT EXISTS (SELECT 1 FROM repair_order n WHERE n.ci_id = done.ci_id AND n.id <> done.id AND n.created_at > done.finished_at AND n.created_at < done.finished_at + interval '90 days' AND n.status <> 'cancelled'))::int AS "firstTime" FROM done`);
      const byFault = await q(`WITH ${DONE} SELECT f.id, coalesce(f.code, '') AS code, coalesce(f.name, '') AS name, count(*)::int AS count, round(avg(days)::numeric, 1)::text AS "averageDays" FROM done LEFT JOIN repair_fault_code f ON f.id = done.fault_code_id GROUP BY f.id, f.code, f.name ORDER BY count(*) DESC, f.code LIMIT 10`);
      const devices = await q(
        `SELECT o.ci_id AS id, i.name, b.name AS "partnerName", count(*)::int AS count, max(o.created_at) AS "lastAt" FROM repair_order o JOIN configuration_item i ON i.id = o.ci_id JOIN business_partner b ON b.id = o.partner_id
         WHERE o.status <> 'cancelled' AND (o.created_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $1::date - 365 AND $2 GROUP BY o.ci_id, i.name, b.name HAVING count(*) > 1 ORDER BY count(*) DESC, max(o.created_at) DESC LIMIT 10`);
      const parts = await q(`WITH ${DONE} SELECT s.product_id AS id, s.product_number AS number, s.name, sum(s.issued)::text AS quantity, count(DISTINCT s.order_id)::int AS repairs FROM done JOIN repair_part_state s ON s.order_id = done.id WHERE s.issued > 0 GROUP BY s.product_id, s.product_number, s.name ORDER BY sum(s.issued) DESC, s.name LIMIT 10`);
      const inside = p.permissions.has("sales.internal");
      // Ergebnis je Reparatur: Erlös aus dem Fakturavorrat, Kosten aus Teilen, Arbeit und Fremdleistung. Fehlt eine Kostenbasis, ist das Ergebnis unbekannt statt zu hoch.
      const rows = await q(
        `WITH ${DONE}, x AS (SELECT d.id, d.number, d.device_name AS device, d.partner_id, d.outcome, d.billing, d.fault_code_id, d.day, d.days,
             (SELECT coalesce(sum(b.net_amount), 0) FROM billable_item b WHERE b.reference_type = 'repair' AND b.reference_id = d.id AND b.status <> 'cancelled')::numeric(14,2) AS revenue,
             (SELECT CASE WHEN count(*) = count(l.cost_rate) THEN coalesce(sum(round(l.cost_rate * l.minutes / 60, 2)), 0) END FROM repair_labor l WHERE l.order_id = d.id) AS labor,
             (SELECT CASE WHEN count(*) = count(m.unit_cost) THEN coalesce(sum(round(CASE WHEN m.kind = 'issue_return' THEN -m.quantity ELSE m.quantity END * m.unit_cost, 2)), 0) END FROM stock_movement m WHERE m.document_type = 'repair' AND m.document_id = d.id AND m.kind IN ('issue_service', 'issue_warranty', 'issue_return')) AS parts,
             (SELECT coalesce(sum(g.cost_amount), 0) FROM repair_charge g WHERE g.order_id = d.id) + (SELECT coalesce(sum(r.cost_amount), 0) FROM repair_rma r WHERE r.order_id = d.id AND r.cost_bearer = 'own') AS charges FROM done d)
         SELECT x.id, x.number, x.device, b.name AS "partnerName", x.outcome, x.billing, x.fault_code_id AS "faultCodeId", x.day::text, round(x.days::numeric, 1)::text AS days${inside ? `, x.revenue::text, (x.labor + x.parts + x.charges)::numeric(14,2)::text AS cost, (x.revenue - x.labor - x.parts - x.charges)::numeric(14,2)::text AS result` : ""}
         FROM x JOIN business_partner b ON b.id = x.partner_id ORDER BY x.day DESC, x.number DESC LIMIT 1000`);
      const totals = inside ? (await c.query(
        `SELECT coalesce(sum(revenue), 0)::text AS revenue, coalesce(sum(cost), 0)::text AS cost, coalesce(sum(result), 0)::text AS result, count(*) FILTER (WHERE cost IS NULL)::int AS "withoutCost" FROM jsonb_to_recordset($1::jsonb) AS x(revenue numeric, cost numeric, result numeric)`, [JSON.stringify(rows)])).rows[0] : undefined;
      return { ...kpi, byFault, devices, parts, rows, ...(totals ? { totals } : {}) };
    });
  });
}
