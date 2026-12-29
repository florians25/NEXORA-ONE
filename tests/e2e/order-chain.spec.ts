import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectClean, login, mask, openSection, popinRules, unique, watch } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();
const O = "/odata/v4", R = "/api/v1";
const accessible = async (page: Page) => {
  await expect.poll(async () => (await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), { timeout: 12_000 }).toEqual([]);
};
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); } };
/** Der hervorgehobene nächste Schritt im Kopf des Auftrags */
const next = async (page: Page, name: string) => { const button = page.locator("[id$='--nextStep']"); await expect(button).toHaveText(name); await button.click(); };
const done = (page: Page) => page.locator(".nxPath [data-state='done']").filter({ visible: true });

test("Ein Auftrag von der Bestätigung bis zur Rechnung, immer mit dem nächsten Schritt", async ({ page, baseURL }) => {
  test.setTimeout(150_000);
  const desk = await Desk.open(baseURL!), customer = unique("Bäckerei Kette");
  const { ID: PartnerID } = await desk.send("POST", `${O}/BusinessPartners`, { Name: customer, IsCustomer: true });
  await desk.send("POST", `${O}/BusinessPartners(${PartnerID})/Sites`, { Name: "Laden", Street: "Kornweg 3", PostalCode: "20095", City: "Hamburg", Country: "DE" });
  const product = async (name: string) => (await desk.send("POST", `${O}/Products`, { Name: unique(name), Kind: "goods", Unit: "Stück", SalesPrice: "120.00", PurchasePrice: "80.00", Stocked: true })).ID;
  const here = await product("Drucker"), missing = await product("Scanner");
  const { value: [place] } = await desk.get<{ value: { ID: string }[] }>(`${O}/StockLocations?$filter=Code eq 'HL'`);
  await desk.send("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId: here, quantity: "3", toLocationId: place!.ID, unitCost: "80", reason: "Anfangsbestand" });
  const { ID } = await desk.send("POST", `${O}/SalesDocuments`, { PartnerID, Title: "Kassenplatz" });
  await desk.send("PUT", `${R}/sales/documents/${ID}/items`, { items: [
    { kind: "item", name: "Drucker", productId: here, quantity: "1", unitPrice: "120" }, { kind: "item", name: "Scanner", productId: missing, quantity: "2", unitPrice: "120" }, { kind: "item", name: "Einrichtung", quantity: "1", unitPrice: "90" }
  ] });
  await desk.send("POST", `${R}/sales/documents/${ID}/send`, {});
  await desk.send("POST", `${R}/sales/documents/${ID}/decision`, { decision: "accept", name: "Test", channel: "phone" });
  const { id: order } = await desk.send<{ id: string }>("POST", `${R}/sales/documents/${ID}/order`, {});

  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/sales-orders/${order}`);
  await next(page, "Auftrag bestätigen");
  await mask(page, "Auftragsbestätigung").getByRole("button", { name: "Auftragsbestätigung" }).click();

  // Vorhandenes wird reserviert, für den Rest öffnet sich gleich die Bestellung; der Lieferant ist noch nicht angelegt
  await next(page, "Ware besorgen");
  const buy = mask(page, "Teile bestellen"), supplier = unique("Großhandel");
  await expect(buy).toBeVisible();
  await buy.getByRole("textbox", { name: "Neuer Lieferant" }).fill(supplier);
  await accessible(page);
  await shot(page, "auftrag-bestellen");
  await buy.getByRole("button", { name: "Bestellen", exact: true }).click();
  await expect(buy).toBeHidden();
  // Ohne Einkaufspreis des neuen Lieferanten bliebe die Bestellung ein Entwurf; der Preis am Artikel gilt
  await expect(page.getByText(new RegExp(`Bestellt bei ${supplier}`)).first()).toBeVisible();
  await openSection(page, "Abwicklung");
  await expect(page.getByRole("row").filter({ hasText: "Scanner" }).getByText(/2 Stück bestellt/)).toBeVisible();
  await expect(page.locator("[id$='--alsoStep']")).toHaveText("Liefern"); // der Drucker könnte schon raus
  await accessible(page);
  await shot(page, "auftrag-bestellt");

  await next(page, "Wareneingang buchen");
  const receipt = mask(page, /^Wareneingang erfassen/);
  await receipt.getByRole("button", { name: "Buchen" }).click();
  await expect(receipt).toBeHidden();
  await shot(page, "auftrag-da");

  await next(page, "Liefern");
  const plan = mask(page, "Liefern"), amount = plan.getByRole("textbox", { name: "Liefermenge" });
  await expect(amount).toHaveCount(2);
  await expect(amount.nth(1)).toHaveValue("2");
  await accessible(page);
  await shot(page, "auftrag-liefern");
  await plan.getByRole("button", { name: "Liefern", exact: true }).click();
  await expect(plan).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: "Scanner" }).getByText("erledigt")).toBeVisible();

  await next(page, "Leistungen abrechnen");
  const bill = mask(page, "Leistungen abrechnen");
  await expect(bill.getByRole("checkbox", { name: /Rechnung gleich anlegen/ })).toBeChecked();
  await bill.getByRole("button", { name: "Leistungen abrechnen" }).click();
  await expect(page).toHaveURL(/finance\/invoices\//);
  await expect(page.getByText("450,00").filter({ visible: true }).first()).toBeVisible(); // Ware und Leistung auf einer Rechnung

  // Die Liste nennt den Stand jedes Auftrags
  await page.goto("/#/sales-orders?status=all");
  await expect(page.getByRole("row").filter({ hasText: customer }).getByText("Rechnung im Entwurf")).toBeVisible();
  await accessible(page);
  await shot(page, "auftragsliste");
  await page.goto(`/#/sales-orders/${order}`);
  await expect(page.locator("[id$='--nextStep']")).toHaveText("Rechnung fertigstellen");
  await expect(done(page)).toHaveCount(3);
  await accessible(page);
  await shot(page, "auftrag-berechnet");
  expectClean(page);
  await desk.close();
});

test("Storno eines Auftrags gibt zurückgelegte Ware frei", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!);
  const { ID: PartnerID } = await desk.send("POST", `${O}/BusinessPartners`, { Name: unique("Storno"), IsCustomer: true });
  const { ID: productId } = await desk.send("POST", `${O}/Products`, { Name: unique("Router"), Kind: "goods", Unit: "Stück", SalesPrice: "50.00", Stocked: true });
  const { value: [place] } = await desk.get<{ value: { ID: string }[] }>(`${O}/StockLocations?$filter=Code eq 'HL'`);
  await desk.send("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId, quantity: "1", toLocationId: place!.ID, unitCost: "30", reason: "Anfangsbestand" });
  const { ID } = await desk.send("POST", `${O}/SalesDocuments`, { PartnerID, Title: "Router" });
  await desk.send("PUT", `${R}/sales/documents/${ID}/items`, { items: [{ kind: "item", name: "Router", productId, quantity: "3", unitPrice: "50" }] });
  await desk.send("POST", `${R}/sales/documents/${ID}/send`, {});
  await desk.send("POST", `${R}/sales/documents/${ID}/decision`, { decision: "accept", name: "Test", channel: "phone" });
  const { id: order } = await desk.send<{ id: string }>("POST", `${R}/sales/documents/${ID}/order`, {});
  await desk.send("POST", `${R}/parts-flow/cover`, { operationId: randomUUID(), salesDocumentId: order });
  const stock = async () => (await desk.get<{ available: string; reserved: string }>(`${R}/stock/products/${productId}`));
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/sales-orders/${order}`);
  await expect(page.locator("[id$='--nextStep']")).toHaveText("Auftrag bestätigen");
  await page.getByRole("button", { name: "Zusätzliche Optionen" }).click();
  await page.getByRole("button", { name: "Stornieren" }).click();
  const why = mask(page, "Stornieren");
  await expect(why.getByText(/wird wieder frei/)).toBeVisible();
  await why.getByRole("textbox").fill("Kunde hat sich umentschieden");
  await why.getByRole("button", { name: "Stornieren" }).click();
  await expect(page.getByText(/Storniert: Kunde hat sich umentschieden/)).toBeVisible();
  expect(JSON.stringify(await stock())).toContain('"available":"1.000"');
  expect((await desk.get<{ value: { stage: string }[] }>(`${R}/parts-flow?orderId=${order}`)).value).toEqual([]);
  expectClean(page);
  await desk.close();
});
