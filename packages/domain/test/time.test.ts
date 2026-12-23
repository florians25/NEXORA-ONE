import { expect, test } from "vitest";
import { allowedOrderTransitions, billableMinutes, splitByDay, startOfDay } from "../src/index.ts";

const rule = (roundingMinutes: number, roundingMode: "up" | "nearest" = "up", minimumMinutes = 0) => ({ roundingMinutes, roundingMode, minimumMinutes });
test("Rundung und Mindestzeit", () => {
  expect(billableMinutes(0, rule(15, "up", 30))).toBe(0);
  expect(billableMinutes(59, rule(15))).toBe(0);
  expect(billableMinutes(60, rule(15))).toBe(15);
  expect(billableMinutes(15 * 60 + 59, rule(15))).toBe(15);
  expect(billableMinutes(16 * 60, rule(15))).toBe(30);
  expect(billableMinutes(16 * 60, rule(15, "nearest"))).toBe(15);
  expect(billableMinutes(5 * 60, rule(15, "nearest"))).toBe(0);
  expect(billableMinutes(16 * 60, rule(15, "up", 60))).toBe(60);
  expect(billableMinutes(47 * 60, rule(1))).toBe(47);
});
test("Tagesgrenzen in Ortszeit, auch bei Zeitumstellung", () => {
  const tz = "Europe/Berlin";
  expect(startOfDay("2026-10-26", tz) - startOfDay("2026-10-25", tz)).toBe(25 * 3_600_000);
  const parts = splitByDay(Date.parse("2026-12-31T22:00:00Z"), Date.parse("2027-01-02T01:00:00Z"), tz);
  expect(parts.map((p) => [p.day, (p.to - p.from) / 3_600_000])).toEqual([["2026-12-31", 1], ["2027-01-01", 24], ["2027-01-02", 2]]);
});
test("Auftragsstatus: nur mit Recht, nie durch Kunden", () => {
  const actor = (external: boolean, ...p: string[]) => ({ external, permissions: new Set(p) });
  expect(allowedOrderTransitions("in_progress", actor(false, "order.write"))).toEqual(["on_hold", "completed", "cancelled"]);
  expect(allowedOrderTransitions("in_progress", actor(false, "order.read"))).toEqual([]);
  expect(allowedOrderTransitions("in_progress", actor(true, "order.write"))).toEqual([]);
  expect(allowedOrderTransitions("closed", actor(false, "order.write"))).toEqual([]);
});
