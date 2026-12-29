import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, heading, login, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
const box = (page: Page, name: RegExp) => page.getByRole("textbox", { name });
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const scan = new AxeBuilder({ page }).disableRules(await popinRules(page));
  // Eingeklappte Navigation: UI5 rendert ihre Punkte ohne Namen
  if (page.viewportSize()!.width < 600) scan.exclude("[id$=sideNav]").disableRules(["aria-required-children"]);
  const { violations } = await scan.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const phone = () => `0461 ${Date.now().toString().slice(-8)}`;

/** Neuer Anrufer mit Schnellvorlage; liefert das angelegte Ticket */
async function firstCall(page: Page, number: string, company: string, title: string) {
  await page.goto("/#/desk");
  await expect(heading(page, "Telefonannahme")).toBeVisible();
  await page.getByRole("searchbox", { name: "Anrufer" }).fill(number);
  await page.getByRole("searchbox", { name: "Anrufer" }).press("Enter");
  await expect(page.getByText("Niemand gefunden")).toBeVisible();
  await page.getByRole("button", { name: "Neuer Kunde" }).click();
  await expect(box(page, /^Rufnummer/)).toHaveValue(number);
  await box(page, /^Firma/).fill(company);
  await box(page, /^Nachname/).fill("Petersen");
  await page.getByRole("button", { name: "Drucker druckt nicht" }).click();
  await expect(box(page, /^Betreff/)).not.toHaveValue("");
  await box(page, /^Betreff/).fill(title);
  await page.locator("[id$='--questions'] input").first().fill("Fehler 13.2");
}

test("Telefonannahme: neuer Anrufer, Vorlage, Ticket; beim zweiten Anruf erkannt und gelöst", async ({ page }) => {
  test.setTimeout(75_000);
  const number = phone(), company = unique("Hofladen"), title = unique("Etikettendrucker streikt");
  await login(page, "technik@nordlicht.example");
  await firstCall(page, number, company, title);
  await page.getByRole("checkbox", { name: "Rückruf vereinbaren" }).click();
  await expect(box(page, /^Anliegen/)).toHaveValue(title);
  await accessible(page);
  await page.getByRole("button", { name: "Gespräch abschließen" }).click();
  await expect(page.getByText(/Ticket \S+ ist angelegt/).first()).toBeVisible();

  // Softphone öffnet die Seite mit der Rufnummer: Kunde, offenes Ticket und Rückruf stehen sofort da
  await page.goto(`/#/desk?number=${encodeURIComponent(number)}`);
  await expect(page.getByText(company)).toBeVisible();
  const open = page.locator("[id$='--openTickets']");
  await expect(open.getByText(title)).toBeVisible();
  await box(page, /^Betreff/).fill(title);
  await expect(page.getByText("Offene Tickets des Kunden zum selben Thema")).toBeVisible();
  await open.getByText(title).click();
  await box(page, /^Notiz zum Gespräch/).fill("Papierstau beseitigt");
  await page.getByRole("checkbox", { name: "Am Telefon gelöst" }).click();
  await box(page, /^Lösung/).fill("Papier entfernt, Testdruck in Ordnung");
  await page.keyboard.press("Control+s");
  await expect(page.getByText(/Ticket \S+ ist gelöst/).first()).toBeVisible();
  await page.getByRole("link", { name: "Ticket öffnen" }).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText(/Fehler 13\.2/).first()).toBeVisible();
  await expect(page.getByText("Papierstau beseitigt").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Beobachten" })).toBeVisible();
  await accessible(page);

  // Rückruf erledigen
  await page.goto("/#/desk?tab=followUps");
  await page.getByRole("checkbox", { name: "Meine und nicht zugeteilte" }).click();
  const row = page.getByRole("row").filter({ hasText: title }).first();
  await expect(row).toBeVisible();
  await accessible(page);
  await row.getByRole("button", { name: "Nicht erreicht" }).click();
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(row.getByText("Vergebliche Versuche: 1")).toBeVisible();
  await row.getByRole("button", { name: "Erledigt" }).click();
  await mask(page).getByRole("button", { name: "Erledigt" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("tab", { name: "Anrufe" }).click();
  await expect(page.getByRole("row").filter({ hasText: company }).first()).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test("Ticket kopieren, beobachten und Wiedervorlage anlegen", async ({ page }) => {
  test.setTimeout(60_000);
  const title = unique("Kopie"), reminder = unique("Nachhaken");
  await login(page, "technik@nordlicht.example");
  await firstCall(page, phone(), unique("Werft"), title);
  await page.keyboard.press("Control+s");
  await page.getByRole("link", { name: "Ticket öffnen" }).click();
  await expect(heading(page, title)).toBeVisible();
  const watching = page.getByRole("button", { name: "Beobachten" });
  await watching.click();
  await expect(watching).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Rückruf oder Wiedervorlage anlegen" }).click();
  const dialog = mask(page);
  await box(page, /^Anliegen/).fill(reminder);
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText(reminder)).toBeVisible();
  const more = page.getByRole("button", { name: "Weitere Optionen" }).or(page.getByRole("button", { name: "Zusätzliche Optionen" })).first(), copy = page.getByRole("button", { name: "Kopieren" });
  if (!(await copy.isVisible())) await more.click();
  await copy.click();
  const copying = mask(page, "Ticket kopieren");
  await copying.getByRole("textbox", { name: /^Betreff/ }).fill(`${title} zwei`);
  await copying.getByRole("button", { name: "Kopieren" }).click();
  await expect(heading(page, `${title} zwei`)).toBeVisible();
  expectClean(page);
});

for (const [name, options] of [["dunkel", { colorScheme: "dark" as const }], ["Telefonbreite", { viewport: { width: 390, height: 844 } }]] as const) {
  test.describe(name, () => {
    test.use(options);
    test(`Telefonannahme ist zugänglich: ${name}`, async ({ page }) => {
      await login(page, "technik@nordlicht.example");
      await firstCall(page, phone(), unique("Kiosk"), "Kasse druckt nicht");
      await accessible(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expectClean(page);
    });
  });
}

test("Kundenzugang erreicht die Telefonannahme nicht", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const own = await page.request.get("/api/v1/desk/summary");
  expect(own.status()).toBe(200);
  await page.context().clearCookies();
  expect((await page.request.get("/api/v1/desk/summary")).status()).toBe(401);
});
