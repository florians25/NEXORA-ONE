import { createHmac } from "node:crypto";
import { addDays, evaluate, findStep, localDay, nextScheduleDay, nextStep, toInstant, WF_MAX_DEPTH, WF_MAX_PER_HOUR, type Expr, type WfDefinition, type WfField, type WfFieldType, type WfObject, type WfStep, type WfTrigger } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { decrypt, sha256 } from "../../crypto.ts";
import type { Client } from "../../db.ts";
import { toAppError, message, AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { outbound, OutboundError } from "../../outbound.ts";
import { currentTrace, traceparent } from "../../trace.ts";
import { systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";
import { loadSettings, queueMail } from "../communication/mail.ts";
import { notify } from "../itsm/processes.ts";
import { runAction, StepError, type StepContext } from "./actions.ts";
import { clock, fieldsOf, intersect, loadRecord, loadRecords, permissionsOf, type LoadedRecord } from "./records.ts";

const typesOf = (fields: WfField[]): Record<string, WfFieldType> => Object.fromEntries(fields.map((f) => [f.key, f.type]));
export const matches = (expr: Expr | null, record: LoadedRecord, fields: WfField[], now: Date, today: string) => evaluate(expr, record.values, typesOf(fields), now.getTime(), today);
export const endpointContext = (tenantId: string) => `${tenantId}:workflow:endpoint`;

interface Listening { id: string; name: string; version_id: string; definition: WfDefinition; published_by: string }
const CURRENT = `SELECT w.id, w.name, v.id AS version_id, v.definition, v.published_by FROM workflow w JOIN workflow_version v ON v.workflow_id = w.id AND v.number = w.current_version`;
export interface Start { workflowId: string; versionId: string; object: WfObject; record: Pick<LoadedRecord, "id" | "number" | "title">; key: string; cause: string; startedBy: string | null; parentId?: string | null; allow?: ReadonlySet<string> }

/** Legt eine Ausführung an. Gleicher Schlüssel = gleiche Ursache = kein zweiter Lauf. Liefert die Kennung oder null. */
export async function startRun(c: Client, tenantId: string, s: Start): Promise<string | null> {
  let depth = 0, stop = "";
  if (s.parentId) {
    const chain = (await c.query(
      `WITH RECURSIVE up AS (SELECT id, workflow_id, record_id, parent_id, depth FROM workflow_run WHERE id = $1 UNION ALL SELECT r.id, r.workflow_id, r.record_id, r.parent_id, r.depth FROM workflow_run r JOIN up ON r.id = up.parent_id)
       SELECT * FROM up`, [s.parentId])).rows;
    depth = (chain[0]?.depth ?? 0) + 1;
    // Eine Änderung, die der Ablauf selbst ausgelöst hat, startet ihn am selben Datensatz nicht erneut
    if (chain.some((r) => r.workflow_id === s.workflowId && r.record_id === s.record.id)) stop = "LOOP";
    else if (depth > WF_MAX_DEPTH) stop = "DEPTH";
  }
  if (!stop && s.cause !== "manual" && (await c.query("SELECT count(*)::int AS n FROM workflow_run WHERE workflow_id = $1 AND record_id = $2 AND created_at > now() - interval '1 hour' AND status <> 'skipped'", [s.workflowId, s.record.id])).rows[0].n >= WF_MAX_PER_HOUR) stop = "RATE";
  const { rows } = await c.query(
    `INSERT INTO workflow_run (tenant_id, workflow_id, version_id, object, record_id, number, title, trigger_key, cause, started_by, started_by_name, parent_id, depth, status, error, finished_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, coalesce((SELECT display_name FROM app_user WHERE id = $10), 'System'), $11,$12,$13,$14, CASE WHEN $13 = 'skipped' THEN now() END) ON CONFLICT (tenant_id, workflow_id, trigger_key) DO NOTHING RETURNING id`,
    [tenantId, s.workflowId, s.versionId, s.object, s.record.id, s.record.number, s.record.title, s.key, s.cause, s.startedBy, s.parentId ?? null, depth, stop ? "skipped" : "running", stop]);
  if (!rows[0]) return null;
  if (stop) await c.query("INSERT INTO workflow_run_step (tenant_id, run_id, step_id, kind, result, detail) VALUES ($1,$2,'trigger','trigger','skipped',$3)", [tenantId, rows[0].id, JSON.stringify({ info: stop })]);
  else await schedule(c, tenantId, rows[0].id, 1, { after: null });
  return rows[0].id;
}
interface Continue { after?: string | null; retry?: string; outcome?: boolean }
async function schedule(c: Client, tenantId: string, runId: string, seq: number, from: Continue, at?: Date) {
  await c.query("INSERT INTO job (tenant_id, kind, key, ref_id, payload, run_at) VALUES ($1,'workflow.step',$2,$3,$4, coalesce($5::timestamptz, now())) ON CONFLICT (tenant_id, key) DO NOTHING",
    [tenantId, `workflow.step:${runId}:${seq}`, runId, JSON.stringify({ seq, ...from }), at && at.getTime() > Date.now() ? at : null]);
}
const log = (c: Client, tenantId: string, runId: string, step: Pick<WfStep, "id" | "kind" | "name">, result: string, detail: object = {}) =>
  c.query("INSERT INTO workflow_run_step (tenant_id, run_id, step_id, kind, name, result, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)", [tenantId, runId, step.id, step.kind, step.name ?? "", result, JSON.stringify(detail)]);

/** Fachereignis: startet alle passenden Abläufe. Bedingungen gelten für den Datensatz, wie er jetzt ist. */
async function onEvent(c: Client, job: Job) {
  const e = job.payload as { event: string; record: string; actor: string | null; run: string | null };
  const { rows } = await c.query<Listening>(`${CURRENT} WHERE w.active AND w.trigger_kind = 'event' AND w.trigger_event = $1 ORDER BY w.id`, [e.event]);
  for (const w of rows) {
    const object = w.definition.object, permissions = await permissionsOf(c, w.published_by);
    // Ohne aktive verantwortliche Person läuft nichts mehr; der Hinweis kommt über die Prüfung in der Übersicht
    if (!permissions) continue;
    const record = await loadRecord(c, object, e.record, permissions);
    if (!record) continue;
    const { now, today } = await clock(c), { all } = await fieldsOf(c, object);
    if (!matches(w.definition.condition, record, all, now, today)) continue;
    await startRun(c, job.tenant_id, { workflowId: w.id, versionId: w.version_id, object, record, key: `event:${job.id}`, cause: e.event, startedBy: e.actor, parentId: e.run });
  }
}

export function nextRunAt(t: Extract<WfTrigger, { kind: "schedule" }>, zone: string, after: number): Date {
  const [h, m] = t.time.split(":").map(Number);
  let day = localDay(after, zone);
  for (;;) {
    day = nextScheduleDay(t, day);
    const at = toInstant(Date.parse(`${day}T00:00:00Z`) + (h! * 60 + m!) * 60_000, zone);
    if (at > after) return new Date(at);
    day = addDays(day, 1);
  }
}
const datesIn = (expr: Expr | null, fields: WfField[]): string[] => (!expr ? [] : "all" in expr ? expr.all.flatMap((e) => datesIn(e, fields)) : "any" in expr ? expr.any.flatMap((e) => datesIn(e, fields))
  : ["date", "datetime"].includes(fields.find((f) => f.key === expr.field)?.type ?? "") ? [expr.field] : []);
/** Zeitplan: sucht passende Datensätze seitenweise. "once" erinnert je Datensatz und Datumswert nur einmal. */
async function onSchedule(c: Client, job: Job) {
  const w = (await c.query<Listening & { next_run_at: Date }>(`${CURRENT.replace("w.name,", "w.name, w.next_run_at,")} WHERE w.id = $1 AND w.active AND w.trigger_kind = 'schedule'`, [job.ref_id])).rows[0];
  if (!w || w.next_run_at.getTime() !== Date.parse(String(job.payload.at))) return;
  const trigger = w.definition.trigger as Extract<WfTrigger, { kind: "schedule" }>, object = w.definition.object;
  const { now, today, time_zone } = await clock(c), permissions = await permissionsOf(c, w.published_by), { all } = await fieldsOf(c, object);
  const dates = [...new Set(datesIn(w.definition.condition, all))].sort();
  for (let after: string | undefined; permissions;) {
    const page = await loadRecords(c, object, { permissions, limit: 500, ...(after ? { after } : {}) });
    for (const record of page) if (matches(w.definition.condition, record, all, now, today))
      await startRun(c, job.tenant_id, {
        workflowId: w.id, versionId: w.version_id, object, record, cause: "schedule", startedBy: null,
        key: trigger.repeat === "once" ? `once:${record.id}:${sha256(dates.map((d) => record.values[d] ?? "").join("|")).slice(0, 16)}` : `at:${w.next_run_at.toISOString()}:${record.id}`,
      });
    if (page.length < 500) break;
    after = page.at(-1)!.id;
  }
  await c.query("UPDATE workflow SET next_run_at = $2 WHERE id = $1", [w.id, nextRunAt(trigger, time_zone, now.getTime())]);
}

interface Run {
  id: string; tenant_id: string; workflow_id: string; object: WfObject; record_id: string; number: string; title: string; started_by: string | null; cause: string; status: string; step_id: string | null; seq: number; workflow_name: string; definition: WfDefinition; published_by: string;
}
const RUN = `SELECT r.*, w.name AS workflow_name, v.definition, v.published_by FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id JOIN workflow_version v ON v.id = r.version_id WHERE r.id = $1`;

/** Führt Schritte aus, bis gewartet wird oder der Ablauf endet. Aufgabe und Wirkung stehen in einer Transaktion: genau einmal. */
async function onStep(c: Client, job: Job, { config }: JobContext, service: ODataService) {
  const from = job.payload as unknown as { seq: number } & Continue;
  const run = (await c.query<Run>(`${RUN} FOR UPDATE OF r`, [job.ref_id])).rows[0];
  if (!run || !["running", "waiting"].includes(run.status) || run.seq !== from.seq) return;
  const { steps, object } = run.definition;
  // Folgeereignisse kennen ihre Ursache; daran hängt der Schleifenschutz
  await c.query("SELECT set_config('app.workflow_run', $1, true)", [run.id]);
  const publisher = await permissionsOf(c, run.published_by), starter = run.cause === "manual" && run.started_by ? await permissionsOf(c, run.started_by) : publisher;
  const permissions = publisher && starter ? intersect(publisher, starter) : null;
  // Das Recht, Abläufe zu gestalten, bringt die veröffentlichte Fassung mit; Fachrechte braucht auch, wer startet
  if (permissions && publisher!.has("workflow.write")) permissions.add("workflow.write");
  const fail = async (step: Pick<WfStep, "id" | "kind" | "name">, reason: string) => {
    await log(c, run.tenant_id, run.id, step, "failed", { error: reason });
    await c.query("UPDATE workflow_run SET status = 'failed', step_id = $2, wait_kind = NULL, due_at = NULL, error = $3, finished_at = now() WHERE id = $1", [run.id, step.id, reason.slice(0, 500)]);
    await notifyFailure(c, run, reason);
  };
  const { all: fields } = await fieldsOf(c, object);
  let step: WfStep | null = from.retry ? findStep(steps, from.retry) : nextStep(steps, from.after ?? null, from.outcome);
  if (from.after && run.status === "waiting") await log(c, run.tenant_id, run.id, findStep(steps, from.after) ?? { id: from.after, kind: "wait" }, from.outcome === undefined ? "resumed" : from.outcome ? "approved" : "rejected");
  while (step) {
    const current: WfStep = step;
    if (!permissions) return fail(current, "Die verantwortliche Person ist nicht mehr aktiv");
    if (current.kind === "end") { await log(c, run.tenant_id, run.id, current, "done"); break; }
    // Nach jedem Schritt neu lesen: Bedingungen gelten für den aktuellen Stand
    const record = await loadRecord(c, object, run.record_id, permissions);
    if (!record) return fail(current, "Datensatz ist nicht mehr vorhanden oder nicht sichtbar");
    if (current.kind === "branch") {
      const { now, today } = await clock(c), yes = matches(current.when ?? null, record, fields, now, today);
      await log(c, run.tenant_id, run.id, current, yes ? "yes" : "no");
      step = nextStep(steps, current.id, yes);
      continue;
    }
    await c.query("SAVEPOINT step");
    const context: StepContext = { c, config, service, tenantId: run.tenant_id, permissions, object, record, fields, workflowName: run.workflow_name, runId: run.id, seq: run.seq, requesterId: run.started_by, previewOnly: false };
    let outcome;
    try { outcome = await runAction(context, current); } catch (e) {
      const known = e instanceof StepError ? e.message : businessMessage(e) ?? (job.attempts >= job.max_attempts ? "Technischer Fehler, mehrfach wiederholt" : null);
      if (!known) throw e; // Verbindungsabbruch oder Fehler im Programm: die Aufgabe wird als Ganzes wiederholt
      await c.query("ROLLBACK TO SAVEPOINT step");
      return fail(current, known);
    }
    await c.query("RELEASE SAVEPOINT step");
    if (outcome.state === "wait") {
      if (outcome.wait === "time") await schedule(c, run.tenant_id, run.id, run.seq + 1, { after: current.id }, outcome.until);
      await log(c, run.tenant_id, run.id, current, "waiting", { ...outcome.detail, ...(outcome.until ? { until: outcome.until.toISOString() } : {}) });
      await c.query("UPDATE workflow_run SET status = 'waiting', step_id = $2, wait_kind = $3, due_at = $4, seq = seq + 1 WHERE id = $1", [run.id, current.id, outcome.wait, outcome.until ?? null]);
      return;
    }
    await log(c, run.tenant_id, run.id, current, "done", outcome.detail);
    step = nextStep(steps, current.id);
  }
  await c.query("UPDATE workflow_run SET status = 'done', step_id = NULL, wait_kind = NULL, due_at = NULL, error = '', finished_at = now() WHERE id = $1", [run.id]);
}
/** Fachlicher Fehler als Text; null bei technischen Fehlern, die ein erneuter Versuch behebt. */
function businessMessage(e: unknown): string | null {
  const code = (e as { code?: string }).code ?? "";
  if (!(e instanceof AppError) && /^(08|40|53|57)/.test(code)) return null;
  const error = toAppError(e);
  return error.status >= 500 ? (/^\d{2}/.test(code) ? "Der Schritt verletzt eine Regel der Datenbank" : null) : message(error.code, "de");
}
async function notifyFailure(c: Client, run: Run, reason: string) {
  const { rows } = await c.query("SELECT DISTINCT m.user_id FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.active AND m.partner_id IS NULL AND 'workflow.write' = ANY(r.permissions)");
  await notify(c, run.tenant_id, "workflow_failed", `workflow_failed:${run.id}:${run.seq}`, rows.map((r) => r.user_id), { route: "wfRun", id: run.id, number: run.number, title: run.workflow_name, reason: reason.slice(0, 200) });
}

/** Setzt einen wartenden Ablauf fort. Passt der Stand nicht mehr, geschieht nichts. */
export async function resume(c: Client, tenantId: string, runId: string, seq: number, stepId: string, outcome?: boolean) {
  const run = (await c.query("SELECT status, seq, step_id FROM workflow_run WHERE id = $1 FOR UPDATE", [runId])).rows[0];
  if (run?.status !== "waiting" || run.step_id !== stepId || run.seq !== seq + 1) return;
  await schedule(c, tenantId, runId, run.seq, { after: stepId, ...(outcome === undefined ? {} : { outcome }) });
}
export async function retryRun(c: Client, tenantId: string, id: string) {
  const { rows } = await c.query("UPDATE workflow_run SET status = 'running', seq = seq + 1, error = '', finished_at = NULL WHERE id = $1 AND status = 'failed' RETURNING seq, step_id, object", [id]);
  if (!rows[0]) throw new AppError(409, "STATE_INVALID");
  await log(c, tenantId, id, { id: rows[0].step_id, kind: "end" }, "retried");
  await schedule(c, tenantId, id, rows[0].seq, { retry: rows[0].step_id });
}
export async function cancelRun(c: Client, tenantId: string, id: string) {
  const { rows } = await c.query("UPDATE workflow_run SET status = 'cancelled', seq = seq + 1, wait_kind = NULL, due_at = NULL, finished_at = now() WHERE id = $1 AND status IN ('running', 'waiting', 'failed') RETURNING step_id", [id]);
  if (!rows[0]) throw new AppError(409, "STATE_INVALID");
  await log(c, tenantId, id, { id: rows[0].step_id ?? "trigger", kind: "end" }, "cancelled");
  await c.query("SELECT cancel_approval(id) FROM approval_request WHERE run_id = $1 AND status = 'pending'", [id]);
}

// ── Webhook ──
/** Signatur wie bei verbreiteten Webhook-Verfahren: HMAC-SHA256 über Zeitstempel und Inhalt. Die Kennung bleibt über Wiederholungen gleich. */
export const signWebhook = (secret: string, id: string, timestamp: number, body: string) => `v1=${createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("hex")}`;
export async function sendWebhook(config: Config, tenantId: string, target: { url: string; secret: string }, id: string, body: string) {
  const timestamp = Math.floor(Date.now() / 1000), trace = currentTrace();
  const res = await outbound(config, target.url, {
    body, headers: { "content-type": "application/json", ...(trace ? { traceparent: traceparent(trace) } : {}), "x-nexora-delivery": id, "x-nexora-timestamp": String(timestamp), "x-nexora-signature": signWebhook(decrypt(target.secret, config.encryptionKey, endpointContext(tenantId)), id, timestamp, body) },
  });
  return res.status;
}
async function onWebhook(job: Job, { db, config }: JobContext) {
  const system = systemPrincipal(job.tenant_id);
  const d = await db.asPrincipal(system, async (c) => (await c.query(
    `SELECT d.id, d.status, d.body, d.run_id, d.run_seq, d.step_id, e.url, e.secret, e.active FROM workflow_delivery d JOIN workflow_endpoint e ON e.id = d.endpoint_id WHERE d.id = $1`, [job.ref_id])).rows[0]);
  if (!d || d.status !== "queued") return;
  let status: number | null = null, reason = "", permanent = false;
  try {
    if (!d.active) throw new OutboundError("Webhook-Ziel ist nicht aktiv", true);
    status = await sendWebhook(config, job.tenant_id, d, d.id, JSON.stringify(d.body));
    if (status < 200 || status >= 300) { reason = `HTTP ${status}`; permanent = status >= 300 && status < 500 && ![408, 425, 429].includes(status); }
  } catch (e) {
    if (!(e instanceof OutboundError)) throw e;
    reason = e.message; permanent = e.permanent;
  }
  const final = !reason ? "delivered" : permanent || job.attempts >= job.max_attempts ? "failed" : "queued";
  await db.asPrincipal(system, async (c) => {
    await c.query("UPDATE workflow_delivery SET status = $2, attempts = attempts + 1, http_status = $3, detail = $4, delivered_at = CASE WHEN $2 = 'delivered' THEN now() END WHERE id = $1", [d.id, final, status, reason]);
    if (!d.run_id || final === "queued") return;
    if (final === "delivered") return resume(c, job.tenant_id, d.run_id, d.run_seq, d.step_id);
    const run = (await c.query<Run>(`${RUN} FOR UPDATE OF r`, [d.run_id])).rows[0];
    if (run?.status !== "waiting" || run.seq !== d.run_seq + 1) return;
    await log(c, job.tenant_id, run.id, findStep(run.definition.steps, d.step_id) ?? { id: d.step_id, kind: "webhook" }, "failed", { error: reason });
    await c.query("UPDATE workflow_run SET status = 'failed', wait_kind = NULL, error = $2, finished_at = now() WHERE id = $1", [run.id, reason]);
    await notifyFailure(c, run, reason);
  });
  if (final === "queued") throw new Error(reason);
}

// ── Genehmigungen: Hinweise und Fortsetzung ──
async function onApproval(c: Client, job: Job, { config }: JobContext) {
  const r = (await c.query("SELECT r.*, p.name AS policy FROM approval_request r JOIN approval_policy p ON p.id = r.policy_id WHERE r.id = $1", [job.ref_id])).rows[0];
  if (!r) return;
  const what = job.payload.what as string, notice = { route: "wfApprovals", id: r.id, number: r.number, title: r.title, state: what === "decided" ? r.status : what };
  if (what === "decided") {
    if (r.run_id && r.status !== "pending") await resume(c, job.tenant_id, r.run_id, r.run_seq, r.step_id, r.status === "approved");
    const { rows } = await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", [r.requester_id]);
    if (rows[0] && r.status !== "cancelled") await notify(c, job.tenant_id, "workflow_approval", `approval:${r.id}:decided`, [r.requester_id], notice);
    return;
  }
  if (r.status !== "pending") return;
  const { rows } = await c.query("SELECT s.id, s.name, d.user_id FROM approval_request_stage s, approval_deciders(s.id) d WHERE s.request_id = $1 AND s.status = 'active'", [r.id]);
  if (!rows.length) return;
  const key = `approval:${rows[0].id}:${what}`, ids = rows.map((x) => x.user_id);
  await notify(c, job.tenant_id, "workflow_approval", key, ids, { ...notice, stage: rows[0].name });
  const settings = await loadSettings(c), company = (await c.query("SELECT name FROM tenant")).rows[0].name;
  for (const u of (await c.query("SELECT u.email, u.display_name, u.language FROM app_user u LEFT JOIN notification_preference o ON o.user_id = u.id AND o.event = 'workflow_approval' WHERE u.id = ANY($1) AND coalesce(o.email, true)", [ids])).rows) {
    const en = (u.language ?? settings.language) === "en";
    await queueMail(c, settings, config, {
      template: "staff_workflow", eventKey: key, recipient: { address: u.email, name: u.display_name, language: u.language },
      values: { "company.name": company, "record.number": r.number, "record.url": new URL("/#/approvals", config.publicUrl).href, "message.subject": en ? `Approval needed: ${r.number}` : `Genehmigung erbeten: ${r.number}`,
        "message.text": en ? `Please decide on “${r.title}” (${r.policy}, ${rows[0].name}).` : `Bitte entscheiden Sie über „${r.title}“ (${r.policy}, ${rows[0].name}).` },
    });
  }
}

export function workflowJobs(model: Model): Record<string, JobHandler> {
  let service: ODataService | undefined;
  return {
    "workflow.event": { tx: onEvent }, "workflow.schedule": { tx: onSchedule }, "workflow.webhook": { run: onWebhook }, "workflow.approval": { tx: onApproval },
    "workflow.step": { tx: (c, job, context) => onStep(c, job, context, service ??= new ODataService(model, context.db)) },
    "workflow.due": { tx: async (c) => { await c.query("SELECT escalate_approvals()"); } },
  };
}
