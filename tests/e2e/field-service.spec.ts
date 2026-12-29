import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { choose, expectClean, login, openSection, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
test.setTimeout(60_000);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); } };
const axe = async (page: Page) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 4)])).toEqual([]);
};
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const dialog = (page: Page) => mask(page).last();
const photo = (name: string) => ({ name, mimeType: "image/jpeg", buffer: readFileSync(new URL("../../apps/api/test/fixtures/kassenbon.jpg", import.meta.url)) });
/** Legt einen Auftrag über die Schnittstelle an */
async function makeOrder(page: Page, title: string): Promise<string> {
  return page.evaluate(async (Title) => {
    const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("x-csrf-token")!, send = async (method: string, url: string, body?: object) => (await fetch(url, { method, headers: { "X-CSRF-Token": token, "Content-Type": "application/json", "If-Match": "*" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    const partner = (await (await fetch("/odata/v4/BusinessPartners?$select=ID,Name&$filter=contains(Name,'Lindental')")).json()).value[0].ID;
    const id = (await (await send("POST", "/odata/v4/ServiceOrders", { PartnerID: partner, Title, Type: "onsite" })).json()).ID as string;
    await send("POST", `/api/v1/service-orders/${id}/status`, { status: "in_progress" });
    return id;
  }, title);
}

test("Fotos vorher und nachher, Leistungsnachweis erstellen und per E-Mail senden", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const id = await makeOrder(page, unique("Switch tauschen"));
  await page.goto(`/#/orders/${id}`);
  await openSection(page, "Fotos");
  await expect(page.getByText("Keine Fotos.")).toBeVisible();
  // Eingeklappter Seitenkopf: Der Knopf zum Aufklappen darf die Aktionen nicht verdecken
  const edge = async (selector: string) => (await page.locator(selector).filter({ visible: true }).first().boundingBox())!;
  await page.getByRole("button", { name: "Kopfbereich komprimieren" }).filter({ visible: true }).click();
  await expect(async () => {
    const toggle = await edge("[id$=expandBtn] .sapMBtnInner"), action = await edge(".sapFDynamicPageTitleMainActions .sapMBtnInner");
    expect(toggle.y).toBeGreaterThan(action.y + action.height);
  }).toPass({ timeout: 10_000 });
  const add = async (files: string[], phase: string, caption: string) => {
    const chooser = page.waitForEvent("filechooser");
    await button(page, "Foto hinzufügen").click();
    await (await chooser).setFiles(files.map(photo));
    await choose(page, dialog(page), "Im Leistungsnachweis", phase);
    await dialog(page).getByRole("textbox", { name: "Beschriftung" }).fill(caption);
    if (phase === "Vorher") { await shot(page, "add"); await axe(page); }
    await button(page, "Hochladen").click();
    await expect(mask(page)).toHaveCount(0);
  };
  await add(["a.jpg"], "Vorher", "Alter Switch");
  await add(["b.jpg", "c.jpg"], "Nachher", "Neuer Switch");
  const table = page.getByRole("grid", { name: /Fotos/ }).or(page.getByRole("table", { name: /Fotos/ })).first();
  await expect(page.getByText("Fotos (3)")).toBeVisible();
  await expect(table.getByRole("textbox", { name: "Beschriftung" })).toHaveCount(3);
  // Ein Foto wieder nur intern führen
  await choose(page, table.getByRole("row").last(), "Im Leistungsnachweis", "Nur intern");
  await expect(table.getByRole("textbox", { name: "Beschriftung" })).toHaveCount(2);
  await shot(page, "photos");
  await axe(page);

  await page.evaluate(async (order) => {
    const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("x-csrf-token")!, headers = { "X-CSRF-Token": token, "Content-Type": "application/json", "If-Match": "*" };
    await fetch(`/api/v1/service-orders/${order}/status`, { method: "POST", headers, body: JSON.stringify({ status: "completed", workSummary: "Switch getauscht und geprüft" }) });
    await fetch(`/api/v1/service-orders/${order}/reports`, { method: "POST", headers: { "X-CSRF-Token": token, "If-Match": "*" } });
  }, id);
  await page.reload();
  await openSection(page, "Leistungsnachweise");
  await button(page, "Per E-Mail senden").click();
  const recipient = dialog(page).getByRole("textbox", { name: "E-Mail-Adresse" });
  await expect(recipient).toHaveValue(/@/);
  await recipient.fill("technik@lindental.example");
  await shot(page, "mail");
  await axe(page);
  expectClean(page); // die Ablehnung gleich danach ist gewollt
  await button(page, "Senden").click();
  // Die Demodaten versenden nichts: Das steht dann da, und die Eingaben bleiben erhalten
  const off = page.getByRole("alertdialog").getByText("Der E-Mail-Versand ist ausgeschaltet."), sent = page.getByText(/^an technik@lindental\.example am .* von Alex Brandt$/);
  await expect(off.or(sent)).toBeVisible();
  if (await off.isVisible()) {
    await button(page, "Schließen").click();
    await expect(recipient).toHaveValue("technik@lindental.example");
    await button(page, "Abbrechen").click();
  }
  await expect(mask(page)).toHaveCount(0);
  await shot(page, "sent");
  await axe(page);
});

test("Kalender-Abo einrichten, abrufen und beenden", async ({ page, request }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/my-day");
  await button(page, "Termine im Kalender").click();
  await expect(dialog(page).getByText(/Noch nicht eingerichtet|Eingerichtet am/)).toBeVisible();
  // Reste eines abgebrochenen Laufs
  if (await button(page, "Abo beenden").isVisible()) { await button(page, "Abo beenden").click(); await expect(mask(page)).toHaveCount(0); await button(page, "Termine im Kalender").click(); }
  await shot(page, "calendar");
  await axe(page);
  await button(page, "Abo einrichten").click();
  await expect(mask(page, "Adresse für Ihren Kalender")).toBeVisible();
  const url = await dialog(page).getByRole("textbox").inputValue();
  expect(url).toMatch(/\/api\/v1\/calendar\.ics\?key=[\w-]{43}$/);
  await shot(page, "address");
  await axe(page);
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  expect(await (await request.get(path)).text()).toContain("BEGIN:VCALENDAR");
  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  await button(page, "Termine im Kalender").click();
  await expect(dialog(page).getByText(/zuletzt abgerufen/)).toBeVisible();
  await button(page, "Abo beenden").click();
  await expect(mask(page)).toHaveCount(0);
  expect((await request.get(path)).status()).toBe(404);
  expectClean(page);
});

test("Zeiten als CSV laden", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/times");
  await expect(button(page, "Als CSV")).toBeVisible();
  await shot(page, "times");
  await axe(page);
  for (const tab of ["week", "approval"]) {
    if (tab === "approval") await page.goto("/#/times?tab=approval");
    const download = page.waitForEvent("download");
    await button(page, "Als CSV").click();
    expect((await download).suggestedFilename()).toMatch(/^zeiten-\d{4}-\d\d-\d\d-\d{4}-\d\d-\d\d\.csv$/);
  }
  expectClean(page);
});

test("Wiederkehrender Auftrag, der keine Wartung ist", async ({ page }) => {
  const title = unique("Rundgang");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/workshop/maintenance");
  await page.getByRole("option", { name: "Wartungspläne" }).click();
  await page.getByRole("button", { name: "Bearbeiten: Quartalswartung Server" }).click();
  await expect(dialog(page).getByRole("combobox", { name: "Auftragsart" })).toHaveText(/Wartung/);
  await shot(page, "plan");
  await axe(page);
  await dialog(page).getByRole("button", { name: "Abbrechen" }).click();
  await button(page, "Wartungsplan anlegen").click();
  const plan = dialog(page);
  await plan.getByRole("textbox", { name: /^Kunde/ }).fill("Lindental");
  await page.getByRole("option", { name: /Lindental/ }).first().click();
  await choose(page, plan, "Auftragsart", "Fernwartung");
  await plan.getByRole("textbox", { name: /^Titel/ }).fill(title);
  await plan.getByRole("textbox", { name: /^Erste Fälligkeit/ }).fill("01.02.2032");
  await plan.getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeHidden();
  const row = page.getByRole("row", { name: new RegExp(title) });
  await expect(row).toContainText("Fernwartung");
  expectClean(page);
});
