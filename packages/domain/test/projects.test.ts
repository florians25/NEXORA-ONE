import { describe, expect, test } from "vitest";
import { budgetFigures, loadPercent, planProject, projectNoteRequired, projectTransitions, riskLevel, rollupProgress, shiftDay, spreadEffort, type PlanDependency } from "../src/index.ts";

const week = (day: string) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const fs = (from: string, to: string, lag = 0): PlanDependency => ({ from, to, type: "FS", lag });
const show = (plan: ReturnType<typeof planProject>) => Object.fromEntries([...plan.tasks].map(([id, t]) => [id, `${t.start}..${t.end} ${t.slack}${t.critical ? "!" : ""}`]));

describe("Terminplan", () => {
  // 2026-01-05 ist ein Montag
  test("Ende-Anfang über das Wochenende, Puffer und kritischer Pfad", () => {
    const plan = planProject([{ id: "a", duration: 3 }, { id: "b", duration: 4 }, { id: "c", duration: 1 }, { id: "m", duration: 0 }], [fs("a", "b"), fs("a", "c"), fs("b", "m"), fs("c", "m")], "2026-01-05", week);
    expect(show(plan)).toEqual({ a: "2026-01-05..2026-01-07 0!", b: "2026-01-08..2026-01-13 0!", c: "2026-01-08..2026-01-08 3", m: "2026-01-13..2026-01-13 0!" });
    expect(plan.end).toBe("2026-01-13");
  });
  test("Anfang-Anfang, Ende-Ende und Anfang-Ende mit Abstand", () => {
    const at = (type: PlanDependency["type"], lag: number) => show(planProject([{ id: "a", duration: 5 }, { id: "b", duration: 2 }], [{ from: "a", to: "b", type, lag }], "2026-01-05", week)).b;
    expect(at("SS", 1)).toBe("2026-01-06..2026-01-07 2");
    expect(at("FF", 0)).toBe("2026-01-08..2026-01-09 0!");
    expect(at("SF", 3)).toBe("2026-01-06..2026-01-07 2");
    expect(at("FS", -2)).toBe("2026-01-08..2026-01-09 0!");
  });
  test("Feiertage, frühester Beginn und Projektstart am Wochenende", () => {
    const plan = planProject([{ id: "a", duration: 2 }, { id: "b", duration: 1, notBefore: "2026-01-10" }, { id: "m", duration: 0 }], [fs("a", "b")], "2026-01-03", (d) => week(d) && d !== "2026-01-06");
    expect(show(plan)).toEqual({ a: "2026-01-05..2026-01-07 2", b: "2026-01-12..2026-01-12 0!", m: "2026-01-05..2026-01-05 5" });
  });
  test("abgeschlossene Aufgaben bleiben stehen und schieben Nachfolger", () => {
    const plan = planProject([{ id: "a", duration: 1, fixed: { start: "2026-01-05", end: "2026-01-09" } }, { id: "b", duration: 1 }], [fs("a", "b")], "2026-01-05", week);
    expect(show(plan)).toEqual({ a: "2026-01-05..2026-01-09 0", b: "2026-01-12..2026-01-12 0!" });
  });
  test("Kreise werden gemeldet, ein leerer Plan hat kein Ende", () => {
    expect(planProject([{ id: "a", duration: 1 }, { id: "b", duration: 1 }, { id: "c", duration: 1 }], [fs("a", "b"), fs("b", "a")], "2026-01-05", week).cycle).toEqual(["a", "b"]);
    expect(planProject([], [], "2026-01-05", week)).toEqual({ tasks: new Map(), end: null, cycle: [] });
    expect(() => planProject([{ id: "a", duration: 1 }], [], "2026-01-05", () => false)).toThrow(RangeError);
  });
});

test("Statuswechsel und Begründungspflicht", () => {
  expect(projectTransitions("draft")).toEqual(["active", "cancelled"]);
  expect(projectTransitions("cancelled")).toEqual([]);
  expect(projectNoteRequired("completed", "active")).toBe(true);
  expect(projectNoteRequired("draft", "active")).toBe(false);
});

test("Fortschritt: nach Aufwand, sonst nach Anzahl, verworfene zählen nicht", () => {
  expect(rollupProgress([{ progress: 0, effort: 300, status: "done" }, { progress: 50, effort: 100, status: "in_progress" }, { progress: 0, effort: 900, status: "cancelled" }])).toBe(87);
  expect(rollupProgress([{ progress: 0, effort: 0, status: "done" }, { progress: 0, effort: 0, status: "open" }])).toBe(50);
  expect(rollupProgress([])).toBe(0);
});

describe("Budget", () => {
  const plan = { labour: "1000.00", material: "500.00", external: "0", revenue: "3000.00" };
  test("Prognose aus Ist, Restaufwand und Bestellungen", () => {
    expect(budgetFigures({ plan, actual: { labour: "400.00", material: "100.00", external: "0" }, committed: { material: "50.00", external: "0" }, remainingMinutes: 480, rate: "50.00" }, 80))
      .toEqual({ plan: "1500.00", actual: "500.00", committed: "50.00", forecast: "1300.00", variance: "200.00", usedPercent: "36.7", state: "ok" });
  });
  test("Warnschwelle, Überschreitung und fehlender Plan", () => {
    const none = { material: "0", external: "0" };
    expect(budgetFigures({ plan, actual: { labour: "700", material: "500", external: "0" }, committed: none, remainingMinutes: 0, rate: "50" }, 80)).toMatchObject({ usedPercent: "80.0", state: "warn" });
    expect(budgetFigures({ plan, actual: { labour: "900", material: "0", external: "0" }, committed: none, remainingMinutes: 600, rate: "50" }, 80)).toMatchObject({ forecast: "1900.00", state: "over" });
    expect(budgetFigures({ plan: { labour: "0", material: "0", external: "0", revenue: "0" }, actual: { labour: "1", material: "0", external: "0" }, committed: none, remainingMinutes: 0, rate: "0" }, 80)).toMatchObject({ usedPercent: null, state: "unplanned" });
  });
});

test("Risikostufe", () => expect([5, 6, 14, 15].map(riskLevel)).toEqual(["low", "medium", "medium", "high"]));

test("Auslastung: Restaufwand verteilt sich ab heute, Überfälliges liegt auf dem nächsten Arbeitstag", () => {
  expect([...spreadEffort(100, "2026-01-08", "2026-01-12", "2026-01-01", week)]).toEqual([["2026-01-08", 34], ["2026-01-09", 33], ["2026-01-12", 33]]);
  expect([...spreadEffort(60, "2026-01-05", "2026-01-06", "2026-01-10", week)]).toEqual([["2026-01-12", 60]]);
  expect(spreadEffort(0, "2026-01-05", "2026-01-06", "2026-01-01", week).size).toBe(0);
  expect([loadPercent(600, 480), loadPercent(0, 0), loadPercent(10, 0)]).toEqual([125, 0, null]);
});

test("Kopieren verschiebt Termine", () => {
  expect(shiftDay("2026-03-31", "2026-01-01", "2027-01-01")).toBe("2027-03-31");
  expect(shiftDay(null, "2026-01-01", "2027-01-01")).toBeNull();
});
