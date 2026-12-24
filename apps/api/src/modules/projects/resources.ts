import { addDays, businessTimeBetween, loadPercent, publicHolidays, spreadEffort, startOfDay } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { loadPeople, loadTenant } from "../scheduling.ts";
import { todayOf } from "./store.ts";

export interface LoadCell { week: string; capacity: number; appointments: number; planned: number; percent: number | null; overload: boolean; absent: boolean; projects: { id: string; number: string; title: string; minutes: number }[] }

/** Auslastung je Person und Woche: Arbeitszeit abzüglich Feiertagen und Abwesenheit gegen Termine und verteilten Restaufwand. */
export async function workload(c: Client, p: Principal, from: string, weeks: number, projectId: string | null) {
  const tenant = await loadTenant(c, p), tz = tenant.time_zone, today = await todayOf(c, p);
  const starts = Array.from({ length: weeks }, (_, i) => addDays(from, i * 7));
  const range = [startOfDay(from, tz), startOfDay(addDays(from, weeks * 7), tz)] as const;
  const members = projectId ? (await c.query("SELECT user_id FROM project_member WHERE project_id = $1 UNION SELECT assignee_id FROM project_item WHERE project_id = $1 AND assignee_id IS NOT NULL", [projectId])).rows.map((r) => r.user_id as string) : undefined;
  const people = members && !members.length ? [] : await loadPeople(c, p, range[0], range[1], members);
  const tasks = (await c.query(
    `SELECT i.assignee_id, i.start_date::text AS start_date, i.end_date::text AS end_date, ceil(i.effort_minutes * (100 - i.progress) / 100.0)::int AS minutes, j.id, j.number, j.title
     FROM project_item i JOIN project j ON j.id = i.project_id WHERE i.kind = 'task' AND i.assignee_id = ANY($1) AND i.status NOT IN ('done', 'cancelled') AND j.status IN ('active', 'draft') AND NOT j.template AND i.start_date IS NOT NULL`, [people.map((x) => x.id)])).rows;
  const value = people.map((u) => {
    const away = u.absences.flatMap((a) => { const days: string[] = []; for (let d = a.from; d <= a.to && days.length < 400; d = addDays(d, 1)) days.push(d); return days; });
    const isWorkday = (day: string) => !!u.hours[String(new Date(`${day}T00:00:00Z`).getUTCDay() || 7)]?.length && !away.includes(day) && !publicHolidays(Number(day.slice(0, 4)), tenant.federal_state).has(day);
    const own = tasks.filter((t) => t.assignee_id === u.id).map((t) => ({ ...t, days: spreadEffort(t.minutes, t.start_date, t.end_date, today, isWorkday) }));
    const cells: LoadCell[] = starts.map((week) => {
      const end = addDays(week, 7), [a, b] = [startOfDay(week, tz), startOfDay(end, tz)];
      const capacity = Math.round(businessTimeBetween(a, b, { ...u.calendar, closedDays: [...u.calendar.closedDays, ...away] }) / 60_000);
      const appointments = Math.round(u.appointments.reduce((n, x) => n + Math.max(0, Math.min(x.endsAt, b) - Math.max(x.startsAt, a)), 0) / 60_000);
      const projects = new Map<string, LoadCell["projects"][number]>();
      for (const t of own)
        for (const [day, minutes] of t.days) if (day >= week && day < end) { const x = projects.get(t.id) ?? { id: t.id, number: t.number, title: t.title, minutes: 0 }; x.minutes += minutes; projects.set(t.id, x); }
      const planned = [...projects.values()].reduce((n, x) => n + x.minutes, 0), percent = loadPercent(planned + appointments, capacity);
      return { week, capacity, appointments, planned, percent, overload: planned + appointments > capacity, absent: away.some((d) => d >= week && d < end), projects: [...projects.values()] };
    });
    return { id: u.id, name: u.name, cells };
  });
  return { from, weeks: starts, value };
}
