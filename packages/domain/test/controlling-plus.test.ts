import { describe, expect, it } from "vitest";
import { ctlAbc, ctlAccrued, ctlAllocate, ctlCells, ctlCostGaps, ctlFigures, ctlMonthShares, ctlRate, ctlRateHints, ctlResult, ctlResultSum, ctlSpread, ctlWeigh, ctlWeighCost, sumOf, type CtlRateInput, type CtlScenario } from "../src/index.ts";

const figures = (x: Partial<Record<"revenue" | "material" | "external" | "labour" | "overhead" | "labour_internal", string>>) => ctlFigures(Object.entries(x).map(([measure, amount]) => ({ measure: measure as "revenue", amount: amount!, minutes: 0 })), "service");

describe("Ergebnisrechnung", () => {
  it("führt vom Umsatz über DB I und DB II zu DB III", () => {
    const r = ctlResult(figures({ revenue: "1000.00", material: "200.00", external: "100.00", labour: "300.00", overhead: "150.00", labour_internal: "50.00" }), "25.00");
    expect(r).toEqual({ revenue: "1000.00", material: "200.00", external: "100.00", gross_profit: "700.00", labour: "300.00", contribution: "400.00", overhead: "150.00", labour_internal: "50.00", allocation: "25.00", result: "175.00" });
    expect(ctlResultSum([r, r]).result).toBe("350.00");
  });
  it("rechnet Anteil, Vergleich und Plan je Zelle und bewertet Kosten umgekehrt", () => {
    const cells = ctlCells(ctlResult(figures({ revenue: "1000.00", material: "250.00" })), ctlResult(figures({ revenue: "800.00", material: "200.00" })), ctlResult(figures({ revenue: "1250.00" })));
    expect(cells.material).toMatchObject({ share: "25.0", change: { difference: "50.00", percent: "25.0", good: false } });
    expect(cells.revenue).toMatchObject({ share: "100.0", change: { good: true }, planChange: { difference: "-250.00", percent: "-20.0", good: false } });
    expect(ctlCells(ctlResult(figures({ material: "10.00" })), null, null).material).toEqual({ value: "10.00", share: null, compared: null, change: null, plan: null, planChange: null });
  });
  it("verteilt Gemeinkosten centgenau und lässt Unverteilbares ohne Zuordnung", () => {
    const parts = ctlSpread("100.00", new Map([["a", "1"], ["b", "1"], ["c", "1"], ["d", "-5"]]));
    expect(sumOf([...parts.values()])).toBe("100.00");
    expect(parts.get("d")).toBe("0.00");
    expect(ctlSpread("40.00", new Map([["a", "0"], ["b", "-1"]]))).toEqual(new Map([["a", "0.00"], ["b", "0.00"], [null, "40.00"]]));
    expect(ctlSpread("0", new Map([["a", "1"]]))).toEqual(new Map([["a", "0.00"]]));
  });
});

describe("Umlage im Stufenleiterverfahren", () => {
  const primary = new Map<string | null, string>([["it", "1000.00"], ["office", "500.00"], ["sales", "200.00"], [null, "33.33"]]);
  it("gibt weiter, was ein Sender zuvor empfangen hat, und lässt die Summe gleich", () => {
    const r = ctlAllocate(primary, [
      { id: "1", sender: "it", percent: "100", receivers: [{ center: "office", weight: "1" }, { center: "sales", weight: "2" }] },
      { id: "2", sender: "office", percent: "50", receivers: [{ center: "sales", weight: "100" }] },
    ]);
    expect(r.lines).toEqual([
      { cycle: "1", sender: "it", receiver: "office", weight: "1", amount: "333.33" }, { cycle: "1", sender: "it", receiver: "sales", weight: "2", amount: "666.67" },
      { cycle: "2", sender: "office", receiver: "sales", weight: "100", amount: "416.67" },
    ]);
    expect(Object.fromEntries(r.after)).toEqual({ it: "0.00", office: "416.66", sales: "1283.34", null: "33.33" });
    expect(sumOf([...r.after.values()])).toBe(sumOf([...primary.values()]));
    expect(primary.get("it")).toBe("1000.00");
  });
  it("verteilt ohne Bezugsgröße nichts und meldet den Zyklus", () => {
    const r = ctlAllocate(primary, [{ id: "x", sender: "it", percent: "100", receivers: [{ center: "sales", weight: "0" }, { center: "office", weight: "-3" }] }]);
    expect(r).toMatchObject({ lines: [], empty: ["x"] });
    expect(r.after.get("it")).toBe("1000.00");
  });
  it("legt auch Gutschriften centgenau um", () => {
    const r = ctlAllocate(new Map([["a", "-10.00"]]), [{ id: "x", sender: "a", percent: "100", receivers: ["b", "c", "d"].map((center) => ({ center, weight: "1" })) }]);
    expect(sumOf(r.lines.map((l) => l.amount))).toBe("-10.00");
    expect(r.after.get("a")).toBe("0.00");
  });
});

describe("Prognose", () => {
  const s: CtlScenario = { billable: "90", contract: "100", backlog: "80", pipeline: "150", minProbability: 30 };
  it("gewichtet nach Herkunft, Chancen höchstens mit dem vollen Wert", () => {
    expect(ctlWeigh("booked", "100.00", s)).toBe("100.00");
    expect(ctlWeigh("billable", "100.00", s)).toBe("90.00");
    expect(ctlWeigh("project", "100.00", s)).toBe("80.00");
    expect(ctlWeigh("pipeline", "1000.00", s, 50)).toBe("750.00");
    expect(ctlWeigh("pipeline", "1000.00", s, 90)).toBe("1000.00");
    expect(ctlWeigh("pipeline", "1000.00", s, 29)).toBe("0.00");
  });
  it("teilt Leistungszeiträume taggenau auf Monate, ohne einen Cent zu verlieren", () => {
    expect(ctlAccrued("310.00", "2026-01-01", "2026-01-31", "2026-01-10")).toBe("100.00");
    const shares = ctlMonthShares("100.00", "2025-12-15", "2026-02-10", ["2025-12", "2026-01", "2026-02", "2026-03"]);
    expect(sumOf(shares)).toBe("100.00");
    expect(shares[3]).toBe("0.00");
    expect(ctlMonthShares("50.00", "2026-03-05", "2026-03-05", ["2026-02", "2026-03"])).toEqual(["0.00", "50.00"]);
  });
});

describe("Kostenprognose", () => {
  const none = ["0.00", "0.00", "0.00"], known = { material: ["50.00", "0.00", "120.00"], external: none, personnel: ["0.00", "300.00", "0.00"], overhead: none };
  it("füllt nur Lücken: Löhne über der gebuchten Zeit, Plan über Gebuchtem und Vereinbartem, Vergangenes nie", () => {
    const r = ctlCostGaps([false, true, true], known, ["1000.00", "1000.00", "1000.00"], { material: ["100.00", "100.00", "100.00"], external: none, personnel: ["1200.00", "1200.00", "900.00"], overhead: ["10.00", "10.00", "10.00"] });
    expect(r.wages).toEqual(["0.00", "700.00", "1000.00"]);
    expect(r.plan.personnel).toEqual(["0.00", "200.00", "0.00"]);
    expect(r.plan.material).toEqual(["0.00", "100.00", "0.00"]);
    expect(r.plan.overhead).toEqual(["0.00", "10.00", "10.00"]);
    expect(ctlCostGaps([true, true, true], known, none, null).plan.material).toEqual(none);
  });
  it("gewichtet Vertrags- und Auftragskosten wie ihren Umsatz, Bestelltes voll", () => {
    const s: CtlScenario = { billable: "50", contract: "90", backlog: "80", pipeline: "100", minProbability: 0 };
    expect((["contract", "backlog", "purchase_order", "recurring", "plan"] as const).map((k) => ctlWeighCost(k, "100.00", s))).toEqual(["90.00", "80.00", "100.00", "100.00", "100.00"]);
  });
});

describe("ABC-Analyse", () => {
  it("ordnet nach dem Anteil vor der Zeile zu und zeigt die Konzentration", () => {
    const r = ctlAbc([["c", "100.00"], ["a", "700.00"], ["b", "150.00"], ["d", "50.00"], ["x", "-20.00"]].map(([id, amount]) => ({ id: id!, amount: amount! })), "80", "95");
    expect(r.rows.map((x) => [x.id, x.class, x.share, x.cumulated])).toEqual([["a", "A", "70.0", "70.0"], ["b", "A", "15.0", "85.0"], ["c", "B", "10.0", "95.0"], ["d", "C", "5.0", "100.0"], ["x", "C", null, null]]);
    expect(r).toMatchObject({ positive: "1000.00", total: "980.00", largest: "70.0", top5: "100.0" });
    expect(r.classes.map((x) => [x.class, x.count, x.amount])).toEqual([["A", 2, "850.00"], ["B", 1, "100.00"], ["C", 2, "30.00"]]);
  });
  it("kommt ohne positive Beträge aus", () => {
    expect(ctlAbc([{ id: "a", amount: "-1.00" }], "80", "95")).toMatchObject({ largest: null, top5: null, rows: [{ class: "C" }] });
    expect(ctlAbc([], "80", "95").rows).toEqual([]);
  });
});

describe("Stundensatz", () => {
  const x: CtlRateInput = { salary: "48000", social: "22", workdays: "260", vacation: "28", sick: "8", holidays: "10", hoursPerDay: "8", productive: "75", overhead: "35", profit: "12" };
  it("rechnet jeden Schritt aus den gerundeten Vorwerten nach", () => {
    const r = ctlRate(x);
    if ("issues" in r) throw new Error("unerwartet");
    // 58.560 / (214 × 8 × 75 %) = 45,61; + 35 % = 61,57; + 12 % = 68,96
    expect(Object.fromEntries(r.steps.map((s) => [s.key, s.value]))).toEqual({ salary: "48000.00", social: "10560.00", yearly: "58560.00", workdays: "260.00", absence: "-46.00", presence: "214.00", hours: "1712.00", productive: "1284.00", labour: "45.61", overhead: "15.96", cost: "61.57", profit: "7.39", sales: "68.96" });
    expect(r).toMatchObject({ labour: "45.61", cost: "61.57", sales: "68.96", marginPercent: "10.7" });
  });
  it("weist auf Mindestlohn und tägliche Arbeitszeit hin", () => {
    const at = (salary: string, day: string, hoursPerDay = "8") => ctlRateHints({ salary, workdays: "260", hoursPerDay }, day);
    expect(at("30000", "2027-01-01")).toEqual([{ code: "MINIMUM_WAGE", hourly: "14.42", minimum: "14.60", validFrom: "2027-01-01" }]);
    expect(at("30000", "2026-12-31")).toEqual([]);
    expect(at("31000", "2027-01-01")).toEqual([]);
    expect(at("60000", "2027-01-01", "8.5")).toEqual([{ code: "WORKING_TIME" }]);
  });
  it("nennt unmögliche Angaben je Feld", () => {
    const fields = (more: Partial<CtlRateInput>) => { const r = ctlRate({ ...x, ...more }); return "issues" in r ? r.issues.map((i) => i.field) : []; };
    expect(fields({ salary: "0" })).toEqual(["salary"]);
    expect(fields({ vacation: "260" })).toEqual(["workdays"]);
    expect(fields({ productive: "101", hoursPerDay: "25" })).toEqual(["hoursPerDay", "productive"]);
    expect(fields({ profit: "-1" })).toEqual(["profit"]);
  });
});
