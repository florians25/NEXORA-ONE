import { addBusinessTime, businessTimeBetween, type BusinessCalendar } from "@nexora/domain";
import { elevated, type Client, type Principal } from "../db.ts";

// Alle Funktionen erwarten internen Zugriff (siehe `elevated`) und eine gesperrte Vorgangszeile.

interface Policy { id: string; response: number[]; resolution: number[]; pauseReasons: string[]; calendar: BusinessCalendar }
interface Clock { id: string; target: "response" | "resolution"; target_minutes: number; started_at: Date; paused_ms: string; paused_at: Date | null; stopped_at: Date | null }

/**
 * SLA-Regel des Vertrags, der am Tag der Meldung galt, sonst die des Kunden, sonst Standard. Ein Vertrag nur für bestimmte Geräte
 * zählt, wenn eines davon am Ticket hängt, und geht dann vor. Gelten mehrere gleichrangig, zählt die kürzere Lösungszeit. Feiertage folgen dem Einsatzort, dann dem Hauptstandort, dann der eigenen Firma. */
async function loadPolicy(c: Client, taskId: string): Promise<Policy> {
  const { rows } = await c.query(
    `SELECT p.id, p.response_minutes AS response, p.resolution_minutes AS resolution, p.pause_reasons AS "pauseReasons",
            json_build_object('hours', p.hours, 'timeZone', n.time_zone, 'observeHolidays', p.observe_holidays, 'closedDays', p.closed_days,
              'state', coalesce(s.federal_state, h.federal_state, n.federal_state)) AS calendar
     FROM task t JOIN tenant n ON n.id = t.tenant_id JOIN business_partner b ON b.id = t.partner_id
     LEFT JOIN LATERAL (
       SELECT k.sla_policy_id AS id FROM contract k JOIN sla_policy x ON x.tenant_id = k.tenant_id AND x.id = k.sla_policy_id
       WHERE k.tenant_id = t.tenant_id AND k.partner_id = t.partner_id AND k.status IN ('active', 'terminated', 'ended')
         AND (t.created_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN k.start_date AND coalesce(k.effective_end, 'infinity')
         AND (NOT k.devices_only OR EXISTS (SELECT 1 FROM contract_ci d JOIN task_ci i ON i.tenant_id = d.tenant_id AND i.ci_id = d.ci_id WHERE d.contract_id = k.id AND i.task_id = t.id))
       ORDER BY k.devices_only DESC, x.resolution_minutes[t.priority], x.response_minutes[t.priority], x.id LIMIT 1) k ON true
     JOIN sla_policy p ON p.tenant_id = t.tenant_id AND CASE WHEN coalesce(k.id, b.sla_policy_id) IS NULL THEN p.is_default ELSE p.id = coalesce(k.id, b.sla_policy_id) END
     LEFT JOIN site s ON s.id = t.site_id LEFT JOIN site h ON h.partner_id = t.partner_id AND h.is_primary
     WHERE t.id = $1`, [taskId]);
  if (!rows[0]) throw new Error("Keine Standard-SLA vorhanden");
  return rows[0];
}

const now = async (c: Client) => ((await c.query("SELECT now() AS now")).rows[0].now as Date).getTime();
const MINUTE = 60_000;

export async function startClocks(c: Client, taskId: string) {
  const policy = await loadPolicy(c, taskId);
  const task = (await c.query("SELECT tenant_id, partner_id, priority, created_at FROM task WHERE id = $1", [taskId])).rows[0];
  for (const target of ["response", "resolution"] as const) {
    const minutes = policy[target][task.priority - 1]!;
    await c.query(
      "INSERT INTO sla_clock (tenant_id, partner_id, task_id, policy_id, target, target_minutes, started_at, due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [task.tenant_id, task.partner_id, taskId, policy.id, target, minutes, task.created_at, new Date(addBusinessTime(task.created_at.getTime(), minutes * MINUTE, policy.calendar))]);
  }
  await publishDue(c, taskId);
}

/**
 * Gleicht die Uhren an den gespeicherten Vorgang an: Status, Priorität und Einsatzort.
 * Wiederholtes Aufrufen ändert nichts; eine Wiedereröffnung zählt die Zeit nach der Lösung nicht mit.
 */
export async function syncClocks(c: Client, taskId: string, answered = false) {
  const policy = await loadPolicy(c, taskId);
  const task = (await c.query("SELECT status, wait_reason, priority FROM task WHERE id = $1", [taskId])).rows[0];
  const at = await now(c);
  const done = ["resolved", "closed", "rejected", "cancelled"].includes(task.status);
  const holds = task.status === "approval" || (task.status === "waiting" && policy.pauseReasons.includes(task.wait_reason));
  const { rows } = await c.query<Clock>("SELECT * FROM sla_clock WHERE task_id = $1", [taskId]);
  for (const k of rows) {
    if (k.target === "response" && k.stopped_at) continue; // die erste Reaktion bleibt die erste
    let paused = Number(k.paused_ms);
    let [pausedAt, stoppedAt] = [k.paused_at?.getTime() ?? null, k.stopped_at?.getTime() ?? null];
    const stop = done || (k.target === "response" && answered);
    const pause = k.target === "resolution" && holds && !stop;
    const halted = stoppedAt ?? pausedAt;
    if (halted !== null && !stop && !pause) {
      paused += businessTimeBetween(halted, at, policy.calendar);
      pausedAt = stoppedAt = null;
    } else if (stop && stoppedAt === null) {
      // Aus der Pause heraus gelöst: Pausenzeit noch gutschreiben
      if (pausedAt !== null) paused += businessTimeBetween(pausedAt, at, policy.calendar);
      [pausedAt, stoppedAt] = [null, at];
    } else if (pause && pausedAt === null) pausedAt = at;
    const minutes = stop ? k.target_minutes : policy[k.target][task.priority - 1]!;
    const due = addBusinessTime(k.started_at.getTime(), minutes * MINUTE + paused, policy.calendar);
    const date = (ms: number | null) => (ms === null ? null : new Date(ms));
    await c.query(
      `UPDATE sla_clock SET policy_id = $2, target_minutes = $3, paused_ms = $4, paused_at = $5, stopped_at = $6, due_at = $7
       WHERE id = $1 AND (policy_id, target_minutes, paused_ms, paused_at, stopped_at, due_at) IS DISTINCT FROM ($2::uuid,$3::int,$4::bigint,$5::timestamptz,$6::timestamptz,$7::timestamptz)`,
      [k.id, policy.id, minutes, Math.round(paused), date(pausedAt), date(stoppedAt), new Date(due)]);
  }
  await publishDue(c, taskId);
}

/** Nach geänderten Gerätezuordnungen: Regel neu bestimmen. */
export const refreshSla = (c: Client, p: Principal, taskId: string) => elevated(c, p, async () => {
  await c.query("SELECT 1 FROM task WHERE id = $1 FOR UPDATE", [taskId]);
  await syncClocks(c, taskId);
});

/** Nächste laufende Frist am Vorgang, damit Listen danach sortieren und filtern können. */
async function publishDue(c: Client, taskId: string) {
  await c.query(
    `UPDATE task t SET due_at = d.due FROM (SELECT min(due_at) AS due FROM sla_clock WHERE task_id = $1 AND stopped_at IS NULL AND paused_at IS NULL) d
     WHERE t.id = $1 AND t.due_at IS DISTINCT FROM d.due`, [taskId]);
}
