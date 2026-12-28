import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  addDays, averageHint, awayMinutes, awayPart, awayShare, breakMinutes, lacksBreak, localDay, localMs, monthDays, overtimeLots, overtimeReductions, publicHolidays, targetMinutes, toCsv, worktimeHints, workMinutes, WORKTIME_STAMPS,
  type Absence, type HintCode, type Issue, type OvertimeMonth, type OvertimeRule, type WeeklyHours, type WorktimeHint, type WorktimeRule, type WorktimeShift, type WorktimeStamp,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid, pickLang, validationError, type Lang } from "../errors.ts";
import { requirePermission, requirePrincipal } from "./auth.ts";
import { systemPrincipal, type Job, type JobHandler } from "./communication/jobs.ts";
import { notifyStaff } from "./repair/maintenance.ts";
import { assertVersion, day, idOf, idParams, instant, uuid } from "./rest.ts";
import { loadTenant, type Tenant } from "./scheduling.ts";

// Arbeitszeit einer Person: Kommen, Gehen, Pausen, Monat. Getrennt von der abrechenbaren Zeit (time.ts).

const CLOCK_SKEW = 2 * 60_000, DAY = 86_400_000;
/** So lange nach dem Kommen fragt die Oberfläche, ob das Gehen vergessen wurde */
const FORGOTTEN = 16 * 3_600_000;

interface ShiftRow { id: string; user_id: string; day: string; started_at: Date; ended_at: Date | null; breaks: { from: string; to: string }[]; break_started_at: Date | null; corrected: boolean; removed: boolean; version: number }
interface EventRow { user_id: string; month: string; account: number | null; balance: number | null; kind: "confirmed" | "changed" | "closed" | "reopened"; reason: string; targets: Record<string, number> | null; created_at: Date; by: string }
interface Settings { hints: boolean; hintsNote: string; plannedBreak: number; openingMinutes: number; leftOn: string | null; version: number }
type Kind = "vacation" | "training" | "unavailable";
/** `fixed`: Ein Monat ist abgeschlossen, der Anfangssaldo steht damit fest */
interface PersonRow { id: string; name: string; first: string | null; fixed: boolean }
interface Payout { id: string; user_id: string; day: string; minutes: number; note: string; at: Date; by: string; withdrawnReason: string }
interface Reduction { id: string; user_id: string; month: string; kind: "cap" | "expiry"; minutes: number; limit: number | null; origin: string | null; after: number | null; at: Date; withdrawn: boolean }
/** Regelspalten einer Zeile des Arbeitszeitmodells; `default` übernimmt die Vorgabe des Betriebs */
interface Schedule { user_id: string | null; hours: WeeklyHours; cap_mode: string; cap_minutes: number | null; cap_from: string | null; expiry_mode: string; expiry_months: number | null; expiry_from: string | null }
interface Basis { payouts: Payout[]; reductions: Reduction[]; rule: OvertimeRule; tenant: Tenant; now: number; today: string; shifts: ShiftRow[]; events: EventRow[]; absences: (Absence & { kind: Kind })[]; hours: WeeklyHours; settings: Settings }
interface Row {
  day: string; shiftId: string | null; version: number; startedAt: Date | null; endedAt: Date | null; breakMinutes: number; workMinutes: number | null; running: boolean; corrected: boolean;
  /** Feiertag oder Abwesenheit; `part` nur bei einem halben Tag, `span` nur bei einzelnen Stunden (10:00–12:00). `missing`: gearbeitet werden sollte, erfasst ist nichts */
  note: "" | "holiday" | Kind; part: "" | "am" | "pm"; span: string; missing: boolean; hints: WorktimeHint[];
}

const BREAKS = "coalesce((SELECT json_agg(json_build_object('from', lower(r), 'to', upper(r)) ORDER BY r) FROM unnest(s.breaks) r), '[]')";
const SHIFT = `SELECT s.id, s.user_id, s.day::text, s.started_at, s.ended_at, ${BREAKS} AS breaks, s.break_started_at, s.corrected, s.removed, s.version FROM worktime_shift s`;

/** Laufende Schichten enden für die Rechnung jetzt; eine laufende Pause zählt bis jetzt. */
const toShift = (s: ShiftRow, now: number): WorktimeShift => {
  const to = Math.max(s.started_at.getTime(), s.ended_at?.getTime() ?? now);
  return { day: s.day, from: s.started_at.getTime(), to, breaks: [...s.breaks.map((b) => [Date.parse(b.from), Date.parse(b.to)] as const), ...(s.break_started_at ? [[s.break_started_at.getTime(), to] as const] : [])] };
};

async function loadRules(c: Client): Promise<WorktimeRule[]> {
  return (await c.query(
    `SELECT valid_from::text AS "validFrom", source, break_after AS "breakAfter", break_minutes AS "breakMinutes", long_break_after AS "longBreakAfter", long_break_minutes AS "longBreakMinutes", break_part AS "breakPart", max_stretch AS "maxStretch",
            day_normal AS "dayNormal", day_max AS "dayMax", week_max AS "weekMax", average_weeks AS "averageWeeks", rest_minutes AS "restMinutes" FROM worktime_rule ORDER BY valid_from`)).rows;
}

/** Geltende Obergrenze und geltender Verfall. Wer von einer eigenen Regel zur Vorgabe wechselt, hat bis zum nächsten Monat Zeit. */
function ruleOf(own: Schedule | undefined, standard: Schedule): OvertimeRule {
  const from = (a: string | null | undefined, b: string | null) => [a ?? "", b ?? ""].sort().at(-1)!.slice(0, 7);
  const cap = own && own.cap_mode !== "default" ? own : standard, expiry = own && own.expiry_mode !== "default" ? own : standard;
  return {
    cap: ["report", "cut"].includes(cap.cap_mode) ? { cut: cap.cap_mode === "cut", minutes: cap.cap_minutes!, from: from(own?.cap_from, cap.cap_from) } : null,
    expiry: expiry.expiry_mode === "on" ? { months: expiry.expiry_months!, from: from(own?.expiry_from, expiry.expiry_from) } : null,
  };
}

/** Monat einer oder aller Personen. Ohne `userId` alle, die Arbeitszeit erfassen dürfen oder erfasst haben. */
async function loadMonth(c: Client, p: Principal, month: string, userId?: string) {
  const tenant = await loadTenant(c, p), now = Date.now(), today = localDay(now, tenant.time_zone);
  const days = monthDays(month), first = days[0]!, last = days.at(-1)!, rules = await loadRules(c);
  // Für Ruhezeit, Woche und Ausgleichszeitraum reicht der Blick vor den Monat zurück
  const back = addDays(first, -7 * Math.max(2, ...rules.map((r) => r.averageWeeks)));
  const people = (await c.query(
    `SELECT u.id, u.display_name AS name, (SELECT min(day)::text FROM worktime_shift s WHERE s.user_id = u.id AND NOT s.removed) AS first,
            worktime_closed_until(m.tenant_id, u.id) IS NOT NULL AS fixed
     FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND CASE WHEN $1::uuid IS NOT NULL THEN u.id = $1
       ELSE EXISTS (SELECT 1 FROM worktime_shift s WHERE s.user_id = u.id AND s.day BETWEEN $2 AND $3)
         OR EXISTS (SELECT 1 FROM worktime_payout o WHERE o.user_id = u.id AND o.withdrawn_at IS NULL AND o.day BETWEEN $2 AND $3)
         OR (m.active AND NOT EXISTS (SELECT 1 FROM worktime_person w WHERE w.user_id = u.id AND w.left_on < $2) AND EXISTS (SELECT 1 FROM membership_role r JOIN role o ON o.id = r.role_id WHERE r.membership_id = m.id AND 'worktime.own' = ANY(o.permissions))) END
     ORDER BY lower(u.display_name), u.id`, [userId ?? null, first, last])).rows as PersonRow[];
  if (userId && !people.length) throw new AppError(404, "NOT_FOUND");
  const ids = people.map((x) => x.id);
  const events = (await c.query(
    `SELECT e.user_id, to_char(e.month, 'YYYY-MM') AS month, e.account_minutes AS account, e.work_minutes - e.target_minutes AS balance, e.kind, e.reason, e.targets, e.created_at, u.display_name AS by FROM worktime_month_event e JOIN app_user u ON u.id = e.created_by WHERE e.user_id = ANY($1) AND e.month <= $2 ORDER BY e.seq`, [ids, first])).rows as EventRow[];
  // Der Übertrag rechnet ab dem letzten Abschluss weiter, sonst ab dem ersten erfassten Tag
  const since = people.map((x) => { const from = carryFrom(x, events.filter((e) => e.user_id === x.id), month).month; return from && `${from}-01` < back ? `${from}-01` : back; });
  const oldest = since.reduce((a, b) => (a < b ? a : b), back);
  const shifts = (await c.query(`${SHIFT} JOIN unnest($1::uuid[], $2::date[]) n(id, since) ON n.id = s.user_id WHERE s.day BETWEEN n.since AND $3 ORDER BY s.started_at`, [ids, since, last])).rows as ShiftRow[];
  const payouts = (await c.query(
    `SELECT x.id, x.user_id, x.day::text, x.minutes, x.note, x.created_at AS at, u.display_name AS by, x.withdrawn_reason AS "withdrawnReason" FROM worktime_payout x JOIN app_user u ON u.id = x.created_by WHERE x.user_id = ANY($1) AND x.day <= $2 ORDER BY x.day, x.created_at`, [ids, last])).rows as Payout[];
  const reductions = (await c.query(
    `SELECT id, user_id, to_char(month, 'YYYY-MM') AS month, kind, minutes, limit_minutes AS "limit", to_char(origin_month, 'YYYY-MM') AS origin, after_months AS after, created_at AS at, withdrawn_at IS NOT NULL AS withdrawn FROM worktime_reduction WHERE user_id = ANY($1) AND month <= $2 ORDER BY created_at, kind DESC, origin_month`, [ids, first])).rows as Reduction[];
  const schedules = (await c.query("SELECT user_id, hours, cap_mode, cap_minutes, cap_from::text, expiry_mode, expiry_months, expiry_from::text FROM work_schedule")).rows as Schedule[], standard = schedules.find((s) => s.user_id === null)!;
  const absences = (await c.query(`SELECT user_id, kind, first_day::text AS "from", last_day::text AS "to", part, from_time AS "fromTime", to_time AS "toTime" FROM absence WHERE user_id = ANY($1) AND last_day >= $2 AND first_day <= $3 ORDER BY first_day, from_time`, [ids, oldest, last])).rows as (Absence & { user_id: string; kind: Kind })[];
  const settings = new Map((await c.query(`SELECT user_id, hints, hints_note AS "hintsNote", planned_break AS "plannedBreak", opening_minutes AS "openingMinutes", left_on::text AS "leftOn", version FROM worktime_person WHERE user_id = ANY($1)`, [ids])).rows.map(({ user_id, ...x }) => [user_id as string, x as Settings]));
  const scheduleOf = (id: string) => schedules.find((s) => s.user_id === id);
  return people.map((person) => monthOf(person, {
    tenant, now, today, days, rules, shifts: shifts.filter((s) => s.user_id === person.id), events: events.filter((e) => e.user_id === person.id), payouts: payouts.filter((o) => o.user_id === person.id), absences: absences.filter((a) => a.user_id === person.id),
    reductions: reductions.filter((r) => r.user_id === person.id), hours: (scheduleOf(person.id) ?? standard).hours, rule: ruleOf(scheduleOf(person.id), standard), settings: settings.get(person.id) ?? { hints: true, hintsNote: "", plannedBreak: 0, openingMinutes: 0, leftOn: null, version: 0 },
  }));
}
export type WorktimeMonth = ReturnType<typeof monthOf>;

const nextMonth = (month: string) => addDays(monthDays(month).at(-1)!, 1).slice(0, 7);
/** Womit der Übertrag in einen Monat beginnt: Stand des letzten früheren Abschlusses, sonst der Anfangssaldo (`account` null) */
function carryFrom(person: PersonRow, events: EventRow[], month: string): { month: string | null; account: number | null } {
  const latest = new Map(events.filter((e) => e.month < month).map((e) => [e.month, e])); // aufsteigend nach seq, der letzte gilt
  const closed = [...latest.values()].filter((e) => e.kind === "closed" && e.account !== null).sort((a, b) => (a.month < b.month ? 1 : -1))[0];
  return closed ? { month: nextMonth(closed.month), account: closed.account } : { month: person.first?.slice(0, 7) ?? null, account: null };
}

const gone = (x: Basis, day: string) => !!x.settings.leftOn && day > x.settings.leftOn;
/** Soll, Arbeitszeit und Saldo eines Monats bis zum letzten beendeten Tag */
function sumsOf(person: PersonRow, days: string[], x: Basis) {
  const first = days[0]!, last = days.at(-1)!, valid = x.shifts.filter((s) => !s.removed), own = valid.filter((s) => s.day >= first && s.day <= last);
  const events = x.events.filter((e) => e.month === first.slice(0, 7)), event = events.at(-1), closed = event?.kind === "closed" ? event : undefined, open = valid.find((s) => !s.ended_at);
  const holiday = (day: string) => publicHolidays(Number(day.slice(0, 4)), x.tenant.federal_state).has(day);
  const planned = (day: string) => targetMinutes(day, x.hours, x.settings.plannedBreak);
  // Halbe Tage mindern das Soll zur Hälfte, einzelne Stunden um genau diese Zeit
  const due = (day: string) => Math.max(0, Math.round(planned(day) * (1 - awayShare(x.absences, day))) - awayMinutes(x.absences, day, x.hours));
  // Soll zählt ab dem ersten erfassten Tag bis zum Austritt. Beim Abschluss festgehaltenes Soll ändert sich nicht mehr.
  const target = (day: string) => (closed ? closed.targets![day] ?? 0 : !person.first || day < person.first || gone(x, day) || holiday(day) ? 0 : due(day));
  // Heute zählt erst mit, wenn die Schicht beendet ist
  let through = last < x.today ? last : own.some((s) => s.day === x.today) ? x.today : addDays(x.today, -1);
  if (open && open.day <= through) through = addDays(open.day, -1);
  const counted = own.filter((s) => s.day <= through).map((s) => toShift(s, x.now));
  const targets = Object.fromEntries(days.filter((d) => d <= through && target(d)).map((d) => [d, target(d)]));
  const totals = { target: Object.values(targets).reduce((a, b) => a + b, 0), work: counted.reduce((a, s) => a + workMinutes(s), 0), break: counted.reduce((a, s) => a + breakMinutes(s), 0) };
  return { valid, own, events, event, closed, holiday, planned, due, through, targets, totals: { ...totals, balance: totals.work - totals.target } };
}

function monthOf(person: PersonRow, x: Basis & { days: string[]; rules: WorktimeRule[] }) {
  const first = x.days[0]!, last = x.days.at(-1)!, month = first.slice(0, 7), state = x.tenant.federal_state, started = !!person.first && person.first <= last;
  const { valid, own, events, event, closed, holiday, planned, due, through, targets, totals } = sumsOf(person, x.days, x);
  // Übertrag: Stand am Ende des Vormonats
  const begin = carryFrom(person, x.events, month);
  let carry = begin.account ?? x.settings.openingMinutes;
  // Was der letzte Abschluss schon enthält, zählt nicht noch einmal
  const paid = (from: string, to: string) => x.payouts.filter((o) => !o.withdrawnReason && o.day >= from && o.day < to).reduce((sum, o) => sum + o.minutes, 0);
  carry -= paid(begin.account === null ? "" : `${begin.month!}-01`, first);
  if (started) for (let m = begin.month!; m < month; m = nextMonth(m)) carry += sumsOf(person, monthDays(m), x).totals.balance;
  const payouts = x.payouts.filter((o) => o.day >= first), paidOut = paid(first, "9999");
  const reducedIn = (m: string) => x.reductions.filter((r) => !r.withdrawn && r.month === m).reduce((sum, r) => sum + r.minutes, 0);
  const balance = carry + totals.balance - paidOut - reducedIn(month);
  // Nach dem Austritt wird nichts mehr gekürzt: Was dann noch auf dem Konto steht, ist auszuzahlen
  const rule: OvertimeRule = x.settings.leftOn && x.settings.leftOn <= last ? { cap: null, expiry: null } : x.rule, lots = started && !closed && (rule.cap || rule.expiry) ? overtimeLots(ledger(person, month, x, paid, reducedIn)) : [];
  const cut = overtimeReductions(lots, month, rule), after = overtimeReductions(lots, nextMonth(month), rule), sum = (list: typeof lots) => list.reduce((n, l) => n + l.minutes, 0);
  // Vorwarnung: was beim Abschluss dieses und des nächsten Monats wegfiele, wenn nichts mehr abgebaut wird
  const outlook = [
    ...(sum(cut.expiry) ? [{ kind: "expiry" as const, month, minutes: sum(cut.expiry) }] : []),
    ...(sum(after.expiry) > sum(cut.expiry) ? [{ kind: "expiry" as const, month: nextMonth(month), minutes: sum(after.expiry) - sum(cut.expiry) }] : []),
    ...(cut.over || after.over ? [{ kind: "cap" as const, month: cut.over ? month : nextMonth(month), minutes: cut.over || after.over }] : []),
  ];
  const calc = valid.map((s) => toShift(s, x.now));
  const hints = x.settings.hints ? worktimeHints(calc, x.rules, { timeZone: x.tenant.time_zone, state }) : new Map<string, WorktimeHint[]>();
  const average = x.settings.hints && through >= first ? averageHint(calc, through, person.first, x.rules, state, (d) => awayPart(x.absences, d, x.hours)) : null;

  const rows = x.days.filter((d) => d <= x.today).flatMap((day): Row[] => {
    const list = own.filter((s) => s.day === day);
    const workday = !!person.first && day >= person.first && !gone(x, day) && !!planned(day), away = x.absences.filter((a) => a.from <= day && day <= a.to), half = away.find((a) => a.part === "am" || a.part === "pm"), hours = away.filter((a) => a.part === "hours");
    const why: Pick<Row, "note" | "part" | "span"> = !workday ? { note: "", part: "", span: "" } : holiday(day) ? { note: "holiday", part: "", span: "" }
      : { note: away[0]?.kind ?? "", part: awayShare(x.absences, day) === 0.5 ? half!.part as "am" | "pm" : "", span: hours.map((a) => `${a.fromTime!}–${a.toTime!}`).join(", ") };
    if (list.length) return list.map((s, i) => { const t = toShift(s, x.now); return { day, shiftId: s.id, version: s.version, startedAt: s.started_at, endedAt: s.ended_at, breakMinutes: breakMinutes(t), workMinutes: s.ended_at ? workMinutes(t) : null, running: !s.ended_at, corrected: s.corrected, ...(i || why.note === "holiday" ? { note: "", part: "", span: "" } : why), missing: false, hints: i ? [] : hints.get(day) ?? [] }; });
    const missing = workday && !holiday(day) && due(day) > 0 && day < x.today;
    return why.note || missing ? [{ day, shiftId: null, version: 0, startedAt: null, endedAt: null, breakMinutes: 0, workMinutes: 0, running: false, corrected: false, ...why, missing, hints: [] }] : [];
  });
  const status = closed ? "closed" : event?.kind === "confirmed" ? "confirmed" : "open", over = last < x.today, ready = over && !own.some((s) => !s.ended_at);
  // Bestätigt und abgeschlossen wird genau der gezeigte Stand
  const etag = createHash("sha256").update(JSON.stringify([events.length, carry, paidOut, totals, own.map((s) => [s.id, s.version]), cut])).digest("hex").slice(0, 16);
  return {
    person: { id: person.id, name: person.name }, month, etag, status, over, ready, started,
    through: through >= first && !!person.first && person.first <= through ? through : null, totals, account: started ? { carry, paidOut, balance } : null, payouts: payouts.map(({ user_id: _, ...o }) => o),
    rule: rule.cap || rule.expiry ? rule : null, outlook, reductions: x.reductions.filter((r) => r.month === month).map(({ user_id: _, ...r }) => r), cut, targets, rows, average, hintsOff: !x.settings.hints,
    event: event ? { kind: event.kind, at: event.created_at, by: event.by, reason: event.reason } : null,
    leftOn: x.settings.leftOn, settings: { ...x.settings, openingFixed: person.fixed, lacksBreak: lacksBreak(x.hours) && !x.settings.plannedBreak },
  };
}

/** Stundenkonto Monat für Monat bis `month`; der Anfangssaldo zählt als im Monat vor der ersten Erfassung entstanden. */
function ledger(person: PersonRow, month: string, x: Basis, paid: (from: string, to: string) => number, reducedIn: (month: string) => number): OvertimeMonth[] {
  const start = person.first!.slice(0, 7), out: OvertimeMonth[] = [{ month: addDays(`${start}-01`, -1).slice(0, 7), earned: x.settings.openingMinutes, used: paid("", `${start}-01`) }];
  for (let m = start; m <= month; m = nextMonth(m)) {
    const event = x.events.filter((e) => e.month === m).at(-1);
    out.push({ month: m, earned: event?.kind === "closed" ? event.balance! : sumsOf(person, monthDays(m), x).totals.balance, used: paid(`${m}-01`, `${nextMonth(m)}-01`) + reducedIn(m) });
  }
  return out;
}

/** Jetziger Stand der angemeldeten Person */
export async function current(c: Client, p: Principal) {
  const now = Date.now(), s = (await c.query(`${SHIFT} WHERE s.user_id = $1 AND s.ended_at IS NULL AND NOT s.removed`, [p.userId])).rows[0] as ShiftRow | undefined;
  if (!s) return { state: "out" as const };
  const t = toShift(s, now);
  return { state: s.break_started_at ? "break" as const : "in" as const, shiftId: s.id, since: s.started_at, breakSince: s.break_started_at, workMinutes: workMinutes(t), breakMinutes: breakMinutes(t), forgotten: now - t.from > FORGOTTEN };
}

/** So lange darf ein Telefon ohne Verbindung einen Stempel nachreichen; danach hilft nur der begründete Nachtrag. */
const STAMP_DELAY = 7 * DAY;
export const STAMP_BODY = { type: "object", additionalProperties: false, required: ["kind", "at"], properties: { kind: { type: "string", enum: WORKTIME_STAMPS }, at: { ...instant, description: "Uhrzeit der Eingabe auf dem Gerät" } } } as const;
/** Stempel mit der Uhrzeit des Telefons; wann er ankam, hält die Datenbank fest. */
export async function stampFromDevice(c: Client, p: Principal, x: { kind: WorktimeStamp; at: string }): Promise<string> {
  const at = Date.parse(x.at), late = Date.now() - at;
  if (late < -CLOCK_SKEW) throw validationError([{ field: "at", code: "WORKTIME_FUTURE" }]);
  if (late > STAMP_DELAY) throw validationError([{ field: "at", code: "WORKTIME_LATE" }]);
  return (await c.query("INSERT INTO worktime_stamp (tenant_id, kind, at) VALUES ($1, $2, $3) RETURNING id", [p.tenantId, x.kind, new Date(at)])).rows[0].id;
}

interface Entry { startedAt: string; endedAt: string | null; breaks: { from: string; to: string }[]; reason: string }
function checkEntry(e: Entry) {
  const issues: Issue[] = [], from = Date.parse(e.startedAt), to = e.endedAt ? Date.parse(e.endedAt) : null, limit = Date.now() + CLOCK_SKEW;
  if (from > limit) issues.push({ field: "startedAt", code: "WORKTIME_FUTURE" });
  if (to !== null) {
    if (to <= from) issues.push({ field: "endedAt", code: "WORKTIME_ORDER" });
    else if (to - from > DAY) issues.push({ field: "endedAt", code: "WORKTIME_TOO_LONG" });
    else if (to > limit) issues.push({ field: "endedAt", code: "WORKTIME_FUTURE" });
  }
  const breaks = e.breaks.map((b) => [Date.parse(b.from), Date.parse(b.to)] as const).sort((a, b) => a[0] - b[0]);
  if (breaks.some(([a, b], i) => b <= a || a < from || b > (to ?? limit) || (i > 0 && a < breaks[i - 1]![1]))) issues.push({ field: "breaks", code: "WORKTIME_BREAK" });
  assertValid(issues);
}
/** Legt Nachtrag oder Korrektur an; der Trigger führt die Schicht nach. */
const correct = async (c: Client, p: Principal, userId: string, shiftId: string | null, e: Entry, removed = false): Promise<string> => (await c.query(
  `INSERT INTO worktime_correction (tenant_id, shift_id, user_id, started_at, ended_at, breaks, removed, reason)
   VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(range_agg(tstzrange(f, t)), '{}') FROM unnest($6::timestamptz[], $7::timestamptz[]) b(f, t)), $8, $9) RETURNING shift_id`,
  [p.tenantId, shiftId, userId, e.startedAt, e.endedAt, e.breaks.map((b) => b.from), e.breaks.map((b) => b.to), removed, e.reason.trim()])).rows[0].shift_id;

const HINT_TEXT: Record<HintCode, [string, string]> = {
  BREAK_SHORT: ["Pause zu kurz", "Break too short"], BREAK_LATE: ["Über 6 Stunden ohne Pause", "More than 6 hours without a break"], DAY_OVER: ["Mehr als 8 Stunden", "More than 8 hours"], DAY_MAX: ["Mehr als 10 Stunden", "More than 10 hours"],
  REST_SHORT: ["Weniger als 11 Stunden Ruhezeit", "Less than 11 hours of rest"], SUNDAY: ["Sonntagsarbeit", "Work on Sunday"], HOLIDAY: ["Feiertagsarbeit", "Work on a public holiday"], WEEK_MAX: ["Wochengrenze überschritten", "Weekly limit exceeded"], AVERAGE_OVER: ["Durchschnitt über 8 Stunden", "Average above 8 hours"],
};
const NOTE_TEXT: Record<Row["note"], [string, string]> = { "": ["", ""], holiday: ["Feiertag", "Public holiday"], vacation: ["Urlaub", "Vacation"], training: ["Schulung", "Training"], unavailable: ["Abwesend", "Absent"] };
const PART_TEXT: Record<Row["part"], [string, string]> = { "": ["", ""], am: [" (vormittags)", " (morning)"], pm: [" (nachmittags)", " (afternoon)"] };
const hoursText = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
const HEADER: Record<Lang, string[]> = {
  de: ["Person", "Tag", "Kommen", "Gehen", "Pause (Minuten)", "Arbeitszeit (Minuten)", "Soll (Minuten)", "Hinweis", "Korrigiert"],
  en: ["Person", "Day", "In", "Out", "Break (minutes)", "Working time (minutes)", "Target (minutes)", "Note", "Corrected"],
};
function toRows(m: WorktimeMonth, lang: Lang, timeZone: string): string[][] {
  const i = lang === "en" ? 1 : 0, iso = (at: Date) => new Date(localMs(at.getTime(), timeZone)).toISOString(), german = (day: string) => day.split("-").reverse().join(".");
  const time = (at: Date | null) => (at ? `${german(iso(at).slice(0, 10))} ${iso(at).slice(11, 16)}` : "");
  const paid = m.payouts.filter((o) => !o.withdrawnReason).map((o) => [m.person.name, german(o.day), "", "", "", "", "", `${["Überstunden ausgezahlt", "Overtime paid out"][i]}: ${hoursText(o.minutes)}`, ""]);
  const reduced = m.reductions.filter((r) => !r.withdrawn).map((r) => [m.person.name, german(monthDays(m.month).at(-1)!), "", "", "", "", "", r.kind === "cap"
    ? `${["Überstunden über der Obergrenze gekappt", "Overtime above the limit cut"][i]} (${hoursText(r.limit!)}): ${hoursText(r.minutes)}` : `${["Überstunden verfallen, entstanden", "Overtime expired, earned"][i]} ${r.origin!.slice(5)}/${r.origin!.slice(0, 4)}: ${hoursText(r.minutes)}`, ""]);
  return [...m.rows.map((r, n) => [
    m.person.name, german(r.day), time(r.startedAt), time(r.endedAt), r.shiftId ? String(r.breakMinutes) : "", r.shiftId && r.workMinutes !== null ? String(r.workMinutes) : "",
    // Das Soll gilt je Tag und steht deshalb nur in dessen erster Zeile
    m.rows[n - 1]?.day === r.day ? "" : String(m.targets[r.day] ?? 0), [NOTE_TEXT[r.note][i] + PART_TEXT[r.part][i] + (r.span && ` (${r.span})`), r.missing ? ["Nichts erfasst", "Nothing recorded"][i] : "", ...r.hints.map((h) => HINT_TEXT[h.code][i])].filter(Boolean).join(", "), r.corrected ? ["ja", "yes"][i]! : "",
  ]), ...paid, ...reduced];
}

/** Täglich, wo eine Regel gilt: Hinweis an die Person, bevor Stunden verfallen oder gekappt werden; einmal je Monat und Art. Ist nur Melden eingestellt, erfährt es auch die Leitung. */
async function warnOvertime(c: Client, job: Job) {
  const p = systemPrincipal(job.tenant_id), today = localDay(Date.now(), (await loadTenant(c, p)).time_zone);
  for (const m of await loadMonth(c, p, today.slice(0, 7))) for (const o of m.outlook) {
    const { id, name } = m.person, data = { number: "", title: "", kind: o.kind === "cap" && !m.rule!.cap!.cut ? "report" : o.kind, minutes: o.minutes, month: o.month }, key = `worktime-overtime:${id}:${o.kind}:${o.month}`;
    await notifyStaff(c, job.tenant_id, id, "", "worktime_overtime", key, { ...data, route: "worktime" });
    if (data.kind === "report") await notifyStaff(c, job.tenant_id, null, "worktime.manage", "worktime_overtime", `${key}:lead`, { ...data, kind: "lead", title: name, route: `worktime?user=${id}` });
  }
}
export const worktimeJobs: Record<string, JobHandler> = { "worktime.warn": { tx: warnOvertime } };

const month = { type: "string", pattern: "^20\\d{2}-(0[1-9]|1[0-2])$", description: "YYYY-MM" } as const;
const reason = { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" } as const;
const entry = {
  startedAt: instant, endedAt: { ...instant, type: ["string", "null"], description: "leer nur bei einer laufenden Schicht" },
  breaks: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: instant, to: instant } } }, reason,
} as const;

export async function worktimePlugin(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["worktime"], own = { permission: "worktime.own" }, manage = { permission: "worktime.manage" };
  /** Eigene Zeiten oder, mit dem Recht der Leitung, die einer anderen Person */
  const access = (req: FastifyRequest, userId?: string): Principal => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!p.permissions.has("worktime.manage")) { requirePermission(p, "worktime.own"); if (userId && userId !== p.userId) throw new AppError(403, "FORBIDDEN"); }
    return p;
  };
  const view = (p: Principal, m: WorktimeMonth) => {
    const self = p.userId === m.person.id, lead = p.permissions.has("worktime.manage"), { targets: _, cut: _cut, settings, ...rest } = m;
    return { ...rest, settings: lead ? settings : null, can: { edit: m.status !== "closed" && (lead || p.permissions.has("worktime.own")), confirm: self && p.permissions.has("worktime.own") && m.ready && m.started && m.status === "open", close: lead && m.ready && m.started && m.status !== "closed", reopen: lead && m.status === "closed", payout: lead && m.started && m.status !== "closed" } };
  };

  app.get("/api/v1/worktime", {
    schema: { tags, summary: "Monat einer Person mit Zeilen, Hinweisen, Soll und Saldo; ohne userId der eigene, dann mit jetzigem Stand", querystring: { type: "object", additionalProperties: false, properties: { month, userId: uuid } } },
  }, async (req) => {
    const q = req.query as { month?: string; userId?: string }, p = access(req, q.userId);
    return db.asPrincipal(p, async (c) => {
      const today = localDay(Date.now(), (await loadTenant(c, p)).time_zone), id = q.userId ?? p.userId;
      return { ...view(p, (await loadMonth(c, p, q.month ?? today.slice(0, 7), id))[0]!), now: id === p.userId && p.permissions.has("worktime.own") ? await current(c, p) : null };
    });
  });
  app.get("/api/v1/worktime/overview", { config: manage, schema: { tags, summary: "Monat aller Personen", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month } } } }, async (req) => {
    const p = access(req);
    return db.asPrincipal(p, async (c) => ({
      value: (await loadMonth(c, p, (req.query as { month: string }).month)).map((m) => ({ id: m.person.id, name: m.person.name, started: m.started, status: m.status, running: m.rows.some((r) => r.running), hints: m.rows.reduce((n, r) => n + r.hints.length, m.average ? 1 : 0), ...m.totals, account: m.account?.balance ?? 0, outlook: m.outlook })),
    }));
  });
  app.get("/api/v1/worktime/export", {
    schema: { tags, summary: "Monat als CSV; all=true für alle Personen", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month, userId: uuid, all: { type: "string", enum: ["true"] } } } },
  }, async (req, reply) => {
    const q = req.query as { month: string; userId?: string; all?: string }, p = access(req, q.userId), lang = pickLang(req.headers["accept-language"]);
    if (q.all) requirePermission(p, "worktime.manage");
    const csv = await db.asPrincipal(p, async (c) => {
      const zone = (await loadTenant(c, p)).time_zone, months = await loadMonth(c, p, q.month, q.all ? undefined : q.userId ?? p.userId);
      return toCsv([HEADER[lang], ...months.flatMap((m) => toRows(m, lang, zone))]);
    });
    const name = `arbeitszeit-${q.month}.csv`;
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"; filename*=UTF-8''${name}`).send(`\uFEFF${csv}`);
  });

  app.post("/api/v1/worktime/stamps", {
    config: own, schema: { tags, summary: "Kommen (in), Pause (break), Weiter (resume), Gehen (out); es gilt die Uhrzeit des Servers", body: { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { type: "string", enum: WORKTIME_STAMPS } } } },
  }, async (req, reply) => {
    const p = access(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await c.query("INSERT INTO worktime_stamp (tenant_id, kind) VALUES ($1, $2)", [p.tenantId, (req.body as { kind: WorktimeStamp }).kind]);
      return current(c, p);
    }));
  });

  // ── Nachtragen und korrigieren ──
  app.post("/api/v1/worktime/shifts", {
    schema: { tags, summary: "Schicht nachtragen", body: { type: "object", additionalProperties: false, required: ["startedAt", "endedAt", "breaks", "reason"], properties: { ...entry, endedAt: instant, userId: { ...uuid, description: "nur mit worktime.manage eine andere Person" } } } },
  }, async (req, reply) => {
    const body = req.body as Entry & { userId?: string }, p = access(req, body.userId), userId = body.userId ?? p.userId;
    checkEntry(body);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND partner_id IS NULL", [userId])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      return { id: await correct(c, p, userId, null, body) };
    }));
  });
  /** Fremde Schichten sind ohne Recht wie nicht vorhanden */
  const load = async (c: Client, p: Principal, id: string): Promise<ShiftRow> => {
    const s = (await c.query(`${SHIFT} WHERE s.id = $1`, [id])).rows[0] as ShiftRow | undefined;
    if (!s || (s.user_id !== p.userId && !p.permissions.has("worktime.manage"))) throw new AppError(404, "NOT_FOUND");
    return s;
  };
  /** Geprüfter Stand zum Ändern; die Sperre je Person hält ihn bis zum Ende der Transaktion fest */
  const locked = async (c: Client, p: Principal, req: FastifyRequest) => {
    await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, (await load(c, p, idOf(req))).user_id]);
    const s = await load(c, p, idOf(req));
    assertVersion(req.headers["if-match"], s.version);
    return s;
  };
  app.get("/api/v1/worktime/shifts/:id", { schema: { tags, summary: "Schicht mit Rohstempeln und Korrekturen", params: idParams } }, async (req, reply) => {
    const p = access(req);
    return db.asPrincipal(p, async (c) => {
      const s = await load(c, p, idOf(req));
      reply.header("etag", `W/"${s.version}"`);
      return {
        id: s.id, userId: s.user_id, day: s.day, startedAt: s.started_at, endedAt: s.ended_at, breaks: s.breaks, removed: s.removed, version: s.version,
        stamps: (await c.query(`SELECT kind, at, CASE WHEN received_at - at > interval '2 minutes' THEN received_at END AS "receivedAt" FROM worktime_stamp WHERE shift_id = $1 ORDER BY at, received_at`, [s.id])).rows,
        corrections: (await c.query(`SELECT s.started_at AS "startedAt", s.ended_at AS "endedAt", ${BREAKS} AS breaks, s.removed, s.reason, s.created_at AS at, u.display_name AS by FROM worktime_correction s JOIN app_user u ON u.id = s.created_by WHERE s.shift_id = $1 ORDER BY s.created_at`, [s.id])).rows,
      };
    });
  });
  app.put("/api/v1/worktime/shifts/:id", { schema: { tags, summary: "Schicht korrigieren: neuer Stand mit Begründung, die Rohstempel bleiben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["startedAt", "endedAt", "breaks", "reason"], properties: entry } } }, async (req) => {
    const p = access(req), body = req.body as Entry;
    checkEntry(body);
    return db.asPrincipal(p, async (c) => {
      const s = await locked(c, p, req);
      return { id: await correct(c, p, s.user_id, s.id, body) };
    });
  });
  app.post("/api/v1/worktime/shifts/:id/remove", { schema: { tags, summary: "Irrtümliche Schicht entfernen; sie bleibt mit Begründung gespeichert; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason } } } }, async (req, reply) => {
    const p = access(req);
    await db.asPrincipal(p, async (c) => {
      const s = await locked(c, p, req);
      await correct(c, p, s.user_id, s.id, { startedAt: s.started_at.toISOString(), endedAt: s.ended_at?.toISOString() ?? null, breaks: s.breaks, reason: (req.body as { reason: string }).reason }, true);
    });
    return reply.code(204).send();
  });

  // ── Monat ──
  const step = (action: "confirm" | "close" | "reopen", summary: string, config: object) => app.post(`/api/v1/worktime/months/:userId/:month/${action}`, {
    config, schema: { tags, summary, params: { type: "object", required: ["userId", "month"], properties: { userId: uuid, month } }, body: { type: "object", additionalProperties: false, properties: { reason: { type: "string", maxLength: 500 } } } },
  }, async (req, reply) => {
    const { userId, month: value } = req.params as { userId: string; month: string }, p = access(req, userId), note = (req.body as { reason?: string }).reason?.trim() ?? "";
    // Bestätigen kann nur die Person selbst
    if (action === "confirm" && userId !== p.userId) throw new AppError(403, "FORBIDDEN");
    await db.asPrincipal(p, async (c) => {
      await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, userId]);
      const m = (await loadMonth(c, p, value, userId))[0]!;
      assertVersion(req.headers["if-match"], m.etag);
      if (action === "reopen") { if (m.status !== "closed") throw new AppError(409, "WORKTIME_STATE"); } else {
        if (m.status === "closed") throw new AppError(409, "WORKTIME_CLOSED");
        if (!m.over) throw new AppError(409, "WORKTIME_MONTH_RUNNING");
        if (!m.ready) throw new AppError(409, "WORKTIME_SHIFT_OPEN");
        if (action === "confirm" && m.status === "confirmed") throw new AppError(409, "WORKTIME_STATE");
      }
      // Ohne Bestätigung der Person verlangt der Abschluss eine Begründung
      if (!note && (action === "reopen" || (action === "close" && m.status !== "confirmed"))) assertValid([{ field: "reason", code: "REQUIRED" }]);
      // Kürzungen stehen als eigene Buchungen neben dem Abschluss; das Konto endet nach ihnen
      const cuts = action !== "close" ? [] : [...m.cut.expiry.map((l) => ({ kind: "expiry", minutes: l.minutes, limit: null as number | null, origin: `${l.month}-01` as string | null, after: m.rule!.expiry!.months as number | null })), ...(m.cut.over && m.rule!.cap!.cut ? [{ kind: "cap", minutes: m.cut.over, limit: m.rule!.cap!.minutes, origin: null, after: null }] : [])];
      for (const r of cuts) await c.query("INSERT INTO worktime_reduction (tenant_id, user_id, month, kind, minutes, limit_minutes, origin_month, after_months) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [p.tenantId, userId, `${value}-01`, r.kind, r.minutes, r.limit, r.origin, r.after]);
      const { totals: t } = m, sums = action === "reopen" ? [null, null, null, null, null] : [t.target, t.work, t.break, ...(action === "close" ? [JSON.stringify(m.targets), (m.account?.balance ?? m.settings.openingMinutes) - cuts.reduce((sum, r) => sum + r.minutes, 0)] : [null, null])];
      await c.query("INSERT INTO worktime_month_event (tenant_id, user_id, month, kind, reason, target_minutes, work_minutes, break_minutes, targets, account_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [p.tenantId, userId, `${value}-01`, { confirm: "confirmed", close: "closed", reopen: "reopened" }[action], note, ...sums]);
    });
    return reply.code(204).send();
  });
  step("confirm", "Eigenen Monat bestätigen; verlangt If-Match", own);
  step("close", "Monat abschließen; ohne Bestätigung der Person nur mit Begründung; verlangt If-Match", manage);
  step("reopen", "Abgeschlossenen Monat mit Begründung wieder öffnen; verlangt If-Match", manage);

  // ── Überstunden auszahlen ──
  app.post("/api/v1/worktime/payouts", {
    config: manage, schema: { tags, summary: "Ausgezahlte Überstunden vom Stundenkonto abziehen; nur Aufzeichnung, ohne Geldbetrag und Buchung", body: { type: "object", additionalProperties: false, required: ["userId", "day", "minutes"], properties: { userId: uuid, day: { type: "string", format: "date" }, minutes: { type: "integer", minimum: 1, maximum: 60000 }, note: { type: "string", maxLength: 500 } } } },
  }, async (req, reply) => {
    const p = access(req), b = req.body as { userId: string; day: string; minutes: number; note?: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const today = localDay(Date.now(), (await loadTenant(c, p)).time_zone);
      if (b.day > today) assertValid([{ field: "day", code: "WORKTIME_FUTURE" }]);
      await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, b.userId]);
      // Gedeckt sein muss die Auszahlung in ihrem Monat und heute
      const m = (await loadMonth(c, p, b.day.slice(0, 7), b.userId))[0]!, now = (await loadMonth(c, p, today.slice(0, 7), b.userId))[0]!;
      if (m.status === "closed") throw new AppError(409, "WORKTIME_CLOSED");
      if (Math.min(m.account?.balance ?? 0, now.account?.balance ?? 0) < b.minutes) assertValid([{ field: "minutes", code: "WORKTIME_PAYOUT_TOO_HIGH" }]);
      return (await c.query("INSERT INTO worktime_payout (tenant_id, user_id, day, minutes, note) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, b.userId, b.day, b.minutes, b.note?.trim() ?? ""])).rows[0];
    }));
  });
  app.post("/api/v1/worktime/payouts/:id/withdraw", { config: manage, schema: { tags, summary: "Falsch erfasste Auszahlung mit Begründung zurücknehmen; die Stunden stehen wieder auf dem Konto", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason } } } }, async (req, reply) => {
    const p = access(req);
    await db.asPrincipal(p, async (c) => {
      const x = (await c.query("SELECT withdrawn_at FROM worktime_payout WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      if (x.withdrawn_at) throw new AppError(409, "WORKTIME_STATE");
      await c.query("UPDATE worktime_payout SET withdrawn_at = now(), withdrawn_reason = $2 WHERE id = $1", [idOf(req), (req.body as { reason: string }).reason.trim()]);
    });
    return reply.code(204).send();
  });

  app.put("/api/v1/worktime/people/:id", {
    config: manage, schema: { tags, summary: "Hinweise, eingeplante Pause, Anfangssaldo und letzter Arbeitstag einer Person; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["hints", "plannedBreak"], properties: { hints: { type: "boolean" }, hintsNote: { type: "string", maxLength: 500, description: "Pflicht, wenn die Hinweise aus sind" }, plannedBreak: { type: "integer", minimum: 0, maximum: 240 }, openingMinutes: { type: "integer", minimum: -60000, maximum: 60000, description: "Stundenkonto vor dem ersten erfassten Tag; fest, sobald ein Monat abgeschlossen ist" }, leftOn: { ...day, type: ["string", "null"], description: "Letzter Arbeitstag; danach zählt kein Soll mehr" } } } },
  }, async (req, reply) => {
    const p = access(req), b = req.body as { hints: boolean; hintsNote?: string; plannedBreak: number; openingMinutes?: number; leftOn?: string | null }, note = b.hintsNote?.trim() ?? "";
    if (!b.hints && !note) assertValid([{ field: "hintsNote", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND partner_id IS NULL", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, idOf(req)]);
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM worktime_person WHERE user_id = $1", [idOf(req)])).rows[0]?.version ?? 0);
      await c.query(
        `INSERT INTO worktime_person (tenant_id, user_id, hints, hints_note, planned_break, opening_minutes, left_on) VALUES ($1,$2,$3,$4,$5,coalesce($6, 0),$7)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET hints = EXCLUDED.hints, hints_note = EXCLUDED.hints_note, planned_break = EXCLUDED.planned_break, opening_minutes = coalesce($6, worktime_person.opening_minutes), left_on = CASE WHEN $8 THEN $7::date ELSE worktime_person.left_on END`, [p.tenantId, idOf(req), b.hints, note, b.plannedBreak, b.openingMinutes ?? null, b.leftOn ?? null, b.leftOn !== undefined]);
    });
    return reply.code(204).send();
  });
}
