import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, login, mask, popinRules, portalLogin, unique, watch } from "./helpers.ts";

// Gruppen, Dienst im Einzelnen, Archiv, Wartungskalender, Vorlagen und Nachbetrachtung. Versand, Bestätigung und Feed prüft apps/api/test/status-page.test.ts
watch();
test.slow();
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png`, fullPage: true }); } };
const axe = async (page: Page) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 4)])).toEqual([]);
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const dialog = (page: Page) => mask(page).last();
const narrow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const choose = async (page: Page, label: string, option: string) => { await dialog(page).getByRole("combobox", { name: new RegExp(`^${label}`) }).first().press("Alt+ArrowDown"); await page.getByRole("option", { name: option }).click(); };

for (const scheme of ["light", "dark"] as const) test(`Kunde: Gruppen, Dienst im Einzelnen, Kalender und Archiv (${scheme})`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/status");
  const group = page.getByRole("button", { name: "Anwendungen", exact: true }), service = page.getByRole("button", { name: "E-Mail-Dienst", exact: true });
  await expect(service).toBeVisible();
  // Eine Gruppe ohne Störung klappt zu und bleibt es nach dem Neuladen
  if (await group.count()) {
    await group.click();
    await expect(service).toHaveCount(0);
    await page.reload();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(service).toHaveCount(0);
    await group.click();
  }
  await service.click();
  await expect(page.getByRole("heading", { name: "Ausfälle der letzten 90 Tage" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Antwortzeit" })).toBeVisible();
  await expect(page.getByText(/1 Std\. und 35 Min\.|1 Std\., 35 Min\.|1 Std\. 35 Min\./).first()).toBeVisible();
  // Archiv: Der ältere Monat lädt beim Aufklappen, die freigegebene Nachbetrachtung steht dabei
  await expect(page.getByRole("heading", { name: "Vergangene Störungen und Wartungen" })).toBeVisible();
  // Jeder geöffnete Monat fällt aus der Auswahl, deshalb immer den ersten geschlossenen
  const closed = page.locator("section").filter({ has: page.getByRole("heading", { name: "Vergangene Störungen und Wartungen" }) }).getByRole("button", { expanded: false });
  for (let left = await closed.count(); left > 0; left--) { await closed.first().click(); await expect(closed).toHaveCount(left - 1); }
  await expect(page.getByText("Ein Protokoll war unbemerkt gewachsen", { exact: false }).last()).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /In den Kalender übernehmen ?: Wartung des E-Mail-Dienstes/ }).first().click();
  expect((await download).suggestedFilename()).toBe("wartung.ics");
  await shot(page, `portal-${scheme}`);
  await axe(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, `portal-phone-${scheme}`);
  expect(await narrow(page)).toBe(true);
  await axe(page);
  expectClean(page);
});

test("Team: Gruppe und Vorlage anlegen, Meldung aus Vorlage, Nachbetrachtung veröffentlichen, Monatsbericht", async ({ page, browser }) => {
  const group = unique("Gruppe"), template = unique("Vorlage"), title = unique("Telefon gestört"), cause = unique("Kabelschaden");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/status?tab=setup");
  await button(page, "Gruppe anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(group);
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: new RegExp(group) })).toBeVisible();
  await button(page, "Vorlage anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name der Vorlage" }).fill(template);
  await dialog(page).getByRole("textbox", { name: "Titel" }).fill(title);
  await dialog(page).getByRole("textbox", { name: "Mitteilung" }).fill("Die Telefone sind zurzeit nicht erreichbar.");
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: new RegExp(template) })).toBeVisible();
  await shot(page, "setup");
  await axe(page);

  await page.getByRole("tab", { name: "Übersicht" }).click();
  await button(page, "Aus Vorlage").click();
  await dialog(page).getByRole("option", { name: new RegExp(template) }).or(dialog(page).getByText(template)).first().click();
  await expect(dialog(page).getByRole("textbox", { name: "Titel" })).toHaveValue(title);
  await expect(dialog(page).getByRole("textbox", { name: "Mitteilung" })).toHaveValue(/nicht erreichbar/);
  await button(page, "Sichern").click();
  const row = page.getByRole("row").filter({ hasText: title });
  await row.getByRole("button", { name: "Update schreiben" }).click();
  await choose(page, "Status", "Gelöst");
  await dialog(page).getByRole("textbox", { name: "Mitteilung" }).fill("Alles läuft wieder.");
  await dialog(page).getByRole("button", { name: "Update schreiben" }).click();
  await row.getByRole("button", { name: "Nachbetrachtung" }).click();
  await dialog(page).getByRole("textbox", { name: "Ursache" }).fill(cause);
  await dialog(page).getByRole("textbox", { name: "Maßnahmen" }).fill("Leitung doppelt gelegt.");
  await dialog(page).getByRole("checkbox", { name: /Veröffentlichen/ }).click();
  await shot(page, "review");
  await button(page, "Sichern").click();
  await expect(page.getByText(cause)).toBeVisible();
  await shot(page, "overview");
  await axe(page);
  const mara = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await portalLogin(mara, "mara@lindental.example");
  await mara.goto("/portal/#/status");
  await expect(mara.getByText(cause)).toBeVisible();

  await page.getByRole("tab", { name: "Überwachung" }).click();
  await button(page, "Monatsbericht").click();
  const download = page.waitForEvent("download");
  await button(page, "CSV herunterladen").click();
  expect((await download).suggestedFilename()).toMatch(/^verfuegbarkeit-\d{4}-\d\d\.csv$/);
  // Aufgeräumt; die Gruppe verschwindet ohne Folgen für Dienste
  await page.getByRole("tab", { name: "Einrichtung" }).click();
  for (const name of [group, template]) {
    // Die Tabelle zeichnet sich nach dem ersten Löschen neu; ein Klick mitten hinein geht verloren
    const ask = page.getByRole("alertdialog").getByRole("button", { name: "OK" });
    await expect(async () => {
      if (!(await ask.isVisible())) await page.getByRole("row", { name: new RegExp(name) }).getByRole("button", { name: "Löschen" }).click({ timeout: 3_000 });
      await expect(ask).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await ask.click();
    await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);
  }
  expectClean(page);
});

test("Öffentliche Seite: Anmeldung per E-Mail und Seite hinter dem Link", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/status?tab=setup");
  await expect(button(page, "Einschalten").or(button(page, "Ausschalten"))).toBeVisible();
  if (await button(page, "Einschalten").isVisible()) await button(page, "Einschalten").click();
  const link = page.locator("[id$=publicUrl]");
  await expect(link).toHaveAttribute("href", /status-page/);
  await expect(page.getByRole("heading", { name: /^E-Mail-Abonnenten der öffentlichen Seite/ })).toBeVisible();
  await axe(page);
  const guest = await (await browser.newContext({ locale: "de-DE", viewport: { width: 390, height: 844 } })).newPage(), address = (await link.getAttribute("href"))!.replace(/^https?:\/\/[^/]+/, "");
  await guest.goto(address);
  await expect(guest.getByRole("link", { name: "Atom-Feed" })).toBeVisible();
  // Ohne echten Versand gibt es die Schaltfläche nicht
  await expect(guest.getByRole("button", { name: "Per E-Mail informieren" })).toHaveCount(0);
  // Der Test versendet nichts: Nur die Antworten zum Versand sind hier nachgestellt
  await guest.route(/\/public\/status\/[\w-]{43}$/, async (route) => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json() as object, subscribe: true } }); });
  let sent: unknown;
  await guest.route(/\/subscription$/, async (route) => { sent = route.request().postDataJSON(); await route.fulfill({ status: 202, json: { accepted: true } }); });
  await guest.reload();
  await guest.getByRole("button", { name: "Per E-Mail informieren" }).click();
  await guest.getByRole("textbox", { name: "E-Mail-Adresse" }).fill("gast@fremd.example");
  await shot(guest, "subscribe");
  await axe(guest);
  await guest.getByRole("dialog").getByRole("button", { name: "Anmelden" }).click();
  await expect(guest.getByText(/Bitte sehen Sie in Ihr Postfach/)).toBeVisible();
  expect(sent).toEqual({ email: "gast@fremd.example", language: "de" });
  await shot(guest, "public-phone");
  expect(await narrow(guest)).toBe(true);
  await axe(guest);

  await guest.route(/\/status-mail\/open$/, (route) => route.fulfill({ json: { company: "Nordlicht IT-Service", confirmed: false } }));
  await guest.route(/\/status-mail\/confirm$/, (route) => route.fulfill({ status: 204 }));
  await guest.goto(`/portal/#/status-mail/${"a".repeat(43)}`);
  await axe(guest);
  await guest.getByRole("button", { name: "Anmeldung bestätigen" }).click();
  await expect(guest.getByText(/Die Anmeldung ist bestätigt/)).toBeVisible();
  await guest.unroute(/\/status-mail\/open$/);
  await guest.goto(`/portal/#/status-mail/${"b".repeat(43)}`);
  await expect(guest.getByText(/Dieser Link gilt nicht mehr/)).toBeVisible();
  expectClean(page);
});

test("Zentrale: Lage im Haus, Anwendung aufnehmen, feste Adresse /status", async ({ page, browser }) => {
  const name = unique("Lagerprogramm");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/status");
  await expect(page.getByRole("tab", { name: "Zentrale" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: /^Offene Probleme/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Kunden und eigene Anwendungen/ })).toBeVisible();
  await expect(page.getByText("Datenbank", { exact: true })).toBeVisible();
  await axe(page);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await narrow(page)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  // Der Name ist im Test nicht auflösbar: Vorschläge kommen trotzdem, vorausgewählt ist nur Erreichbares
  await button(page, "Anwendung aufnehmen").click();
  await dialog(page).getByRole("textbox", { name: "Adresse" }).fill("lager.invalid");
  await button(page, "Prüfungen vorschlagen").click();
  const check = dialog(page).getByRole("checkbox", { name: /lager\.invalid:/ });
  await expect(check.first()).toBeVisible({ timeout: 20_000 });
  await expect(check.first()).not.toBeChecked();
  await axe(page);
  await dialog(page).getByRole("textbox", { name: "Name auf der Statusseite" }).fill(name);
  await dialog(page).getByRole("checkbox", { name: /auch ohne Anmeldung/ }).click();
  await check.first().click();
  const made = page.waitForResponse((r) => r.url().endsWith("/monitors/bundle"));
  await button(page, "Überwachung starten").click();
  const { componentId, value } = await (await made).json() as { componentId: string; value: { id: string }[] };
  expect(value).toHaveLength(1);
  await page.getByRole("tab", { name: "Einrichtung" }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  // Aufräumen, damit andere Tests keinen Ausfall sehen
  expect(componentId).toBeTruthy();
  const gone = await page.evaluate(async (id) => {
    const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!, one = `/api/v1/itsm/monitors/${id}`;
    const { version } = await (await fetch(one)).json() as { version: number };
    return (await fetch(one, { method: "DELETE", headers: { "x-csrf-token": token, "if-match": `W/"${version}"` } })).status;
  }, value[0]!.id);
  expect(gone).toBe(204);

  await expect(button(page, "Einschalten").or(button(page, "Ausschalten"))).toBeVisible();
  if (await button(page, "Einschalten").isVisible()) await button(page, "Einschalten").click();
  const fixed = page.getByRole("checkbox", { name: /festen/ });
  await expect(fixed).toBeVisible();
  if (!await fixed.isChecked()) await fixed.click();
  await expect(page.locator("[id$=publicMainUrl]")).toHaveAttribute("href", /\/status$/);
  const guest = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await guest.goto("/status");
  await expect(guest.getByRole("heading", { level: 1, name: "Status der Dienste" })).toBeVisible();
  await expect(guest.getByText(name)).toHaveCount(0);
  await axe(guest);
  await guest.setViewportSize({ width: 390, height: 844 });
  expect(await narrow(guest)).toBe(true);
  await guest.context().close();
  expectClean(page);
});
