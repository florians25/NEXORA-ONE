import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { choose, expectClean, headerAction, heading, login, mask, openSection, popinRules, portalLogin, unique, watch } from "./helpers.ts";

watch();
const O = "/odata/v4";
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  expect([url, res.status()]).toEqual([url, res.ok() ? res.status() : 0]);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};
const accessible = async (page: Page) => {
  await expect(page.locator(".sapMMessageToast")).toHaveCount(0); // liegt halb durchsichtig über dem Inhalt
  expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
const lindental = async (page: Page) => (await call<{ value: { ID: string }[] }>(page, "GET", `${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei Lindental')&$select=ID`)).value[0]!.ID;

test("Zitieren, anheften, suchen, geplant senden und Makro am Ticket", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Kasse druckt nicht"), said = unique("Die Lampe blinkt rot");
  const t = await call<{ ID: string }>(page, "POST", `${O}/Tickets`, { Type: "incident", PartnerID: await lindental(page), Title: title, Description: "Seit heute früh" });
  await call(page, "POST", `${O}/TicketMessages`, { TicketID: t.ID, Body: said });
  await call(page, "POST", `${O}/TicketMessages`, { TicketID: t.ID, Body: "Schlüssel beim Hausmeister", Visibility: "internal" });
  await page.goto(`/#/tickets/${t.ID}`);
  await openSection(page, "Verlauf");
  const message = page.getByRole("listitem").filter({ hasText: said });

  await message.getByRole("button", { name: "Aktionen zur Nachricht" }).click();
  await page.getByRole("menuitem", { name: "Zitieren" }).click();
  const reply = page.getByRole("textbox", { name: "Nachricht" });
  await expect(reply).toHaveValue(new RegExp(`> ${said}`));

  // Geplant: bleibt am Ticket stehen, bis der Termin da ist, und lässt sich verwerfen
  await page.getByRole("button", { name: "Senden und …" }).click();
  await page.getByRole("menuitem", { name: /^Zum Termin senden/ }).click();
  await expect(mask(page).getByText(/Schreibt der Kunde vorher/)).toBeVisible();
  await mask(page).getByRole("button", { name: "Planen" }).click();
  await expect(page.getByRole("heading", { name: "Geplante Nachrichten" })).toBeVisible();
  await expect(reply).toHaveValue("");
  await accessible(page);
  await page.getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.getByRole("heading", { name: "Geplante Nachrichten" })).toBeHidden();

  // Suche im Verlauf, dann anheften: steht danach auf „Daten“
  await page.getByRole("searchbox", { name: "Im Verlauf suchen" }).fill("Hausmeister");
  await expect(message).toHaveCount(0);
  const note = page.getByRole("listitem").filter({ hasText: "Schlüssel beim Hausmeister" });
  await note.getByRole("button", { name: "Aktionen zur Nachricht" }).click();
  await expect(page.getByRole("menuitem", { name: "Zitieren" })).toHaveCount(0); // Internes gehört nicht in eine Antwort
  await page.getByRole("menuitem", { name: "Anheften" }).click();
  await openSection(page, "Daten");
  await expect(page.getByRole("list", { name: "Angeheftet" })).toContainText("Schlüssel beim Hausmeister");
  await accessible(page);

  await openSection(page, "Verlauf");
  await page.getByRole("button", { name: "Makros" }).click();
  await page.getByRole("menuitem", { name: "Behoben und nachfragen" }).click();
  await expect(mask(page).getByText(/Status: Gelöst/)).toBeVisible();
  await expect(mask(page).getByText(/Abschlussart: Behoben/)).toBeVisible();
  await mask(page).getByRole("button", { name: "Ausführen" }).click();
  await expect(mask(page)).toHaveCount(0);
  await expect(page.getByText("Gelöst", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await openSection(page, "Daten");
  await expect(page.getByText("Behoben", { exact: true }).first()).toBeVisible();
  // Bericht: mit oder ohne interne Notizen
  await headerAction(page, "Ticketbericht");
  await mask(page).getByRole("checkbox").click();
  const popup = page.context().waitForEvent("request", (r) => r.url().includes("report.pdf?internal=true"));
  await mask(page).getByRole("button", { name: "PDF öffnen" }).click();
  await popup;
  expectClean(page);
});

test("Kunde hakt dringend nach: sichtbar im Ticket und in der Ansicht „Eskaliert“, das Team beendet es", async ({ page, browser }) => {
  test.setTimeout(80_000);
  await portalLogin(page, "mara@lindental.example");
  const title = unique("Internet weg"), partner = (await call<{ value: { ID: string }[] }>(page, "GET", `${O}/BusinessPartners?$select=ID`)).value[0]!.ID;
  const t = await call<{ ID: string }>(page, "POST", `${O}/Tickets`, { Type: "incident", PartnerID: partner, Title: title, Description: "Nichts geht" });
  await page.goto(`/portal/#/tickets/${t.ID}`);
  await page.getByRole("button", { name: "Dringend nachhaken" }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Warum ist es dringend?" }).fill("Der Laden ist zu");
  await page.getByRole("dialog").getByRole("button", { name: "Dringend nachhaken" }).click();
  await expect(page.getByText(/dringend nachgehakt/)).toBeVisible();
  await expect(page.getByText("Dringend: Der Laden ist zu")).toBeVisible();
  await expect(page.getByRole("button", { name: "Dringend nachhaken" })).toHaveCount(0);
  await accessible(page);

  const desk = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await login(desk, "inhaber@nordlicht.example");
  await desk.goto(`/#/tickets?view=escalated&q=${encodeURIComponent(title)}`);
  await expect(desk.getByRole("row").filter({ hasText: title })).toContainText("eskaliert");
  await desk.goto(`/#/tickets/${t.ID}`);
  await expect(heading(desk, title)).toBeVisible();
  const strip = desk.getByText(/Der Kunde hat dringend nachgehakt/);
  await expect(strip).toBeVisible();
  await accessible(desk);
  await desk.getByRole("link", { name: "Eskalation beenden" }).click();
  await mask(desk).getByRole("button", { name: "Beenden" }).click();
  await expect(strip).toBeHidden();
  expectClean(page);
  await desk.context().close();
});

test("Makro in den Einstellungen anlegen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Rückruf");
  await page.goto("/#/itsm-settings/templates");
  await page.getByRole("button", { name: "Makro anlegen" }).click();
  await mask(page).getByRole("textbox", { name: "Name" }).fill(name);
  await choose(page, mask(page), "Status", "Wartend");
  await expect(mask(page).getByRole("combobox", { name: "Worauf wird gewartet?" })).toBeVisible();
  await accessible(page);
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText("Wartend");
  expectClean(page);
});
