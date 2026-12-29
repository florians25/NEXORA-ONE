import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal, type Job, type JobHandler } from "../communication/jobs.ts";
import { holders, notify } from "../itsm/processes.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { invalid } from "../supply/core.ts";

export const nullableId = { type: ["string", "null"], format: "uuid" } as const;
const line = (max: number) => ({ type: "string", maxLength: max }) as const;
export const FOLLOW_UP_BODY = {
  subject: { type: "string", minLength: 1, maxLength: 200 }, phone: line(50), person: line(200), dueAt: instant, assigneeId: nullableId,
} as const;
export interface FollowUpInput { kind: "callback" | "reminder"; subject: string; phone?: string; person?: string; dueAt: string; assigneeId?: string | null; partnerId?: string | null; contactId?: string | null; taskId?: string | null; /** Bei Fälligkeit läuft das wartende Ticket von selbst weiter */ resumes?: boolean }

/** Weist nur Personen mit Zugang zum Service Desk etwas zu. */
async function assertAgent(c: Client, id: string | null | undefined) {
  if (id && !(await c.query("SELECT 1 FROM agent WHERE id = $1 AND active", [id])).rowCount) throw invalid("assigneeId", "REFERENCE_INVALID");
}
export async function addFollowUp(c: Client, p: Principal, f: FollowUpInput): Promise<string> {
  if (!f.subject.trim()) throw invalid("subject", "REQUIRED");
  if (f.kind === "callback" && !/\d/.test(f.phone ?? "")) throw invalid("phone", "REQUIRED");
  await assertAgent(c, f.assigneeId);
  return (await c.query(
    `INSERT INTO follow_up (tenant_id, kind, partner_id, contact_id, task_id, assignee_id, subject, phone, person, due_at, resumes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.tenantId, f.kind, f.partnerId ?? null, f.contactId ?? null, f.taskId ?? null, f.assigneeId ?? null, f.subject.trim(), f.phone?.trim() ?? "", f.person?.trim() ?? "", f.dueAt, f.resumes ?? false])).rows[0].id;
}
export const FOLLOW_UPS = `SELECT f.id, f.version, f.kind, f.subject, f.phone, f.person, f.due_at AS "dueAt", f.status, f.attempts, f.result, f.closed_at AS "closedAt", f.closed_by_name AS "closedByName", f.created_by_name AS "createdByName", f.created_at AS "createdAt",
    f.assignee_id AS "assigneeId", a.display_name AS "assigneeName", f.partner_id AS "partnerId", b.name AS "partnerName", f.contact_id AS "contactId", f.task_id AS "taskId", t.number AS "taskNumber", t.title AS "taskTitle", f.status = 'open' AND f.due_at < now() AS overdue
  FROM follow_up f LEFT JOIN business_partner b ON b.id = f.partner_id LEFT JOIN task t ON t.id = f.task_id LEFT JOIN agent a ON a.id = f.assignee_id`;

/** Meldet Fälliges einmal: der zuständigen Person, sonst allen, die Tickets bearbeiten. */
async function runDue(c: Client, job: Job) {
  const { rows } = await c.query("SELECT f.id, f.kind, f.subject, f.assignee_id, f.due_at, f.resumes, f.task_id, b.name AS partner FROM follow_up f LEFT JOIN business_partner b ON b.id = f.partner_id WHERE f.status = 'open' AND f.notified_at IS NULL AND f.due_at <= now() ORDER BY f.due_at LIMIT 500 FOR UPDATE OF f SKIP LOCKED");
  let team: string[] | undefined;
  for (const f of rows) {
    if (f.resumes) {
      const system: Principal = { ...systemPrincipal(job.tenant_id), permissions: new Set(["ticket.write"]) };
      const waits = (await c.query("SELECT 1 FROM task WHERE id = $1 AND status = 'waiting'", [f.task_id])).rowCount;
      // Läuft das Ticket längst wieder, ist auch nichts zu melden
      if (waits) await changeTicketStatus(c, system, f.task_id as string, "*", { status: "in_progress" });
      await c.query("UPDATE follow_up SET status = 'done', closed_at = now(), notified_at = now() WHERE id = $1", [f.id]);
      if (!waits) continue;
    }
    const users = f.assignee_id ? [f.assignee_id as string] : (team ??= await holders(c, "ticket.write"));
    await notify(c, job.tenant_id, "follow_up_due", `follow_up:${f.id}:${(f.due_at as Date).toISOString()}`, users, { route: "follow_ups", id: f.id, title: f.subject, kind: f.kind, partner: f.partner ?? "" });
    if (!f.resumes) await c.query("UPDATE follow_up SET notified_at = now() WHERE id = $1", [f.id]);
  }
}
export const deskJobs: Record<string, JobHandler> = { "desk.follow_up": { tx: runDue } };

export function followUpRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "ticket.internal" }, write = { permission: "ticket.create" }, tags = ["desk"];
  const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
  const lock = async (c: Client, id: string, ifMatch: string | undefined) => {
    const row = (await c.query("SELECT * FROM follow_up WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
    if (row.status !== "open") throw new AppError(409, "FOLLOW_UP_CLOSED");
    return row;
  };

  app.get("/api/v1/desk/follow-ups", {
    config: read, schema: {
      tags, summary: "Rückrufe und Wiedervorlagen, die nächste Fälligkeit zuerst; Erledigtes neueste zuerst",
      querystring: { type: "object", additionalProperties: false, properties: { status: { type: "string", enum: ["open", "done", "cancelled"] }, mine: { type: "string", enum: ["true", "false"] }, partnerId: uuid, taskId: uuid } },
    },
  }, async (req) => {
    const q = req.query as { status?: string; mine?: string; partnerId?: string; taskId?: string };
    return db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      const rows = (await c.query(
        `${FOLLOW_UPS} WHERE ($1::text IS NULL OR f.status = $1) AND (NOT $2 OR f.assignee_id = current_actor() OR f.assignee_id IS NULL) AND ($3::uuid IS NULL OR f.partner_id = $3) AND ($4::uuid IS NULL OR f.task_id = $4)
         ORDER BY f.status <> 'open', CASE WHEN f.status = 'open' THEN f.due_at END, f.closed_at DESC, f.id LIMIT 201`, [q.status ?? null, q.mine === "true", q.partnerId ?? null, q.taskId ?? null])).rows;
      return { value: rows.slice(0, 200), truncated: rows.length > 200 };
    });
  });

  app.post("/api/v1/desk/follow-ups", {
    config: write, schema: {
      tags, summary: "Rückruf oder Wiedervorlage anlegen; mit taskId folgt der Kunde aus dem Ticket",
      body: { type: "object", additionalProperties: false, required: ["kind", "subject", "dueAt"], properties: { kind: { type: "string", enum: ["callback", "reminder"] }, ...FOLLOW_UP_BODY, partnerId: nullableId, contactId: nullableId, taskId: nullableId } },
    },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as FollowUpInput;
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => {
      let partnerId = b.partnerId ?? null;
      if (b.taskId) {
        const task = (await c.query("SELECT partner_id FROM task WHERE id = $1", [b.taskId])).rows[0];
        if (!task) throw invalid("taskId", "REFERENCE_INVALID");
        partnerId = task.partner_id;
      }
      return addFollowUp(c, p, { ...b, partnerId });
    }) });
  });

  app.patch("/api/v1/desk/follow-ups/:id", {
    config: write, schema: { tags, summary: "Offenen Rückruf ändern oder verschieben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: FOLLOW_UP_BODY } },
  }, async (req, reply) => {
    const b = req.body as Partial<FollowUpInput>;
    await db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      const row = await lock(c, idOf(req), req.headers["if-match"]);
      const phone = b.phone?.trim() ?? row.phone, subject = b.subject?.trim() ?? row.subject;
      if (!subject) throw invalid("subject", "REQUIRED");
      if (row.kind === "callback" && !/\d/.test(phone)) throw invalid("phone", "REQUIRED");
      if (b.assigneeId !== row.assignee_id) await assertAgent(c, b.assigneeId);
      // Neuer Termin: wieder melden
      await c.query(
        `UPDATE follow_up SET subject = $2, phone = $3, person = $4, due_at = $5, assignee_id = $6, notified_at = CASE WHEN due_at = $5 THEN notified_at END WHERE id = $1`,
        [row.id, subject, phone, b.person?.trim() ?? row.person, b.dueAt ?? row.due_at, b.assigneeId === undefined ? row.assignee_id : b.assigneeId]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/desk/follow-ups/:id/attempt", {
    config: write, schema: { tags, summary: "Vergeblichen Versuch festhalten und neu terminieren; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["callId", "dueAt"], properties: { callId: uuid, dueAt: instant, note: line(5000) } } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as { callId: string; dueAt: string; note?: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, idOf(req), req.headers["if-match"]);
      if (row.kind !== "callback") throw new AppError(409, "FOLLOW_UP_CALL_ONLY");
      await c.query(
        `INSERT INTO service_call (id, tenant_id, partner_id, contact_id, task_id, direction, outcome, caller_number, caller_name, note, started_at, ended_at) VALUES ($1,$2,$3,$4,$5,'out','missed',$6,$7,$8,now(),now())`,
        [b.callId, p.tenantId, row.partner_id, row.contact_id, row.task_id, row.phone, row.person, b.note?.trim() ?? ""]);
      await c.query("UPDATE follow_up SET attempts = attempts + 1, due_at = $2, notified_at = NULL WHERE id = $1", [row.id, b.dueAt]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/desk/follow-ups/:id/close", {
    config: write, schema: { tags, summary: "Erledigen oder verwerfen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string", enum: ["done", "cancelled"] }, result: line(5000) } } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as { status: "done" | "cancelled"; result?: string };
    await db.asPrincipal(p, async (c) => closeFollowUp(c, p, (await lock(c, idOf(req), req.headers["if-match"])).id, b.status, b.result ?? ""));
    return reply.code(204).send();
  });
}
export const closeFollowUp = (c: Client, p: Principal, id: string, status: "done" | "cancelled", result: string) =>
  c.query("UPDATE follow_up SET status = $2, result = $3, closed_at = now(), closed_by_name = coalesce((SELECT display_name FROM app_user WHERE id = $4), '') WHERE id = $1 AND status = 'open'", [id, status, result.trim(), p.userId]);
