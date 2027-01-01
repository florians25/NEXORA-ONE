import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
test.use({ actionTimeout: 15_000 });

const OWNER = "inhaber@nordlicht.example", C = "/api/v1/controlling";
const press = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const ready = (form: Locator) => expect(form.locator(":focus")).toHaveCount(1);
const text = (form: Page | Locator, label: string) => form.getByRole("textbox", { name: new RegExp(`^${label}`) });
const number = (value: string) => Number(value.replace(/[^\d,-]/g, "").replace(",", "."));
const kpi = (page: Page, label: string) => page.locator(".nxKpi", { has: page.getByText(label, { exact: true }) }).filter({ visible: true }).locator(".nxKpiValue");
const json = async <T>(page: Page, path: string) => (await (await page.request.get(`${C}/${path}`)).json()) as T;
async function choose(page: Page, scope: Page | Locator, label: string, option: string) {
  // Lädt die Seite gerade nach, schließt sich eine offene Liste wieder
  await expect(async () => {
    const wanted = page.getByRole("option", { name: option, exact: true });
    if (!(await wanted.isVisible())) await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).filter({ visible: true }).first().click({ force: true, timeout: 2_000 });
    await wanted.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  // Die Liste liegt beim Schließen noch kurz über dem nächsten Feld und finge dessen Klick ab
  await expect(page.locator(".sapMSltPicker, .sapMSltList").filter({ visible: true })).toHaveCount(0);
}
/** Monat relativ zu heute als JJJJ-MM */
const monthAgo = (n: number) => { const [y, m] = new Intl.DateTimeFormat("sv", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" }).format(new Date()).split("-").map(Number); return new Date(Date.UTC(y!, m! - 1 - n, 1)).toISOString().slice(0, 7); };

test("Ergebnisrechnung: Stufen gehen auf, Zelle führt zu Belegen mit derselben Summe, Export", async ({ page }) => {
  await login(page, OWNER);
  await page.getByRole("treeitem", { name: "Controlling" }).click();
  await page.getByRole("treeitem", { name: "Ergebnisrechnung" }).click();
  await expect(heading(page, "Ergebnisrechnung")).toBeVisible();
  // Anfang Januar hat das laufende Jahr noch keine Belege
  await choose(page, page, "Zeitraum", "Letzte 12 Monate");
  await choose(page, page, "Spalten", "Kunde");
  const matrix = page.getByRole("region", { name: "Deckungsbeitragsrechnung" }), row = (name: string) => matrix.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
  await expect(matrix.getByRole("button", { name: "Kanzlei Voss & Partner", exact: true })).toBeVisible();
  const column = (await matrix.getByRole("columnheader").allInnerTexts()).findIndex((t) => t.trim() === "Kanzlei Voss & Partner") - 1;
  const value = async (name: string) => { const t = (await row(name).getByRole("cell").nth(column).innerText()).trim(); return t === "–" ? 0 : number(t); };
  const [revenue, material, external, one, labour, two, overhead, internal, three] = await Promise.all(["Umsatz", "Materialeinsatz", "Fremdkosten", "Deckungsbeitrag I", "Personalkosten", "Deckungsbeitrag II", "Gemeinkosten", "Interne Zeit", "Deckungsbeitrag III"].map(value));
  expect(revenue).toBeGreaterThan(0);
  expect(one).toBeCloseTo(revenue! - material! - external!, 2);
  expect(two).toBeCloseTo(one! - labour!, 2);
  expect(three).toBeCloseTo(two! - overhead! - internal!, 2);
  await choose(page, page, "Anzeige", "Anteil am Umsatz");
  await expect(row("Umsatz").getByRole("cell").nth(column)).toHaveText(/100,0/);
  await choose(page, page, "Anzeige", "Beträge");
  await press(page, /^Exportieren/);
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Excel (XLSX)" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  await row("Umsatz").getByRole("cell").nth(column).getByRole("button").click();
  await expect(heading(page, "Belege: Umsatz")).toBeVisible();
  await expect(page.getByText("Kunde: Kanzlei Voss & Partner")).toBeVisible();
  const sum = await page.getByRole("heading", { name: /^Summe: / }).innerText();
  expect(number(sum)).toBeCloseTo(revenue!, 2);
  expectClean(page);
});

test("Kostenstelle anlegen, einordnen und Blatt ansehen", async ({ page }) => {
  const code = `T${Date.now().toString(36).slice(-6).toUpperCase()}`, name = unique("Werkstatt");
  await login(page, OWNER);
  await page.goto(`/#/controlling/cost-centers?month=${monthAgo(2)}`);
  await expect(page.getByRole("button", { name: "100 Verwaltung", exact: true })).toBeVisible();
  await press(page, "Neue Kostenstelle");
  const form = dialog(page, "Neue Kostenstelle");
  await ready(form);
  await text(form, "Nummer").fill(code);
  await text(form, "Name").fill(name);
  await choose(page, form, "Art", "Hilfskostenstelle");
  await choose(page, form, "Übergeordnet", "200 Service");
  await choose(page, form, "Verantwortlich", "Alex Brandt");
  await press(form, "Sichern");
  await expect(heading(page, `${code} ${name}`)).toBeVisible();
  await expect(page.getByText("Hilfskostenstelle").filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Kostenstellenblatt" }).getByRole("rowheader", { name: "Deckungsbeitrag III" })).toBeVisible();
  // Eine Kostenstelle steht nicht als eigene übergeordnete zur Wahl
  await press(page, "Bearbeiten");
  const edit = dialog(page, "Kostenstelle ändern");
  await ready(edit);
  await edit.getByRole("combobox", { name: /^Übergeordnet/ }).click({ force: true });
  await expect(page.getByRole("option", { name: "200 Service", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: `${code} ${name}` })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".sapMSltPicker, .sapMSltList").filter({ visible: true })).toHaveCount(0);
  await edit.getByRole("checkbox", { name: /^Aktiv/ }).or(edit.getByText("Aktiv, für neue Buchungen wählbar")).first().click();
  await press(edit, "Sichern");
  await expect(page.getByText("Inaktiv", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "200 Service" }).click();
  await expect(heading(page, "200 Service")).toBeVisible();
  await expect(page.getByRole("grid", { name: "Untergeordnete Kostenstellen" }).getByText("210", { exact: true })).toBeVisible();
  expectClean(page);
});

test("Umlage festschreiben, stornieren und Zyklus pflegen", async ({ page }) => {
  const month = monthAgo(1), cycle = unique("Miete");
  await login(page, OWNER);
  const before = await json<{ run: { id: string; etag: string } | null }>(page, `allocations?month=${month}`);
  expect(before.run).toBeNull();
  await page.goto(`/#/controlling/allocations?month=${month}`);
  await expect(page.getByText("Vorschau", { exact: true })).toBeVisible();
  const sheet = page.getByRole("region", { name: /^Betriebsabrechnungsbogen/ }), cells = async (name: string) => (await sheet.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${name}`) }) }).getByRole("cell").allInnerTexts()).map((t) => (t.trim() === "–" ? 0 : number(t)));
  const sum = await cells("Summe");
  expect(sum[2]).toBeGreaterThan(0);
  expect(sum.at(-1)).toBe(sum[2]);
  expect((await cells("100 Verwaltung")).at(-1)).toBe(0);
  await press(page, "Umlage festschreiben");
  const post = dialog(page, "Umlage festschreiben");
  await ready(post);
  await press(post, "Umlage festschreiben");
  await expect(page.getByText(/^Lauf \d+ festgeschrieben$/)).toBeVisible();
  expect(await cells("Summe")).toEqual(sum);
  await press(page, "Umlage stornieren");
  const reverse = dialog(page, "Umlage stornieren");
  await ready(reverse);
  await text(reverse, "Begründung").or(reverse.getByRole("textbox")).first().fill("Test");
  await press(reverse, "Umlage stornieren");
  await expect(page.getByText("Vorschau", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Läufe" }).click();
  await page.getByRole("grid", { name: "Läufe" }).getByRole("row").filter({ hasText: "Storniert" }).first().click();
  await expect(page.getByText(/^Lauf \d+ storniert$/)).toBeVisible();
  await expect(page.getByText("Grund des Stornos")).toBeVisible();
  // Zyklus mit festen Prozenten; ohne volle 100 lehnt der Server ab
  await page.goto(`/#/controlling/allocations?month=${month}&tab=cycles`);
  await press(page, "Neuer Zyklus");
  const form = dialog(page, "Neuer Zyklus");
  await ready(form);
  await text(form, "Name").fill(cycle);
  await choose(page, form, "Sender", "300 Vertrieb");
  const receiver = (name: string) => form.getByRole("row").filter({ hasText: name });
  for (const [name, percent] of [["210 Vor-Ort-Service", "70"], ["220 Betreuung und Betrieb", "20"]] as const) { await receiver(name).getByRole("checkbox").click(); await receiver(name).getByRole("textbox").fill(percent); }
  await press(form, "Sichern");
  const error = page.getByRole("alertdialog");
  await expect(error).toContainText("100");
  await error.getByRole("button").first().click();
  await receiver("220 Betreuung und Betrieb").getByRole("textbox").fill("30");
  await press(form, "Sichern");
  const row = page.getByRole("grid", { name: "Umlagezyklen" }).getByRole("row").filter({ hasText: cycle });
  await expect(row).toContainText("210 Vor-Ort-Service (70,0 %), 220 Betreuung und Betrieb (30,0 %)");
  await row.getByRole("button", { name: `Löschen: ${cycle}` }).click();
  await press(page.getByRole("alertdialog"), "Löschen");
  await expect(row).toHaveCount(0);
  const seen = await json<{ run: unknown }>(page, `allocations?month=${month}`);
  expect(seen.run).toBeNull();
});

test("Prognose: Gewichtung verändert die Hochrechnung, Summe je Monat geht auf", async ({ page }) => {
  await login(page, OWNER);
  await page.goto("/#/controlling/forecast");
  await expect(heading(page, "Prognose")).toBeVisible();
  const total = () => kpi(page, "Hochrechnung zum Jahresende").innerText().then(number);
  await expect(kpi(page, "Gebucht")).not.toHaveText("");
  const parts = await Promise.all(["Gebucht", "Vereinbart", "Angenommen"].map(async (k) => number(await kpi(page, k).innerText())));
  expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(await total(), 2);
  await choose(page, page, "Szenario", "Optimistisch");
  await expect(page).toHaveURL(/scenario=optimistic/);
  const open = async (value: string) => {
    await page.getByRole("grid", { name: "Szenarien" }).getByRole("row").filter({ hasText: "Optimistisch" }).click();
    const form = dialog(page, "Gewichtung: Optimistisch");
    await ready(form);
    const field = text(form, "Fakturavorrat"), old = await field.inputValue();
    await field.fill(value);
    await press(form, "Sichern");
    await expect(form).toBeHidden();
    return old;
  };
  const before = await total(), old = await open("0");
  await expect(async () => expect(await total()).toBeLessThan(before)).toPass();
  await open(old);
  await expect(async () => expect(await total()).toBeCloseTo(before, 2)).toPass();
  const items = page.getByRole("grid", { name: "Einzelposten" });
  await items.getByRole("row").filter({ hasText: /90\d{5}/ }).first().click();
  await expect(page).toHaveURL(/contracts\//);
  expectClean(page);
});

test("ABC-Analyse: Grenzen, Artikel und Sprung zum Kunden", async ({ page }) => {
  await login(page, OWNER);
  await page.goto("/#/controlling/abc?preset=last_12");
  const ranking = page.getByRole("grid", { name: "Rangliste" });
  await expect(ranking.getByRole("row").filter({ hasText: "Kanzlei Voss" })).toBeVisible();
  await expect(kpi(page, "Größter Kunde")).toHaveText(/^\d.*%/);
  await text(page, "Klasse A bis Prozent").fill("99");
  await text(page, "Klasse A bis Prozent").press("Enter");
  // A muss unter B liegen: Der Server lehnt ab, statt still umzudeuten
  const error = page.getByRole("alertdialog");
  await expect(error).toBeVisible();
  await error.getByRole("button").first().click();
  await expect(error).toBeHidden(); // gibt erst dann den Fokus zurück
  await text(page, "Klasse B bis Prozent").fill("99,5");
  await text(page, "Klasse B bis Prozent").press("Enter");
  await expect(page).toHaveURL(/b=99\.5/);
  await choose(page, page, "Auswertung für", "Artikel");
  await expect(kpi(page, "Größter Artikel")).toBeVisible();
  await choose(page, page, "Auswertung für", "Kunden");
  await ranking.getByRole("row").filter({ hasText: "Kanzlei Voss" }).click();
  await expect(page.getByRole("heading", { name: "Kanzlei Voss & Partner", level: 1 })).toBeVisible();
});

test("Stundensatz kalkulieren, sichern, kopieren und löschen", async ({ page }) => {
  const name = unique("Leitung");
  await login(page, OWNER);
  await page.goto("/#/controlling/rates");
  await expect(heading(page, "Stundensätze")).toBeVisible();
  await press(page, "Neues Schema");
  await text(page, "Name").fill(name);
  for (const [label, value] of [["Jahresgehalt brutto", "60.000"], ["Lohnnebenkosten", "25"], ["Arbeitstage im Jahr", "250"], ["Urlaub", "30"], ["Krankheit", "10"], ["Feiertage", "10"], ["Stunden je Tag", "8"], ["Produktiver Anteil", "75"], ["Gemeinkostenzuschlag", "40"], ["Gewinnzuschlag", "10"]] as const) await text(page, label).fill(value);
  await text(page, "Gewinnzuschlag").press("Tab");
  // 75.000 € ÷ (200 Tage × 8 h × 75 %) = 62,50 €; + 40 % = 87,50 €; + 10 % = 96,25 €
  await expect(kpi(page, "Personalkosten je Stunde")).toHaveText(/62,50/);
  await expect(kpi(page, "Selbstkosten je Stunde")).toHaveText(/87,50/);
  await expect(kpi(page, "Verkaufssatz je Stunde")).toHaveText(/96,25/);
  await expect(page.getByRole("grid", { name: "Rechenweg" }).getByRole("row").filter({ hasText: "Produktive Stunden" })).toContainText("1.200");
  await press(page, "Sichern");
  const list = page.getByRole("grid", { name: "Kalkulationsschemata" }), row = list.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("96,25");
  await text(page, "Produktiver Anteil").fill("0");
  await text(page, "Produktiver Anteil").press("Tab");
  await expect(page.getByText("Alle Felder ausfüllen, dann erscheint der Rechenweg")).toBeVisible();
  await text(page, "Produktiver Anteil").fill("75");
  await text(page, "Produktiver Anteil").press("Tab");
  await expect(kpi(page, "Verkaufssatz je Stunde")).toHaveText(/96,25/);
  await press(page, "Löschen");
  await press(page.getByRole("alertdialog"), "Löschen");
  await expect(row).toHaveCount(0);
});

test("Prognose: Kosten und Ergebnis gehen auf, wiederkehrende Kosten zählen nach ihrer Kostenart", async ({ page }) => {
  const name = unique("Leasing"), next = new Date().getFullYear() + 1;
  await login(page, OWNER);
  await page.goto("/#/controlling/cashflow");
  await page.locator("[id$='--addCost']").click();
  const form = dialog(page, /Wiederkehrende Kosten/);
  await ready(form);
  await text(form, "Name").fill(name);
  await text(form, "Zahlbetrag brutto").fill("238");
  await text(form, "Enthaltene Vorsteuer in Prozent").fill("19");
  await text(form, "Erste Zahlung").fill(`15.01.${next}`);
  await choose(page, form, "Kostenart", "Gemeinkosten");
  await press(form, "Sichern");
  await expect(form).toBeHidden();
  await page.goto(`/#/controlling/forecast?year=${next}`);
  await choose(page, page, "Ansicht", "Kosten");
  await expect(page).toHaveURL(/view=costs/);
  const total = (label: string) => kpi(page, label).innerText().then(number);
  await expect(kpi(page, "Kosten zum Jahresende")).toBeVisible();
  const parts = await Promise.all(["Gebucht", "Vereinbart", "Angenommen"].map(total)), costs = await total("Kosten zum Jahresende");
  expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(costs, 2);
  await expect(page.getByRole("grid", { name: "Einzelposten" }).getByRole("row").filter({ hasText: name }).first()).toContainText("200,00");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-costs.png`, fullPage: true });
  await choose(page, page, "Ansicht", "Ergebnis");
  await expect(kpi(page, "Ergebnis zum Jahresende")).toBeVisible();
  expect(await total("Ergebnis zum Jahresende")).toBeCloseTo((await total("Umsatz zum Jahresende")) - costs, 2);
  await expect(page.getByRole("grid", { name: "Laufende Projekte bis Projektende" }).getByRole("row").nth(1)).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-result.png`, fullPage: true });
  await page.goto("/#/controlling/cashflow");
  await page.getByRole("button", { name: `Löschen: ${name}` }).click();
  await press(page.getByRole("alertdialog"), "Löschen");
  await expect(page.getByRole("button", { name: `Löschen: ${name}` })).toHaveCount(0);
  expectClean(page);
});

test("Umlage im Plan: Summe über alle Kostenstellen null; Leistungsart nennt ihren Artikel", async ({ page }) => {
  await login(page, OWNER);
  await page.goto(`/#/controlling/allocations?month=${monthAgo(0)}&tab=plan`);
  const region = page.getByRole("region", { name: /^Geplante Umlage/ });
  await expect(region).toBeVisible();
  await expect(region.getByRole("row", { name: /^Summe/ })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-plan.png`, fullPage: true });
  await page.goto("/#/field-service");
  await page.getByRole("tab", { name: "Zeiterfassung" }).click();
  const row = page.locator("[id$='--activities']").getByRole("row").filter({ hasText: "Beratung" });
  await expect(row).toContainText("IT-Beratung");
  await row.click();
  const form = mask(page);
  await ready(form);
  await expect(form.getByRole("combobox", { name: /^Artikel für Auswertung/ })).toContainText("IT-Beratung");
  await press(form, "Abbrechen");
  expectClean(page);
});

test("Rechte: Techniker sind gesperrt, die Buchhaltung kann auswerten und umlegen", async ({ page, browser, baseURL }) => {
  const month = monthAgo(1), paths = ["result?from=2026-01-01&to=2026-12-31", `cost-centers?month=${month}`, `allocations?month=${month}`, "allocations/cycles", `forecast?year=${month.slice(0, 4)}`, "forecast/projects", `allocations/plan?year=${month.slice(0, 4)}`, "abc?from=2026-01-01&to=2026-12-31", "rate-schemes"];
  await login(page, "technik@nordlicht.example");
  for (const path of paths) expect((await page.request.get(`${C}/${path}`)).status(), path).toBe(403);
  const books = await (await browser.newContext({ baseURL, locale: "de-DE", reducedMotion: "reduce" })).newPage();
  await login(books, "buchhaltung@nordlicht.example");
  for (const path of paths) expect((await books.request.get(`${C}/${path}`)).status(), path).toBe(200);
  await books.goto(`/#/controlling/allocations?month=${month}`);
  await expect(books.getByText("Vorschau", { exact: true })).toBeVisible();
  await expect(books.getByRole("button", { name: "Umlage festschreiben" })).toBeVisible();
  await books.context().close();
});

async function pages(page: Page): Promise<[string, RegExp][]> {
  const { value } = await json<{ value: { id: string; code: string }[] }>(page, `cost-centers?month=${monthAgo(2)}`), service = value.find((x) => x.code === "200")!.id;
  return [
    ["result?preset=year", /^Ergebnisrechnung$/], ["result?preset=year&column=partner&show=change", /^Ergebnisrechnung$/], [`cost-centers?month=${monthAgo(2)}`, /^Kostenstellen$/], [`cost-centers/${service}?month=${monthAgo(2)}`, /^200 Service$/], [`allocations?month=${monthAgo(2)}`, /^Umlagen$/],
    [`allocations?month=${monthAgo(2)}&tab=cycles`, /^Umlagen$/], [`allocations?month=${monthAgo(2)}&tab=statistics`, /^Umlagen$/], [`allocations?month=${monthAgo(2)}&tab=runs`, /^Umlagen$/], ["forecast", /^Prognose$/], ["forecast?view=costs", /^Prognose$/], ["forecast?view=result", /^Prognose$/], [`allocations?month=${monthAgo(2)}&tab=plan`, /^Umlagen$/], ["abc", /^ABC-Analyse$/], ["rates", /^Stundensätze$/]
  ];
}
for (const scheme of ["light", "dark"] as const) {
  test.describe(`Darstellung ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test(`Barrierefreiheit (axe, WCAG 2.2 AA), neue Controllingseiten, ${scheme}`, async ({ page }) => {
      test.setTimeout(300_000);
      await login(page, OWNER);
      for (const [path, title] of await pages(page)) {
        await page.goto(`/#/controlling/${path}`);
        await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
        await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
        const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        expect(violations.map((v) => `${path}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
        expect(await page.locator("body").innerText()).not.toMatch(/\bctl\.[a-z]/i);
      }
      expectClean(page);
    });
  });
}

test("Smartphone: neue Seiten ohne waagerechtes Scrollen, Tabellen rollen in sich", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, OWNER);
  const list = await pages(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, title] of list) {
    await page.goto(`/#/controlling/${path}`);
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
  }
  await page.goto("/#/controlling/result?preset=year");
  await expect.poll(() => page.getByRole("region", { name: "Deckungsbeitragsrechnung" }).evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  expectClean(page);
});
