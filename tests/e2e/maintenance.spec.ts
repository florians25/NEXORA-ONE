import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import { expectClean, field, login, portalLogin, problems, watch, mask, popinRules } from "./helpers.ts";

watch();
const axe = async (page: Page) => { expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]); };
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/${name}.png` });
const notice = (page: Page, answer: object) => page.route("**/api/v1/maintenance", (r) => r.fulfill({ json: { state: "none", at: null, text: "", ...answer } }));
/** Was der Proxy antwortet, solange die Anwendung steht (infra/wartung.caddy) */
const away = (code: "MAINTENANCE" | "UNAVAILABLE") => (r: Route) => r.fulfill({ status: 503, json: { error: { code, message: "Nexora One wird gerade gewartet." } } });
const API = "**/{api,odata}/**";
/** Die Oberfläche fragt sofort nach, wenn das Fenster wieder nach vorn kommt */
const lookAgain = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const forget = (page: Page) => { const list = problems.get(page)!, rest = list.filter((x) => !x.startsWith("503 ") && !/503|Communication error/.test(x)); list.splice(0, list.length, ...rest); };

test("Ankündigung: gelbe Leiste in der Anwendung und schon bei der Anmeldung", async ({ page }) => {
  await notice(page, { state: "planned", at: new Date(Date.now() + 15 * 60_000).toISOString(), text: "Neuer Server." });
  await page.goto("/");
  await expect(field(page, "E-Mail")).toBeVisible();
  const strip = page.locator(".sapMMsgStripWarning").filter({ hasText: /Wartung um (\d{2}\.\d{2}\.\d{2}, )?\d{2}:\d{2}: Nexora One ist dann einige Minuten nicht erreichbar.*Neuer Server\./ });
  await expect(strip).toBeVisible();
  await login(page, "technik@nordlicht.example");
  await expect(strip).toBeVisible();
  await axe(page);
  await shot(page, "wartung-angekuendigt");
  await notice(page, {});
  await lookAgain(page);
  await expect(strip).toBeHidden();
  expectClean(page);
});

test("Laufende Wartung: Fenster wartet, Eingaben bleiben, danach geht es weiter", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const search = page.getByRole("searchbox").first();
  await search.fill("Bleibt stehen");
  await page.route(API, away("MAINTENANCE"));
  await lookAgain(page);
  const dialog = page.getByRole("alertdialog", { name: "Nexora One wird gewartet" });
  await expect(dialog).toContainText("Ihre Eingaben bleiben erhalten");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await axe(page);
  await shot(page, "wartung-laeuft");
  // Eine Liste, deren Abruf in die Wartung fällt, füllt sich danach von selbst
  await page.evaluate(() => { location.hash = "#/tickets"; });
  await expect(page.getByRole("heading", { name: /^Tickets/ }).first()).toBeAttached();
  await page.unroute(API);
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(search).toHaveValue("Bleibt stehen");
  await expect(page.getByRole("row").filter({ hasText: "8000001" })).toBeVisible();
  forget(page);
  expectClean(page);
});

test("Störung statt Wartung wird auch so benannt; eine neue Version bittet um Neuladen", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.route(API, away("UNAVAILABLE"));
  await lookAgain(page);
  const dialog = page.getByRole("alertdialog", { name: "Nexora One ist gerade nicht erreichbar" });
  await expect(dialog).toBeVisible();
  await shot(page, "stoerung");
  await page.unroute(API);
  await page.route("**/api/v1/version", (r) => r.fulfill({ json: { version: "99.0.0", commit: null } }));
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByText("Nexora One wurde aktualisiert")).toBeVisible();
  await Promise.all([page.waitForEvent("load"), page.getByRole("link", { name: "Neu laden" }).click()]);
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
  forget(page);
  expectClean(page);
});

test("Lässt sich eine Seite nicht laden, erscheint eine Fehlerseite statt einer leeren Fläche", async ({ page }) => {
  // Ohne Sammeldatei lädt jede Ansicht einzeln; eine davon fehlt
  await page.route("**/Component-preload.js", (r) => r.abort());
  await page.route("**/view/Tickets.view.xml", (r) => r.abort());
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/tickets");
  await expect(page.getByRole("heading", { name: "Da ist etwas schiefgelaufen" })).toBeVisible();
  await expect(page.getByText(/Technischer Grund: tickets: /)).toBeVisible();
  await axe(page);
  await shot(page, "fehlerseite");
  await page.getByRole("button", { name: "Startseite", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
});

test("Fehlt eine Datei nur einmal, lädt die Seite von selbst neu", async ({ page }) => {
  let missed = 0;
  await login(page, "technik@nordlicht.example");
  await page.route("**/Component-preload.js", (r) => r.abort());
  await page.route("**/view/Tickets.view.xml", (r) => (missed++ ? r.continue() : r.abort()));
  await page.goto("/?neu#/tickets");
  await expect(page.getByRole("heading", { name: "Tickets", level: 1 })).toBeVisible({ timeout: 20_000 });
  expect(missed).toBeGreaterThan(1);
  await expect(page.getByRole("heading", { name: "Da ist etwas schiefgelaufen" })).toBeHidden();
});

test("Kundenportal: gelbe Warnung, Wartefenster mit erhaltenen Eingaben, Bitte um Neuladen", async ({ page }) => {
  await notice(page, { state: "planned", at: new Date(Date.now() + 15 * 60_000).toISOString() });
  await page.goto("/portal/");
  const strip = page.locator(".cds--inline-notification--warning").filter({ hasText: /Wartung um (\d{2}\.\d{2}\.\d{2}, )?\d{2}:\d{2}: Das Kundenportal ist dann einige Minuten nicht erreichbar/ });
  await expect(strip).toBeVisible();
  await axe(page);
  await shot(page, "portal-wartung-anmeldung");
  await portalLogin(page, "mara@lindental.example");
  await expect(strip).toBeVisible();
  await axe(page);
  await shot(page, "portal-wartung-angekuendigt");
  await page.goto("/portal/#/tickets/new");
  const title = page.getByRole("textbox", { name: "Kurz in einem Satz" });
  await title.fill("Drucker druckt nicht");
  await page.unroute("**/api/v1/maintenance");
  await page.route(API, away("MAINTENANCE"));
  await lookAgain(page);
  const dialog = mask(page, "Das Kundenportal wird gewartet");
  await expect(dialog).toContainText("Ihre Eingaben bleiben erhalten");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await axe(page);
  await shot(page, "portal-wartung-laeuft");
  await page.unroute(API);
  await page.route("**/api/v1/version", (r) => r.fulfill({ json: { version: "99.0.0", commit: null } }));
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(title).toHaveValue("Drucker druckt nicht");
  await expect(page.getByText("Das Kundenportal wurde aktualisiert")).toBeVisible();
  await axe(page);
  forget(page);
  expectClean(page);
});

test("Kundenportal: Störung beim Absenden – nichts doppelt, Hinweis zum Wiederholen", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/tickets/new");
  const title = page.getByRole("textbox", { name: "Kurz in einem Satz" });
  await title.fill("Scanner klemmt");
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Seit heute früh.");
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Weiter", exact: true }).click();
  const send = page.getByRole("button", { name: /senden$/i });
  await expect(send).toBeVisible();
  let writes = 0;
  await page.route(API, (r) => { if (r.request().method() !== "GET") writes++; return away("UNAVAILABLE")(r); });
  await send.click();
  const dialog = mask(page, "Das Kundenportal ist gerade nicht erreichbar");
  await expect(dialog).toBeVisible();
  await shot(page, "portal-stoerung");
  await page.unroute(API);
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByText("Die Anwendung ist wieder da")).toBeVisible();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("Scanner klemmt")).toBeVisible();
  await expect(send).toBeEnabled();
  expect(writes).toBe(1);
  forget(page);
  expectClean(page);
});

test("Kundenportal: Eine fehlerhafte Seite zeigt eine Fehlerseite, das Menü bleibt", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  // Eine unbrauchbare Antwort bringt die Seite beim Anzeigen zum Absturz
  await page.route("**/api/v1/portal/inventory", (r) => r.fulfill({ json: { value: [null] } }));
  await page.goto("/portal/#/devices");
  await expect(page.getByRole("heading", { name: "Da ist etwas schiefgelaufen" })).toBeVisible();
  await axe(page);
  await shot(page, "portal-fehlerseite");
  await page.unrouteAll();
  await page.getByRole("button", { name: "Neu laden" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Da ist etwas schiefgelaufen" })).toHaveCount(0);
});

test("Serverseitige Fehlerseite ist lesbar und barrierefrei", async ({ page }) => {
  await page.goto("/gibt/es/nicht");
  await expect(page.getByRole("heading", { name: "Seite nicht gefunden" })).toBeVisible();
  await axe(page);
  await shot(page, "seite-nicht-gefunden");
  await page.getByRole("link", { name: "Zur Startseite" }).click();
  await expect(field(page, "E-Mail")).toBeVisible();
});
