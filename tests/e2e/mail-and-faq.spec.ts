import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, field, heading, login, portalLogin, unique, watch, popinRules } from "./helpers.ts";

// Häufige Fragen in beiden Oberflächen; E-Rechnungen aus dem Postfach und E-Mails zu internen Fristen einstellen
watch();
const SHOT = process.env.SHOT;
const shot = async (page: Page, name: string) => { if (SHOT) await page.screenshot({ path: `${SHOT}-${name}.png` }); };
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const seen = (page: Page, text: string) => page.getByText(text).filter({ visible: true }).first();

test("Häufige Fragen: Haken im Artikel, Antwort klappt auf, im Portal ganz oben", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Wie erreiche ich den Notdienst?");
  await page.goto("/#/knowledge/edit/new");
  await field(page, "Betreff").fill(title);
  await page.getByRole("textbox", { name: "Text (Markdown)" }).fill("Unter der **Notfallnummer** auf Ihrem Vertrag.");
  await page.getByRole("tab", { name: "Einstellungen" }).click();
  await page.getByRole("combobox", { name: "Sichtbarkeit" }).press("F4");
  await page.getByRole("option", { name: "Alle Kunden" }).click();
  await page.getByRole("checkbox", { name: /Häufige Fragen/ }).click();
  await shot(page, "haken");
  await page.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("button", { name: "Zur Prüfung geben" }).click();
  await page.getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(page.getByRole("button", { name: "Veröffentlichen" })).toHaveCount(0);

  await page.goto("/#/knowledge");
  await page.getByRole("button", { name: "Häufige Fragen" }).click();
  await expect(heading(page, "Häufige Fragen")).toBeVisible();
  const question = page.getByRole("button", { name: title });
  await expect(question).toHaveAttribute("aria-expanded", "false");
  await question.click();
  await expect(seen(page, "Notfallnummer")).toBeVisible();
  await shot(page, "web");
  await accessible(page);
  const search = page.getByRole("searchbox", { name: "Fragen durchsuchen" });
  await search.fill("passwort postfach");
  await expect(question).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Passwort für das E-Mail-Postfach ändern" })).toBeVisible();
  await search.fill("gibtesnicht");
  await expect(seen(page, "Nichts gefunden")).toBeVisible();
  await accessible(page);

  const customer = await (await browser.newContext()).newPage();
  await portalLogin(customer, "mara@lindental.example");
  await customer.goto("/portal/#/knowledge");
  await expect(customer.getByRole("heading", { name: "Häufige Fragen" })).toBeVisible();
  await expect(customer.getByRole("heading", { name: "Weitere Anleitungen" })).toBeVisible();
  await customer.locator("#knowledge--faq").getByRole("button", { name: title }).click();
  await expect(seen(customer, "Notfallnummer")).toBeVisible();
  await expect(customer.getByRole("button", { name: title })).toHaveCount(1);
  await shot(customer, "portal");
  await accessible(customer);
  expectClean(page);
});

test("Einstellungen: E-Rechnungen übernehmen und E-Mail zu internen Fristen", async ({ page }) => {
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/communication/incoming");
  const take = page.getByRole("checkbox", { name: /Lesbare E-Rechnungen/ });
  await expect(take).not.toBeChecked();
  await take.click();
  await shot(page, "postfach");
  await page.getByRole("button", { name: "Sichern" }).filter({ visible: true }).click();
  await expect(page.getByRole("button", { name: "Sichern" }).filter({ visible: true })).toBeDisabled();
  await page.reload();
  await expect(take).toBeChecked();
  await take.click();
  await page.getByRole("button", { name: "Sichern" }).filter({ visible: true }).click();
  await expect(page.getByRole("button", { name: "Sichern" }).filter({ visible: true })).toBeDisabled();
  await accessible(page);
  await page.goto("/#/notifications?tab=settings");
  await expect(seen(page, "Interne Frist überschritten")).toBeVisible();
  await shot(page, "hinweise");
  expectClean(page);
});
