import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, openSection, portalLogin, unique, watch, mask, popinRules } from "./helpers.ts";

test.use({ viewport: { width: 1440, height: 1000 } });
watch();

async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const fill = (scope: Locator, label: string, value: string) => scope.getByRole("textbox", { name: new RegExp(`^${label}`) }).fill(value);
const choose = async (page: Page, scope: Locator, label: string, option: string) => {
  await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first().press("Alt+ArrowDown");
  await page.getByRole("option", { name: option, exact: true }).click();
};
const tab = openSection;
const open = async (page: Page, title: string) => {
  await page.goto("/#/contracts");
  await page.getByRole("row", { name: new RegExp(title) }).getByText(title).click();
  await expect(heading(page, title)).toBeVisible();
};

test("Vertrag anlegen, Position erfassen, aktivieren und abrechnen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/contracts");
  const title = unique("Betreuung");
  await page.getByRole("button", { name: "Vertrag anlegen" }).click();
  const form = dialog(page, "Vertrag anlegen");
  await form.getByRole("combobox", { name: /^Kunde/ }).or(form.getByRole("textbox", { name: /^Kunde$/ })).first().pressSequentially("Kanzlei Voss");
  await page.getByRole("option", { name: /Kanzlei Voss/ }).first().click();
  await fill(form, "Bezeichnung", title);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(heading(page, title)).toBeVisible();

  await page.getByRole("button", { name: "Position hinzufügen" }).click();
  const item = dialog(page, "Position hinzufügen");
  await fill(item, "Position", "Überwachung");
  await fill(item, "Menge", "2");
  await fill(item, "Einzelpreis", "49,50");
  // Die anteilige Regel ist ausdrücklich zu wählen
  await item.getByRole("button", { name: "Sichern" }).click();
  await expect(item).toBeVisible();
  await choose(page, item, "Angebrochene Perioden", "taggenau");
  await item.getByRole("button", { name: "Sichern" }).click();
  await expect(item).toBeHidden();
  await expect(page.getByText("99,00 €").filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Aktivieren" }).click();
  await page.getByRole("alertdialog").or(mask(page)).getByRole("button", { name: "Aktivieren" }).click();
  await expect(page.getByText("Aktiv", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Abrechnung vorbereiten" }).click();
  await dialog(page, "Abrechnung vorbereiten").getByRole("button", { name: "Vorschau erstellen" }).click();
  await expect(heading(page, "Lauf AL-")).toBeVisible();
  await expect(page.getByText(/noch ist nichts gebucht/i)).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Freigeben und ausführen" }).click();
  await page.getByRole("alertdialog").or(mask(page)).getByRole("button", { name: "Freigeben und ausführen" }).click();
  await expect(page.getByText("Fertig", { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 40_000 });
  expectClean(page);
});

test("Vertragsseite zeigt Konten, Perioden und Kosten; eine Zahlung wirkt erst nach Freigabe", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1920, height: 1000 }); // ohne umgebrochene Tabellen, siehe docs/module/oberflaeche.md
  await login(page, "inhaber@nordlicht.example");
  await open(page, "Managed Services Bäckerei Lindental");
  await accessible(page);
  await tab(page, "Guthaben und Kontingente");
  const card = page.locator(".maAccount").filter({ has: page.getByRole("heading", { name: "Jahresbudget Server" }) });
  const free = card.locator(".nxKpi").first();
  const before = await free.innerText();
  await card.getByRole("button", { name: "Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Buchung beantragen" }).click();
  const form = dialog(page, /Buchung beantragen/), receipt = unique("Kontoauszug");
  await fill(form, "Betrag netto", "1.200,50");
  await fill(form, "Beleg", receipt);
  await form.getByRole("button", { name: "Beantragen" }).click();
  await expect(form).toBeHidden();
  const row = page.getByRole("row", { name: new RegExp(receipt) }).first();
  await expect(row).toContainText("Wartet auf Freigabe");
  expect(await free.innerText()).toBe(before);
  await row.getByRole("button", { name: "Freigeben" }).click();
  await page.getByRole("alertdialog").or(mask(page)).getByRole("button", { name: "Freigeben" }).click();
  await expect(free).not.toHaveText(before);
  await expect(page.getByRole("row", { name: new RegExp(`Zahlung.*${receipt}`) }).last()).toContainText("+1.200,50 €");
  for (const [name, text] of [["Abrechnung", "Periodenkalender"], ["Leistungen", "Vereinbarte Leistungen"], ["Kosten und Marge", "Marge je Monat"], ["Vertragsverlauf", "Aktiviert"]]) {
    await tab(page, name);
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
  }
  expectClean(page);
});

test("Fremdkosten: Vorschlag übernehmen, Entwurf freigeben und zurücknehmen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/cost-allocations");
  await accessible(page);
  await page.getByText("Serverbetrieb", { exact: true }).first().click();
  await expect(heading(page, "Serverbetrieb")).toBeVisible();
  await page.getByRole("button", { name: "Vorschlag übernehmen" }).click();
  await accessible(page);
  await page.getByRole("button", { name: "Entwurf sichern" }).click();
  await page.getByRole("button", { name: "Freigeben" }).last().click();
  await page.getByRole("alertdialog").or(mask(page)).getByRole("button", { name: "Freigeben" }).click();
  await expect(page.getByRole("button", { name: "Aufteilung zurücknehmen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Aufteilen", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Aufteilung zurücknehmen" }).click();
  const reason = dialog(page, "Aufteilung zurücknehmen");
  await fill(reason, "Grund", "Falscher Zeitraum");
  await reason.getByRole("button", { name: "Aufteilung zurücknehmen" }).click();
  await expect(page.getByRole("button", { name: "Aufteilen", exact: true })).toBeVisible();
  expectClean(page);
});

test("Listen, Preise und Auswertung sind barrierefrei; Filter stehen in der Adresse", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/contracts");
  await expect(page.getByText("Heimarbeitsplatz-Betreuung")).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: /^Weitere Filter/ }).click();
  await page.getByRole("checkbox", { name: "Verbrauchervertrag" }).click();
  await expect(page.getByRole("gridcell", { name: /Managed Services Bäckerei Lindental/ })).toBeHidden();
  await expect(page).toHaveURL(/consumer=/);
  await page.getByText("Heimarbeitsplatz-Betreuung").click();
  await expect(page.getByText(/§ 312k BGB/)).toBeVisible();

  for (const [route, title] of [["contract-analytics", "Auswertung"], ["contract-prices", "Preise und Zuschläge"], ["billing-runs", "Abrechnungsläufe"]]) {
    await page.goto(`/#/${route}`);
    await expect(heading(page, title)).toBeVisible();
    await accessible(page);
  }
  await page.goto("/#/contract-prices");
  const name = unique("Satz");
  await page.getByRole("button", { name: "Stundensatz anlegen" }).click();
  const form = dialog(page, "Stundensatz anlegen");
  await fill(form, "Name", name);
  await fill(form, "Je Stunde", "105,50");
  await fill(form, "Gültig ab", "01.01.2020");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("105,50 €");
  await page.getByText(name).click();
  await dialog(page, "Stundensatz bearbeiten").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);
  expectClean(page);
});

test("Deckung steht am Auftrag; Kunden sehen die internen Seiten nicht", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/orders");
  await page.getByText("Bondrucker in der Filiale prüfen").filter({ visible: true }).first().click();
  await tab(page, "Vertragsdeckung");
  await expect(page.getByText(/Vor-Ort-Stunden/)).toBeVisible();
  await accessible(page);
  expectClean(page);

  await page.context().clearCookies();
  await portalLogin(page, "mara@lindental.example");
  await expect(page.getByRole("link", { name: "Anliegen", exact: true }).first()).toBeVisible();
  for (const entry of ["Abrechnungsläufe", "Fremdkosten"]) await expect(page.getByText(entry, { exact: true })).toBeHidden();
  // Auch der direkte Aufruf der internen Anwendung führt ins Portal
  await page.goto("/#/contracts");
  await page.waitForURL(/\/portal\//);
});
