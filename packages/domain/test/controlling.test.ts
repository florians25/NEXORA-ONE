import { describe, expect, test } from "vitest";
import { cashWeeks, ctlChange, ctlCompareRange, ctlFigures, ctlRange, ctlReportNeeds, monthsOf, mrrMovement, parseCtlReport } from "../src/index.ts";

describe("Kennzahlen", () => {
  const sums = [{ measure: "revenue", amount: "1000.10", minutes: 0 }, { measure: "advance", amount: "200.00", minutes: 0 }, { measure: "material", amount: "300.05", minutes: 0 }, { measure: "external", amount: "100.00", minutes: 0 }, { measure: "labour", amount: "250.05", minutes: 330 }, { measure: "labour_internal", amount: "52.00", minutes: 60 }] as const;
  test("eine Definition; Anzahlungen zählen nur nach Belegdatum", () => {
    expect(ctlFigures(sums, "service")).toMatchObject({ revenue: "1000.10", advance: "0.00", gross_profit: "600.05", contribution: "350.00", contribution_percent: "35.0", overhead: "0.00", hours: "330", hours_internal: "60" });
    expect(ctlFigures(sums, "booking")).toMatchObject({ revenue: "1200.10", advance: "200.00", contribution: "550.00" });
    expect(ctlFigures([], "service")).toMatchObject({ revenue: "0.00", contribution_percent: null });
  });
  test("Veränderung: keine Prozentangabe ohne sinnvolle Basis, steigende Kosten sind ungünstig", () => {
    expect(ctlChange("revenue", "120.00", "100.00")).toEqual({ difference: "20.00", percent: "20.0", good: true });
    expect(ctlChange("material", "120.00", "100.00")).toMatchObject({ good: false });
    expect(ctlChange("contribution", "50.00", "-10.00")).toEqual({ difference: "60.00", percent: null, good: true });
    expect(ctlChange("contribution_percent", null, "3.0")).toBeNull();
    expect(ctlChange("hours", "90", "60")).toEqual({ difference: "30", percent: "50.0", good: null });
  });
});
test("Zeiträume und Vergleich über Schaltjahr und ungleiche Monate", () => {
  expect(ctlRange("last_quarter", "2026-02-10")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
  expect(ctlRange("last_12", "2026-02-10")).toEqual({ from: "2025-03-01", to: "2026-02-28" });
  expect(ctlCompareRange({ from: "2024-03-01", to: "2024-03-31" }, "previous")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  expect(ctlCompareRange({ from: "2025-02-01", to: "2025-02-28" }, "year")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  expect(ctlCompareRange({ from: "2026-05-10", to: "2026-05-19" }, "previous")).toEqual({ from: "2026-04-30", to: "2026-05-09" });
  expect(monthsOf({ from: "2025-11-15", to: "2026-01-02" })).toEqual(["2025-11", "2025-12", "2026-01"]);
});
test("Wiederkehrender Umsatz: Anfang + Bewegungen = Ende", () => {
  const m = mrrMovement(new Map([["a", "100.00"], ["b", "50.00"], ["c", "30.00"]]), new Map([["a", "120.00"], ["b", "40.00"], ["d", "15.50"]]));
  expect(m).toEqual({ start: "180.00", new: "15.50", expansion: "20.00", contraction: "-10.00", churn: "-30.00", end: "175.50" });
});
test("Cashflow: Vergangenes fällt in die laufende Woche, Späteres als der Horizont bleibt außen vor", () => {
  const w = cashWeeks("100.00", [{ day: "2026-01-05", amount: "10.00", certainty: "firm" }, { day: "2026-02-04", amount: "-40.00", certainty: "planned" }, { day: "2026-02-09", amount: "5.55", certainty: "estimated" }, { day: "2026-03-30", amount: "999.00", certainty: "firm" }], "2026-02-04", 4);
  expect(w.map((x) => [x.week, x.balance])).toEqual([["2026-02-02", "70.00"], ["2026-02-09", "75.55"], ["2026-02-16", "75.55"], ["2026-02-23", "75.55"]]);
  expect(w[0]).toMatchObject({ incoming: { firm: "10.00" }, outgoing: { planned: "-40.00" } });
});
test("Berichtsdefinition: nur der Katalog, nichts Freies", () => {
  const good = { preset: "year", group: ["partner"], metrics: ["revenue"] };
  expect(parseCtlReport(good)).toMatchObject({ issues: [], report: { basis: "service", compare: "none", limit: 500 } });
  for (const bad of [{ ...good, group: ["partner_id; DROP TABLE invoice"] }, { ...good, metrics: ["rate"] }, { ...good, metrics: [] }, { ...good, sql: "SELECT 1" }, { ...good, filters: { partnerId: "1 OR 1=1" } }, { ...good, filters: { tenantId: "none" } }, { ...good, sort: "labour" }, { ...good, limit: 1e9 }, { group: ["month"], metrics: ["revenue"] }, { ...good, preset: "ever" }, null, []])
    expect(parseCtlReport(bad).issues.length, JSON.stringify(bad)).toBeGreaterThan(0);
  expect(ctlReportNeeds(parseCtlReport({ ...good, group: ["user"], metrics: ["hours"] }).report)).toEqual(["controlling.people"]);
  expect(ctlReportNeeds(parseCtlReport({ ...good, group: ["user"], metrics: ["contribution"] }).report)).toEqual(["controlling.people", "controlling.rates"]);
});
