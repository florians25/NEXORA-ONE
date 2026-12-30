import type { FastifyInstance } from "fastify";
import { applyRules, checkRule, FINAL_STATUSES, isValidPriorityMatrix, type RuleTicket } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { create } from "../repair/intake.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { ticketOla } from "./ola.ts";
import { loadRules, RULE_TICKETS } from "./routing.ts";

const nullableId = { type: ["string", "null"], format: "uuid" } as const;
const ids = { type: "array", maxItems: 200, uniqueItems: true, items: uuid } as const;
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
/** Kurzform eines Tickets für verknüpfte Listen */
export const TICKET_REF = (t: string) => `json_build_object('id', ${t}.id, 'number', ${t}.number, 'title', ${t}.title, 'type', ${t}.type, 'status', ${t}.status, 'waitReason', ${t}.wait_reason, 'priority', ${t}.priority,
  'partnerId', ${t}.partner_id, 'partnerName', (SELECT name FROM business_partner b WHERE b.id = ${t}.partner_id), 'assigneeName', (SELECT display_name FROM app_user u WHERE u.id = ${t}.assignee_id))`;

async function lock(c: Client, id: string) {
  const task = (await c.query("SELECT * FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!task) throw new AppError(404, "NOT_FOUND");
  return task;
}
export async function lockOpen(c: Client, id: string) {
  const task = await lock(c, id);
  if (FINAL_STATUSES.includes(task.status)) throw new AppError(409, "TICKET_CLOSED");
  return task;
}

/** Setzt Kunde, Ticket und die antwortende Person in Vorlagen ein; Unbekanntes bleibt stehen. */
export async function replyValues(c: Client, p: Principal, id: string) {
  const v = (await c.query(
    `SELECT t.number, t.title, t.category_id, b.name AS customer, n.name AS company, trim(k.first_name || ' ' || k.last_name) AS contact, (SELECT display_name FROM app_user WHERE id = $2) AS agent
     FROM task t JOIN business_partner b ON b.id = t.partner_id JOIN tenant n ON n.id = t.tenant_id LEFT JOIN contact k ON k.id = t.contact_id WHERE t.id = $1`, [id, p.userId])).rows[0];
  if (!v) throw new AppError(404, "NOT_FOUND");
  const values: Record<string, string> = { "contact.name": v.contact || v.customer, "customer.name": v.customer, "ticket.number": v.number, "ticket.title": v.title, "agent.name": v.agent, "company.name": v.company };
  return { categoryId: v.category_id as string | null, fill: (text: string) => text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all: string, key: string) => values[key] ?? all) };
}

/** Bekannte Fehler zum Text; gelöste Probleme mit Lösung zählen mit. Jedes Wort darf treffen, die besten zuerst. */
export async function knownErrors(c: Client, text: string, limit: number) {
  const words = [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))].slice(0, 30);
  if (!words.length) return [];
  return (await c.query(
    `SELECT p.id, p.number, p.title, p.status, p.cause, p.workaround, p.solution FROM problem p,
       to_tsquery('german', $1) q WHERE p.status IN ('known_error', 'resolved', 'closed') AND to_tsvector('german', p.title || ' ' || p.description || ' ' || p.cause || ' ' || p.workaround) @@ q
     ORDER BY (p.status = 'known_error') DESC, ts_rank(to_tsvector('german', p.title || ' ' || p.description || ' ' || p.cause || ' ' || p.workaround), q) DESC, p.number DESC LIMIT $2`,
    [words.map((w) => `'${w}'`).join(" | "), limit])).rows;
}

/** Hängt die Aufgaben einer Vorlage ans Ende der Checkliste. */
export async function applySteps(c: Client, p: Principal, task: { id: string; partner_id: string }, templateId: string) {
  const template = (await c.query("SELECT items FROM step_template WHERE id = $1 AND active", [templateId])).rows[0];
  if (!template) throw new AppError(404, "NOT_FOUND");
  const items = (template.items as string).split("\n").map((l) => l.trim().slice(0, 300)).filter(Boolean);
  await c.query(
    `INSERT INTO task_step (tenant_id, partner_id, task_id, title, position) SELECT $1,$2,$3, x.title, x.n + (SELECT coalesce(max(position), 0) FROM task_step WHERE task_id = $3)
     FROM unnest($4::text[]) WITH ORDINALITY x (title, n)`, [p.tenantId, task.partner_id, task.id, items]);
}

/** Ticket-Ausbau: Warteschlangen, Tags, Hierarchie, Duplikate, Regeln, Vorlagen. Durchweg intern. */
export function ticketRoutes(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const odata = new ODataService(model, db);
  const read = { permission: "ticket.internal" }, write = { permission: "ticket.write" }, manage = { permission: "tenant.write" };
  const tags = ["itsm"];

  app.get("/api/v1/itsm/tickets/:id", { config: read, schema: { tags, summary: "Alles rund um ein Ticket: Warteschlange, Tags, Aufgaben, verknüpfte Vorgänge, Bewertungen und Regelprotokoll", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const one = async (sql: string) => (await c.query(sql, [id])).rows;
      const task = (await one(
        `SELECT t.version, t.title, t.status, t.partner_id AS "partnerId", t.tags, t.reopen_count AS "reopenCount", t.handoff_count AS "handoffCount", t.estimated_minutes AS "estimatedMinutes", t.waiting_since AS "waitingSince", t.nudged_at AS "nudgedAt", (SELECT s.title FROM ticket_schedule s WHERE s.id = t.schedule_id) AS schedule,
           (SELECT coalesce(round(sum(e.work_seconds + e.travel_seconds) / 60.0), 0)::int FROM time_entry e WHERE e.task_id = t.id AND e.status <> 'rejected') AS "bookedMinutes", q.id AS "queueId", q.name AS "queueName",
           (SELECT ${TICKET_REF("x")} FROM task x WHERE x.id = t.parent_id) AS parent, (SELECT ${TICKET_REF("x")} FROM task x WHERE x.id = t.duplicate_of) AS "duplicateOf"
         FROM task t LEFT JOIN ticket_queue q ON q.id = t.queue_id WHERE t.id = $1`))[0];
      if (!task) throw new AppError(404, "NOT_FOUND");
      const refs = async (condition: string) => (await one(`SELECT ${TICKET_REF("x")} AS r FROM task x WHERE ${condition} ORDER BY x.number`)).map((r) => r.r);
      const may = (right: string, sql: string) => (p.permissions.has(right) ? one(sql) : Promise.resolve([]));
      const linked = await may("problem.read", `SELECT p.id, p.number, p.title, p.status, p.workaround FROM itsm_link l JOIN problem p ON p.id = l.problem_id WHERE l.task_id = $1 ORDER BY p.number`);
      return {
        ...task, tags: task.tags.split("|").filter(Boolean),
        tagIds: (await one("SELECT tag_id FROM task_tag WHERE task_id = $1")).map((r) => r.tag_id),
        ola: await ticketOla(c, id),
        steps: await one(
          `SELECT s.id, s.version, s.position, s.title, s.assignee_id AS "assigneeId", (SELECT display_name FROM app_user u WHERE u.id = s.assignee_id) AS "assigneeName", s.due_on::text AS "dueOn", s.done_at AS "doneAt", s.done_by_name AS "doneByName",
                  s.done_at IS NULL AND s.due_on < (now() AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = s.tenant_id))::date AS overdue FROM task_step s WHERE s.task_id = $1 ORDER BY s.position, s.created_at`),
        children: await refs("x.parent_id = $1"), duplicates: await refs("x.duplicate_of = $1"),
        related: await refs("x.id IN (SELECT CASE WHEN r.task_id = $1 THEN r.other_id ELSE r.task_id END FROM task_relation r WHERE $1 IN (r.task_id, r.other_id))"),
        problems: linked,
        changes: await may("change.read", `SELECT q.id, q.number, q.title, q.status, q.planned_start AS "plannedStart" FROM itsm_link l JOIN change_request q ON q.id = l.change_id WHERE l.task_id = $1 ORDER BY q.number`),
        major: (await one("SELECT m.id, m.number, m.title, m.status FROM itsm_link l JOIN major_incident m ON m.id = l.major_id WHERE l.task_id = $1"))[0] ?? null,
        alerts: await one(`SELECT a.id, a.title, a.status, a.severity, a.occurrences, a.last_at AS "lastAt", s.name AS source FROM event_alert a JOIN event_source s ON s.id = a.source_id WHERE a.task_id = $1 ORDER BY a.last_at DESC`),
        ratings: await one(`SELECT score, comment, rated_by_name AS "byName", created_at AS "createdAt" FROM ticket_rating WHERE task_id = $1 ORDER BY created_at DESC`),
        rules: await one(
          `SELECT l.rule_name AS name, l.created_at AS "createdAt", q.name AS queue, u.display_name AS assignee, (l.actions ->> 'priority')::int AS priority,
             (SELECT string_agg(g.name, ', ') FROM ticket_tag g WHERE l.actions -> 'tagIds' ? g.id::text) AS tags
           FROM assignment_log l LEFT JOIN ticket_queue q ON q.id = (l.actions ->> 'queueId')::uuid LEFT JOIN app_user u ON u.id = (l.actions ->> 'assigneeId')::uuid WHERE l.task_id = $1 ORDER BY l.seq`),
        suggestions: p.permissions.has("problem.read") ? (await knownErrors(c, task.title, 5)).filter((k) => !linked.some((l) => l.id === k.id)) : [],
      };
    });
  });

  app.get("/api/v1/itsm/known-errors", {
    config: { permission: "problem.read" }, schema: { tags, summary: "Bekannte Fehler suchen", querystring: { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 1, maxLength: 500 } } } },
  }, async (req) => ({ value: await db.asPrincipal(requirePrincipal(req), (c) => knownErrors(c, (req.query as { q: string }).q, 20)) }));

  app.get("/api/v1/itsm/ticket-search", {
    config: read, schema: { tags, summary: "Tickets nach Nummer oder Titel finden, z. B. zum Verknüpfen", querystring: { type: "object", additionalProperties: false, properties: { q: { type: "string", maxLength: 200 }, partnerId: uuid, exclude: uuid, open: { type: "string", enum: ["true"] } } } },
  }, async (req) => {
    const { q = "", partnerId, exclude, open } = req.query as { q?: string; partnerId?: string; exclude?: string; open?: string };
    return { value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT ${TICKET_REF("x")} AS r FROM task x WHERE ($2::uuid IS NULL OR x.partner_id = $2) AND ($3::uuid IS NULL OR x.id <> $3) AND (NOT $4 OR x.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled'))
         AND (x.number ILIKE $1 OR x.title ILIKE $1) ORDER BY x.created_at DESC LIMIT 25`,
      [`%${q.trim().replace(/[\\%_]/g, "\\$&")}%`, partnerId ?? null, exclude ?? null, open === "true"]))).rows.map((r) => r.r) };
  });

  app.post("/api/v1/tickets/:id/tags", { config: write, schema: { tags, summary: "Tags ergänzen und entfernen", params: idParams, body: body({ add: ids, remove: ids }) } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), { add = [], remove = [] } = req.body as { add?: string[]; remove?: string[] };
    await db.asPrincipal(p, async (c) => {
      const task = await lock(c, id);
      if (remove.length) await c.query("DELETE FROM task_tag WHERE task_id = $1 AND tag_id = ANY($2)", [id, remove]);
      if (add.length) await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) SELECT $1,$2,$3,unnest($4::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, task.partner_id, id, add]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/steps/from-template", { config: write, schema: { tags, summary: "Checkliste aus einer Vorlage anhängen", params: idParams, body: body({ templateId: uuid }, ["templateId"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req);
    await db.asPrincipal(p, async (c) => applySteps(c, p, await lockOpen(c, id), (req.body as { templateId: string }).templateId));
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/parent", { config: write, schema: { tags, summary: "Übergeordnetes Ticket setzen oder lösen; verlangt If-Match", params: idParams, body: body({ parentId: nullableId }, ["parentId"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), { parentId } = req.body as { parentId: string | null };
    await db.asPrincipal(p, async (c) => {
      if (parentId === id) throw new AppError(409, "TICKET_HIERARCHY");
      // In fester Reihenfolge sperren: verhindert Ketten durch gleichzeitige Änderungen
      if (parentId) await c.query("SELECT 1 FROM task WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", [id, parentId]);
      const task = await lockOpen(c, id);
      assertVersion(req.headers["if-match"], task.version);
      if (parentId) {
        const parent = await lockOpen(c, parentId);
        if (parent.partner_id !== task.partner_id) throw new AppError(409, "TICKET_OTHER_PARTNER");
      }
      await c.query("UPDATE task SET parent_id = $2 WHERE id = $1", [id, parentId]);
    });
    return reply.code(204).send();
  });

  app.put("/api/v1/tickets/:id/related/:otherId", { config: write, schema: { tags, summary: "Verwandtes Ticket verknüpfen", params: { ...idParams, required: ["id", "otherId"], properties: { id: uuid, otherId: uuid } } } }, async (req, reply) => {
    const p = requirePrincipal(req), { id, otherId } = req.params as { id: string; otherId: string };
    if (id === otherId) throw new AppError(409, "TICKET_HIERARCHY");
    await db.asPrincipal(p, (c) => c.query("INSERT INTO task_relation (tenant_id, task_id, other_id) VALUES ($1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid)) ON CONFLICT DO NOTHING", [p.tenantId, id, otherId]));
    return reply.code(204).send();
  });
  app.delete("/api/v1/tickets/:id/related/:otherId", { config: write, schema: { tags, summary: "Verknüpfung lösen", params: { ...idParams, required: ["id", "otherId"], properties: { id: uuid, otherId: uuid } } } }, async (req, reply) => {
    const { id, otherId } = req.params as { id: string; otherId: string };
    await db.asPrincipal(requirePrincipal(req), (c) => c.query("DELETE FROM task_relation WHERE task_id = least($1::uuid, $2::uuid) AND other_id = greatest($1::uuid, $2::uuid)", [id, otherId]));
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/merge", {
    config: write, schema: { tags, summary: "Als Duplikat mit einem anderen Ticket desselben Kunden zusammenführen; verlangt If-Match", params: idParams, body: body({ targetId: uuid }, ["targetId"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), { targetId } = req.body as { targetId: string };
    await db.asPrincipal(p, async (c) => {
      if (id === targetId) throw new AppError(409, "TICKET_HIERARCHY");
      await c.query("SELECT 1 FROM task WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", [id, targetId]);
      const source = await lock(c, id), target = await lockOpen(c, targetId);
      assertVersion(req.headers["if-match"], source.version);
      if (source.partner_id !== target.partner_id) throw new AppError(409, "TICKET_OTHER_PARTNER");
      if (FINAL_STATUSES.includes(source.status)) throw new AppError(409, "TICKET_CLOSED");
      if (target.duplicate_of) throw new AppError(409, "TICKET_HIERARCHY");
      // Was bereits als Duplikat hierher zeigte, zieht mit um; Unter-Tickets hängen weiter am führenden Ticket
      await c.query("UPDATE task SET duplicate_of = $2 WHERE duplicate_of = $1", [id, targetId]);
      const top = target.parent_id ?? targetId;
      await c.query("UPDATE task SET parent_id = CASE WHEN id = $2 THEN NULL ELSE $2::uuid END WHERE parent_id = $1", [id, top]);
      await c.query("UPDATE task SET duplicate_of = $2, parent_id = NULL WHERE id = $1", [id, targetId]);
      // Beschreibung und Verlauf bleiben am Duplikat; das führende Ticket erhält eine Zusammenfassung und alle Verknüpfungen
      const messages = (await c.query("SELECT author_name, visibility, body FROM task_message WHERE task_id = $1 ORDER BY seq", [id])).rows;
      const excerpt = [`${source.number}: ${source.title}`, "", source.description, ...messages.flatMap((m) => ["", `— ${m.author_name}${m.visibility === "internal" ? " (intern)" : ""}:`, m.body])].join("\n");
      await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [p.tenantId, target.partner_id, targetId, excerpt.length > 10_000 ? `${excerpt.slice(0, 9_950)}\n[… vollständig in ${source.number}]` : excerpt]);
      await c.query("INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id) SELECT tenant_id, partner_id, $2, ci_id FROM task_ci WHERE task_id = $1 ON CONFLICT DO NOTHING", [id, targetId]);
      await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) SELECT tenant_id, partner_id, $2, tag_id FROM task_tag WHERE task_id = $1 ON CONFLICT DO NOTHING", [id, targetId]);
      await c.query("INSERT INTO task_relation (tenant_id, task_id, other_id) SELECT tenant_id, least($2::uuid, o.id), greatest($2::uuid, o.id) FROM (SELECT tenant_id, CASE WHEN task_id = $1 THEN other_id ELSE task_id END AS id FROM task_relation WHERE $1 IN (task_id, other_id)) o WHERE o.id <> $2 ON CONFLICT DO NOTHING", [id, targetId]);
      await c.query("INSERT INTO itsm_link (tenant_id, problem_id, change_id, task_id) SELECT l.tenant_id, l.problem_id, l.change_id, $2 FROM itsm_link l LEFT JOIN problem x ON x.id = l.problem_id LEFT JOIN change_request q ON q.id = l.change_id WHERE l.task_id = $1 AND l.major_id IS NULL AND coalesce(x.status, q.status) NOT IN ('closed', 'cancelled') ON CONFLICT DO NOTHING", [id, targetId]);
      await c.query("UPDATE event_alert SET task_id = $2 WHERE task_id = $1 AND status = 'open'", [id, targetId]);
      if (source.unanswered) await c.query("UPDATE task SET unanswered = true WHERE id = $1 AND NOT unanswered", [targetId]);
      const actor: Principal = { ...p, permissions: new Set([...p.permissions, "ticket.approve"]) };
      if (source.status === "resolved") await changeTicketStatus(c, actor, id, "*", { status: "closed" });
      else await changeTicketStatus(c, actor, id, "*", { status: "cancelled", note: `Ihre Meldung wird unter ${target.number} weiterbearbeitet. / Your report is continued as ${target.number}.` });
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/split", {
    config: write, schema: {
      tags, summary: "Eine Nachricht als neues Ticket abtrennen. Kunde, Standort, Ansprechpartner und Kategorie gehen mit, beide Tickets verweisen aufeinander. Interne Notizen lassen sich nicht abtrennen, weil der Kunde die Beschreibung sieht",
      params: idParams, body: body({ messageId: uuid, title: { type: "string", minLength: 1, maxLength: 200 } }, ["messageId", "title"]),
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { messageId: string; title: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT number, type, partner_id, site_id, contact_id, category_id, queue_id FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      const m = (await c.query("SELECT body, visibility, author_name FROM task_message WHERE id = $1 AND task_id = $2", [b.messageId, id])).rows[0];
      if (!m || m.visibility !== "public") throw new AppError(409, "REFERENCE_INVALID");
      const made = await create(odata, c, p, "Tickets", { Type: t.type, PartnerID: t.partner_id, SiteID: t.site_id, ContactID: t.contact_id, CategoryID: t.category_id, QueueID: t.queue_id, Title: b.title, Description: m.body, Impact: 3, Urgency: 3 }, "");
      const number = (await c.query("SELECT number FROM task WHERE id = $1", [made])).rows[0].number as string;
      await c.query("INSERT INTO task_relation (tenant_id, task_id, other_id) VALUES ($1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid))", [p.tenantId, id, made]);
      await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4), ($1,$2,$5,'internal',$6)",
        [p.tenantId, t.partner_id, id, `Nachricht von ${m.author_name} als ${number} abgetrennt.`, made, `Abgetrennt aus ${t.number}, Nachricht von ${m.author_name}. Anhänge liegen am ursprünglichen Ticket.`]);
      return { id: made, number };
    }));
  });

  // ── Antwortvorlagen ──
  app.get("/api/v1/tickets/:id/reply-templates", { config: write, schema: { tags, summary: "Antwortvorlagen, für dieses Ticket ausgefüllt; passende Kategorie zuerst", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const { fill, categoryId } = await replyValues(c, p, idOf(req));
      const { rows } = await c.query("SELECT id, name, body, category_id, next_status FROM reply_template WHERE active AND (category_id IS NULL OR category_id = $1) ORDER BY category_id NULLS LAST, lower(name)", [categoryId]);
      return { value: rows.map((r) => ({ id: r.id, name: r.name, nextStatus: r.next_status, body: fill(r.body) })) };
    });
  });

  // ── Warteschlangen, Einstellungen ──
  app.put("/api/v1/itsm/queues/:id/members", { config: manage, schema: { tags, summary: "Mitglieder einer Warteschlange festlegen", params: idParams, body: body({ userIds: ids }, ["userIds"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), { userIds } = req.body as { userIds: string[] };
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM ticket_queue WHERE id = $1 FOR UPDATE", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      if ((await c.query("SELECT count(*)::int AS n FROM membership WHERE user_id = ANY($1) AND partner_id IS NULL AND active", [userIds])).rows[0].n !== userIds.length) throw new AppError(409, "REFERENCE_INVALID");
      await c.query("DELETE FROM ticket_queue_member WHERE queue_id = $1 AND NOT user_id = ANY($2)", [id, userIds]);
      await c.query("INSERT INTO ticket_queue_member (tenant_id, queue_id, user_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, id, userIds]);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/itsm/queues", { config: read, schema: { tags, summary: "Warteschlangen mit Mitgliedern und Auslastung" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT q.id, q.version, q.name, q.description, q.active, coalesce((SELECT json_agg(json_build_object('id', a.id, 'name', a.display_name) ORDER BY a.display_name) FROM ticket_queue_member m JOIN agent a ON a.id = m.user_id WHERE m.queue_id = q.id), '[]') AS members,
              EXISTS (SELECT 1 FROM ticket_queue_member m WHERE m.queue_id = q.id AND m.user_id = current_actor()) AS mine, s.*
       FROM ticket_queue q, LATERAL (SELECT count(*)::int AS open, (count(*) FILTER (WHERE t.assignee_id IS NULL))::int AS unassigned, (count(*) FILTER (WHERE t.due_at < now()))::int AS overdue
         FROM task t WHERE t.queue_id = q.id AND t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')) s ORDER BY q.active DESC, lower(q.name)`))).rows,
  }));

  const WORK_RULES = [["workProgress", "work_progress"], ["workWaiting", "work_waiting"], ["workResolve", "work_resolve"], ["workWarn", "work_warn"]] as const;
  const SETTINGS = `SELECT version, priority_matrix AS "priorityMatrix", auto_close_days AS "autoCloseDays", expiry_days AS "expiryDays", followup_days AS "followupDays", followup_close_days AS "followupCloseDays", followup_text AS "followupText", work_progress AS "workProgress", work_waiting AS "workWaiting", work_resolve AS "workResolve", work_warn AS "workWarn" FROM itsm_settings`;
  app.get("/api/v1/itsm/settings", { config: read, schema: { tags, summary: "Prioritätsmatrix, automatisches Schließen und Vorlauf der Ablaufwarnungen" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => (await c.query(SETTINGS)).rows[0]));
  app.put("/api/v1/itsm/settings", {
    config: manage, schema: {
      tags, summary: "Einstellungen sichern; verlangt If-Match. Bestehende Tickets behalten ihre Priorität.",
      body: body({
        priorityMatrix: { type: "array", minItems: 9, maxItems: 9, items: { type: "integer", minimum: 1, maximum: 4 } }, autoCloseDays: { type: ["integer", "null"], minimum: 1, maximum: 365 },
        expiryDays: { type: "array", minItems: 1, maxItems: 10, uniqueItems: true, items: { type: "integer", minimum: 0, maximum: 365 } },
        followupDays: { type: ["integer", "null"], minimum: 1, maximum: 90, description: "Tage ohne Antwort des Kunden bis zur Nachfrage; null schaltet sie aus" }, followupCloseDays: { type: ["integer", "null"], minimum: 1, maximum: 90, description: "Tage nach der Nachfrage bis zum Lösen; null löst nie" }, followupText: { type: "string", minLength: 1, maxLength: 5000 },
        workProgress: { type: "boolean", description: "Beginnt eine Reparatur oder ein Serviceauftrag, geht das Ticket in Bearbeitung" }, workWaiting: { type: "boolean", description: "Wartet die Arbeit, wartet das Ticket" },
        workResolve: { type: "boolean", description: "Ist die letzte Arbeit fertig, wird das Ticket gelöst" }, workWarn: { type: "boolean", description: "Offene Arbeit beim Lösen nennen" },
      }, ["priorityMatrix", "autoCloseDays", "expiryDays"]),
    },
  }, async (req) => {
    const b = req.body as { priorityMatrix: number[]; autoCloseDays: number | null; expiryDays: number[]; followupDays?: number | null; followupCloseDays?: number | null; followupText?: string } & Partial<Record<(typeof WORK_RULES)[number][0], boolean>>;
    if (b.followupText !== undefined && !b.followupText.trim()) assertValid([{ field: "followupText", code: "REQUIRED" }]);
    if (!isValidPriorityMatrix(b.priorityMatrix)) assertValid([{ field: "priorityMatrix", code: "INVALID_MATRIX" }]);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM itsm_settings FOR UPDATE")).rows[0].version);
      await c.query("UPDATE itsm_settings SET priority_matrix = $1, auto_close_days = $2, expiry_days = $3", [b.priorityMatrix, b.autoCloseDays, b.expiryDays.sort((x, y) => y - x)]);
      if (b.followupDays !== undefined) await c.query("UPDATE itsm_settings SET followup_days = $1, followup_close_days = $2, followup_text = coalesce($3, followup_text)", [b.followupDays, b.followupDays === null ? null : b.followupCloseDays ?? null, b.followupText?.trim() ?? null]);
      for (const [key, column] of WORK_RULES) if (b[key] !== undefined) await c.query(`UPDATE itsm_settings SET ${column} = $1`, [b[key]]);
      return (await c.query(SETTINGS)).rows[0];
    });
  });

  // ── Testlauf der Zuordnungsregeln: ändert nichts ──
  app.post("/api/v1/itsm/rules/test", {
    config: read, schema: {
      tags, summary: "Zuordnungsregeln an einem Beispiel oder an den letzten Tickets prüfen, ohne etwas zu ändern",
      body: body({ partnerId: nullableId, categoryId: nullableId, sender: { type: "string", maxLength: 254 }, title: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 10_000 }, recent: { type: "integer", minimum: 1, maximum: 200 } }),
    },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const b = req.body as { partnerId?: string | null; categoryId?: string | null; sender?: string; title?: string; description?: string; recent?: number };
    const rules = await loadRules(c);
    if (b.recent) {
      const { rows } = await c.query(`${RULE_TICKETS} ORDER BY t.created_at DESC LIMIT $1`, [b.recent]);
      const tickets = rows.map((t) => ({ id: t.id, number: t.number, title: t.title, rules: applyRules(rules, t).applied.map((a) => a.rule.name) }));
      return { tickets, matched: tickets.filter((t) => t.rules.length).length };
    }
    const t: RuleTicket = { partnerId: b.partnerId ?? "", categoryId: b.categoryId ?? null, senders: b.sender ? [b.sender.trim()] : [], title: b.title ?? "", description: b.description ?? "" };
    const { result, applied } = applyRules(rules, t);
    const name = async (sql: string, id: string | null) => (id ? ((await c.query(sql, [id])).rows[0]?.name ?? null) : null);
    return {
      rules: rules.map((r) => ({ id: r.id, name: r.name, ...checkRule(r, t), applied: applied.some((a) => a.rule.id === r.id) })),
      result: {
        queue: await name("SELECT name FROM ticket_queue WHERE id = $1", result.queueId ?? (await c.query("SELECT default_queue_id AS id FROM ticket_category WHERE id = $1", [t.categoryId])).rows[0]?.id ?? null),
        assignee: await name("SELECT display_name AS name FROM app_user WHERE id = $1", result.assigneeId), priority: result.priority,
        tags: result.tagIds.length ? (await c.query("SELECT name FROM ticket_tag WHERE id = ANY($1) ORDER BY lower(name)", [result.tagIds])).rows.map((r) => r.name) : [],
      },
    };
  }));
}

