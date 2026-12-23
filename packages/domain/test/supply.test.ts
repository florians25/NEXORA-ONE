import { describe, expect, test } from "vitest";
import { exceeds, isPrice, isQuantity, matchLine, netUnitPrice, orderQuantity, serialKey } from "../src/index.ts";

test("Mengen, Preise und Nummern", () => {
  expect(["1", "0.001", "12.5"].every(isQuantity)).toBe(true);
  expect(["0", "0.000", "-1", "1.0001", "1e3", "", 5].some(isQuantity)).toBe(false);
  expect(isPrice("0")).toBe(true);
  expect(isPrice("1.00001")).toBe(false);
  expect(serialKey(" ab 12\tc")).toBe("AB12C");
  expect(netUnitPrice("99.9900", "10")).toBe("89.9910");
});
test("Bestellmenge hält Mindestmenge und Verpackungseinheit ein", () => {
  expect(orderQuantity("3", "1", "1")).toBe("3.000");
  expect(orderQuantity("3", "10", "1")).toBe("10.000");
  expect(orderQuantity("11", "10", "5")).toBe("15.000");
  expect(orderQuantity("12", "1", "5")).toBe("15.000");
  expect(orderQuantity("10", "1", "5")).toBe("10.000");
  expect(orderQuantity("0.5", "0.001", "0.001")).toBe("0.500");
});
test("Überlieferung beginnt erst über der Toleranz", () => {
  expect(exceeds("100", "100", "0")).toBe(false);
  expect(exceeds("105", "100", "5")).toBe(false);
  expect(exceeds("105.001", "100", "5")).toBe(true);
});
describe("Drei-Wege-Abgleich", () => {
  const tolerance = { percent: "2", amount: "5" };
  const order = { sameSupplier: true, unitPrice: "100", received: "5", invoiced: "0", credited: "0" };
  const line = { credit: false, category: "goods" as const, quantity: "3", netAmount: "300.00", costCenter: false, order };
  const run = (more: object, o: object = {}) => matchLine({ ...line, ...more, order: { ...order, ...o } }, tolerance);
  test("Menge und Preis passen", () => expect(run({})).toEqual([]));
  test("Preis: Prozent- und Betragsgrenze gelten gemeinsam", () => {
    expect(run({ netAmount: "305.00" })).toEqual([]);
    expect(run({ netAmount: "305.01" })).toEqual(["PRICE"]);
    expect(run({ quantity: "1", netAmount: "103.00" })).toEqual(["PRICE"]);
    expect(run({ netAmount: "290.00" })).toEqual(["PRICE"]);
  });
  test("Menge über Teilrechnungen hinweg, Gutschriften entlasten", () => {
    expect(run({}, { invoiced: "2" })).toEqual([]);
    expect(run({}, { invoiced: "3" })).toEqual(["QUANTITY"]);
    expect(run({}, { invoiced: "3", credited: "1" })).toEqual([]);
    expect(run({}, { received: "0" })).toEqual(["NOT_RECEIVED"]);
  });
  test("fremder Lieferant, fehlender Bezug, Kostenstelle, Fracht", () => {
    expect(run({}, { sameSupplier: false })).toEqual(["SUPPLIER"]);
    expect(matchLine({ ...line, order: null }, tolerance)).toEqual(["NO_ORDER"]);
    expect(matchLine({ ...line, category: "service", order: null }, tolerance)).toEqual(["NO_ASSIGNMENT"]);
    expect(matchLine({ ...line, category: "service", costCenter: true, order: null }, tolerance)).toEqual([]);
    expect(matchLine({ ...line, category: "freight", netAmount: "5.00", order: null }, tolerance)).toEqual([]);
    expect(matchLine({ ...line, category: "freight", netAmount: "5.01", order: null }, tolerance)).toEqual(["FREIGHT"]);
  });
  test("Gutschrift höchstens über die berechnete Menge", () => {
    expect(run({ credit: true }, { invoiced: "3" })).toEqual([]);
    expect(run({ credit: true }, { invoiced: "3", credited: "1" })).toEqual(["CREDIT_QUANTITY"]);
  });
});
