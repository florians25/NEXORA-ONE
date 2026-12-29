import { expect, test } from "vitest";
import { cashSummary, cashTaxKey, reverseLine, spreadTax } from "../src/index.ts";

test("Steuerschlüssel der DSFinV-K; unbekannte Sätze werden nicht geraten", () => {
  expect([cashTaxKey("19.00", "standard"), cashTaxKey("7", "reduced"), cashTaxKey("0", "not_taxable"), cashTaxKey("0", "small_business"), cashTaxKey("0.00", "exempt")]).toEqual([1, 2, 5, 6, 6]);
  expect(() => cashTaxKey("16", "standard")).toThrow(/16/);
});
test("Verteilen: Entgelt und Steuer der Positionen ergeben auf den Cent die Summen der Rechnung", () => {
  const lines = [{ net: "3.33", group: "a" }, { net: "3.33", group: "a" }, { net: "3.34", group: "a" }, { net: "9.95", group: "b" }], parts = spreadTax(lines, [{ group: "a", base: "10.00", tax: "1.90" }, { group: "b", base: "9.95", tax: "0.70" }]);
  const cents = (key: "net" | "tax" | "gross", rows = parts) => rows.reduce((n, p) => n + Math.round(Number(p[key]) * 100), 0);
  expect([cents("net", parts.slice(0, 3)), cents("tax", parts.slice(0, 3)), cents("gross")]).toEqual([1000, 190, 1190 + 1065]);
  // Nachlass auf die ganze Rechnung und kostenlose Zugabe
  expect(spreadTax([{ net: "0.00", group: "a" }, { net: "10.00", group: "a" }], [{ group: "a", base: "9.00", tax: "1.71" }])).toEqual([{ net: "0.00", tax: "0.00", gross: "0.00" }, { net: "9.00", tax: "1.71", gross: "10.71" }]);
});
test("Kassentag: Storno hebt den Verkauf auf, Einlagen sind kein Umsatz", () => {
  const sale = { kind: "sale", businessCase: "Umsatz", name: "", quantity: "1", taxKey: 1, taxRate: "19.00", net: "10.00", tax: "1.90", gross: "11.90" }, back = reverseLine(sale);
  const s = cashSummary([sale, sale, back, { ...sale, businessCase: "Privateinlage", taxKey: 5, taxRate: "0", net: "50.00", tax: "0.00", gross: "50.00" }], [{ method: "cash", amount: "11.90" }, { method: "card", amount: "11.90" }, { method: "cash", amount: "-11.90" }, { method: "cash", amount: "50.00" }]);
  expect(s).toMatchObject({ revenue: "11.90", cash: "50.00", card: "11.90" });
});
