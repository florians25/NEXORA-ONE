import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, login, openSection, portalLogin, unique, watch } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();

async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Zeichnet mit der Maus in das Unterschriftenfeld */
async function draw(page: Page, scope: Page | Locator) {
  const pad = scope.locator("canvas").first();
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 70, { steps: 5 });
  await page.mouse.up();
}
const signed = async (page: Page, url: string) => {
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  expect((await res.body()).subarray(0, 5).toString()).toBe("%PDF-");
};

test("Kostenvoranschlag: Link erstellen, ohne Anmeldung auf dem Telefon unterschreiben", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const desk = await Desk.open(baseURL!), id = await desk.estimate(unique("Router"));
  await desk.close();
  await login(page, "technik@nordlicht.example");
  await page.goto(`/#/workshop/repairs/${id}`);
  await openSection(page, "Voranschläge");
  await page.getByRole("button", { name: "Unterschrift einholen" }).click();
  await page.getByRole("menuitem", { name: "Link zum Unterschreiben" }).click();
  const create = page.getByRole("dialog", { name: "Link zum Unterschreiben" });
  await create.getByRole("textbox", { name: /^Empfänger/ }).fill("Mara Lindental");
  const mail = create.getByRole("checkbox", { name: "Per E-Mail senden" });
  if (await mail.isChecked()) await mail.click();
  await accessible(page);
  await create.getByRole("button", { name: "Link erstellen" }).click();
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeVisible();
  const link = await page.getByRole("dialog").getByRole("textbox").inputValue();
  expect(link).toContain("/portal/");
  await accessible(page);
  await page.getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByText(/Link an Mara Lindental erstellt/).filter({ visible: true })).toBeVisible();

  const context = await browser.newContext({ ...devices["iPhone 15"], baseURL: baseURL!, locale: "de-DE", timezoneId: "Europe/Berlin" }), phone = await context.newPage();
  await phone.goto(link);
  await expect(phone.getByRole("heading", { level: 1, name: /^Kostenvoranschlag / })).toBeVisible();
  // Das Geheimnis steht danach nicht mehr in der Adresse
  await expect(phone).toHaveURL(/#\/sign$/);
  await expect(phone.getByText("119,00")).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await accessible(phone);
  const accept = phone.getByRole("button", { name: "Annehmen und unterschreiben" });
  await accept.click();
  await expect(phone.getByText("Bitte unterschreiben Sie im Feld.")).toBeVisible();
  await draw(phone, phone);
  await accept.click();
  await expect(phone.getByText("Vielen Dank. Das Dokument ist unterschrieben.")).toBeVisible();
  await accessible(phone);
  const [file] = await Promise.all([phone.waitForEvent("download"), phone.locator("#sign--pdf").click()]);
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  await context.close();

  await page.reload();
  await openSection(page, "Voranschläge");
  await expect(page.getByRole("button", { name: "Unterschriebene Fassung" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Unterschrift einholen" })).toHaveCount(0);
  await expectClean(page);
});

test("Angebot vor Ort unterschreiben lassen", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const desk = await Desk.open(baseURL!), id = await desk.quote(unique("Netzwerk"));
  await desk.close();
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/quotes/${id}`);
  await page.getByRole("button", { name: "Unterschrift einholen" }).click();
  await page.getByRole("menuitem", { name: "Hier unterschreiben lassen" }).click();
  const dialog = page.getByRole("dialog", { name: "Hier unterschreiben lassen" });
  await dialog.getByRole("textbox", { name: /^Name des Unterzeichners/ }).fill("Mara Lindental");
  await expect(dialog.getByText(/Endbetrag 119,00/)).toBeVisible();
  await dialog.getByRole("checkbox", { name: /Schulung/ }).click();
  await expect(dialog.getByText(/Endbetrag 142,79/)).toBeVisible();
  await draw(page, dialog);
  await accessible(page);
  await dialog.getByRole("button", { name: "Annehmen und unterschreiben" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Unterschriebene Fassung" })).toBeVisible();
  await signed(page, `/api/v1/sales/documents/${id}/signed.pdf`);
  await expectClean(page);
});

test("Angebot im Portal mit Unterschrift annehmen", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), id = await desk.quote(unique("Telefonanlage"));
  await desk.close();
  await portalLogin(page, "mara@lindental.example");
  await page.goto(`/portal/#/quotes/${id}`);
  await page.getByRole("button", { name: "Annehmen" }).click();
  const dialog = page.getByRole("dialog");
  await draw(page, dialog);
  await accessible(page);
  await dialog.getByRole("button", { name: /annehmen|beauftragen/i }).click();
  await expect(page.getByRole("button", { name: "Unterschriebene Fassung" })).toBeVisible();
  await signed(page, `/api/v1/portal/quotes/${id}/signed.pdf`);
  await expectClean(page);
});

test("RMA: anlegen, Begleitschein öffnen, Übersicht", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const device = unique("Beamer"), desk = await Desk.open(baseURL!), id = await desk.estimate(device);
  await desk.close();
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/workshop/repairs/${id}`);
  await openSection(page, "Hersteller und Austausch");
  await page.getByRole("button", { name: "RMA-Vorgang anlegen" }).click();
  const dialog = page.getByRole("dialog", { name: "RMA-Vorgang anlegen" });
  await expect(dialog.getByRole("textbox", { name: /^Gegenstand/ })).toHaveValue(device); // aus der Reparatur übernommen
  await dialog.getByRole("textbox", { name: /^Fehlerbeschreibung/ }).fill("Kein Bild");
  await accessible(page);
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog).toBeHidden();
  const { rmas } = await (await page.request.get(`/api/v1/repairs/${id}`)).json() as { rmas: { id: string }[] };
  await signed(page, `/api/v1/repair-rmas/${rmas[0]!.id}/pdf`);

  await page.goto("/#/workshop/rma");
  await expect(page.getByRole("heading", { level: 1, name: "RMA-Vorgänge" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Suche", exact: true }).fill(device);
  await expect(page.getByRole("heading", { level: 2, name: "RMA-Vorgänge (1)" })).toBeVisible();
  await accessible(page);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByText(device).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(id));
  await expectClean(page);
});
