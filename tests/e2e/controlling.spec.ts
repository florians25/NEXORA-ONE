import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, portalLogin, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
test.use({ actionTimeout: 15_000 });

const OWNER = "inhaber@nordlicht.example", C = "/api/v1/controlling";
const press = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const ready = (form: Locator) => expect(form.locator(":focus")).toHaveCount(1);
const text = (form: Locator, label: string) => form.getByRole("textbox", { name: new RegExp(`^${label}`) });
const number = (value: string) => Number(value.replace(/[^\d,-]/g, "").replace(",", "."));
async function choose(page: Page, scope: Page | Locator, label: string, option: string) {
  // Lädt die Seite gerade nach, schließt sich eine offene Liste wieder
  await expect(async () => {
    const wanted = page.getByRole("option", { name: option, exact: true });
    if (!(await wanted.isVisible())) await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).filter({ visible: true }).first().click({ force: true, timeout: 2_000 });
    await wanted.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Alle Seiten mit Überschrift */
async function pages(page: Page): Promise<[string, RegExp][]> {
  const o = (await (await page.request.get(`${C}/options`)).json()) as Record<string, { id: string; name: string }[]>;
  const detail = (type: string, list: string): [string, RegExp] => [`controlling/detail/${type}/${o[list][0].id}?preset=year`, new RegExp(o[list][0].name.slice(-12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))];
  return [
    ["controlling?preset=year", /^Controlling$/], ["controlling/lines?preset=year&metric=labour", /^Belege: Personalkosten$/], detail("partner", "partners"), detail("contract", "contracts"), detail("project", "projects"), detail("user", "people"),
    ["controlling/recurring", /^Wiederkehrender Umsatz$/], ["controlling/cashflow", /^Cashflow-Vorschau$/], ["controlling/unbilled", /^Nicht fakturiert$/], ["controlling/planning", /^Planung$/], ["controlling/reports", /^Berichte$/], ["controlling/metrics", /^Kennzahlen erklärt$/]
  ];
}

test("Cockpit: Kennzahl bis zum Originalbeleg, Summe der Belege stimmt überein", async ({ page }) => {
  await login(page, OWNER);
  await page.getByRole("treeitem", { name: "Controlling" }).click();
  await page.getByRole("treeitem", { name: "Cockpit" }).click();
  await expect(heading(page, "Controlling")).toBeVisible();
  // Vier Fragen, jede mit Betrag
  for (const question of ["Deckungsbeitrag", "Noch nicht berechnet", "Offene Forderungen", "Erwartete Eingänge"]) await expect(page.getByRole("row", { name: new RegExp(question.replace("?", "\\?")) }).getByText(/€$/).first()).toBeVisible();
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Umsatz", exact: true }) });
  await expect(row).toBeVisible();
  await choose(page, page, "Zeitraum", "Laufendes Jahr");
  await expect(page).toHaveURL(/preset=year/);
  await expect(page.getByText(/^Verglichen mit 01\.01\.\d{4} – 31\.12\.\d{4}$/)).toBeVisible();
  // Anfang Januar hat das laufende Jahr noch keine Belege
  await choose(page, page, "Zeitraum", "Letzte 12 Monate");
  await expect(page).toHaveURL(/preset=last_12/);
  await expect(row.locator(".sapMObjectNumber").first()).not.toHaveText(/^\s*0,00/);
  const shown = (await row.locator(".sapMObjectNumber").first().innerText()).split("\n")[0].trim();
  await row.getByRole("link").click();
  await expect(heading(page, "Belege: Umsatz")).toBeVisible();
  await expect(page.getByRole("heading", { name: `Summe: ${shown}` })).toBeVisible();
  const amounts = await page.getByRole("row").filter({ hasText: /Rechnung 41\d{5}/ }).evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll(".sapMObjectNumber")].at(-1)!.textContent!));
  expect(amounts.reduce((sum, a) => sum + number(a), 0)).toBeCloseTo(number(shown), 2);
  await page.getByRole("link", { name: /^Rechnung 41/ }).first().click();
  await expect(page).toHaveURL(/finance\/invoices\//);
  expectClean(page);
});

test("Bericht zusammenstellen, sichern, exportieren, planen und zur Zelle springen", async ({ page }) => {
  const name = unique("Vertragsbericht");
  await login(page, OWNER);
  await page.goto("/#/controlling/reports");
  await expect(heading(page, "Berichte")).toBeVisible();
  await expect(page.getByRole("link", { name: "Kunden nach Deckungsbeitrag" })).toBeVisible();
  await choose(page, page, "Zeitraum", "Laufendes Jahr");
  await choose(page, page, "Vergleich", "Vorjahr");
  await press(page, "Berechnen");
  const result = page.getByRole("grid", { name: "Ergebnis" }), first = result.getByRole("row").filter({ hasText: "Kanzlei Voss" });
  await expect(result.getByRole("columnheader", { name: "Umsatz: Veränderung" })).toBeVisible();
  const cell = first.getByRole("link").nth(1), value = (await cell.innerText()).trim();
  await press(page, "Sichern");
  const form = dialog(page, "Bericht sichern");
  await ready(form);
  await text(form, "Name").fill(name);
  await press(form, "Sichern");
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `Zeitplan: ${name}` }).click();
  const plan = dialog(page, `Zeitplan: ${name}`);
  await ready(plan);
  await choose(page, plan, "Rhythmus", "Wöchentlich");
  await expect(plan.getByRole("combobox", { name: /^Wochentag/ })).toBeVisible();
  await press(plan, "Sichern");
  await expect(row).toContainText("Jeden Montag · Excel (XLSX) · 1 Empfänger");
  await press(page, /^Exportieren/);
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  await cell.click();
  await expect(page.getByRole("heading", { name: `Summe: ${value}` })).toBeVisible();
  await page.goBack();
  await row.getByRole("button", { name: `Löschen: ${name}` }).click();
  await press(page.getByRole("alertdialog"), "Löschen");
  await expect(row).toHaveCount(0);
  expectClean(page);
});

test("Plan anlegen, füllen und freigeben", async ({ page }) => {
  // eigenes Jahr je Lauf, damit das laufende Jahr unberührt bleibt
  const year = String(2030 + Math.floor(Math.random() * 60)), name = unique("Planung");
  await login(page, OWNER);
  await page.goto("/#/controlling/planning");
  await press(page, "Neuer Plan");
  const form = dialog(page, "Neuer Plan");
  await ready(form);
  await text(form, "Jahr").fill(year);
  await text(form, "Name").fill(name);
  await press(form, "Anlegen");
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await press(page, "Planwerte hinzufügen");
  const values = dialog(page, "Planwerte hinzufügen");
  await ready(values);
  await text(values, "Gleicher Wert").fill("1.250,50");
  await press(values, "Sichern");
  await expect(page.getByRole("row").filter({ hasText: "Umsatz" })).toContainText(/3\.751,50.*15\.006,00/s);
  await press(page, "Freigeben");
  await press(page.getByRole("alertdialog"), "Freigeben");
  await expect(page.getByRole("button", { name: "Planwerte hinzufügen" })).toBeHidden();
  await expect(page.getByText("Freigegeben", { exact: true })).toBeVisible();
  expectClean(page);
});

test("Cashflow: wiederkehrende Kosten verändern die Vorschau", async ({ page }) => {
  const name = unique("Leasing");
  await login(page, OWNER);
  await page.goto("/#/controlling/cashflow");
  const end = page.locator(".nxKpi", { hasText: "Stand am Ende" }).locator(".nxKpiValue");
  await expect(end).toBeVisible();
  const before = number(await end.innerText());
  await press(page, "Hinzufügen");
  const form = dialog(page, "Wiederkehrende Kosten anlegen");
  await ready(form);
  await text(form, "Name").fill(name);
  await text(form, "Zahlbetrag brutto").fill("100,00");
  await choose(page, form, "Rhythmus", "Jährlich");
  await press(form, "Sichern");
  await expect(page.getByRole("button", { name: `Löschen: ${name}` })).toBeVisible();
  await expect(async () => expect(number(await end.innerText())).toBeCloseTo(before - 100, 2)).toPass();
  await page.getByRole("button", { name: `Löschen: ${name}` }).click();
  await press(page.getByRole("alertdialog"), "Löschen");
  await expect(page.getByRole("button", { name: `Löschen: ${name}` })).toHaveCount(0);
  expectClean(page);
});

test("Kennzahlen stimmen mit den Fachmodulen überein und offene Leistungen führen zur Abrechnung", async ({ page }) => {
  await login(page, OWNER);
  await page.goto("/#/controlling/metrics");
  const checks = page.getByRole("grid", { name: "Abgleich mit den Fachmodulen" });
  await expect(checks.getByText("Stimmt überein").first()).toBeVisible();
  const { value } = (await (await page.request.get(`${C}/reconciliation?from=2022-01-01&to=2030-12-31`)).json()) as { value: { key: string; difference: string; available: boolean }[] };
  expect(value.filter((c) => c.available && c.difference !== "0.00")).toEqual([]);
  await page.goto("/#/controlling/unbilled");
  await press(page, "Abrechnen");
  await expect(page).toHaveURL(/finance\/billables/);
  expectClean(page);
});

test("Rechte: Techniker und Kunden sehen kein Controlling, Buchhaltung keine einzelnen Personen", async ({ page, browser, baseURL }) => {
  await login(page, "technik@nordlicht.example");
  await expect(page.getByRole("treeitem", { name: "Tickets" })).toBeVisible();
  await expect(page.getByRole("treeitem", { name: "Controlling" })).toHaveCount(0);
  for (const path of ["cockpit?from=2026-01-01&to=2026-12-31", "cashflow", "reports", "monthly.pdf?month=2026-01"]) expect((await page.request.get(`${C}/${path}`)).status()).toBe(403);
  const books = await (await browser.newContext({ baseURL, locale: "de-DE", reducedMotion: "reduce" })).newPage();
  await login(books, "buchhaltung@nordlicht.example");
  await books.goto("/#/controlling?preset=year");
  await expect(books.getByRole("link", { name: "Umsatz", exact: true })).toBeVisible();
  await expect(books.getByRole("heading", { name: "Fakturierbare Auslastung" })).toHaveCount(0);
  const cockpit = (await (await books.request.get(`${C}/cockpit?from=2026-01-01&to=2026-12-31`)).json()) as { utilisation: { people: unknown } };
  expect(cockpit.utilisation.people).toBeNull();
  await books.context().close();
  const customer = await (await browser.newContext({ baseURL, locale: "de-DE", reducedMotion: "reduce" })).newPage();
  await portalLogin(customer, "mara@lindental.example");
  expect((await customer.request.get(`${C}/cockpit?from=2026-01-01&to=2026-12-31`)).status()).toBe(403);
  await customer.context().close();
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`Darstellung ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test(`Barrierefreiheit (axe, WCAG 2.2 AA), Controlling, ${scheme}`, async ({ page }) => {
      test.setTimeout(300_000);
      await login(page, OWNER);
      for (const [path, title] of await pages(page)) {
        await page.goto(`/#/${path}`);
        await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
        await accessible(page);
        expect(await page.locator("body").innerText()).not.toMatch(/\bctl\.[a-z]/i);
      }
      expectClean(page);
    });
  });
}

test("Smartphone: alle Seiten ohne waagerechtes Scrollen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, OWNER);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, title] of await pages(page)) {
    await page.goto(`/#/${path}`);
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  expectClean(page);
});
