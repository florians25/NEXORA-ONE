import type { Client } from "../db.ts";
import { assertValid } from "../errors.ts";

/** Auswahl eines Auswertungszeitraums. Die Zahlen sind Tage, `year` das laufende Kalenderjahr, `own` von–bis. */
export const PERIOD_PRESETS = ["7", "14", "30", "60", "90", "year", "12m", "own"] as const;
/** Zwei Jahre, auch wenn ein Schaltjahr darin liegt; beide Randtage zählen */
export const PERIOD_MAX = 731;
/** Auswertungen mit gespeicherter Wahl und ihre Vorgabe. `ahead` blickt voraus statt zurück. */
export const PERIODS = {
  "home-flow": { preset: "14", ahead: false }, "home-sla": { preset: "30", ahead: false }, "home-expiring": { preset: "60", ahead: true },
  quality: { preset: "90", ahead: false }, repairs: { preset: "90", ahead: false }, pipeline: { preset: "90", ahead: false }, workflows: { preset: "30", ahead: false },
} as const satisfies Record<string, { preset: (typeof PERIOD_PRESETS)[number]; ahead: boolean }>;
export type PeriodName = keyof typeof PERIODS;
export interface PeriodChoice { preset: string; from?: string; to?: string }
export interface Period { preset: string; from: string; to: string }

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const shift = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
/** Länge in Tagen, beide Randtage eingeschlossen */
export const periodDays = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** Prüft von ≤ bis und die Obergrenze; für alle Auswertungen gleich. */
export function assertPeriod(from: unknown, to: unknown) {
  if (!isDay(from) || !isDay(to)) return assertValid([{ field: isDay(from) ? "to" : "from", code: "INVALID_VALUE" }]);
  const days = periodDays(from, to);
  assertValid(days < 1 ? [{ field: "to", code: "PERIOD_ORDER" }] : days > PERIOD_MAX ? [{ field: "to", code: "PERIOD_TOO_LONG" }] : []);
}

/** Prüft eine Wahl, bevor sie gespeichert wird. `null` stellt die Vorgabe wieder her. */
export function assertChoice(name: string, value: unknown) {
  if (!Object.hasOwn(PERIODS, name)) assertValid([{ field: "key", code: "INVALID_VALUE" }]);
  if (value === null) return;
  const v = value as Partial<PeriodChoice>;
  if (typeof v !== "object" || !PERIOD_PRESETS.includes(v.preset as never)) return assertValid([{ field: "preset", code: "INVALID_VALUE" }]);
  if (v.preset === "own") assertPeriod(v.from, v.to);
}

/** Kalendertage einer Wahl, beide Randtage eingeschlossen */
export function periodRange(choice: PeriodChoice, today: string, ahead = false): Period {
  const { preset } = choice, year = Number(today.slice(0, 4));
  if (preset === "own") return { preset, from: choice.from!, to: choice.to! };
  if (preset === "year") return ahead ? { preset, from: today, to: `${year}-12-31` } : { preset, from: `${year}-01-01`, to: today };
  if (preset === "12m") return ahead ? { preset, from: today, to: shift(today, 365) } : { preset, from: shift(today, -364), to: today };
  return ahead ? { preset, from: today, to: shift(today, Number(preset)) } : { preset, from: shift(today, 1 - Number(preset)), to: today };
}

/** Der gleich lange Zeitraum unmittelbar davor */
export function previousPeriod({ from, to }: { from: string; to: string }): { from: string; to: string } {
  return { from: shift(from, -periodDays(from, to)), to: shift(from, -1) };
}

/** Gespeicherte Wahl der angemeldeten Person; Unlesbares fällt auf die Vorgabe zurück. Tage gelten in der Zeitzone des Mandanten. */
export async function loadPeriods<N extends PeriodName>(c: Client, names: readonly N[]): Promise<Record<N, Period>> {
  const { today } = (await c.query("SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM tenant WHERE id = current_tenant()")).rows[0] as { today: string };
  const { rows } = await c.query("SELECT key, value FROM user_preference WHERE user_id = current_actor() AND key = ANY($1)", [names.map((n) => `period:${n}`)]);
  return Object.fromEntries(names.map((name) => {
    const fallback: PeriodChoice = { preset: PERIODS[name].preset };
    let choice = (rows.find((r) => r.key === `period:${name}`)?.value ?? fallback) as PeriodChoice;
    try { assertChoice(name, choice); } catch { choice = fallback; }
    return [name, periodRange(choice, today, PERIODS[name].ahead)];
  })) as Record<N, Period>;
}
export const loadPeriod = async (c: Client, name: PeriodName): Promise<Period> => (await loadPeriods(c, [name]))[name];

/** Balken je Tag bis zwei Monate, danach je Woche, ab einem halben Jahr je Monat: lesbar statt lückenlos */
export function periodStep({ from, to }: { from: string; to: string }): "day" | "week" | "month" {
  const days = periodDays(from, to);
  return days <= 62 ? "day" : days <= 186 ? "week" : "month";
}
