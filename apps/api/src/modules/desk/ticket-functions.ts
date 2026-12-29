import { FINAL_STATUSES } from "@nexora/domain";
import type { FastifyInstance, FastifyReply } from "fastify";
import { audit, elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal, type Job, type JobHandler } from "../communication/jobs.ts";
import { holders, notify, notifyLater, type Notice } from "../itsm/processes.ts";
import { applySteps, lockOpen, replyValues } from "../itsm/tickets.ts";
import { paperTenant } from "../letterhead.ts";
import { create } from "../repair/intake.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { syncClocks } from "../sla.ts";
import { invalid } from "../supply/core.ts";
import { renderTicket, type TicketPaper } from "./ticket-pdf.ts";
import { reply, type ReplyInput } from "./ticket-work.ts";

const object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties }) as const;
const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
const nameOf = async (c: Client, p: Principal) => ((await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name ?? "System") as string;
const exists = async (c: Client, id: string) => { if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND"); };
const DONE = ["resolved", ...FINAL_STATUSES];

// ── Makros ──
const MACRO = `SELECT m.*, q.name AS queue, a.display_name AS assignee, a.active AS assignee_active, g.name AS tag, s.name AS steps, s.active AS steps_active
  FROM ticket_macro m LEFT JOIN ticket_queue q ON q.id = m.set_queue_id LEFT JOIN agent a ON a.id = m.set_assignee_id LEFT JOIN ticket_tag g ON g.id = m.set_tag_id LEFT JOIN step_template s ON s.id = m.step_template_id`;

/** Alles oder nichts: erst Einordnung und Aufgaben, dann Nachricht und Status, damit die Folge schon am richtigen Ort gilt. */
async function runMacro(odata: ODataService, c: Client, p: Principal, id: string, macroId: string, ifMatch: string | undefined, text: string | undefined) {
  const task = await lockOpen(c, id);
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== `W/"${task.version}"`) throw new AppError(412, "CONFLICT_VERSION");
  const m = (await c.query(`${MACRO} WHERE m.id = $1 AND m.active`, [macroId])).rows[0];
  if (!m) throw new AppError(404, "NOT_FOUND");
  const assignee = m.assign_me ? p.userId : m.assignee_active ? m.set_assignee_id : null;
  if (assignee || m.set_queue_id || m.set_priority) {
    await c.query("UPDATE task SET assignee_id = coalesce($2, assignee_id), queue_id = coalesce($3, queue_id), priority = coalesce($4, priority) WHERE id = $1", [id, assignee, m.set_queue_id, m.set_priority]);
    if (m.set_priority && m.set_priority !== task.priority) await syncClocks(c, id);
  }
  if (m.set_tag_id) await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [p.tenantId, task.partner_id, id, m.set_tag_id]);
  if (m.step_template_id && m.steps_active) await applySteps(c, p, { id, partner_id: task.partner_id as string }, m.step_template_id);
  const body = (text ?? (await replyValues(c, p, id)).fill(m.body)).trim();
  const version = (await c.query("SELECT version FROM task WHERE id = $1", [id])).rows[0].version as number;
  if (body) await reply(odata, c, p, id, `W/"${version}"`, { body, visibility: m.visibility, ...(m.next_status ? { status: m.next_status } : {}), ...(m.wait_reason ? { waitReason: m.wait_reason } : {}), ...(m.outcome ? { outcome: m.outcome } : {}) } as ReplyInput);
  else if (m.next_status === "resolved") throw invalid("body", "REQUIRED");
  else if (m.next_status) await moveTo(c, p, id, m.next_status, m.wait_reason);
}
/** Statuswechsel ohne Nachricht; steht das Ticket schon dort, bleibt es. */
async function moveTo(c: Client, p: Principal, id: string, status: "in_progress" | "waiting", waitReason: "customer" | "supplier" | "appointment" | null) {
  const now = (await c.query("SELECT status FROM task WHERE id = $1", [id])).rows[0].status as string;
  if (now === status) return;
  if (now === "new" && status === "waiting") await changeTicketStatus(c, p, id, "*", { status: "in_progress" });
  await changeTicketStatus(c, p, id, "*", { status, ...(waitReason ? { waitReason } : {}) });
}

// ── Geplant senden ──
const OUTBOX = `SELECT x.id, x.version, x.body, x.send_at AS "sendAt", x.status, x.hold_reason AS "holdReason", x.author_name AS "authorName", x.created_at AS "createdAt" FROM task_outbox x WHERE x.status IN ('planned', 'held')`;
const schedule = (c: Client, tenantId: string, id: string, at: string) =>
  c.query("INSERT INTO job (tenant_id, kind, key, ref_id, run_at) VALUES ($1,'desk.outbox',$2,$3,$4) ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = excluded.run_at, attempts = 0, finished_at = NULL", [tenantId, `desk.outbox:${id}:${new Date(at).toISOString()}`, id, at]);

/** Sendet unter dem Namen der Person, die geplant hat. Hat sich die Lage geändert, geht nichts hinaus und sie erfährt den Grund. */
async function sendPlanned(c: Client, job: Job, odata: ODataService) {
  const x = (await c.query("SELECT x.*, t.status AS task_status, t.number, t.title FROM task_outbox x JOIN task t ON t.id = x.task_id WHERE x.id = $1 AND x.status = 'planned' FOR UPDATE OF x, t", [job.ref_id])).rows[0];
  // Verworfen oder verschoben: dann gibt es eine eigene Aufgabe für den neuen Termin
  if (!x || new Date(x.send_at as string).getTime() > Date.now()) return;
  const author = (await c.query("SELECT 1 FROM agent WHERE id = $1 AND active", [x.author_id])).rowCount;
  const wrote = (await c.query("SELECT 1 FROM task_message WHERE task_id = $1 AND from_customer AND created_at > $2 LIMIT 1", [x.task_id, x.created_at])).rowCount;
  const reason = !author ? "author_gone" : DONE.includes(x.task_status) ? "ticket_done" : wrote ? "customer_wrote" : null;
  if (reason) {
    await c.query("UPDATE task_outbox SET status = 'held', hold_reason = $2 WHERE id = $1", [x.id, reason]);
    await notify(c, job.tenant_id, "ticket_held", `ticket_held:${x.id}:${job.id}`, author ? [x.author_id] : await holders(c, "ticket.write"), { route: "ticket", id: x.task_id, number: x.number, title: x.title, reason });
    return;
  }
  const p: Principal = { ...systemPrincipal(job.tenant_id), userId: x.author_id, permissions: new Set(["ticket.read", "ticket.create", "ticket.write", "ticket.internal"]) };
  await c.query("SELECT set_config('app.user_id', $1, true)", [x.author_id]);
  const messageId = await create(odata, c, p, "TicketMessages", { TicketID: x.task_id, Body: x.body, Visibility: "public" }, "");
  await c.query("UPDATE task_outbox SET status = 'sent', message_id = $2 WHERE id = $1", [x.id, messageId]);
  await c.query("SELECT set_config('app.user_id', '', true)");
}
export const outboxJobs = (odata: ODataService): Record<string, JobHandler> => ({ "desk.outbox": { tx: (c, job) => sendPlanned(c, job, odata) } });

// ── Eskalation ──
async function escalate(c: Client, p: Principal, id: string, reason: string) {
  const task = await lockOpen(c, id), customer = p.partnerId !== null;
  if (task.status === "resolved") throw new AppError(409, "TRANSITION_INVALID");
  if (task.escalated_at) throw new AppError(409, "ALREADY_ESCALATED");
  const name = await nameOf(c, p);
  const { rows } = await c.query("INSERT INTO task_escalation (tenant_id, partner_id, task_id, reason, from_customer, raised_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, task.partner_id, id, reason, customer, name]);
  // Zuständige, Beobachter und das Team der Warteschlange; ist niemand davon da, alle, die Tickets bearbeiten
  const near = (await c.query(
    `SELECT DISTINCT a.id FROM agent a WHERE a.active AND a.id IS DISTINCT FROM $2::uuid AND (a.id = $3 OR a.id IN (SELECT user_id FROM task_watcher WHERE task_id = $1) OR a.id IN (SELECT user_id FROM ticket_queue_member WHERE queue_id = $4))`,
    [id, p.userId || null, task.assignee_id, task.queue_id])).rows.map((r) => r.id as string);
  const users = near.length ? near : (await holders(c, "ticket.write")).filter((u) => u !== p.userId);
  const data: Notice = { route: "ticket", id, number: task.number as string, title: task.title as string, actor: name, kind: customer ? "customer" : "team" };
  await notifyLater(c, p, "ticket_escalated", `ticket_escalated:${rows[0].id}`, users, data);
  return rows[0].id as string;
}

// ── Ticketbericht ──
async function paper(c: Client, p: Principal, id: string, withInternal: boolean): Promise<TicketPaper> {
  const t = (await c.query(
    `SELECT t.number, t.title, t.type, t.status, t.wait_reason AS "waitReason", t.priority, t.description, t.resolution, t.created_at AS "createdAt", t.created_by_name AS "createdBy", t.resolved_at AS "resolvedAt", b.name AS partner, b.number AS "customerNumber",
       coalesce(trim(k.first_name || ' ' || k.last_name), '') AS contact, coalesce(s.name, '') AS site, coalesce(s.street, '') AS street, trim(coalesce(s.postal_code, '') || ' ' || coalesce(s.city, '')) AS city
     FROM task t JOIN business_partner b ON b.id = t.partner_id LEFT JOIN contact k ON k.id = t.contact_id LEFT JOIN site s ON s.id = t.site_id WHERE t.id = $1`, [id])).rows[0];
  const messages = (await c.query(`SELECT created_at AS at, author_name AS name, from_customer AS customer, visibility, body FROM task_message WHERE task_id = $1 AND (visibility = 'public' OR $2) ORDER BY seq`, [id, withInternal])).rows;
  const devices = (await c.query("SELECT i.number, i.name, i.serial_number AS serial FROM task_ci x JOIN configuration_item i ON i.id = x.ci_id WHERE x.task_id = $1 ORDER BY i.number", [id])).rows;
  return { ...t, messages, devices, internal: withInternal, printedBy: await nameOf(c, p), tenant: await paperTenant(c, p) };
}
const send = (res: FastifyReply, name: string, file: Buffer) =>
  res.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").send(file);

export function ticketFunctionRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  const tags = ["tickets"], read = { permission: "ticket.internal" }, write = { permission: "ticket.write" };

  app.get("/api/v1/tickets/:id/macros", { config: write, schema: { tags, summary: "Makros für dieses Ticket mit ausgefülltem Text und ihren Wirkungen; passende Kategorie zuerst", params: idParams } }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const { fill, categoryId } = await replyValues(c, p, idOf(req));
      const { rows } = await c.query(`${MACRO} WHERE m.active AND (m.category_id IS NULL OR m.category_id = $1) ORDER BY m.category_id NULLS LAST, lower(m.name)`, [categoryId]);
      return { value: rows.map((m) => ({ id: m.id, name: m.name, body: fill(m.body), visibility: m.visibility, nextStatus: m.next_status, waitReason: m.wait_reason, outcome: m.outcome, assignMe: m.assign_me, assignee: m.assignee_active ? m.assignee : null, queue: m.queue, priority: m.set_priority, tag: m.tag, steps: m.steps_active ? m.steps : null })) };
    });
  });
  app.post("/api/v1/tickets/:id/macros/:macroId", {
    config: write, schema: { tags, summary: "Makro ausführen, alle Schritte zusammen; verlangt If-Match. Mit body ersetzt der übergebene Text den des Makros", params: { type: "object", required: ["id", "macroId"], properties: { id: uuid, macroId: uuid } }, body: object({ body: { type: "string", maxLength: 10_000 } }) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), { id, macroId } = req.params as { id: string; macroId: string };
    await db.asPrincipal(p, (c) => runMacro(odata, c, p, id, macroId, req.headers["if-match"], (req.body as { body?: string }).body));
    return res.code(204).send();
  });

  app.get("/api/v1/tickets/:id/extras", { config: read, schema: { tags, summary: "Geplante und zurückgehaltene Nachrichten, angeheftete Nachrichten und Eskalationen", params: idParams } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      await exists(c, idOf(req));
      const list = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      return {
        planned: await list(`${OUTBOX} AND x.task_id = $1 ORDER BY x.send_at`),
        pins: await list(`SELECT x.message_id AS "messageId", m.body, m.author_name AS "authorName", m.created_at AS at, m.visibility, x.pinned_by_name AS "pinnedByName" FROM task_pin x JOIN task_message m ON m.id = x.message_id WHERE x.task_id = $1 ORDER BY x.created_at`),
        escalations: await list(`SELECT id, version, reason, from_customer AS "fromCustomer", raised_by_name AS "raisedByName", created_at AS at, ended_at AS "endedAt", ended_by_name AS "endedByName", end_note AS "endNote" FROM task_escalation WHERE task_id = $1 ORDER BY created_at DESC`),
      };
    }));

  const text = { type: "string", minLength: 1, maxLength: 10_000 } as const;
  const future = (at: string) => { if (new Date(at) <= new Date()) throw invalid("sendAt", "DATE_PAST"); return at; };
  app.post("/api/v1/tickets/:id/outbox", {
    config: write, schema: { tags, summary: "Antwort an den Kunden für später planen. Schreibt er vorher oder ist das Ticket dann gelöst, wird sie zurückgehalten", params: idParams, body: object({ body: text, sendAt: instant }, ["body", "sendAt"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), b = req.body as { body: string; sendAt: string };
    if (!b.body.trim()) throw invalid("body", "REQUIRED");
    future(b.sendAt);
    return res.code(201).send(await db.asPrincipal(p, async (c) => {
      const task = await lockOpen(c, idOf(req));
      if (task.status === "resolved") throw new AppError(409, "TRANSITION_INVALID");
      const { rows } = await c.query("INSERT INTO task_outbox (tenant_id, partner_id, task_id, body, send_at, author_id, author_name) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, task.partner_id, idOf(req), b.body.trim(), b.sendAt, p.userId, await nameOf(c, p)]);
      await schedule(c, p.tenantId, rows[0].id, b.sendAt);
      return { id: rows[0].id };
    }));
  });
  const lockPlanned = async (c: Client, id: string, ifMatch: string | undefined) => {
    const row = (await c.query("SELECT * FROM task_outbox WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
    if (!["planned", "held"].includes(row.status)) throw new AppError(409, "MESSAGE_NOT_PLANNED");
    return row;
  };
  app.patch("/api/v1/ticket-outbox/:id", {
    config: write, schema: { tags, summary: "Geplante Nachricht ändern oder zurückgehaltene neu planen; verlangt If-Match", params: idParams, body: object({ body: text, sendAt: instant }, ["body", "sendAt"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), b = req.body as { body: string; sendAt: string };
    if (!b.body.trim()) throw invalid("body", "REQUIRED");
    future(b.sendAt);
    await db.asPrincipal(p, async (c) => {
      const row = await lockPlanned(c, idOf(req), req.headers["if-match"]);
      const task = await lockOpen(c, row.task_id as string);
      if (task.status === "resolved") throw new AppError(409, "TRANSITION_INVALID");
      // Wer neu plant, kennt die letzte Nachricht des Kunden; ab jetzt zählt nur eine weitere. Deshalb ein neuer Eintrag
      await c.query("UPDATE task_outbox SET status = 'cancelled', hold_reason = NULL WHERE id = $1", [row.id]);
      const { rows } = await c.query("INSERT INTO task_outbox (tenant_id, partner_id, task_id, body, send_at, author_id, author_name) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, row.partner_id, row.task_id, b.body.trim(), b.sendAt, p.userId, await nameOf(c, p)]);
      await schedule(c, p.tenantId, rows[0].id, b.sendAt);
    });
    return res.code(204).send();
  });
  app.delete("/api/v1/ticket-outbox/:id", { config: write, schema: { tags, summary: "Geplante oder zurückgehaltene Nachricht verwerfen; verlangt If-Match", params: idParams } }, async (req, res) => {
    await db.asPrincipal(internal(requirePrincipal(req)), async (c) => c.query("UPDATE task_outbox SET status = 'cancelled', hold_reason = NULL WHERE id = $1", [(await lockPlanned(c, idOf(req), req.headers["if-match"])).id]));
    return res.code(204).send();
  });

  // ── Anheften ──
  const pinParams = { type: "object", required: ["id", "messageId"], properties: { id: uuid, messageId: uuid } } as const;
  app.put("/api/v1/tickets/:id/pins/:messageId", { config: write, schema: { tags, summary: "Nachricht für das Team oben anheften", params: pinParams } }, async (req, res) => {
    const p = internal(requirePrincipal(req)), { id, messageId } = req.params as { id: string; messageId: string };
    await db.asPrincipal(p, async (c) => {
      const m = (await c.query("SELECT partner_id FROM task_message WHERE id = $1 AND task_id = $2", [messageId, id])).rows[0];
      if (!m) throw new AppError(404, "NOT_FOUND");
      await c.query("INSERT INTO task_pin (tenant_id, partner_id, task_id, message_id, pinned_by_name) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [p.tenantId, m.partner_id, id, messageId, await nameOf(c, p)]);
    });
    return res.code(204).send();
  });
  app.delete("/api/v1/tickets/:id/pins/:messageId", { config: write, schema: { tags, summary: "Nachricht lösen", params: pinParams } }, async (req, res) => {
    const { id, messageId } = req.params as { id: string; messageId: string };
    await db.asPrincipal(internal(requirePrincipal(req)), (c) => c.query("DELETE FROM task_pin WHERE task_id = $1 AND message_id = $2", [id, messageId]));
    return res.code(204).send();
  });

  // ── Eskalation ──
  const reasonBody = object({ reason: { type: "string", minLength: 1, maxLength: 2000 } }, ["reason"]);
  const reasonOf = (body: unknown) => { const reason = (body as { reason: string }).reason.trim(); if (!reason) throw invalid("reason", "REQUIRED"); return reason; };
  app.post("/api/v1/tickets/:id/escalation", { config: write, schema: { tags, summary: "Ticket mit Grund eskalieren; informiert Zuständige, Beobachter und das Team", params: idParams, body: reasonBody } }, async (req, res) => {
    const p = internal(requirePrincipal(req)), reason = reasonOf(req.body);
    return res.code(201).send({ id: await db.asPrincipal(p, (c) => escalate(c, p, idOf(req), reason)) });
  });
  app.post("/api/v1/ticket-escalations/:id/end", { config: write, schema: { tags, summary: "Eskalation beenden; verlangt If-Match", params: idParams, body: object({ note: { type: "string", maxLength: 2000 } }) } }, async (req, res) => {
    const p = internal(requirePrincipal(req));
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM task_escalation WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (!row.ended_at) await c.query("UPDATE task_escalation SET ended_at = now(), ended_by_name = $2, end_note = $3 WHERE id = $1", [row.id, await nameOf(c, p), (req.body as { note?: string }).note?.trim() ?? ""]);
    });
    return res.code(204).send();
  });

  app.get("/api/v1/tickets/:id/report.pdf", {
    config: read, schema: { tags, summary: "Ticketbericht als PDF mit Meldung, Verlauf und Lösung; interne Notizen nur mit internal=true", params: idParams, querystring: object({ internal: { type: "string", enum: ["true", "false"] } }) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), withInternal = (req.query as { internal?: string }).internal === "true";
    const content = await db.asPrincipal(p, async (c) => {
      await exists(c, idOf(req));
      await audit(c, p.tenantId, p.userId, "export", "task", idOf(req), { report: "ticket", internal: withInternal });
      return paper(c, p, idOf(req), withInternal);
    });
    return send(res, content.number, await renderTicket(content));
  });

  // ── Kundenportal ──
  const external = (p: Principal) => { if (!p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
  app.get("/api/v1/portal/tickets/:id/report.pdf", { config: { permission: "ticket.read" }, schema: { tags: ["portal"], summary: "Eigenes Anliegen mit Verlauf und Lösung als PDF", params: idParams } }, async (req, res) => {
    const p = external(requirePrincipal(req));
    // Sichtbar nach eigenen Rechten, gelesen mit internem Zugriff: das Papier braucht Angaben des Anbieters. Interne Notizen bleiben draußen
    const content = await db.asPrincipal(p, async (c) => { await exists(c, idOf(req)); return elevated(c, p, () => paper(c, p, idOf(req), false)); });
    return send(res, content.number, await renderTicket(content));
  });
  app.get("/api/v1/portal/tickets/:id/escalation", { config: { permission: "ticket.read" }, schema: { tags: ["portal"], summary: "Ob der Kunde zu diesem Anliegen dringend nachgehakt hat und ob er es kann", params: idParams } }, async (req) => {
    const p = external(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT status, escalated_at FROM task WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      // Eine Eskalation des Teams ist intern: der Kunde erfährt nur von seiner eigenen
      const own = await elevated(c, p, async () => (await c.query(`SELECT created_at AS at, raised_by_name AS name FROM task_escalation WHERE task_id = $1 AND from_customer AND ended_at IS NULL`, [idOf(req)])).rows[0]);
      return { possible: !DONE.includes(t.status) && t.status !== "approval" && !own && p.permissions.has("ticket.create"), open: own ?? null };
    });
  });
  app.post("/api/v1/portal/tickets/:id/escalation", { config: { permission: "ticket.create" }, schema: { tags: ["portal"], summary: "Dringend nachhaken; der Grund steht auch als Nachricht im Verlauf", params: idParams, body: reasonBody } }, async (req, res) => {
    const p = external(requirePrincipal(req)), reason = reasonOf(req.body), id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      await exists(c, id);
      await create(odata, c, p, "TicketMessages", { TicketID: id, Body: `Dringend: ${reason}` }, "");
      await elevated(c, p, async () => {
        // Hat das Team schon eskaliert, ist das Ziel erreicht; die Nachricht steht im Verlauf
        try { await c.query("SAVEPOINT escalate"); await escalate(c, p, id, reason); }
        catch (e) {
          if (!(e instanceof AppError && e.code === "ALREADY_ESCALATED")) throw e;
          await c.query("ROLLBACK TO SAVEPOINT escalate");
          if ((await c.query("SELECT 1 FROM task_escalation WHERE task_id = $1 AND from_customer AND ended_at IS NULL", [id])).rowCount) throw e;
        }
      });
    });
    return res.code(201).send({ ok: true });
  });
}
