import { businessTimeBetween, localMs, type BusinessCalendar, type WeeklyHours } from "./calendar.ts";
import { addDays, startOfDay } from "./time.ts";
import type { Issue } from "./validation.ts";

export const ORDER_TYPES = ["remote", "onsite", "installation", "maintenance", "project"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_STATUSES = ["new", "scheduled", "in_progress", "on_hold", "completed", "closed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Inhalt ruht: Änderungen verlangen das Wiederöffnen, soweit der Status es erlaubt. */
export const SETTLED_ORDER_STATUSES: readonly OrderStatus[] = ["completed", "closed", "cancelled"];
export const POSITION_KINDS = ["mileage", "expense", "external", "material"] as const;
export const ABSENCE_KINDS = ["vacation", "training", "unavailable"] as const;
export const INTERVAL_UNITS = ["week", "month", "year"] as const;
export const ITEM_STATES = ["open", "done", "not_applicable"] as const;

// "scheduled" setzt und entfernt allein die Terminplanung
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ["in_progress", "on_hold", "cancelled"],
  scheduled: ["in_progress", "on_hold", "cancelled"],
  in_progress: ["on_hold", "completed", "cancelled"],
  on_hold: ["in_progress", "cancelled"],
  completed: ["in_progress", "closed"],
  closed: [],
  cancelled: [],
};

/** Einzige Quelle für Statuswechsel per Befehl. Kunden wechseln keinen Auftragsstatus. */
export function allowedOrderTransitions(status: OrderStatus, actor: { external: boolean; permissions: ReadonlySet<string> }): OrderStatus[] {
  return !actor.external && actor.permissions.has("order.write") ? TRANSITIONS[status] : [];
}

export interface OrderChange { status: OrderStatus; note?: string | undefined; workSummary?: string | undefined }
export function validateOrderChange(from: OrderStatus, change: OrderChange, openRequired: number): Issue[] {
  const issues: Issue[] = [];
  if ((["on_hold", "cancelled"].includes(change.status) || from === "completed" && change.status === "in_progress") && !change.note?.trim()) issues.push({ field: "note", code: "REQUIRED" });
  if (change.status === "completed" && !change.workSummary?.trim()) issues.push({ field: "workSummary", code: "REQUIRED" });
  if (change.status === "completed" && openRequired) issues.push({ field: "items", code: "CHECKLIST_OPEN" });
  return issues;
}

const oneOf = (row: Record<string, unknown>, field: string, allowed: readonly unknown[]): Issue[] => (allowed.includes(row[field]) ? [] : [{ field, code: "INVALID_VALUE" }]);
const required = (row: Record<string, unknown>, ...fields: string[]): Issue[] =>
  fields.filter((f) => row[f] === undefined || row[f] === null || !String(row[f]).trim()).map((field) => ({ field, code: "REQUIRED" }));
const between = (row: Record<string, unknown>, field: string, min: number, max: number): Issue[] =>
  (Number(row[field]) >= min && Number(row[field]) <= max ? [] : [{ field, code: "INVALID_VALUE" }]);

export const validateOrder = (o: Record<string, unknown>): Issue[] => [
  ...required(o, "PartnerID", "Title"), ...oneOf(o, "Type", ORDER_TYPES), ...oneOf(o, "Priority", [1, 2, 3, 4]), ...between(o, "PlannedMinutes", 5, 14_400),
];
export const validatePosition = (p: Record<string, unknown>): Issue[] => [
  ...required(p, "OrderID", "Description", "Unit", "IncurredOn"), ...oneOf(p, "Kind", POSITION_KINDS), ...between(p, "Quantity", 0.001, 999_999_999),
  ...(p.Cost === null || p.Cost === undefined ? [] : between(p, "Cost", 0, 9_999_999_999)),
];
export const validatePlan = (p: Record<string, unknown>): Issue[] => [
  ...required(p, "PartnerID", "Title", "FirstDue"), ...oneOf(p, "IntervalUnit", INTERVAL_UNITS), ...between(p, "IntervalCount", 1, 60),
  ...between(p, "PlannedMinutes", 5, 14_400), ...between(p, "LeadDays", 0, 365),
];

// ── Planungskonflikte ──
export type ConflictCode = "OVERLAP" | "ABSENCE" | "OUTSIDE_HOURS" | "QUALIFICATION";
export const ABSENCE_PARTS = ["full", "am", "pm", "hours"] as const;
/** Kalendertage YYYY-MM-DD, einschließlich. `am` und `pm` sind ein halber Tag, getrennt um 12 Uhr; `hours` gilt an einem Tag von `fromTime` bis `toTime` (Ortszeit). */
export interface Absence { from: string; to: string; part?: (typeof ABSENCE_PARTS)[number]; fromTime?: string | null; toTime?: string | null }
/** Abwesender Teil eines Tages: 0, ein halber oder ein ganzer. Vor- und Nachmittag zusammen sind ein ganzer Tag. Einzelne Stunden zählt `awayMinutes`. */
export function awayShare(absences: readonly Absence[], day: string): 0 | 0.5 | 1 {
  const parts = new Set(absences.filter((a) => a.from <= day && day <= a.to && a.part !== "hours").map((a) => a.part ?? "full"));
  return parts.has("full") || parts.size === 2 ? 1 : parts.size ? 0.5 : 0;
}
/** Ist an diesem Tag irgendeine Abwesenheit eingetragen? */
export const isAway = (absences: readonly Absence[], day: string): boolean => absences.some((a) => a.from <= day && day <= a.to);
const clock = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const windowsOf = (day: string, hours: WeeklyHours) => (hours[String(new Date(`${day}T00:00:00Z`).getUTCDay() || 7)] ?? []).map(([from, to]) => [clock(from), clock(to)] as const);
/** Minuten der stundenweisen Abwesenheiten, die in die Zeiten des Arbeitszeitmodells fallen. Außerhalb davon mindern sie nichts. */
export function awayMinutes(absences: readonly Absence[], day: string, hours: WeeklyHours): number {
  const windows = windowsOf(day, hours);
  return absences.filter((a) => a.part === "hours" && a.from === day).reduce((sum, a) => sum + windows.reduce((n, [from, to]) => n + Math.max(0, Math.min(to, clock(a.toTime!)) - Math.max(from, clock(a.fromTime!))), 0), 0);
}
/** Abwesender Teil eines Arbeitstags zwischen 0 und 1, einzelne Stunden im Verhältnis zur Länge des Tages */
export function awayPart(absences: readonly Absence[], day: string, hours: WeeklyHours): number {
  const length = windowsOf(day, hours).reduce((sum, [from, to]) => sum + to - from, 0);
  return Math.min(1, awayShare(absences, day) + (length ? awayMinutes(absences, day, hours) / length : 0));
}
/** Arbeitszeit in Millisekunden abzüglich Abwesenheiten. `days` sind ganze Tage; ein halber Tag zählt zur Hälfte, einzelne Stunden zählen genau. */
export function capacityOf(days: readonly string[], calendar: BusinessCalendar, absences: readonly Absence[]): number {
  return days.reduce((sum, day) => {
    const full = businessTimeBetween(startOfDay(day, calendar.timeZone), startOfDay(addDays(day, 1), calendar.timeZone), calendar);
    return sum + Math.max(0, (1 - awayShare(absences, day)) * full - awayMinutes(absences, day, calendar.hours) * 60_000);
  }, 0);
}
export interface TechnicianPlan {
  calendar: BusinessCalendar;
  appointments: { id: string; startsAt: number; endsAt: number; label: string }[];
  absences: Absence[];
  qualifications: { id: string; validUntil: string | null }[];
}
export interface Slot { id?: string | undefined; startsAt: number; endsAt: number; qualifications: { id: string; name: string }[] }

const dayOf = (at: number, timeZone: string) => new Date(localMs(at, timeZone)).toISOString().slice(0, 10);

/** Alle Gründe, die gegen die Einteilung sprechen; `detail` benennt Termin, Tag oder Qualifikation. */
export function findConflicts(slot: Slot, plan: TechnicianPlan): { code: ConflictCode; detail: string }[] {
  const tz = plan.calendar.timeZone;
  const first = dayOf(slot.startsAt, tz), last = dayOf(slot.endsAt - 1, tz);
  const out: { code: ConflictCode; detail: string }[] = [];
  for (const a of plan.appointments) if (a.id !== slot.id && a.startsAt < slot.endsAt && slot.startsAt < a.endsAt) out.push({ code: "OVERLAP", detail: a.label });
  const [from, to] = [localMs(slot.startsAt, tz), localMs(slot.endsAt, tz)];
  const meets = (a: Absence) => {
    const at = (time: string) => Date.parse(`${a.from}T${time}:00Z`);
    return a.from <= last && first <= a.to && (a.part === "am" ? from < at("12:00") : a.part === "pm" ? to > at("12:00") : a.part === "hours" ? from < at(a.toTime!) && to > at(a.fromTime!) : true);
  };
  for (const a of plan.absences) if (meets(a)) out.push({ code: "ABSENCE", detail: a.part === "hours" ? `${a.from} ${a.fromTime!}–${a.toTime!}` : a.from === a.to ? a.from : `${a.from} – ${a.to}` });
  if (businessTimeBetween(slot.startsAt, slot.endsAt, plan.calendar) < slot.endsAt - slot.startsAt) out.push({ code: "OUTSIDE_HOURS", detail: first });
  for (const q of slot.qualifications) if (!plan.qualifications.some((own) => own.id === q.id && (!own.validUntil || own.validUntil >= last))) out.push({ code: "QUALIFICATION", detail: q.name });
  return out;
}
