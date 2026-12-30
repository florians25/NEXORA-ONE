import { addDays } from "./time.ts";
import { addMonths } from "./contracts.ts";
import { compare, isDecimal } from "./money.ts";
import { ORDER_TYPES } from "./orders.ts";
import type { Issue } from "./validation.ts";

// Regeln für Werkstatt und Wartung: Status, Pflichtangaben, Freigaben, Prüfwerte, Fälligkeiten. Beträge und Messwerte sind Zeichenketten.

export const REPAIR_STATUSES = ["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "external", "quality", "ready", "handed_over", "closed", "cancelled"] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];
/** Ergebnis; alles außer "repaired" ist ein Sonderausgang ohne Reparatur. */
export const REPAIR_OUTCOMES = ["repaired", "no_fault", "not_repairable", "declined"] as const;
export type RepairOutcome = (typeof REPAIR_OUTCOMES)[number];
export const REPAIR_BILLING = ["effort", "flat", "warranty", "contract", "goodwill"] as const;
export type RepairBilling = (typeof REPAIR_BILLING)[number];
/** Abrechnungsarten, bei denen der Kunde nichts zahlt. */
export const FREE_BILLING: readonly RepairBilling[] = ["warranty", "contract", "goodwill"];
export const BACKUP_DUTIES = ["customer", "provider", "not_needed"] as const;
export const ACCESS_DUTIES = ["not_needed", "customer_present", "on_request", "vault"] as const;
export const REPAIR_CHARGE_KINDS = ["shipping", "external", "other"] as const;
export const CHECK_RESULTS = ["open", "passed", "failed", "not_applicable"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export const RMA_STATUSES = ["requested", "approved", "shipped", "at_supplier", "returning", "received", "closed", "rejected", "cancelled"] as const;
export type RmaStatus = (typeof RMA_STATUSES)[number];
export const RMA_REACTIONS = ["repaired", "replaced", "credited", "rejected", "quoted"] as const;
export const RMA_COST_BEARERS = ["supplier", "own", "customer"] as const;

/** Inhalt ruht: Material, Zeiten und Prüfungen sind abgeschlossen und abgerechnet. */
export const SETTLED_REPAIR: readonly RepairStatus[] = ["ready", "handed_over", "closed", "cancelled"];
/** Reihenfolge des Regelablaufs für Fortschrittsanzeigen */
export const REPAIR_FLOW: readonly RepairStatus[] = ["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "quality", "ready", "handed_over", "closed"];

const TRANSITIONS: Record<RepairStatus, RepairStatus[]> = {
  registered: ["received", "cancelled"],
  received: ["diagnosis", "cancelled"],
  diagnosis: ["waiting_approval", "parts", "in_repair", "external", "ready", "cancelled"],
  waiting_approval: ["diagnosis", "parts", "in_repair", "external", "ready", "cancelled"],
  parts: ["in_repair", "diagnosis", "waiting_approval", "external", "ready", "cancelled"],
  in_repair: ["quality", "parts", "waiting_approval", "external", "diagnosis", "ready"],
  external: ["in_repair", "quality", "diagnosis", "ready"],
  quality: ["ready", "in_repair"],
  ready: ["handed_over", "in_repair"],
  handed_over: ["closed"],
  closed: [],
  cancelled: [],
};
/** Aus diesen Zuständen führt "ready" nur mit einem Sonderausgang weiter. */
const NEEDS_OUTCOME: readonly RepairStatus[] = ["diagnosis", "waiting_approval", "parts", "in_repair", "external"];

/** Einzige Quelle für Statuswechsel. "handed_over" setzt allein die Übergabe. */
export function repairTransitions(status: RepairStatus, permissions: ReadonlySet<string>): RepairStatus[] {
  if (!permissions.has("repair.write")) return [];
  return TRANSITIONS[status].filter((to) => !(status === "quality" && to === "ready") || permissions.has("repair.release"));
}

export interface RepairFacts {
  status: RepairStatus;
  billing: RepairBilling;
  condition: string; accessories: string; symptom: string; diagnosis: string; workSummary: string;
  serialNumber: string; serialMissingReason: string;
  backupDuty: string | null; accessDuty: string | null;
  /** Der Kunde hat zugestimmt, oder es gibt keinen Voranschlag, dem er zustimmen müsste; der aktuelle Stand ist gedeckt */
  authorised: boolean;
  /** Es gibt eine Freigabe, die erwarteten Kosten liegen aber darüber */
  overBudget: boolean;
  /** abgesendeter Voranschlag ohne Entscheidung */
  estimateOpen: boolean;
  /** reserviertes, fehlendes oder nicht verbautes Material */
  openMaterial: number;
  /** entnommenes, nicht zurückgegebenes Material */
  issuedMaterial: number;
  openChecks: { diagnosis: number; quality: number };
  failedChecks: number;
  openRma: number;
  openLoans: number;
  openOldParts: number;
  openErasures: number;
}
export interface RepairChange { status: RepairStatus; outcome?: RepairOutcome | undefined; note?: string | undefined }

/** Pflichtangaben und Freigaben je Zielstatus; `field` ist für die Oberfläche gedacht. */
export function checkRepairChange(r: RepairFacts, change: RepairChange): Issue[] {
  const issues: Issue[] = [];
  const need = (field: string, ok: boolean, code = "REQUIRED") => { if (!ok) issues.push({ field, code }); };
  const note = Boolean(change.note?.trim());
  const back = REPAIR_FLOW.indexOf(change.status) < REPAIR_FLOW.indexOf(r.status) && r.status !== "external";
  if (change.status === "cancelled" || (back && ["quality", "ready"].includes(r.status))) need("note", note);

  if (change.status === "received") {
    need("symptom", Boolean(r.symptom.trim()));
    need("condition", Boolean(r.condition.trim()));
    need("accessories", Boolean(r.accessories.trim()));
    need("serialNumber", Boolean(r.serialNumber.trim() || r.serialMissingReason.trim()));
    need("backupDuty", Boolean(r.backupDuty));
    need("accessDuty", Boolean(r.accessDuty));
  }
  if (change.status === "waiting_approval") need("estimate", r.estimateOpen, "REPAIR_ESTIMATE_MISSING");
  if (["parts", "in_repair", "external", "quality"].includes(change.status)) need("diagnosis", Boolean(r.diagnosis.trim()));
  // Zurück aus Endprüfung oder Abholbereit geht immer: Nur dort lässt sich bei Mehrkosten ein neuer Voranschlag stellen
  const putBack = back && ["quality", "ready"].includes(r.status);
  if ((!putBack && ["parts", "in_repair", "quality"].includes(change.status)) || (change.status === "external" && !FREE_BILLING.includes(r.billing))) need("estimate", r.authorised, r.overBudget ? "REPAIR_BUDGET" : "REPAIR_NOT_AUTHORISED");
  if (change.status === "quality") {
    need("workSummary", Boolean(r.workSummary.trim()));
    need("parts", !r.openMaterial, "REPAIR_MATERIAL_OPEN");
    need("rma", !r.openRma, "REPAIR_RMA_OPEN");
  }
  if (change.status === "ready") {
    const outcome = change.outcome ?? "repaired";
    if (NEEDS_OUTCOME.includes(r.status)) need("outcome", outcome !== "repaired", "REPAIR_OUTCOME_REQUIRED");
    else need("outcome", outcome === "repaired", "INVALID_VALUE");
    need("rma", !r.openRma, "REPAIR_RMA_OPEN");
    need("erasures", !r.openErasures, "REPAIR_ERASURE_OPEN");
    if (outcome === "repaired") {
      need("parts", !r.openMaterial, "REPAIR_MATERIAL_OPEN");
      need("estimate", r.authorised, r.overBudget ? "REPAIR_BUDGET" : "REPAIR_NOT_AUTHORISED");
      // Prüfpunkte sind freiwillig; nur ein eingetragener Fehler hält auf
      need("checks", !r.failedChecks, "REPAIR_CHECKS_FAILED");
    } else {
      need("note", note);
      need("diagnosis", Boolean(r.diagnosis.trim()));
      // Bereits verbaute Teile darf nur eine gescheiterte Reparatur behalten; der Betrieb trägt sie dann selbst
      if (outcome !== "not_repairable") need("parts", !r.issuedMaterial, "REPAIR_MATERIAL_ISSUED");
    }
  }
  if (change.status === "cancelled") {
    need("parts", !r.issuedMaterial, "REPAIR_MATERIAL_ISSUED");
    need("loans", !r.openLoans, "REPAIR_LOAN_OPEN");
    need("rma", !r.openRma, "REPAIR_RMA_OPEN");
  }
  if (change.status === "closed") {
    need("loans", !r.openLoans, "REPAIR_LOAN_OPEN");
    need("oldParts", !r.openOldParts, "REPAIR_OLD_PART_OPEN");
    need("erasures", !r.openErasures, "REPAIR_ERASURE_OPEN");
  }
  // Dieselbe Lücke nur einmal melden
  return issues.filter((x, i) => issues.findIndex((y) => y.field === x.field && y.code === x.code) === i);
}

export interface RepairStep { to: RepairStatus; issues: string[] }
/**
 * Mögliche Schritte samt dem, was je Ziel noch fehlt. Eine Notiz oder ein Sonderausgang wird erst beim Schritt selbst erfragt.
 * Die App rechnet dasselbe ohne Verbindung (RepairRules.swift); test/repair-steps.test.ts hält beide Fassungen gleich.
 */
export function repairSteps(r: RepairFacts, permissions: ReadonlySet<string>): RepairStep[] {
  return repairTransitions(r.status, permissions).map((to) => ({ to, issues: checkRepairChange(r, { status: to, ...(to === "ready" && r.status !== "quality" ? { outcome: "no_fault" as const } : {}), note: "-" }).map((i) => (i.code === "REQUIRED" ? i.field : i.code)) }));
}

/** Fortschritt in Prozent entlang des Regelablaufs; die Fremdreparatur zählt wie die eigene. */
export function repairProgress(status: RepairStatus): number {
  if (status === "cancelled") return 0;
  const at = REPAIR_FLOW.indexOf(status === "external" ? "in_repair" : status);
  return Math.round((at / (REPAIR_FLOW.length - 1)) * 100);
}

/** Bewertet einen Messwert gegen seine Grenzen; null, wenn keine Grenze gesetzt ist. */
export function withinLimits(value: string, min: string | null, max: string | null): boolean | null {
  if (min === null && max === null) return null;
  return (min === null || compare(value, min) >= 0) && (max === null || compare(value, max) <= 0);
}
export const isMeasurement = (value: unknown): value is string => isDecimal(value) && /^-?\d{1,11}(\.\d{1,3})?$/.test(value);

// ── RMA ──
const RMA_FLOW: Record<RmaStatus, RmaStatus[]> = {
  requested: ["approved", "shipped", "rejected", "cancelled"],
  approved: ["shipped", "cancelled"],
  shipped: ["at_supplier", "returning", "received"],
  at_supplier: ["returning", "received"],
  returning: ["received"],
  received: ["closed"],
  closed: [], rejected: [], cancelled: [],
};
export const rmaTransitions = (status: RmaStatus): RmaStatus[] => RMA_FLOW[status];
export const RMA_DONE: readonly RmaStatus[] = ["closed", "rejected", "cancelled"];

// ── Keine Zugangsdaten in Freitexten ──
const SECRET_WORD = "(?:pass(?:wort|wörter|word|words|wd|phrase|code)|kennwort|kennwörter|pwd?|pin(?:[- ]?code)?|puk|entsperr(?:code|muster)|zugangscode|bitlocker[- ]?(?:key|schlüssel)|wiederherstellungsschlüssel|recovery[- ]?key|api[- ]?key|secret)";
/** Worte, nach denen kein Geheimnis folgt: „Passwort: liegt beim Kunden“ bleibt erlaubt. */
const HARMLESS = /^(?:un)?(?:bekannt|bekanntes?)$|^(?:nicht|kein(?:e|es|er)?|keins|nein|ja|wird|wurde|liegt|beim?|im|in|siehe|vom|von|hat|gibt|muss|soll|kann|nur|noch|telefonisch|persönlich|vergessen|vergeben|gesetzt|zurückgesetzt|abgelaufen|falsch|erforderlich|nötig|notwendig|vorhanden|gesperrt|tresor|kunde|kundin|kunden|ohne|auf|per|der|die|das|dem|not|no|none|unknown|forgotten|with|at|in|see|by|is|on|required|expired|wrong|reset|locked|vault|customer|ask|n\/a|-+|–)[.,;!?]?$/i;
const SECRET = new RegExp(`(?<![\\p{L}\\p{N}])${SECRET_WORD}(?![\\p{L}])\\s*(?<sep>[:=]|\\b(?:ist|lautet|is|war)\\b|)\\s*["'„»(]*(?<value>[^\\s"'“«)]+)`, "giu");

/**
 * Erkennt Texte, die offenbar ein Kennwort oder eine PIN enthalten. Nach einem Trennzeichen oder „lautet“ genügt irgendein Wert;
 * sonst nur etwas, das nach Zeichenfolge aussieht (Ziffern oder Sonderzeichen). Das ist eine Hilfe, keine vollständige Erkennung.
 */
export function containsSecret(text: string): boolean {
  for (const m of text.matchAll(SECRET)) {
    const { sep, value } = m.groups as { sep: string; value: string };
    if (HARMLESS.test(value)) continue;
    if ((/^(?:[:=]|lautet)$/i.test(sep) && value.length >= 3) || /\d{3,}|\d.*[^\p{L}\d.,]|[^\p{L}\d.,].*\d|\p{L}\d|\d\p{L}/u.test(value)) return true;
  }
  return false;
}
/** Alle Freitexte eines Befehls prüfen, auch verschachtelte. */
export function secretIssues(body: unknown, path = ""): Issue[] {
  if (typeof body === "string") return containsSecret(body) ? [{ field: path, code: "SECRET_IN_TEXT" }] : [];
  if (Array.isArray(body)) return body.flatMap((x, i) => secretIssues(x, `${path}/${i}`));
  // Unterschriften und Prüfsummen sind Zeichenfolgen ohne Sprache
  if (body && typeof body === "object") return Object.entries(body).filter(([k]) => k !== "signature" && k !== "sha256").flatMap(([k, v]) => secretIssues(v, path ? `${path}/${k}` : k));
  return [];
}

// ── Wartung ──
export const PLAN_TRIGGERS = ["calendar", "meter", "limit"] as const;
export type PlanTrigger = (typeof PLAN_TRIGGERS)[number];
export const MAINTENANCE_RESULTS = ["ok", "defects", "failed"] as const;

/** Liegt der Messwert jenseits der Grenze? Der Grenzwert selbst ist noch in Ordnung. */
export const beyondLimit = (value: string, limit: string, below: boolean) => compare(value, limit) === (below ? -1 : 1);

export interface CalendarRule { firstDue: string; unit: "week" | "month" | "year"; count: number }
/** Die n-te Fälligkeit, immer vom Anfang gerechnet: Monatsenden wandern nicht. */
export function dueOccurrence(rule: CalendarRule, n: number): string {
  const steps = rule.count * n;
  return rule.unit === "week" ? addDays(rule.firstDue, steps * 7) : addMonths(rule.firstDue, rule.unit === "year" ? steps * 12 : steps);
}

/** Erste Fälligkeit am oder nach einem Tag */
export function nextOccurrence(rule: CalendarRule, from: string): string {
  let n = 0;
  while (dueOccurrence(rule, n) < from) n++;
  return dueOccurrence(rule, n);
}

/** Ausfallzeit in Minuten: wie lange das Gerät durch die Wartung nicht nutzbar ist */
export const isDowntime = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000;
export const validateMaintenancePlan = (p: Record<string, unknown>): Issue[] => {
  const issues: Issue[] = [];
  if (!ORDER_TYPES.includes(p.OrderType as never)) issues.push({ field: "OrderType", code: "INVALID_VALUE" });
  if (!PLAN_TRIGGERS.includes(p.Trigger as never)) issues.push({ field: "Trigger", code: "INVALID_VALUE" });
  if (p.Trigger === "meter" || p.Trigger === "limit") {
    if (!p.CiID) issues.push({ field: "CiID", code: "REQUIRED" });
    if (!String(p.MeterUnit ?? "").trim()) issues.push({ field: "MeterUnit", code: "REQUIRED" });
    if (p.Trigger === "meter" && (!p.MeterInterval || Number(p.MeterInterval) <= 0)) issues.push({ field: "MeterInterval", code: "REQUIRED" });
    if (p.Trigger === "limit" && (String(p.LimitValue ?? "") === "" || !(Number(p.LimitValue) >= 0))) issues.push({ field: "LimitValue", code: "REQUIRED" });
  }
  if (p.DowntimeMinutes !== null && p.DowntimeMinutes !== undefined && !isDowntime(p.DowntimeMinutes)) issues.push({ field: "DowntimeMinutes", code: "INVALID_VALUE" });
  return issues;
};
