import type { OrderStatus } from "./orders.ts";
import type { RepairStatus } from "./repair.ts";
import type { WAIT_REASONS } from "./tickets.ts";

// Das Ticket ist das Anliegen des Kunden, Reparatur und Serviceauftrag sind die Arbeit daran.
// Hier steht als einzige Quelle, was ein Schritt der Arbeit für das Ticket bedeutet.

type WaitReason = (typeof WAIT_REASONS)[number];
/** Wie weit eine Arbeit ist: geplant, läuft, wartet (worauf), fertig oder entfallen */
export type WorkStage = "planned" | "active" | WaitReason | "done" | "dropped";
const REPAIR: Record<RepairStatus, WorkStage> = {
  registered: "planned", received: "planned", diagnosis: "active", waiting_approval: "customer", parts: "supplier", in_repair: "active", external: "supplier", quality: "active",
  // Fertig ist die Arbeit für den Kunden erst mit der Rückgabe; bis dahin wartet das Ticket auf ihn
  ready: "customer", handed_over: "done", closed: "done", cancelled: "dropped",
};
const ORDER: Record<OrderStatus, WorkStage> = { new: "planned", scheduled: "planned", in_progress: "active", on_hold: "appointment", completed: "done", closed: "done", cancelled: "dropped" };
export const workStage = (kind: "repair" | "service_order", status: string): WorkStage => (kind === "repair" ? REPAIR[status as RepairStatus] : ORDER[status as OrderStatus]);
export const workOpen = (stage: WorkStage) => stage !== "done" && stage !== "dropped";
const waits = (stage: WorkStage | null): stage is WaitReason => stage === "customer" || stage === "supplier" || stage === "appointment";

export interface WorkRules { progress: boolean; waiting: boolean; resolve: boolean }
export interface WorkFacts {
  ticket: { status: string; waitReason: string | null };
  /** Schritt der Arbeit, der gerade geschah; `from` ist null, wenn sie eben erst zugeordnet wurde */
  from: WorkStage | null; to: WorkStage;
  /** Alle Arbeiten am Ticket nach dem Schritt; `success`: mit dem gewünschten Ergebnis beendet */
  work: { stage: WorkStage; success: boolean }[];
}
export type TicketStep = { status: "in_progress" } | { status: "waiting"; waitReason: WaitReason } | { status: "resolved" } | { status: "reopen" };

/** Folge für das Ticket oder null, wenn es bleibt, wie es ist. Nur ein Schritt der Arbeit bewegt das Ticket, damit Entscheidungen des Service Desks stehen bleiben. */
export function ticketAfterWork({ ticket, from, to, work }: WorkFacts, rules: WorkRules): TicketStep | null {
  if (ticket.status === "resolved") return from === "done" && to === "active" && rules.progress ? { status: "reopen" } : null;
  if (!["new", "in_progress", "waiting"].includes(ticket.status) || (from === to && ticket.status !== "new")) return null;
  const open = work.filter((w) => workOpen(w.stage)), waiting = ticket.status === "waiting";
  const go = (rules.progress || waiting) && ticket.status !== "in_progress" ? { status: "in_progress" as const } : null;
  if (open.some((w) => w.stage === "active")) return rules.progress || rules.waiting ? go : null;
  const reason = waits(to) ? to : open.map((w) => w.stage).find(waits);
  if (reason) return rules.waiting && !(waiting && ticket.waitReason === reason) ? { status: "waiting", waitReason: reason } : null;
  if (!open.length && to === "done" && rules.resolve && work.every((w) => w.stage === "dropped" || w.success)) return { status: "resolved" };
  // Worauf die Arbeit wartete, ist vorbei: Das Ticket ist wieder am Service Desk
  return waiting && waits(from) && from === ticket.waitReason && (rules.progress || rules.waiting) ? go : null;
}
