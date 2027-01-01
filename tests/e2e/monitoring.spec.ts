import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, login, mask, popinRules, portalLogin, problems, unique, watch } from "./helpers.ts";

// Ohne fremde Ziele: Die Webseite wird pausiert angelegt, das Lebenszeichen meldet der Test selbst. Die Netzprüfungen testet apps/api/test/monitoring.test.ts
watch();
test.slow();
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png`, fullPage: true }); } };
const axe = async (page: Page) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 4)])).toEqual([]);
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const choose = async (page: Page, label: string, option: string | RegExp) => { await mask(page).last().getByRole("combobox", { name: new RegExp(`^${label}`) }).first().press("Alt+ArrowDown"); await page.getByRole("option", { name: option }).click(); };
const narrow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("Prüfung anlegen, ändern, löschen; Lebenszeichen melden", async ({ page }) => {
  const name = unique("Webshop"), beat = unique("Sicherung");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/status");
  await page.getByRole("tab", { name: "Überwachung" }).click();
  await expect(page.getByRole("row", { name: /Webmail/ }).getByText("Pausiert")).toBeVisible();
  await button(page, "Prüfung anlegen").click();
  const form = mask(page).last();
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await axe(page);
  await form.getByRole("textbox", { name: "Ziel" }).fill("https://10.0.0.1/");
  await button(page, "Sichern").click();
  await expect(page.getByText(/nicht erlaubt|gesperrt|öffentlich/i).first()).toBeVisible();
  const ok = page.getByRole("alertdialog").getByRole("button").first();
  if (await ok.isVisible()) await ok.click();
  await form.getByRole("textbox", { name: "Ziel" }).fill("https://shop.example.com/");
  await page.keyboard.press("Tab"); // schließt den Hinweis am Feld
  await form.getByRole("checkbox", { name: /Prüfung läuft/ }).click();
  await choose(page, "Kunde", /Lindental/);
  await expect(form.getByRole("checkbox", { name: /Bei Ausfall Ticket/ })).toBeVisible();
  await shot(page, "form");
  await button(page, "Sichern").click();
  await page.getByText(name).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.locator("[id$='monitor--state']")).toContainText("Pausiert");
  await expect(page.getByText("Bisher kein Ausfall")).toBeVisible();
  await expect(button(page, "Jetzt prüfen")).toHaveCount(0);
  await button(page, "Bearbeiten").click();
  await mask(page).last().getByRole("textbox", { name: "Name" }).fill(`${name} neu`);
  await button(page, "Sichern").click();
  await expect(page.getByRole("heading", { level: 1, name: `${name} neu` })).toBeVisible();
  const more = page.getByRole("button", { name: "Zusätzliche Optionen" }).filter({ visible: true });
  if (!(await button(page, "Löschen").isVisible())) await more.first().click();
  await button(page, "Löschen").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("tab", { name: "Überwachung", selected: true })).toBeVisible();
  await expect(page.getByText(`${name} neu`).filter({ visible: true })).toHaveCount(0);

  await button(page, "Prüfung anlegen").click();
  await mask(page).last().getByRole("textbox", { name: "Name" }).fill(beat);
  await choose(page, "Art", "Lebenszeichen");
  await expect(mask(page).last().getByRole("textbox", { name: "Ziel" })).toHaveCount(0);
  await button(page, "Sichern").click();
  const once = page.getByRole("dialog", { name: "Adresse für das Lebenszeichen" }), url = await once.getByRole("textbox").inputValue();
  expect(url).toMatch(/\/api\/v1\/public\/heartbeat\/[\w-]{43}$/);
  await shot(page, "address");
  await axe(page);
  await once.getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByRole("row", { name: new RegExp(beat) }).getByText("Noch nicht geprüft")).toBeVisible();
  expect(await (await page.request.get(url.replace(/^https?:\/\/[^/]+/, ""))).json()).toEqual({ ok: true });
  await page.getByText(beat).click();
  await expect(page.locator("[id$='monitor--state']")).toContainText("Erreichbar");
  // Aufgeräumt, damit die Prüfung in wiederverwendeten Daten nicht später als ausgefallen gilt
  if (!(await button(page, "Löschen").isVisible())) await more.first().click();
  await button(page, "Löschen").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("Prüfung gelöscht")).toBeVisible();
  // Die eine Ablehnung war das gesperrte Ziel
  expect(problems.get(page)).toEqual([expect.stringMatching(/^422 .*\/monitors$/)]);
});

for (const scheme of ["light", "dark"] as const) test(`Verlauf intern und auf den Statusseiten (${scheme})`, async ({ page, browser }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/status?tab=overview");
  await expect(page.getByRole("img", { name: /Verfügbarkeit der letzten 90 Tage: 99,\d+\s%\. Tage mit Ausfall: 2/ })).toBeVisible();
  await shot(page, `overview-${scheme}`);
  await axe(page);
  await page.getByRole("tab", { name: "Überwachung" }).click();
  await expect(page.getByRole("row", { name: /Webmail/ })).toBeVisible();
  await expect(button(page, "Prüfung anlegen")).toHaveCount(0);
  await shot(page, `list-${scheme}`);
  await axe(page);
  await page.getByText("Webmail", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ausfälle (2)" })).toBeVisible();
  await shot(page, `detail-${scheme}`);
  await axe(page);
  expect(await narrow(page)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, `detail-phone-${scheme}`);
  expect(await narrow(page)).toBe(true);
  expectClean(page);

  const customer = await (await browser.newContext({ locale: "de-DE", colorScheme: scheme })).newPage();
  await portalLogin(customer, "mara@lindental.example");
  await customer.goto("/portal/#/status");
  await expect(customer.getByRole("img", { name: /E-Mail-Dienst: Verfügbarkeit der letzten 90 Tage 99,\d+/ })).toBeVisible();
  await customer.getByText("Tage mit Ausfall (2)").click();
  await expect(customer.getByText("keine Daten", { exact: true }).nth(3)).toHaveCount(0);
  await expect(customer.getByText(/webmail\.nordlicht/)).toHaveCount(0);
  await shot(customer, `portal-${scheme}`);
  await axe(customer);
  await customer.setViewportSize({ width: 390, height: 844 });
  await shot(customer, `portal-phone-${scheme}`);
  expect(await narrow(customer)).toBe(true);
});

test("Öffentliche Statusseite zeigt die Verfügbarkeit ohne Ziel und Prüfungsnamen", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/itsm/status-page")), page.goto("/#/status?tab=setup")]);
  await page.waitForTimeout(500);
  await expect(button(page, "Einschalten").or(button(page, "Ausschalten"))).toBeVisible();
  if (await button(page, "Einschalten").isVisible()) await button(page, "Einschalten").click();
  const link = page.locator("[id$=publicUrl]");
  await expect(link).toHaveAttribute("href", /status-page/);
  // Der Dienst mit Verlauf wird für diesen Test öffentlich
  await page.getByRole("row", { name: /^E-Mail-Dienst/ }).click();
  const open = mask(page).last().getByRole("checkbox", { name: /ohne Anmeldung/ });
  if (!(await open.isChecked())) await open.click();
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: /^E-Mail-Dienst/ }).getByText("Öffentlich")).toBeVisible();
  const guest = await (await browser.newContext({ locale: "de-DE", viewport: { width: 390, height: 844 } })).newPage();
  await guest.goto((await link.getAttribute("href"))!.replace(/^https?:\/\/[^/]+/, ""));
  await expect(guest.getByRole("img", { name: /E-Mail-Dienst: Verfügbarkeit/ })).toBeVisible();
  await expect(guest.getByText(/Webmail|webmail/)).toHaveCount(0);
  await shot(guest, "public-phone");
  await axe(guest);
  expect(await narrow(guest)).toBe(true);
});
