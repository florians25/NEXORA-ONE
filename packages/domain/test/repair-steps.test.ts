import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { REPAIR_BILLING, REPAIR_STATUSES, repairProgress, repairSteps, type RepairFacts } from "../src/index.ts";

// Die App bewertet Reparaturen auch ohne Verbindung. Beide Fassungen der Regeln prüfen gegen dieselbe Datei:
// Ändert sich die Regel hier, schlägt dieser Test fehl; nach `UPDATE_FIXTURES=1 npx vitest run repair-steps` schlägt der Test der App fehl, bis auch sie folgt.
const FILE = new URL("../../../apps/ios/Core/Tests/NexoraCoreTests/Fixtures/repair-steps.json", import.meta.url);

/** Fester Zufall: dieselben Fälle bei jedem Lauf */
function cases() {
  let seed = 20_261_224;
  const next = (n: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff; return (seed >> 8) % n; };
  const text = () => (next(4) ? "x" : ""), few = () => (next(3) ? 0 : 1 + next(2));
  return REPAIR_STATUSES.flatMap((status) => Array.from({ length: 40 }, () => {
    const facts: RepairFacts = {
      status, billing: REPAIR_BILLING[next(REPAIR_BILLING.length)]!, condition: text(), accessories: text(), symptom: text(), diagnosis: text(), workSummary: text(), serialNumber: text(), serialMissingReason: text(),
      backupDuty: next(4) ? "customer" : null, accessDuty: next(4) ? "not_needed" : null, authorised: next(3) > 0, overBudget: next(3) === 0, estimateOpen: next(2) === 0, openMaterial: few(), issuedMaterial: few(),
      openChecks: { diagnosis: few(), quality: few() }, failedChecks: few(), qualityChecks: next(3), openRma: few(), openLoans: few(), openOldParts: few(), openErasures: few(),
    };
    const release = next(3) > 0;
    return { facts, release, progress: repairProgress(status), steps: repairSteps(facts, new Set(["repair.write", ...(release ? ["repair.release"] : [])])) };
  }));
}

test("Die Regeln der App entsprechen denen des Servers", () => {
  const text = `[\n${cases().map((c) => JSON.stringify(c)).join(",\n")}\n]\n`;
  if (process.env.UPDATE_FIXTURES) writeFileSync(FILE, text);
  expect(readFileSync(FILE, "utf8")).toBe(text);
});
