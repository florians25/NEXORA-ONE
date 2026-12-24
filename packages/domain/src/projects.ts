import { add, compare, divide, isZero, multiply, subtract } from "./money.ts";
import { addDays } from "./time.ts";

// Regeln für Projekte: Status, Terminplan mit kritischem Pfad, Budget, Risiken und Auslastung. Ohne Datenbank und ohne Uhr.

export const PROJECT_STATUSES = ["draft", "active", "on_hold", "completed", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_BILLING_TYPES = ["fixed", "time_material", "internal"] as const;
export type ProjectBillingType = (typeof PROJECT_BILLING_TYPES)[number];
export const PROJECT_HEALTH = ["green", "yellow", "red"] as const;
export const PROJECT_ITEM_KINDS = ["phase", "package", "task", "milestone"] as const;
export const PROJECT_ITEM_STATUSES = ["open", "in_progress", "blocked", "done", "cancelled"] as const;
export type ProjectItemStatus = (typeof PROJECT_ITEM_STATUSES)[number];
export const RISK_STATUSES = ["open", "mitigated", "occurred", "closed"] as const;
export const ACCEPTANCE_RESULTS = ["accepted", "accepted_with_defects", "rejected"] as const;

const TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["on_hold", "completed", "cancelled"],
  on_hold: ["active", "cancelled"],
  completed: ["active"],
  cancelled: [],
};
export const projectTransitions = (status: ProjectStatus): readonly ProjectStatus[] => TRANSITIONS[status];
/** Pausieren, Abbrechen und Wiedereröffnen brauchen eine Begründung. */
export const projectNoteRequired = (from: ProjectStatus, to: ProjectStatus): boolean => to === "on_hold" || to === "cancelled" || from === "completed";

// ── Terminplan ──
export const DEPENDENCY_TYPES = ["FS", "SS", "FF", "SF"] as const;
export type DependencyType = (typeof DEPENDENCY_TYPES)[number];
export interface PlanTask {
  id: string;
  /** Arbeitstage; 0 für Meilensteine */
  duration: number;
  /** frühester Beginn */
  notBefore?: string | null;
  /** abgeschlossen: bleibt an diesen Tagen stehen */
  fixed?: { start: string; end: string } | null;
}
export interface PlanDependency { from: string; to: string; type: DependencyType; lag: number }
export interface PlannedTask { start: string; end: string; slack: number; critical: boolean }
export interface Plan { tasks: Map<string, PlannedTask>; end: string | null; cycle: string[] }

/**
 * Vorwärts- und Rückwärtsrechnung in Arbeitstagen. Index 0 ist der erste Arbeitstag ab Projektbeginn;
 * eine Aufgabe belegt [s, s + Dauer). Ein Meilenstein liegt auf der Grenze und zeigt den Tag, an dem sein Vorgänger endet.
 * Kritisch ist, was ohne Verschiebung des Projektendes keinen Puffer hat.
 */
export function planProject(tasks: PlanTask[], dependencies: PlanDependency[], start: string, isWorkday: (day: string) => boolean): Plan {
  const days: string[] = [];
  let next = start;
  const dayAt = (index: number): string => {
    for (let guard = 0; days.length <= index; next = addDays(next, 1)) {
      if (isWorkday(next)) { days.push(next); guard = 0; }
      else if (++guard > 400) throw new RangeError("Kalender ohne Arbeitstage");
    }
    return days[index]!;
  };
  /** erster Arbeitstag an oder nach dem Tag */
  const indexFrom = (day: string): number => {
    let i = 0;
    while (dayAt(i) < day) i++;
    return i;
  };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const links = dependencies.filter((d) => byId.has(d.from) && byId.has(d.to));
  const incoming = Map.groupBy(links, (d) => d.to), outgoing = Map.groupBy(links, (d) => d.from);

  // Reihenfolge nach Kahn; was übrig bleibt, liegt auf einem Kreis oder dahinter
  const open = new Map(tasks.map((t) => [t.id, incoming.get(t.id)?.length ?? 0]));
  const order = tasks.filter((t) => !open.get(t.id)).map((t) => t.id);
  for (let i = 0; i < order.length; i++)
    for (const d of outgoing.get(order[i]!) ?? []) {
      const left = open.get(d.to)! - 1;
      open.set(d.to, left);
      if (!left) order.push(d.to);
    }
  if (order.length < tasks.length) return { tasks: new Map(), end: null, cycle: tasks.filter((t) => !order.includes(t.id)).map((t) => t.id) };

  const early = new Map<string, { s: number; e: number }>();
  for (const id of order) {
    const t = byId.get(id)!;
    if (t.fixed) {
      const s = indexFrom(t.fixed.start);
      // Ende auf einem freien Tag zählt zum vorigen Arbeitstag
      let e = indexFrom(addDays(t.fixed.end, 1));
      if (t.duration === 0) e = s;
      early.set(id, { s, e: Math.max(s, e) });
      continue;
    }
    let s = t.notBefore ? indexFrom(t.notBefore) : 0;
    for (const d of incoming.get(id) ?? []) {
      const p = early.get(d.from)!;
      const least = d.type === "FS" ? p.e + d.lag : d.type === "SS" ? p.s + d.lag : d.type === "FF" ? p.e + d.lag - t.duration : p.s + d.lag - t.duration;
      s = Math.max(s, least);
    }
    early.set(id, { s, e: s + t.duration });
  }
  const finish = Math.max(0, ...[...early.values()].map((x) => x.e));
  const late = new Map<string, number>(); // spätester Beginn
  for (const id of [...order].reverse()) {
    const { s, e } = early.get(id)!, duration = e - s;
    let latest = finish - duration;
    for (const d of outgoing.get(id) ?? []) {
      const to = early.get(d.to)!, toLate = late.get(d.to)!, toLateEnd = toLate + (to.e - to.s);
      latest = Math.min(latest, d.type === "FS" ? toLate - d.lag - duration : d.type === "SS" ? toLate - d.lag : d.type === "FF" ? toLateEnd - d.lag - duration : toLateEnd - d.lag);
    }
    late.set(id, latest);
  }
  const result = new Map<string, PlannedTask>();
  for (const [id, { s, e }] of early) {
    const t = byId.get(id)!, slack = late.get(id)! - s;
    const milestone = e === s;
    const first = milestone && s > 0 && (incoming.get(id)?.length ?? 0) > 0 ? dayAt(s - 1) : dayAt(s);
    result.set(id, { start: t.fixed?.start ?? first, end: t.fixed?.end ?? (milestone ? first : dayAt(e - 1)), slack, critical: !t.fixed && slack <= 0 });
  }
  const end = [...result.values()].reduce<string | null>((max, t) => (max === null || t.end > max ? t.end : max), null);
  return { tasks: result, end, cycle: [] };
}

/** Fortschritt eines Zweigs: nach Aufwand gewichtet, ohne Aufwand nach Anzahl. Verworfenes zählt nicht. */
export function rollupProgress(tasks: { progress: number; effort: number; status: ProjectItemStatus }[]): number {
  const valid = tasks.filter((t) => t.status !== "cancelled");
  if (!valid.length) return 0;
  const total = valid.reduce((sum, t) => sum + t.effort, 0);
  const done = valid.reduce((sum, t) => sum + (t.status === "done" ? 100 : t.progress) * (total ? t.effort : 1), 0);
  return Math.floor(done / (total || valid.length));
}

// ── Budget ──
export interface CostSet { labour: string; material: string; external: string }
export interface BudgetInput {
  plan: CostSet & { revenue: string };
  actual: CostSet;
  /** bestellt, noch nicht als Rechnung zugeordnet */
  committed: { material: string; external: string };
  /** Restaufwand offener Aufgaben in Minuten und Satz je Stunde */
  remainingMinutes: number;
  rate: string;
}
export interface BudgetFigures { plan: string; actual: string; committed: string; forecast: string; variance: string; usedPercent: string | null; state: "ok" | "warn" | "over" | "unplanned" }
const sum = (c: CostSet) => add(c.labour, c.material, c.external);
const larger = (a: string, b: string) => (compare(a, b) >= 0 ? add(a) : add(b));

/**
 * Prognose: Arbeit = Ist + Restaufwand zum internen Satz; Material und Fremdleistung = der größere Wert aus Plan und Ist mit Bestellungen.
 * Stufe "warn" ab der Schwelle, "over" sobald Verbrauch oder Prognose den Plan übersteigen, "unplanned" bei Kosten ganz ohne Plan.
 */
export function budgetFigures(b: BudgetInput, warnPercent: number): BudgetFigures {
  const plan = sum(b.plan), actual = sum(b.actual), committed = add(b.committed.material, b.committed.external);
  const rest = divide(multiply([String(b.remainingMinutes), b.rate], 6), "60");
  const forecast = add(b.actual.labour, rest, larger(b.plan.material, add(b.actual.material, b.committed.material)), larger(b.plan.external, add(b.actual.external, b.committed.external)));
  const used = add(actual, committed);
  const usedPercent = isZero(plan) ? null : divide(multiply([used, "100"], 2), plan, 1);
  const over = compare(used, plan) > 0 || compare(forecast, plan) > 0;
  return { plan, actual, committed, forecast, variance: subtract(plan, forecast), usedPercent, state: over ? (compare(plan, "0") === 0 ? "unplanned" : "over") : usedPercent !== null && compare(usedPercent, String(warnPercent)) >= 0 ? "warn" : "ok" };
}

/** Stufe aus Eintrittswahrscheinlichkeit × Auswirkung (je 1–5). */
export const riskLevel = (score: number): "low" | "medium" | "high" => (score >= 15 ? "high" : score >= 6 ? "medium" : "low");

// ── Auslastung ──
/** Verteilt Restaufwand gleichmäßig auf die Arbeitstage ab heute; ist der Zeitraum vorbei, liegt alles auf dem nächsten Arbeitstag. */
export function spreadEffort(minutes: number, start: string, end: string, today: string, isWorkday: (day: string) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  if (minutes <= 0) return out;
  const from = start > today ? start : today, days: string[] = [];
  for (let d = from; d <= end; d = addDays(d, 1)) if (isWorkday(d)) days.push(d);
  if (!days.length) {
    let d = from;
    for (let i = 0; i < 400 && !isWorkday(d); i++) d = addDays(d, 1);
    days.push(d);
  }
  const share = Math.floor(minutes / days.length), rest = minutes - share * days.length;
  days.forEach((d, i) => out.set(d, share + (i < rest ? 1 : 0)));
  return out;
}
/** Auslastung in Prozent; ohne verfügbare Zeit gilt jede Planung als Überlast (null). */
export const loadPercent = (planned: number, capacity: number): number | null => (capacity > 0 ? Math.round((planned * 100) / capacity) : planned > 0 ? null : 0);

/** Verschiebt Kalendertage beim Kopieren eines Projekts auf den neuen Beginn. */
export const shiftDay = (day: string | null, fromStart: string, toStart: string): string | null =>
  day && addDays(day, Math.round((Date.parse(`${toStart}T00:00:00Z`) - Date.parse(`${fromStart}T00:00:00Z`)) / 86_400_000));
