import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, openSection, unique, watch, mask, popinRules } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

/** Wege von einem Modul ins andere: jeder Test beginnt auf der einen Seite und endet auf der anderen. */
test.use({ viewport: { width: 1440, height: 1000 }, actionTimeout: 15_000 });
test.describe.configure({ timeout: 120_000 });
watch();

const R = "/api/v1", O = "/odata/v4", OWNER = "inhaber@nordlicht.example";
interface Rows { value: { ID: string }[] }
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const id = async (desk: Desk, set: string, filter: string) => (await desk.get<Rows>(`${O}/${set}?$top=1&$filter=${encodeURIComponent(filter)}`)).value[0]!.ID;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(Date.now());
async function choose(page: Page, scope: Locator, label: string, option: string | RegExp) {
  const wanted = page.getByRole("option", { name: option }).filter({ visible: true }).first();
  // Per Taste: Ein Klick träfe die Fußleiste, wenn das Feld gerade darunter liegt. Nur öffnen, wenn zu; F4 schließt sonst wieder.
  const box = scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first();
  await expect(async () => {
    if ((await box.getAttribute("aria-expanded")) !== "true") await box.press("F4", { timeout: 2_000 });
    await expect(wanted).toBeVisible({ timeout: 3_000 });
  }).toPass();
  await wanted.click();
}
/** Barrierefrei in Hell und Dunkel, ohne Überstand auf dem Telefon */
async function sound(page: Page, name: string) {
  const size = page.viewportSize()!;
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  for (const [label, scheme, width] of [["hell", "light", size.width], ["dunkel", "dark", size.width], ["telefon", "light", 390]] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: size.height });
    await page.waitForTimeout(700);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${label}.png` });
    if (width === 390) { expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390); continue; } // schmal: bekannte Abweichung der Popin-Tabellen
    const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(violations.map((v) => `${name} ${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
  }
  await page.setViewportSize(size); await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
}

test("Artikel an der Vertragsposition: Preis als Vorschlag, bleibt änderbar", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), title = unique("Artikelvertrag");
  const contract = await desk.send("POST", `${O}/Contracts`, { PartnerID: await id(desk, "BusinessPartners", "startswith(Name,'Kanzlei')"), Title: title, Kind: "support", StartDate: today() });
  await login(page, OWNER);
  await page.goto(`/#/contracts/${contract.ID}`);
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("button", { name: "Position hinzufügen" }).click();
  const form = dialog(page, "Position hinzufügen");
  await form.getByRole("textbox", { name: /^Artikel/ }).pressSequentially("Technikerstunde", { delay: 40 });
  await page.getByRole("option", { name: /Technikerstunde/ }).first().click();
  await expect(form.getByRole("textbox", { name: /^Position/ })).toHaveValue(/Technikerstunde/);
  await expect(form.getByRole("textbox", { name: /^Einzelpreis/ })).not.toHaveValue("");
  await sound(page, "vertragsposition-dialog");
  await form.getByRole("textbox", { name: /^Einzelpreis/ }).fill("77,70");
  await choose(page, form, "Angebrochene Perioden", "taggenau");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("77,70 €").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /^Artikel ART-/ }).filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
  await desk.close();
});

test("Guthaben am Vertragskonto berechnen; die Buchhaltung sieht die offene Position", async ({ page }) => {
  await login(page, OWNER);
  await page.goto("/#/contracts");
  await page.getByRole("row", { name: /Managed Services Bäckerei/ }).getByText(/Managed Services/).first().click();
  await openSection(page, "Guthaben und Kontingente");
  await page.locator("[id$='--conAccounts']").getByRole("button", { name: "Aktionen" }).nth(1).click();
  await page.getByRole("menuitem", { name: "Guthaben berechnen" }).click();
  const form = dialog(page, /^Guthaben berechnen/);
  await form.getByRole("textbox", { name: /^Betrag netto|^Stunden/ }).fill("10");
  const price = form.getByRole("textbox", { name: /^Preis je Stunde/ });
  if (await price.isVisible()) await price.fill("90");
  await sound(page, "guthaben-dialog");
  await form.getByRole("button", { name: "An Rechnungsstellung übergeben" }).click();
  await expect(form).toBeHidden();
  await expect(page.locator("[id$='--topUps']").getByRole("row", { name: /Bereit für Rechnung/ }).first()).toBeVisible();
  await sound(page, "vertragskonto");
  expectClean(page);
});

test("Eingangsrechnung aufteilen: Stand an der Rechnung, Entwurf nach der Freigabe übernehmen", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), number = unique("LINK-RE");
  const supplierId = await id(desk, "BusinessPartners", "startswith(Name,'Serverwerk')"), stocked = await id(desk, "Products", "Name eq 'SSD 1 TB, 2,5 Zoll'");
  const line = (name: string, netAmount: string, more: object = {}) => ({ name, quantity: "1", unitPrice: netAmount, netAmount, taxRate: "19", ...more });
  const invoice = await desk.send<{ id: string }>("POST", `${R}/supplier-invoices`, { supplierId, supplierNumber: number, invoiceDate: today(), receivedOn: today(), netTotal: "150.00", taxTotal: "28.50", grossTotal: "178.50", items: [line("Hosting Paket", "100.00"), line("SSD", "50.00", { category: "goods", productId: stocked })] });
  await login(page, OWNER);
  await page.goto(`/#/purchase/invoices/${invoice.id}`);
  await openSection(page, "Kostenaufteilung");
  const row = (name: string) => page.locator("[id$='--costs']").getByRole("row", { name: new RegExp(name) });
  await expect(row("Hosting Paket")).toContainText("Nicht aufgeteilt");
  await expect(row("SSD")).toContainText("Lagerware");
  await row("SSD").getByRole("link", { name: "SSD" }).click();
  await expect(page.getByText(/erst mit der Ausgabe aus dem Lager/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Aufteilen" })).toBeHidden();
  await sound(page, "aufteilung-lagerware");
  await page.goBack();
  await openSection(page, "Kostenaufteilung");
  await row("Hosting Paket").getByRole("link", { name: "Hosting Paket" }).click();
  await page.getByRole("button", { name: "Aufteilen" }).click();
  await page.getByRole("textbox", { name: /^Verteilungsregel/ }).fill("Allein genutzt");
  await page.getByRole("button", { name: "Zeile entfernen" }).last().click();
  await expect(async () => {
    await page.getByRole("combobox", { name: /^Zuordnung/ }).last().press("Alt+ArrowDown");
    await page.getByRole("option").filter({ visible: true }).first().click({ timeout: 2000 });
  }).toPass();
  await page.getByRole("button", { name: "Entwurf sichern" }).click();
  await expect(page.getByText("Entwurf", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  // zurück über den Verweis zur Rechnung
  await page.getByRole("link", { name: new RegExp(number) }).click();
  await expect(page).toHaveURL(new RegExp(invoice.id));
  await openSection(page, "Kostenaufteilung");
  await expect(row("Hosting Paket")).toContainText("Entwurf");
  await page.getByRole("button", { name: "Freigeben", exact: true }).click();
  await dialog(page, "Freigeben").getByRole("textbox").fill("geprüft");
  await dialog(page, "Freigeben").getByRole("button", { name: "Freigeben" }).click();
  await page.getByRole("button", { name: "Aufteilungen freigeben" }).click();
  await expect(row("Hosting Paket")).toContainText("Aufgeteilt");
  await sound(page, "eingangsrechnung-kosten");
  expectClean(page);
  await desk.close();
});

test("Lieferung buchen, Gerät mit gleicher Seriennummer verbinden, vom Gerät zurück zur Lieferung", async ({ page, baseURL }) => {
  // eigener Auftrag und eigenes Exemplar, damit der Lauf den Beispielbestand nicht verbraucht
  const desk = await Desk.open(baseURL!), name = unique("Backstube"), serial = `LINK-${Date.now().toString(36)}`.toUpperCase();
  const productId = await id(desk, "Products", "Name eq 'Notebook ProLine 14'"), partnerId = await id(desk, "BusinessPartners", "startswith(Name,'Bäckerei Lindental')");
  const locationId = (await desk.get<{ locationId: string }>(`${R}/stock/serials/${await id(desk, "StockSerials", "Number eq 'NVPL-40023'")}`)).locationId ?? await id(desk, "StockLocations", "Code eq 'HL'");
  await desk.send("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId, quantity: "1", toLocationId: locationId, serials: [serial], unitCost: "700", reason: "Anfangsbestand" });
  const quote = await desk.send("POST", `${O}/SalesDocuments`, { PartnerID: partnerId, Title: name });
  await desk.send("PUT", `${R}/sales/documents/${quote.ID}/items`, { items: [{ kind: "item", name: "Notebook ProLine 14", productId, quantity: "1", unitPrice: "990" }] });
  await desk.send("POST", `${R}/sales/documents/${quote.ID}/send`, {});
  await desk.send("POST", `${R}/sales/documents/${quote.ID}/decision`, { decision: "accept", name: "Mara Lindental", channel: "phone" });
  const order = await desk.send<{ id: string }>("POST", `${R}/sales/documents/${quote.ID}/order`, {});
  const plan = await desk.get<{ items: { id: string }[] }>(`${R}/fulfilment/${order.id}`);
  const device = await desk.send("POST", `${O}/ConfigurationItems`, { PartnerID: partnerId, Name: name, Type: "workstation", SerialNumber: serial });
  const delivery = await desk.send<{ id: string }>("POST", `${R}/deliveries`, { salesDocumentId: order.id, items: [{ salesItemId: plan.items[0]!.id, quantity: "1", locationId, serials: [serial] }] });
  await login(page, OWNER);
  await page.goto(`/#/stock/deliveries/${delivery.id}`);
  await page.getByRole("button", { name: "Lieferung buchen" }).click();
  await dialog(page, /^Lieferung buchen/).getByRole("button", { name: "Lieferung buchen" }).click();
  const form = dialog(page, /^Geräte des Kunden/);
  await expect(form).toBeVisible();
  await expect(form).toContainText(name);
  await sound(page, "geraete-dialog");
  await form.getByRole("button", { name: "Übernehmen" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("button", { name: "Geräte des Kunden" })).toBeHidden();
  await sound(page, "lieferung-geraet");
  await page.locator("[id$='--items']").getByRole("link", { name: /^G|^CI|Gerät/ }).first().click();
  await expect(page).toHaveURL(new RegExp(device.ID));
  await openSection(page, "Herkunft aus dem Lager");
  await expect(page.getByRole("link", { name: new RegExp(serial) })).toBeVisible();
  await sound(page, "geraet-herkunft");
  await page.locator("[id$='--origin']").getByRole("link", { name: /LS-/ }).click();
  await expect(page).toHaveURL(new RegExp(delivery.id));
  expectClean(page);
  await desk.close();
});

test("Dokument an der Reparatur ablegen, öffnen und zur Reparatur zurück", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), repair = await id(desk, "Repairs", "Number eq 'RA-100005'"), title = unique("Kaufbeleg");
  await login(page, OWNER);
  await page.goto(`/#/workshop/repairs/${repair}`);
  await openSection(page, "Dokumente");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Dokument ablegen" }).click();
  await (await chooser).setFiles({ name: "beleg.txt", mimeType: "text/plain", buffer: Buffer.from("Kaufbeleg Tablet") });
  const form = mask(page);
  await form.getByRole("textbox", { name: /^Titel|^Bezeichnung/ }).fill(title);
  await form.getByRole("button", { name: /Ablegen|Sichern/ }).click();
  const row = page.locator("[id$='--documentTable']").getByRole("row", { name: new RegExp(title) });
  await expect(row).toBeVisible();
  await sound(page, "reparatur-dokumente");
  await row.getByText(title).click();
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("link", { name: /RA-100005/ }).click();
  await expect(page).toHaveURL(new RegExp(`workshop/repairs/${repair}`));
  expectClean(page);
  await desk.close();
});

test("Eigenes Feld am Projekt anlegen und pflegen", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), key = `f${Date.now().toString(36)}`;
  await desk.send("POST", `${R}/custom-fields`, { object: "project", key, type: "text", labelDe: `Gebäude ${key}` });
  await login(page, OWNER);
  await page.goto("/#/projects");
  await page.getByText("Netzwerkumbau Backstube").filter({ visible: true }).first().click();
  await expect(heading(page, "Netzwerkumbau Backstube")).toBeVisible();
  await expect(page.getByText(`Gebäude ${key}`)).toBeAttached();
  await openSection(page, "Eigene Felder und Abläufe");
  await sound(page, "projekt-felder");
  await page.getByRole("button", { name: "Eigene Felder ändern" }).filter({ visible: true }).first().click();
  const form = mask(page).last();
  await form.getByRole("textbox", { name: new RegExp(key) }).fill("Halle 2");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Halle 2").first()).toBeAttached();
  expectClean(page);
  await desk.close();
});
