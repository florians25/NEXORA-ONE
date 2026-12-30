import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, heading, internal, login, mask, openSection, popinRules, portalLogin, unique, watch } from "./helpers.ts";

watch();

const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
const accessible = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};

test("Büro: Materialanforderung mit Artikel und freiem Text anlegen, zuordnen und besorgen", async ({ page }) => {
  test.setTimeout(120_000);
  const special = unique("Spezialpapier");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Ticket anlegen" }).click();
  const form = mask(page);
  await expect(async () => {
    await form.getByRole("textbox", { name: "Kunde" }).fill("Voss");
    await page.getByRole("option", { name: /Kanzlei Voss/ }).click({ timeout: 3000 });
  }).toPass();
  await expect(form.getByText("Kundenübersicht")).toBeVisible();
  await form.getByRole("option", { name: "Material", exact: true }).click();
  const article = form.getByRole("textbox", { name: /^Artikel oder Bezeichnung/ });
  await article.first().fill("412005");
  await article.first().press("Enter");
  await expect(article.first()).toHaveValue(/Wärmeleitpaste/);
  await form.getByRole("button", { name: "Weitere Position" }).click();
  await article.nth(1).fill(special);
  await article.nth(1).press("Tab");
  await form.getByRole("textbox", { name: /^Menge/ }).nth(1).fill("3");
  await form.getByRole("textbox", { name: "Nur für das Team sichtbar" }).fill("Vor Ort gemeldet");
  await accessible(page);
  await shot(page, "maske");
  await form.getByRole("button", { name: "Ticket anlegen" }).click();

  // Ohne eigenen Betreff nennt das Ticket die erste Position
  await expect(heading(page, "Material: Wärmeleitpaste 4 g")).toBeVisible();
  const card = page.locator("[id$=materialCard]");
  await expect(card.getByText("1 Stück Wärmeleitpaste 4 g")).toBeVisible();
  await expect(card.getByText(`3 ${special}`)).toBeVisible();
  await expect(card.getByText("Artikel fehlt")).toBeVisible();
  await expect(page.getByText("Vor Ort gemeldet").filter({ visible: true }).first()).toBeVisible();
  await accessible(page);
  await shot(page, "ticket");

  // Freien Text einem Artikel zuordnen, dann alles in einem Zug besorgen
  await card.getByRole("listitem").filter({ hasText: special }).getByRole("button", { name: "Bearbeiten" }).click();
  const edit = mask(page, "Material bearbeiten"), product = edit.getByRole("combobox", { name: /Artikel/ }).or(edit.getByRole("textbox", { name: /Artikel/ })).first();
  await expect(product).toHaveValue(special);
  await product.fill("");
  await product.pressSequentially("Fixiereinheit MX", { delay: 15 });
  await page.getByRole("option", { name: /Fixiereinheit MX 450/ }).or(page.getByRole("row", { name: /Fixiereinheit MX 450/ })).first().click();
  await edit.getByRole("button", { name: "Sichern", exact: true }).click();
  await expect(card.getByText("Artikel fehlt")).toBeHidden();
  await card.getByRole("button", { name: "Besorgen" }).click();
  // Weiter geht es unter „Teile“, die Positionen nennen den Auftrag
  await expect(page.locator("[id$=partsFlow]").getByRole("row").filter({ hasText: "Wärmeleitpaste" })).toBeVisible();
  await shot(page, "besorgt");
  await openSection(page, "Daten");
  await expect(card.getByText("Im Auftrag")).toHaveCount(2);
  await expect(card.getByRole("link", { name: /^20\d{5}$/ }).first()).toBeVisible();
  expectClean(page);
});

test("Anlegen und nächstes erfassen: Kunde bleibt stehen, der Rest beginnt neu", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Ticket anlegen" }).click();
  const form = mask(page), subject = form.getByRole("textbox", { name: "Betreff" });
  await expect(async () => {
    await form.getByRole("textbox", { name: "Kunde" }).fill("Voss");
    await page.getByRole("option", { name: /Kanzlei Voss/ }).click({ timeout: 3000 });
  }).toPass();
  const first = unique("Erste Meldung"), second = unique("Zweite Meldung");
  await subject.fill(first);
  await form.getByRole("textbox", { name: "Beschreibung" }).fill("Kommt sporadisch vor.");
  await form.getByRole("button", { name: "Anlegen und nächstes erfassen" }).click();
  await expect(subject).toHaveValue("");
  await expect(form.getByRole("textbox", { name: "Kunde" })).toHaveValue(/Kanzlei Voss/);
  await subject.fill(second);
  await form.getByRole("textbox", { name: "Beschreibung" }).fill("Ebenfalls gemeldet.");
  await form.getByRole("button", { name: "Ticket anlegen" }).click();
  await expect(heading(page, second)).toBeVisible();
  await page.goto("/#/tickets");
  await expect(page.getByText(first).filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Kundenportal: Material anfordern, prüfen, absenden; das Team sieht die Positionen", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const toner = unique("Toner schwarz");
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/tickets/new");
  await page.getByText("Material anfordern").click();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Artikel oder Bezeichnung" })).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("textbox", { name: "Artikel oder Bezeichnung" }).fill(toner);
  await page.getByRole("button", { name: "Weitere Position" }).click();
  await page.getByRole("textbox", { name: "Artikel oder Bezeichnung" }).nth(1).fill("Druckerpapier A4");
  await page.getByRole("textbox", { name: "Menge" }).nth(1).fill("2,5");
  await page.getByRole("combobox", { name: "Für Gerät" }).first().selectOption({ index: 1 });
  await accessible(page);
  await shot(page, "portal");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lieferung und Dringlichkeit" })).toBeVisible();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByText("2,5 × Druckerpapier A4")).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Absenden" }).click();
  await expect(heading(page, `Material: ${toner}`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Angefordertes Material" })).toBeVisible();
  await expect(page.getByText("2,5 Druckerpapier A4")).toBeVisible();
  await accessible(page);
  await shot(page, "portal-ticket");
  expectClean(page);

  const office = await (await browser.newContext()).newPage();
  await login(office, "inhaber@nordlicht.example");
  await office.goto(internal(page));
  const card = office.locator("[id$=materialCard]");
  await expect(card.getByText(`1 ${toner}`)).toBeVisible();
  await expect(card.getByText("Artikel fehlt")).toHaveCount(2);
});
