import { add, compare, isZero, multiply, round } from "./money.ts";

// Verzug und Verzugszinsen nach §§ 286, 288 BGB. Mahngebühren und die Pauschale nach § 288 Abs. 5 BGB werden nie automatisch angesetzt.

export interface BaseRate { validFrom: string; rate: string; source: string }
/** Basiszinssätze nach § 247 BGB; spätere Werte ergänzt der Mandant mit Quelle. Ältere Zeiträume fehlen bewusst (nicht am Original geprüft). */
export const BASE_RATES: readonly BaseRate[] = [
  { validFrom: "2025-01-01", rate: "2.27", source: "Deutsche Bundesbank, Basiszinssatz nach § 247 BGB (Sekundärquelle: Tabelle eines Dritten)" },
  { validFrom: "2025-07-01", rate: "1.27", source: "Deutsche Bundesbank, Bekanntgabe zum 1. Juli 2025" },
  { validFrom: "2026-01-01", rate: "1.27", source: "Deutsche Bundesbank, Bekanntgabe zum 1. Januar 2026" },
  { validFrom: "2026-07-01", rate: "1.52", source: "Deutsche Bundesbank, Bekanntgabe zum 1. Juli 2026" },
  { validFrom: "2027-01-01", rate: "2.02", source: "Deutsche Bundesbank, Bekanntgabe zum 1. Januar 2027" },
];
/** Aufschlag in Prozentpunkten: § 288 Abs. 1 (Verbraucher beteiligt) und Abs. 2 BGB (Entgeltforderung ohne Verbraucher). */
export const INTEREST_MARGIN = { consumer: "5", business: "9", source: "§ 288 Abs. 1 und 2 BGB", validFrom: "2014-07-29" } as const;

const addDays = (day: string, days: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Halbjahr, für das ein Satz bekannt gegeben wird */
const halfYear = (day: string) => `${day.slice(0, 4)}-${day.slice(5, 7) < "07" ? "01" : "07"}-01`;

export interface DefaultInput { dueOn: string; /** Zugang der Rechnung, ersatzweise Rechnungsdatum */ receivedOn: string; firstDunnedOn: string | null; consumer: boolean; /** Rechnung enthält den Hinweis nach § 286 Abs. 3 Satz 1 BGB */ notice: boolean }
/** Erster Verzugstag: Tag nach der ersten Mahnung oder spätestens 30 Tage nach Fälligkeit und Zugang; bei Verbrauchern nur mit Hinweis in der Rechnung. */
export function defaultStart(i: DefaultInput): { from: string; basis: "dunning" | "thirty_days" } | null {
  const dunned = i.firstDunnedOn && i.firstDunnedOn >= i.dueOn ? addDays(i.firstDunnedOn, 1) : null;
  const automatic = !i.consumer || i.notice ? addDays(i.dueOn > i.receivedOn ? i.dueOn : i.receivedOn, 31) : null;
  if (dunned && (!automatic || dunned <= automatic)) return { from: dunned, basis: "dunning" };
  return automatic ? { from: automatic, basis: "thirty_days" } : null;
}

export interface InterestPeriod { from: string; to: string; days: number; amount: string; baseRate: string; rate: string; interest: string }
export interface InterestResult { periods: InterestPeriod[]; total: string; /** Halbjahr ohne hinterlegten Basiszinssatz */ missingFrom: string | null }
/**
 * Zinsen vom ersten Verzugstag bis einschließlich "to", taggenau mit 365 Tagen, ohne Zinseszins.
 * "balance" sind die offenen Beträge ab Tag, aufsteigend; der erste gilt ab Verzugsbeginn.
 */
export function defaultInterest(balance: readonly { from: string; amount: string }[], to: string, consumer: boolean, rates: readonly BaseRate[]): InterestResult {
  const periods: InterestPeriod[] = [];
  const known = new Map(rates.map((r) => [r.validFrom, r.rate]));
  let missingFrom: string | null = null;
  outer: for (const [n, b] of balance.entries()) {
    const last = balance[n + 1] ? addDays(balance[n + 1]!.from, -1) : to;
    for (let from = b.from; from <= last && from <= to;) {
      const half = halfYear(from);
      const base = known.get(half);
      if (base === undefined) { missingFrom = half; break outer; }
      const halfEnd = addDays(half.endsWith("01-01") ? `${half.slice(0, 4)}-07-01` : `${Number(half.slice(0, 4)) + 1}-01-01`, -1);
      const end = [halfEnd, last, to].sort()[0]!;
      const days = daysBetween(from, end) + 1;
      const rate = add(base, consumer ? INTEREST_MARGIN.consumer : INTEREST_MARGIN.business);
      if (compare(b.amount, "0") > 0) periods.push({ from, to: end, days, amount: b.amount, baseRate: base, rate, interest: interestOf(b.amount, rate, days) });
      from = addDays(end, 1);
    }
  }
  return { periods, total: add("0", ...periods.map((p) => p.interest)), missingFrom };
}
function interestOf(amount: string, rate: string, days: number): string {
  if (isZero(amount) || compare(rate, "0") <= 0) return "0.00";
  // Betrag × Satz × Tage ÷ 36500 mit einer Rundung
  const n = BigInt(multiply([amount, rate, String(days)], 6).replace(".", ""));
  const d = 36500n * 10n ** 4n;
  return round(((n * 2n + d) / (2n * d)).toString().padStart(3, "0").replace(/(\d{2})$/, ".$1"));
}
/** Höchste Mahnstufe, die am Stichtag erreicht ist; je Lauf steigt ein Posten nur um eine Stufe. */
export function nextDunningLevel(dueOn: string, day: string, current: number, levels: readonly { level: number; daysAfterDue: number }[]): number | null {
  const next = levels.filter((l) => l.level > current).sort((a, b) => a.level - b.level)[0];
  return next && day >= addDays(dueOn, next.daysAfterDue) ? next.level : null;
}
