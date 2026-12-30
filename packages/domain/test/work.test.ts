import { describe, expect, test } from "vitest";
import { ORDER_STATUSES, REPAIR_STATUSES, ticketAfterWork, type WorkFacts, type WorkStage, workStage } from "../src/index.ts";

const all = { progress: true, waiting: true, resolve: true };
const step = (status: string, from: WorkStage | null, to: WorkStage, others: WorkStage[] = [], more: Partial<{ waitReason: string; success: boolean }> = {}, rules = all) => {
  const facts: WorkFacts = { ticket: { status, waitReason: more.waitReason ?? null }, from, to, work: [to, ...others].map((stage, i) => ({ stage, success: i > 0 || more.success !== false })) };
  return ticketAfterWork(facts, rules);
};
describe("Ticket folgt der Arbeit", () => {
  test("jeder Status hat eine Bedeutung", () => {
    for (const s of REPAIR_STATUSES) expect(workStage("repair", s)).toBeTruthy();
    for (const s of ORDER_STATUSES) expect(workStage("service_order", s)).toBeTruthy();
  });
  test("Beginn setzt ein neues oder wartendes Ticket in Bearbeitung", () => {
    expect(step("new", "planned", "active")).toEqual({ status: "in_progress" });
    expect(step("waiting", "planned", "active", [], { waitReason: "appointment" })).toEqual({ status: "in_progress" });
    expect(step("in_progress", "planned", "active")).toBeNull();
  });
  test("wartet nur, wenn keine andere Arbeit läuft", () => {
    expect(step("in_progress", "active", "supplier")).toEqual({ status: "waiting", waitReason: "supplier" });
    expect(step("in_progress", "active", "customer", ["active"])).toBeNull();
    expect(step("waiting", "supplier", "customer", [], { waitReason: "supplier" })).toEqual({ status: "waiting", waitReason: "customer" });
    expect(step("waiting", "customer", "supplier", [], { waitReason: "supplier" })).toBeNull();
  });
  test("gelöst erst mit der letzten Arbeit und nur mit Erfolg", () => {
    expect(step("waiting", "customer", "done", [], { waitReason: "customer" })).toEqual({ status: "resolved" });
    expect(step("in_progress", "active", "done", ["planned"])).toBeNull();
    expect(step("in_progress", "active", "done", ["done", "dropped"])).toEqual({ status: "resolved" });
    expect(step("waiting", "customer", "done", [], { waitReason: "customer", success: false })).toEqual({ status: "in_progress" });
    expect(step("in_progress", "active", "dropped")).toBeNull();
  });
  test("Entscheidungen des Service Desks bleiben stehen", () => {
    expect(step("resolved", "supplier", "active")).toBeNull();
    expect(step("closed", "planned", "active")).toBeNull();
    expect(step("waiting", "active", "active", [], { waitReason: "customer" })).toBeNull();
    expect(step("waiting", "active", "dropped", [], { waitReason: "supplier" })).toBeNull();
    expect(step("resolved", "done", "active")).toEqual({ status: "reopen" });
  });
  test("jede Regel lässt sich abschalten", () => {
    const off = { progress: false, waiting: false, resolve: false };
    for (const [status, from, to] of [["new", "planned", "active"], ["in_progress", "active", "supplier"], ["in_progress", "active", "done"], ["resolved", "done", "active"]] as const) expect(step(status, from, to, [], {}, off)).toBeNull();
    expect(step("in_progress", "active", "done", [], {}, { ...all, resolve: false })).toBeNull();
  });
});
