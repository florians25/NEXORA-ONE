import { describe, expect, test } from "vitest";
import {
  add, discountedUnitPrice, estimateOverrun, findPrice, germanNumber, isGtin, netAfterDiscount, percentHandover, quoteCanBecome, salesOrderCanBecome, salesTotals, validateLead, validateOpportunity, validatePriceEntry, validateProduct,
  validateSalesHeader, validateSalesLine, weighted, type PriceEntry, type SalesLine,
} from "../src/index.ts";

const entry = (more: Partial<PriceEntry>): PriceEntry => ({ id: "a", source: "list", label: "Stammkunden", minQuantity: "0", unitPrice: null, discountPercent: null, validFrom: null, validTo: null, ...more });
const price = (entries: PriceEntry[], quantity = "1", more: { customerDiscount?: string; day?: string } = {}) => findPrice({ basePrice: "100", quantity, day: "2026-12-23", entries, ...more });

describe("Preisfindung", () => {
  test("ohne Einträge gilt der Grundpreis, mit Kundenrabatt", () => {
    expect(price([])).toMatchObject({ unitPrice: "100.0000", discountPercent: "0.00", net: "100.00", source: "base", customerDiscount: false });
    expect(price([], "3", { customerDiscount: "5" })).toMatchObject({ discountPercent: "5.00", net: "285.00", customerDiscount: true });
  });
  test("Vorrang: Kundenpreis, zugeordnete Liste, Standardliste, Grundpreis", () => {
    const all = [entry({ id: "d", source: "default_list", unitPrice: "95" }), entry({ id: "l", unitPrice: "90" }), entry({ id: "c", source: "customer", label: "", unitPrice: "92" })];
    expect(price(all)).toMatchObject({ source: "customer", unitPrice: "92.0000" });
    expect(price(all.slice(0, 2))).toMatchObject({ source: "list", unitPrice: "90.0000", label: "Stammkunden" });
    expect(price(all.slice(0, 1))).toMatchObject({ source: "default_list" });
    expect(price(all).steps.map((s) => [s.source, s.result])).toEqual([["customer", "applied"], ["list", "outranked"], ["default_list", "outranked"], ["base", "outranked"]]);
  });
  test("Staffel: genau ab der Menge; darunter die nächstniedrigere", () => {
    const tiers = [entry({ id: "1", unitPrice: "90", minQuantity: "1" }), entry({ id: "2", unitPrice: "80", minQuantity: "10" }), entry({ id: "3", unitPrice: "70", minQuantity: "50.5" })];
    expect(["9.999", "10", "50.499", "50.5"].map((q) => price(tiers, q).unitPrice)).toEqual(["90.0000", "80.0000", "80.0000", "70.0000"]);
    expect(price(tiers, "0.5")).toMatchObject({ source: "base" });
    expect(price(tiers, "10").steps[0]).toMatchObject({ minQuantity: "50.5", result: "quantity" });
  });
  test("Gültigkeit schließt beide Randtage ein, jüngere Vereinbarung gewinnt", () => {
    const e = [entry({ unitPrice: "50", validFrom: "2026-12-01", validTo: "2026-12-31" })];
    expect(["2026-11-30", "2026-12-01", "2026-12-31", "2027-01-01"].map((day) => price(e, "1", { day }).source)).toEqual(["base", "list", "list", "base"]);
    expect(price(e, "1", { day: "2026-11-30" }).steps[0]!.result).toBe("not_yet_valid");
    expect(price([...e, entry({ id: "b", unitPrice: "45", validFrom: "2026-12-10" })]).unitPrice).toBe("45.0000");
  });
  test("Rabatte stapeln sich nie", () => {
    const list = [entry({ discountPercent: "12.5" })];
    expect(price(list, "1", { customerDiscount: "5" })).toMatchObject({ unitPrice: "100.0000", discountPercent: "12.50", net: "87.50", customerDiscount: false, source: "list" });
    expect(price([entry({ source: "customer", unitPrice: "80" })], "1", { customerDiscount: "5" })).toMatchObject({ net: "80.00", customerDiscount: false });
    expect(price([entry({ unitPrice: "90" })], "1", { customerDiscount: "10" })).toMatchObject({ net: "81.00", customerDiscount: true });
  });
});

const line = (more: Partial<SalesLine> = {}): SalesLine => ({ kind: "item", quantity: "1", unitPrice: "100", discountPercent: "0", taxClass: "standard", unitCost: null, optional: false, selected: false, ...more });

describe("Summen", () => {
  test("Belegrabatt verteilt sich centgenau auf die Steuerklassen", () => {
    const t = salesTotals([line({ unitPrice: "33.33" }), line({ unitPrice: "66.67", taxClass: "reduced" }), line({ unitPrice: "0.01", taxClass: "exempt" })], "3", "2026-12-23");
    expect(t).toMatchObject({ subtotal: "100.01", discount: "3.00", net: "97.01" });
    expect(add("0", ...t.taxes.map((x) => x.net))).toBe("97.01");
    expect(t.taxes.map((x) => [x.taxClass, x.rate])).toEqual([["standard", "19"], ["reduced", "7"], ["exempt", "0"]]);
    expect(t.gross).toBe(add(t.net, t.tax));
  });
  test("optionale Positionen zählen erst nach Auswahl, Textzeilen nie", () => {
    const lines = [line(), line({ optional: true, unitPrice: "40" }), line({ optional: true, selected: true, unitPrice: "7" }), line({ kind: "text", unitPrice: "999" })];
    expect(salesTotals(lines, "0", "2026-12-23")).toMatchObject({ net: "107.00", optional: "40.00" });
  });
  test("Marge, auch ohne Umsatz und mit fehlenden Kosten", () => {
    expect(salesTotals([line({ quantity: "3", unitCost: "61.5" })], "10", "2026-12-23")).toMatchObject({ cost: "184.50", margin: "85.50", marginPercent: "31.7", withoutCost: 0 });
    expect(salesTotals([line({ unitPrice: "0", unitCost: "5" })], "0", "2026-12-23")).toMatchObject({ margin: "-5.00", marginPercent: null });
    expect(salesTotals([line()], "100", "2026-12-23")).toMatchObject({ net: "0.00", gross: "0.00", withoutCost: 1 });
    expect(salesTotals([line()], "10", "2026-12-23", true)).toMatchObject({ taxes: [], tax: "0.00", gross: salesTotals([line()], "10", "2026-12-23").net });
    expect(salesTotals([], "10", "2026-12-23")).toMatchObject({ net: "0.00", taxes: [] });
  });
  test("Position nach Belegrabatt", () => {
    expect(netAfterDiscount(line({ quantity: "3", unitPrice: "33.335", discountPercent: "10" }), "2.5")).toBe("87.75");
    expect(netAfterDiscount(line({ kind: "text" }), "2.5")).toBe("0.00");
  });
});

describe("Übergabe an den Fakturavorrat", () => {
  test("Teile nach Prozent ergeben zusammen den Gesamtbetrag und überschreiten 100 % nie", () => {
    const state = { net: "100.00", percent: "0", amount: "0" }, amounts: string[] = [];
    for (const percent of ["33.33", "33.33", "33.34"]) {
      const h = percentHandover(state, percent)!;
      amounts.push(h.amount);
      state.percent = add(state.percent, percent); state.amount = add(state.amount, h.amount);
    }
    expect(amounts).toEqual(["33.33", "33.33", "33.34"]);
    expect(percentHandover(state, "0.01")).toBeNull();
    expect(percentHandover({ net: "10.01", percent: "50", amount: "5.01" }, "50")).toEqual({ amount: "5.00", final: true });
    expect(percentHandover({ net: "10", percent: "0", amount: "0" }, "0")).toBeNull();
  });
  test("Belegrabatt im Einzelpreis", () => expect(discountedUnitPrice("119.9900", "7.5")).toBe("110.9908"));
});

test("Deutsche Zahlen behalten ganze Nullen", () => {
  expect(["30", "10.000", "1234567.5000", "-0.50", "100.00"].map((x) => germanNumber(x))).toEqual(["30", "10", "1.234.567,5", "-0,5", "100"]);
  expect([germanNumber("1190", 2), germanNumber("0.0000", 2), germanNumber("12.3450", 2)]).toEqual(["1.190,00", "0,00", "12,345"]);
});

test("Statuswechsel", () => {
  expect(quoteCanBecome("sent", "accepted")).toBe(true);
  expect(quoteCanBecome("accepted", "rejected")).toBe(false);
  expect(quoteCanBecome("expired", "accepted")).toBe(false);
  expect(quoteCanBecome("draft", "accepted")).toBe(false);
  expect(salesOrderCanBecome("completed", "open")).toBe(true);
  expect(salesOrderCanBecome("cancelled", "open")).toBe(false);
  expect(weighted("12500.00", 35)).toBe("4375.00");
});

test("Kostenvoranschlag: Warnung erst über der Schwelle, nach der Information erst bei erneutem Anstieg", () => {
  const at = (current: string, informed: string | null = null, accepted = "500.00") => estimateOverrun({ accepted, current, threshold: 15, informed });
  expect(at("480.00")).toEqual({ excess: "0.00", percent: "0", warn: false });
  expect(at("575.00")).toEqual({ excess: "75.00", percent: "15", warn: false });
  expect(at("575.01")).toEqual({ excess: "75.01", percent: "15", warn: true });
  // Kunde weiß von 620: ruhig bis 695
  expect(at("695.00", "620.00")).toEqual({ excess: "195.00", percent: "39", warn: false });
  expect(at("695.01", "620.00").warn).toBe(true);
  expect(at("0.01", null, "0.00")).toEqual({ excess: "0.01", percent: null, warn: true });
});

test("Prüfungen", () => {
  expect(isGtin("4006381333931")).toBe(true);
  expect(isGtin("4006381333932")).toBe(false);
  const product = { Name: "Server", Kind: "goods", Unit: "Stück", UnitCode: "C62", TaxClass: "standard", Tracking: "serial", Stocked: true, SalesPrice: "10", PurchasePrice: null };
  expect(validateProduct(product)).toEqual([]);
  expect(validateProduct({ ...product, Kind: "service", SalesPrice: "-1", Gtin: "123" }).map((i) => i.field)).toEqual(["SalesPrice", "Gtin", "Stocked"]);
  expect(validateProduct({ ...product, SalesPrice: "1.23456" }).map((i) => i.field)).toEqual(["SalesPrice"]);
  expect(validateProduct({ ...product, PlannedMinutes: 30, OriginCountry: "de", CustomsNumber: "1" }).map((i) => i.field)).toEqual(["PlannedMinutes", "OriginCountry", "CustomsNumber"]);
  expect(validateProduct({ ...product, Kind: "flat", Stocked: false, Tracking: "none", PlannedMinutes: 30, MaterialType: "spare" }).map((i) => i.field)).toEqual(["MaterialType"]);
  const e = { ProductID: "p", PriceListID: "l", MinQuantity: "1", UnitPrice: "5", ValidFrom: "2026-01-01", ValidTo: "2026-12-31" };
  expect(validatePriceEntry(e)).toEqual([]);
  expect(validatePriceEntry({ ...e, DiscountPercent: "5" })[0]!.code).toBe("PRICE_OR_DISCOUNT");
  expect(validatePriceEntry({ ...e, PartnerID: "x", ValidTo: "2025-01-01" }).map((i) => i.field)).toEqual(["PartnerID", "ValidTo"]);
  expect(validateSalesHeader({ Kind: "quote", Title: "A", DocumentDate: "2026-12-23", ValidUntil: "2026-12-22", DiscountPercent: "0", Currency: "EUR" }).map((i) => i.field)).toEqual(["ValidUntil"]);
  expect(validateSalesLine({ kind: "text", name: "Hinweis" })).toEqual([]);
  expect(validateSalesLine({ kind: "item", name: "x", unit: "Stück", unitCode: "C62", quantity: "0", unitPrice: "1", discountPercent: "101", taxClass: "standard" }).map((i) => i.field)).toEqual(["quantity", "discountPercent"]);
  expect(validateOpportunity({ Title: "a", PartnerID: "p", StageID: "s", ExpectedValue: "1", Probability: 0 }, { kind: "lost" }).map((i) => i.field)).toEqual(["LostReason"]);
  expect(validateLead({ Source: "phone", Status: "new" }).map((i) => i.field)).toEqual(["Company"]);
});
