import { describe, expect, test } from "vitest";
import { comparePlan, readPlan, writePlan, type PlanFileItem } from "../src/index.ts";

const item = (id: string, kind: PlanFileItem["kind"], more: Partial<PlanFileItem> = {}): PlanFileItem => ({
  id, parentId: null, kind, name: id, description: "", durationDays: 1, effortMinutes: 0, notBefore: null, assignee: null, priority: 3, start: "2027-01-04", end: "2027-01-05", status: "open", progress: 0, ...more,
});

describe("Projektplan als Tabelle", () => {
  test("Schreiben und Lesen heben sich auf, in beiden Sprachen", () => {
    const items = [
      item("p", "phase", { name: "Aufbau; Teil 1" }), item("k", "package", { parentId: "p" }), item("a", "task", { parentId: "k", durationDays: 3, effortMinutes: 450, assignee: "Mara Muster", priority: 2, notBefore: "2027-01-04", description: "=1+1\nzweite Zeile" }),
      item("b", "task", { parentId: "k", effortMinutes: 20 }), item("m", "milestone"),
    ];
    const links = [{ fromId: "a", toId: "b", type: "SS" as const, lagDays: 2 }, { fromId: "a", toId: "m", type: "FS" as const, lagDays: 0 }, { fromId: "b", toId: "m", type: "FF" as const, lagDays: -1 }];
    for (const lang of ["de", "en"] as const) {
      const csv = writePlan(items, links, lang, (s) => s), { rows, unknown, ignored } = readPlan(csv);
      expect(csv).toContain(lang === "de" ? "3; 4EE-1" : "3; 4FF-1");
      expect([unknown, ignored.length, rows.flatMap((r) => r.issues)]).toEqual([[], 4, []]);
      expect(rows.map((r) => [r.no, r.kind, r.name, r.parent])).toEqual([["1", "phase", "Aufbau; Teil 1", null], ["2", "package", "k", 0], ["3", "task", "a", 1], ["4", "task", "b", 1], ["5", "milestone", "m", null]]);
      expect(rows[2]).toMatchObject({ durationDays: 3, effortMinutes: 450, assignee: "Mara Muster", priority: 2, notBefore: "2027-01-04", description: "=1+1\nzweite Zeile" });
      expect(rows[3]).toMatchObject({ effortMinutes: 20, predecessors: [{ row: 2, type: "SS", lagDays: 2 }] });
      expect(rows[4]!.predecessors).toEqual([{ row: 2, type: "FS", lagDays: 0 }, { row: 3, type: "FF", lagDays: -1 }]);
    }
  });
  test("Ohne Ebene ergibt sich die Gliederung aus der Art; einfache Listen genügen", () => {
    expect(readPlan("Vorgang;Art\nEins;Phase\nPlanen;\nPaket;Arbeitspaket\nBauen;Aufgabe\nZwei;Phase\nFertig;Meilenstein").rows.map((r) => [r.name, r.parent])).toEqual([["Eins", null], ["Planen", 0], ["Paket", 0], ["Bauen", 2], ["Zwei", null], ["Fertig", 4]]);
    expect(readPlan("Task Name,Predecessors,Extra\nA,,x\nB,\"1FS+2 days\",").rows[1]!.predecessors).toEqual([{ row: 0, type: "FS", lagDays: 2 }]);
  });
  test("Fehler nennen Zeile und Spalte", () => {
    const { rows } = readPlan("Nr.;Ebene;Art;Vorgang;Dauer;Aufwand;Vorgänger;Frühestens ab;Priorität\n1;2;Aufgabe;A;0;x;9;31.02.2027;5\n1;1;Quatsch;;1;1;1XX;;\n3;1;;C;1;1;3;;");
    expect(rows.map((r) => r.issues.map((i) => `${i.field} ${i.code}`))).toEqual([
      ["level INVALID_VALUE", "duration INVALID_VALUE", "priority INVALID_VALUE", "effort INVALID_VALUE", "notBefore INVALID_VALUE", "predecessors NOT_FOUND"], ["kind INVALID_VALUE", "name REQUIRED", "no DUPLICATE", "predecessors INVALID_VALUE"], ["predecessors INVALID_VALUE"],
    ]);
    expect(() => readPlan("Dauer\n1")).toThrow(expect.objectContaining({ code: "PLAN_NO_NAME" }));
    expect(() => readPlan("Vorgang;Name\n1;2")).toThrow(expect.objectContaining({ code: "IMPORT_COLUMN_TWICE" }));
    expect(() => readPlan("Vorgang\n")).toThrow(expect.objectContaining({ code: "CSV_EMPTY" }));
  });
});

test("Vergleich: verschoben, neu, entfallen, unverändert", () => {
  const b = (id: string, end: string) => ({ id, kind: "task" as const, name: id, start: "2027-01-04", end, effort: 60 });
  const now = [{ ...b("a", "2027-01-08"), status: "open" as const }, { ...b("b", "2027-01-05"), status: "done" as const }, { ...b("c", "2027-01-05"), status: "cancelled" as const }, { ...b("n", "2027-01-05"), status: "open" as const }];
  expect(comparePlan([b("a", "2027-01-05"), b("b", "2027-01-05"), b("c", "2027-01-05"), b("x", "2027-01-05")], now).map((r) => [r.id, r.change, r.days])).toEqual([["a", "moved", 3], ["b", "same", 0], ["n", "added", null], ["c", "removed", null], ["x", "removed", null]]);
});
