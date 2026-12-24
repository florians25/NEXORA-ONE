import { addDays, businessTimeBetween, divide, startOfDay, type CtlRange } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { loadPeople, loadTenant } from "../scheduling.ts";

const percent = (part: number, whole: number) => (whole ? divide(String(part * 100), String(whole), 1) : null);
export interface Load { billable: number; other: number; capacity: number; percent: string | null }

/**
 * Fakturierbare Auslastung: abrechenbare Zeit (Arbeit und Fahrt, nicht abgelehnt) durch Arbeitszeit laut Arbeitszeitmodell abzüglich Feiertagen und Abwesenheiten.
 * Der Zeitraum endet spätestens heute; künftige Tage zählen nicht als Leerlauf. Namen nur mit controlling.people.
 */
export async function utilisation(c: Client, p: Principal, range: CtlRange, today: string, userId: string | null) {
  const to = range.to < today ? range.to : today, named = p.permissions.has("controlling.people");
  const minimum = (await c.query("SELECT team_minimum FROM ctl_settings")).rows[0].team_minimum as number;
  if (to < range.from) return { from: range.from, to, team: null, hidden: false, count: 0, people: null };
  const tz = (await loadTenant(c, p)).time_zone, [a, b] = [startOfDay(range.from, tz), startOfDay(addDays(to, 1), tz)];
  const people = await loadPeople(c, p, a, b, userId ? [userId] : undefined);
  const spent = new Map((await c.query(
    `SELECT user_id, round(sum(work_seconds + travel_seconds) FILTER (WHERE billable) / 60.0)::int AS billable, round(sum(work_seconds + travel_seconds) FILTER (WHERE NOT billable) / 60.0)::int AS other
     FROM time_entry WHERE status <> 'rejected' AND day BETWEEN $1 AND $2 GROUP BY user_id`, [range.from, to])).rows.map((r) => [r.user_id as string, { billable: (r.billable ?? 0) as number, other: (r.other ?? 0) as number }]));
  const rows = people.map((u) => {
    const away = u.absences.flatMap((x) => { const days: string[] = []; for (let d = x.from < range.from ? range.from : x.from; d <= x.to && d <= to; d = addDays(d, 1)) days.push(d); return days; });
    const capacity = Math.round(businessTimeBetween(a, b, { ...u.calendar, closedDays: [...u.calendar.closedDays, ...away] }) / 60_000), own = spent.get(u.id) ?? { billable: 0, other: 0 };
    return { id: u.id, name: u.name, ...own, capacity, percent: percent(own.billable, capacity) };
  });
  const sum = (key: "billable" | "other" | "capacity") => rows.reduce((n, r) => n + r[key], 0);
  const team: Load = { billable: sum("billable"), other: sum("other"), capacity: sum("capacity"), percent: percent(sum("billable"), sum("capacity")) };
  // Bei sehr kleinen Teams ließe die Summe auf Einzelne schließen
  const hidden = !named && rows.length < minimum;
  return { from: range.from, to, team: hidden ? null : team, hidden, count: rows.length, people: named ? rows : null };
}
