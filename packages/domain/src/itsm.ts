import { addBusinessTime, businessTimeBetween, type BusinessCalendar } from "./calendar.ts";
import type { Issue } from "./validation.ts";

type Rights = { permissions: ReadonlySet<string> };
const blank = (v: unknown) => !String(v ?? "").trim();
const missing = (data: Record<string, unknown>, ...fields: string[]): Issue[] => fields.filter((f) => blank(data[f])).map((field) => ({ field, code: "REQUIRED" }));

// ── Prioritätsmatrix ──
export const DEFAULT_PRIORITY_MATRIX: readonly number[] = [1, 2, 3, 2, 3, 4, 3, 4, 4];
/** Auswirkung (Zeile) und Dringlichkeit (Spalte) je 1 (hoch) bis 3 (niedrig). */
export const priorityFromMatrix = (matrix: readonly number[], impact: number, urgency: number): number => matrix[(impact - 1) * 3 + urgency - 1]!;
/** Mehr Auswirkung oder Dringlichkeit darf nie eine niedrigere Priorität ergeben. */
export function isValidPriorityMatrix(matrix: readonly number[]): boolean {
  return matrix.length === 9 && matrix.every((v, i) => Number.isInteger(v) && v >= 1 && v <= 4 && (i % 3 === 0 || v >= matrix[i - 1]!) && (i < 3 || v >= matrix[i - 3]!));
}

// ── Problem ──
export const PROBLEM_STATUSES = ["new", "analysis", "known_error", "resolved", "closed", "cancelled"] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];
const PROBLEM: Record<ProblemStatus, ProblemStatus[]> = {
  new: ["analysis", "cancelled"],
  analysis: ["known_error", "resolved", "cancelled"],
  known_error: ["resolved", "analysis", "cancelled"],
  resolved: ["closed", "analysis"],
  closed: [],
  cancelled: [],
};
export const allowedProblemTransitions = (from: ProblemStatus, actor: Rights): ProblemStatus[] => (actor.permissions.has("problem.write") ? PROBLEM[from] : []);
export function validateProblemChange(from: ProblemStatus, change: { status: ProblemStatus; note?: string | undefined; cause?: string | undefined; workaround?: string | undefined; solution?: string | undefined }): Issue[] {
  if (change.status === "known_error") return missing(change, "cause", "workaround");
  if (change.status === "resolved") return missing(change, "cause", "solution");
  return change.status === "cancelled" || (change.status === "analysis" && from !== "new") ? missing(change, "note") : [];
}

// ── Change ──
export const CHANGE_TYPES = ["standard", "normal", "emergency"] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];
export const CHANGE_STATUSES = ["draft", "approval", "approved", "implementing", "review", "closed", "rejected", "cancelled"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export const CHANGE_OUTCOMES = ["success", "partial", "failed", "backed_out"] as const;
export type ChangeApproval = "none" | "pending" | "approved" | "rejected" | "preapproved";

/** Schritte des Bearbeiters. Genehmigen und Ablehnen sind eine eigene Entscheidung (siehe canDecideChange). */
export function allowedChangeTransitions(change: { type: ChangeType; status: ChangeStatus; approval: ChangeApproval }, actor: Rights): ChangeStatus[] {
  if (!actor.permissions.has("change.write")) return [];
  switch (change.status) {
    // Standard ist über die Vorlage genehmigt, ein Notfall beginnt sofort und holt die Genehmigung nach
    case "draft": return [change.type === "standard" ? "approved" : change.type === "emergency" ? "implementing" : "approval", "cancelled"];
    case "approval": return ["draft", "cancelled"];
    case "approved": return ["implementing", "draft", "cancelled"];
    case "implementing": return ["review"];
    case "review": return change.approval === "pending" ? [] : ["closed"];
    case "rejected": return ["draft", "cancelled"];
    default: return [];
  }
}
export const canDecideChange = (change: { type: ChangeType; status: ChangeStatus; approval: ChangeApproval }, actor: Rights): boolean =>
  actor.permissions.has("change.approve") && change.approval === "pending" && (change.status === "approval" || (change.type === "emergency" && ["implementing", "review"].includes(change.status)));

export function validateChangeStep(from: ChangeStatus, to: ChangeStatus, data: Record<string, unknown>): Issue[] {
  // Zur Genehmigung und zum Beginn muss der Plan vollständig sein; im Notfall genügt der Rückfallplan
  if (from === "draft" && to !== "cancelled")
    return to === "implementing" ? missing(data, "description", "implementPlan", "backoutPlan") : missing(data, "description", "implementPlan", "testPlan", "backoutPlan", "plannedStart", "plannedEnd");
  if (to === "review") return CHANGE_OUTCOMES.includes(data.outcome as never) ? [] : [{ field: "outcome", code: "REQUIRED" }];
  if (to === "closed") return missing(data, "reviewNote");
  return to === "cancelled" || (to === "draft" && from === "approved") ? missing(data, "note") : [];
}

export interface AssessmentInput {
  /** eigene Einschätzung der Auswirkung, 1 (hoch) bis 3 (niedrig) */
  impact: number;
  tested: boolean;
  reversible: boolean;
  routine: boolean;
  /** höchste Kritikalität der betroffenen Geräte, null ohne Geräte */
  criticality: number | null;
  /** verknüpfte und davon abhängige Geräte */
  affected: number;
  partners: number;
}
export interface Assessment { impact: number; impactReasons: string[]; likelihood: number; likelihoodReasons: string[]; risk: number }
/** Auswirkung (Zeile) mal Eintrittswahrscheinlichkeit (Spalte), jeweils 1 (hoch) bis 3 (niedrig). */
export const RISK_MATRIX: readonly number[] = [1, 1, 2, 1, 2, 3, 2, 3, 3];
/** Die Einschätzung darf die CMDB nur verschärfen, nie abschwächen. Alle Gründe werden als Codes zurückgegeben. */
export function assessChange(a: AssessmentInput): Assessment {
  const impactReasons = ["OWN"];
  let impact = a.impact;
  const raise = (level: number, reason: string) => { if (level < impact) { impact = level; impactReasons.push(reason); } };
  if (a.criticality !== null) raise(a.criticality, "CRITICALITY");
  if (a.affected >= 10) raise(1, "MANY_ITEMS");
  if (a.partners >= 2) raise(a.partners >= 5 ? 1 : 2, "MANY_PARTNERS");
  const likelihoodReasons = [...(a.tested ? [] : ["NOT_TESTED"]), ...(a.reversible ? [] : ["NOT_REVERSIBLE"]), ...(a.routine ? [] : ["NOT_ROUTINE"])];
  const likelihood = Math.max(1, 3 - likelihoodReasons.length);
  return { impact, impactReasons, likelihood, likelihoodReasons, risk: RISK_MATRIX[(impact - 1) * 3 + likelihood - 1]! };
}

// ── Major Incident ──
export const MAJOR_STATUSES = ["investigating", "identified", "monitoring", "resolved", "closed"] as const;
export type MajorStatus = (typeof MAJOR_STATUSES)[number];
const MAJOR: Record<MajorStatus, MajorStatus[]> = {
  investigating: ["identified", "monitoring", "resolved"],
  identified: ["investigating", "monitoring", "resolved"],
  monitoring: ["investigating", "identified", "resolved"],
  resolved: ["investigating", "closed"],
  closed: [],
};
export const allowedMajorTransitions = (from: MajorStatus, actor: Rights): MajorStatus[] => (actor.permissions.has("ticket.write") ? MAJOR[from] : []);
export const validateMajorChange = (from: MajorStatus, change: { status: MajorStatus; note?: string | undefined; resolution?: string | undefined; summary?: string | undefined }): Issue[] =>
  change.status === "resolved" ? missing(change, "resolution") : change.status === "closed" ? missing(change, "summary") : from === "resolved" ? missing(change, "note") : [];

// ── Statusseite ──
export const STATUS_STATES = { incident: ["investigating", "identified", "monitoring", "resolved"], maintenance: ["scheduled", "in_progress", "completed", "cancelled"] } as const;
export const STATUS_SEVERITIES = ["degraded", "partial", "major"] as const;
export const FINAL_STATUS_STATES: readonly string[] = ["resolved", "completed", "cancelled"];
/** Schlechtester Zustand eines Dienstes; geplante Wartung zählt erst, wenn sie läuft. */
export function componentState(events: { kind: string; state: string; severity: string }[]): string {
  return worstState(events.filter((e) => !FINAL_STATUS_STATES.includes(e.state) && e.state !== "scheduled").map((e) => e.severity));
}
export const worstState = (states: string[]) => ["major", "partial", "degraded", "maintenance"].find((s) => states.includes(s)) ?? "operational";

// ── Zuordnungsregeln ──
export interface RuleTicket { categoryId: string | null; partnerId: string; senders: string[]; title: string; description: string }
export interface AssignmentRule {
  id: string; name: string; stop: boolean;
  categoryId: string | null; partnerId: string | null; sender: string; keywords: string;
  setQueueId: string | null; setAssigneeId: string | null; setPriority: number | null; setTagId: string | null;
}
export interface RuleResult { queueId: string | null; assigneeId: string | null; priority: number | null; tagIds: string[] }
export type RuleCondition = "category" | "partner" | "sender" | "keywords";

const listOf = (value: string) => value.split(/[,;\n]/).map((v) => v.trim().toLowerCase()).filter(Boolean);
/** Zutreffende und verfehlte Bedingungen; eine Regel greift nur, wenn keine gesetzte Bedingung verfehlt wird. */
export function checkRule(rule: AssignmentRule, t: RuleTicket): { matches: boolean; met: RuleCondition[]; failed: RuleCondition[] } {
  const text = ` ${`${t.title} ${t.description}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const checks: [RuleCondition, boolean, () => boolean][] = [
    ["category", !!rule.categoryId, () => rule.categoryId === t.categoryId],
    ["partner", !!rule.partnerId, () => rule.partnerId === t.partnerId],
    // Vollständige Adresse oder Domain, z. B. "monitor@kunde.example" oder "@kunde.example"
    ["sender", !blank(rule.sender), () => listOf(rule.sender).some((want) => t.senders.some((s) => { const have = s.toLowerCase(); return have === want || have.endsWith(want.startsWith("@") ? want : `@${want}`); }))],
    // Ganze Wörter oder Wortfolgen; mit * am Ende auch Wortanfänge
    ["keywords", !blank(rule.keywords), () => listOf(rule.keywords).some((word) => {
      const plain = word.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      return plain !== "" && text.includes(word.endsWith("*") ? ` ${plain}` : ` ${plain} `);
    })],
  ];
  const active = checks.filter(([, set]) => set).map(([key, , test]) => [key, test()] as const);
  const met = active.filter(([, ok]) => ok).map(([key]) => key), failed = active.filter(([, ok]) => !ok).map(([key]) => key);
  return { matches: met.length > 0 && !failed.length, met, failed };
}
/** Regeln in Reihenfolge: je Feld gewinnt die erste, Tags sammeln sich, "stop" beendet die Auswertung. */
export function applyRules(rules: AssignmentRule[], t: RuleTicket): { result: RuleResult; applied: { rule: AssignmentRule; actions: Partial<RuleResult> }[] } {
  const result: RuleResult = { queueId: null, assigneeId: null, priority: null, tagIds: [] };
  const applied: { rule: AssignmentRule; actions: Partial<RuleResult> }[] = [];
  for (const rule of rules) {
    if (!checkRule(rule, t).matches) continue;
    const actions: Partial<RuleResult> = {};
    if (rule.setQueueId && !result.queueId) actions.queueId = result.queueId = rule.setQueueId;
    if (rule.setAssigneeId && !result.assigneeId) actions.assigneeId = result.assigneeId = rule.setAssigneeId;
    if (rule.setPriority && !result.priority) actions.priority = result.priority = rule.setPriority;
    if (rule.setTagId && !result.tagIds.includes(rule.setTagId)) { result.tagIds.push(rule.setTagId); actions.tagIds = [rule.setTagId]; }
    applied.push({ rule, actions });
    if (rule.stop) break;
  }
  return { result, applied };
}

// ── Ablaufwarnungen ──
/** Kleinste erreichte Vorlaufstufe in Tagen; -1 = abgelaufen, null = noch keine. */
export function expiryStep(daysLeft: number, steps: readonly number[]): number | null {
  if (daysLeft < 0) return -1;
  const reached = steps.filter((s) => daysLeft <= s);
  return reached.length ? Math.min(...reached) : null;
}

// ── Ereigniseingang ──
export const ALERT_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export interface AlertInput { key: string; status: "firing" | "resolved"; severity: number; title: string; description: string; device: string; customer: string }
export function parseAlert(body: unknown): { alert: AlertInput | null; issues: Issue[] } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { alert: null, issues: [{ field: "", code: "INVALID_VALUE" }] };
  const b = body as Record<string, unknown>, issues: Issue[] = [];
  const text = (field: string, max: number, required = false) => {
    const v = b[field];
    if (v === undefined || v === null || v === "") { if (required) issues.push({ field, code: "REQUIRED" }); return ""; }
    if (typeof v !== "string") { issues.push({ field, code: "INVALID_VALUE" }); return ""; }
    if (required && !v.trim()) issues.push({ field, code: "REQUIRED" });
    if (v.length > max) issues.push({ field, code: "TOO_LONG" });
    // Steuerzeichen (PostgreSQL lehnt NUL ab) entfernen, Zeilenumbrüche behalten
    return [...v].filter((ch) => ch === "\n" || ch === "\t" || (ch >= " " && ch !== "\x7f")).join("").trim();
  };
  const status = b.status === undefined ? "firing" : b.status;
  if (status !== "firing" && status !== "resolved") issues.push({ field: "status", code: "INVALID_VALUE" });
  const severity = b.severity === undefined ? 2 : ALERT_SEVERITIES.indexOf(b.severity as never);
  if (severity < 0) issues.push({ field: "severity", code: "INVALID_VALUE" });
  const alert: AlertInput = {
    key: text("key", 200, true), status: status as AlertInput["status"], severity: severity + 1,
    title: text("title", 200, status === "firing"), description: text("description", 5000), device: text("device", 200), customer: text("customer", 50),
  };
  return issues.length ? { alert: null, issues } : { alert, issues };
}

// ── Interne Fristen der Teams (OLA) ──
/** Aufenthalt eines Tickets in einer Warteschlange; Zeitpunkte in ms */
export interface OlaClock {
  takeoverMinutes: number | null; completionMinutes: number | null; calendar: BusinessCalendar;
  startedAt: number; takenAt: number | null; endedAt: number | null; pausedAt: number | null; pauses: readonly (readonly [number, number])[];
}
export type OlaTarget = "takeover" | "completion";
/** `open` läuft, `paused` angehalten, `late` läuft und ist überschritten, `met` und `missed` sind entschieden */
export interface OlaState { state: "open" | "paused" | "late" | "met" | "missed"; dueAt: number; doneAt: number | null }
/** Stand einer Frist. Wer weitergibt oder löst, hat das Ticket damit auch übernommen. Ohne Ziel null. */
export function olaState(k: OlaClock, target: OlaTarget, now: number): OlaState | null {
  const minutes = target === "takeover" ? k.takeoverMinutes : k.completionMinutes;
  if (minutes === null) return null;
  const doneAt = target === "takeover" ? k.takenAt ?? k.endedAt : k.endedAt, at = doneAt ?? k.pausedAt ?? now;
  const paused = k.pauses.filter(([from]) => from < at).reduce((sum, [from, to]) => sum + businessTimeBetween(from, Math.min(to, at), k.calendar), 0);
  const dueAt = addBusinessTime(k.startedAt, minutes * 60_000 + paused, k.calendar), late = at > dueAt;
  return { state: doneAt !== null ? (late ? "missed" : "met") : late ? "late" : k.pausedAt !== null ? "paused" : "open", dueAt, doneAt };
}
