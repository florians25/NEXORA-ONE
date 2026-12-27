import { localMs, toInstant } from "./calendar.ts";

export const TIME_KINDS = ["work", "travel", "break"] as const;
export type TimeKind = (typeof TIME_KINDS)[number];

/** Beginn eines Kalendertags YYYY-MM-DD in der Zeitzone, als Zeitpunkt. */
export const startOfDay = (day: string, timeZone: string): number => toInstant(Date.parse(`${day}T00:00:00Z`), timeZone);
export const localDay = (at: number, timeZone: string): string => new Date(localMs(at, timeZone)).toISOString().slice(0, 10);
export function addDays(day: string, count: number): string {
  const d = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + count)), month = d.getUTCMonth() + 1, date = d.getUTCDate();
  if (Number.isNaN(month)) throw new RangeError(`kein Datum: ${day}`);
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${month < 10 ? "0" : ""}${month}-${date < 10 ? "0" : ""}${date}`;
}

/** Teilt eine Zeitspanne an den örtlichen Mitternachten; Tage mit Zeitumstellung haben 23 oder 25 Stunden. */
export function splitByDay(from: number, to: number, timeZone: string): { day: string; from: number; to: number }[] {
  const parts: { day: string; from: number; to: number }[] = [];
  let at = from;
  while (at < to) {
    const day = localDay(at, timeZone);
    const end = Math.min(to, startOfDay(addDays(day, 1), timeZone));
    parts.push({ day, from: at, to: end });
    at = end;
  }
  return parts;
}

export interface BillingRule { roundingMinutes: number; roundingMode: "up" | "nearest"; minimumMinutes: number }

/** Abrechenbare Minuten einer Buchung. Angefangene Sekunden zählen beim Aufrunden erst ab einer vollen Minute. */
export function billableMinutes(seconds: number, rule: BillingRule): number {
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return 0;
  const steps = minutes / rule.roundingMinutes;
  return Math.max(rule.minimumMinutes, (rule.roundingMode === "up" ? Math.ceil(steps) : Math.round(steps)) * rule.roundingMinutes);
}
