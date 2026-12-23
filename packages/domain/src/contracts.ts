import { publicHolidays, toInstant } from "./calendar.ts";
import { add, allocate, compare, divide, isZero, lineAmount, multiply, percentOf, round, subtract } from "./money.ts";
import { addDays, splitByDay } from "./time.ts";
import type { Issue } from "./validation.ts";

// Verträge und Abrechnung als reine Funktionen. Fachliche Tage sind "JJJJ-MM-TT" und immer einschließlich, Beträge Zeichenketten.

export const CONTRACT_KINDS = ["managed_services", "support", "maintenance", "hosting", "cloud_license", "backup", "device_rental", "retainer", "hour_quota", "sla"] as const;
export const CONTRACT_STATUSES = ["draft", "active", "paused", "terminated", "ended", "cancelled"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];
/** Zeitanteilige Regel, je Position ausdrücklich: tagegenau, 30 Tage je Monat, volle Periode oder angebrochene Periode frei. */
export const PRORATIONS = ["daily", "thirtieth", "full", "free"] as const;
export type Proration = (typeof PRORATIONS)[number];
export const BILLING_TIMINGS = ["advance", "arrears"] as const;
export type BillingTiming = (typeof BILLING_TIMINGS)[number];
/** Perioden am Kalender (Monatserster) oder am Vertragsbeginn ausrichten. */
export const BILLING_ALIGNMENTS = ["calendar", "start"] as const;
export type BillingAlignment = (typeof BILLING_ALIGNMENTS)[number];
export const PRICE_MODELS = ["agreed", "cost_plus"] as const;
export const COVERAGE_MODES = ["included", "quota", "excluded"] as const;
export type CoverageMode = (typeof COVERAGE_MODES)[number];
export const OVERDRAFT_RULES = ["bill", "allow", "block"] as const;
export type OverdraftRule = (typeof OVERDRAFT_RULES)[number];
export const ROLLOVER_RULES = ["keep", "limit", "expire"] as const;
export type RolloverRule = (typeof ROLLOVER_RULES)[number];
export const ENTRY_TYPES = ["opening", "payment", "grant", "consumption", "reserve", "release", "refund", "reversal", "correction", "carryover", "expiry", "settlement"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
export const SPLIT_METHODS = ["quota", "count", "quantity", "duration", "manual"] as const;
export const SURCHARGE_KINDS = ["time", "saturday", "sunday", "holiday"] as const;

// ── Kalenderrechnung ──
const pad = (n: number) => String(n).padStart(2, "0");
const parts = (day: string): [year: number, month: number, date: number] => [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
const lastOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
const min = (a: string, b: string) => (a < b ? a : b);
const max = (a: string, b: string) => (a > b ? a : b);

/** Verschiebt um ganze Monate; `date` hält den ursprünglichen Monatstag, damit der 31. nach dem Februar nicht verloren geht. */
export function addMonths(day: string, count: number, date = parts(day)[2]): string {
  const [y, m] = parts(day);
  const index = y * 12 + (m - 1) + count;
  const [year, month] = [Math.floor(index / 12), (index % 12) + 1];
  return `${year}-${pad(month)}-${pad(Math.min(date, lastOfMonth(year, month)))}`;
}

// ── Perioden ──
export interface PeriodRule { start: string; end?: string | null; intervalMonths: number; alignment: BillingAlignment }
export interface Period {
  /** Schlüssel: Beginn der vollen Periode, bleibt bei vorzeitigem Ende gleich */
  key: string;
  fullFrom: string; fullTo: string;
  /** tatsächlich vom Vertrag gedeckter Teil */
  from: string; to: string;
}

/** Alle Perioden, die `until` erreichen (Beginn ≤ until), lückenlos und deterministisch aus Beginn und Rhythmus. */
export function periodsUntil(rule: PeriodRule, until: string): Period[] {
  const n = rule.intervalMonths;
  if (!Number.isInteger(n) || n < 1 || n > 120) throw new RangeError("ungültiger Rhythmus");
  const [y, m, d] = parts(rule.start);
  let base = rule.start, date = d;
  if (rule.alignment === "calendar") {
    // Quartale und Jahre folgen dem Kalender; Rhythmen, die kein Jahr teilen, zählen ab dem ersten Vertragsmonat
    const month = 12 % n === 0 ? Math.floor((m - 1) / n) * n + 1 : m;
    base = `${y}-${pad(month)}-01`;
    date = 1;
  }
  const out: Period[] = [];
  for (let i = 0; ; i++) {
    const fullFrom = addMonths(base, i * n, date);
    const fullTo = addDays(addMonths(base, (i + 1) * n, date), -1);
    const from = max(fullFrom, rule.start), to = rule.end ? min(fullTo, rule.end) : fullTo;
    if (from > until || (rule.end && from > rule.end)) return out;
    out.push({ key: fullFrom, fullFrom, fullTo, from, to });
  }
}
/** Fällig sind im Voraus begonnene, nachträglich beendete Perioden. */
export const isDue = (period: Period, timing: BillingTiming, asOf: string): boolean => (timing === "advance" ? period.from : period.to) <= asOf;

/** Tage seit Beginn bei Monaten zu 30 Tagen; der 31. zählt wie der 30. */
const position30 = (day: string) => { const [y, m, d] = parts(day); return (y * 12 + m - 1) * 30 + Math.min(d, 30) - 1; };
function span(from: string, to: string, rule: Proration): number {
  return rule === "thirtieth" ? position30(addDays(to, 1)) - position30(from) : daysBetween(from, to);
}

export interface PriceVersion {
  id?: string;
  /** erster Tag der Gültigkeit; die Fassung gilt bis zum Tag vor der nächsten */
  validFrom: string;
  quantity: string; unitPrice: string; discountPercent?: string; minQuantity?: string;
}
export interface Pause { from: string; to: string | null }
export interface ChargeSection {
  from: string; to: string; quantity: string; unitPrice: string; discountPercent: string; amount: string;
  days: number; totalDays: number;
  /** ganze Periode zu einer Fassung: Menge × Preis geht unverändert auf die Rechnung */
  whole: boolean;
  versionId: string | null;
}

/** Berechnete Menge: Mindestmenge gilt auch bei geringerer Abnahme. */
export const billedQuantity = (v: Pick<PriceVersion, "quantity" | "minQuantity">): string => (v.minQuantity && compare(v.minQuantity, v.quantity) > 0 ? v.minQuantity : v.quantity);

/**
 * Betrag einer Position für eine Periode, geteilt an Fassungswechseln und Pausen. Beträge entstehen aus der kumulierten
 * Summe: Rundungsdifferenzen fallen in den letzten Abschnitt, die Summe ist die einmal gerundete Gesamtsumme.
 */
export function chargesFor(period: Period, versions: PriceVersion[], proration: Proration, pauses: Pause[] = []): ChargeSection[] {
  const sorted = [...versions].sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
  const sections: { from: string; to: string; v: PriceVersion }[] = [];
  for (const [i, v] of sorted.entries()) {
    const next = sorted[i + 1];
    let from = max(period.from, v.validFrom);
    const to = next ? min(period.to, addDays(next.validFrom, -1)) : period.to;
    for (const pause of [...pauses].sort((a, b) => (a.from < b.from ? -1 : 1))) {
      const until = pause.to ?? "9999-12-31";
      if (until < from || pause.from > to) continue;
      if (pause.from > from) sections.push({ from, to: addDays(pause.from, -1), v });
      from = until === "9999-12-31" ? until : addDays(until, 1);
    }
    if (from <= to) sections.push({ from, to, v });
  }
  if (!sections.length) return [];
  const complete = period.from === period.fullFrom && period.to === period.fullTo;
  const total = span(period.fullFrom, period.fullTo, proration);
  if (proration === "full" || proration === "free") {
    if (proration === "free" && !complete) return [];
    // Änderungen in der laufenden Periode wirken erst ab der nächsten
    const { from, v } = sections[0]!;
    const quantity = billedQuantity(v), discountPercent = v.discountPercent ?? "0";
    return [{ from, to: sections.at(-1)!.to, quantity, unitPrice: v.unitPrice, discountPercent, amount: lineAmount(quantity, v.unitPrice, discountPercent), days: total, totalDays: total, whole: true, versionId: v.id ?? null }];
  }
  let weighted = "0", booked = "0.00";
  return sections.map(({ from, to, v }) => {
    const quantity = billedQuantity(v), discountPercent = v.discountPercent ?? "0";
    const days = Math.max(0, span(from, to, proration));
    weighted = add(weighted, multiply([lineAmount(quantity, v.unitPrice, discountPercent), String(days)], 2));
    const sum = divide(weighted, String(total), 2);
    const amount = subtract(sum, booked);
    booked = sum;
    return { from, to, quantity, unitPrice: v.unitPrice, discountPercent, amount, days, totalDays: total, whole: days === total, versionId: v.id ?? null };
  });
}
export const sumOf = (values: string[]): string => add("0.00", ...values);

/** Ist-Kosten-Modell: zugeordnete, weiterberechenbare Kosten mit vertraglichem Aufschlag. */
export const costPlus = (costs: string[], markupPercent: string): string => { const sum = sumOf(costs); return add(sum, percentOf(sum, markupPercent)); };

// ── Laufzeit, Verlängerung, Kündigung ──
export interface TermRule {
  start: string; end?: string | null; minTermMonths: number; renewalMonths: number;
  noticeCount: number; noticeUnit: "day" | "month";
  /** Kündigung zum Laufzeitende oder zu jedem Monatsende */
  noticeTo: "term_end" | "month_end";
  consumer: boolean;
}
export interface Term {
  /** Ende der laufenden Bindung; null = unbefristet kündbar */
  termEnd: string | null;
  /** letzter Tag, an dem eine Kündigung zum nächstmöglichen Ende zugehen muss */
  noticeBy: string | null;
  /** nächstmögliches Vertragsende bei Kündigung heute */
  earliestEnd: string;
  renewsOn: string | null;
}
const minusNotice = (end: string, r: TermRule): string => (r.noticeUnit === "day" ? addDays(end, -r.noticeCount)
  // Monatsfrist zum Monatsende: der letzte Tag bleibt der letzte Tag
  : addDays(addMonths(addDays(end, 1), -r.noticeCount), -1));
const plusNotice = (from: string, r: TermRule): string => (r.noticeUnit === "day" ? addDays(from, r.noticeCount) : addMonths(from, r.noticeCount));
const monthEnd = (day: string) => { const [y, m] = parts(day); return `${y}-${pad(m)}-${pad(lastOfMonth(y, m))}`; };

/** Verbraucherverträge seit 01.03.2022: nach der Erstlaufzeit nur unbefristet, jederzeit mit höchstens einem Monat Frist kündbar (§ 309 Nr. 9 BGB). */
export const CONSUMER_RENEWAL_FROM = "2022-03-01";
export function contractTerm(rule: TermRule, today: string): Term {
  if (rule.end) return { termEnd: rule.end, noticeBy: null, earliestEnd: rule.end, renewsOn: null };
  const day = max(today, rule.start);
  const first = rule.minTermMonths > 0 ? addDays(addMonths(rule.start, rule.minTermMonths), -1) : null;
  const protectedRenewal = rule.consumer && rule.start >= CONSUMER_RENEWAL_FROM;
  const notice: TermRule = protectedRenewal && (rule.noticeUnit === "month" ? rule.noticeCount > 1 : rule.noticeCount > 28) ? { ...rule, noticeCount: 1, noticeUnit: "month" } : rule;
  const open = (from: string): string => { const end = plusNotice(from, notice); return rule.noticeTo === "month_end" && !protectedRenewal ? monthEnd(end) : end; };
  if (!first) return { termEnd: null, noticeBy: null, earliestEnd: open(day), renewsOn: null };
  const renewal = protectedRenewal ? 0 : rule.renewalMonths;
  let end = first;
  for (let k = 1; renewal && end < day; k++) end = addDays(addMonths(rule.start, rule.minTermMonths + k * renewal), -1);
  if (end < day) return { termEnd: null, noticeBy: null, earliestEnd: open(day), renewsOn: null };
  const noticeBy = minusNotice(end, notice);
  const following = renewal ? addDays(addMonths(addDays(end, 1), renewal, parts(rule.start)[2]), -1) : max(end, open(day));
  return { termEnd: end, noticeBy, earliestEnd: day <= noticeBy ? end : following, renewsOn: renewal ? addDays(end, 1) : null };
}

/** Hinweise bei Verbrauchern; Abweichungen werden angezeigt und müssen vor der Aktivierung bestätigt werden. */
export function consumerHints(rule: TermRule): string[] {
  if (!rule.consumer) return [];
  const hints = ["CONSUMER_BUTTON"]; // § 312k BGB: Kündigungsschaltfläche bei online abschließbaren Verträgen
  if (rule.minTermMonths > 24) hints.push("CONSUMER_TERM");
  if (rule.start >= CONSUMER_RENEWAL_FROM) {
    if (rule.renewalMonths > 0) hints.push("CONSUMER_RENEWAL");
    if (rule.noticeUnit === "month" ? rule.noticeCount > 1 : rule.noticeCount > 31) hints.push("CONSUMER_NOTICE");
  }
  return hints;
}

// ── Prüfungen ──
const oneOf = (row: Record<string, unknown>, field: string, allowed: readonly unknown[]): Issue[] => (allowed.includes(row[field]) ? [] : [{ field, code: "INVALID_VALUE" }]);
const required = (row: Record<string, unknown>, ...fields: string[]): Issue[] =>
  fields.filter((f) => row[f] === undefined || row[f] === null || !String(row[f]).trim()).map((field) => ({ field, code: "REQUIRED" }));
const between = (row: Record<string, unknown>, field: string, low: number, high: number): Issue[] =>
  (Number(row[field]) >= low && Number(row[field]) <= high ? [] : [{ field, code: "INVALID_VALUE" }]);

export const validateContract = (c: Record<string, unknown>): Issue[] => [
  ...required(c, "PartnerID", "Title", "StartDate"), ...oneOf(c, "Kind", CONTRACT_KINDS), ...oneOf(c, "NoticeUnit", ["day", "month"]), ...oneOf(c, "NoticeTo", ["term_end", "month_end"]),
  ...between(c, "MinTermMonths", 0, 120), ...between(c, "RenewalMonths", 0, 60), ...between(c, "NoticeCount", 0, 365),
  ...(c.EndDate && String(c.EndDate) < String(c.StartDate) ? [{ field: "EndDate", code: "INVALID_VALUE" }] : []),
  ...(Number(c.RenewalMonths) > 0 && !Number(c.MinTermMonths) ? [{ field: "MinTermMonths", code: "REQUIRED" }] : []),
  ...(c.BillingFrom && String(c.BillingFrom) < String(c.StartDate) ? [{ field: "BillingFrom", code: "INVALID_VALUE" }] : []),
];

// ── Vertragsdeckung ──
export interface CoverageRule {
  contractId: string; contractNumber: string; ruleId: string;
  /** null = alle übrigen Leistungsarten */
  activityTypeId: string | null;
  mode: CoverageMode; accountId: string | null;
  /** Vertrag gilt nur für zugeordnete Geräte */
  devicesOnly: boolean; deviceIds: string[];
}
export interface CoverageMatch { state: "included" | "quota" | "uncovered"; rule: CoverageRule | null }
/**
 * Vorrang: Vertrag mit einem betroffenen Gerät, dann die Regel für genau diese Leistungsart, dann enthalten vor Kontingent vor
 * ausgeschlossen, zuletzt die Vertragsnummer. Ein ausdrücklicher Ausschluss für die Leistungsart schlägt eine allgemeine Regel desselben Vertrags.
 */
export function decideCoverage(rules: CoverageRule[], activityTypeId: string, deviceIds: string[]): CoverageMatch {
  const hit = (r: CoverageRule) => r.deviceIds.some((d) => deviceIds.includes(d));
  const best = new Map<string, CoverageRule>();
  for (const r of rules) {
    if (r.activityTypeId !== null && r.activityTypeId !== activityTypeId) continue;
    if (r.devicesOnly && !hit(r)) continue;
    const known = best.get(r.contractId);
    if (!known || (known.activityTypeId === null && r.activityTypeId !== null)) best.set(r.contractId, r);
  }
  const rank = (r: CoverageRule) => [hit(r) ? 0 : 1, r.activityTypeId ? 0 : 1, COVERAGE_MODES.indexOf(r.mode)];
  const [first] = [...best.values()].filter((r) => r.mode !== "excluded").sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return a.contractNumber < b.contractNumber ? -1 : 1;
  });
  if (first) return { state: first.mode === "included" ? "included" : "quota", rule: first };
  return { state: "uncovered", rule: [...best.values()][0] ?? null };
}

/** Teilt einen Verbrauch in den gedeckten Teil und den Mehrverbrauch. */
export function splitQuota(wanted: string, free: string, rule: OverdraftRule, limit = "0"): { covered: string; excess: string } {
  const room = max0(rule === "allow" ? add(free, limit) : free);
  const covered = compare(wanted, room) <= 0 ? round(wanted) : round(room);
  return { covered, excess: subtract(wanted, covered) };
}
const max0 = (v: string) => (compare(v, "0") > 0 ? v : "0.00");

/** Was beim Periodenwechsel verfällt. Verfall setzt eine Vertragsklausel voraus; ohne sie bleibt alles stehen. */
export function expiring(free: string, rule: RolloverRule, limit: string | null, clause: string): string {
  if (rule === "keep" || !clause.trim() || compare(free, "0") <= 0) return "0.00";
  return rule === "expire" ? round(free) : max0(subtract(free, limit ?? "0"));
}

// ── Stundensätze ──
export interface HourlyRate {
  id: string; price: string; validFrom: string; validTo: string | null;
  contractId: string | null; partnerId: string | null; qualificationId: string | null; activityTypeId: string | null;
}
export interface RateContext { day: string; contractId: string | null; partnerId: string; qualificationIds: string[]; activityTypeId: string }
const applies = (r: HourlyRate, x: RateContext) => r.validFrom <= x.day && (!r.validTo || r.validTo >= x.day) && (!r.contractId || r.contractId === x.contractId)
  && (!r.partnerId || r.partnerId === x.partnerId) && (!r.qualificationId || x.qualificationIds.includes(r.qualificationId)) && (!r.activityTypeId || r.activityTypeId === x.activityTypeId);
/** Vorrang Vertrag vor Kunde vor Qualifikation vor Leistungsart; bei gleicher Genauigkeit die jüngere Gültigkeit, dann der höhere Preis. */
const weight = (r: HourlyRate) => (r.contractId ? 8 : 0) + (r.partnerId ? 4 : 0) + (r.qualificationId ? 2 : 0) + (r.activityTypeId ? 1 : 0);
export function pickRate(rates: HourlyRate[], context: RateContext): HourlyRate | null {
  return rates.filter((r) => applies(r, context)).sort((a, b) =>
    weight(b) - weight(a) || (a.validFrom === b.validFrom ? compare(b.price, a.price) : a.validFrom < b.validFrom ? 1 : -1) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

// ── Zuschläge ──
export interface SurchargeRule {
  id: string; name: string; kind: (typeof SURCHARGE_KINDS)[number]; percent: string;
  /** Ortszeit HH:MM; über Mitternacht erlaubt. Ohne Angabe ganztägig */
  fromTime: string | null; toTime: string | null;
}
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Verteilt ganze Einheiten nach Gewichten; die Summe bleibt erhalten. */
const shares = (total: number, weights: number[]): number[] => (weights.some((w) => w > 0) ? allocate((total / 100).toFixed(2), weights.map(String)).map((v) => Math.round(Number(v) * 100)) : weights.map(() => 0));

/**
 * Minuten mit Zuschlag. Je Zeitpunkt gilt nur der höchste Zuschlag, sie werden nicht addiert. Die abgerechneten Minuten verteilen
 * sich im Verhältnis der Rohzeiten; Rundung auf ganze Minuten, die Summe übersteigt nie die abgerechnete Zeit.
 */
export function surchargeMinutes(segments: { from: number; to: number }[], rules: SurchargeRule[], timeZone: string, state: string | null, billed: number): { rule: SurchargeRule; minutes: number }[] {
  const ranked = [...rules].sort((a, b) => compare(b.percent, a.percent) || (a.id < b.id ? -1 : 1));
  const raw = new Map<string, number>();
  let rest = 0;
  for (const s of segments)
    for (const part of splitByDay(s.from, s.to, timeZone)) {
      const weekday = new Date(`${part.day}T00:00:00Z`).getUTCDay();
      const holiday = publicHolidays(Number(part.day.slice(0, 4)), state).has(part.day);
      const at = (minutes: number) => (minutes >= 1440 ? toInstant(Date.parse(`${addDays(part.day, 1)}T00:00:00Z`), timeZone) : toInstant(Date.parse(`${part.day}T00:00:00Z`) + minutes * 60_000, timeZone));
      const windows = ranked.flatMap((rule) => {
        if ((rule.kind === "saturday" && weekday !== 6) || (rule.kind === "sunday" && weekday !== 0) || (rule.kind === "holiday" && !holiday)) return [];
        const from = rule.fromTime ? minutesOf(rule.fromTime) : 0, to = rule.toTime ? minutesOf(rule.toTime) : 1440;
        return (from < to ? [[from, to]] : [[0, to], [from, 1440]]).map(([a, b]) => ({ rule, from: at(a!), to: at(b!) }));
      });
      const cuts = [...new Set([part.from, part.to, ...windows.flatMap((w) => [w.from, w.to]).filter((t) => t > part.from && t < part.to)])].sort((a, b) => a - b);
      for (let i = 1; i < cuts.length; i++) {
        const [a, b] = [cuts[i - 1]!, cuts[i]!];
        const rule = windows.find((w) => w.from <= a && w.to >= b)?.rule;
        if (rule) raw.set(rule.id, (raw.get(rule.id) ?? 0) + b - a);
        else rest += b - a;
      }
    }
  const hit = ranked.filter((r) => raw.has(r.id));
  const minutes = shares(billed, [...hit.map((r) => raw.get(r.id)!), rest]);
  return hit.map((rule, i) => ({ rule, minutes: minutes[i]! })).filter((x) => x.minutes > 0);
}

export interface PricedLine { quantity: string; unit: "h" | "flat"; unitPrice: string; amount: string }
/** Preis für Minuten: Stunden mit höchstens drei Nachkommastellen, sonst der genaue Betrag als Pauschale. */
export function priceMinutes(minutes: number, hourly: string, percent = "100"): PricedLine {
  const rate = multiply([hourly, percent, "0.01"], 4);
  const amount = divide(multiply([String(minutes), hourly, percent, "0.01"], 8), "60", 2);
  const hours = divide(String(minutes), "60", 3);
  return (minutes * 1000) % 60 === 0 && lineAmount(hours, rate) === amount ? { quantity: hours, unit: "h", unitPrice: rate, amount } : { quantity: "1", unit: "flat", unitPrice: amount, amount };
}

// ── Kennzahlen ──
/** Auf einen Monat umgerechneter Wert einer Position. */
export const monthlyValue = (v: PriceVersion, intervalMonths: number): string => divide(lineAmount(billedQuantity(v), v.unitPrice, v.discountPercent ?? "0"), String(intervalMonths), 2);
export const marginPercent = (revenue: string, cost: string): string | null => (isZero(revenue) ? null : divide(multiply([subtract(revenue, cost), "100"], 2), revenue, 1));
