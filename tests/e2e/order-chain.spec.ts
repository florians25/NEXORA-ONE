import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { articleEntry, enterArticle, expectClean, login, mask, openSection, popinRules, unique, watch } from "./helpers.ts";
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
  const desk = await Desk.open(baseURL!), customer = unique("Auftragskette");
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

test("Positionen über die Artikelnummer erfassen, Lieferant je Position wählen, je Lieferant eine Bestellung", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const desk = await Desk.open(baseURL!), { ID: PartnerID } = await desk.send("POST", `${O}/BusinessPartners`, { Name: unique("Zwei Lieferanten"), IsCustomer: true });
  const { ID } = await desk.send("POST", `${O}/SalesDocuments`, { Kind: "order", PartnerID, Title: "Arbeitsplatz" });
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/sales-orders/${ID}`);
  const lines = page.locator("[id$='--lines']"), number = lines.getByRole("textbox", { name: "Artikelnummer" });
  // Unbekannte Nummer meldet sich am Feld, bekannte holt die Artikeldaten
  await articleEntry(page).fill("499998");
  await articleEntry(page).press("Enter");
  await expect(articleEntry(page)).toHaveAttribute("aria-invalid", "true");
  await enterArticle(page, "412001");
  await expect(lines.getByText("Notebook ProLine 14", { exact: true })).toBeVisible();
  // Der Fokus steht auf der Menge; die Eingabetaste führt weiter zur nächsten Nummer
  await expect(lines.getByRole("textbox", { name: "Menge" }).first()).toBeFocused();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await expect(articleEntry(page)).toBeFocused();
  // Ein Suchbegriff öffnet das Suchfenster
  await articleEntry(page).fill("Dockingstation");
  await articleEntry(page).press("Enter");
  const search = page.getByRole("dialog", { name: "Artikel suchen" });
  await expect(search.getByText("Dockingstation USB-C")).toBeVisible();
  await accessible(page);
  await search.getByText("Dockingstation USB-C").click();
  await expect(search).toBeHidden();
  await expect(number).toHaveCount(3);
  // Andere Nummer in derselben Zeile tauscht den Artikel, die Menge bleibt
  await number.first().fill("412012");
  await number.first().press("Enter");
  await expect(lines.getByText(/^Monitor 27/)).toBeVisible();
  await expect(lines.getByRole("textbox", { name: "Menge" }).first()).toHaveValue("2");

  // Position öffnen: anderer Lieferant als bei der zweiten
  const supplier = async (row: string | RegExp, name: string) => {
    const line = page.locator("[id$='--linePage']");
    // Trifft die Neuberechnung den Klick, zeichnet UI5 die Zeile gerade neu
    await expect(async () => {
      if (!(await line.isVisible())) await lines.getByText(row).first().click({ timeout: 1_000 });
      await expect(line.getByRole("heading", { level: 1 })).toHaveText(row, { timeout: 1_500 });
    }).toPass({ timeout: 15_000 });
    const field = line.getByRole("combobox", { name: /^Lieferant/ });
    await field.fill(name);
    await field.press("Enter");
    await line.getByRole("combobox", { name: /^Beschaffungsweg/ }).click({ force: true }); // Die Beschriftung der Auswahl liegt über dem Feld
    await page.getByRole("option", { name: "Immer für diesen Auftrag bestellen" }).click();
    await accessible(page);
    await line.getByRole("button", { name: "Übernehmen", exact: true }).click();
    await expect(line).toBeHidden();
    await expect(lines.getByText(new RegExp(`^${name}`))).toBeVisible();
  };
  await supplier(/^Monitor 27/, "Alpen Distribution GmbH");
  await supplier(/^Dockingstation/, "Serverwerk Hosting GmbH");
  await page.getByRole("button", { name: "Positionen speichern" }).click();
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  // Zurück im Browser schließt nur die Position
  await lines.getByText(/^Monitor 27/).click();
  await expect(page.locator("[id$='--linePage']")).toBeVisible();
  await page.goBack();
  await expect(page.locator("[id$='--linePage']")).toBeHidden();
  await expect(lines).toBeVisible();

  // Der Bedarf geht an den Lieferanten der Position: zwei Bestellungen aus einem Auftrag
  await next(page, "Auftrag bestätigen");
  await mask(page, "Auftragsbestätigung").getByRole("button", { name: "Auftragsbestätigung" }).click();
  await next(page, "Ware besorgen");
  const buy = mask(page, "Teile bestellen");
  await expect(buy.getByRole("combobox").filter({ hasText: "Alpen" })).toHaveCount(1);
  await expect(buy.getByRole("combobox").filter({ hasText: "Serverwerk" })).toHaveCount(1);
  await buy.getByRole("button", { name: "Bestellen", exact: true }).click();
  await expect(buy).toBeHidden();
  const { value } = await desk.get<{ value: { purchases: { supplierName: string }[] }[] }>(`${R}/parts-flow?orderId=${ID}`);
  expect(value.flatMap((x) => x.purchases.map((o) => o.supplierName)).sort()).toEqual(["Alpen Distribution GmbH", "Serverwerk Hosting GmbH"]);
  expectClean(page);
});
