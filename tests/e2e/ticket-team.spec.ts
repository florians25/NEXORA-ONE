import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { choose, expectClean, headerAction, heading, login, mask, openSection, popinRules, portalLogin, unique, watch } from "./helpers.ts";

watch();
const second = async (browser: Browser) => (await browser.newContext({ locale: "de-DE" })).newPage();
const accessible = async (page: Page) => expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);

test("Freigabe: im Ticket erbeten, im Portal entschieden; Kolleg:innen sehen, wer schreibt, und werden aus der Notiz informiert", async ({ page, browser }) => {
  test.setTimeout(80_000);
  const title = unique("Server neu starten");
  await portalLogin(page, "mara@lindental.example");
  await page.getByRole("button", { name: "Anliegen melden" }).click();
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Der Server hängt.");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Absenden" }).click();
  await expect(heading(page, title)).toBeVisible();
  const id = /tickets\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const owner = await second(browser), tech = await second(browser);
  await login(owner, "inhaber@nordlicht.example");
  await owner.goto(`/#/tickets/${id}`);
  await openSection(owner, "Verlauf");
  await expect(heading(owner, title)).toBeVisible();
  await login(tech, "technik@nordlicht.example");
  await tech.goto(`/#/tickets/${id}`);
  await openSection(tech, "Verlauf");
  // Mitlesen: Das zweite Fenster sieht das erste sofort, das erste mit dem nächsten Takt
  await expect(tech.getByText(/hat dieses Ticket gerade offen/)).toBeVisible();
  await tech.getByRole("option", { name: "Interne Notiz" }).click();
  await tech.getByRole("textbox", { name: "Interne Notiz" }).fill("Kannst du kurz draufschauen?");
  await expect(owner.getByText(/schreibt gerade an diesem Ticket/)).toBeVisible({ timeout: 25_000 });
  const inform = tech.getByRole("combobox", { name: "Kolleg:innen informieren" });
  await inform.press("F4");
  await tech.getByRole("option").filter({ visible: true, hasNotText: /Notiz|Antwort|Alle|Nachrichten/ }).first().click();
  await tech.keyboard.press("Escape");
  await accessible(tech);
  await tech.getByRole("button", { name: "Notiz speichern", exact: true }).click();
  await expect(tech.getByText("Kannst du kurz draufschauen?")).toBeVisible();
  await expect(tech.getByRole("textbox", { name: "Interne Notiz" })).toHaveValue("");

  await owner.reload();
  await headerAction(owner, "Um Freigabe bitten");
  const form = mask(owner, "Um Freigabe bitten");
  await form.getByRole("textbox", { name: /freigeben/ }).fill("Dürfen wir heute um 18 Uhr neu starten?");
  await form.getByRole("button", { name: "An Kunden senden" }).click();
  await expect(owner.getByText("Wartet auf Entscheidung").first()).toBeVisible();
  await accessible(owner);

  await page.goto("/portal/");
  await expect(page.getByRole("link", { name: new RegExp(`${title}|Freigabe`) }).filter({ hasText: title }).first()).toContainText("Wir bitten um Ihre Freigabe");
  await page.goto(`/portal/#/tickets/${id}`);
  await expect(page.getByRole("heading", { name: "Wir bitten um Ihre Freigabe" })).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Genehmigen" }).click();
  await expect(page.getByRole("heading", { name: "Entschiedene Freigaben" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Genehmigen" })).toHaveCount(0);
  await accessible(page);

  await owner.reload();
  await expect(owner.getByText("Freigegeben", { exact: true })).toBeVisible();
  await expect(owner.getByText(/Freigabe erteilt: Dürfen wir/)).toBeVisible();
  await expect(owner.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText("In Bearbeitung");

  // Zurückstellen bis zu einem Termin
  await owner.getByRole("textbox", { name: "Nachricht" }).fill("Wir melden uns morgen früh.");
  await owner.getByRole("button", { name: "Senden und …" }).click();
  await owner.getByRole("menuitem", { name: /zurückstellen bis/ }).click();
  await mask(owner, /zurückstellen/).getByRole("button", { name: "Senden und zurückstellen" }).click();
  await expect(owner.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText(/Wartet|Wartend/);
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  await expect(owner.getByRole("button", { name: "Senden", exact: true })).toBeVisible();
  await accessible(owner);
  expectClean(page);
});

test("Antwortvorlage mit Folge und Rückfrage an den Hersteller; „Nächstes Ticket“ öffnet ein freies", async ({ page }) => {
  test.setTimeout(80_000);
  const name = unique("Nachfrage");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/templates");
  await page.locator("[id$='--replyTableAdd']").click();
  const form = mask(page);
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByRole("textbox", { name: /^Text/ }).fill("Wann erreichen wir Sie am besten?");
  await choose(page, form, "Nach dem Senden", "Auf Kunden warten");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toBeVisible();

  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Nächstes Ticket" }).click();
  await expect(page).toHaveURL(/tickets\/[0-9a-f-]{36}/);
  await openSection(page, "Verlauf");
  await page.getByRole("button", { name: "Antwortvorlagen" }).click();
  await page.getByRole("menuitem", { name }).click();
  await expect(page.getByRole("button", { name: "Senden und auf Kunden warten" })).toBeVisible();
  await page.getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.getByRole("button", { name: "Senden", exact: true })).toBeVisible();

  await headerAction(page, "Hersteller oder Dienstleister fragen");
  const ask = mask(page, "Hersteller oder Dienstleister fragen");
  await expect(ask.getByText(/Der Kunde sieht diese Rückfrage nicht/)).toBeVisible();
  await accessible(page);
  await ask.getByRole("button", { name: "Abbrechen" }).click();
  expectClean(page);
});
