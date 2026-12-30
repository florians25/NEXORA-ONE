import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { applySteps, knownErrors, lockOpen, TICKET_REF } from "../itsm/tickets.ts";
import { create, createWalkIn, CUSTOMER_BODY, phoneKey, type NewCustomer } from "../repair/intake.ts";
import { idOf, idParams, instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { syncClocks } from "../sla.ts";
import { invalid } from "../supply/core.ts";
import { recordTime } from "../time.ts";
import { addFollowUp, closeFollowUp, FOLLOW_UP_BODY, FOLLOW_UPS, nullableId } from "./follow-ups.ts";

const line = (max: number) => ({ type: "string", maxLength: max }) as const;
const object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties }) as const;
const level = { type: "integer", minimum: 1, maximum: 3 } as const;
const OPEN = "t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')";
/** Meldungen anderer Kunden in diesem Zeitraum können auf eine gemeinsame Ursache hinweisen */
const NEARBY = "24 hours";

const CALL_BODY = object({
  id: { ...uuid, description: "vom Aufrufer erzeugt; eine Wiederholung liefert das erste Ergebnis" }, direction: { type: "string", enum: ["in", "out"] },
  startedAt: instant, endedAt: instant, callerNumber: line(50), callerName: line(200), note: line(10_000),
  partnerId: uuid, customer: CUSTOMER_BODY, contactId: uuid,
  contact: object({ firstName: line(100), lastName: { type: "string", minLength: 1, maxLength: 100 }, email: line(254) }, ["lastName"]),
  saveNumber: { type: "boolean", description: "Rufnummer beim Ansprechpartner ergänzen, wenn dort noch Platz ist" },
  ticket: object({ type: { type: "string", enum: ["incident", "request", "material"] }, title: { type: "string", minLength: 1, maxLength: 200 }, description: line(10_000), impact: level, urgency: level, categoryId: nullableId, queueId: nullableId, assigneeId: nullableId, siteId: nullableId, templateId: nullableId, ciIds: { type: "array", maxItems: 20, uniqueItems: true, items: uuid } }, ["type", "title"]),
  taskId: { ...uuid, description: "vorhandenes Ticket statt eines neuen" }, resume: { type: "boolean", description: "Wartet das Ticket, geht es wieder in Bearbeitung" },
  resolution: { type: "string", maxLength: 10_000, description: "am Telefon gelöst; schließt die Bearbeitung ab" },
  followUp: object(FOLLOW_UP_BODY, ["subject", "dueAt"]), closeFollowUpId: { ...uuid, description: "Rückruf, der mit diesem Gespräch erledigt ist" },
  time: object({ activityTypeId: uuid, billable: { type: "boolean" } }, ["activityTypeId"]),
}, ["id", "direction", "startedAt", "endedAt"]);
interface CallInput {
  id: string; direction: "in" | "out"; startedAt: string; endedAt: string; callerNumber?: string; callerName?: string; note?: string; partnerId?: string; customer?: NewCustomer; contactId?: string;
  contact?: { firstName?: string; lastName: string; email?: string }; saveNumber?: boolean; taskId?: string; resume?: boolean; resolution?: string; closeFollowUpId?: string;
  ticket?: { type: string; title: string; description?: string; impact?: number; urgency?: number; categoryId?: string | null; queueId?: string | null; assigneeId?: string | null; siteId?: string | null; templateId?: string | null; ciIds?: string[] };
  followUp?: { subject: string; phone?: string; person?: string; dueAt: string; assigneeId?: string | null }; time?: { activityTypeId: string; billable?: boolean };
}

const CALLS = `SELECT x.id, x.direction, x.outcome, x.caller_number AS "callerNumber", x.caller_name AS "callerName", x.note, x.started_at AS "startedAt", x.ended_at AS "endedAt", extract(epoch FROM x.ended_at - x.started_at)::int AS seconds, x.user_name AS "userName",
    x.partner_id AS "partnerId", b.name AS "partnerName", x.contact_id AS "contactId", nullif(trim(k.first_name || ' ' || k.last_name), '') AS "contactName", x.task_id AS "taskId", t.number AS "taskNumber", t.title AS "taskTitle"
  FROM service_call x LEFT JOIN business_partner b ON b.id = x.partner_id LEFT JOIN contact k ON k.id = x.contact_id LEFT JOIN task t ON t.id = x.task_id`;
const CONTACT = `json_build_object('id', k.id, 'name', trim(k.first_name || ' ' || k.last_name), 'phone', k.phone, 'mobile', k.mobile, 'email', k.email, 'jobTitle', k.job_title, 'isPrimary', k.is_primary, 'siteId', k.site_id)`;

const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
const may = (p: Principal, permission: string) => p.permissions.has(permission);

/** Wer am Telefon ist: über die Nummer eindeutig, sonst über Name, Kundennummer oder E-Mail-Adresse. */
export async function findCallers(c: Client, q: string) {
  const text = q.trim().toLowerCase(), digits = /^[+\d\s()/.-]+$/.test(q) ? phoneKey(q) : "";
  if (text.length < 2) return [];
  const like = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
  return (await c.query(
    `SELECT b.id AS "partnerId", b.number, b.name, b.phone, b.walk_in AS "walkIn", b.status, CASE WHEN k.id IS NOT NULL THEN ${CONTACT} END AS contact, m.by
     FROM (
       SELECT id AS partner_id, NULL::uuid AS contact_id, 'phone' AS by FROM business_partner WHERE length($2) > 4 AND phone <> '' AND phone_key(phone) = $2
       UNION ALL SELECT partner_id, id, 'phone' FROM contact WHERE length($2) > 4 AND ((phone <> '' AND phone_key(phone) = $2) OR (mobile <> '' AND phone_key(mobile) = $2))
       UNION ALL SELECT id, NULL, 'name' FROM business_partner WHERE $2 = '' AND (name ILIKE $3 OR lower(email) = $1)
       UNION ALL SELECT id, NULL, 'number' FROM business_partner WHERE lower(number) = $1 OR lower(customer_number) = $1
       UNION ALL SELECT partner_id, id, 'name' FROM contact WHERE $2 = '' AND (trim(first_name || ' ' || last_name) ILIKE $3 OR lower(email) = $1)
     ) m JOIN business_partner b ON b.id = m.partner_id LEFT JOIN contact k ON k.id = m.contact_id
     WHERE b.merged_into_id IS NULL AND b.status <> 'archived' AND (b.is_customer OR b.is_prospect)
     ORDER BY m.by <> 'phone', lower(b.name), k.id IS NULL, lower(k.last_name) LIMIT 25`, [text, digits, like])).rows;
}

/** Alles, was während des Gesprächs zählt; Bereiche nur mit dem jeweiligen Leserecht. */
async function loadContext(c: Client, p: Principal, id: string) {
  const rows = async (sql: string) => (await c.query(sql, [id])).rows;
  const partner = (await rows(
    `SELECT b.id, b.number, b.customer_number AS "customerNumber", b.name, b.phone, b.email, b.status, b.walk_in AS "walkIn"${may(p, "partner.internal") ? `, b.internal_note AS "internalNote"` : ""} FROM business_partner b WHERE b.id = $1`))[0];
  if (!partner) throw new AppError(404, "NOT_FOUND");
  const today = "(now() AT TIME ZONE 'Europe/Berlin')::date";
  return {
    partner,
    contacts: (await rows(`SELECT ${CONTACT} AS x FROM contact k WHERE k.partner_id = $1 ORDER BY k.is_primary DESC, k.last_name, k.first_name LIMIT 200`)).map((r) => r.x),
    sites: await rows(`SELECT s.id, s.name, s.street, s.postal_code AS "postalCode", s.city, s.access_note AS "accessNote", s.is_primary AS "isPrimary" FROM site s WHERE s.partner_id = $1 ORDER BY s.is_primary DESC, s.name LIMIT 100`),
    sla: (await rows(`SELECT coalesce(v.name, d.name) AS name, coalesce(v.response_minutes, d.response_minutes) AS response, coalesce(v.resolution_minutes, d.resolution_minutes) AS resolution
      FROM business_partner b LEFT JOIN LATERAL (SELECT k.sla_policy_id AS id FROM contract k WHERE k.partner_id = b.id AND k.sla_policy_id IS NOT NULL AND NOT k.devices_only AND k.status IN ('active', 'terminated') AND ${today} BETWEEN k.start_date AND coalesce(k.effective_end, 'infinity') ORDER BY k.number LIMIT 1) k ON true
      LEFT JOIN sla_policy v ON v.id = coalesce(k.id, b.sla_policy_id) LEFT JOIN sla_policy d ON d.is_default WHERE b.id = $1`))[0] ?? null,
    contracts: may(p, "contract.read") ? await rows(`SELECT k.id, k.number, k.title, k.status, k.effective_end::text AS "endsOn" FROM contract k WHERE k.partner_id = $1 AND k.status IN ('active', 'paused', 'terminated') AND coalesce(k.effective_end, 'infinity') >= ${today} ORDER BY k.number LIMIT 20`) : null,
    open: (await rows(`SELECT ${TICKET_REF("t")}::jsonb || jsonb_build_object('contactId', t.contact_id, 'dueAt', t.due_at) AS r FROM task t WHERE t.partner_id = $1 AND ${OPEN} ORDER BY t.priority, t.updated_at DESC LIMIT 20`)).map((r) => r.r),
    recent: (await rows(`SELECT ${TICKET_REF("t")}::jsonb || jsonb_build_object('resolution', t.resolution, 'resolvedAt', t.resolved_at) AS r FROM task t WHERE t.partner_id = $1 AND t.status IN ('resolved', 'closed') ORDER BY t.resolved_at DESC NULLS LAST LIMIT 5`)).map((r) => r.r),
    devices: may(p, "ci.read") ? await rows(`SELECT i.id, i.number, i.name, i.type, i.status, i.managed, i.serial_number AS serial, i.contact_id AS "contactId", i.site_id AS "siteId" FROM configuration_item i WHERE i.partner_id = $1 AND i.status NOT IN ('lost', 'retired', 'disposed') ORDER BY i.managed DESC, i.criticality, lower(i.name) LIMIT 300`) : null,
    repairs: may(p, "repair.read") ? await rows(`SELECT o.id, o.number, o.device_name AS "deviceName", o.status, o.promised_on::text AS "promisedOn" FROM repair_order o WHERE o.partner_id = $1 AND o.status NOT IN ('handed_over', 'closed', 'cancelled') ORDER BY o.created_at DESC LIMIT 10`) : null,
    followUps: await rows(`${FOLLOW_UPS} WHERE f.partner_id = $1 AND f.status = 'open' ORDER BY f.due_at LIMIT 20`),
    calls: await rows(`${CALLS} WHERE x.partner_id = $1 ORDER BY x.started_at DESC LIMIT 8`),
    // Was der Kunde auf seiner Statusseite sieht oder was ihn als Großstörung betrifft
    disruptions: await rows(
      `SELECT 'major' AS kind, m.id, m.number, m.title, m.status FROM major_incident m WHERE m.status NOT IN ('resolved', 'closed') AND EXISTS (SELECT 1 FROM itsm_link l LEFT JOIN task t ON t.id = l.task_id LEFT JOIN configuration_item i ON i.id = l.ci_id WHERE l.major_id = m.id AND $1 IN (t.partner_id, i.partner_id))
       UNION ALL SELECT 'status', e.id, '', e.title, e.state FROM status_event e WHERE e.published AND e.state NOT IN ('resolved', 'completed', 'cancelled') AND (e.general OR EXISTS (SELECT 1 FROM status_event_scope s LEFT JOIN status_component q ON q.id = s.component_id WHERE s.event_id = e.id AND $1 IN (s.partner_id, q.partner_id)))
       ORDER BY 1, 4 LIMIT 10`),
  };
}

/** Ähnliches beim Kunden und zeitnah bei anderen; dazu bekannte Fehler mit Umgehung. */
async function findSimilar(c: Client, p: Principal, q: { title: string; partnerId?: string; categoryId?: string }) {
  const words = [...new Set(q.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3))].slice(0, 20);
  const none = { own: [], others: [], majors: [], knownErrors: [] };
  if (!words.length) return none;
  const query = words.map((w) => `'${w}':*`).join(" | "), match = "to_tsvector('german', t.title || ' ' || t.description) @@ to_tsquery('german', $1)";
  const list = async (sql: string, values: unknown[]) => (await c.query(`SELECT ${TICKET_REF("t")}::jsonb || jsonb_build_object('createdAt', t.created_at) AS r FROM task t WHERE ${sql}`, values)).rows.map((r) => r.r);
  return {
    own: q.partnerId ? await list(`t.partner_id = $2 AND ${OPEN} AND ${match} ORDER BY t.created_at DESC LIMIT 5`, [query, q.partnerId]) : [],
    others: await list(`t.partner_id IS DISTINCT FROM $2::uuid AND ${OPEN} AND t.type = 'incident' AND t.created_at > now() - interval '${NEARBY}' AND (${match} OR t.category_id = $3) ORDER BY t.created_at DESC LIMIT 10`, [query, q.partnerId ?? null, q.categoryId ?? null]),
    majors: (await c.query(`SELECT m.id, m.number, m.title, m.status FROM major_incident m WHERE m.status NOT IN ('resolved', 'closed') AND to_tsvector('german', m.title) @@ to_tsquery('german', $1) LIMIT 5`, [query])).rows,
    knownErrors: may(p, "problem.read") ? await knownErrors(c, q.title, 5) : [],
  };
}

async function recordCall(odata: ODataService, c: Client, p: Principal, b: CallInput) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('call' || $1::uuid, 0))", [b.id]);
  const known = (await c.query(`SELECT x.outcome, x.partner_id AS "partnerId", x.task_id AS "taskId", t.number AS "taskNumber" FROM service_call x LEFT JOIN task t ON t.id = x.task_id WHERE x.id = $1`, [b.id])).rows[0];
  if (known) return { id: b.id, ...known, replayed: true };

  const start = Date.parse(b.startedAt), end = Date.parse(b.endedAt), number = b.callerNumber?.trim() ?? "", note = b.note?.trim() ?? "", resolution = b.resolution?.trim() ?? "";
  if (end < start || end - start > 12 * 3_600_000 || end > Date.now() + 5 * 60_000 || start < Date.now() - 31 * 86_400_000) throw invalid("endedAt", "INVALID_TIME");
  if (b.ticket && b.taskId) throw invalid("taskId", "INVALID_VALUE");
  if (b.partnerId && b.customer) throw invalid("partnerId", "INVALID_VALUE");
  if (resolution && !b.ticket && !b.taskId) throw invalid("resolution", "INVALID_VALUE");
  if (!b.ticket && !b.taskId && !b.followUp && !note) throw invalid("note", "REQUIRED");
  // Eingangsweg der Tickets dieser Transaktion
  await c.query("SELECT set_config('app.channel', 'phone', true)");

  let partnerId = b.partnerId ?? null, contactId = b.contactId ?? null, siteId = b.ticket?.siteId ?? null;
  if (b.customer) {
    const made = await createWalkIn(odata, c, p, { phone: number, ...b.customer });
    partnerId = made.partnerId; contactId = made.contactId; siteId ??= made.siteId;
  }
  const task = b.taskId ? await lockOpen(c, b.taskId) : null;
  if (task) {
    if (partnerId && partnerId !== task.partner_id) throw invalid("taskId", "REFERENCE_INVALID");
    partnerId = task.partner_id;
  }
  if (b.ticket && !partnerId) throw invalid("partnerId", "REQUIRED");
  if (partnerId && !b.customer) {
    if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1", [partnerId])).rowCount) throw invalid("partnerId", "REFERENCE_INVALID");
    if (contactId && !(await c.query("SELECT 1 FROM contact WHERE id = $1 AND partner_id = $2", [contactId, partnerId])).rowCount) throw invalid("contactId", "REFERENCE_INVALID");
    if (b.contact || b.saveNumber) {
      if (!may(p, "partner.walkin") && !may(p, "partner.write")) throw new AppError(403, "FORBIDDEN");
      const own: Principal = { ...p, permissions: new Set([...p.permissions, "partner.read", "partner.write"]) };
      if (b.contact) contactId = await create(odata, c, own, "Contacts", { PartnerID: partnerId, FirstName: b.contact.firstName ?? "", LastName: b.contact.lastName, Email: b.contact.email ?? "", Phone: b.saveNumber === false ? "" : number }, "contact.");
      else if (contactId && number) await c.query(
        `UPDATE contact SET phone = CASE WHEN phone = '' THEN $2 ELSE phone END, mobile = CASE WHEN phone <> '' AND mobile = '' THEN $2 ELSE mobile END
         WHERE id = $1 AND (phone = '' OR mobile = '') AND phone_key($2) NOT IN (phone_key(phone), phone_key(mobile))`, [contactId, number]);
    }
  }

  let taskId: string | null = task?.id ?? null;
  if (b.ticket) {
    const t = b.ticket, template = t.templateId ? (await c.query("SELECT step_template_id FROM ticket_template WHERE id = $1 AND active", [t.templateId])).rows[0] : null;
    if (t.templateId && !template) throw invalid("ticket.templateId", "REFERENCE_INVALID");
    if (t.assigneeId && !may(p, "ticket.write")) throw new AppError(403, "FORBIDDEN");
    taskId = await create(odata, c, p, "Tickets", {
      Type: t.type, PartnerID: partnerId, SiteID: siteId, ContactID: contactId, Title: t.title.trim(), Description: t.description?.trim() || note || t.title.trim(), Impact: t.impact ?? 3, Urgency: t.urgency ?? 3,
      CategoryID: t.categoryId ?? null, ...(t.queueId ? { QueueID: t.queueId } : {}), ...(t.assigneeId ? { AssigneeID: t.assigneeId } : {}),
    }, "ticket.");
    if (t.ciIds?.length) {
      const linked = await c.query("INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id) SELECT tenant_id, partner_id, $2, id FROM configuration_item WHERE partner_id = $1 AND id = ANY($3)", [partnerId, taskId, t.ciIds]);
      if (linked.rowCount !== t.ciIds.length) throw invalid("ticket.ciIds", "REFERENCE_INVALID");
    }
    if (template?.step_template_id && (await c.query("SELECT 1 FROM step_template WHERE id = $1 AND active", [template.step_template_id])).rowCount) await applySteps(c, p, { id: taskId, partner_id: partnerId! }, template.step_template_id);
    // Mit dem Kunden ist gesprochen: Die Reaktionsfrist ist erfüllt. Geräte können zugleich die Vereinbarung ändern.
    await c.query("SELECT 1 FROM task WHERE id = $1 FOR UPDATE", [taskId]);
    await syncClocks(c, taskId, true);
  } else if (task) {
    const who = b.callerName?.trim() || number;
    if (note) await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [p.tenantId, partnerId, taskId, `${b.direction === "in" ? "Anruf" : "Rückruf"}${who ? ` (${who})` : ""}: ${note}`.slice(0, 10_000)]);
    if (b.resume && task.status === "waiting" && !resolution) await changeTicketStatus(c, p, task.id, "*", { status: "in_progress" });
  }
  if (resolution) {
    const status = (await c.query("SELECT status FROM task WHERE id = $1", [taskId])).rows[0].status as string;
    if (status !== "in_progress") await changeTicketStatus(c, p, taskId!, "*", { status: "in_progress" });
    await changeTicketStatus(c, p, taskId!, "*", { status: "resolved", resolution });
  }
  if (b.closeFollowUpId) {
    const closed = await closeFollowUp(c, p, b.closeFollowUpId, "done", note);
    if (!closed.rowCount) throw new AppError(409, "FOLLOW_UP_CLOSED");
  }
  const followUpId = b.followUp ? await addFollowUp(c, p, { kind: "callback", phone: number, person: b.callerName ?? "", ...b.followUp, partnerId, contactId, taskId }) : null;
  const outcome = resolution ? "solved" : b.ticket ? "ticket" : task ? "note" : b.followUp ? "follow_up" : "info";
  await c.query(
    `INSERT INTO service_call (id, tenant_id, partner_id, contact_id, task_id, direction, outcome, caller_number, caller_name, note, started_at, ended_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [b.id, p.tenantId, partnerId, contactId, taskId, b.direction, outcome, number, b.callerName?.trim() ?? "", note, new Date(start), new Date(end)]);
  if (b.time) {
    if (!may(p, "time.track")) throw new AppError(403, "FORBIDDEN");
    if (!taskId) throw invalid("time", "INVALID_VALUE");
    if (end - start < 1000) throw validationError([{ field: "endedAt", code: "INVALID_TIME" }]);
    await recordTime(c, p, { taskId, activityTypeId: b.time.activityTypeId, description: b.ticket?.title ?? "Telefonat", ...(b.time.billable === undefined ? {} : { billable: b.time.billable }) }, [{ kind: "work", startedAt: new Date(start), endedAt: new Date(end) }]);
  }
  const ticket = taskId ? (await c.query("SELECT number FROM task WHERE id = $1", [taskId])).rows[0] : null;
  return { id: b.id, outcome, partnerId, taskId, taskNumber: ticket?.number ?? null, followUpId, replayed: false };
}

export function callRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  const read = { permission: "ticket.internal" }, write = { permission: "ticket.create" }, tags = ["desk"];

  app.get("/api/v1/desk/callers", {
    config: { permission: "partner.read" }, schema: { tags, summary: "Anrufer finden: Rufnummer, Name, Kundennummer oder E-Mail-Adresse", querystring: object({ q: { type: "string", minLength: 1, maxLength: 200 } }, ["q"]) },
  }, async (req) => ({ value: await db.asPrincipal(internal(requirePrincipal(req)), (c) => findCallers(c, (req.query as { q: string }).q)) }));

  app.get("/api/v1/desk/partners/:id", {
    config: read, schema: { tags, summary: "Kundenlage für das Gespräch: Ansprechpartner, Vereinbarung, offene Vorgänge, Geräte, Störungen, letzte Anrufe", params: idParams },
  }, async (req) => {
    const p = internal(requirePrincipal(req));
    if (!may(p, "partner.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, (c) => loadContext(c, p, idOf(req)));
  });

  app.get("/api/v1/desk/similar", {
    config: read, schema: { tags, summary: "Ähnliche offene Tickets des Kunden, Häufung bei anderen Kunden in 24 Stunden, laufende Großstörungen und bekannte Fehler", querystring: object({ title: { type: "string", minLength: 1, maxLength: 200 }, partnerId: uuid, categoryId: uuid }, ["title"]) },
  }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, (c) => findSimilar(c, p, req.query as { title: string }));
  });

  app.post("/api/v1/desk/calls", {
    config: write, schema: { tags, summary: "Gespräch abschließen: Kunde, Ticket, Lösung, Rückruf und Zeit in einem Schritt", body: CALL_BODY },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req));
    const result = await db.asPrincipal(p, (c) => recordCall(odata, c, p, req.body as CallInput));
    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  app.get("/api/v1/desk/calls", {
    config: read, schema: { tags, summary: "Anrufe, neueste zuerst; höchstens 200", querystring: object({ partnerId: uuid, taskId: uuid, mine: { type: "string", enum: ["true", "false"] }, q: { type: "string", maxLength: 200 } }) },
  }, async (req) => {
    const q = req.query as { partnerId?: string; taskId?: string; mine?: string; q?: string };
    return db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      const rows = (await c.query(
        `${CALLS} WHERE ($1::uuid IS NULL OR x.partner_id = $1) AND ($2::uuid IS NULL OR x.task_id = $2) AND (NOT $3 OR x.user_id = current_actor())
           AND ($4 = '' OR b.name ILIKE $5 OR x.caller_name ILIKE $5 OR x.note ILIKE $5 OR (length(phone_key($4)) > 4 AND phone_key(x.caller_number) = phone_key($4))) ORDER BY x.started_at DESC, x.id LIMIT 201`,
        [q.partnerId ?? null, q.taskId ?? null, q.mine === "true", q.q?.trim() ?? "", `%${(q.q ?? "").trim().replace(/[\\%_]/g, "\\$&")}%`])).rows;
      return { value: rows.slice(0, 200), truncated: rows.length > 200 };
    });
  });

  app.get("/api/v1/desk/summary", { config: read, schema: { tags, summary: "Heute am Telefon: Anrufe, am Telefon gelöst, mittlere Dauer, fällige Rückrufe. Nur Summen, keine Auswertung je Person" } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), async (c) => (await c.query(
      `WITH day AS (SELECT date_trunc('day', now() AT TIME ZONE time_zone) AT TIME ZONE time_zone AS start FROM tenant WHERE id = current_tenant()),
            x AS (SELECT s.* FROM service_call s, day WHERE s.started_at >= day.start)
       SELECT (SELECT count(*)::int FROM x WHERE outcome <> 'missed') AS calls, (SELECT count(*)::int FROM x WHERE outcome = 'solved') AS solved, (SELECT count(*)::int FROM x WHERE outcome IN ('ticket', 'solved')) AS cases,
              (SELECT coalesce(avg(extract(epoch FROM ended_at - started_at)), 0)::int FROM x WHERE outcome <> 'missed') AS "averageSeconds",
              (SELECT count(*)::int FROM follow_up WHERE status = 'open') AS "openFollowUps", (SELECT count(*)::int FROM follow_up WHERE status = 'open' AND due_at < now()) AS "overdueFollowUps"`)).rows[0]));

  // ── Weitere Funktionen am Ticket ──
  app.get("/api/v1/tickets/:id/desk", { config: read, schema: { tags: ["tickets"], summary: "Anrufe, Rückrufe und Beobachter eines Tickets", params: idParams } }, async (req) => {
    const id = idOf(req);
    return db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      return {
        calls: (await c.query(`${CALLS} WHERE x.task_id = $1 ORDER BY x.started_at DESC LIMIT 100`, [id])).rows, followUps: (await c.query(`${FOLLOW_UPS} WHERE f.task_id = $1 ORDER BY f.status <> 'open', f.due_at LIMIT 100`, [id])).rows,
        watchers: (await c.query(`SELECT w.user_id AS id, a.display_name AS name, w.user_id = current_actor() AS me FROM task_watcher w JOIN agent a ON a.id = w.user_id WHERE w.task_id = $1 ORDER BY lower(a.display_name)`, [id])).rows,
      };
    });
  });

  app.put("/api/v1/tickets/:id/watchers", {
    config: read, schema: { tags: ["tickets"], summary: "Beobachter ergänzen und entfernen; sich selbst mit Leserecht, andere mit ticket.write", params: idParams, body: object({ add: { type: "array", maxItems: 50, uniqueItems: true, items: uuid }, remove: { type: "array", maxItems: 50, uniqueItems: true, items: uuid } }) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), id = idOf(req), { add = [], remove = [] } = req.body as { add?: string[]; remove?: string[] };
    if (!may(p, "ticket.write") && [...add, ...remove].some((x) => x !== p.userId)) throw new AppError(403, "FORBIDDEN");
    await db.asPrincipal(p, async (c) => {
      const task = (await c.query("SELECT partner_id FROM task WHERE id = $1", [id])).rows[0];
      if (!task) throw new AppError(404, "NOT_FOUND");
      if (add.length && (await c.query("SELECT count(*)::int AS n FROM agent WHERE id = ANY($1) AND active", [add])).rows[0].n !== add.length) throw invalid("add", "REFERENCE_INVALID");
      await c.query("INSERT INTO task_watcher (tenant_id, partner_id, task_id, user_id) SELECT $1,$2,$3, x FROM unnest($4::uuid[]) x ON CONFLICT (tenant_id, task_id, user_id) DO NOTHING", [p.tenantId, task.partner_id, id, add]);
      await c.query("DELETE FROM task_watcher WHERE task_id = $1 AND user_id = ANY($2)", [id, remove]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/copy", {
    config: write, schema: { tags: ["tickets"], summary: "Ticket als Vorlage für ein neues: Kunde, Einstufung, Geräte, Tags und Checkliste; ohne Verlauf", params: idParams, body: object({ title: { type: "string", minLength: 1, maxLength: 200 }, related: { type: "boolean", description: "beide als verwandt verknüpfen" } }) },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = (req.body ?? {}) as { title?: string; related?: boolean };
    if (!may(p, "ticket.internal") || (b.related && !may(p, "ticket.write"))) throw new AppError(403, "FORBIDDEN");
    const id = await db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT * FROM task WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      const copy = await create(odata, c, p, "Tickets", { Type: t.type, PartnerID: t.partner_id, SiteID: t.site_id, ContactID: t.contact_id, CategoryID: t.category_id, Title: b.title?.trim() || t.title, Description: t.description, Impact: t.impact, Urgency: t.urgency, ...(t.queue_id ? { QueueID: t.queue_id } : {}) }, "");
      await c.query("INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id) SELECT l.tenant_id, l.partner_id, $2, l.ci_id FROM task_ci l JOIN configuration_item i ON i.id = l.ci_id WHERE l.task_id = $1 AND i.status NOT IN ('lost', 'retired', 'disposed')", [t.id, copy]);
      await c.query("INSERT INTO task_step (tenant_id, partner_id, task_id, title, position) SELECT tenant_id, partner_id, $2, title, position FROM task_step WHERE task_id = $1 ORDER BY position, created_at", [t.id, copy]);
      await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) SELECT tenant_id, partner_id, $2, tag_id FROM task_tag WHERE task_id = $1 ON CONFLICT DO NOTHING", [t.id, copy]);
      if (b.related) await c.query("INSERT INTO task_relation (tenant_id, task_id, other_id) VALUES ($1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid))", [p.tenantId, t.id, copy]);
      await c.query("SELECT 1 FROM task WHERE id = $1 FOR UPDATE", [copy]);
      await syncClocks(c, copy);
      return copy;
    });
    return reply.code(201).send({ id });
  });
}
