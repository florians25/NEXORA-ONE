import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, login, portalLogin, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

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

test("Öffentliche Statusseite: einschalten, veröffentlichen, ohne Anmeldung lesen, Adresse erneuern", async ({ page, browser }) => {
  const service = unique("Hosting"), title = unique("Webserver langsam"), hidden = unique("Nur für Kunden");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/status?tab=setup");
  await expect(page.getByRole("heading", { name: "Öffentliche Statusseite" })).toBeVisible();
  await expect(button(page, "Einschalten").or(button(page, "Ausschalten"))).toBeVisible();
  if (await button(page, "Einschalten").isVisible()) await button(page, "Einschalten").click();
  const link = page.locator("[id$=publicUrl]");
  await expect(link).toHaveAttribute("href", /\/portal\/#\/status-page\/[\w-]{43}$/);
  const address = (await link.getAttribute("href"))!.replace(/^https?:\/\/[^/]+/, "");

  await button(page, "Dienst anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(service);
  await dialog(page).getByRole("checkbox", { name: /ohne Anmeldung/ }).click();
  await shot(page, "service");
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: new RegExp(service) }).getByText("Öffentlich")).toBeVisible();

  await page.getByRole("tab", { name: "Übersicht" }).click();
  for (const [name, open] of [[title, true], [hidden, false]] as const) {
    await button(page, "Statusmeldung anlegen").click();
    await dialog(page).getByRole("textbox", { name: "Titel" }).fill(name);
    await dialog(page).getByRole("combobox", { name: "Dienste" }).fill(service);
    await page.getByRole("option", { name: service }).click();
    await page.keyboard.press("Tab");
    await dialog(page).getByRole("textbox", { name: "Mitteilung" }).fill("Seiten laden verzögert. Wir arbeiten daran.");
    await expect(dialog(page).getByRole("checkbox", { name: "Für alle Kunden sichtbar" })).toBeChecked();
    await expect(dialog(page).getByRole("checkbox", { name: /ohne Anmeldung/ })).not.toBeChecked();
    if (open) { await dialog(page).getByRole("checkbox", { name: /ohne Anmeldung/ }).click(); await shot(page, "event"); }
    await button(page, "Sichern").click();
    await expect(page.getByRole("row", { name: new RegExp(name) }).getByText(open ? "Öffentlich" : "Alle Kunden")).toBeVisible();
  }
  await shot(page, "team");
  await axe(page);

  const guest = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await guest.goto(address);
  await expect(guest.getByRole("heading", { level: 1, name: "Status der Dienste" })).toBeVisible();
  await expect(guest.getByRole("heading", { name: title })).toBeVisible();
  await expect(guest.getByText(service).first()).toBeVisible();
  await expect(guest.getByText(hidden)).toHaveCount(0);
  await expect(guest.locator("meta[name=robots]")).toHaveAttribute("content", "noindex, nofollow");
  expect(guest.url()).toContain(address);
  await shot(guest, "public");
  await axe(guest);
  await guest.setViewportSize({ width: 390, height: 800 });
  await shot(guest, "public-phone");
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const json = await guest.request.get((await guest.getByRole("link", { name: "Als Daten abrufen (JSON)" }).getAttribute("href"))!);
  expect(json.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  expect((await json.json() as { events: { title: string }[] }).events.map((e) => e.title)).toContain(title);

  await page.getByRole("tab", { name: "Einrichtung" }).click();
  await button(page, "Adresse erneuern").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Adresse erneuern" }).click();
  await expect(link).not.toHaveAttribute("href", new RegExp(address.replace(/[/#]/g, "\\$&")));
  await guest.reload();
  await expect(guest.getByText(/gibt es nicht oder nicht mehr/)).toBeVisible();
  await axe(guest);
  await button(page, "Ausschalten").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Ausschalten" }).click();
  await expect(page.getByText("Ausgeschaltet")).toBeVisible();
  expectClean(page);
});

test("Statusmeldungen per E-Mail: Kunde schaltet sie im Portal ein, der Betrieb am Ansprechpartner", async ({ page, browser }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/status");
  await page.getByRole("button", { name: /^Benachrichtigungen/ }).click();
  const all = page.getByRole("checkbox", { name: "Alle Dienste" });
  if (!(await all.isChecked())) await page.getByText("Alle Dienste", { exact: true }).click();
  // Bleibt nach einem früheren Lauf womöglich eingeschaltet
  const mail = page.getByRole("checkbox", { name: "Auch per E-Mail" });
  if (await mail.isChecked()) await page.getByText("Auch per E-Mail", { exact: true }).click();
  await expect(mail).not.toBeChecked();
  await page.getByText("Auch per E-Mail", { exact: true }).click();
  await shot(page, "subscribe");
  await axe(page);
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(mail).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: "Benachrichtigungen aktiv" }).click();
  await expect(page.getByRole("checkbox", { name: "Auch per E-Mail" })).toBeChecked();

  const team = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await login(team, "inhaber@nordlicht.example");
  const partner = await team.evaluate(async () => ((await (await fetch("/odata/v4/BusinessPartners?$filter=contains(Name,'Lindental')&$select=ID")).json()) as { value: { ID: string }[] }).value[0]!.ID);
  await team.goto(`/#/partners/${partner}`);
  await button(team, "Ansprechpartner hinzufügen").click();
  const name = unique("Statusleser");
  await dialog(team).getByRole("textbox", { name: "Nachname" }).fill(name);
  await dialog(team).getByRole("textbox", { name: "E-Mail" }).fill("status@lindental.example");
  await dialog(team).getByRole("checkbox", { name: /^Statusmeldungen per E-Mail/ }).click();
  await shot(team, "contact");
  await button(team, "Sichern").click();
  await team.getByRole("row", { name: new RegExp(name) }).first().click();
  await expect(dialog(team).getByRole("checkbox", { name: /^Statusmeldungen per E-Mail/ })).toBeChecked();
  expectClean(page);
});

test("Interne Fristen: Ziel an der Warteschlange, Stand am Ticket und Auswertung, nichts davon beim Kunden", async ({ page, browser }) => {
  const queue = unique("Netzwerkteam"), title = unique("VPN gestört");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/queues");
  await button(page, "Warteschlange anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(queue);
  await dialog(page).getByRole("textbox", { name: /^Übernahme binnen/ }).fill("abc");
  await button(page, "Sichern").click();
  await expect(dialog(page).getByRole("textbox", { name: /^Übernahme binnen/ })).toHaveAttribute("aria-invalid", "true");
  await dialog(page).getByRole("textbox", { name: /^Übernahme binnen/ }).fill("2");
  await dialog(page).getByRole("textbox", { name: /^Weitergabe oder Lösung/ }).fill("7,5");
  await shot(page, "queue");
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: new RegExp(queue) }).getByText("Übernahme 2 h, Abschluss 7 h 30 min")).toBeVisible();
  await shot(page, "queues");
  await axe(page);

  const id = await page.evaluate(async ({ queue, title }) => {
    const get = async (path: string) => ((await (await fetch(`/odata/v4/${path}`)).json()) as { value: { ID: string }[] }).value[0]!.ID;
    const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
    const body = { Type: "incident", PartnerID: await get("BusinessPartners?$filter=contains(Name,'Lindental')"), Title: title, Description: "Beispiel", QueueID: await get(`TicketQueues?$filter=Name eq '${queue}'`) };
    return ((await (await fetch("/odata/v4/Tickets", { method: "POST", headers: { "X-CSRF-Token": token, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as { ID: string }).ID;
  }, { queue, title });
  await page.goto(`/#/tickets/${id}`);
  await openSection(page, "Verlauf");
  await expect(page.getByText(/^Weitergabe oder Lösung bis/)).toBeVisible();
  await expect(page.getByText(/^(Übernahme bis|Rechtzeitig übernommen)/)).toBeVisible();
  await page.getByText(/^Weitergabe oder Lösung bis/).scrollIntoViewIfNeeded();
  await shot(page, "ticket");
  await axe(page);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.goto("/#/quality");
  await expect(page.getByRole("heading", { name: "Interne Fristen je Team" })).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(queue) })).toBeVisible();
  await page.getByRole("row", { name: new RegExp(queue) }).scrollIntoViewIfNeeded();
  await shot(page, "report");
  await axe(page);

  const mara = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await portalLogin(mara, "mara@lindental.example");
  await mara.goto(`/portal/#/tickets/${id}`);
  await expect(mara.getByText(title).first()).toBeVisible();
  await expect(mara.getByText(new RegExp(`Interne Frist|Übernahme|${queue}`))).toHaveCount(0);
  expectClean(page);
});

test("Wartungsplan verlangt Qualifikationen, und sie bleiben am Plan stehen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/workshop/maintenance");
  await page.getByRole("option", { name: "Wartungspläne" }).click();
  await page.getByRole("button", { name: "Bearbeiten: Quartalswartung Server" }).click();
  const plan = dialog(page);
  await expect(plan.getByText("Netzwerktechnik")).toBeVisible();
  await plan.getByRole("combobox", { name: "Verlangte Qualifikationen" }).fill("Kassen");
  await page.getByRole("option", { name: "Kassensysteme" }).click();
  await page.keyboard.press("Tab");
  await shot(page, "plan");
  await axe(page);
  await plan.getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeHidden();
  await page.getByRole("button", { name: "Bearbeiten: Quartalswartung Server" }).click();
  await expect(dialog(page).getByText("Kassensysteme")).toBeVisible();
  // Zurück zum Ausgangsstand
  await dialog(page).locator(".sapMToken", { hasText: "Kassensysteme" }).locator(".sapMTokenIcon").click();
  await expect(dialog(page).getByText("Kassensysteme")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeHidden();
  expectClean(page);
});
