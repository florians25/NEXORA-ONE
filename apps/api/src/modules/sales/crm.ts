import type { FastifyInstance } from "fastify";
import { addDays, type Issue } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { Model, Row } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { loadPeriod } from "../period.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { today } from "./pricing.ts";

const rows = async (c: Client, sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;
export function requireInternal(p: Principal) { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); }

/** Legt einen Eintrag über denselben Weg wie die Oberfläche an: Rechte, Prüfungen, Nummernkreise. Läuft in der laufenden Transaktion. */
export async function createVia(service: ODataService, c: Client, p: Principal, set: string, body: Row): Promise<Row> {
  const res = await service.handle({ method: "POST", url: set, headers: {}, body }, p, "de", c);
  const data = JSON.parse(res.body!) as Row & { error?: { code: string; details?: { target: string; code: string }[] } };
  if (res.status !== 201) {
    const issues: Issue[] = data.error!.details?.map((d) => ({ field: d.target, code: d.code })) ?? [];
    throw issues.length ? validationError(issues) : new AppError(res.status, data.error!.code);
  }
  return data;
}

/** Kennzahlen des Vertriebs. Beträge nur mit sales.internal. */
export async function salesOverview(c: Client, p: Principal) {
  const internal = p.permissions.has("sales.internal"), day = today(), period = await loadPeriod(c, "pipeline");
  const money = (sql: string) => (internal ? sql : "NULL");
  const stages = await rows(c,
    `SELECT s.id, s.name, s.probability, s.kind, count(o.id)::int AS count, ${money("coalesce(sum(o.expected_value), 0)::numeric(16,2)::text")} AS value,
            ${money("coalesce(sum(round(o.expected_value * o.probability / 100, 2)), 0)::numeric(16,2)::text")} AS weighted
     FROM pipeline_stage s LEFT JOIN opportunity o ON o.stage_id = s.id AND o.closed_at IS NULL WHERE s.kind = 'open' GROUP BY s.id HAVING s.active OR count(o.id) > 0 ORDER BY s.position`);
  const [pipeline] = await rows(c,
    `SELECT count(*) FILTER (WHERE closed_at IS NULL)::int AS open, ${money("coalesce(sum(expected_value) FILTER (WHERE closed_at IS NULL), 0)::numeric(16,2)::text")} AS value,
            ${money("coalesce(sum(round(expected_value * o.probability / 100, 2)) FILTER (WHERE closed_at IS NULL), 0)::numeric(16,2)::text")} AS weighted,
            count(*) FILTER (WHERE closed_at IS NULL AND expected_on < $1::date)::int AS overdue,
            count(*) FILTER (WHERE (closed_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $2::date AND $3::date AND s.kind = 'won')::int AS won, count(*) FILTER (WHERE (closed_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $2::date AND $3::date AND s.kind = 'lost')::int AS lost
     FROM opportunity o JOIN pipeline_stage s ON s.id = o.stage_id`, [day, period.from, period.to]);
  const [quotes] = await rows(c,
    `SELECT count(*) FILTER (WHERE status = 'draft')::int AS drafts, count(*) FILTER (WHERE status = 'sent')::int AS waiting, ${money("coalesce(sum(net_total) FILTER (WHERE status = 'sent'), 0)::numeric(16,2)::text")} AS value,
            count(*) FILTER (WHERE status = 'sent' AND valid_until BETWEEN $1::date AND $2::date)::int AS expiring, count(*) FILTER (WHERE status = 'sent' AND follow_up_on <= $1::date)::int AS "followUp"
     FROM sales_document WHERE kind = 'quote'`, [day, addDays(day, 7)]);
  const [orders] = await rows(c, `SELECT count(*)::int AS open, ${money("coalesce(sum(net_total), 0)::numeric(16,2)::text")} AS value, count(*) FILTER (WHERE delivery_date < $1::date)::int AS overdue FROM sales_document WHERE kind = 'order' AND status = 'open'`, [day]);
  const [activities] = await rows(c,
    `SELECT count(*) FILTER (WHERE (due_at AT TIME ZONE 'Europe/Berlin')::date < $1::date)::int AS overdue, count(*) FILTER (WHERE (due_at AT TIME ZONE 'Europe/Berlin')::date = $1::date)::int AS today,
            count(*) FILTER (WHERE owner_id = current_actor() AND (due_at AT TIME ZONE 'Europe/Berlin')::date <= $1::date)::int AS mine FROM crm_activity WHERE done_at IS NULL AND due_at IS NOT NULL`, [day]);
  const [leads] = await rows(c, "SELECT count(*) FILTER (WHERE status = 'new')::int AS new, count(*) FILTER (WHERE status IN ('new', 'contacted', 'qualified'))::int AS open FROM sales_lead");
  const due = await rows(c,
    `SELECT a.id, a.kind, a.subject, a.due_at AS "dueAt", (a.due_at AT TIME ZONE 'Europe/Berlin')::date < $1::date AS overdue, a.partner_id AS "partnerId", a.lead_id AS "leadId", a.opportunity_id AS "opportunityId", a.document_id AS "documentId",
            coalesce(b.name, nullif(l.company, ''), l.last_name) AS partner, u.display_name AS owner
     FROM crm_activity a LEFT JOIN business_partner b ON b.id = a.partner_id LEFT JOIN sales_lead l ON l.id = a.lead_id LEFT JOIN agent u ON u.id = a.owner_id
     WHERE a.done_at IS NULL AND (a.due_at AT TIME ZONE 'Europe/Berlin')::date <= $2::date ORDER BY a.due_at, a.id LIMIT 8`, [day, addDays(day, 7)]);
  const waiting = await rows(c,
    `SELECT d.id, d.number || CASE WHEN d.revision > 1 THEN '-F' || d.revision ELSE '' END AS number, d.title, b.name AS partner, d.valid_until::text AS "validUntil", d.follow_up_on::text AS "followUpOn", d.sent_at AS "sentAt", d.net_total AS net,
            d.valid_until <= $1::date AS expiring FROM sales_document d JOIN business_partner b ON b.id = d.partner_id
     WHERE d.kind = 'quote' AND d.status = 'sent' ORDER BY least(d.follow_up_on, d.valid_until), d.sent_at LIMIT 8`, [addDays(day, 7)]);
  return { day, period, pipeline: { ...pipeline, stages }, quotes, orders, activities, leads, due, waiting };
}

export function crmRoutes(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);
  const read = { permission: "sales.read" }, write = { permission: "sales.write" };

  app.get("/api/v1/sales/overview", { config: read, schema: { tags: ["sales"], summary: "Kennzahlen: Pipeline, Wiedervorlagen, Angebote ohne Antwort, offene Aufträge; Beträge nur mit sales.internal" } }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    return db.asPrincipal(p, (c) => salesOverview(c, p));
  });

  app.post("/api/v1/sales/leads/:id/convert", {
    config: write,
    schema: {
      tags: ["sales"], summary: "Lead in Geschäftspartner und Verkaufschance übernehmen; verlangt If-Match", params: idParams,
      description: "Mit partnerId wird ein vorhandener Partner verwendet, sonst entsteht ein Interessent. Mögliche Dubletten liefert GET /api/v1/partners/duplicates.",
      body: {
        type: "object", additionalProperties: false,
        properties: {
          partnerId: uuid, createContact: { type: "boolean", description: "Ansprechpartner beim vorhandenen Partner ergänzen, sofern die E-Mail-Adresse dort noch fehlt" },
          opportunity: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", maxLength: 200 }, expectedValue: { type: "string", maxLength: 20 }, expectedOn: { type: ["string", "null"], format: "date" } } },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const body = (req.body ?? {}) as { partnerId?: string; createContact?: boolean; opportunity?: { title: string; expectedValue?: string; expectedOn?: string | null } };
    return db.asPrincipal(p, async (c) => {
      const lead = (await c.query("SELECT * FROM sales_lead WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!lead) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], lead.version);
      if (["converted", "lost"].includes(lead.status)) throw new AppError(409, "TRANSITION_INVALID");
      if (!body.partnerId && !p.permissions.has("partner.write")) throw new AppError(403, "FORBIDDEN");
      let partnerId = body.partnerId, contactId: string | null;
      const contact = lead.last_name && { FirstName: lead.first_name, LastName: lead.last_name, JobTitle: lead.job_title, Email: lead.email, Phone: lead.phone };
      if (!partnerId) {
        // Ohne Firma ist die Person selbst der Partner
        const company = Boolean(lead.company);
        const created = await createVia(service, c, p, "BusinessPartners", {
          Kind: company ? "company" : "person", ...(company ? { Name: lead.company } : { FirstName: lead.first_name, LastName: lead.last_name }), IsProspect: true, Email: lead.email, Phone: lead.phone, Website: lead.website,
          ...(lead.city ? { Sites: [{ Name: "Hauptstandort", City: lead.city, IsPrimary: true, IsBilling: true, IsDelivery: true }] } : {}), ...(company && contact ? { Contacts: [{ ...contact, IsPrimary: true }] } : {}),
        });
        partnerId = created.ID as string;
        contactId = (await c.query("SELECT id FROM contact WHERE partner_id = $1 LIMIT 1", [partnerId])).rows[0]?.id ?? null;
      } else {
        const partner = (await c.query("SELECT status FROM business_partner WHERE id = $1", [partnerId])).rows[0];
        if (!partner) throw new AppError(409, "REFERENCE_INVALID");
        contactId = lead.email ? (await c.query("SELECT id FROM contact WHERE partner_id = $1 AND lower(email) = lower($2) LIMIT 1", [partnerId, lead.email])).rows[0]?.id ?? null : null;
        if (!contactId && body.createContact && contact) contactId = (await createVia(service, c, p, "Contacts", { PartnerID: partnerId, ...contact })).ID as string;
      }
      const opportunityId = body.opportunity
        ? (await createVia(service, c, p, "Opportunities", {
          PartnerID: partnerId, ContactID: contactId, Title: body.opportunity.title, Description: lead.need, Source: lead.source, OwnerID: lead.owner_id ?? p.userId, ExpectedOn: body.opportunity.expectedOn ?? null,
          ...(p.permissions.has("sales.internal") ? { ExpectedValue: body.opportunity.expectedValue || lead.expected_value || "0" } : {}),
        })).ID as string : null;
      // Der bisherige Verlauf gehört ab jetzt auch in die Kundenakte
      await c.query("UPDATE crm_activity SET partner_id = $2, opportunity_id = $3 WHERE lead_id = $1", [lead.id, partnerId, opportunityId]);
      await c.query("UPDATE sales_lead SET status = 'converted', partner_id = $2, opportunity_id = $3, converted_at = now(), lost_reason = NULL WHERE id = $1", [lead.id, partnerId, opportunityId]);
      return { partnerId, contactId, opportunityId };
    });
  });

  app.get("/api/v1/partners/:id/communication", {
    config: { permission: "partner.read" },
    schema: { tags: ["sales"], summary: "Verlauf eines Geschäftspartners: Aktivitäten, Schriftverkehr und Angebote, neueste zuerst; Quellen je nach Leserecht", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    return db.asPrincipal(p, async (c) => {
      const id = idOf(req);
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const parts: string[] = [];
      if (p.permissions.has("sales.read")) parts.push(
        `SELECT 'activity' AS source, a.id, a.kind, coalesce(a.done_at, a.created_at) AS at, a.subject AS title, coalesce(nullif(a.result, ''), a.body) AS text, coalesce(u.display_name, a.created_by_name) AS person,
                CASE WHEN a.done_at IS NOT NULL THEN 'done' WHEN a.due_at IS NOT NULL THEN 'open' ELSE '' END AS state, a.document_id AS "documentId", a.opportunity_id AS "opportunityId", NULL::uuid AS "ticketId"
         FROM crm_activity a LEFT JOIN agent u ON u.id = a.owner_id WHERE a.partner_id = $1`,
        `SELECT 'document', d.id, d.kind, d.sent_at, d.number || CASE WHEN d.revision > 1 THEN '-F' || d.revision ELSE '' END || ' · ' || d.title, '', d.created_by_name, d.status, d.id, d.opportunity_id, NULL
         FROM sales_document d WHERE d.partner_id = $1 AND d.sent_at IS NOT NULL`);
      if (p.permissions.has("ticket.read")) parts.push(
        `SELECT 'message', m.id, 'ticket', m.created_at, t.number || ' · ' || t.title, left(m.body, 500), m.author_name, m.visibility, NULL, NULL, t.id FROM task_message m JOIN task t ON t.id = m.task_id
         WHERE m.partner_id = $1 AND m.visibility = 'public'`);
      if (p.permissions.has("partner.internal")) parts.push(
        `SELECT 'mail', m.id, 'outbound', m.created_at, m.subject, m.recipient, '', m.status, f.document_id, NULL, m.task_id FROM mail_outbound m LEFT JOIN sales_file f ON f.id = m.sales_file_id WHERE m.partner_id = $1 AND m.audience = 'customer'`);
      return { value: parts.length ? await rows(c, `SELECT * FROM (${parts.join(" UNION ALL ")}) x WHERE at IS NOT NULL ORDER BY at DESC, id LIMIT 200`, [id]) : [] };
    });
  });

  // Eine Phase mit Chancen lässt sich nur mit Ziel auflösen
  app.post("/api/v1/sales/stages/:id/move", {
    config: write, schema: { tags: ["sales"], summary: "Offene Chancen einer Phase in eine andere verschieben", params: idParams, body: { type: "object", additionalProperties: false, required: ["targetId"], properties: { targetId: uuid } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    return db.asPrincipal(p, async (c) => {
      const { targetId } = req.body as { targetId: string };
      const target = (await c.query("SELECT kind, active FROM pipeline_stage WHERE id = $1", [targetId])).rows[0];
      if (!target || target.kind !== "open" || !target.active || targetId === idOf(req)) throw new AppError(409, "REFERENCE_INVALID");
      return { moved: (await c.query("UPDATE opportunity SET stage_id = $2, stage_since = now() WHERE stage_id = $1 AND closed_at IS NULL", [idOf(req), targetId])).rowCount };
    });
  });
}
