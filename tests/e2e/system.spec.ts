import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, watch, mask, popinRules } from "./helpers.ts";

watch();
async function axe(page: Page) {
  const scan = new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]);
  // Bekannte Befunde des Frameworks in schmaler Ansicht: eingeklapptes Seitenmenü und umbrechende Tabellenspalten
  if (page.viewportSize()!.width < 600) scan.exclude("[id$=sideNav]").disableRules(["aria-required-children"]);
  expect((await scan.analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/${name}.png`, fullPage: true });

test("Systemzustand zeigt den echten Stand; ohne Recht fehlt der Eintrag", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/system");
  await expect(heading(page, "Systemzustand")).toBeVisible();
  await expect(page.locator(".nxKpi").filter({ hasText: "Hintergrunddienst" })).toContainText("Läuft");
  await expect(page.getByRole("heading", { name: "Aufgaben nach Art" })).toBeVisible();
  await axe(page);
  expectClean(page);
  const other = await browser.newPage();
  await login(other, "technik@nordlicht.example");
  await expect(other.getByRole("treeitem", { name: "Systemzustand" })).toHaveCount(0);
  expect((await other.request.get("/api/v1/system")).status()).toBe(403);
  await other.close();
});

test("Störungen stehen oben, verständlich benannt, auch dunkel und schmal", async ({ page }) => {
  // Der Zustand des Servers lässt sich im Test nicht herbeiführen; geprüft wird die Darstellung einer solchen Antwort
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString(), ok = { result: "ok", at: ago(30), file: "nexora-20261222T023000Z.dump.gpg", bytes: 48_000_000, error: "" };
  await page.route("**/api/v1/system", (route) => route.fulfill({ json: {
    version: "0.1.0", commit: "0123456789abcdef", at: ago(0), watch: { at: ago(0), ok: true }, worker: { at: ago(0), ok: true }, mail: { mode: "live", lastSentAt: ago(1) },
    backup: { automatic: true, maxAgeHours: 26, last: { ...ok, result: "failed", at: ago(6), error: "Schritt: Anhänge lesen und verschlüsseln" }, success: ok }, offsite: { type: "sftp", last: ok, success: ok },
    disk: { freeBytes: 1_500_000_000, totalBytes: 80_000_000_000, minBytes: 2_147_483_648 }, webhook: { configured: true, ok: true, at: ago(6), error: "" }, ping: { configured: false, ok: null, at: null, error: "" },
    jobs: [{ kind: "mail.send", waiting: 2, failed: 3, lastDone: ago(8), waitingSince: null }, { kind: "doc.seal", waiting: 0, failed: 0, lastDone: ago(1), waitingSince: null }],
    alerts: [{ id: "1", kind: "backup", subject: "", detail: { reason: "failed", at: ago(6), error: "Schritt: Anhänge lesen und verschlüsseln" }, since: ago(6), resolvedAt: null }, { id: "2", kind: "jobs", subject: "mail.send", detail: { count: 3 }, since: ago(5), resolvedAt: null },
      { id: "3", kind: "disk", subject: "", detail: { freeMb: 1430, minMb: 2048 }, since: ago(2), resolvedAt: null }, { id: "4", kind: "worker", subject: "", detail: { at: ago(50) }, since: ago(50), resolvedAt: ago(49) }],
  } }));
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/system");
  const open = page.getByRole("grid", { name: "Offene Störungen" }).or(page.getByRole("table", { name: "Offene Störungen" }));
  await expect(open).toContainText("Gescheiterte Aufgaben: E-Mail senden");
  await expect(open).toContainText("Noch 1430 MB frei");
  await expect(page.getByText("Der letzte Lauf ist gescheitert.")).toBeVisible();
  await axe(page); await shot(page, "system-hell");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(1500);
  await axe(page); await shot(page, "system-dunkel");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await axe(page); await shot(page, "system-390");
  expectClean(page);
});

test("Löschfrist: Anzahl sehen, einschalten, ausschalten", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/privacy?tab=periods");
  const row = page.getByRole("row", { name: /Erledigte Aufgaben/ }).first();
  await expect(row).toContainText("Keine Löschung");
  await axe(page); await shot(page, "fristen-hell");
  await row.getByRole("button", { name: /Frist festlegen/ }).click();
  const dialog = mask(page);
  await dialog.getByRole("textbox", { name: /Löschen nach Tagen/ }).fill("14");
  await dialog.getByRole("button", { name: "Anzahl prüfen" }).click();
  await expect(page.getByText(/Derzeit ist nichts älter als 14 Tage|endgültig gelöscht/)).toBeVisible();
  await page.getByRole("button", { name: "Frist einschalten" }).click();
  await expect(row).toContainText("Nach 14 Tagen");
  await row.getByRole("button", { name: /Frist ausschalten/ }).click();
  await expect(row).toContainText("Keine Löschung");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  await axe(page); await shot(page, "fristen-390");
  expectClean(page);
});
