import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../../apps/web/webapp/i18n/${file}`, import.meta.url), "utf8")
  .split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.slice(0, l.indexOf("=")).trim());

// i18n-Dateien werden beim Zusammenführen vereinigt (.gitattributes): dabei dürfen keine Dubletten entstehen
test("Texte: beide Sprachen vollständig und ohne doppelte Schlüssel", () => {
  const de = read("i18n.properties"), en = read("i18n_en.properties");
  for (const keys of [de, en]) expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  expect([...de].sort()).toEqual([...en].sort());
});
