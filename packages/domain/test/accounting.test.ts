import { describe, expect, test } from "vitest";
import {
  ACCOUNT_SUGGESTIONS, ACCOUNT_TEMPLATES, add, addMonths, balanceReport, depreciatedUntil, depreciationPlan, expandTax, groupsFor, nextPosting, resultReport, splitGross, suggestionClashes, templateGroup, type AccountSum,
} from "../src/index.ts";

describe("Steuerschlüssel", () => {
  test("Netto und Steuer ergeben immer genau den Bruttobetrag", () => {
    expect(splitGross("119.00", "input_19")).toEqual({ net: "100.00", tax: "19.00", role: "input_19" });
    expect(splitGross("10.70", "output_7")).toEqual({ net: "10.00", tax: "0.70", role: "tax_7" });
    for (let cents = 1; cents < 400; cents++) { const gross = (cents / 100).toFixed(2), x = splitGross(gross, "input_19"); expect(add(x.net, x.tax)).toBe(gross); }
  });
  test("Zeilen behalten Seite, Partner und Kostenstelle; die Steuerzeile trägt keine", () => {
    const [cost, tax, bank] = expandTax([{ accountId: "a", debit: "119.00", credit: "0", costCenterId: "k", taxKey: "input_19" }, { accountId: "b", debit: "0", credit: "119.00" }]);
    expect(cost).toMatchObject({ accountId: "a", debit: "100.00", costCenterId: "k", role: "" });
    expect(tax).toMatchObject({ role: "input_19", debit: "19.00", credit: "0.00", costCenterId: null });
    expect(tax!.accountId).toBeUndefined();
    expect(bank).toMatchObject({ accountId: "b", credit: "119.00", role: "" });
  });
});

describe("Kontenvorschläge", () => {
  test("Nummern sind je Kontenrahmen eindeutig, jede Zeile passt zur Kontenart", () => {
    expect([suggestionClashes("SKR03"), suggestionClashes("SKR04")]).toEqual([[], []]);
    for (const s of ACCOUNT_SUGGESTIONS) expect([s.name, groupsFor(s.type)]).toEqual([s.name, expect.arrayContaining([s.group])]);
    for (const t of ACCOUNT_TEMPLATES) expect([t.role, groupsFor(t.type)]).toEqual([t.role, expect.arrayContaining([templateGroup(t)])]);
  });
});

describe("Abschreibung", () => {
  const notebook = { inServiceOn: "2026-07-15", cost: "1000.00", residual: "1.00", method: "linear", months: 36 } as const;
  test("Linear monatsgenau ab dem Monat der Inbetriebnahme; der Erinnerungswert bleibt stehen", () => {
    expect(depreciationPlan(notebook).map((y) => [y.year, y.months, y.amount, y.closing])).toEqual([["2026", 6, "166.50", "833.50"], ["2027", 12, "333.00", "500.50"], ["2028", 12, "333.00", "167.50"], ["2029", 6, "166.50", "1.00"]]);
    expect([depreciatedUntil(notebook, "2026-06-01"), depreciatedUntil(notebook, "2026-07-01"), depreciatedUntil(notebook, "2040-01-01")]).toEqual(["0.00", "27.75", "999.00"]);
  });
  test("Krumme Beträge: Monatswerte ergeben zusammen genau die Kosten", () => {
    const a = { ...notebook, cost: "999.99", residual: "0", months: 37 };
    let sum = "0.00", before = "0.00";
    for (let i = 0; i < 37; i++) { const now = depreciatedUntil(a, addMonths("2026-07-01", i)); sum = add(sum, add(now, before === "0.00" ? "0" : `-${before}`)); before = now; }
    expect(sum).toBe("999.99");
    expect(depreciationPlan(a).at(-1)!.closing).toBe("0.00");
  });
  test("Sofort und ohne Abschreibung", () => {
    expect(depreciationPlan({ ...notebook, method: "immediate", months: 0, residual: "0" })).toEqual([{ year: "2026", months: 1, opening: "1000.00", amount: "1000.00", closing: "0.00" }]);
    expect(depreciationPlan({ ...notebook, method: "none", months: 0 })).toEqual([]);
  });
});

describe("Auswertungen", () => {
  const a = (number: string, type: AccountSum["type"], reportGroup: string, ...values: string[]): AccountSum => ({ id: number, number, name: number, type, reportGroup, values });
  const accounts = [a("8400", "revenue", "revenue", "-1000.00"), a("3400", "expense", "material", "300.00"), a("4210", "expense", "rooms", "200.00"), a("4999", "expense", "unbekannt", "50.00"), a("1200", "asset", "cash", "540.50"), a("1600", "liability", "payables", "-90.50")];
  test("Zwischensummen laufen durch; unbekannte Zeilen fallen auf die Vorgabe der Kontenart", () => {
    const rows = Object.fromEntries(resultReport(accounts, 1).map((r) => [r.key, r.values[0]]));
    expect(rows).toMatchObject({ revenue: "1000.00", output: "1000.00", material: "-300.00", gross_profit: "700.00", rooms: "-200.00", other_cost: "-50.00", operating: "450.00", result: "450.00" });
  });
  test("Beide Seiten der Vermögensübersicht gehen mit dem laufenden Ergebnis auf", () => {
    const b = balanceReport(accounts, 1);
    expect([b.assetTotal, b.liabilityTotal]).toEqual([["540.50"], ["540.50"]]);
    expect(b.liabilities.map((r) => r.key)).toEqual(["payables", "current_result"]);
  });
});

test("Wiederkehrende Termine: Der 31. bleibt nach dem Februar erhalten, die Reihe endet", () => {
  const t = { startOn: "2026-01-31", intervalMonths: 1, endsOn: "2026-04-30" };
  expect([0, 1, 2, 3, 4].map((runs) => nextPosting({ ...t, runs }))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", null]);
});
