import type { FastifyInstance } from "fastify";
import {
  allowedChangeTransitions, allowedMajorTransitions, allowedProblemTransitions, assessChange, canDecideChange, CHANGE_OUTCOMES, CHANGE_STATUSES, FINAL_STATUSES, MAJOR_STATUSES, PROBLEM_STATUSES,
  validateChangeStep, validateMajorChange, validateProblemChange, type ChangeStatus, type MajorStatus, type ProblemStatus,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, message, pickLang } from "../../errors.ts";
import { requirePrincipal, requirePermission } from "../auth.ts";
import { enqueue, type Job } from "../communication/jobs.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { syncClocks } from "../sla.ts";
import { affectedItems, assessmentInput, changeConflicts } from "./impact.ts";
import { TICKET_REF } from "./tickets.ts";

type Kind = "problems" | "changes" | "majors";
const KINDS: Record<Kind, { table: string; column: "problem_id" | "change_id" | "major_id"; read: string; write: string }> = {
  problems: { table: "problem", column: "problem_id", read: "problem.read", write: "problem.write" },
  changes: { table: "change_request", column: "change_id", read: "change.read", write: "change.write" },
  majors: { table: "major_incident", column: "major_id", read: "ticket.internal", write: "ticket.write" },
};
const ids = { type: "array", maxItems: 200, uniqueItems: true, items: uuid } as const;
const long = { type: "string", maxLength: 10_000 } as const;
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
const tags = ["itsm"];

async function lock(c: Client, kind: Kind, id: string, ifMatch?: string | undefined, check = true) {
  const row = (await c.query(`SELECT * FROM ${KINDS[kind].table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (check) assertVersion(ifMatch, row.version);
  return row;
}
const journal = (c: Client, p: Principal, kind: Kind, id: string, entry: { kind: "note" | "customer" | "status" | "decision"; state?: string; body?: string | undefined; tickets?: number }) =>
  c.query(`INSERT INTO itsm_journal (tenant_id, ${KINDS[kind].column}, kind, state, body, tickets) VALUES ($1,$2,$3,$4,$5,$6)`, [p.tenantId, id, entry.kind, entry.state ?? "", entry.body?.trim() ?? "", entry.tickets ?? 0]);

/** Schreibt in alle offenen Tickets eines Major Incidents eine Nachricht an den Kunden. */
async function informCustomers(c: Client, p: Principal, majorId: string, text: string): Promise<number> {
  const { rows } = await c.query("SELECT t.id, t.partner_id FROM itsm_link l JOIN task t ON t.id = l.task_id WHERE l.major_id = $1 AND NOT t.status = ANY($2) ORDER BY t.id FOR UPDATE OF t", [majorId, FINAL_STATUSES]);
  for (const t of rows) {
    await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, body) VALUES ($1,$2,$3,$4)", [p.tenantId, t.partner_id, t.id, text]);
    await c.query("UPDATE task SET unanswered = false WHERE id = $1 AND unanswered", [t.id]);
    await syncClocks(c, t.id, true);
  }
  return rows.length;
}

export interface Notice { route: string; id?: string; number?: string; title: string; [key: string]: unknown }
/** Schreibt Hinweise ins Benachrichtigungszentrum; nur für den Hintergrunddienst, denn Benutzer dürfen nur eigene Einträge schreiben. */
export async function notify(c: Client, tenantId: string, event: string, key: string, userIds: string[], data: Notice) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data) SELECT $1, u, $2, $3, $4 FROM unnest($5::uuid[]) u
     WHERE NOT EXISTS (SELECT 1 FROM notification_preference o WHERE o.user_id = u AND o.event = $2 AND NOT o.in_app) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`,
    [tenantId, event, key, JSON.stringify(data), [...new Set(userIds)]]);
}
export const notifyLater = (c: Client, p: Principal, event: string, key: string, userIds: string[], data: Notice) =>
  enqueue(c, p.tenantId, "itsm.notify", `itsm.notify:${key}`, null, { event, key, userIds, data });
export async function runNotify(c: Client, job: Job) {
  const n = job.payload as unknown as { event: string; key: string; userIds: string[]; data: Notice };
  await notify(c, job.tenant_id, n.event, n.key, n.userIds, n.data);
}
export const holders = async (c: Client, permission: string): Promise<string[]> => (await c.query(
  "SELECT DISTINCT m.user_id FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.active AND m.partner_id IS NULL AND $1 = ANY(r.permissions)", [permission])).rows.map((r) => r.user_id);
const nameOf = async (c: Client, userId: string) => (await c.query("SELECT display_name FROM app_user WHERE id = $1", [userId])).rows[0]?.display_name ?? "System";

export function processRoutes(app: FastifyInstance, { db }: { db: Database }) {
  // ── Verknüpfungen und Verlauf, für alle drei Vorgangsarten gleich ──
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const { table, column, read, write } = KINDS[kind];
    app.get(`/api/v1/itsm/${kind}/:id`, { config: { permission: read }, schema: { tags, summary: "Vorgang mit Verknüpfungen, erlaubten Schritten und Verlauf", params: idParams } }, async (req) => {
      const p = requirePrincipal(req), id = idOf(req), lang = pickLang(req.headers["accept-language"]);
      return db.asPrincipal(p, async (c) => {
        const row = (await c.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0];
        if (!row) throw new AppError(404, "NOT_FOUND");
        const list = async (sql: string) => (await c.query(sql, [id])).rows;
        const may = (right: string, sql: string) => (p.permissions.has(right) ? list(sql) : Promise.resolve([]));
        const result = {
          version: row.version, status: row.status,
          transitions: kind === "problems" ? allowedProblemTransitions(row.status, p) : kind === "changes" ? allowedChangeTransitions(row, p) : allowedMajorTransitions(row.status, p),
          tickets: (await may("ticket.internal", `SELECT ${TICKET_REF("t")} AS r FROM itsm_link l JOIN task t ON t.id = l.task_id WHERE l.${column} = $1 ORDER BY t.number`)).map((r) => r.r),
          items: await may("ci.read",
            `SELECT i.id, i.number, i.name, i.type, i.criticality, i.partner_id AS "partnerId", b.name AS "partnerName" FROM itsm_link l JOIN configuration_item i ON i.id = l.ci_id JOIN business_partner b ON b.id = i.partner_id WHERE l.${column} = $1 ORDER BY lower(i.name)`),
          problems: kind === "problems" ? [] : await may("problem.read", `SELECT x.id, x.number, x.title, x.status FROM itsm_link l JOIN problem x ON x.id = l.target_problem_id WHERE l.${column} = $1 ORDER BY x.number`),
          changes: kind === "problems" ? await may("change.read", `SELECT x.id, x.number, x.title, x.status, x.planned_start AS "plannedStart" FROM itsm_link l JOIN change_request x ON x.id = l.change_id WHERE l.target_problem_id = $1 ORDER BY x.number`) : [],
          majors: kind === "problems" ? await may("ticket.internal", `SELECT x.id, x.number, x.title, x.status FROM itsm_link l JOIN major_incident x ON x.id = l.major_id WHERE l.target_problem_id = $1 ORDER BY x.number`) : [],
          journal: await list(`SELECT id, kind, state, body, tickets, author_name AS author, created_at AS at FROM itsm_journal WHERE ${column} = $1 ORDER BY seq DESC LIMIT 500`),
        };
        if (kind === "majors") {
          const partners = await list(
            `SELECT b.id, b.name, count(DISTINCT l.task_id)::int AS tickets, count(DISTINCT l.ci_id)::int AS items FROM itsm_link l LEFT JOIN task t ON t.id = l.task_id LEFT JOIN configuration_item i ON i.id = l.ci_id
             JOIN business_partner b ON b.id = coalesce(t.partner_id, i.partner_id) WHERE l.major_id = $1 GROUP BY b.id, b.name ORDER BY lower(b.name)`);
          return { ...result, partners, statusEvents: await list("SELECT id, title, state, published FROM status_event WHERE major_id = $1 ORDER BY starts_at DESC") };
        }
        if (kind !== "changes") return result;
        const codes = (list: string[] = []) => list.map((code) => ({ code, text: message(`RISK_${code}`, lang) }));
        return {
          ...result, canDecide: canDecideChange(row, p),
          assessment: { ...row.assessment, impactReasons: codes(row.assessment.impactReasons), likelihoodReasons: codes(row.assessment.likelihoodReasons) },
          affected: p.permissions.has("ci.read") ? await list(
            `${affectedItems("$1")} SELECT i.id, i.number, i.name, i.type, i.criticality, b.name AS "partnerName", x.depth FROM closure x JOIN configuration_item i ON i.id = x.id JOIN business_partner b ON b.id = i.partner_id ORDER BY x.depth, i.criticality, lower(i.name) LIMIT 200`) : [],
          conflicts: ["closed", "cancelled", "rejected"].includes(row.status) ? [] : await changeConflicts(c, id),
          statusEvents: await list("SELECT id, title, state, published FROM status_event WHERE change_id = $1 ORDER BY starts_at DESC"),
        };
      });
    });

    app.post(`/api/v1/itsm/${kind}/:id/links`, {
      config: { permission: write }, schema: { tags, summary: "Tickets, Geräte oder Probleme verknüpfen", params: idParams, body: body({ ticketIds: ids, itemIds: ids, problemIds: ids }) },
    }, async (req, reply) => {
      const p = requirePrincipal(req), id = idOf(req), b = req.body as { ticketIds?: string[]; itemIds?: string[]; problemIds?: string[] };
      if (kind === "problems" && b.problemIds?.length) throw new AppError(400, "BAD_REQUEST");
      await db.asPrincipal(p, async (c) => {
        const row = await lock(c, kind, id, undefined, false);
        assertLinkable(kind, row.status, !!b.itemIds?.length);
        await addLinks(c, p, kind, id, b);
        if (kind === "changes" && row.status === "draft") await reassess(c, id);
      });
      return reply.code(204).send();
    });
    app.delete(`/api/v1/itsm/${kind}/:id/links/:targetId`, {
      config: { permission: write }, schema: { tags, summary: "Verknüpfung lösen", params: { type: "object", required: ["id", "targetId"], properties: { id: uuid, targetId: uuid } } },
    }, async (req, reply) => {
      const p = requirePrincipal(req), { id, targetId } = req.params as { id: string; targetId: string };
      await db.asPrincipal(p, async (c) => {
        const row = await lock(c, kind, id, undefined, false);
        const isItem = !!(await c.query(`SELECT 1 FROM itsm_link WHERE ${column} = $1 AND ci_id = $2`, [id, targetId])).rowCount;
        assertLinkable(kind, row.status, isItem);
        await c.query(`DELETE FROM itsm_link WHERE ${column} = $1 AND $2 IN (task_id, ci_id, target_problem_id)`, [id, targetId]);
        if (kind === "changes" && row.status === "draft") await reassess(c, id);
      });
      return reply.code(204).send();
    });
    app.post(`/api/v1/itsm/${kind}/:id/notes`, { config: { permission: write }, schema: { tags, summary: "Interne Notiz im Verlauf", params: idParams, body: body({ body: { ...long, minLength: 1 } }, ["body"]) } }, async (req, reply) => {
      const p = requirePrincipal(req), id = idOf(req), text = (req.body as { body: string }).body;
      if (!text.trim()) assertValid([{ field: "body", code: "REQUIRED" }]);
      await db.asPrincipal(p, async (c) => { await lock(c, kind, id, undefined, false); await journal(c, p, kind, id, { kind: "note", body: text }); });
      return reply.code(204).send();
    });
  }

  function assertLinkable(kind: Kind, status: string, items: boolean) {
    if (["closed", "cancelled"].includes(status)) throw new AppError(409, "ITSM_CLOSED");
    // Die Geräte gehören zur genehmigten Bewertung
    if (kind === "changes" && items && status !== "draft") throw new AppError(409, "CHANGE_PLAN_FIXED");
  }
  async function addLinks(c: Client, p: Principal, kind: Kind, id: string, b: { ticketIds?: string[] | undefined; itemIds?: string[] | undefined; problemIds?: string[] | undefined }) {
    for (const [target, list] of [["task_id", b.ticketIds], ["ci_id", b.itemIds], ["target_problem_id", b.problemIds]] as const) {
      if (!list?.length) continue;
      if (kind === "majors" && target === "task_id" && (await c.query("SELECT 1 FROM itsm_link WHERE task_id = ANY($1) AND major_id IS NOT NULL AND major_id <> $2", [list, id])).rowCount) throw new AppError(409, "TICKET_IN_MAJOR");
      await c.query(`INSERT INTO itsm_link (tenant_id, ${KINDS[kind].column}, ${target}) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [p.tenantId, id, list]);
    }
  }
  async function reassess(c: Client, id: string) {
    const row = (await c.query("SELECT impact, tested, reversible, routine FROM change_request WHERE id = $1", [id])).rows[0];
    const input = await assessmentInput(c, id, row), result = assessChange(input);
    await c.query("UPDATE change_request SET risk = $2, assessment = $3 WHERE id = $1 AND (risk <> $2 OR assessment <> $3)", [id, result.risk, JSON.stringify({ ...result, criticality: input.criticality, affected: input.affected, partners: input.partners })]);
  }

  // ── Problem ──
  app.post("/api/v1/itsm/problems/:id/status", {
    config: { permission: "problem.write" },
    schema: { tags, summary: "Status eines Problems wechseln; verlangt If-Match", params: idParams, body: body({ status: { type: "string", enum: PROBLEM_STATUSES }, note: long, cause: long, workaround: long, solution: long }, ["status"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { status: ProblemStatus; note?: string; cause?: string; workaround?: string; solution?: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "problems", id, req.headers["if-match"]);
      if (!allowedProblemTransitions(row.status, p).includes(b.status)) throw new AppError(409, "TRANSITION_INVALID");
      const next = { ...b, cause: b.cause ?? row.cause, workaround: b.workaround ?? row.workaround, solution: b.solution ?? row.solution };
      assertValid(validateProblemChange(row.status, next));
      await c.query(
        `UPDATE problem SET status = $2, cause = $3, workaround = $4, solution = $5, assignee_id = coalesce(assignee_id, CASE WHEN $2 = 'analysis' THEN $6::uuid END),
                resolved_at = CASE $2 WHEN 'resolved' THEN now() WHEN 'closed' THEN resolved_at END, closed_at = CASE WHEN $2 IN ('closed', 'cancelled') THEN now() END WHERE id = $1`,
        [id, b.status, next.cause.trim(), next.workaround.trim(), next.solution.trim(), p.userId]);
      await journal(c, p, "problems", id, { kind: "status", state: b.status, body: b.note });
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/itsm/problems/from-ticket/:id", { config: { permission: "problem.write" }, schema: { tags, summary: "Problem aus einem Ticket anlegen und verknüpfen", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "ticket.internal");
    const created = await db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT id, title, description, priority, category_id FROM task WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      const { rows } = await c.query("INSERT INTO problem (tenant_id, number, title, description, priority, category_id, assignee_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, number",
        [p.tenantId, await nextNumber(c, "problem"), t.title, t.description, t.priority, t.category_id, p.userId]);
      await addLinks(c, p, "problems", rows[0].id, { ticketIds: [t.id], itemIds: (await c.query("SELECT ci_id FROM task_ci WHERE task_id = $1", [t.id])).rows.map((r) => r.ci_id) });
      return rows[0];
    });
    return reply.code(201).send(created);
  });

  // ── Change ──
  app.post("/api/v1/itsm/changes/:id/status", {
    config: { permission: "change.write" },
    schema: { tags, summary: "Nächster Schritt eines Changes; verlangt If-Match", params: idParams, body: body({ status: { type: "string", enum: CHANGE_STATUSES }, note: long, outcome: { type: "string", enum: CHANGE_OUTCOMES }, reviewNote: long, actualStart: instant, actualEnd: instant }, ["status"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { status: ChangeStatus; note?: string; outcome?: string; reviewNote?: string; actualStart?: string; actualEnd?: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "changes", id, req.headers["if-match"]);
      if (row.status === "review" && row.approval === "pending" && b.status === "closed") throw new AppError(409, "CHANGE_APPROVAL_PENDING");
      if (!allowedChangeTransitions(row, p).includes(b.status)) throw new AppError(409, "TRANSITION_INVALID");
      assertValid(validateChangeStep(row.status, b.status, { ...b, description: row.description, implementPlan: row.implement_plan, testPlan: row.test_plan, backoutPlan: row.backout_plan, plannedStart: row.planned_start, plannedEnd: row.planned_end }));
      if (row.status === "draft" && b.status !== "cancelled") {
        // Mit dem aktuellen Stand der CMDB bewerten; ab hier steht der Plan fest
        if (row.type === "standard" && !(await c.query("SELECT 1 FROM change_template WHERE id = $1 AND active AND (implement_plan, test_plan, backout_plan) = ($2, $3, $4)", [row.template_id, row.implement_plan, row.test_plan, row.backout_plan])).rowCount) throw new AppError(409, "CHANGE_TEMPLATE_OUTDATED");
        await reassess(c, id);
      }
      const start = b.actualStart ? new Date(b.actualStart) : null, end = b.actualEnd ? new Date(b.actualEnd) : null;
      if ((start && start.getTime() > Date.now() + 60_000) || (end && (end.getTime() > Date.now() + 60_000 || end < (start ?? row.actual_start)))) assertValid([{ field: end ? "actualEnd" : "actualStart", code: "INVALID_TIME" }]);
      await c.query(
        `UPDATE change_request SET status = $2,
                approval = CASE WHEN $2 = 'approved' THEN 'preapproved' WHEN $2 = 'approval' OR ($2 = 'implementing' AND status = 'draft') THEN 'pending' WHEN $2 = 'draft' THEN 'none' ELSE approval END,
                approval_by = CASE WHEN $2 IN ('draft', 'approval') THEN NULL ELSE approval_by END, approval_by_name = CASE WHEN $2 IN ('draft', 'approval') THEN '' ELSE approval_by_name END,
                approval_at = CASE WHEN $2 IN ('draft', 'approval') THEN NULL ELSE approval_at END, approval_note = CASE WHEN $2 IN ('draft', 'approval') THEN '' ELSE approval_note END,
                actual_start = CASE WHEN $2 = 'implementing' THEN coalesce($3, now()) WHEN $2 = 'review' THEN coalesce($3, actual_start) ELSE actual_start END, actual_end = CASE WHEN $2 = 'review' THEN coalesce($4, now()) ELSE actual_end END,
                outcome = coalesce($5, outcome), review_note = coalesce($6, review_note), closed_at = CASE WHEN $2 IN ('closed', 'cancelled') THEN now() END,
                assignee_id = coalesce(assignee_id, CASE WHEN $2 = 'implementing' THEN $7::uuid END)
         WHERE id = $1`, [id, b.status, start, end, b.outcome ?? null, b.reviewNote?.trim() || null, p.userId]);
      await journal(c, p, "changes", id, { kind: "status", state: b.status, body: b.note ?? b.reviewNote });
      if (b.status === "approval" || (b.status === "implementing" && row.type === "emergency"))
        await notifyLater(c, p, "itsm_change", `change:${id}:${row.version}`, (await holders(c, "change.approve")).filter((u) => u !== p.userId), { route: "change", id, number: row.number, title: row.title, state: "approval", actor: await nameOf(c, p.userId) });
      // Eine geplante Wartung auf der Statusseite folgt dem Change
      if (["implementing", "review", "cancelled"].includes(b.status)) await followMaintenance(c, p, id, b.status);
    });
    return reply.code(204).send();
  });

  async function followMaintenance(c: Client, p: Principal, changeId: string, status: string) {
    const state = status === "implementing" ? "in_progress" : status === "review" ? "completed" : "cancelled";
    const text = { in_progress: "Die Wartung hat begonnen. / Maintenance has started.", completed: "Die Wartung ist beendet. / Maintenance is complete.", cancelled: "Die Wartung entfällt. / Maintenance has been cancelled." }[state]!;
    const { rows } = await c.query("UPDATE status_event SET state = $2, ends_at = CASE WHEN $2 = 'completed' AND starts_at < now() THEN now() ELSE ends_at END WHERE change_id = $1 AND state NOT IN ('completed', 'cancelled') RETURNING id", [changeId, state]);
    for (const e of rows) await c.query("INSERT INTO status_event_update (tenant_id, event_id, state, body) VALUES ($1,$2,$3,$4)", [p.tenantId, e.id, state, text]);
  }

  app.post("/api/v1/itsm/changes/:id/decision", {
    config: { permission: "change.approve" }, schema: { tags, summary: "Change genehmigen oder ablehnen, bei Notfällen nachträglich; verlangt If-Match", params: idParams, body: body({ approve: { type: "boolean" }, note: long }, ["approve"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { approve: boolean; note?: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "changes", id, req.headers["if-match"]);
      if (!canDecideChange(row, p)) throw new AppError(409, "TRANSITION_INVALID");
      if (!b.approve && !b.note?.trim()) assertValid([{ field: "note", code: "REQUIRED" }]);
      // Vier Augen, sobald eine zweite Person genehmigen darf; ein Ein-Personen-Betrieb bleibt handlungsfähig
      const self = row.created_by === p.userId;
      if (self && (await holders(c, "change.approve")).some((u) => u !== p.userId)) throw new AppError(409, "CHANGE_SELF_APPROVAL");
      await c.query(
        `UPDATE change_request SET approval = $2, status = CASE WHEN status = 'approval' THEN $2 ELSE status END, approval_by = $3, approval_by_name = $4, approval_at = now(), approval_note = $5 WHERE id = $1`,
        [id, b.approve ? "approved" : "rejected", p.userId, await nameOf(c, p.userId), b.note?.trim() ?? ""]);
      await journal(c, p, "changes", id, { kind: "decision", state: b.approve ? "approved" : "rejected", body: b.note });
      await notifyLater(c, p, "itsm_change", `change:${id}:${row.version}:decision`, [row.assignee_id, row.created_by].filter((u) => u && u !== p.userId), { route: "change", id, number: row.number, title: row.title, state: b.approve ? "approved" : "rejected", actor: await nameOf(c, p.userId) });
    });
    return reply.code(204).send();
  });

  app.get("/api/v1/itsm/calendar", {
    config: { permission: "change.read" }, schema: { tags, summary: "Changes, Wartungsfenster und Sperrzeiten eines Zeitraums", querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: instant, to: instant } } },
  }, async (req) => {
    const { from, to } = req.query as { from: string; to: string };
    if (!(Date.parse(to) > Date.parse(from)) || Date.parse(to) - Date.parse(from) > 100 * 86_400_000) assertValid([{ field: "to", code: "INVALID_VALUE" }]);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const changes = (await c.query(
        `SELECT q.id, q.number, q.title, q.type, q.status, q.risk, q.planned_start AS "startsAt", q.planned_end AS "endsAt", u.display_name AS "assigneeName",
                (SELECT string_agg(i.name, ', ' ORDER BY i.name) FROM itsm_link l JOIN configuration_item i ON i.id = l.ci_id WHERE l.change_id = q.id) AS items
         FROM change_request q LEFT JOIN app_user u ON u.id = q.assignee_id WHERE q.status NOT IN ('cancelled', 'rejected') AND q.planned_start < $2 AND q.planned_end > $1 ORDER BY q.planned_start LIMIT 1000`, [from, to])).rows;
      // Hinweis im Kalender nur, wo noch umgeplant werden kann
      for (const q of changes.filter((x) => ["draft", "approval", "approved"].includes(x.status)).slice(0, 100)) q.conflict = (await changeConflicts(c, q.id)).length > 0;
      return { changes, windows: (await c.query(
        `SELECT w.id, w.kind, w.name, b.name AS "partnerName", s.starts AT TIME ZONE n.time_zone AS "startsAt", s.ends AT TIME ZONE n.time_zone AS "endsAt"
         FROM maintenance_window w JOIN tenant n ON n.id = w.tenant_id LEFT JOIN business_partner b ON b.id = w.partner_id,
         LATERAL (SELECT w.starts_on::timestamp AS starts, (w.ends_on + 1)::timestamp AS ends WHERE w.kind = 'freeze'
           UNION ALL SELECT d + w.starts_time::time, d + w.ends_time::time + CASE WHEN w.ends_time <= w.starts_time THEN interval '1 day' ELSE interval '0' END
           FROM generate_series(date_trunc('day', $1::timestamptz AT TIME ZONE n.time_zone) - interval '1 day', $2::timestamptz AT TIME ZONE n.time_zone, interval '1 day') d WHERE w.kind = 'window' AND extract(isodow FROM d) = w.weekday) s
         WHERE w.active AND s.starts AT TIME ZONE n.time_zone < $2 AND s.ends AT TIME ZONE n.time_zone > $1 ORDER BY 5 LIMIT 1000`, [from, to])).rows };
    });
  });

  // ── Major Incident ──
  app.post("/api/v1/itsm/majors", {
    config: { permission: "ticket.write" },
    schema: { tags, summary: "Major Incident ausrufen", body: body({ title: { type: "string", minLength: 1, maxLength: 200 }, description: long, managerId: uuid, startedAt: instant, ticketIds: ids, itemIds: ids }, ["title"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { title: string; description?: string; managerId?: string; startedAt?: string; ticketIds?: string[]; itemIds?: string[] };
    if (!b.title.trim()) assertValid([{ field: "title", code: "REQUIRED" }]);
    if (b.startedAt && Date.parse(b.startedAt) > Date.now() + 60_000) assertValid([{ field: "startedAt", code: "INVALID_TIME" }]);
    const created = await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("INSERT INTO major_incident (tenant_id, number, title, description, manager_id, started_at) VALUES ($1,$2,$3,$4,$5,coalesce($6, now())) RETURNING id, number",
        [p.tenantId, await nextNumber(c, "major"), b.title.trim(), b.description?.trim() ?? "", b.managerId ?? p.userId, b.startedAt ?? null]);
      const major = rows[0];
      await addLinks(c, p, "majors", major.id, b);
      await journal(c, p, "majors", major.id, { kind: "status", state: "investigating" });
      await notifyLater(c, p, "itsm_major", `major:${major.id}`, (await holders(c, "ticket.write")).filter((u) => u !== p.userId), { route: "major", id: major.id, number: major.number, title: b.title.trim(), state: "investigating", actor: await nameOf(c, p.userId) });
      return major;
    });
    return reply.code(201).send(created);
  });

  app.post("/api/v1/itsm/majors/:id/updates", {
    config: { permission: "ticket.write" }, schema: { tags, summary: "Update an alle betroffenen Kunden: als Antwort in jedes offene Ticket", params: idParams, body: body({ body: { ...long, minLength: 1 } }, ["body"]) },
  }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), text = (req.body as { body: string }).body.trim();
    if (!text) assertValid([{ field: "body", code: "REQUIRED" }]);
    return db.asPrincipal(p, async (c) => {
      if ((await lock(c, "majors", id, undefined, false)).status === "closed") throw new AppError(409, "ITSM_CLOSED");
      const tickets = await informCustomers(c, p, id, text);
      await journal(c, p, "majors", id, { kind: "customer", body: text, tickets });
      return { tickets };
    });
  });

  app.post("/api/v1/itsm/majors/:id/status", {
    config: { permission: "ticket.write" },
    schema: {
      tags, summary: "Status eines Major Incidents wechseln, wahlweise die verbundenen Tickets mit lösen; verlangt If-Match", params: idParams,
      body: body({ status: { type: "string", enum: MAJOR_STATUSES }, note: long, resolution: long, summary: { type: "string", maxLength: 20_000 }, lessons: { type: "string", maxLength: 20_000 }, resolveTickets: { type: "boolean" } }, ["status"]),
    },
  }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { status: MajorStatus; note?: string; resolution?: string; summary?: string; lessons?: string; resolveTickets?: boolean };
    return db.asPrincipal(p, async (c) => {
      const row = await lock(c, "majors", id, req.headers["if-match"]);
      if (!allowedMajorTransitions(row.status, p).includes(b.status)) throw new AppError(409, "TRANSITION_INVALID");
      const next = { ...b, resolution: b.resolution ?? row.resolution, summary: b.summary ?? row.summary };
      assertValid(validateMajorChange(row.status, next));
      await c.query(
        `UPDATE major_incident SET status = $2, resolution = $3, summary = $4, lessons = $5, resolved_at = CASE $2 WHEN 'resolved' THEN now() WHEN 'closed' THEN resolved_at END, closed_at = CASE $2 WHEN 'closed' THEN now() END WHERE id = $1`,
        [id, b.status, next.resolution.trim(), next.summary.trim(), (b.lessons ?? row.lessons).trim()]);
      await journal(c, p, "majors", id, { kind: "status", state: b.status, body: b.note ?? (b.status === "resolved" ? next.resolution : "") });
      return b.status === "resolved" && b.resolveTickets ? resolveTickets(c, p, id, next.resolution.trim()) : { resolved: 0, skipped: [] };
    });
  });

  /** Löst alle offenen Tickets; was nicht geht, wird mit Grund genannt und bleibt unverändert. */
  async function resolveTickets(c: Client, p: Principal, majorId: string, resolution: string) {
    const { rows } = await c.query(
      "SELECT t.id, t.number, t.status FROM itsm_link l JOIN task t ON t.id = l.task_id WHERE l.major_id = $1 AND t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled') ORDER BY (t.parent_id IS NULL), t.id", [majorId]);
    const skipped: { number: string; code: string }[] = [];
    for (const t of rows) {
      await c.query("SAVEPOINT resolve_ticket");
      try {
        if (t.status === "new") await changeTicketStatus(c, p, t.id, "*", { status: "in_progress" });
        await changeTicketStatus(c, p, t.id, "*", { status: "resolved", resolution });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        await c.query("ROLLBACK TO SAVEPOINT resolve_ticket");
        skipped.push({ number: t.number, code: e.code });
      }
      await c.query("RELEASE SAVEPOINT resolve_ticket");
    }
    return { resolved: rows.length - skipped.length, skipped };
  }
  app.post("/api/v1/itsm/majors/:id/resolve-tickets", { config: { permission: "ticket.write" }, schema: { tags, summary: "Offene verbundene Tickets nachträglich mit derselben Lösung lösen", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const row = await lock(c, "majors", id, undefined, false);
      if (!["resolved", "closed"].includes(row.status)) throw new AppError(409, "TRANSITION_INVALID");
      return resolveTickets(c, p, id, row.resolution);
    });
  });

  // ── Rückrichtung: Vorgänge zu einem Gerät ──
  app.get("/api/v1/itsm/items/:id", { config: { permission: "ci.internal" }, schema: { tags, summary: "Problems, Changes, Major Incidents, Lizenzen und Meldungen eines Geräts", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const may = async (right: string, sql: string) => (p.permissions.has(right) ? (await c.query(sql, [id])).rows : []);
      return {
        problems: await may("problem.read", "SELECT x.id, x.number, x.title, x.status FROM itsm_link l JOIN problem x ON x.id = l.problem_id WHERE l.ci_id = $1 ORDER BY x.number DESC"),
        changes: await may("change.read", `SELECT x.id, x.number, x.title, x.status, x.type, x.planned_start AS "plannedStart" FROM itsm_link l JOIN change_request x ON x.id = l.change_id WHERE l.ci_id = $1 ORDER BY x.planned_start DESC NULLS LAST`),
        majors: await may("ticket.internal", "SELECT x.id, x.number, x.title, x.status FROM itsm_link l JOIN major_incident x ON x.id = l.major_id WHERE l.ci_id = $1 ORDER BY x.number DESC"),
        licenses: await may("ci.internal", `SELECT x.id, x.number, x.name, x.vendor, x.expires_on::text AS "expiresOn" FROM license_assignment l JOIN license x ON x.id = l.license_id WHERE l.ci_id = $1 ORDER BY lower(x.name)`),
        alerts: await may("ticket.internal", `SELECT x.id, x.title, x.status, x.severity, x.occurrences, x.last_at AS "lastAt", x.task_id AS "ticketId" FROM event_alert x WHERE x.ci_id = $1 ORDER BY x.last_at DESC LIMIT 50`),
      };
    });
  });
}
