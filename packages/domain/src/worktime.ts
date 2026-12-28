import { publicHolidays, type WeeklyHours } from "./calendar.ts";
import { addMonths } from "./contracts.ts";
import { addDays, splitByDay } from "./time.ts";

/**
 * Arbeitszeit einer Person: Hinweise und Soll. Reine Funktionen ohne Datenbank.
 * Hinweise sperren nichts und ziehen nichts ab. Sie ersetzen keine arbeitsrechtliche Prüfung.
 */

const MINUTE = 60_000;
export const WORKTIME_STAMPS = ["in", "break", "resume", "out"] as const;
export type WorktimeStamp = (typeof WORKTIME_STAMPS)[number];

/** Grenzwerte in Minuten ab einem Tag; null = gilt nicht */
export interface WorktimeRule {
  validFrom: string; source: string;
  breakAfter: number; breakMinutes: number; longBreakAfter: number; longBreakMinutes: number; breakPart: number; maxStretch: number;
  dayNormal: number | null; dayMax: number | null; weekMax: number | null; averageWeeks: number; restMinutes: number;
}
/** Zeitpunkte in Millisekunden; `day` ist der fachliche Tag des Beginns */
export interface WorktimeShift { day: string; from: number; to: number; breaks: readonly (readonly [from: number, to: number])[] }

export const HINT_CODES = ["BREAK_SHORT", "BREAK_LATE", "DAY_OVER", "DAY_MAX", "REST_SHORT", "SUNDAY", "HOLIDAY", "WEEK_MAX", "AVERAGE_OVER"] as const;
export type HintCode = (typeof HINT_CODES)[number];
/** `minutes` ist der erfasste, `limit` der verglichene Wert */
export interface WorktimeHint { code: HintCode; minutes?: number; limit?: number }

/** Gerechnet wird mit vollen Minuten, wie sie angezeigt werden: So geht jede Zeile sichtbar auf. */
const minute = (at: number) => Math.floor(at / MINUTE);
export const breakMinutes = (s: Pick<WorktimeShift, "breaks">) => s.breaks.reduce((sum, [from, to]) => sum + minute(to) - minute(from), 0);
export const workMinutes = (s: WorktimeShift) => minute(s.to) - minute(s.from) - breakMinutes(s);

/** Am Tag geltende Grenzwerte; die jüngste Fassung, die schon gilt */
export const ruleOn = (rules: readonly WorktimeRule[], day: string): WorktimeRule | undefined =>
  rules.filter((r) => r.validFrom <= day).sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))[0];

/** Pausen und Höchstzeit eines Tages. Lücken zwischen zwei Schichten desselben Tages zählen als Pause. */
function dayHints(shifts: readonly WorktimeShift[], rule: WorktimeRule): WorktimeHint[] {
  const out: WorktimeHint[] = [];
  const worked = shifts.reduce((sum, s) => sum + workMinutes(s), 0);
  const gaps = [...shifts.flatMap((s) => s.breaks), ...shifts.slice(1).map((s, i) => [shifts[i]!.to, s.from] as const)]
    .map(([from, to]) => [minute(from), minute(to)] as const).filter(([from, to]) => to - from >= rule.breakPart).sort((a, b) => a[0] - b[0]);
  const rested = gaps.reduce((sum, [from, to]) => sum + to - from, 0);
  const needed = worked > rule.longBreakAfter ? rule.longBreakMinutes : worked > rule.breakAfter ? rule.breakMinutes : 0;
  if (rested < needed) out.push({ code: "BREAK_SHORT", minutes: rested, limit: needed });
  else {
    let at = minute(shifts[0]!.from), longest = 0;
    for (const [from, to] of [...gaps, [minute(shifts.at(-1)!.to), 0] as const]) { longest = Math.max(longest, from - at); at = to; }
    if (longest > rule.maxStretch) out.push({ code: "BREAK_LATE", minutes: longest, limit: rule.maxStretch });
  }
  if (rule.dayMax !== null && worked > rule.dayMax) out.push({ code: "DAY_MAX", minutes: worked, limit: rule.dayMax });
  else if (rule.dayNormal !== null && worked > rule.dayNormal) out.push({ code: "DAY_OVER", minutes: worked, limit: rule.dayNormal });
  return out;
}

/** Montag der Woche eines Tages */
const monday = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/**
 * Hinweise je Tag. `shifts` sind aufsteigend und enthalten auch die Schicht vor dem ersten gefragten Tag, damit die Ruhezeit stimmt.
 * Zusammen gehört, was am selben Tag beginnt; Ruhezeit ist der Abstand zur letzten Schicht eines früheren Tages.
 */
export function worktimeHints(shifts: readonly WorktimeShift[], rules: readonly WorktimeRule[], place: { timeZone: string; state: string | null }): Map<string, WorktimeHint[]> {
  const out = new Map<string, WorktimeHint[]>(), weeks = new Map<string, number>();
  let last: WorktimeShift | undefined;
  for (const [day, own] of Map.groupBy(shifts, (s) => s.day)) {
    const rule = ruleOn(rules, day);
    if (!rule) continue;
    const hints = dayHints(own, rule);
    if (last && minute(own[0]!.from) - minute(last.to) < rule.restMinutes) hints.push({ code: "REST_SHORT", minutes: minute(own[0]!.from) - minute(last.to), limit: rule.restMinutes });
    // Sonn- und Feiertag gelten von 0 bis 24 Uhr, also auch für den Teil einer Nachtschicht
    const days = own.flatMap((s) => splitByDay(s.from, s.to, place.timeZone).filter((x) => minute(x.to) > minute(x.from)).map((x) => x.day));
    if (days.some((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0)) hints.push({ code: "SUNDAY" });
    if (days.some((d) => publicHolidays(Number(d.slice(0, 4)), place.state).has(d))) hints.push({ code: "HOLIDAY" });
    const week = monday(day), total = (weeks.get(week) ?? 0) + own.reduce((sum, s) => sum + workMinutes(s), 0);
    if (rule.weekMax !== null && total > rule.weekMax) hints.push({ code: "WEEK_MAX", minutes: total, limit: rule.weekMax });
    weeks.set(week, total);
    out.set(day, hints);
    last = own.at(-1);
  }
  return out;
}

/**
 * Durchschnitt je Werktag (Montag bis Samstag ohne Feiertage und Abwesenheiten, halbe Tage zur Hälfte, Stunden anteilig) im Ausgleichszeitraum bis `until`.
 * Erst wenn so lange erfasst wurde; vorher ließe sich über den Ausgleich nichts sagen.
 */
export function averageHint(shifts: readonly WorktimeShift[], until: string, firstDay: string | null, rules: readonly WorktimeRule[], state: string | null, away: (day: string) => number): WorktimeHint | null {
  const rule = ruleOn(rules, until);
  if (!rule || rule.dayNormal === null || !firstDay) return null;
  const from = addDays(until, 1 - rule.averageWeeks * 7);
  if (firstDay > from) return null;
  let days = 0;
  for (let d = from; d <= until; d = addDays(d, 1)) if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0 && !publicHolidays(Number(d.slice(0, 4)), state).has(d) ) days += 1 - away(d);
  const worked = shifts.filter((s) => s.day >= from && s.day <= until).reduce((sum, s) => sum + workMinutes(s), 0);
  return days && worked > days * rule.dayNormal ? { code: "AVERAGE_OVER", minutes: Math.round(worked / days), limit: rule.dayNormal } : null;
}

const clock = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Soll eines Tages laut Arbeitszeitmodell. Die eingeplante Pause gilt nur für Tage über 6 Stunden, in denen das Modell keine Lücke hat. */
export function targetMinutes(day: string, hours: WeeklyHours, plannedBreak: number): number {
  const windows = hours[String(new Date(`${day}T00:00:00Z`).getUTCDay() || 7)] ?? [];
  const sum = windows.reduce((a, [from, to]) => a + clock(to) - clock(from), 0);
  return windows.length === 1 && sum > 360 ? sum - plannedBreak : sum;
}
/** Hat das Modell lange Tage ohne Pause? Dann ist das Soll zu hoch, solange keine Pause eingeplant ist. */
export const lacksBreak = (hours: WeeklyHours) => Object.values(hours).some((w) => w.length === 1 && clock(w[0]![1]) - clock(w[0]![0]) > 360);

export const monthDays = (month: string): string[] => {
  const days: string[] = [];
  for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) days.push(d);
  return days;
};

// ── Obergrenze und Verfall von Überstunden ──
// Rechnen nur, was der Betrieb eingestellt hat. Ob eine Kappung oder ein Verfall zulässig ist, ist arbeitsrechtlich ungeprüft.

/** Ein Monat (YYYY-MM) des Stundenkontos: `earned` ist sein Saldo, `used` sind Auszahlungen und Kürzungen */
export interface OvertimeMonth { month: string; earned: number; used: number }
/** Noch nicht abgebaute Überstunden eines Monats */
export interface OvertimeLot { month: string; minutes: number }
export const CAP_MODES = ["default", "off", "report", "cut"] as const;
export const EXPIRY_MODES = ["default", "off", "on"] as const;
/** `from` ist der erste Monat, dessen Abschluss kürzen darf */
export interface OvertimeRule { cap: { cut: boolean; minutes: number; from: string } | null; expiry: { months: number; from: string } | null }

/** Überstunden nach Herkunftsmonat, älteste zuerst. Minusmonate, Auszahlungen und Kürzungen verbrauchen immer die ältesten; ein Minus trägt zuerst der nächste Überschuss ab. */
export function overtimeLots(months: readonly OvertimeMonth[]): OvertimeLot[] {
  let lots: OvertimeLot[] = [], debt = 0;
  for (const m of months) {
    if (m.earned > 0) { const rest = Math.max(0, m.earned - debt); debt = Math.max(0, debt - m.earned); if (rest) lots.push({ month: m.month, minutes: rest }); }
    let need = m.used - Math.min(0, m.earned);
    lots = lots.flatMap((l) => { const taken = Math.min(need, l.minutes); need -= taken; return l.minutes > taken ? [{ ...l, minutes: l.minutes - taken }] : []; });
    debt += need;
  }
  return lots;
}

/** Was beim Abschluss von `month` verfällt und danach über der Obergrenze liegt. Zuerst der Verfall, die Obergrenze gilt für den Rest. */
export function overtimeReductions(lots: readonly OvertimeLot[], month: string, rule: OvertimeRule): { expiry: OvertimeLot[]; over: number } {
  const { cap, expiry } = rule;
  const old = expiry && month >= expiry.from ? lots.filter((l) => l.month <= addMonths(`${month}-01`, -expiry.months).slice(0, 7)) : [];
  const rest = lots.reduce((sum, l) => sum + l.minutes, 0) - old.reduce((sum, l) => sum + l.minutes, 0);
  return { expiry: old, over: cap && month >= cap.from ? Math.max(0, rest - cap.minutes) : 0 };
}
