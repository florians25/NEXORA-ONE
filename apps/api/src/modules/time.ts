import type { FastifyInstance } from "fastify";
import { addDays, billableMinutes, localDay, splitByDay, startOfDay, TIME_KINDS, toCsv, type Issue, type TimeKind } from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid, pickLang, validationError, type Lang } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { reverseSettlement, settleTimeEntry } from "./contracts/settle.ts";
import { lockOrder } from "./orders.ts";
import { assertVersion, day, idOf, idParams, instant, uuid } from "./rest.ts";
import { loadTenant } from "./scheduling.ts";
import { followWork } from "./ticket-work-link.ts";

/** Geräteuhren dürfen dem Server so weit vorausgehen; ältere Angaben gelten als nachgetragen. */
const CLOCK_SKEW = 2 * 60_000;
const MAX_AGE = 31 * 86_400_000;

export interface Target { orderId?: string | null; taskId?: string | null; projectId?: string | null; projectItemId?: string | null; costCenterId?: string | null; activityTypeId?: string; kind?: TimeKind; description?: string; internalNote?: string; billable?: boolean }
interface Segment { kind: TimeKind; startedAt: string; endedAt: string }

const target = {
  orderId: { ...uuid, type: ["string", "null"] }, taskId: { ...uuid, type: ["string", "null"] }, activityTypeId: uuid,
  projectId: { ...uuid, type: ["string", "null"] }, projectItemId: { ...uuid, type: ["string", "null"], description: "Aufgabe im Projekt" },
  costCenterId: { ...uuid, type: ["string", "null"], description: "nur für interne Zeit; bei internen Projekten sonst die des Projekts" },
  description: { type: "string", maxLength: 2000, description: "erscheint im Leistungsnachweis" }, internalNote: { type: "string", maxLength: 2000 }, billable: { type: "boolean" },
} as const;

/** Reiht alle Zeitbefehle einer Person ein; dieselbe Sperre nutzt der Trigger auf time_segment. */
const lockPerson = (c: Client, p: Principal, userId = p.userId) => c.query("SELECT pg_advisory_xact_lock(hashtextextended('time' || $1::uuid || $2::uuid, 0))", [p.tenantId, userId]);

/** Prüft Auftrag, Ticket und Leistungsart und ergänzt Kunde und Abrechenbarkeit. */
async function resolveTarget(c: Client, t: Target) {
  if ([t.orderId, t.taskId, t.projectId].filter(Boolean).length > 1) throw validationError([{ field: "orderId", code: "INVALID_VALUE" }]);
  if (!t.activityTypeId) throw validationError([{ field: "activityTypeId", code: "REQUIRED" }]);
  const activity = (await c.query("SELECT billable, active FROM activity_type WHERE id = $1", [t.activityTypeId])).rows[0];
  if (!activity) throw new AppError(409, "REFERENCE_INVALID");
  let partnerId: string | null = null, orderStatus: string | null = null;
  if (t.orderId) {
    const order = await lockOrder(c, t.orderId);
    if (["closed", "cancelled"].includes(order.status)) throw new AppError(409, "ORDER_CLOSED");
    partnerId = order.partner_id;
    orderStatus = order.status;
  } else if (t.taskId) {
    const task = (await c.query("SELECT partner_id, status FROM task WHERE id = $1", [t.taskId])).rows[0];
    if (!task) throw new AppError(404, "NOT_FOUND");
    partnerId = task.partner_id;
  }
  let costCenterId = t.costCenterId ?? null;
  if (t.projectId) {
    const project = (await c.query("SELECT partner_id, status, cost_center_id FROM project WHERE id = $1 AND NOT template FOR SHARE", [t.projectId])).rows[0];
    if (!project) throw new AppError(404, "NOT_FOUND");
    if (project.status !== "active") throw new AppError(409, "PROJECT_TIME");
    if (t.projectItemId && !(await c.query("SELECT 1 FROM project_item WHERE id = $1 AND project_id = $2 AND kind = 'task' AND status <> 'cancelled'", [t.projectItemId, t.projectId])).rowCount) throw new AppError(409, "PROJECT_TIME");
    partnerId = project.partner_id;
    if (!partnerId) costCenterId ??= project.cost_center_id;
  } else if (t.projectItemId) throw validationError([{ field: "projectId", code: "REQUIRED" }]);
  if (t.costCenterId && partnerId) throw validationError([{ field: "costCenterId", code: "INVALID_VALUE" }]);
  if (t.costCenterId && !(await c.query("SELECT 1 FROM cost_center WHERE id = $1 AND active", [t.costCenterId])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
  return {
    orderId: t.orderId ?? null, taskId: t.taskId ?? null, projectId: t.projectId ?? null, projectItemId: t.projectItemId ?? null, costCenterId, partnerId, orderStatus, activityTypeId: t.activityTypeId, billable: partnerId !== null && (t.billable ?? activity.billable),
  };
}

/** Wer am Auftrag arbeitet, hat ihn begonnen; das Ticket dazu läuft mit. */
async function beginOrder(c: Client, p: Principal, orderId: string) {
  const before = (await c.query("SELECT status, task_id FROM service_order WHERE id = $1 AND status IN ('new', 'scheduled', 'on_hold') FOR UPDATE", [orderId])).rows[0];
  if (!before) return;
  await c.query("UPDATE service_order SET status = 'in_progress', status_note = '', lead_id = coalesce(lead_id, $2) WHERE id = $1", [orderId, p.userId]);
  await followWork(c, p, before.task_id, { kind: "service_order", id: orderId }, before.status);
}
async function insertEntry(c: Client, p: Principal, t: Target, status: "running" | "recorded", source: "timer" | "manual", startedAt: Date): Promise<string> {
  const r = await resolveTarget(c, t);
  if (status === "running" && r.orderStatus === "completed") throw new AppError(409, "ORDER_CLOSED");
  const tz = (await loadTenant(c, p)).time_zone;
  const { rows } = await c.query(
    `INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, task_id, activity_type_id, description, internal_note, billable, status, source, day, project_id, project_item_id, cost_center_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [p.tenantId, p.userId, r.partnerId, r.orderId, r.taskId, r.activityTypeId, t.description?.trim() ?? "", t.internalNote?.trim() ?? "", r.billable, status, source, localDay(startedAt.getTime(), tz), r.projectId, r.projectItemId, r.costCenterId]);
  // Wer an einer Aufgabe arbeitet, hat sie begonnen
  if (r.projectItemId) await c.query("UPDATE project_item SET status = 'in_progress', status_note = '' WHERE id = $1 AND status IN ('open', 'blocked')", [r.projectItemId]);
  // Die Anfahrt zählt noch nicht
  if (status === "running" && r.orderId && t.kind !== "travel")
    await beginOrder(c, p, r.orderId);
  return rows[0].id;
}
const openSegment = (c: Client, p: Principal, entryId: string, kind: TimeKind, from: Date) =>
  c.query("INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, p.userId, entryId, kind, from]);

/** Summen und Tag folgen immer aus den geltenden Rohabschnitten. */
async function recalculate(c: Client, p: Principal, entryId: string) {
  const tz = (await loadTenant(c, p)).time_zone;
  await c.query(
    `UPDATE time_entry e SET work_seconds = s.work, travel_seconds = s.travel, break_seconds = s.pause, day = coalesce((s.first AT TIME ZONE $2)::date, e.day)
     FROM (SELECT coalesce(sum(extract(epoch FROM ended_at - started_at)) FILTER (WHERE kind = 'work'), 0)::int AS work,
                  coalesce(sum(extract(epoch FROM ended_at - started_at)) FILTER (WHERE kind = 'travel'), 0)::int AS travel,
                  coalesce(sum(extract(epoch FROM ended_at - started_at)) FILTER (WHERE kind = 'break'), 0)::int AS pause, min(started_at) AS first
           FROM time_segment_valid WHERE entry_id = $1) s WHERE e.id = $1`, [entryId, tz]);
}

/** Abgeschlossene Zeit in der laufenden Transaktion eintragen, zum Beispiel ein Telefonat. */
export async function recordTime(c: Client, p: Principal, t: Target, segments: { kind: TimeKind; startedAt: Date; endedAt: Date }[]): Promise<string> {
  await lockPerson(c, p);
  const entryId = await insertEntry(c, p, t, "recorded", "manual", new Date(Math.min(...segments.map((s) => s.startedAt.getTime()))));
  for (const s of segments)
    await c.query("INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at, ended_at, end_received_at) VALUES ($1,$2,$3,$4,$5,$6,now())", [p.tenantId, p.userId, entryId, s.kind, s.startedAt, s.endedAt]);
  await recalculate(c, p, entryId);
  return entryId;
}

const LABELS = `u.display_name AS "userName", y.name AS activity, o.number AS "orderNumber", o.title AS "orderTitle", k.number AS "ticketNumber", k.title AS "ticketTitle", b.name AS partner,
  e.project_id AS "projectId", e.project_item_id AS "projectItemId", e.cost_center_id AS "costCenterId", j.number AS "projectNumber", j.title AS "projectTitle", i.name AS "projectItemName", z.name AS "costCenterName"`;
const JOINS = `JOIN app_user u ON u.id = e.user_id JOIN activity_type y ON y.id = e.activity_type_id
  LEFT JOIN service_order o ON o.id = e.order_id LEFT JOIN task k ON k.id = e.task_id LEFT JOIN business_partner b ON b.id = e.partner_id
  LEFT JOIN project j ON j.id = e.project_id LEFT JOIN project_item i ON i.id = e.project_item_id LEFT JOIN cost_center z ON z.id = e.cost_center_id`;
const ENTRY = `SELECT e.id, e.version, e.user_id AS "userId", e.order_id AS "orderId", e.task_id AS "taskId", e.partner_id AS "partnerId", e.activity_type_id AS "activityTypeId", e.description,
    e.internal_note AS "internalNote", e.billable, e.status, e.source, e.day::text AS day, e.work_seconds AS "workSeconds", e.travel_seconds AS "travelSeconds", e.break_seconds AS "breakSeconds",
    e.billable_minutes AS "billableMinutes", e.billing_rule AS "billingRule", e.decided_by_name AS "decidedByName", e.decided_at AS "decidedAt", e.decision_note AS "decisionNote", ${LABELS}
  FROM time_entry e ${JOINS}`;

/** Zum Projekt zählen auch Zeiten verknüpfter Aufträge und Tickets; $7 ist das Projekt. */
const PROJECT_TIME = `(e.project_id = $7 OR EXISTS (SELECT 1 FROM project_link l LEFT JOIN service_order so ON so.id = e.order_id WHERE l.project_id = $7 AND (l.order_id = e.order_id OR l.task_id = coalesce(e.task_id, so.task_id))))`;

export async function timerState(c: Client, p: Principal) {
  const settings = (await c.query("SELECT forgotten_after_minutes AS n FROM time_settings")).rows[0];
  const active = (await c.query("SELECT entry_id, kind, started_at FROM time_segment WHERE user_id = $1 AND ended_at IS NULL", [p.userId])).rows[0];
  const now = new Date();
  if (!active) return { active: null, now };
  const entry = (await c.query(`${ENTRY} WHERE e.id = $1`, [active.entry_id])).rows[0];
  const { rows: [sums] } = await c.query(
    `SELECT coalesce(sum(extract(epoch FROM ended_at - started_at)) FILTER (WHERE kind <> 'break'), 0)::int AS worked,
            coalesce(sum(extract(epoch FROM ended_at - started_at)) FILTER (WHERE kind = 'break'), 0)::int AS paused,
            (SELECT kind FROM time_segment_valid WHERE entry_id = $1 AND kind <> 'break' ORDER BY started_at DESC, seq DESC LIMIT 1) AS kind
     FROM time_segment_valid WHERE entry_id = $1`, [active.entry_id]);
  return {
    now,
    active: {
      ...entry, paused: active.kind === "break", kind: sums.kind, segmentStartedAt: active.started_at, workedSeconds: sums.worked, pausedSeconds: sums.paused,
      forgotten: now.getTime() - active.started_at.getTime() > settings.n * 60_000,
    },
  };
}

/** Erkennt Wiederholungen: gleiche UUID und gleicher Inhalt gelten als bereits ausgeführt. */
async function replayed(c: Client, p: Principal, operationId: string, action: string, payload: object): Promise<{ entryId: string | null } | null> {
  const { rows } = await c.query("SELECT user_id, entry_id, action, payload = $2::jsonb AS same FROM time_operation WHERE id = $1", [operationId, JSON.stringify(payload)]);
  if (!rows[0]) return null;
  if (rows[0].user_id !== p.userId || rows[0].action !== action || !rows[0].same) throw new AppError(409, "OPERATION_REUSED");
  return { entryId: rows[0].entry_id };
}
const remember = (c: Client, p: Principal, operationId: string, action: string, payload: object, entryId: string) =>
  c.query("INSERT INTO time_operation (id, tenant_id, user_id, action, payload, entry_id) VALUES ($1,$2,$3,$4,$5,$6)", [operationId, p.tenantId, p.userId, action, JSON.stringify(payload), entryId]);

const ACTIONS = ["start", "pause", "resume", "stop", "switch"] as const;
type Operation = Target & { id: string; action: (typeof ACTIONS)[number]; occurredAt?: string; entryId?: string };

/** Einziger Weg, den Timer zu bewegen. Beide Seiten eines Wechsels tragen denselben Zeitpunkt. */
async function applyOperation(c: Client, p: Principal, op: Operation): Promise<string> {
  const now = Date.now();
  const at = op.occurredAt ? Date.parse(op.occurredAt) : now;
  if (at > now + CLOCK_SKEW || at < now - MAX_AGE) throw validationError([{ field: "occurredAt", code: "INVALID_TIME" }]);
  const when = new Date(Math.min(at, now));
  const active = (await c.query(
    "SELECT s.id, s.entry_id, s.kind, s.started_at, e.order_id, e.task_id, e.project_id, e.project_item_id, e.cost_center_id, e.activity_type_id FROM time_segment s JOIN time_entry e ON e.id = s.entry_id WHERE s.user_id = $1 AND s.ended_at IS NULL", [p.userId])).rows[0];
  if (op.action === "start") {
    if (active) throw new AppError(409, "TIMER_ACTIVE");
    const entryId = await insertEntry(c, p, op, "running", "timer", when);
    await openSegment(c, p, entryId, op.kind === "travel" ? "travel" : "work", when);
    return entryId;
  }
  // Ein Gerät mit veraltetem Stand darf keinen anderen Timer anhalten
  if (!active || op.entryId !== active.entry_id || (op.action === "pause") === (active.kind === "break") && ["pause", "resume"].includes(op.action)) throw new AppError(409, "TIMER_STATE");
  if (when < active.started_at) throw validationError([{ field: "occurredAt", code: "INVALID_TIME" }]);
  await c.query("UPDATE time_segment SET ended_at = $2, end_received_at = now() WHERE id = $1", [active.id, when]);
  let entryId: string = active.entry_id;
  if (op.action === "pause") {
    await openSegment(c, p, entryId, "break", when);
    await c.query("UPDATE time_entry SET status = 'paused' WHERE id = $1", [entryId]);
  } else if (op.action === "resume") {
    const kind = (await c.query("SELECT kind FROM time_segment_valid WHERE entry_id = $1 AND kind <> 'break' ORDER BY started_at DESC, seq DESC LIMIT 1", [entryId])).rows[0].kind;
    await openSegment(c, p, entryId, kind, when);
    await c.query("UPDATE time_entry SET status = 'running' WHERE id = $1", [entryId]);
  } else {
    const kind = op.kind === "travel" ? "travel" : "work";
    const same = op.action === "switch" && (op.orderId ?? null) === active.order_id && (op.taskId ?? null) === active.task_id && (op.projectId ?? null) === active.project_id && (op.projectItemId ?? null) === active.project_item_id
      && (op.projectId || (op.costCenterId ?? null) === active.cost_center_id) && op.activityTypeId === active.activity_type_id;
    if (same) {
      // Nur Anfahrt ↔ Arbeit: dieselbe Buchung läuft weiter
      await openSegment(c, p, entryId, kind, when);
      await c.query("UPDATE time_entry SET status = 'running' WHERE id = $1", [entryId]);
      if (active.order_id && kind === "work")
        await beginOrder(c, p, active.order_id);
    } else {
      await c.query("UPDATE time_entry SET status = 'recorded' WHERE id = $1", [entryId]);
      if (op.action === "stop")
        await c.query("UPDATE time_entry SET description = coalesce($2, description), internal_note = coalesce($3, internal_note) WHERE id = $1", [entryId, op.description?.trim() ?? null, op.internalNote?.trim() ?? null]);
      else {
        await recalculate(c, p, entryId);
        entryId = await insertEntry(c, p, op, "running", "timer", when);
        await openSegment(c, p, entryId, kind, when);
      }
    }
  }
  await recalculate(c, p, active.entry_id);
  return entryId;
}

function validSpan(startedAt: string, endedAt: string, field = "endedAt"): Issue[] {
  const [from, to] = [Date.parse(startedAt), Date.parse(endedAt)];
  return to > from && to <= Date.now() + CLOCK_SKEW && to - from <= 7 * 86_400_000 ? [] : [{ field, code: "INVALID_TIME" }];
}

/** Gibt eine Zeit frei: rundet die abrechenbaren Minuten und übergibt sie in derselben Transaktion an Vertragsdeckung und Fakturavorrat. Ohne `userId` handelt das System. */
export async function releaseEntry(c: Client, p: Principal, e: { id: string; billable: boolean; work_seconds: number; travel_seconds: number }, note: string) {
  const s = (await c.query("SELECT * FROM time_settings")).rows[0];
  if (!note) {
    // Ein vermutlich vergessener Timer wird nicht versehentlich mit durchgewinkt
    const long = await c.query("SELECT 1 FROM time_segment_valid WHERE entry_id = $1 AND ended_at - started_at > make_interval(mins => $2)", [e.id, s.forgotten_after_minutes]);
    if (long.rowCount) throw new AppError(422, "TIME_IMPLAUSIBLE", { issues: [{ field: "note", code: "REQUIRED" }] });
  }
  const rule = { roundingMinutes: s.rounding_minutes, roundingMode: s.rounding_mode, minimumMinutes: s.minimum_minutes };
  await c.query(
    "UPDATE time_entry SET status = 'released', billable_minutes = $2, billing_rule = $3, decision_note = $4, decided_at = now(), decided_by_name = coalesce((SELECT display_name FROM app_user WHERE id = nullif($5, '')::uuid), 'System') WHERE id = $1",
    [e.id, e.billable ? billableMinutes(e.work_seconds + e.travel_seconds, rule) : 0, JSON.stringify(rule), note, p.userId]);
  await settleTimeEntry(c, p, e.id);
}

export async function timePlugin(app: FastifyInstance, { db }: { db: Database }) {
  const track = { permission: "time.track" };
  const mayReadAll = (p: Principal) => p.permissions.has("time.read") || p.permissions.has("time.approve");

  app.get("/api/v1/time/timer", { config: track, schema: { tags: ["time"], summary: "Laufender Timer. Die Dauer ergibt sich aus Zeitpunkten, nicht aus einem Zähler." } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => timerState(c, p));
  });

  app.post("/api/v1/time/operations", {
    config: track,
    schema: {
      tags: ["time"], summary: "Timer starten, pausieren, fortsetzen, stoppen oder wechseln",
      description: "Die vom Gerät erzeugte UUID macht den Befehl wiederholbar: dieselbe UUID mit gleichem Inhalt wirkt einmal, mit anderem Inhalt folgt 409. entryId nennt den Timer, den der Benutzer gesehen hat. occurredAt erlaubt nachträgliche Übertragung.",
      body: {
        type: "object", additionalProperties: false, required: ["id", "action"],
        properties: { id: uuid, action: { type: "string", enum: ACTIONS }, occurredAt: instant, entryId: uuid, kind: { type: "string", enum: ["work", "travel"] }, ...target },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const op = req.body as Operation;
    return db.asPrincipal(p, async (c) => {
      await lockPerson(c, p);
      const { id: operationId, action, ...payload } = op;
      const known = await replayed(c, p, operationId, action, payload);
      const entryId = known ? known.entryId : await applyOperation(c, p, op);
      if (!known) await remember(c, p, operationId, action, payload, entryId!);
      return { replayed: !!known, entryId, ...(await timerState(c, p)) };
    });
  });

  app.post("/api/v1/time-entries", {
    config: track,
    schema: {
      tags: ["time"], summary: "Zeit nachtragen; id ist eine vom Gerät erzeugte UUID und macht den Aufruf wiederholbar",
      body: {
        type: "object", additionalProperties: false, required: ["id", "activityTypeId", "segments"],
        properties: {
          id: uuid, ...target,
          segments: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, required: ["kind", "startedAt", "endedAt"], properties: { kind: { type: "string", enum: TIME_KINDS }, startedAt: instant, endedAt: instant } } },
        },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { id: operationId, segments, ...rest } = req.body as Target & { id: string; segments: Segment[] };
    assertValid(segments.flatMap((s) => validSpan(s.startedAt, s.endedAt)));
    if (Date.now() - Math.min(...segments.map((s) => Date.parse(s.startedAt))) > 366 * 86_400_000) throw validationError([{ field: "startedAt", code: "INVALID_TIME" }]);
    const result = await db.asPrincipal(p, async (c) => {
      await lockPerson(c, p);
      const payload = { ...rest, segments };
      const known = await replayed(c, p, operationId, "manual", payload);
      if (known) return { id: known.entryId, replayed: true };
      const entryId = await recordTime(c, p, rest, segments.map((s) => ({ kind: s.kind, startedAt: new Date(s.startedAt), endedAt: new Date(s.endedAt) })));
      await remember(c, p, operationId, "manual", payload, entryId);
      return { id: entryId, replayed: false };
    });
    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  /** Eigene Buchung oder Freigaberecht; fremde Buchungen sind sonst nicht vorhanden. */
  async function lockEntry(c: Client, p: Principal, entryId: string, ifMatch: string | undefined, decide = false) {
    const found = (await c.query("SELECT user_id FROM time_entry WHERE id = $1", [entryId])).rows[0];
    if (!found || (found.user_id !== p.userId && !(decide ? p.permissions.has("time.approve") : mayReadAll(p)))) throw new AppError(404, "NOT_FOUND");
    if (found.user_id !== p.userId && !p.permissions.has("time.approve")) throw new AppError(403, "FORBIDDEN");
    await lockPerson(c, p, found.user_id);
    const entry = (await c.query("SELECT * FROM time_entry WHERE id = $1 FOR UPDATE", [entryId])).rows[0];
    assertVersion(ifMatch, entry.version);
    return entry;
  }

  app.patch("/api/v1/time-entries/:id", {
    config: track, schema: { tags: ["time"], summary: "Angaben einer Buchung ändern, nicht die Zeitpunkte; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: target } },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const body = req.body as Target;
    await db.asPrincipal(p, async (c) => {
      const e = await lockEntry(c, p, idOf(req), req.headers["if-match"]);
      if (e.status === "released") throw new AppError(409, "TIME_RELEASED");
      const moved = body.orderId !== undefined || body.taskId !== undefined || body.projectId !== undefined;
      const kept = !moved && body.costCenterId === undefined;
      const next = await resolveTarget(c, {
        orderId: moved ? body.orderId ?? null : e.order_id, taskId: moved ? body.taskId ?? null : e.task_id, projectId: moved ? body.projectId ?? null : e.project_id,
        projectItemId: moved || body.projectItemId !== undefined ? body.projectItemId ?? null : e.project_item_id, costCenterId: kept ? e.cost_center_id : body.costCenterId ?? null, activityTypeId: body.activityTypeId ?? e.activity_type_id, billable: body.billable ?? e.billable,
      });
      await c.query(
        `UPDATE time_entry SET order_id = $2, task_id = $3, partner_id = $4, activity_type_id = $5, billable = $6, description = coalesce($7, description), internal_note = coalesce($8, internal_note), project_id = $9, project_item_id = $10, cost_center_id = $11,
                status = CASE WHEN status = 'rejected' THEN 'recorded' ELSE status END WHERE id = $1`,
        [e.id, next.orderId, next.taskId, next.partnerId, next.activityTypeId, next.billable, body.description?.trim() ?? null, body.internalNote?.trim() ?? null, next.projectId, next.projectItemId, next.costCenterId]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/time-entries/:id/corrections", {
    config: track,
    schema: {
      tags: ["time"], summary: "Rohzeit korrigieren: legt einen Folgeabschnitt mit Begründung an, das Original bleibt erhalten; verlangt If-Match", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["segmentId", "reason"],
        properties: { segmentId: uuid, kind: { type: "string", enum: TIME_KINDS }, startedAt: instant, endedAt: instant, void: { type: "boolean", description: "Abschnitt ersatzlos aufheben" }, reason: { type: "string", maxLength: 2000 } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const body = req.body as { segmentId: string; kind?: TimeKind; startedAt?: string; endedAt?: string; void?: boolean; reason: string };
    if (!body.reason.trim()) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const e = await lockEntry(c, p, idOf(req), req.headers["if-match"]);
      if (e.status === "released") throw new AppError(409, "TIME_RELEASED");
      if (e.status === "running" || e.status === "paused") throw new AppError(409, "TIMER_ACTIVE");
      const s = (await c.query("SELECT * FROM time_segment_valid WHERE id = $1 AND entry_id = $2", [body.segmentId, e.id])).rows[0];
      if (!s) throw new AppError(409, "SEGMENT_OUTDATED");
      const startedAt = body.void ? s.started_at.toISOString() : body.startedAt ?? s.started_at.toISOString();
      const endedAt = body.void ? s.ended_at.toISOString() : body.endedAt ?? s.ended_at.toISOString();
      if (!body.void) assertValid(validSpan(startedAt, endedAt));
      await c.query(
        `INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at, ended_at, end_received_at, corrects_id, void, reason) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8,$9)`,
        [p.tenantId, e.user_id, e.id, body.void ? s.kind : body.kind ?? s.kind, new Date(startedAt), new Date(endedAt), s.id, body.void ?? false, body.reason.trim()]);
      if (e.status === "rejected") await c.query("UPDATE time_entry SET status = 'recorded' WHERE id = $1", [e.id]);
      await recalculate(c, p, e.id);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/time-entries/:id/decision", {
    config: { permission: "time.approve" },
    schema: {
      tags: ["time"], summary: "Zeit freigeben, zurückweisen oder Freigabe zurücknehmen; verlangt If-Match. Erst die Freigabe rundet, und nur die abrechenbaren Minuten.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["decision"], properties: { decision: { type: "string", enum: ["release", "reject", "withdraw"] }, note: { type: "string", maxLength: 2000 } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { decision, note = "" } = req.body as { decision: "release" | "reject" | "withdraw"; note?: string };
    await db.asPrincipal(p, async (c) => {
      const e = await lockEntry(c, p, idOf(req), req.headers["if-match"], true);
      if (!(decision === "withdraw" ? e.status === "released" : e.status === "recorded")) throw new AppError(409, "TRANSITION_INVALID");
      if (decision !== "release" && !note.trim()) throw validationError([{ field: "note", code: "REQUIRED" }]);
      if (decision === "release") return releaseEntry(c, p, e, note.trim());
      await c.query(
        "UPDATE time_entry SET status = $2, billable_minutes = NULL, billing_rule = '', decision_note = $3, decided_at = now(), decided_by_name = (SELECT display_name FROM app_user WHERE id = $4) WHERE id = $1",
        [e.id, decision === "reject" ? "rejected" : "recorded", note.trim(), p.userId]);
      if (decision === "withdraw") await reverseSettlement(c, p, "time_entry", e.id, note.trim());
    });
    return reply.code(204).send();
  });

  app.get("/api/v1/time-entries", {
    config: { permission: "order.internal" },
    schema: {
      tags: ["time"], summary: "Buchungen mit Rohabschnitten; ohne das Recht time.read nur die eigenen. Summen gelten für alle Personen.",
      querystring: {
        type: "object", additionalProperties: false,
        properties: { from: day, to: day, userId: uuid, orderId: uuid, ticketId: uuid, projectId: uuid, projectItemId: uuid, status: { type: "string", enum: ["running", "paused", "recorded", "rejected", "released"] } },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const q = req.query as { from?: string; to?: string; userId?: string; orderId?: string; ticketId?: string; projectId?: string; projectItemId?: string; status?: string };
    const all = mayReadAll(p);
    if (q.userId && q.userId !== p.userId && !all) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      // Zum Ticket zählen auch die Zeiten seiner Aufträge
      const where = `($1::date IS NULL OR e.day >= $1) AND ($2::date IS NULL OR e.day <= $2) AND ($3::uuid IS NULL OR e.user_id = $3) AND ($4::uuid IS NULL OR e.order_id = $4)
        AND ($5::uuid IS NULL OR e.task_id = $5 OR e.order_id IN (SELECT id FROM service_order WHERE task_id = $5)) AND ($6::text IS NULL OR e.status = $6)
        AND ($7::uuid IS NULL OR ${PROJECT_TIME}) AND ($8::uuid IS NULL OR e.project_item_id = $8)`;
      const values = [q.from ?? null, q.to ?? null, q.userId ?? null, q.orderId ?? null, q.ticketId ?? null, q.status ?? null, q.projectId ?? null, q.projectItemId ?? null];
      const entries = (await c.query(`${ENTRY} WHERE ${where} AND ($9 OR e.user_id = $10) ORDER BY e.day DESC, e.created_at DESC LIMIT 501`, [...values, all, p.userId])).rows;
      const more = entries.length > 500;
      if (more) entries.length = 500;
      const segments = (await c.query(
        `SELECT s.id, s.entry_id AS "entryId", s.kind, s.started_at AS "startedAt", s.ended_at AS "endedAt", s.reason, s.void, s.corrects_id AS "correctsId", s.created_by_name AS "createdByName", s.created_at AS "createdAt",
                (s.start_received_at - s.started_at > interval '5 minutes' OR s.end_received_at - s.ended_at > interval '5 minutes') IS TRUE AS late,
                NOT s.void AND NOT EXISTS (SELECT 1 FROM time_segment n WHERE n.tenant_id = s.tenant_id AND n.corrects_id = s.id) AS valid
         FROM time_segment s WHERE s.entry_id = ANY($1) ORDER BY s.started_at, s.seq`, [entries.map((e) => e.id)])).rows;
      const forgotten = (await c.query("SELECT forgotten_after_minutes AS n FROM time_settings")).rows[0].n * 60_000;
      const byEntry = Map.groupBy(segments, (s) => s.entryId);
      // Ohne Leserecht auf alle Zeiten nur zu einem konkreten Vorgang Summen nennen, nie zu Personen
      const wide = all || q.orderId || q.ticketId || q.projectId;
      const totals = (await c.query(
        `SELECT coalesce(sum(e.work_seconds), 0)::int AS "workSeconds", coalesce(sum(e.travel_seconds), 0)::int AS "travelSeconds", coalesce(sum(e.break_seconds), 0)::int AS "breakSeconds",
                coalesce(sum(e.billable_minutes), 0)::int AS "billableMinutes", count(*)::int AS count FROM time_entry e WHERE ${where} AND ($9 OR e.user_id = $10) AND e.status <> 'rejected'`,
        [...values, !!wide, p.userId])).rows[0];
      return {
        value: entries.map((e) => {
          const own = byEntry.get(e.id) ?? [];
          return {
            ...e, segments: own, corrected: own.some((s) => s.correctsId), late: own.some((s) => s.late && s.valid),
            implausible: own.some((s) => s.valid && (s.endedAt ?? new Date()).getTime() - s.startedAt.getTime() > forgotten),
          };
        }), more, totals,
      };
    });
  });

  // ── Export ──
  const STATUS: Record<string, [string, string]> = { running: ["läuft", "running"], paused: ["pausiert", "paused"], recorded: ["erfasst", "recorded"], rejected: ["abgelehnt", "rejected"], released: ["freigegeben", "released"] };
  const HEADER: Record<Lang, string[]> = {
    de: ["Person", "Tag", "Vorgang", "Bezeichnung", "Kunde", "Leistungsart", "Beschreibung", "Arbeit (Stunden)", "Anfahrt (Stunden)", "Pause (Stunden)", "Abrechenbar", "Abrechenbar (Stunden)", "Status"],
    en: ["Person", "Day", "Reference", "Title", "Customer", "Activity", "Description", "Work (hours)", "Travel (hours)", "Break (hours)", "Billable", "Billable (hours)", "Status"],
  };
  app.get("/api/v1/time-entries/export", {
    config: { permission: "order.internal" },
    schema: {
      tags: ["time"], summary: "Buchungen eines Zeitraums als CSV; ohne das Recht time.read nur die eigenen. Interne Notizen fehlen.",
      querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: day, to: day, userId: uuid, status: { type: "string", enum: Object.keys(STATUS) } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), q = req.query as { from: string; to: string; userId?: string; status?: string }, all = mayReadAll(p), lang = pickLang(req.headers["accept-language"]), i = lang === "en" ? 1 : 0;
    if (q.userId && q.userId !== p.userId && !all) throw new AppError(403, "FORBIDDEN");
    const rows = await db.asPrincipal(p, async (c) => (await c.query(
      `${ENTRY} WHERE e.day BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR e.user_id = $3) AND ($4::text IS NULL OR e.status = $4) ORDER BY lower(u.display_name), e.day, e.created_at LIMIT 20001`,
      [q.from, q.to, q.userId ?? (all ? null : p.userId), q.status ?? null])).rows);
    if (rows.length > 20_000) throw new AppError(422, "TIMES_TOO_MANY");
    const hours = (minutes: number) => { const n = (minutes / 60).toFixed(2); return i ? n : n.replace(".", ","); };
    const csv = toCsv([HEADER[lang], ...rows.map((e) => [
      e.userName, i ? e.day : e.day.split("-").reverse().join("."), e.orderNumber ?? e.ticketNumber ?? e.projectNumber ?? "", e.orderTitle ?? e.ticketTitle ?? [e.projectTitle, e.projectItemName].filter(Boolean).join(" · ") ?? "",
      e.partner ?? "", e.activity, e.description, hours(e.workSeconds / 60), hours(e.travelSeconds / 60), hours(e.breakSeconds / 60), e.billable ? ["ja", "yes"][i]! : ["nein", "no"][i]!, hours(e.billableMinutes ?? 0), STATUS[e.status]![i]!,
    ])]), name = `zeiten-${q.from}-${q.to}.csv`;
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"; filename*=UTF-8''${name}`).send(`\uFEFF${csv}`);
  });

  app.get("/api/v1/time/days", {
    config: { permission: "order.internal" },
    schema: {
      tags: ["time"], summary: "Arbeits-, Reise- und Pausenzeit je Kalendertag; Buchungen über Mitternacht werden geteilt",
      querystring: { type: "object", additionalProperties: false, required: ["from"], properties: { from: day, days: { type: "string", pattern: "^([1-9]|[12]\\d|3[01])$" }, userId: uuid } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const q = req.query as { from: string; days?: string; userId?: string };
    const userId = q.userId ?? p.userId;
    if (userId !== p.userId && !mayReadAll(p)) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const tz = (await loadTenant(c, p)).time_zone;
      const dates = Array.from({ length: Number(q.days ?? 7) }, (_, i) => addDays(q.from, i));
      const [from, to] = [startOfDay(dates[0]!, tz), startOfDay(addDays(dates.at(-1)!, 1), tz)];
      const { rows } = await c.query(
        `SELECT s.kind, s.started_at, coalesce(s.ended_at, now()) AS ended_at FROM time_segment_valid s JOIN time_entry e ON e.id = s.entry_id
         WHERE s.user_id = $1 AND s.started_at < $3 AND coalesce(s.ended_at, now()) > $2 AND e.status <> 'rejected'`, [userId, new Date(from), new Date(to)]);
      const sums = new Map(dates.map((d) => [d, { day: d, work: 0, travel: 0, break: 0 }]));
      for (const s of rows)
        for (const part of splitByDay(s.started_at.getTime(), s.ended_at.getTime(), tz)) {
          const sum = sums.get(part.day);
          if (sum) sum[s.kind as TimeKind] += (part.to - part.from) / 1000;
        }
      return { value: [...sums.values()].map((s) => ({ ...s, work: Math.round(s.work), travel: Math.round(s.travel), break: Math.round(s.break) })) };
    });
  });

  app.get("/api/v1/time/people", {
    config: { permission: "time.read" }, schema: { tags: ["time"], summary: "Personen für den Filter der Zeitübersicht" },
  }, async (req) => {
    const p = requirePrincipal(req);
    return { value: (await db.asPrincipal(p, (c) => c.query("SELECT id, display_name AS name FROM agent WHERE active ORDER BY lower(display_name)"))).rows };
  });
}
