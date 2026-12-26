import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, watch } from "./helpers.ts";

watch();
const axe = async (page: Page) => {
  const scan = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  // Eingeklapptes Menü und ausgeklappte Tabellenzeilen baut OpenUI5 selbst, wie in den übrigen Prüfungen ausgenommen
  if (page.viewportSize()!.width < 600) scan.exclude("[id$=sideNav]").disableRules(["aria-required-children"]);
  expect((await scan.analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" "))])).toEqual([]);
};
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png`, fullPage: true }); } };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** Erster Dienstag des vorletzten Monats; dort liegen keine Demodaten */
const today = new Date(), first = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 2, 1));
const tuesday = new Date(first.getTime() + ((9 - first.getUTCDay()) % 7) * 86_400_000), month = first.toISOString().slice(0, 7);
const row = `${String(tuesday.getUTCDate()).padStart(2, "0")}.${month.slice(5)}.`;

async function time(page: Page, id: string, value: string) {
  const input = page.locator(`input[id$="${id}-inner"]`).last();
  await input.fill(value);
  await input.press("Tab");
}

test("Stempeln: ein klarer Stand und die passenden Knöpfe", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/worktime");
  await expect(heading(page, "Arbeitszeit")).toBeVisible();
  await expect(page.getByText("Nicht eingestempelt")).toBeVisible();
  await shot(page, "out");
  await axe(page);
  await button(page, "Kommen").click();
  await expect(page.getByText(/^Eingestempelt seit \d\d:\d\d Uhr$/)).toBeVisible();
  await expect(button(page, "Kommen")).toHaveCount(0);
  await button(page, "Pause").click();
  await expect(page.getByText(/^Pause seit \d\d:\d\d Uhr$/)).toBeVisible();
  await expect(button(page, "Pause")).toHaveCount(0);
  await button(page, "Weiter").click();
  await expect(page.getByText(/^Eingestempelt seit/)).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "läuft" })).toBeVisible();
  await shot(page, "in");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "in-390");
  await axe(page);
  await button(page, "Gehen").click();
  await expect(page.getByText("Nicht eingestempelt")).toBeVisible();
  // Andere Personen sind für die Technik kein Thema
  await expect(page.getByRole("combobox", { name: "Person" })).toHaveCount(0);
  expectClean(page);
});

test("Nachtragen, korrigieren, bestätigen, abschließen, wieder öffnen", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await login(page, "technik@nordlicht.example");
  await page.goto(`/#/worktime?month=${month}`);
  await button(page, "Zeit nachtragen").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Kommen")).toBeVisible();
  await axe(page);
  await button(page, "Sichern").click();
  await expect(dialog.locator('input[id$="entryIn-inner"]')).toHaveAttribute("aria-invalid", "true");
  await time(page, "entryDay", `${row}${month.slice(0, 4)}`);
  await time(page, "entryIn", "08:00");
  await time(page, "entryOut", "16:45");
  await dialog.getByRole("textbox", { name: "Begründung" }).fill("Stempeln vergessen");
  await shot(page, "dialog");
  await button(page, "Sichern").click();
  const line = page.getByRole("row").filter({ hasText: row });
  await expect(line.getByText("Pause zu kurz: 0 statt 30 Minuten")).toBeVisible();

  await line.click();
  await expect(dialog.getByText("Eingetragen: 08:00 bis 16:45, Pause –")).toBeVisible();
  await button(page, "Pause hinzufügen").click();
  await dialog.locator('input[id*="breakFrom"]').fill("12:00");
  await dialog.locator('input[id*="breakTo"]').fill("12:45");
  await dialog.locator('input[id*="breakTo"]').press("Tab");
  await dialog.getByRole("textbox", { name: "Begründung" }).fill("Pause vergessen");
  await shot(page, "korrektur");
  await axe(page);
  await button(page, "Sichern").click();
  await expect(line.getByText("8:00")).toBeVisible();
  await expect(line.getByText(/Pause zu kurz/)).toHaveCount(0);

  await button(page, "Monat bestätigen").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Monat bestätigen" }).click();
  await expect(page.getByText(/^Bestätigt von Alex Brandt/)).toBeVisible();
  await shot(page, "bestaetigt");
  const [download] = await Promise.all([page.waitForEvent("download"), button(page, "Als CSV laden").click()]);
  expect(download.suggestedFilename()).toBe(`arbeitszeit-${month}.csv`);
  expect(await readFile((await download.path())!, "utf8")).toContain("Alex Brandt;");

  const lead = await (await browser.newContext()).newPage();
  await login(lead, "inhaber@nordlicht.example");
  await lead.goto(`/#/worktime?month=${month}&user=all`);
  await expect(lead.getByRole("row").filter({ hasText: "Alex Brandt" }).getByText("Bestätigt")).toBeVisible();
  await shot(lead, "alle");
  await axe(lead);
  await lead.setViewportSize({ width: 390, height: 844 });
  await shot(lead, "alle-390");
  await lead.setViewportSize({ width: 1280, height: 800 });
  await lead.getByRole("row").filter({ hasText: "Alex Brandt" }).click();
  await button(lead, "Monat abschließen").click();
  await lead.getByRole("alertdialog").getByRole("button", { name: "Monat abschließen" }).click();
  await expect(lead.getByText(/^Abgeschlossen von Kim Petersen/)).toBeVisible();
  await expect(button(lead, "Zeit nachtragen")).toHaveCount(0);
  await shot(lead, "abgeschlossen");
  await button(lead, "Einstellungen").click();
  await expect(lead.getByRole("dialog").getByText("Eingeplante Pause je Arbeitstag")).toBeVisible();
  await shot(lead, "einstellungen");
  await axe(lead);
  await button(lead, "Abbrechen").click();
  await button(lead, "Wieder öffnen").click();
  await lead.getByRole("dialog").getByRole("textbox", { name: "Begründung" }).fill("Pause geprüft");
  await lead.getByRole("dialog").getByRole("button", { name: "Wieder öffnen" }).click();
  await expect(lead.getByText(/^Wieder geöffnet von Kim Petersen/)).toBeVisible();

  // Aufräumen, damit der Test wiederholbar bleibt; auch das Entfernen steht im Verlauf
  await lead.getByRole("row").filter({ hasText: row }).click();
  await lead.getByRole("dialog").getByRole("textbox", { name: "Begründung" }).fill("Testeintrag");
  await button(lead, "Eintrag entfernen").click();
  await expect(lead.getByRole("row").filter({ hasText: "16:45" })).toHaveCount(0);
  await lead.context().close();
  expectClean(page);
});
