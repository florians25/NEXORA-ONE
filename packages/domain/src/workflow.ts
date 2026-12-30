import { PROJECT_BILLING_TYPES, PROJECT_STATUSES } from "./projects.ts";
import { CI_STATUSES, CI_TYPES } from "./cmdb.ts";
import { compare, isDecimal } from "./money.ts";
import { ORDER_STATUSES, ORDER_TYPES } from "./orders.ts";
import { TICKET_STATUSES, TICKET_TYPES, WAIT_REASONS } from "./tickets.ts";
import type { Issue } from "./validation.ts";

// Regeln der Abläufe ohne Datenbank: Feldkatalog, Ausdrucksbaum, Schritte, Aktivierungsprüfung.
// Bedingungen sind Daten, nie Programmtext: es gibt weder eval noch freie SQL- oder JavaScript-Ausdrücke.

type Label = readonly [de: string, en: string];
export type WfFieldType = "text" | "number" | "boolean" | "enum" | "ref" | "tags" | "date" | "datetime";
export interface WfField {
  key: string; label: Label; type: WfFieldType;
  /** nie in Nachrichten an Kunden */
  internal?: boolean;
  /** zusätzlich zum Leserecht des Datensatzes nötig */
  permission?: string;
  options?: readonly (readonly [key: string, de: string, en: string])[];
  ref?: "user" | "category" | "queue" | "partner";
  nullable?: boolean;
}
export const WF_OBJECTS = ["ticket", "order", "contract", "quote", "purchase_order", "supplier_invoice", "asset", "partner", "project"] as const;
export type WfObject = (typeof WF_OBJECTS)[number];
export interface WfObjectDef {
  label: Label;
  /** Leserecht; ohne es sieht niemand den Datensatz, auch nicht in Test oder Protokoll */
  read: string;
  /** Route der Oberfläche */
  route: string;
  fields: WfField[];
  events: readonly { key: string; label: Label }[];
}

const TEXTS: Record<string, Label> = {
  new: ["Neu", "New"], approval: ["Wartet auf Genehmigung", "Awaiting approval"], in_progress: ["In Bearbeitung", "In progress"], waiting: ["Wartet", "Waiting"], resolved: ["Gelöst", "Resolved"], closed: ["Abgeschlossen", "Closed"],
  rejected: ["Abgelehnt", "Rejected"], cancelled: ["Storniert", "Cancelled"], incident: ["Störung", "Incident"], request: ["Serviceanfrage", "Service request"], material: ["Materialanforderung", "Material request"], customer: ["Kunde", "Customer"], supplier: ["Lieferant", "Supplier"], appointment: ["Termin", "Appointment"],
  scheduled: ["Geplant", "Scheduled"], on_hold: ["Pausiert", "On hold"], completed: ["Erledigt", "Completed"], remote: ["Fernwartung", "Remote"], onsite: ["Vor Ort", "On site"], installation: ["Installation", "Installation"], maintenance: ["Wartung", "Maintenance"], project: ["Projekt", "Project"],
  draft: ["Entwurf", "Draft"], active: ["Aktiv", "Active"], paused: ["Pausiert", "Paused"], terminated: ["Gekündigt", "Terminated"], ended: ["Beendet", "Ended"], sent: ["Versendet", "Sent"], accepted: ["Angenommen", "Accepted"], expired: ["Abgelaufen", "Expired"], superseded: ["Abgelöst", "Superseded"],
  approved: ["Freigegeben", "Approved"], ordered: ["Bestellt", "Ordered"], received: ["Eingegangen", "Received"], review: ["In Klärung", "In review"], invoice: ["Rechnung", "Invoice"], credit_note: ["Gutschrift", "Credit note"], planned: ["Geplant", "Planned"], in_repair: ["In Reparatur", "In repair"], retired: ["Ausgemustert", "Retired"], stock: ["Lager/Reserve", "In stock/spare"], lost: ["Verloren oder gestohlen", "Lost or stolen"], disposed: ["Entsorgt", "Disposed"],
  blocked: ["Gesperrt", "Blocked"], archived: ["Archiviert", "Archived"], staff: ["Team", "Staff"], portal: ["Portal", "Portal"], email: ["E-Mail", "Email"], monitoring: ["Überwachung", "Monitoring"], phone: ["Telefon", "Phone"], workstation: ["Arbeitsplatz", "Workstation"], server: ["Server", "Server"], vm: ["Virtuelle Maschine", "Virtual machine"],
  network: ["Netzwerk", "Network"], printer: ["Drucker", "Printer"], mobile: ["Mobilgerät", "Mobile device"], cloud_service: ["Cloud-Dienst", "Cloud service"], domain: ["Domain", "Domain"], certificate: ["Zertifikat", "Certificate"], software: ["Software", "Software"], service: ["Dienst", "Service"], other: ["Sonstiges", "Other"],
  managed_services: ["Managed Services", "Managed services"], support: ["Support", "Support"], hosting: ["Hosting", "Hosting"], cloud_license: ["Cloud-Lizenzen", "Cloud licences"], backup: ["Datensicherung", "Backup"], device_rental: ["Gerätemiete", "Device rental"], retainer: ["Pauschale", "Retainer"], hour_quota: ["Stundenkontingent", "Hour quota"], sla: ["SLA", "SLA"],
};
/** Eigene Bezeichnungen, wo ein Schlüssel an anderer Stelle schon belegt ist */
const PROJECT_TEXTS: Record<string, Label> = { completed: ["Abgeschlossen", "Completed"], cancelled: ["Abgebrochen", "Cancelled"], fixed: ["Festpreis", "Fixed price"], time_material: ["Nach Aufwand", "Time and material"], internal: ["Intern", "Internal"], green: ["Grün", "Green"], yellow: ["Gelb", "Yellow"], red: ["Rot", "Red"] };
const projectOpts = (keys: readonly string[]) => keys.map((k) => [k, ...(PROJECT_TEXTS[k] ?? TEXTS[k] ?? [k, k])] as const);
const opts = (keys: readonly string[]) => keys.map((k) => [k, ...(TEXTS[k] ?? [k, k])] as const);
const LEVELS: WfField["options"] = [["1", "Hoch", "High"], ["2", "Mittel", "Medium"], ["3", "Niedrig", "Low"]];
const PRIORITIES: WfField["options"] = [["1", "Kritisch", "Critical"], ["2", "Hoch", "High"], ["3", "Mittel", "Medium"], ["4", "Niedrig", "Low"]];
const f = (key: string, type: WfFieldType, de: string, en: string, more: Partial<WfField> = {}): WfField => ({ key, type, label: [de, en], ...more });
const NUMBER = f("number", "text", "Nummer", "Number"), TITLE = f("title", "text", "Titel", "Title"), CREATED = f("createdAt", "datetime", "Angelegt am", "Created at");
const PARTNER = f("partner", "ref", "Kunde", "Customer", { ref: "partner" }), SUPPLIER = f("partner", "ref", "Lieferant", "Supplier", { ref: "partner" });
const internal = { internal: true }, person = { internal: true, ref: "user", nullable: true } as const;

export const WF_CATALOG: Record<WfObject, WfObjectDef> = {
  ticket: {
    label: ["Ticket", "Ticket"], read: "ticket.internal", route: "ticket",
    fields: [NUMBER, TITLE, f("description", "text", "Beschreibung", "Description"), PARTNER, f("type", "enum", "Art", "Type", { options: opts(TICKET_TYPES) }), f("status", "enum", "Status", "Status", { options: opts(TICKET_STATUSES) }),
      f("waitReason", "enum", "Wartet auf", "Waiting for", { options: opts(WAIT_REASONS), nullable: true }), f("priority", "enum", "Priorität", "Priority", { options: PRIORITIES }), f("impact", "enum", "Auswirkung", "Impact", { options: LEVELS }), f("urgency", "enum", "Dringlichkeit", "Urgency", { options: LEVELS }),
      f("category", "ref", "Kategorie", "Category", { ref: "category", nullable: true, ...internal }), f("queue", "ref", "Warteschlange", "Queue", { ref: "queue", nullable: true, ...internal }), f("assignee", "ref", "Zuständig", "Assignee", person), f("tags", "tags", "Tags", "Tags", internal),
      f("source", "enum", "Eingangsweg", "Source", { options: opts(["staff", "portal", "email", "monitoring", "phone"]), ...internal }), f("unanswered", "boolean", "Kunde wartet auf Antwort", "Customer awaits reply", internal), f("dueAt", "datetime", "Nächste Frist", "Next due", { nullable: true, ...internal }),
      f("reopenCount", "number", "Wiedereröffnungen", "Reopen count", internal), CREATED],
    events: [{ key: "ticket.created", label: ["Ticket angelegt", "Ticket created"] }, { key: "ticket.status", label: ["Ticketstatus geändert", "Ticket status changed"] }, { key: "ticket.assigned", label: ["Ticket zugewiesen", "Ticket assigned"] }, { key: "ticket.reply", label: ["Kunde hat geantwortet", "Customer replied"] }],
  },
  order: {
    label: ["Serviceauftrag", "Service order"], read: "order.internal", route: "order",
    fields: [NUMBER, TITLE, f("description", "text", "Beschreibung", "Description"), PARTNER, f("type", "enum", "Art", "Type", { options: opts(ORDER_TYPES) }), f("status", "enum", "Status", "Status", { options: opts(ORDER_STATUSES) }), f("priority", "enum", "Priorität", "Priority", { options: PRIORITIES }),
      f("assignee", "ref", "Leitung", "Lead", person), f("dueOn", "date", "Fällig am", "Due on", { nullable: true }), f("plannedMinutes", "number", "Geplante Minuten", "Planned minutes", internal), CREATED],
    events: [{ key: "order.created", label: ["Auftrag angelegt", "Order created"] }, { key: "order.status", label: ["Auftragsstatus geändert", "Order status changed"] }],
  },
  contract: {
    label: ["Vertrag", "Contract"], read: "contract.read", route: "contract",
    fields: [NUMBER, TITLE, PARTNER, f("type", "enum", "Art", "Type", { options: opts(["managed_services", "support", "maintenance", "hosting", "cloud_license", "backup", "device_rental", "retainer", "hour_quota", "sla"]) }),
      f("status", "enum", "Status", "Status", { options: opts(["draft", "active", "paused", "terminated", "ended", "cancelled"]) }), f("amount", "number", "Monatswert (netto)", "Monthly value (net)", { ...internal, permission: "contract.internal" }), f("assignee", "ref", "Betreut von", "Owner", person),
      f("startDate", "date", "Beginn", "Start"), f("termEnd", "date", "Laufzeitende", "Term end", { nullable: true }), f("noticeBy", "date", "Kündigung spätestens", "Notice by", { nullable: true }), CREATED],
    events: [{ key: "contract.status", label: ["Vertragsstatus geändert", "Contract status changed"] }],
  },
  quote: {
    label: ["Angebot", "Quote"], read: "sales.read", route: "quote",
    fields: [NUMBER, TITLE, PARTNER, f("status", "enum", "Status", "Status", { options: opts(["draft", "sent", "accepted", "rejected", "expired", "superseded"]) }), f("amount", "number", "Nettobetrag", "Net amount"), f("discount", "number", "Rabatt gesamt in %", "Overall discount %", internal),
      f("assignee", "ref", "Betreut von", "Owner", person), f("validUntil", "date", "Gültig bis", "Valid until", { nullable: true }), CREATED],
    events: [{ key: "quote.created", label: ["Angebot angelegt", "Quote created"] }, { key: "quote.status", label: ["Angebotsstatus geändert", "Quote status changed"] }],
  },
  purchase_order: {
    label: ["Bestellung", "Purchase order"], read: "purchase.read", route: "purchaseOrder",
    fields: [NUMBER, SUPPLIER, f("status", "enum", "Status", "Status", { options: opts(["draft", "approval", "approved", "ordered", "completed", "cancelled"]) }), f("amount", "number", "Nettobetrag", "Net amount", internal), f("creator", "ref", "Angelegt von", "Created by", person), f("expectedOn", "date", "Erwartet am", "Expected on", { nullable: true }), CREATED],
    events: [{ key: "purchase_order.status", label: ["Bestellstatus geändert", "Purchase order status changed"] }],
  },
  supplier_invoice: {
    label: ["Eingangsrechnung", "Supplier invoice"], read: "purchase.read", route: "supplierInvoice",
    fields: [NUMBER, f("supplierNumber", "text", "Rechnungsnummer des Lieferanten", "Supplier invoice number", internal), SUPPLIER, f("type", "enum", "Art", "Type", { options: opts(["invoice", "credit_note"]) }), f("status", "enum", "Status", "Status", { options: opts(["received", "review", "approved", "rejected", "cancelled"]) }),
      f("amount", "number", "Nettobetrag", "Net amount", internal), f("creator", "ref", "Erfasst von", "Created by", person), f("dueOn", "date", "Fällig am", "Due on", { nullable: true, ...internal }), CREATED],
    events: [{ key: "supplier_invoice.created", label: ["Eingangsrechnung erfasst", "Supplier invoice recorded"] }, { key: "supplier_invoice.status", label: ["Rechnungsstatus geändert", "Supplier invoice status changed"] }],
  },
  asset: {
    label: ["Gerät", "Device"], read: "ci.internal", route: "asset",
    fields: [NUMBER, TITLE, PARTNER, f("type", "enum", "Art", "Type", { options: opts(CI_TYPES) }), f("status", "enum", "Status", "Status", { options: opts(CI_STATUSES) }), f("criticality", "enum", "Kritikalität", "Criticality", { options: LEVELS, ...internal }),
      f("warrantyUntil", "date", "Garantie bis", "Warranty until", { nullable: true }), f("expiresOn", "date", "Läuft ab am", "Expires on", { nullable: true }), CREATED],
    events: [{ key: "asset.created", label: ["Gerät angelegt", "Device created"] }, { key: "asset.status", label: ["Gerätestatus geändert", "Device status changed"] }],
  },
  partner: {
    label: ["Geschäftspartner", "Business partner"], read: "partner.internal", route: "partner",
    fields: [NUMBER, TITLE, f("status", "enum", "Status", "Status", { options: opts(["active", "blocked", "archived"]) }), f("customer", "boolean", "Ist Kunde", "Is customer", internal), f("supplier", "boolean", "Ist Lieferant", "Is supplier", internal), f("prospect", "boolean", "Ist Interessent", "Is prospect", internal), CREATED],
    events: [{ key: "partner.created", label: ["Partner angelegt", "Partner created"] }, { key: "partner.status", label: ["Partnerstatus geändert", "Partner status changed"] }],
  },
  project: {
    label: ["Projekt", "Project"], read: "project.read", route: "project",
    fields: [NUMBER, TITLE, f("description", "text", "Beschreibung", "Description"), { ...PARTNER, nullable: true }, f("type", "enum", "Abrechnung", "Billing", { options: projectOpts(PROJECT_BILLING_TYPES) }), f("status", "enum", "Status", "Status", { options: projectOpts(PROJECT_STATUSES) }),
      f("health", "enum", "Ampel", "Health", { options: projectOpts(["green", "yellow", "red"]), ...internal }), f("progress", "number", "Fortschritt in %", "Progress in %"), f("assignee", "ref", "Leitung", "Lead", person), f("startDate", "date", "Beginn", "Start"),
      f("dueDate", "date", "Zugesagtes Ende", "Promised end", { nullable: true }), f("plannedEnd", "date", "Errechnetes Ende", "Calculated end", { nullable: true, ...internal }), CREATED],
    events: [{ key: "project.created", label: ["Projekt angelegt", "Project created"] }, { key: "project.status", label: ["Projektstatus geändert", "Project status changed"] }],
  },
};
export const WF_EVENTS = WF_OBJECTS.flatMap((object) => WF_CATALOG[object].events.map((e) => ({ ...e, object })));
/** Rohwert eines Feldes: leer = null, Zahlen als Dezimaltext, Zeitpunkte als ISO-Text, Tags als Liste */
export type WfValue = string | boolean | string[] | null;
export type WfRecord = Record<string, WfValue>;

// ── Bedingungen ──
export type Expr = { all: Expr[] } | { any: Expr[] } | { field: string; op: string; value?: string | string[] };
export const WF_OPERATORS: Record<WfFieldType, readonly string[]> = {
  text: ["eq", "ne", "contains", "not_contains", "starts", "empty", "filled"],
  number: ["eq", "ne", "lt", "le", "gt", "ge", "empty", "filled"],
  boolean: ["yes", "no"],
  enum: ["in", "not_in", "empty", "filled"], ref: ["in", "not_in", "empty", "filled"],
  tags: ["has", "has_not", "empty", "filled"],
  date: ["within", "older", "past", "future", "empty", "filled"], datetime: ["within", "older", "past", "future", "empty", "filled"],
};
const NO_VALUE = ["empty", "filled", "yes", "no", "past", "future"];
export const needsValue = (op: string) => !NO_VALUE.includes(op);
const HOUR = 3_600_000;

/** `now` als Zeitpunkt, `today` als Kalendertag des Mandanten. Fehlende Werte erfüllen nur "empty" und die Verneinungen. */
export function evaluate(expr: Expr | null, record: WfRecord, types: Readonly<Record<string, WfFieldType>>, now: number, today: string): boolean {
  if (!expr) return true;
  if ("all" in expr) return expr.all.every((e) => evaluate(e, record, types, now, today));
  if ("any" in expr) return expr.any.some((e) => evaluate(e, record, types, now, today));
  const value = Object.hasOwn(record, expr.field) ? record[expr.field]! : null, type = types[expr.field];
  if (!type) return false;
  const empty = value === null || value === "" || (Array.isArray(value) && !value.length);
  const want = expr.value ?? "", list = Array.isArray(want) ? want : [want];
  switch (expr.op) {
    case "empty": return empty;
    case "filled": return !empty;
    case "yes": return value === true;
    case "no": return value === false;
    case "in": return !empty && list.includes(String(value));
    case "not_in": return empty || !list.includes(String(value));
    case "has": return Array.isArray(value) && list.some((v) => value.includes(v));
    case "has_not": return !(Array.isArray(value) && list.some((v) => value.includes(v)));
  }
  if (type === "date" || type === "datetime") {
    if (empty) return false;
    // Tage zählen im Kalender des Mandanten, Zeitpunkte auf die Minute genau
    const day = type === "date", at = Date.parse(String(value)), base = day ? Date.parse(today) : now, span = Number(list[0]) * (day ? 24 * HOUR : HOUR);
    if (expr.op === "past") return at < base;
    if (expr.op === "future") return at > base;
    if (expr.op === "within") return at >= base && at <= base + span;
    return expr.op === "older" && at < base - span;
  }
  if (type === "number") {
    if (empty || !isDecimal(String(value))) return expr.op === "ne";
    const c = compare(String(value), String(want));
    return { eq: c === 0, ne: c !== 0, lt: c < 0, le: c <= 0, gt: c > 0, ge: c >= 0 }[expr.op] ?? false;
  }
  const a = String(value ?? "").toLocaleLowerCase("de"), b = String(want).toLocaleLowerCase("de");
  return { eq: a === b, ne: a !== b, contains: a.includes(b), not_contains: !a.includes(b), starts: a.startsWith(b) }[expr.op] ?? false;
}

// ── Schritte ──
export const WF_STEP_KINDS = ["branch", "wait", "approval", "task", "ticket", "update", "note", "notify", "email", "webhook", "end"] as const;
export type WfStepKind = (typeof WF_STEP_KINDS)[number];
export interface WfStep { id: string; kind: WfStepKind; name?: string; config: Record<string, unknown>; when?: Expr | null; then?: WfStep[]; else?: WfStep[] }
export type WfTrigger =
  | { kind: "event"; event: string }
  | { kind: "schedule"; every: "day" | "week" | "month"; time: string; day?: number; repeat: "once" | "always" }
  | { kind: "manual" };
export interface WfDefinition { object: WfObject; trigger: WfTrigger; condition: Expr | null; steps: WfStep[] }
/** Aktionen je Datensatzart und das Recht, das die veröffentlichende Person dafür braucht. Es gibt bewusst keine Aktion, die etwas genehmigt, bucht, bezahlt oder versendet, was ein Mensch entscheiden muss. */
export const WF_ACTIONS: Record<Exclude<WfStepKind, "branch" | "wait" | "end">, { objects: readonly WfObject[]; permission: string | ((object: WfObject) => string) }> = {
  approval: { objects: WF_OBJECTS, permission: "workflow.write" },
  task: { objects: WF_OBJECTS, permission: (o) => (o === "ticket" ? "ticket.write" : "sales.write") },
  ticket: { objects: ["order", "contract", "quote", "asset", "partner", "ticket", "project"], permission: "ticket.write" },
  update: { objects: ["ticket"], permission: "ticket.write" },
  note: { objects: ["ticket"], permission: "ticket.write" },
  notify: { objects: WF_OBJECTS, permission: "workflow.write" },
  email: { objects: WF_OBJECTS, permission: "workflow.write" },
  webhook: { objects: WF_OBJECTS, permission: "tenant.write" },
};
export const permissionFor = (kind: WfStepKind, object: WfObject): string | null => {
  if (kind === "branch" || kind === "wait" || kind === "end") return null;
  // Unbekannte Schrittarten meldet die Prüfung; ein Recht dafür hat niemand
  if (!Object.hasOwn(WF_ACTIONS, kind)) return "unknown";
  const { permission } = WF_ACTIONS[kind];
  return typeof permission === "function" ? permission(object) : permission;
};
export const WF_RECIPIENTS = ["assignee", "creator", "manager", "queue"] as const;

export function* walk(steps: readonly WfStep[], depth = 0, parent: string | null = null): Generator<{ step: WfStep; depth: number; parent: string | null }> {
  for (const step of steps) {
    yield { step, depth, parent };
    yield* walk(step.then ?? [], depth + 1, step.id);
    yield* walk(step.else ?? [], depth + 1, step.id);
  }
}
/** Nächster Schritt nach `id`; bei Verzweigungen entscheidet `outcome`. null = Ablauf zu Ende. Ohne `id` der erste Schritt. */
export function nextStep(steps: readonly WfStep[], id: string | null, outcome?: boolean): WfStep | null {
  if (id === null) return steps[0] ?? null;
  const find = (list: readonly WfStep[], after: WfStep | null): WfStep | null | undefined => {
    for (const [i, step] of list.entries()) {
      const following = list[i + 1] ?? after;
      if (step.id === id) return step.kind === "end" ? null : (outcome === undefined ? undefined : (outcome ? step.then : step.else)?.[0]) ?? following;
      for (const branch of [step.then, step.else]) {
        const found = branch && find(branch, following);
        if (found !== undefined && (found !== null || branch!.some((s) => contains(s, id)))) return found;
      }
    }
    return undefined;
  };
  return find(steps, null) ?? null;
}
const contains = (step: WfStep, id: string): boolean => step.id === id || [...(step.then ?? []), ...(step.else ?? [])].some((s) => contains(s, id));
export const findStep = (steps: readonly WfStep[], id: string): WfStep | null => { for (const { step } of walk(steps)) if (step.id === id) return step; return null; };

// ── Texte mit Platzhaltern ──
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
export const placeholders = (text: string): string[] => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);
export const renderWorkflowText = (text: string, labels: Readonly<Record<string, string>>): string => text.replace(PLACEHOLDER, (_all, key: string) => (Object.hasOwn(labels, key) ? labels[key]! : ""));

// ── Aktivierungsprüfung ohne Datenbank ──
export interface WfIssue { step: string; field: string; code: string; level: "error" | "warning"; detail?: string }
const LIMITS = { steps: 60, depth: 6, leaves: 40 };

/** Was über Auswahlfelder an dieser Stelle schon feststeht: Feld → noch mögliche Werte ("" = leer) */
type Known = Map<string, Set<string>>;
const domainOf = (field: WfField) => (field.type === "boolean" ? ["true", "false"] : [...(field.options ?? []).map((o) => o[0]), ...(field.nullable ? [""] : [])]);
function allowed(e: { op: string; value?: string | string[] }, all: string[]): Set<string> | null {
  const list = Array.isArray(e.value) ? e.value : [e.value ?? ""];
  switch (e.op) {
    case "in": return new Set(all.filter((v) => list.includes(v)));
    case "not_in": return new Set(all.filter((v) => !list.includes(v)));
    case "empty": return new Set(all.filter((v) => !v));
    case "filled": return new Set(all.filter(Boolean));
    case "yes": return new Set(["true"]);
    case "no": return new Set(["false"]);
    default: return null;
  }
}
/** Grenzt Auswahlfelder ein. Liefert null, wenn die Bedingung hier nie zutreffen kann. Offene Vergleiche ändern nichts. */
function narrow(expr: Expr, known: Known, fields: Map<string, WfField>, negated = false): Known | null {
  const list = "all" in expr ? expr.all : "any" in expr ? expr.any : null;
  if (list) {
    if ("all" in expr !== negated) {
      let result: Known | null = known;
      for (const e of list) { result = narrow(e, result, fields, negated); if (!result) return null; }
      return result;
    }
    const open = list.map((e) => narrow(e, known, fields, negated)).filter((k): k is Known => k !== null);
    return !list.length ? known : open.length === 1 ? open[0]! : open.length ? known : null;
  }
  const leaf = expr as { field: string; op: string; value?: string | string[] }, field = fields.get(leaf.field);
  if (!field || !["enum", "boolean"].includes(field.type)) return known;
  const all = domainOf(field), hits = allowed(leaf, all);
  if (!hits) return known;
  const left = [...(known.get(field.key) ?? all)].filter((v) => hits.has(v) !== negated);
  return left.length ? new Map(known).set(field.key, new Set(left)) : null;
}
/** Zwei Zahlengrenzen im selben UND, die sich ausschließen */
function impossibleRange(expr: Expr): boolean {
  if ("any" in expr) return expr.any.length > 0 && expr.any.every(impossibleRange);
  if (!("all" in expr)) return false;
  const low = new Map<string, string>(), high = new Map<string, string>();
  for (const e of expr.all) if ("field" in e && typeof e.value === "string" && isDecimal(e.value)) {
    if (["gt", "ge", "eq"].includes(e.op) && (!low.has(e.field) || compare(e.value, low.get(e.field)!) > 0)) low.set(e.field, e.value);
    if (["lt", "le", "eq"].includes(e.op) && (!high.has(e.field) || compare(e.value, high.get(e.field)!) < 0)) high.set(e.field, e.value);
  }
  return [...low].some(([k, v]) => high.has(k) && compare(v, high.get(k)!) > 0) || expr.all.some(impossibleRange);
}

function checkExpr(expr: Expr, fields: Map<string, WfField>, add: (code: string, detail?: string, level?: WfIssue["level"]) => void, depth = 0): number {
  const list = "all" in expr ? expr.all : "any" in expr ? expr.any : null;
  if (list) {
    if (!Array.isArray(list) || depth > 4) { add("INVALID_VALUE"); return 0; }
    if (!list.length) add("WF_CONDITION_EMPTY");
    return list.reduce((n, e) => n + (e && typeof e === "object" ? checkExpr(e, fields, add, depth + 1) : (add("INVALID_VALUE"), 0)), 0);
  }
  const e = expr as { field: string; op: string; value?: string | string[] }, field = fields.get(e.field);
  if (!field) { add("WF_FIELD_UNKNOWN", String(e.field)); return 1; }
  if (!WF_OPERATORS[field.type].includes(e.op)) { add("INVALID_VALUE", field.key); return 1; }
  if (!needsValue(e.op)) return 1;
  const values = Array.isArray(e.value) ? e.value : [e.value ?? ""];
  const many = ["in", "not_in", "has", "has_not"].includes(e.op);
  if (many !== Array.isArray(e.value) || !values.length || values.some((v) => typeof v !== "string" || !v.trim() || v.length > 200)) { add("WF_VALUE_MISSING", field.key); return 1; }
  if (field.type === "number" && !isDecimal(values[0]!)) add("INVALID_VALUE", field.key);
  if ((field.type === "date" || field.type === "datetime") && !/^\d{1,5}$/.test(values[0]!)) add("INVALID_VALUE", field.key);
  if (field.type === "enum" && field.options && values.some((v) => !field.options!.some((o) => o[0] === v))) add("INVALID_VALUE", field.key);
  if (field.type === "ref" && values.some((v) => !/^[0-9a-f-]{36}$/i.test(v))) add("INVALID_VALUE", field.key);
  return 1;
}

/** Aufbau, Felder, Werte und nicht erreichbare Zweige. Verweise auf Personen, Rechte und Empfänger prüft der Server zusätzlich. */
export function validateDefinition(d: WfDefinition, custom: readonly WfField[] = []): WfIssue[] {
  const issues: WfIssue[] = [];
  const add = (step: string, field: string, code: string, detail?: string, level: WfIssue["level"] = "error") => issues.push({ step, field, code, level, ...(detail ? { detail } : {}) });
  const def = Object.hasOwn(WF_CATALOG, d.object) ? WF_CATALOG[d.object] : null;
  if (!def) return [{ step: "trigger", field: "object", code: "INVALID_VALUE", level: "error" }];
  const fields = new Map([...def.fields, ...custom].map((x) => [x.key, x]));
  const t = d.trigger;
  if (t.kind === "event") { if (!def.events.some((e) => e.key === t.event)) add("trigger", "event", "REQUIRED"); }
  else if (t.kind === "schedule") {
    if (!["day", "week", "month"].includes(t.every)) add("trigger", "every", "INVALID_VALUE");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time ?? "")) add("trigger", "time", "INVALID_VALUE");
    if (t.every !== "day" && !(Number.isInteger(t.day) && t.day! >= 1 && t.day! <= (t.every === "week" ? 7 : 28))) add("trigger", "day", "INVALID_VALUE");
    if (!["once", "always"].includes(t.repeat)) add("trigger", "repeat", "INVALID_VALUE");
    // Ein Zeitplan ohne Bedingung träfe jeden Datensatz
    if (!d.condition) add("condition", "condition", "WF_SCHEDULE_CONDITION");
  } else if (t.kind !== "manual") add("trigger", "kind", "INVALID_VALUE");
  let leaves = 0, count = 0;
  let known: Known | null = new Map();
  if (d.condition) {
    leaves += checkExpr(d.condition, fields, (code, detail, level) => add("condition", "condition", code, detail, level));
    if (!issues.length) {
      known = impossibleRange(d.condition) ? null : narrow(d.condition, known, fields);
      if (!known) { add("condition", "condition", "WF_NEVER"); known = new Map(); }
    }
  }
  if (!d.steps.length) add("trigger", "steps", "WF_NO_STEPS");
  const seen = new Set<string>();
  const text = (step: WfStep, field: string, max: number, customer: boolean, required = true) => {
    const value = step.config[field];
    if (typeof value !== "string" || !value.trim()) { if (required) add(step.id, field, "REQUIRED"); return; }
    if (value.length > max) add(step.id, field, "TOO_LONG");
    for (const key of placeholders(value)) {
      const found = fields.get(key);
      if (!found) add(step.id, field, "PLACEHOLDER_UNKNOWN", key);
      else if (customer && found.internal) add(step.id, field, "WF_INTERNAL_FIELD", key);
    }
    if (/\{\{|\}\}/.test(value.replace(PLACEHOLDER, ""))) add(step.id, field, "PLACEHOLDER_UNKNOWN");
  };
  const oneOf = (step: WfStep, field: string, values: readonly string[], required = true) => {
    const v = step.config[field];
    if (v === undefined || v === null || v === "") { if (required) add(step.id, field, "REQUIRED"); } else if (!values.includes(String(v))) add(step.id, field, "INVALID_VALUE");
  };
  const ref = (step: WfStep, field: string, required = true) => {
    const v = step.config[field];
    if (!v) { if (required) add(step.id, field, "REQUIRED"); } else if (!/^[0-9a-f-]{36}$/i.test(String(v))) add(step.id, field, "INVALID_VALUE");
  };
  const minutes = (step: WfStep, field: string, min: number, required = true) => {
    const v = step.config[field];
    if (v === undefined || v === null || v === "") { if (required) add(step.id, field, "REQUIRED"); } else if (!Number.isInteger(v) || (v as number) < min || (v as number) > 525_600) add(step.id, field, "INVALID_VALUE");
  };
  const recipients = (step: WfStep) => {
    const r = step.config.recipients as { type: string; id?: string }[] | undefined;
    if (!Array.isArray(r) || !r.length) add(step.id, "recipients", "WF_NO_RECIPIENT");
    else if (r.some((x) => !x || !(x.type === "user" || x.type === "role" ? /^[0-9a-f-]{36}$/i.test(x.id ?? "") : (WF_RECIPIENTS as readonly string[]).includes(x.type)))) add(step.id, "recipients", "INVALID_VALUE");
    else if (r.some((x) => (x.type === "assignee" && !fields.has("assignee")) || (x.type === "queue" && d.object !== "ticket"))) add(step.id, "recipients", "INVALID_VALUE");
  };
  const visit = (steps: WfStep[], depth: number, incoming: Known) => {
    let facts = incoming, ended: string | null = null;
    if (depth > LIMITS.depth) { add(steps[0]?.id ?? "trigger", "steps", "WF_TOO_DEEP"); return; }
    for (const step of steps) {
      if (++count > LIMITS.steps) { if (count === LIMITS.steps + 1) add(step.id, "steps", "WF_TOO_MANY"); return; }
      if (!/^[a-z0-9_-]{1,40}$/i.test(step.id ?? "") || seen.has(step.id)) { add(String(step.id), "id", "INVALID_VALUE"); continue; }
      seen.add(step.id);
      if (ended) { add(step.id, "steps", "WF_UNREACHABLE"); ended = null; }
      if (step.name && step.name.length > 100) add(step.id, "name", "TOO_LONG");
      if (!WF_STEP_KINDS.includes(step.kind) || !step.config || typeof step.config !== "object") { add(step.id, "kind", "INVALID_VALUE"); continue; }
      if (step.kind !== "branch" && step.kind !== "approval" && (step.then?.length || step.else?.length)) add(step.id, "steps", "INVALID_VALUE");
      if (step.kind !== "branch" && step.kind !== "wait" && step.kind !== "end" && !WF_ACTIONS[step.kind].objects.includes(d.object)) add(step.id, "kind", "WF_ACTION_OBJECT");
      const customer = step.config.audience === "customer";
      switch (step.kind) {
        case "branch": {
          const before = issues.length;
          if (!step.when) add(step.id, "when", "REQUIRED"); else leaves += checkExpr(step.when, fields, (code, detail, level) => add(step.id, "when", code, detail, level));
          if (!step.then?.length && !step.else?.length) add(step.id, "steps", "WF_BRANCH_EMPTY");
          let yes: Known | null = facts, no: Known | null = facts;
          if (step.when && issues.length === before) {
            yes = impossibleRange(step.when) ? null : narrow(step.when, facts, fields);
            no = narrow(step.when, facts, fields, true);
            if (!yes) add(step.id, "then", "WF_DEAD_THEN", undefined, step.then?.length ? "error" : "warning");
            if (!no) add(step.id, "else", "WF_DEAD_ELSE", undefined, step.else?.length ? "error" : "warning");
          }
          visit(step.then ?? [], depth + 1, yes ?? new Map());
          visit(step.else ?? [], depth + 1, no ?? new Map());
          facts = incoming.size && !changes(step) ? facts : new Map();
          break;
        }
        case "wait":
          oneOf(step, "mode", ["duration", "field"]);
          if (step.config.mode === "duration") minutes(step, "minutes", 1);
          else if (step.config.mode === "field") {
            const field = fields.get(String(step.config.field ?? ""));
            if (!field || !["date", "datetime"].includes(field.type)) add(step.id, "field", "REQUIRED");
            minutes(step, "offset", -525_600);
          }
          facts = new Map();
          break;
        case "approval":
          ref(step, "policyId"); text(step, "title", 200, false);
          visit(step.then ?? [], depth + 1, new Map()); visit(step.else ?? [], depth + 1, new Map());
          if (!step.then?.length && !step.else?.length) add(step.id, "steps", "WF_APPROVAL_NO_EFFECT", undefined, "warning");
          facts = new Map();
          break;
        case "task": text(step, "title", 200, false); minutes(step, "dueMinutes", 0, false); oneOf(step, "assign", ["assignee", "user", "none"]); if (step.config.assign === "user") ref(step, "userId"); break;
        case "ticket": text(step, "title", 200, true); text(step, "description", 5000, true); oneOf(step, "type", TICKET_TYPES); oneOf(step, "impact", ["1", "2", "3"]); oneOf(step, "urgency", ["1", "2", "3"]); ref(step, "categoryId", false); ref(step, "queueId", false); ref(step, "userId", false); break;
        case "update": {
          const c = step.config;
          if (!["queueId", "userId", "impact", "urgency", "tagId", "status"].some((k) => c[k])) add(step.id, "config", "WF_NOTHING_TO_DO");
          ref(step, "queueId", false); ref(step, "userId", false); ref(step, "tagId", false); oneOf(step, "impact", ["1", "2", "3"], false); oneOf(step, "urgency", ["1", "2", "3"], false);
          // Lösen, Schließen, Genehmigen und Ablehnen bleiben Menschen vorbehalten
          oneOf(step, "status", ["in_progress", "waiting"], false);
          if (c.status === "waiting") oneOf(step, "waitReason", WAIT_REASONS);
          facts = new Map();
          break;
        }
        case "note": oneOf(step, "audience", ["staff", "customer"]); text(step, "text", 5000, customer); break;
        case "notify": text(step, "text", 200, false); recipients(step); break;
        case "email":
          oneOf(step, "audience", ["staff", "customer"]); text(step, "subject", 200, customer); text(step, "text", 5000, customer);
          if (!customer) recipients(step); else if (d.object !== "ticket") add(step.id, "audience", "WF_CUSTOMER_TICKET");
          break;
        case "webhook": {
          ref(step, "endpointId");
          const list = step.config.fields;
          if (!Array.isArray(list) || !list.length) add(step.id, "fields", "REQUIRED"); else for (const key of list) if (!fields.has(String(key))) add(step.id, "fields", "WF_FIELD_UNKNOWN", String(key));
          break;
        }
        case "end": ended = step.id; break;
      }
    }
  };
  visit(d.steps, 0, known);
  if (leaves > LIMITS.leaves) add("condition", "condition", "WF_TOO_MANY");
  return issues;
}
const changes = (step: WfStep) => [...walk([step])].some(({ step: s }) => s.kind === "wait" || s.kind === "approval" || s.kind === "update");
export const asIssues = (list: WfIssue[]): Issue[] => list.map((i) => ({ field: `${i.step}/${i.field}`, code: i.code }));

// ── Zeitplan ──
/** Nächster Kalendertag ab `from` (einschließlich), an dem der Zeitplan fällig ist */
export function nextScheduleDay(t: { every: string; day?: number }, from: string): string {
  let at = Date.parse(`${from}T00:00:00Z`);
  for (let i = 0; i < 62; i++, at += 24 * HOUR) {
    const d = new Date(at);
    if (t.every === "day" || (t.every === "week" && (d.getUTCDay() || 7) === t.day) || (t.every === "month" && d.getUTCDate() === t.day)) return d.toISOString().slice(0, 10);
  }
  throw new Error("Zeitplan ohne Termin");
}

/** Grenze gegen Schleifen: so viele Abläufe dürfen einander höchstens auslösen */
export const WF_MAX_DEPTH = 5;
/** So oft läuft derselbe Ablauf am selben Datensatz höchstens je Stunde */
export const WF_MAX_PER_HOUR = 20;

// ── Mitgelieferte Vorlagen: Startpunkte, die vor dem Veröffentlichen zu prüfen sind ──
export interface WfTemplate { key: string; name: Label; description: Label; definition: (texts: 0 | 1) => WfDefinition }
export const WF_TEMPLATES: readonly WfTemplate[] = [
  {
    key: "sla", name: ["SLA-Eskalation", "SLA escalation"],
    description: ["Wartet bis eine Stunde vor der nächsten Frist und meldet das Ticket, wenn es noch offen ist.", "Waits until one hour before the next due time and reports the ticket if it is still open."],
    definition: (l) => ({
      object: "ticket", trigger: { kind: "event", event: "ticket.created" }, condition: { all: [{ field: "dueAt", op: "filled" }, { field: "priority", op: "in", value: ["1", "2"] }] },
      steps: [{ id: "s1", kind: "wait", config: { mode: "field", field: "dueAt", offset: -60 } }, {
        id: "s2", kind: "branch", config: {}, when: { all: [{ field: "status", op: "in", value: ["new", "in_progress"] }] },
        then: [{ id: "s3", kind: "notify", config: { text: l ? "Due soon: {{number}} {{title}}" : "Frist läuft ab: {{number}} {{title}}", recipients: [{ type: "assignee" }, { type: "manager" }] } }], else: [],
      }],
    }),
  },
  {
    key: "purchase", name: ["Beschaffungsgrenze", "Purchasing limit"],
    description: ["Holt für hohe Eingangsrechnungen eine zusätzliche Genehmigung ein und erinnert danach an die Freigabe am Beleg. Die Sperren im Einkauf bleiben unverändert.", "Requests an extra approval for high supplier invoices and then reminds to release them on the document. Purchasing locks stay as they are."],
    definition: (l) => ({
      object: "supplier_invoice", trigger: { kind: "event", event: "supplier_invoice.created" }, condition: { all: [{ field: "amount", op: "ge", value: "1000" }] },
      steps: [{
        id: "s1", kind: "approval", config: { policyId: "", title: l ? "Supplier invoice {{number}} over {{amount}}" : "Eingangsrechnung {{number}} über {{amount}}" },
        then: [{ id: "s2", kind: "notify", config: { text: l ? "Approved, please release: {{number}}" : "Genehmigt, bitte freigeben: {{number}}", recipients: [{ type: "creator" }] } }],
        else: [{ id: "s3", kind: "notify", config: { text: l ? "Not approved: {{number}}" : "Nicht genehmigt: {{number}}", recipients: [{ type: "creator" }] } }],
      }],
    }),
  },
  {
    key: "followup", name: ["Automatische Folgeaufgabe", "Automatic follow-up"],
    description: ["Legt nach dem Lösen eines Tickets der Priorität Kritisch eine Aufgabe zur Nachbereitung an.", "Creates a follow-up task after a critical ticket has been resolved."],
    definition: (l) => ({
      object: "ticket", trigger: { kind: "event", event: "ticket.status" }, condition: { all: [{ field: "status", op: "in", value: ["resolved"] }, { field: "priority", op: "in", value: ["1"] }] },
      steps: [{ id: "s1", kind: "task", config: { title: l ? "Review the cause and update documentation" : "Ursache nachbereiten und Dokumentation ergänzen", dueMinutes: 2880, assign: "assignee" } }],
    }),
  },
  {
    key: "contract", name: ["Erinnerung vor Vertragsende", "Reminder before contract end"],
    description: ["Prüft jeden Morgen aktive Verträge und erinnert 30 Tage vor dem letzten Kündigungstag, einmal je Termin.", "Checks active contracts every morning and reminds 30 days before the last notice date, once per date."],
    definition: (l) => ({
      object: "contract", trigger: { kind: "schedule", every: "day", time: "07:17", repeat: "once" }, condition: { all: [{ field: "status", op: "in", value: ["active"] }, { field: "noticeBy", op: "within", value: "30" }] },
      steps: [{ id: "s1", kind: "notify", config: { text: l ? "Notice possible until {{noticeBy}}: {{title}}" : "Kündigung möglich bis {{noticeBy}}: {{title}}", recipients: [{ type: "assignee" }] } }],
    }),
  },
];
