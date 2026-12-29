import { FINAL_STATUSES } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { effectiveMode, loadSettings, queueMail } from "../communication/mail.ts";
import { lockOpen } from "../itsm/tickets.ts";
import { create } from "../repair/intake.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { invalid } from "../supply/core.ts";

const object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties }) as const;
const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
/** Meldet sich die Oberfläche so lange nicht, gilt das Ticket dort als verlassen; sie meldet sich alle 20 Sekunden. */
const PRESENT_SECONDS = 45;

const APPROVAL = `SELECT a.id, a.version, a.question, a.status, a.note, a.contact_id AS "contactId", trim(k.first_name || ' ' || k.last_name) AS "contactName", a.asked_by_name AS "askedByName", a.created_at AS "askedAt",
  a.decided_by_name AS "decidedByName", a.decided_at AS "decidedAt", a.channel FROM task_approval a LEFT JOIN contact k ON k.id = a.contact_id`;
/** Entscheiden darf die gefragte Person, sonst wer beim Kunden genehmigen darf. */
const MAY_DECIDE = `($2 OR EXISTS (SELECT 1 FROM app_user u WHERE u.id = $3 AND lower(k.email) = lower(u.email)))`;
export const OPEN_APPROVALS = `SELECT t.id, t.number, t.title, a.created_at AS at FROM task_approval a JOIN task t ON t.id = a.task_id WHERE a.partner_id = $1 AND a.status = 'open' AND t.status NOT IN ('closed', 'rejected', 'cancelled') ORDER BY a.created_at DESC`;

const nameOf = async (c: Client, p: Principal) => ((await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name ?? "System") as string;
const WAITS = ["new", "in_progress", "waiting"];
/** Stellt auf „Wartet“; ein neues Ticket ist damit begonnen. */
export async function park(c: Client, p: Principal, id: string, waitReason: "customer" | "supplier" | "appointment") {
  const { status } = (await c.query("SELECT status FROM task WHERE id = $1", [id])).rows[0] as { status: string };
  if (!WAITS.includes(status) || status === "waiting") return;
  if (status === "new") await changeTicketStatus(c, p, id, "*", { status: "in_progress" });
  await changeTicketStatus(c, p, id, "*", { status: "waiting", waitReason });
}
const outcome = (question: string, approved: boolean, note: string) => [`${approved ? "Freigabe erteilt" : "Freigabe abgelehnt"}: ${question}`, ...(note ? [note] : [])].join("\n\n");

export function ticketTeamRoutes(app: FastifyInstance, { db, odata, config }: { db: Database; odata: ODataService; config: Config }) {
  const tags = ["tickets"], read = { permission: "ticket.internal" }, write = { permission: "ticket.write" };

  app.post("/api/v1/tickets/:id/presence", {
    config: read, logLevel: "warn", schema: { tags, summary: "Meldet, dass das Ticket offen ist oder jemand schreibt, und liefert, wer es gerade noch offen hat", params: idParams, body: object({ writing: { type: "boolean" }, leaving: { type: "boolean" } }) },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), id = idOf(req), b = req.body as { writing?: boolean; leaving?: boolean };
    return db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT partner_id FROM task WHERE id = $1", [id])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      if (b.leaving) { await c.query("DELETE FROM task_presence WHERE task_id = $1 AND user_id = $2", [id, p.userId]); return { value: [] }; }
      await c.query("INSERT INTO task_presence (tenant_id, partner_id, task_id, user_id, writing) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, task_id, user_id) DO UPDATE SET writing = excluded.writing, seen_at = now()", [p.tenantId, t.partner_id, id, p.userId, !!b.writing]);
      return { value: (await c.query(`SELECT x.user_id AS id, a.display_name AS name, x.writing FROM task_presence x JOIN agent a ON a.id = x.user_id WHERE x.task_id = $1 AND x.user_id <> $2 AND x.seen_at > now() - make_interval(secs => ${PRESENT_SECONDS}) ORDER BY x.writing DESC, a.display_name`, [id, p.userId])).rows };
    });
  });

  // ── Freigabe durch den Kunden ──
  app.get("/api/v1/tickets/:id/approvals", { config: read, schema: { tags, summary: "Freigaben, um die der Kunde zu diesem Ticket gebeten wurde", params: idParams } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), async (c) => ({ value: (await c.query(`${APPROVAL} WHERE a.task_id = $1 ORDER BY a.created_at DESC`, [idOf(req)])).rows })));
  app.post("/api/v1/tickets/:id/approvals", {
    config: write, schema: { tags, summary: "Den Kunden um eine Freigabe bitten; das Ticket wartet dann auf ihn. Mit contactId entscheidet diese Person, sonst wer beim Kunden genehmigen darf", params: idParams,
      body: object({ question: { type: "string", minLength: 1, maxLength: 2000 }, contactId: { type: ["string", "null"], format: "uuid" } }, ["question"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), id = idOf(req), b = req.body as { question: string; contactId?: string | null }, question = b.question.trim();
    if (!question) throw invalid("question", "REQUIRED");
    const made = await db.asPrincipal(p, async (c) => {
      const task = await lockOpen(c, id);
      if (!WAITS.includes(task.status as string)) throw new AppError(409, "TRANSITION_INVALID");
      if (b.contactId) {
        const contact = (await c.query("SELECT email FROM contact WHERE id = $1 AND partner_id = $2", [b.contactId, task.partner_id])).rows[0];
        if (!contact) throw invalid("contactId", "REFERENCE_INVALID");
        if (!contact.email) throw invalid("contactId", "CONTACT_NO_EMAIL");
        // Wer entscheiden soll, erhält auch die Nachrichten
        await c.query("INSERT INTO task_contact (tenant_id, partner_id, task_id, contact_id, in_copy) SELECT $1,$2,$3,$4,true WHERE $4 IS DISTINCT FROM $5::uuid ON CONFLICT (tenant_id, task_id, contact_id) DO UPDATE SET in_copy = true", [p.tenantId, task.partner_id, id, b.contactId, task.contact_id]);
      }
      const { rows } = await c.query("INSERT INTO task_approval (tenant_id, partner_id, task_id, question, contact_id, asked_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, task.partner_id, id, question, b.contactId ?? null, await nameOf(c, p)]);
      await create(odata, c, p, "TicketMessages", { TicketID: id, Body: `Bitte um Freigabe: ${question}`, Visibility: "public" }, "");
      await park(c, p, id, "customer");
      return rows[0].id as string;
    });
    return res.code(201).send({ id: made });
  });
  const lockApproval = async (c: Client, id: string) => {
    const row = (await c.query("SELECT * FROM task_approval WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    if (row.status !== "open") throw new AppError(409, "APPROVAL_DECIDED");
    return row;
  };
  const decide = (c: Client, id: string, status: string, note: string, userId: string | null, name: string, channel: string | null) =>
    c.query("UPDATE task_approval SET status = $2, note = $3, decided_by = $4, decided_by_name = $5, channel = $6, decided_at = now() WHERE id = $1", [id, status, note, userId, name, channel]);

  app.post("/api/v1/ticket-approvals/:id/record", {
    config: write, schema: { tags, summary: "Mündlich oder per E-Mail erhaltene Entscheidung eintragen oder die Bitte zurückziehen; verlangt If-Match", params: idParams,
      body: object({ decision: { type: "string", enum: ["approved", "declined", "withdrawn"] }, name: { type: "string", maxLength: 200 }, channel: { type: "string", enum: ["phone", "mail"] }, note: { type: "string", maxLength: 2000 } }, ["decision"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), b = req.body as { decision: string; name?: string; channel?: string; note?: string }, name = b.name?.trim() ?? "", note = b.note?.trim() ?? "";
    if (b.decision !== "withdrawn" && !name) throw invalid("name", "REQUIRED");
    if (b.decision !== "withdrawn" && !b.channel) throw invalid("channel", "REQUIRED");
    await db.asPrincipal(p, async (c) => {
      const row = await lockApproval(c, idOf(req));
      assertVersion(req.headers["if-match"], row.version);
      await decide(c, row.id, b.decision, note, null, b.decision === "withdrawn" ? await nameOf(c, p) : name, b.decision === "withdrawn" ? null : b.channel!);
      const { status, wait_reason: reason } = (await c.query("SELECT status, wait_reason FROM task WHERE id = $1", [row.task_id])).rows[0];
      if (FINAL_STATUSES.includes(status)) return;
      const text = b.decision === "withdrawn" ? `Bitte um Freigabe zurückgezogen: ${row.question}` : `${outcome(row.question, b.decision === "approved", note)}\n\n${name}, ${b.channel === "phone" ? "telefonisch" : "per E-Mail"}`;
      await create(odata, c, p, "TicketMessages", { TicketID: row.task_id, Body: text, Visibility: "internal" }, "");
      if (status === "waiting" && reason === "customer") await changeTicketStatus(c, p, row.task_id, "*", { status: "in_progress" });
    });
    return res.code(204).send();
  });

  const customer = { permission: "ticket.read" };
  app.get("/api/v1/portal/tickets/:id/approvals", { config: customer, schema: { tags: ["portal"], summary: "Offene und entschiedene Freigaben zu einem eigenen Anliegen", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      return elevated(c, p, async () => ({ value: (await c.query(
        `SELECT a.id, a.question, a.status, a.note, trim(k.first_name || ' ' || k.last_name) AS "contactName", a.asked_by_name AS "askedByName", a.created_at AS "askedAt", a.decided_by_name AS "decidedByName", a.decided_at AS "decidedAt", a.status = 'open' AND ${MAY_DECIDE} AS "canDecide"
         FROM task_approval a JOIN task t ON t.id = a.task_id LEFT JOIN contact k ON k.id = a.contact_id
         WHERE a.task_id = $1 AND a.partner_id = $4 AND a.status <> 'withdrawn' AND NOT (a.status = 'open' AND t.status IN ('closed', 'rejected', 'cancelled')) ORDER BY a.created_at DESC`, [idOf(req), p.permissions.has("ticket.approve"), p.userId, p.partnerId])).rows }));
    });
  });
  app.post("/api/v1/portal/tickets/:id/approvals/:approvalId/decision", {
    config: customer, schema: { tags: ["portal"], summary: "Freigabe erteilen oder ablehnen, einmal", params: { type: "object", required: ["id", "approvalId"], properties: { id: uuid, approvalId: uuid } },
      body: object({ approved: { type: "boolean" }, note: { type: "string", maxLength: 2000 } }, ["approved"]) },
  }, async (req, res) => {
    const p = requirePrincipal(req), { id, approvalId } = req.params as { id: string; approvalId: string }, b = req.body as { approved: boolean; note?: string }, note = b.note?.trim() ?? "";
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!b.approved && !note) throw invalid("note", "REQUIRED");
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const question = await elevated(c, p, async () => {
        const row = await lockApproval(c, approvalId);
        if (row.task_id !== id || row.partner_id !== p.partnerId) throw new AppError(404, "NOT_FOUND");
        const allowed = (await c.query(`SELECT 1 FROM task_approval a LEFT JOIN contact k ON k.id = a.contact_id WHERE a.id = $1 AND ${MAY_DECIDE}`, [approvalId, p.permissions.has("ticket.approve"), p.userId])).rowCount;
        if (!allowed) throw new AppError(403, "FORBIDDEN");
        await decide(c, approvalId, b.approved ? "approved" : "declined", note, p.userId, await nameOf(c, p), "portal");
        return row.question as string;
      });
      // Als Nachricht des Kunden: So läuft das Ticket weiter und das Team wird benachrichtigt wie bei jeder Antwort
      await create(odata, c, p, "TicketMessages", { TicketID: id, Body: outcome(question, b.approved, note) }, "");
    });
    return res.code(204).send();
  });

  // ── Rückfrage an Hersteller oder Dienstleister ──
  app.get("/api/v1/tickets/:id/external", { config: read, schema: { tags, summary: "Wen wir außerhalb des Kunden zu diesem Ticket gefragt haben, mit Stand", params: idParams } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), async (c) => ({ value: (await c.query(`SELECT id, name, email, asked_at AS "askedAt", answered_at AS "answeredAt" FROM task_external WHERE task_id = $1 ORDER BY asked_at DESC`, [idOf(req)])).rows })));
  app.post("/api/v1/tickets/:id/external", {
    config: write, schema: { tags, summary: "Rückfrage per E-Mail an Dritte. Der Kunde sieht sie nicht; die Antwort landet als interne Notiz am Ticket", params: idParams,
      body: object({ name: { type: "string", minLength: 1, maxLength: 200 }, email: { type: "string", maxLength: 254 }, subject: { type: "string", minLength: 1, maxLength: 200 }, body: { type: "string", minLength: 1, maxLength: 10_000 }, wait: { type: "boolean", description: "Ticket wartet danach auf den Lieferanten" } }, ["name", "email", "subject", "body"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), id = idOf(req), b = req.body as { name: string; email: string; subject: string; body: string; wait?: boolean };
    const [name, email, subject, text] = [b.name.trim(), b.email.trim().toLowerCase(), b.subject.trim(), b.body.trim()];
    for (const [field, value] of Object.entries({ name, subject, body: text })) if (!value) throw invalid(field, "REQUIRED");
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw invalid("email", "INVALID_EMAIL");
    const mailed = await db.asPrincipal(p, async (c) => {
      const task = await lockOpen(c, id), settings = await loadSettings(c);
      if (effectiveMode(settings, config) === "off") throw new AppError(409, "MAIL_OFF");
      // An den Kunden selbst geht eine Antwort, keine interne Rückfrage
      if ((await c.query("SELECT 1 FROM business_partner b WHERE b.id = $1 AND (lower(b.email) = $2 OR EXISTS (SELECT 1 FROM contact k WHERE k.partner_id = b.id AND lower(k.email) = $2) OR EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id = b.id AND lower(u.email) = $2))", [task.partner_id, email])).rowCount) throw invalid("email", "EXTERNAL_IS_CUSTOMER");
      await c.query("INSERT INTO task_external (tenant_id, partner_id, task_id, name, email) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, task_id, email) DO UPDATE SET name = excluded.name, asked_at = now(), answered_at = NULL", [p.tenantId, task.partner_id, id, name, email]);
      const messageId = await create(odata, c, p, "TicketMessages", { TicketID: id, Body: `Rückfrage an ${name} <${email}>\n\n${text}`.slice(0, 10_000), Visibility: "internal" }, "");
      const company = (await c.query("SELECT name FROM tenant WHERE id = $1", [p.tenantId])).rows[0].name as string;
      const sent = await queueMail(c, settings, config, {
        template: "external_question", eventKey: `external:${messageId}`, recipient: { address: email, name, language: null }, task: { id, partnerId: task.partner_id as string },
        values: { "company.name": company, "ticket.number": task.number as string, "message.subject": subject, "message.text": text, "sender.name": await nameOf(c, p) },
      });
      if (b.wait) await park(c, p, id, "supplier");
      return sent;
    });
    return res.code(201).send({ mailed });
  });

  // ── Nächstes Ticket ──
  app.post("/api/v1/tickets/next", {
    config: write, schema: { tags, summary: "Übernimmt das dringendste freie Ticket der eigenen Warteschlangen: zuerst nach Lösungsfrist, dann Priorität und Alter. Ohne freies Ticket ist id null" },
  }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query(
        `SELECT t.id FROM task t LEFT JOIN LATERAL (SELECT min(k.due_at) AS due FROM sla_clock k WHERE k.task_id = t.id AND k.stopped_at IS NULL AND k.paused_at IS NULL) s ON true
         WHERE t.assignee_id IS NULL AND t.status IN ('new', 'in_progress') AND (t.queue_id IS NULL OR EXISTS (SELECT 1 FROM ticket_queue_member m WHERE m.queue_id = t.queue_id AND m.user_id = $1))
         ORDER BY s.due NULLS LAST, t.priority, t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED`, [p.userId])).rows[0];
      if (!row) return { id: null };
      await c.query("UPDATE task SET assignee_id = $2 WHERE id = $1", [row.id, p.userId]);
      return { id: row.id as string };
    });
  });
}
