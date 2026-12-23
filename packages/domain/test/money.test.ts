import { expect, test } from "vitest";
import { add, allocate, compare, divide, lineAmount, multiply, negate, percentOf, round, subtract, taxRateOn } from "../src/index.ts";

test("Rechnen ohne Gleitkommafehler", () => {
  expect(add("0.1", "0.2")).toBe("0.30");
  expect(add()).toBe("0.00");
  expect(subtract("1.00", "1.005")).toBe("-0.005");
  expect(multiply(["1.005", "1"])).toBe("1.01");
  expect(divide("100", "3")).toBe("33.33");
  expect(divide("-1", "8")).toBe("-0.13");
  expect(divide("1.5", "0.25", 0)).toBe("6");
  expect(add("99999999999999.99", "0.01")).toBe("100000000000000.00");
  expect(() => add("1e3")).toThrow();
});
test("Kaufmännische Rundung, auch negativ", () => {
  expect(round("2.345")).toBe("2.35");
  expect(round("-2.345")).toBe("-2.35");
  expect(round("2.3449")).toBe("2.34");
  expect(round("0.5", 0)).toBe("1");
  expect(negate("0.00")).toBe("0.00");
});
test("Positionsbetrag und Prozente", () => {
  expect(lineAmount("3", "19.9900", "10")).toBe("53.97");
  expect(lineAmount("0.25", "95")).toBe("23.75");
  expect(percentOf("53.97", "19")).toBe("10.25");
});
test("Verteilung ist summentreu", () => {
  expect(allocate("100", ["1", "1", "1"])).toEqual(["33.34", "33.33", "33.33"]);
  expect(allocate("-0.05", ["1", "1"])).toEqual(["-0.03", "-0.02"]);
  expect(allocate("10.00", ["0", "0.5", "1.5"])).toEqual(["0.00", "2.50", "7.50"]);
  expect(() => allocate("1", ["0"])).toThrow();
});
test("Vergleich und Steuersätze", () => {
  expect(compare("1.0", "1.00")).toBe(0);
  expect(compare("-1", "0.01")).toBe(-1);
  expect(["2020-06-30", "2020-07-01", "2020-12-31", "2021-01-01"].map((d) => taxRateOn("standard", d))).toEqual(["19", "16", "16", "19"]);
  expect(taxRateOn("reduced", "2026-12-23")).toBe("7");
  expect(taxRateOn("exempt", "1990-01-01")).toBe("0");
});
