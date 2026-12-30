import { describe, expect, test } from "vitest";
import {
  beyondLimit, checkRepairChange, containsSecret, dueOccurrence, isMeasurement, repairProgress, repairTransitions, REPAIR_STATUSES, RMA_STATUSES, rmaTransitions, secretIssues, validateMaintenancePlan, withinLimits, type RepairFacts,
} from "../src/index.ts";

const all = new Set(["repair.write", "repair.release"]), worker = new Set(["repair.write"]);
const facts = (more: Partial<RepairFacts> = {}): RepairFacts => ({
  status: "diagnosis", billing: "effort", condition: "gut", accessories: "keines", symptom: "geht nicht", diagnosis: "Netzteil defekt", workSummary: "getauscht", serialNumber: "S1", serialMissingReason: "", backupDuty: "customer", accessDuty: "not_needed",
  authorised: true, overBudget: false, estimateOpen: false, openMaterial: 0, issuedMaterial: 0, openChecks: { diagnosis: 0, quality: 0 }, failedChecks: 0, openRma: 0, openLoans: 0, openOldParts: 0, openErasures: 0, ...more,
});
const codes = (f: Partial<RepairFacts>, change: Parameters<typeof checkRepairChange>[1]) => checkRepairChange(facts(f), change).map((i) => i.code);

describe("Statusmodell der Reparatur", () => {
  test("Endzustände führen nirgends hin, jeder Zustand ist erreichbar", () => {
    expect(repairTransitions("closed", all)).toEqual([]);
    expect(repairTransitions("cancelled", all)).toEqual([]);
    const seen = new Set(["registered", ...REPAIR_STATUSES.flatMap((s) => repairTransitions(s, all))]);
    expect(REPAIR_STATUSES.filter((s) => !seen.has(s))).toEqual([]);
  });
  test("Rechte: ohne Schreibrecht nichts, die Qualitätsfreigabe braucht ein eigenes Recht", () => {
    expect(repairTransitions("diagnosis", new Set())).toEqual([]);
    expect(repairTransitions("quality", worker)).toEqual(["in_repair"]);
    expect(repairTransitions("quality", all)).toContain("ready");
  });
  test("Annahme verlangt Zustand, Zubehör, Seriennummer oder Grund und die Zuständigkeiten", () => {
    const empty = { status: "registered", condition: "", accessories: " ", serialNumber: "", backupDuty: null, accessDuty: null } as const;
    expect(checkRepairChange(facts(empty), { status: "received" }).map((i) => i.field)).toEqual(["condition", "accessories", "serialNumber", "backupDuty", "accessDuty"]);
    expect(codes({ status: "registered", serialNumber: "", serialMissingReason: "Etikett fehlt" }, { status: "received" })).toEqual([]);
  });
  test("ohne Freigabe keine Reparatur, bei Mehrkosten eine neue", () => {
    expect(codes({ authorised: false }, { status: "in_repair" })).toEqual(["REPAIR_NOT_AUTHORISED"]);
    expect(codes({ authorised: false, overBudget: true }, { status: "quality" })).toEqual(["REPAIR_BUDGET"]);
    expect(codes({ estimateOpen: false }, { status: "waiting_approval" })).toEqual(["REPAIR_ESTIMATE_MISSING"]);
    // Mehrkosten in der Endprüfung: zurückstellen geht, dort entsteht der neue Voranschlag
    expect(codes({ status: "quality", authorised: false, overBudget: true }, { status: "in_repair", note: "Mehrkosten" })).toEqual([]);
  });
  test("offenes Material, nicht bestandene Prüfung und RMA sperren den Abschluss; Prüfpunkte sind freiwillig", () => {
    expect(codes({ status: "in_repair", openMaterial: 1 }, { status: "quality" })).toEqual(["REPAIR_MATERIAL_OPEN"]);
    expect(codes({ status: "quality", openChecks: { diagnosis: 1, quality: 1 } }, { status: "ready" })).toEqual([]);
    expect(codes({ status: "quality", failedChecks: 1 }, { status: "ready" })).toEqual(["REPAIR_CHECKS_FAILED"]);
    expect(codes({ status: "quality", openRma: 1 }, { status: "ready" })).toEqual(["REPAIR_RMA_OPEN"]);
    expect(codes({ status: "quality" }, { status: "ready" })).toEqual([]);
  });
  test("Sonderausgänge brauchen Ergebnis und Begründung", () => {
    expect(codes({}, { status: "ready", note: "x" })).toContain("REPAIR_OUTCOME_REQUIRED");
    expect(codes({ authorised: false }, { status: "ready", outcome: "declined", note: "zu teuer" })).toEqual([]);
    expect(codes({}, { status: "ready", outcome: "no_fault" })).toEqual(["REQUIRED"]);
    expect(codes({ issuedMaterial: 1 }, { status: "ready", outcome: "declined", note: "x" })).toEqual(["REPAIR_MATERIAL_ISSUED"]);
    expect(codes({ issuedMaterial: 1 }, { status: "ready", outcome: "not_repairable", note: "x" })).toEqual([]);
    // Aus der Qualitätsprüfung heraus gibt es nur "repariert"
    expect(codes({ status: "quality" }, { status: "ready", outcome: "no_fault", note: "x" })).toEqual(["INVALID_VALUE"]);
  });
  test("Wiederöffnen, Storno und Abschluss", () => {
    expect(codes({ status: "ready" }, { status: "in_repair" })).toEqual(["REQUIRED"]);
    expect(codes({ issuedMaterial: 1 }, { status: "cancelled", note: "x" })).toEqual(["REPAIR_MATERIAL_ISSUED"]);
    expect(codes({ status: "handed_over", openLoans: 1, openOldParts: 1, openErasures: 1 }, { status: "closed" })).toEqual(["REPAIR_LOAN_OPEN", "REPAIR_OLD_PART_OPEN", "REPAIR_ERASURE_OPEN"]);
  });
  test("Fortschritt steigt entlang des Regelablaufs", () => {
    expect([repairProgress("registered"), repairProgress("closed"), repairProgress("cancelled")]).toEqual([0, 100, 0]);
    expect(repairProgress("external")).toBe(repairProgress("in_repair"));
  });
});

describe("Keine Zugangsdaten in Freitexten", () => {
  test.each(["Passwort: Sommer2026", "PIN 4711", "Das Kennwort lautet Geheim!", "Kennwort ist blau7", "pwd=abcd", "Entsperrcode: 0815", "Passwort „hund12“", "BitLocker-Key: 112233-445566"])("erkennt %s", (text) => expect(containsSecret(text)).toBe(true));
  test.each(["Passwort liegt beim Kunden", "Passwort: unbekannt", "Kennwort vergessen", "Kunde meldet sich mit seinem Passwort an", "Pinzette liegt bei", "PIN: siehe Tresor", "Spinne im Gehäuse 123", "Passwort wurde zurückgesetzt am 12.03.2026", "Pin 4 am Stecker verbogen", ""])("lässt %s zu", (text) => expect(containsSecret(text)).toBe(false));
  test("prüft verschachtelte Angaben und meldet nur das Feld", () => {
    expect(secretIssues({ note: "ok", items: [{ title: "PIN: 12345" }], signature: "pin:abcdef" })).toEqual([{ field: "items/0/title", code: "SECRET_IN_TEXT" }]);
  });
});

test("Messwerte gegen Grenzen, ohne Gleitkomma", () => {
  expect(withinLimits("12.05", "11.4", "12.6")).toBe(true);
  expect(withinLimits("12.601", "11.4", "12.6")).toBe(false);
  expect(withinLimits("3", null, null)).toBeNull();
  expect([isMeasurement("-3.125"), isMeasurement("1e3"), isMeasurement("1,5")]).toEqual([true, false, false]);
});
test("RMA: Endzustände und Ablauf", () => {
  expect(RMA_STATUSES.filter((s) => !rmaTransitions(s).length)).toEqual(["closed", "rejected", "cancelled"]);
  expect(rmaTransitions("requested")).not.toContain("closed");
});
test("Fälligkeit rechnet vom Anfang: Monatsenden wandern nicht", () => {
  const rule = { firstDue: "2026-08-31", unit: "month", count: 1 } as const;
  expect([0, 1, 2, 6].map((n) => dueOccurrence(rule, n))).toEqual(["2026-08-31", "2026-09-30", "2026-10-31", "2027-02-28"]);
  expect(dueOccurrence({ firstDue: "2024-02-29", unit: "year", count: 1 }, 4)).toBe("2028-02-29");
  expect(dueOccurrence({ firstDue: "2026-12-28", unit: "week", count: 2 }, 1)).toBe("2027-01-11");
});
test("Zählerplan braucht Gerät, Einheit und Abstand", () => {
  expect(validateMaintenancePlan({ OrderType: "maintenance", Trigger: "meter" }).map((i) => i.field)).toEqual(["CiID", "MeterUnit", "MeterInterval"]);
  expect(validateMaintenancePlan({ OrderType: "maintenance", Trigger: "limit", CiID: "x", MeterUnit: "Akku %" }).map((i) => i.field)).toEqual(["LimitValue"]);
  expect(validateMaintenancePlan({ OrderType: "maintenance", Trigger: "limit", CiID: "x", MeterUnit: "Akku %", LimitValue: "0" })).toEqual([]);
  expect([["59.999", true], ["60", true], ["60", false], ["60.001", false]].map(([v, below]) => beyondLimit(v as string, "60", below as boolean))).toEqual([true, false, false, true]);
  expect(validateMaintenancePlan({ OrderType: "maintenance", Trigger: "calendar" })).toEqual([]);
  expect(validateMaintenancePlan({ OrderType: "party", Trigger: "calendar", IntervalCount: 1, IntervalUnit: "month" }).map((i) => i.field)).toContain("OrderType");
});
