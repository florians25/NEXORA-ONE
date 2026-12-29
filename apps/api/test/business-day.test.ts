import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// Zwischen 0 und 1 oder 2 Uhr deutscher Zeit ist das UTC-Datum noch der Vortag. „Heute“ kommt deshalb nie aus UTC.
const root = join(import.meta.dirname, "../../..");
const FOLDERS = ["apps/api/src", "apps/web/webapp", "apps/portal/src", "apps/pos/src", "packages/domain/src", "packages/ui/src", "apps/api/test", "tests/e2e"];
const UTC_TODAY = /\bcurrent_date\b|now\(\)::date|new Date\((?:Date\.now\(\)[^()]*)?\)\.toISOString\(\)\.(?:slice|substring)\(0, 10\)/i;

test("Heutiges Datum immer in Europe/Berlin", () => {
  const found = FOLDERS.flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("business-day.test.ts"))
    .flatMap((f) => readFileSync(join(root, folder, f), "utf8").split("\n").flatMap((line, i) => (UTC_TODAY.test(line) ? [`${folder}/${f}:${i + 1}`] : []))));
  expect(found).toEqual([]);
});
