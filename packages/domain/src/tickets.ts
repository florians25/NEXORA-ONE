import type { Issue } from "./validation.ts";

export const TICKET_TYPES = ["incident", "request", "material"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export const TICKET_STATUSES = ["new", "approval", "in_progress", "waiting", "resolved", "closed", "rejected", "cancelled"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const WAIT_REASONS = ["customer", "supplier", "appointment"] as const;
/** Endzustände: keine Änderung und keine Nachricht mehr möglich. */
export const FINAL_STATUSES: readonly TicketStatus[] = ["closed", "rejected", "cancelled"];

const COMMON: Partial<Record<TicketStatus, TicketStatus[]>> = {
  new: ["in_progress", "waiting", "cancelled"],
  in_progress: ["waiting", "resolved", "cancelled"],
  waiting: ["in_progress", "resolved", "cancelled"],
  resolved: ["in_progress", "closed"],
};
const TRANSITIONS: Record<TicketType, Partial<Record<TicketStatus, TicketStatus[]>>> = {
  incident: COMMON,
  request: { ...COMMON, new: ["approval", ...COMMON.new!], approval: ["in_progress", "rejected", "cancelled"] },
  material: COMMON,
};

export interface TicketActor { external: boolean; permissions: ReadonlySet<string> }

/** Einzige Quelle für erlaubte Statuswechsel. Genehmigen und Ablehnen verlangen zusätzlich `ticket.approve`. */
export function allowedTransitions(type: TicketType, status: TicketStatus, actor: TicketActor): TicketStatus[] {
  const all = TRANSITIONS[type][status] ?? [];
  const decides = (to: TicketStatus) => status === "approval" && to !== "cancelled";
  if (!actor.external)
    return actor.permissions.has("ticket.write") ? all.filter((to) => !decides(to) || actor.permissions.has("ticket.approve")) : [];
  if (status === "approval") return actor.permissions.has("ticket.approve") ? all.filter(decides) : [];
  if (!actor.permissions.has("ticket.create")) return [];
  // Kunden bestätigen oder widersprechen einer Lösung und ziehen unbearbeitete Meldungen zurück
  return status === "resolved" ? all : status === "new" ? ["cancelled"] : [];
}

/** Priorität 1 (kritisch) bis 4 (niedrig) aus Auswirkung und Dringlichkeit, jeweils 1 (hoch) bis 3 (niedrig). */
export function priorityOf(impact: number, urgency: number): number {
  return Math.min(4, impact + urgency - 1);
}

export function validateTicket(t: Record<string, unknown>): Issue[] {
  const issues: Issue[] = [];
  if (!TICKET_TYPES.includes(t.Type as TicketType)) issues.push({ field: "Type", code: "INVALID_VALUE" });
  // Bei einer Materialanforderung sagen die Positionen, worum es geht
  for (const field of ["PartnerID", "Title", ...(t.Type === "material" ? [] : ["Description"])]) if (!t[field]) issues.push({ field, code: "REQUIRED" });
  for (const field of ["Impact", "Urgency"]) if (![1, 2, 3].includes(t[field] as number)) issues.push({ field, code: "INVALID_VALUE" });
  return issues;
}

/** Wie ein Ticket endete, für die Auswertung; der Kunde sieht nur die Lösung */
export const TICKET_OUTCOMES = ["fixed", "workaround", "advice", "no_fault", "third_party", "no_response"] as const;
export type TicketOutcome = (typeof TICKET_OUTCOMES)[number];
export interface StatusChange { status: TicketStatus; waitReason?: string | undefined; note?: string | undefined; resolution?: string | undefined }

export function validateStatusChange(from: TicketStatus, change: StatusChange): Issue[] {
  const missing = (field: string, needed: boolean, value?: string): Issue[] => (needed && !value?.trim() ? [{ field, code: "REQUIRED" }] : []);
  return [
    ...missing("waitReason", change.status === "waiting", change.waitReason),
    ...missing("resolution", change.status === "resolved", change.resolution),
    // Der jeweils anderen Seite wird immer ein Grund genannt
    ...missing("note", ["cancelled", "rejected"].includes(change.status) || (from === "resolved" && change.status === "in_progress"), change.note),
  ];
}
