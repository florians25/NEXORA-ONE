import type { FastifyInstance } from "fastify";
import { olaState, type OlaClock, type OlaState } from "@nexora/domain";
import type { Client, Database } from "../../db.ts";
import { assertValid } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import type { Job, JobContext } from "../communication/jobs.ts";
import { loadSettings } from "../communication/mail.ts";
import { deliver, loadTicket, pick, user, withPermission, type Person } from "../communication/notify.ts";
import { day } from "../rest.ts";

// Interne Fristen der Teams. Die Datenbank hält fest, wann ein Ticket in eine Warteschlange kam, übernommen wurde und sie verließ (Migration 0062);
// hier wird daraus nach Geschäftszeit gerechnet. Kunden bekommen davon nichts zu sehen.

interface Row {
  id: string; takeover_minutes: number | null; completion_minutes: number | null; rules: OlaClock["calendar"];
  started_at: Date; taken_at: Date | null; paused_at: Date | null; pauses: [string, string][]; ended_at: Date | null; now: Date;
}
const TARGET: Record<string, [string, string]> = { takeover: ["noch nicht übernommen", "not taken over yet"], completion: ["noch nicht weitergegeben oder gelöst", "not passed on or resolved yet"] };
const FIELDS = "k.id, k.takeover_minutes, k.completion_minutes, k.rules, k.started_at, k.taken_at, k.paused_at, k.pauses, k.ended_at, now() AS now";
function evaluate(r: Row) {
  const ms = (d: Date | null) => d?.getTime() ?? null;
  const clock: OlaClock = {
    takeoverMinutes: r.takeover_minutes, completionMinutes: r.completion_minutes, calendar: r.rules, startedAt: r.started_at.getTime(), takenAt: ms(r.taken_at), endedAt: ms(r.ended_at), pausedAt: ms(r.paused_at),
    pauses: r.pauses.map(([from, to]) => [Date.parse(from), Date.parse(to)] as const),
  };
  return { takeover: olaState(clock, "takeover", r.now.getTime()), completion: olaState(clock, "completion", r.now.getTime()) };
}
const show = (s: OlaState | null) => s && { state: s.state, dueAt: new Date(s.dueAt).toISOString(), doneAt: s.doneAt === null ? null : new Date(s.doneAt).toISOString() };

/** Jüngste interne Frist eines Tickets */
export async function ticketOla(c: Client, taskId: string) {
  const r = (await c.query(`SELECT ${FIELDS}, q.name AS queue FROM ola_clock k JOIN ticket_queue q ON q.id = k.queue_id WHERE k.task_id = $1 ORDER BY k.ended_at IS NULL DESC, k.started_at DESC, k.ended_at DESC LIMIT 1`, [taskId])).rows[0] as (Row & { queue: string }) | undefined;
  if (!r) return null;
  const s = evaluate(r);
  // Die Priorität dieses Tickets hat kein Ziel
  if (!s.takeover && !s.completion) return null;
  return { queue: r.queue, takeover: show(s.takeover), completion: show(s.completion) };
}

/** Meldet jede überschrittene Frist einmal: die Übernahme dem Team, den Abschluss der zuständigen Person. Ohne Mitglieder erfahren es alle, die Tickets bearbeiten. */
export async function alertOla(c: Client, _job: Job, { config }: JobContext) {
  const { rows } = await c.query(
    `SELECT ${FIELDS}, k.queue_id, k.takeover_alerted, k.completion_alerted, k.task_id, t.number, t.title, t.assignee_id, q.name AS queue
     FROM ola_clock k JOIN task t ON t.id = k.task_id JOIN ticket_queue q ON q.id = k.queue_id
     WHERE k.ended_at IS NULL AND k.paused_at IS NULL AND ((k.taken_at IS NULL AND NOT k.takeover_alerted AND k.takeover_minutes IS NOT NULL) OR (NOT k.completion_alerted AND k.completion_minutes IS NOT NULL))
     ORDER BY k.started_at FOR UPDATE OF k SKIP LOCKED`);
  const settings = await loadSettings(c);
  for (const r of rows as (Row & { queue_id: string; takeover_alerted: boolean; completion_alerted: boolean; task_id: string; number: string; title: string; assignee_id: string | null; queue: string })[]) {
    const s = evaluate(r);
    for (const target of ["takeover", "completion"] as const) {
      if (r[`${target}_alerted`] || s[target]?.state !== "late") continue;
      let people: Person[] = target === "completion" ? await user(c, r.assignee_id) : [];
      if (!people.length) {
        const members: string[] = (await c.query("SELECT user_id FROM ticket_queue_member WHERE queue_id = $1", [r.queue_id])).rows.map((m) => m.user_id);
        const team = await withPermission(c, "ticket.write"), own = team.filter((x) => members.includes(x.userId!));
        people = own.length ? own : team;
      }
      await deliver(c, {
        event: "ola_overdue", key: `ola:${r.id}:${target}`, ticket: await loadTicket(c, r.task_id), people, settings, config, template: "staff_ola", data: { queue: r.queue, target },
        values: (language) => ({ "team.name": r.queue, "ola.target": pick(TARGET[target], language) }),
      });
      await c.query(`UPDATE ola_clock SET ${target}_alerted = true WHERE id = $1`, [r.id]);
    }
  }
}

export function olaRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/itsm/ola", {
    config: { permission: "ticket.internal" },
    schema: { tags: ["itsm"], summary: "Interne Fristen je Team: im Zeitraum eingetroffene Tickets, höchstens 366 Tage", querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: day, to: day } } },
  }, async (req) => {
    const { from, to } = req.query as { from: string; to: string }, days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (days < 0 || days > 366) assertValid([{ field: "to", code: "INVALID_VALUE" }]);
    const rows = (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT ${FIELDS}, k.queue_id, q.name AS queue FROM ola_clock k JOIN ticket_queue q ON q.id = k.queue_id JOIN tenant n ON n.id = k.tenant_id
       WHERE num_nonnulls(k.takeover_minutes, k.completion_minutes) > 0 AND k.started_at >= $1::date::timestamp AT TIME ZONE n.time_zone AND k.started_at < ($2::date + 1)::timestamp AT TIME ZONE n.time_zone ORDER BY lower(q.name), k.started_at`, [from, to]))).rows as (Row & { queue_id: string; queue: string })[];
    const teams = new Map<string, { id: string; name: string; received: number; takeoverMet: number; takeoverTotal: number; completionMet: number; completionTotal: number; late: number }>();
    for (const r of rows) {
      const s = evaluate(r), t = teams.get(r.queue_id) ?? { id: r.queue_id, name: r.queue, received: 0, takeoverMet: 0, takeoverTotal: 0, completionMet: 0, completionTotal: 0, late: 0 };
      teams.set(r.queue_id, t);
      t.received++;
      // Gezählt wird, was entschieden ist: gehalten, zu spät erledigt oder schon überschritten
      for (const target of ["takeover", "completion"] as const) {
        const state = s[target]?.state;
        if (state === "met") t[`${target}Met`]++;
        if (state === "met" || state === "missed" || state === "late") t[`${target}Total`]++;
      }
      if (s.takeover?.state === "late" || s.completion?.state === "late") t.late++;
    }
    return { value: [...teams.values()] };
  });
}
