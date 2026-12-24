import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ACCEPTANCE_RESULTS, addDays, PROJECT_BILLING_TYPES, PROJECT_STATUSES, projectTransitions, riskLevel, type ProjectStatus } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { approveAllocation, draftAllocation } from "../contracts/costs.ts";
import { resettleTimes } from "../contracts/settle.ts";
import { internalPrincipal, userName } from "../contracts/store.ts";
import { linkDocuments } from "../erp.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { loadTenant } from "../scheduling.ts";
import { addRate, billRate, lockRate, withdrawRate, type RateInput } from "./billing.ts";
import { projectBudget } from "./budget.ts";
import { renderProjectReport } from "./pdf.ts";
import { planRoutes } from "./plan.ts";
import { portalProjectRoutes } from "./portal.ts";
import { workload } from "./resources.ts";
import { changeStatus, CLOSED, createProject, lockProject, recordAcceptance, setTimeItem, todayOf, type AcceptanceInput, type ProjectInput, type ProjectRow, workdays } from "./store.ts";

const tags = ["projects"];
const optionalId = { ...uuid, type: ["string", "null"] } as const, optionalDay = { ...day, type: ["string", "null"] } as const;
const money = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$", description: "Dezimalzahl als Zeichenkette" } as const, percent = { type: "string", pattern: "^\\d{1,3}(\\.\\d{1,2})?$" } as const;
const etag = (alias: string) => `'W/"' || ${alias}.version || '"' AS etag`;
const need = (p: Principal, ...permissions: string[]) => { if (permissions.some((x) => !p.permissions.has(x))) throw new AppError(403, "FORBIDDEN"); };

async function overview(c: Client, p: Principal, id: string) {
  const j = (await c.query(
    `SELECT j.id, ${etag("j")}, j.status, j.billing_type AS "billingType", j.template, j.partner_id AS "partnerId", j.source_document_id AS "sourceId", j.time_item_id AS "timeItemId", s.number AS "sourceNumber", s.kind AS "sourceKind", t.name AS "timeItemName", z.name AS "costCenter",
            j.acceptance_required AS "acceptanceRequired", greatest(0, j.planned_end - j.due_date) AS "delayDays", j.due_date::text AS "dueDate", j.progress
     FROM project j LEFT JOIN sales_document s ON s.id = j.source_document_id LEFT JOIN sales_item t ON t.id = j.time_item_id LEFT JOIN cost_center z ON z.id = j.cost_center_id WHERE j.id = $1`, [id])).rows[0];
  if (!j) throw new AppError(404, "NOT_FOUND");
  const list = async (sql: string) => (await c.query(sql, [id])).rows;
  const sales = p.permissions.has("sales.read");
  return {
    ...j, sourceNumber: sales ? j.sourceNumber : null, transitions: j.template ? [] : projectTransitions(j.status as ProjectStatus),
    counts: (await list(
      `SELECT count(*) FILTER (WHERE kind = 'task' AND status NOT IN ('done', 'cancelled'))::int AS "openTasks", count(*) FILTER (WHERE kind = 'task' AND status NOT IN ('done', 'cancelled') AND end_date < current_date)::int AS overdue,
              count(*) FILTER (WHERE kind = 'milestone' AND status = 'done')::int AS "milestonesDone", count(*) FILTER (WHERE kind = 'milestone' AND status <> 'cancelled')::int AS milestones, count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
              coalesce(sum(effort_minutes) FILTER (WHERE status <> 'cancelled'), 0)::int AS "plannedMinutes",
              (SELECT count(*)::int FROM project_risk WHERE project_id = $1 AND status = 'open' AND kind = 'risk') AS "openRisks", (SELECT coalesce(max(score), 0) FROM project_risk WHERE project_id = $1 AND status = 'open' AND kind = 'risk') AS "topRisk",
              (SELECT count(*)::int FROM project_issue WHERE project_id = $1 AND status = 'open') AS "openIssues", (SELECT count(*)::int FROM project_change WHERE project_id = $1 AND status = 'open') AS "openChanges",
              (SELECT coalesce(round(sum(work_seconds + travel_seconds) / 60.0), 0)::int FROM time_entry WHERE project_id = $1 AND status <> 'rejected') AS "actualMinutes" FROM project_item WHERE project_id = $1`))[0],
    acceptances: await list(
      `SELECT a.id, a.item_id AS "itemId", a.subject, a.result, a.note, a.name, a.channel, a.recorded_by_name AS "recordedBy", a.created_at AS "createdAt", a.signature IS NOT NULL AS signed,
              NOT EXISTS (SELECT 1 FROM project_acceptance n WHERE n.project_id = a.project_id AND n.item_id IS NOT DISTINCT FROM a.item_id AND n.seq > a.seq) AS latest FROM project_acceptance a WHERE a.project_id = $1 ORDER BY a.seq DESC`),
    reports: await list(`SELECT id, number, health, summary, portal_visible AS "portalVisible", created_by_name AS "createdBy", created_at AS "createdAt" FROM project_report WHERE project_id = $1 ORDER BY number DESC`),
    links: await list(
      `SELECT l.id, ${etag("l")}, CASE WHEN l.order_id IS NOT NULL THEN 'service_order' ELSE 'ticket' END AS type, coalesce(o.id, t.id) AS "targetId", coalesce(o.number, t.number) AS number, coalesce(o.title, t.title) AS title, coalesce(o.status, t.status) AS status, i.name AS "itemName"
       FROM project_link l LEFT JOIN service_order o ON o.id = l.order_id LEFT JOIN task t ON t.id = l.task_id LEFT JOIN project_item i ON i.id = l.project_item_id WHERE l.project_id = $1 ORDER BY 4`),
  };
}

async function planOf(c: Client, p: Principal, id: string) {
  const project = (await c.query("SELECT id, start_date::text AS start, due_date::text AS due, planned_end::text AS \"plannedEnd\", status, template FROM project WHERE id = $1", [id])).rows[0];
  if (!project) throw new AppError(404, "NOT_FOUND");
  const today = await todayOf(c, p), isWorkday = await workdays(c, p);
  const days = (await c.query("SELECT least($2::date, min(start_date))::text AS first, greatest($2::date, max(end_date))::text AS last FROM project_item WHERE project_id = $1", [id, project.start])).rows[0] as { first: string; last: string };
  const freeDays: string[] = [];
  for (let d = addDays(days.first, -14), n = 0; d <= addDays(days.last, 60) && n < 1500; d = addDays(d, 1), n++) if (!isWorkday(d)) freeDays.push(d);
  return {
    ...project, today, freeDays,
    items: (await c.query(
      `SELECT i.id, ${etag("i")}, i.parent_id AS "parentId", i.kind, i.position, i.name, i.description, i.status, i.status_note AS "statusNote", i.progress, i.priority, i.assignee_id AS "assigneeId", u.display_name AS assignee, i.effort_minutes AS "effortMinutes",
              i.duration_days AS "durationDays", i.not_before::text AS "notBefore", i.start_date::text AS start, i.end_date::text AS "end", i.slack_days AS slack, i.critical, i.acceptance_required AS "acceptanceRequired", i.portal_visible AS "portalVisible",
              (SELECT coalesce(round(sum(e.work_seconds + e.travel_seconds) / 60.0), 0)::int FROM time_entry e WHERE e.project_item_id = i.id AND e.status <> 'rejected') AS "actualMinutes",
              (SELECT a.result FROM project_acceptance a WHERE a.item_id = i.id ORDER BY a.seq DESC LIMIT 1) AS acceptance
       FROM project_item i LEFT JOIN app_user u ON u.id = i.assignee_id WHERE i.project_id = $1 ORDER BY i.position, i.created_at, i.id`, [id])).rows,
    dependencies: (await c.query(`SELECT d.id, ${etag("d")}, d.from_id AS "fromId", d.to_id AS "toId", d.type, d.lag_days AS "lagDays" FROM project_dependency d WHERE d.project_id = $1`, [id])).rows,
  };
}

async function createReport(c: Client, p: Principal, j: ProjectRow, x: { summary: string; portalVisible?: boolean }) {
  if (j.template || j.status === "draft") throw new AppError(409, "STATE_INVALID");
  if (!x.summary.trim()) throw validationError([{ field: "summary", code: "REQUIRED" }]);
  if (x.portalVisible && !j.partner_id) throw validationError([{ field: "portalVisible", code: "INVALID_VALUE" }]);
  const tenant = await loadTenant(c, p), list = async (sql: string) => (await c.query(sql, [j.id])).rows;
  const number = (await c.query("SELECT coalesce(max(number), 0)::int + 1 AS n FROM project_report WHERE project_id = $1", [j.id])).rows[0].n as number;
  // Geht der Bericht an den Kunden, stehen darin nur freigegebene Phasen und Meilensteine, keine Risiken, Punkte und Aufgaben
  const shown = x.portalVisible ? "AND i.portal_visible" : "";
  const file = await renderProjectReport({
    number, createdAt: new Date(), createdBy: await userName(c, p), health: j.health, healthReason: x.portalVisible ? "" : j.health_reason, summary: x.summary.trim(), progress: j.progress,
    tenant: { name: tenant.legal_name || tenant.name, address: [tenant.street, `${tenant.postal_code} ${tenant.city}`.trim()].filter(Boolean).join(", "), phone: tenant.phone, email: tenant.email, timeZone: tenant.time_zone },
    project: {
      number: j.number, title: j.title, status: j.status, start: j.start_date, due: j.due_date, plannedEnd: x.portalVisible ? null : j.planned_end, partner: j.partner_id ? (await c.query("SELECT name FROM business_partner WHERE id = $1", [j.partner_id])).rows[0].name : "Internes Projekt",
      lead: j.lead_id ? (await c.query("SELECT display_name FROM app_user WHERE id = $1", [j.lead_id])).rows[0].display_name : "",
    },
    phases: await list(`SELECT name, progress, status, start_date::text AS start, end_date::text AS "end" FROM project_item i WHERE project_id = $1 AND kind = 'phase' ${shown} ORDER BY position, created_at`),
    milestones: await list(`SELECT name, status, end_date::text AS date, coalesce((SELECT a.result FROM project_acceptance a WHERE a.item_id = i.id ORDER BY a.seq DESC LIMIT 1), '') AS acceptance FROM project_item i WHERE project_id = $1 AND kind = 'milestone' AND status <> 'cancelled' ${shown} ORDER BY end_date, position`),
    next: x.portalVisible ? [] : await list(`SELECT i.name, coalesce(u.display_name, '') AS assignee, i.end_date::text AS "end" FROM project_item i LEFT JOIN app_user u ON u.id = i.assignee_id WHERE i.project_id = $1 AND i.kind = 'task' AND i.status NOT IN ('done', 'cancelled') ORDER BY i.start_date, i.position LIMIT 12`),
    risks: x.portalVisible ? [] : (await list("SELECT title, score, measure FROM project_risk WHERE project_id = $1 AND status = 'open' AND kind = 'risk' ORDER BY score DESC LIMIT 10")).map((r) => ({ title: r.title, level: riskLevel(r.score), measure: r.measure })),
    issues: x.portalVisible ? [] : await list(`SELECT i.title, coalesce(u.display_name, '') AS owner, i.due_on::text AS due FROM project_issue i LEFT JOIN app_user u ON u.id = i.owner_id WHERE i.project_id = $1 AND i.status = 'open' ORDER BY i.due_on NULLS LAST LIMIT 15`),
  });
  const sha256 = createHash("sha256").update(file).digest("hex");
  const { rows } = await c.query("INSERT INTO project_report (tenant_id, project_id, number, health, summary, portal_visible, file, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [p.tenantId, j.id, number, j.health, x.summary.trim(), x.portalVisible ?? false, file, sha256]);
  return { id: rows[0].id as string, number, sha256 };
}

/** Projekte: Anlegen, Status, Budget, Raten, Abnahmen, Berichte, Auslastung. Tabellen und Einträge liefert OData. */
export async function projectsPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "project.read" }, write = { permission: "project.write" }, internal = { permission: "project.internal" };
  planRoutes(app, { db });
  portalProjectRoutes(app, { db });
  /** Führt einen Befehl am gesperrten Projekt aus; verlangt If-Match auf das Projekt. */
  const command = <T>(req: FastifyRequest, fn: (c: Client, p: Principal, j: ProjectRow) => Promise<T>): Promise<T> => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => fn(c, p, await lockProject(c, idOf(req), req.headers["if-match"])));
  };

  app.post("/api/v1/projects", {
    config: write,
    schema: {
      tags, summary: "Projekt anlegen: leer, aus Angebot oder Kundenauftrag, auf Wunsch mit dem Strukturplan eines Projekts oder einer Vorlage",
      description: "Aus einem Angebot lässt sich planen; der Start verlangt den daraus entstandenen Kundenauftrag. Fehler: 409 REFERENCE_INVALID (Beleg nicht offen), PROJECT_TIME_ITEM.",
      body: {
        type: "object", additionalProperties: false,
        properties: {
          title: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 10_000 }, partnerId: optionalId, siteId: optionalId, contactId: optionalId, leadId: optionalId, billingType: { type: "string", enum: PROJECT_BILLING_TYPES }, startDate: day, dueDate: optionalDay,
          costCenterId: optionalId, documentId: optionalId, timeItemId: optionalId, copyFrom: optionalId, template: { type: "boolean" }, acceptanceRequired: { type: "boolean" },
        },
      },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as ProjectInput;
    if (x.documentId) need(p, "sales.read");
    return reply.code(201).send(await db.asPrincipal(p, (c) => createProject(c, p, x)));
  });

  app.get("/api/v1/projects/sources", { config: write, schema: { tags, summary: "Offene Kundenaufträge und versendete oder angenommene Angebote ohne Projekt; mit den Stundenpositionen" } }, async (req) => {
    const p = internalPrincipal(req);
    need(p, "sales.read");
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT d.id, d.kind, d.number, d.title, d.partner_id AS "partnerId", b.name AS partner,
                coalesce((SELECT json_agg(json_build_object('id', i.id, 'name', i.name) ORDER BY i.position) FROM sales_item i LEFT JOIN product a ON a.id = i.product_id WHERE i.document_id = d.id AND i.kind = 'item' AND i.unit_code = 'HUR' AND NOT coalesce(a.stocked, false) AND (NOT i.optional OR i.selected)), '[]') AS "timeItems"
         FROM sales_document d JOIN business_partner b ON b.id = d.partner_id WHERE ((d.kind = 'order' AND d.status = 'open') OR (d.kind = 'quote' AND d.status IN ('sent', 'accepted'))) AND NOT EXISTS (SELECT 1 FROM project j WHERE j.source_document_id = d.id AND j.status <> 'cancelled')
         ORDER BY d.kind DESC, d.document_date DESC, d.number DESC LIMIT 300`)).rows,
    }));
  });

  app.get("/api/v1/projects/bookable", { config: { permission: "time.track" }, schema: { tags, summary: "Laufende Projekte mit Aufgaben und aktive Kostenstellen für die Zeiterfassung" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT j.id, j.number, j.title, b.name AS partner, coalesce((SELECT json_agg(json_build_object('id', i.id, 'name', i.name, 'own', i.assignee_id IS NOT DISTINCT FROM $1) ORDER BY i.position, i.created_at) FROM project_item i WHERE i.project_id = j.id AND i.kind = 'task' AND i.status <> 'cancelled'), '[]') AS tasks
         FROM project j LEFT JOIN business_partner b ON b.id = j.partner_id WHERE j.status = 'active' AND NOT j.template
         ORDER BY NOT EXISTS (SELECT 1 FROM project_member m WHERE m.project_id = j.id AND m.user_id = $1), j.number DESC LIMIT 300`, [p.userId])).rows,
      costCenters: (await c.query("SELECT id, code, name FROM cost_center WHERE active ORDER BY code LIMIT 300")).rows,
    }));
  });

  app.get("/api/v1/projects/my-tasks", {
    config: read, schema: { tags, summary: "Aufgaben einer Person über alle laufenden Projekte", querystring: { type: "object", additionalProperties: false, properties: { userId: uuid, done: { type: "string", enum: ["true", "false"] } } } },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { userId?: string; done?: string };
    return db.asPrincipal(p, async (c) => ({
      today: await todayOf(c, p),
      value: (await c.query(
        `SELECT i.id, ${etag("i")}, i.name, i.kind, i.status, i.status_note AS "statusNote", i.progress, i.priority, i.start_date::text AS start, i.end_date::text AS "end", i.critical, i.effort_minutes AS "effortMinutes", j.id AS "projectId", j.number AS "projectNumber", j.title AS "projectTitle",
                b.name AS partner, a.name AS parent, i.assignee_id AS "assigneeId", (SELECT coalesce(round(sum(e.work_seconds + e.travel_seconds) / 60.0), 0)::int FROM time_entry e WHERE e.project_item_id = i.id AND e.status <> 'rejected') AS "actualMinutes",
                (SELECT count(*)::int FROM project_dependency d JOIN project_item x ON x.id = d.from_id WHERE d.to_id = i.id AND d.type = 'FS' AND x.status NOT IN ('done', 'cancelled')) AS waiting
         FROM project_item i JOIN project j ON j.id = i.project_id LEFT JOIN business_partner b ON b.id = j.partner_id LEFT JOIN project_item a ON a.id = i.parent_id
         WHERE i.assignee_id = $1 AND j.status = 'active' AND i.status <> 'cancelled' AND (i.status <> 'done' OR ($2 AND i.done_at > now() - interval '14 days')) ORDER BY i.end_date NULLS LAST, i.priority LIMIT 500`, [q.userId ?? p.userId, q.done !== "false"])).rows,
    }));
  });

  app.get("/api/v1/projects/workload", {
    config: read, schema: { tags, summary: "Auslastung je Person und Woche gegen Arbeitszeit, Abwesenheit und Termine", querystring: { type: "object", additionalProperties: false, required: ["from"], properties: { from: day, weeks: { type: "string", pattern: "^([1-9]|1[0-9]|2[0-6])$" }, projectId: uuid } } },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { from: string; weeks?: string; projectId?: string };
    const monday = addDays(q.from, -((new Date(`${q.from}T00:00:00Z`).getUTCDay() + 6) % 7));
    return db.asPrincipal(p, (c) => workload(c, p, monday, Number(q.weeks ?? 8), q.projectId ?? null));
  });

  app.get("/api/v1/projects/figures", { config: read, schema: { tags, summary: "Kennzahlen über alle laufenden Projekte" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => (await c.query(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'active' AND health = 'red')::int AS red, count(*) FILTER (WHERE status = 'active' AND health = 'yellow')::int AS yellow,
              count(*) FILTER (WHERE status = 'active' AND planned_end > due_date)::int AS late, count(*) FILTER (WHERE status = 'draft')::int AS draft,
              (SELECT count(*)::int FROM project_item i JOIN project x ON x.id = i.project_id WHERE x.status = 'active' AND i.kind = 'milestone' AND i.status = 'open' AND i.end_date BETWEEN current_date AND current_date + 14) AS milestones FROM project WHERE NOT template`)).rows[0]);
  });

  app.get("/api/v1/projects/:id/overview", { config: read, schema: { tags, summary: "Mögliche Statuswechsel, Kennzahlen, Abnahmen, Berichte und verknüpfte Vorgänge", params: idParams } }, async (req) => { const p = internalPrincipal(req); return db.asPrincipal(p, (c) => overview(c, p, idOf(req))); });
  app.get("/api/v1/projects/:id/plan", { config: read, schema: { tags, summary: "Strukturplan mit errechneten Terminen, Puffer, kritischem Pfad und Abhängigkeiten", params: idParams } }, async (req) => { const p = internalPrincipal(req); return db.asPrincipal(p, (c) => planOf(c, p, idOf(req))); });

  app.post("/api/v1/projects/:id/status", {
    config: write,
    schema: {
      tags, summary: "Projekt starten, pausieren, abschließen, abbrechen oder wieder öffnen; verlangt If-Match", description: "Fehler: 409 TRANSITION_INVALID, PROJECT_OPEN_WORK, PROJECT_NOT_ACCEPTED, PROJECT_ORDER_MISSING, PROJECT_TIME_ITEM.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string", enum: PROJECT_STATUSES }, note: { type: "string", maxLength: 2000 } } },
    },
  }, async (req, reply) => {
    const x = req.body as { status: ProjectStatus; note?: string };
    await command(req, (c, p, j) => changeStatus(c, p, j, x.status, x.note ?? ""));
    return reply.code(204).send();
  });
  app.put("/api/v1/projects/:id/time-item", { config: write, schema: { tags, summary: "Auftragsposition in Stunden wählen, gegen die der Aufwand zählt; nur im Entwurf, verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["itemId"], properties: { itemId: optionalId } } } }, async (req, reply) => {
    await command(req, (c, _p, j) => { if (j.status !== "draft") throw new AppError(409, "STATE_INVALID"); return setTimeItem(c, j, (req.body as { itemId: string | null }).itemId); });
    return reply.code(204).send();
  });

  // ── Änderungsanträge ──
  app.post("/api/v1/project-changes/:id/decision", {
    config: write, schema: { tags, summary: "Änderungsantrag genehmigen oder ablehnen; die Genehmigung verschiebt das zugesagte Ende und erhöht den Plan. Verlangt If-Match und project.internal.", params: idParams, body: { type: "object", additionalProperties: false, required: ["decision"], properties: { decision: { type: "string", enum: ["approved", "rejected"] }, note: { type: "string", maxLength: 2000 } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { decision: "approved" | "rejected"; note?: string };
    need(p, "project.internal"); // genehmigt Budget
    if (x.decision === "rejected" && !x.note?.trim()) throw validationError([{ field: "note", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM project_change WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (row.status !== "open") throw new AppError(409, "PROJECT_CLOSED");
      const j = await lockProject(c, row.project_id);
      await c.query("UPDATE project_change SET status = $2, decision_note = $3, decided_by_name = $4, decided_at = now() WHERE id = $1", [row.id, x.decision, x.note?.trim() ?? "", await userName(c, p)]);
      if (x.decision === "approved" && row.days_effect && j.due_date) {
        const due = addDays(j.due_date, row.days_effect);
        if (due < j.start_date) assertValid([{ field: "decision", code: "INVALID_VALUE" }]);
        await c.query("UPDATE project SET due_date = $2 WHERE id = $1", [j.id, due]);
      }
    });
    return reply.code(204).send();
  });

  // ── Verknüpfte Vorgänge ──
  app.get("/api/v1/projects/:id/link-targets", { config: write, schema: { tags, summary: "Tickets und Serviceaufträge des Kunden, die noch zu keinem Projekt gehören", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT * FROM (SELECT 'service_order' AS type, o.id, o.number, o.title, o.created_at FROM service_order o JOIN project j ON j.id = $1 AND j.partner_id = o.partner_id WHERE o.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM project_link l WHERE l.order_id = o.id)
         UNION ALL SELECT 'ticket', t.id, t.number, t.title, t.created_at FROM task t JOIN project j ON j.id = $1 AND j.partner_id = t.partner_id WHERE t.status NOT IN ('cancelled', 'rejected') AND NOT EXISTS (SELECT 1 FROM project_link l WHERE l.task_id = t.id)) x ORDER BY created_at DESC LIMIT 200`, [idOf(req)])).rows,
    }));
  });
  app.post("/api/v1/projects/:id/links", {
    config: write, schema: { tags, summary: "Ticket oder Serviceauftrag zuordnen; bereits freigegebene Zeiten werden nach der Abrechnungsart des Projekts neu abgerechnet", params: idParams, body: { type: "object", additionalProperties: false, required: ["type", "targetId"], properties: { type: { type: "string", enum: ["ticket", "service_order"] }, targetId: uuid, itemId: optionalId } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { type: "ticket" | "service_order"; targetId: string; itemId?: string | null };
    const id = await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req));
      if (!j.partner_id || CLOSED.includes(j.status)) throw new AppError(409, "STATE_INVALID");
      const ref = x.type === "ticket" ? { orderId: null, taskId: x.targetId } : { orderId: x.targetId, taskId: null };
      const { rows } = await c.query("INSERT INTO project_link (tenant_id, project_id, partner_id, project_item_id, order_id, task_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, j.id, j.partner_id, x.itemId ?? null, ref.orderId, ref.taskId]);
      await linkDocuments(c, p, { type: "project", id: j.id }, { type: x.type, id: x.targetId });
      if (j.billing_type === "fixed" || j.time_item_id) await resettleTimes(c, p, ref, `Projekt ${j.number} zugeordnet`);
      return rows[0].id as string;
    });
    return reply.code(201).send({ id });
  });
  app.delete("/api/v1/project-links/:id", { config: write, schema: { tags, summary: "Zuordnung lösen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM project_link WHERE id = $1", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      const j = await lockProject(c, row.project_id);
      assertVersion(req.headers["if-match"], row.version);
      await c.query("DELETE FROM project_link WHERE id = $1", [row.id]);
      if (j.billing_type === "fixed" || j.time_item_id) await resettleTimes(c, p, { orderId: row.order_id, taskId: row.task_id }, `Zuordnung zu ${j.number} gelöst`);
    });
    return reply.code(204).send();
  });

  // ── Budget und Kosten ──
  app.get("/api/v1/projects/:id/budget", { config: internal, schema: { tags, summary: "Plan, Ist, gebunden und Prognose je Phase mit Belegen", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const j = (await c.query("SELECT * FROM project WHERE id = $1", [idOf(req)])).rows[0];
      if (!j) throw new AppError(404, "NOT_FOUND");
      const budget = await projectBudget(c, j);
      return { warnPercent: j.warn_percent, ...budget, rate: p.permissions.has("controlling.rates") ? budget.rate : null };
    });
  });
  app.put("/api/v1/projects/:id/budget", {
    config: internal,
    schema: {
      tags, summary: "Budget einer Phase oder ohne Phase setzen; verlangt project.write und If-Match, sobald ein Budget besteht", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["itemId", "minutes", "labour", "material", "external", "revenue"], properties: { itemId: optionalId, minutes: { type: "integer", minimum: 0, maximum: 60_000_000 }, labour: money, material: money, external: money, revenue: money } },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { itemId: string | null; minutes: number; labour: string; material: string; external: string; revenue: string };
    need(p, "project.write");
    await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req));
      if (x.itemId && !(await c.query("SELECT 1 FROM project_item WHERE id = $1 AND project_id = $2 AND kind = 'phase'", [x.itemId, j.id])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      const known = (await c.query("SELECT id, version FROM project_budget WHERE project_id = $1 AND item_id IS NOT DISTINCT FROM $2", [j.id, x.itemId])).rows[0];
      const values = [x.minutes, x.labour, x.material, x.external, x.revenue];
      if (known) { assertVersion(req.headers["if-match"], known.version); await c.query("UPDATE project_budget SET minutes = $2, labour = $3, material = $4, external = $5, revenue = $6 WHERE id = $1", [known.id, ...values]); }
      else await c.query("INSERT INTO project_budget (tenant_id, project_id, item_id, minutes, labour, material, external, revenue) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [p.tenantId, j.id, x.itemId, ...values]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/projects/:id/costs", {
    config: internal, schema: { tags, summary: "Kosten ohne Beleg im System buchen oder mit reversesId gegenbuchen", params: idParams, body: { type: "object", additionalProperties: false, properties: { kind: { type: "string", enum: ["material", "external"] }, name: { type: "string", maxLength: 200 }, amount: money, day, itemId: optionalId, reversesId: uuid } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { kind?: string; name?: string; amount?: string; day?: string; itemId?: string | null; reversesId?: string };
    need(p, "project.write");
    const id = await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req));
      if (j.template) throw new AppError(409, "STATE_INVALID");
      if (x.reversesId) {
        const { rows } = await c.query(`INSERT INTO project_cost (tenant_id, project_id, item_id, kind, name, amount, day, reverses_id) SELECT tenant_id, project_id, item_id, kind, left('Storno: ' || name, 200), -amount, $3, id FROM project_cost WHERE id = $1 AND project_id = $2 AND reverses_id IS NULL RETURNING id`, [x.reversesId, j.id, await todayOf(c, p)]);
        if (!rows[0]) throw new AppError(404, "NOT_FOUND");
        return rows[0].id as string;
      }
      assertValid([...(!x.kind ? [{ field: "kind", code: "REQUIRED" as const }] : []), ...(!x.name?.trim() ? [{ field: "name", code: "REQUIRED" as const }] : []), ...(!x.amount || Number(x.amount) === 0 ? [{ field: "amount", code: "REQUIRED" as const }] : [])]);
      return (await c.query("INSERT INTO project_cost (tenant_id, project_id, item_id, kind, name, amount, day) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, j.id, x.itemId ?? null, x.kind, x.name!.trim(), x.amount, x.day ?? await todayOf(c, p)])).rows[0].id as string;
    });
    return reply.code(201).send({ id });
  });
  app.get("/api/v1/projects/:id/cost-sources", { config: internal, schema: { tags, summary: "Bestellpositionen und offene Eingangsrechnungspositionen, die dem Projekt zugeordnet werden können", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    need(p, "purchase.read");
    return db.asPrincipal(p, async (c) => ({
      orders: (await c.query(`SELECT i.id, h.number, i.name, i.net_amount AS amount, b.name AS supplier FROM purchase_order_item i JOIN purchase_order h ON h.id = i.order_id JOIN business_partner b ON b.id = h.supplier_id
        WHERE h.status <> 'cancelled' AND NOT EXISTS (SELECT 1 FROM project_commitment x WHERE x.order_item_id = i.id) ORDER BY h.order_date DESC, i.position LIMIT 200`)).rows,
      invoices: (await c.query(`SELECT * FROM (SELECT i.id, s.number, i.name, b.name AS supplier, s.invoice_date, (supplier_item_cost(s.kind, i.net_amount) - coalesce((SELECT sum(a.total) FROM cost_allocation a WHERE a.invoice_item_id = i.id AND a.status = 'approved'), 0))::numeric(14,2) AS amount
        FROM supplier_invoice_item i JOIN supplier_invoice s ON s.id = i.invoice_id JOIN business_partner b ON b.id = s.supplier_id LEFT JOIN product g ON g.id = i.product_id
        WHERE s.status = 'approved' AND NOT (i.category = 'goods' AND coalesce(g.stocked, false))) x WHERE amount <> 0 ORDER BY invoice_date DESC LIMIT 200`)).rows,
    }));
  });
  app.post("/api/v1/projects/:id/commitments", { config: internal, schema: { tags, summary: "Bestellposition dem Projekt zuordnen: gebunden, bis die Rechnung zugeordnet ist", params: idParams, body: { type: "object", additionalProperties: false, required: ["orderItemId"], properties: { orderItemId: uuid, itemId: optionalId, kind: { type: "string", enum: ["material", "external"] } } } } }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { orderItemId: string; itemId?: string | null; kind?: string };
    need(p, "project.write");
    const id = await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req)), order = (await c.query("SELECT order_id FROM purchase_order_item WHERE id = $1", [x.orderItemId])).rows[0];
      if (!order || j.template) throw new AppError(409, "REFERENCE_INVALID");
      const { rows } = await c.query("INSERT INTO project_commitment (tenant_id, project_id, item_id, order_item_id, kind) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, j.id, x.itemId ?? null, x.orderItemId, x.kind ?? "external"]);
      await linkDocuments(c, p, { type: "project", id: j.id }, { type: "purchase_order", id: order.order_id });
      return rows[0].id as string;
    });
    return reply.code(201).send({ id });
  });
  app.delete("/api/v1/project-commitments/:id", { config: internal, schema: { tags, summary: "Zuordnung einer Bestellposition lösen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    need(p, "project.write");
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version FROM project_commitment WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("DELETE FROM project_commitment WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/projects/:id/allocations", {
    config: internal, schema: { tags, summary: "Eingangsrechnungsposition ganz oder teilweise dem Projekt zuordnen; nutzt die Kostenaufteilung und verlangt purchase.approve", params: idParams, body: { type: "object", additionalProperties: false, required: ["invoiceItemId"], properties: { invoiceItemId: uuid, itemId: optionalId, amount: { type: "string", pattern: "^-?\\d{1,10}(\\.\\d{1,2})?$" } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { invoiceItemId: string; itemId?: string | null; amount?: string };
    need(p, "purchase.approve");
    const id = await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req));
      if (j.template) throw new AppError(409, "STATE_INVALID");
      if (!j.partner_id && !j.cost_center_id) throw validationError([{ field: "costCenterId", code: "REQUIRED" }]);
      const created = await draftAllocation(c, p, { itemId: x.invoiceItemId, method: "manual", amount: x.amount, basis: `Projekt ${j.number}`, lines: [{ partnerId: j.partner_id, costCenterId: j.partner_id ? null : j.cost_center_id, projectId: j.id, projectItemId: x.itemId ?? null, amount: x.amount ?? await openCost(c, x.invoiceItemId) }] });
      await approveAllocation(c, p, created, null);
      return created;
    });
    return reply.code(201).send({ id });
  });
  const openCost = async (c: Client, id: string): Promise<string> => {
    const row = (await c.query(`SELECT (supplier_item_cost(s.kind, i.net_amount) - coalesce((SELECT sum(a.total) FROM cost_allocation a WHERE a.invoice_item_id = i.id AND a.status = 'approved'), 0))::numeric(14,2) AS amount FROM supplier_invoice_item i JOIN supplier_invoice s ON s.id = i.invoice_id WHERE i.id = $1`, [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return row.amount;
  };

  // ── Raten ──
  app.get("/api/v1/projects/:id/billings", { config: read, schema: { tags, summary: "Abrechnungsplan; Beträge nur mit project.internal", params: idParams } }, async (req) => {
    const p = internalPrincipal(req), amounts = p.permissions.has("project.internal");
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT r.id, ${etag("r")}, r.item_id AS "itemId", r.name, r.percent, r.status, i.name AS milestone, i.status AS "milestoneStatus", i.end_date::text AS date, i.acceptance_required AS "acceptanceRequired", s.name AS "salesItem", r.billed_at AS "billedAt", r.billed_by_name AS "billedBy",
                (SELECT a.result FROM project_acceptance a WHERE a.item_id = i.id ORDER BY a.seq DESC LIMIT 1) AS acceptance, coalesce(b.status, tb.status) AS "billableStatus",
                coalesce(r.amount, t.net_amount, round(s.net_amount * (100 - d.discount_percent) / 100 * r.percent / 100, 2))::numeric(14,2) AS amount
         FROM project_billing r JOIN project_item i ON i.id = r.item_id LEFT JOIN sales_item s ON s.id = r.sales_item_id LEFT JOIN sales_document d ON d.id = s.document_id LEFT JOIN billable_item b ON b.id = r.billable_id LEFT JOIN sales_transfer t ON t.id = r.transfer_id LEFT JOIN billable_item tb ON tb.id = t.billable_id
         WHERE r.project_id = $1 ORDER BY i.end_date NULLS LAST, r.created_at, r.id`, [idOf(req)])).rows.map(({ amount, ...r }) => (amounts ? { ...r, amount } : r)),
    }));
  });
  app.post("/api/v1/projects/:id/billings", {
    config: write, schema: { tags, summary: "Rate an einem Meilenstein planen: Anteil am Kundenauftrag oder fester Betrag", params: idParams, body: { type: "object", additionalProperties: false, required: ["itemId"], properties: { itemId: uuid, name: { type: "string", maxLength: 200 }, percent, amount: money, salesItemIds: { type: "array", maxItems: 100, uniqueItems: true, items: uuid } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req);
    return reply.code(201).send({ ids: await db.asPrincipal(p, async (c) => addRate(c, p, await lockProject(c, idOf(req)), req.body as RateInput)) });
  });
  /** Projekt vor Rate sperren, damit Übergabe und Abnahme sich aufreihen. */
  const onRate = (req: FastifyRequest, fn: (c: Client, p: Principal, j: ProjectRow, rate: Awaited<ReturnType<typeof lockRate>>) => Promise<void>) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const known = (await c.query("SELECT project_id FROM project_billing WHERE id = $1", [idOf(req)])).rows[0];
      if (!known) throw new AppError(404, "NOT_FOUND");
      const j = await lockProject(c, known.project_id), rate = await lockRate(c, idOf(req));
      assertVersion(req.headers["if-match"], rate.version);
      await fn(c, p, j, rate);
    });
  };
  app.post("/api/v1/project-billings/:id/bill", {
    config: write, schema: { tags, summary: "Rate in den Fakturavorrat übergeben; verlangt den erreichten und, falls eingestellt, abgenommenen Meilenstein sowie If-Match", params: idParams, body: { type: "object", additionalProperties: false, properties: { serviceFrom: day, serviceTo: day } } },
  }, async (req, reply) => {
    const x = (req.body ?? {}) as { serviceFrom?: string; serviceTo?: string };
    await onRate(req, (c, p, j, rate) => billRate(c, p, j, rate, { from: x.serviceFrom, to: x.serviceTo }));
    return reply.code(204).send();
  });
  app.post("/api/v1/project-billings/:id/withdraw", { config: write, schema: { tags, summary: "Übergabe zurücknehmen, solange die Rate auf keiner Rechnung steht; verlangt If-Match", params: idParams } }, async (req, reply) => { await onRate(req, (c, p, _j, rate) => withdrawRate(c, p, rate)); return reply.code(204).send(); });
  app.delete("/api/v1/project-billings/:id", { config: write, schema: { tags, summary: "Geplante Rate löschen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    await onRate(req, async (c, _p, _j, rate) => { if (rate.status !== "planned") throw new AppError(409, "PROJECT_BILLED"); await c.query("DELETE FROM project_billing WHERE id = $1", [rate.id]); });
    return reply.code(204).send();
  });

  // ── Abnahme und Statusbericht ──
  app.post("/api/v1/projects/:id/acceptances", {
    config: write,
    schema: {
      tags, summary: "Abnahme vor Ort oder nach Dokument festhalten; ohne itemId für das ganze Projekt. Verlangt If-Match.", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["result", "name", "channel"],
        properties: { itemId: optionalId, result: { type: "string", enum: ACCEPTANCE_RESULTS }, name: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 5000 }, channel: { type: "string", enum: ["onsite", "document"] }, signature: { type: "string", maxLength: 280_000, description: "optional: PNG, Base64" } },
      },
    },
  }, async (req, reply) => reply.code(201).send({ id: await command(req, (c, p, j) => recordAcceptance(c, p, j, req.body as AcceptanceInput)) }));
  app.get("/api/v1/project-acceptances/:id/signature", { config: read, schema: { tags, summary: "Gezeichnete Unterschrift zur Abnahme", params: idParams } }, async (req, reply) => {
    const { rows } = await db.asPrincipal(internalPrincipal(req), (c) => c.query("SELECT signature FROM project_acceptance WHERE id = $1 AND signature IS NOT NULL", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return reply.header("content-type", "image/png").send(rows[0].signature);
  });
  app.post("/api/v1/projects/:id/reports", {
    config: write, schema: { tags, summary: "Statusbericht als PDF festschreiben; für das Portal nur mit freigegebenen Angaben. Verlangt If-Match.", params: idParams, body: { type: "object", additionalProperties: false, required: ["summary"], properties: { summary: { type: "string", maxLength: 5000 }, portalVisible: { type: "boolean" } } } },
  }, async (req, reply) => reply.code(201).send(await command(req, (c, p, j) => createReport(c, p, j, req.body as { summary: string; portalVisible?: boolean }))));
  app.get("/api/v1/project-reports/:id/pdf", { config: read, schema: { tags, summary: "Festgeschriebener Statusbericht", params: idParams } }, async (req, reply) => {
    const { rows } = await db.asPrincipal(internalPrincipal(req), (c) => c.query("SELECT r.file, j.number || '-S' || r.number AS name FROM project_report r JOIN project j ON j.id = r.project_id WHERE r.id = $1", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${rows[0].name}.pdf"`).header("x-content-type-options", "nosniff").send(rows[0].file);
  });
}
