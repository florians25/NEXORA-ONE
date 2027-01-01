import { expect, test } from "vitest";
import { cashSummary, cashTaxKey, changePieces, countedCash, reverseLine, spreadTax, tenderSuggestions, voucherExpiry } from "../src/index.ts";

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

test("Anzahlung und Ware im selben Steuersatz behalten ihr Vorzeichen, auch wenn sich alles aufhebt", () => {
  const group = "S|19.00", lines = [{ net: "200.00", group }, { net: "-84.03", group }];
  expect(spreadTax(lines, [{ group, base: "115.97", tax: "22.03", rate: "19.00" }])).toEqual([{ net: "200.00", tax: "38.00", gross: "238.00" }, { net: "-84.03", tax: "-15.97", gross: "-100.00" }]);
  expect(spreadTax([lines[0]!, { net: "-200.00", group }], [{ group, base: "0.00", tax: "0.00", rate: "19.00" }]).map((l) => l.gross)).toEqual(["238.00", "-238.00"]);
});
test("Rückgeld, Vorschläge und Zählprotokoll", () => {
  expect(changePieces("48.10").map((x) => [x.value, x.count])).toEqual([[2000, 2], [500, 1], [200, 1], [100, 1], [10, 1]]);
  expect(tenderSuggestions("51.90")).toEqual(["51.90", "55.00", "60.00", "100.00", "200.00"]);
  expect(tenderSuggestions("20")).toEqual(["20.00", "50.00", "100.00", "200.00"]);
  expect(countedCash({ 5000: 2, 50: 3, 1: 7 })).toBe("101.57");
  expect(voucherExpiry("2027-03-04")).toBe("2030-12-31");
});
