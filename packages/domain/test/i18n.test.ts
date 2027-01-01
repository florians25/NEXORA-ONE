import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { PERMISSIONS } from "../src/permissions.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const text = (file: string) => readFileSync(root + file, "utf8");
const read = (app: string, file: string) => text(`apps/${app}/${app === "web" ? "webapp" : "src"}/i18n/${file}`)
  .split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.slice(0, l.indexOf("=")).trim());
/** Fest benannte Schlüssel in Views, Fragmenten und Controllern; zusammengesetzte lassen sich so nicht prüfen. */
const used = (dir: string) => [...new Set(globSync(`${dir}/**/*.{xml,ts}`, { cwd: root }).flatMap((f) =>
  [...text(f).matchAll(/i18n>([\w.]+)|\.text\("([\w.]+)"/g)].map((m) => (m[1] ?? m[2])!)))].filter((k) => !k.endsWith("."));

describe.each(["web", "portal", "pos"])("Texte in apps/%s", (app) => {
  const de = read(app, "i18n.properties"), en = read(app, "i18n_en.properties");
  // i18n-Dateien werden beim Zusammenführen vereinigt (.gitattributes): dabei dürfen keine Dubletten entstehen
  test("beide Sprachen vollständig und ohne doppelte Schlüssel", () => {
    for (const keys of [de, en]) expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect([...de].sort()).toEqual([...en].sort());
  });
});

test("Texte der gemeinsamen Bibliothek nexora.ui sind in apps/web vorhanden", () => {
  const de = read("web", "i18n.properties"), keys = used("packages/ui/src");
  expect(keys.length).toBeGreaterThan(20);
  expect(keys.filter((k) => !de.includes(k))).toEqual([]);
});

/** Kunden arbeiten nur im Portal. Die interne Anwendung kennt sie an einer Stelle: dem Umleiten in Component.ts. */
test("apps/web hat keine Ansichten für Kunden", () => {
  const found = globSync("{apps/web/webapp,packages/ui/src}/**/*.{xml,ts}", { cwd: root }).filter((f) => /session\.external|session>\/(external|partner)/.test(text(f)));
  expect(found.map((f) => f.replaceAll("\\", "/"))).toEqual(["apps/web/webapp/Component.ts"]);
});

/** Alles, was im Portal wie ein Schlüssel aussieht, auch in Bedingungen, Tabellen und Eigenschaften; Präfixe enden mit einem Punkt. */
test("Texte: das Portal verwendet nur vorhandene Schlüssel", () => {
  const de = read("portal", "i18n.properties");
  const keys = [...new Set(globSync("apps/portal/src/**/*.{ts,tsx}", { cwd: root }).flatMap((f) => [...text(f).matchAll(/\bt\("([\w.]+)"|"((?:por|sec|comm)\.[\w.]+)"/g)].map((m) => (m[1] ?? m[2])!)))].filter((k) => !k.endsWith("."));
  expect(keys.length).toBeGreaterThan(300);
  expect(keys.filter((k) => !de.includes(k))).toEqual([]);
});

/** Die Kasse nutzt Bausteine des Portals und darf dessen Texte verwenden. */
test("Texte: die Kasse verwendet nur vorhandene Schlüssel und jeden eigenen", () => {
  const own = read("pos", "i18n.properties"), all = new Set([...own, ...read("portal", "i18n.properties")]), code = globSync("apps/pos/src/**/*.{ts,tsx}", { cwd: root }).map(text).join("\n");
  const keys = [...new Set([...code.matchAll(/\bt\("([\w.]+)"|"((?:pos|por|sec)\.[\w.]+)"/g)].map((m) => (m[1] ?? m[2])!))].filter((k) => !k.endsWith("."));
  expect(keys.length).toBeGreaterThan(150);
  expect(keys.filter((k) => !all.has(k))).toEqual([]);
  expect(own.filter((k) => k.startsWith("pos.") && !/^pos\.(page|mode|range|moveType|receiptKind)\.|^pos\.(promo\.(draft|planned|active|ended|[A-Z_]+)|coupon\.(planned|active|ended|blocked|p\.[A-Z_]+))$/.test(k) && !keys.includes(k) && !["pos.cash", "pos.card"].includes(k))).toEqual([]);
});

test("OpenUI5: gleiche Version überall, alle Bibliotheken von packages/ui in apps/web", () => {
  const ui5 = (file: string) => { const s = text(file); return { version: /version: "([\d.]+)"\n\s+libraries/.exec(s)?.[1], libs: [...s.matchAll(/- name: ((?:sap|themelib)[\w.]+)/g)].map((m) => m[1]!) }; };
  const web = ui5("apps/web/ui5.yaml");
  for (const file of ["packages/ui/ui5.yaml"]) {
    const { version, libs } = ui5(file);
    expect(version, file).toBe(web.version);
    expect(web.version).toBeTruthy();
    expect(libs.length).toBeGreaterThan(1);
    expect(libs.filter((l) => !web.libs.includes(l)), file).toEqual([]);
  }
});

// Der UI5-Build ersetzt diese Platzhalter im gesamten Quelltext, auch in TypeScript-Vorlagen: aus `W/"${version}"` würde die Paketversion
test("Quelltexte: keine Platzhalter, die der UI5-Build ersetzt", () => {
  const files = globSync("{apps/web/webapp,packages/ui/src}/**/*.{ts,xml}", { cwd: root }).filter((f) => !f.endsWith("nexora/ui/library.ts"));
  expect(files.length).toBeGreaterThan(100);
  expect(files.filter((f) => /\$\{(version|copyright|buildtime|project\.version)\}/.test(text(f)))).toEqual([]);
});

// Neue Rechte erscheinen sofort in der Berechtigungsmatrix (Sicherheit → Rollen)
test("Texte: jedes Recht und jeder Bereich hat eine Bezeichnung", () => {
  const de = read("web", "i18n.properties");
  expect([...PERMISSIONS.map((p) => `sec.perm.${p}`), ...new Set(PERMISSIONS.map((p) => `sec.area.${p.split(".")[0]!}`))].filter((k) => !de.includes(k))).toEqual([]);
});
