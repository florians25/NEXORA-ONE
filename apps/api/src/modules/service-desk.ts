import type { FastifyInstance } from "fastify";
import { addBusinessTime, allowedTransitions, isValidWeeklyHours, TICKET_OUTCOMES, TICKET_STATUSES, type TicketOutcome, validateStatusChange, WAIT_REASONS, type Issue, type StatusChange } from "@nexora/domain";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { syncClocks } from "./sla.ts";
import { openWork } from "./ticket-work-link.ts";

const uuid = { type: "string", format: "uuid" } as const;
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const actor = (p: Principal) => ({ external: p.partnerId !== null, permissions: p.permissions });

function assertVersion(ifMatch: string | undefined, version: number) {
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== "*" && ifMatch !== `W/"${version}"`) throw new AppError(412, "CONFLICT_VERSION");
}

const minutes = { type: "array", minItems: 4, maxItems: 4, items: { type: "integer", minimum: 1, maximum: 100_000 } } as const;
const policyBody = {
  type: "object", additionalProperties: false,
  required: ["name", "isDefault", "hours", "observeHolidays", "closedDays", "responseMinutes", "resolutionMinutes", "pauseReasons"],
  properties: {
    name: { type: "string", maxLength: 100 }, isDefault: { type: "boolean" },
    hours: { type: "object", description: "Wochentag 1 (Montag) bis 7 → Liste von [\"HH:MM\", \"HH:MM\"]" },
    observeHolidays: { type: "boolean" }, closedDays: { type: "array", maxItems: 100, uniqueItems: true, items: { type: "string", format: "date" } },
    responseMinutes: minutes, resolutionMinutes: minutes,
    pauseReasons: { type: "array", uniqueItems: true, items: { type: "string", enum: WAIT_REASONS } },
  },
} as const;
interface PolicyBody {
  name: string; isDefault: boolean; hours: unknown; observeHolidays: boolean; closedDays: string[];
  responseMinutes: number[]; resolutionMinutes: number[]; pauseReasons: string[];
}
const POLICY = `SELECT id, name, is_default AS "isDefault", hours, observe_holidays AS "observeHolidays", closed_days::text[] AS "closedDays",
  response_minutes AS "responseMinutes", resolution_minutes AS "resolutionMinutes", pause_reasons AS "pauseReasons", version FROM sla_policy`;

/** Zeiten sind gültig und so bemessen, dass jedes Ziel erreichbar bleibt. */
function hoursFeasible(b: PolicyBody): boolean {
  if (!isValidWeeklyHours(b.hours)) return false;
  try {
    addBusinessTime(Date.now(), Math.max(...b.responseMinutes, ...b.resolutionMinutes) * 2 * 60_000,
      { hours: b.hours, timeZone: "UTC", state: null, observeHolidays: b.observeHolidays, closedDays: b.closedDays });
    return true;
  } catch { return false; }
}

/** Einziger Weg für Statuswechsel: Einzelbefehl, gesammelte Lösung, Zusammenführen und automatisches Schließen. */
export async function changeTicketStatus(c: Client, p: Principal, id: string, ifMatch: string | undefined, change: StatusChange & { cause?: string | undefined; outcome?: TicketOutcome | undefined }) {
  if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
  await elevated(c, p, async () => {
    const task = (await c.query("SELECT * FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0];
    assertVersion(ifMatch, task.version);
    if (!allowedTransitions(task.type, task.status, actor(p)).includes(change.status)) throw new AppError(409, "TRANSITION_INVALID");
    if (p.partnerId && (change.cause !== undefined || change.outcome)) throw new AppError(403, "FORBIDDEN");
    if (change.outcome && change.status !== "resolved") assertValid([{ field: "outcome", code: "INVALID_VALUE" }]);
    assertValid(validateStatusChange(task.status, change));
    if (change.status === "resolved" && (await c.query("SELECT 1 FROM task WHERE parent_id = $1 AND status NOT IN ('resolved', 'closed', 'rejected', 'cancelled') LIMIT 1", [id])).rowCount) throw new AppError(409, "CHILDREN_OPEN");
    await c.query(
      `UPDATE task SET status = $2, wait_reason = $3, unanswered = $6 AND $2 = 'in_progress',
              assignee_id = coalesce(assignee_id, $4),
              resolution = CASE WHEN $2 = 'resolved' THEN $5 ELSE resolution END,
              outcome = CASE WHEN $2 = 'resolved' THEN $7 ELSE outcome END,
              resolved_at = CASE WHEN $2 = 'resolved' THEN now() WHEN $2 = 'closed' THEN resolved_at END,
              closed_at = CASE WHEN $2 IN ('closed', 'rejected', 'cancelled') THEN now() END
       WHERE id = $1`,
      // Wer beginnt, ist zuständig, solange niemand anderes eingetragen ist
      [id, change.status, change.status === "waiting" ? change.waitReason : null, !p.partnerId && change.status === "in_progress" ? p.userId || null : null,
        change.resolution?.trim() ?? "", p.partnerId !== null || (task.unanswered && change.status === "in_progress"), change.outcome ?? null]);
    if (task.type === "request" && change.status === "approval")
      await c.query("UPDATE service_request SET approval = 'pending', approval_by = NULL, approval_by_name = '', approval_at = NULL WHERE id = $1", [id]);
    if (task.status === "approval" && change.status !== "cancelled")
      await c.query(
        `UPDATE service_request SET approval = $2, approval_by = $3, approval_at = now(), approval_by_name = (SELECT display_name FROM app_user WHERE id = $3) WHERE id = $1`,
        [id, change.status === "rejected" ? "rejected" : "approved", p.userId]);
    if (task.type === "incident" && change.cause !== undefined) await c.query("UPDATE incident SET cause = $2 WHERE id = $1", [id, change.cause.trim()]);
    const answered = !p.partnerId && !!p.userId && !!change.note?.trim();
    if (change.note?.trim())
      await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, body) VALUES ($1,$2,$3,$4)", [p.tenantId, task.partner_id, id, change.note.trim()]);
    if (answered) await c.query("UPDATE task SET unanswered = false WHERE id = $1 AND unanswered", [id]);
    await syncClocks(c, id, answered);
  });
}

/** Setzt oder entfernt den eigenen Status; den festen Status dahinter wechselt der Befehl bei Bedarf mit. */
async function setTicketState(c: Client, p: Principal, id: string, ifMatch: string | undefined, stateId: string | null) {
  const task = (await c.query("SELECT status, wait_reason, version FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!task) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, task.version);
  if (!["new", "in_progress", "waiting"].includes(task.status)) throw new AppError(409, "TRANSITION_INVALID");
  if (!stateId) { await c.query("UPDATE task SET state_id = NULL WHERE id = $1", [id]); return; }
  const state = (await c.query("SELECT status, wait_reason FROM ticket_state WHERE id = $1 AND active", [stateId])).rows[0];
  if (!state) throw new AppError(409, "REFERENCE_INVALID");
  if (state.status !== task.status) await changeTicketStatus(c, p, id, "*", { status: state.status, ...(state.wait_reason ? { waitReason: state.wait_reason } : {}) });
  await c.query("UPDATE task SET state_id = $2, wait_reason = $3 WHERE id = $1", [id, stateId, state.wait_reason]);
  await elevated(c, p, () => syncClocks(c, id, false));
}

/** Service Desk: Statuswechsel als Kommando, Kennzahlen und SLA-Regeln. */
export async function serviceDeskPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "ticket.read" };

  app.get("/api/v1/tickets/:id/transitions", {
    config: read, schema: { tags: ["tickets"], summary: "Für den Aufrufer erlaubte Statuswechsel und noch offene Reparaturen und Serviceaufträge", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    return db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("SELECT type, status, version FROM task WHERE id = $1", [id]);
      if (!rows[0]) throw new AppError(404, "NOT_FOUND");
      return { etag: `W/"${rows[0].version}"`, value: allowedTransitions(rows[0].type, rows[0].status, actor(p)), openWork: (await openWork(c, p, [id])).get(id) ?? [] };
    });
  });

  app.post("/api/v1/tickets/:id/status", {
    config: read, // die Berechtigung hängt am Statuswechsel und wird in allowedTransitions geprüft
    schema: {
      tags: ["tickets"], summary: "Status wechseln; verlangt If-Match", params: idParams,
      body: {
        type: "object", required: ["status"], additionalProperties: false,
        properties: {
          status: { type: "string", enum: TICKET_STATUSES }, waitReason: { type: "string", enum: WAIT_REASONS },
          note: { type: "string", maxLength: 10_000, description: "Begründung; wird als öffentliche Nachricht festgehalten" },
          resolution: { type: "string", maxLength: 10_000, description: "für den Kunden sichtbar" },
          cause: { type: "string", maxLength: 10_000, description: "interne Ursache, nur Incident" },
          outcome: { type: "string", enum: TICKET_OUTCOMES, description: "Abschlussart beim Lösen, nur intern" },
        },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    const change = req.body as StatusChange & { cause?: string; outcome?: TicketOutcome };
    await db.asPrincipal(p, (c) => changeTicketStatus(c, p, id, req.headers["if-match"], change));
    return reply.code(204).send();
  });

  app.post("/api/v1/tickets/:id/state", {
    config: { permission: "ticket.write" },
    schema: {
      tags: ["tickets"], summary: "Eigenen Status setzen oder mit null entfernen; wechselt den festen Status dahinter mit. Verlangt If-Match", params: idParams,
      body: { type: "object", required: ["stateId"], additionalProperties: false, properties: { stateId: { type: ["string", "null"], format: "uuid" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => setTicketState(c, p, (req.params as { id: string }).id, req.headers["if-match"], (req.body as { stateId: string | null }).stateId));
    return reply.code(204).send();
  });

  app.get("/api/v1/tickets/summary", { config: read, schema: { tags: ["tickets"], summary: "Kennzahlen für die Startseite" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const open = "status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')";
      const { rows } = await c.query(
        `SELECT count(*) FILTER (WHERE ${open})::int AS open, count(*) FILTER (WHERE status = 'resolved')::int AS resolved,
                count(*) FILTER (WHERE status = 'approval')::int AS approval,
                count(*) FILTER (WHERE wait_reason = 'customer')::int AS "waitingCustomer",
                count(*) FILTER (WHERE ${open} AND assignee_id = current_actor())::int AS mine, count(*) FILTER (WHERE ${open} AND assignee_id IS NULL)::int AS unassigned,
                count(*) FILTER (WHERE due_at < now())::int AS overdue, count(*) FILTER (WHERE unanswered AND ${open})::int AS unanswered FROM task`);
      const { open: total, resolved, approval, waitingCustomer, ...staff } = rows[0];
      return { open: total, resolved, approval, waitingCustomer, ...(p.permissions.has("ticket.internal") ? staff : {}) };
    });
  });

  // ── SLA-Regeln ──
  const manage = { permission: "tenant.write" };
  app.get("/api/v1/sla-policies", { config: { permission: "partner.internal" }, schema: { tags: ["sla"], summary: "SLA-Regeln mit Geschäftszeiten und Zielen" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${POLICY} ORDER BY is_default DESC, lower(name)`))).rows,
  }));

  async function save(c: Client, p: Principal, body: PolicyBody, id: string | null) {
    const issues: Issue[] = [];
    if (!body.name.trim()) issues.push({ field: "name", code: "REQUIRED" });
    if (!hoursFeasible(body)) issues.push({ field: "hours", code: "INVALID_HOURS" });
    assertValid(issues);
    if (body.isDefault) await c.query("UPDATE sla_policy SET is_default = false WHERE is_default AND id IS DISTINCT FROM $1", [id]);
    const values = [body.name.trim(), body.isDefault, JSON.stringify(body.hours), body.observeHolidays, body.closedDays, body.responseMinutes, body.resolutionMinutes, body.pauseReasons];
    const { rows } = id
      ? await c.query(
          `UPDATE sla_policy SET name=$1, is_default=$2, hours=$3, observe_holidays=$4, closed_days=$5, response_minutes=$6, resolution_minutes=$7, pause_reasons=$8
           WHERE id = $9 RETURNING id`, [...values, id])
      : await c.query(
          `INSERT INTO sla_policy (name, is_default, hours, observe_holidays, closed_days, response_minutes, resolution_minutes, pause_reasons, tenant_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [...values, p.tenantId]);
    return (await c.query(`${POLICY} WHERE id = $1`, [rows[0].id])).rows[0];
  }
  app.post("/api/v1/sla-policies", { config: manage, schema: { tags: ["sla"], summary: "SLA-Regel anlegen", body: policyBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => save(c, p, req.body as PolicyBody, null)));
  });
  app.put("/api/v1/sla-policies/:id", {
    config: manage, schema: { tags: ["sla"], summary: "SLA-Regel ändern; verlangt If-Match. Laufende Fristen folgen beim nächsten Ereignis am Ticket.", params: idParams, body: policyBody },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    const body = req.body as PolicyBody;
    return db.asPrincipal(p, async (c) => {
      const current = (await c.query("SELECT is_default, version FROM sla_policy WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!current) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], current.version);
      if (current.is_default && !body.isDefault) throw new AppError(422, "DEFAULT_REQUIRED");
      return save(c, p, body, id);
    });
  });
}
