import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { choose, expectClean, heading, headerAction, login, mask, openSection, popinRules, unique, watch } from "./helpers.ts";

watch();

const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
const accessible = async (page: Page) => {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  // „Mehr“ unter langen Listen zeichnet OpenUI5 selbst
  const { violations } = await new AxeBuilder({ page }).exclude("[id$=related-trigger]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  expect([url, res.status(), res.ok() ? "" : await res.text()]).toEqual([url, res.ok() ? res.status() : 0, ""]);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};
const first = async (page: Page, set: string, filter: string) => (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/${set}?$top=1&$filter=${encodeURIComponent(filter)}`)).value[0]!.ID;
const status = (page: Page, text: string) => expect(page.locator("header").getByText(text, { exact: true }).or(page.locator(".sapFDynamicPageTitle, .sapFDynamicPageHeader").getByText(text, { exact: true })).filter({ visible: true }).first()).toBeVisible();

/** Eingekauft, eingetroffen und an die Bäckerei geliefert */
async function sold(page: Page) {
  const name = unique("Monitor"), serial = unique("SN").replace(" ", "-"), today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const [bakery, supplier, place] = [await first(page, "BusinessPartners", "contains(Name,'Bäckerei')"), await first(page, "BusinessPartners", "contains(Name,'Alpen Distribution')"), await first(page, "StockLocations", "Code eq 'HL'")];
  const product = (await call<{ ID: string }>(page, "POST", "/odata/v4/Products", { Name: name, Kind: "goods", Unit: "Stück", Stocked: true, Tracking: "serial", SalesPrice: "199.00", PurchasePrice: "120.00" })).ID;
  const receive = async (order: string, number: string) => {
    const { items } = await call<{ items: { id: string }[] }>(page, "GET", `/api/v1/purchase/receivable/${order}`);
    await call(page, "POST", `/api/v1/purchase/orders/${order}/receipts`, { operationId: randomUUID(), deliveredOn: today, items: [{ orderItemId: items[0]!.id, quantity: "1", locationId: place, serials: [number] }] });
  };
  const order = await call<{ id: string }>(page, "POST", "/api/v1/purchase/orders", { supplierId: supplier, items: [{ productId: product, quantity: "1", unitPrice: "120" }] });
  await call(page, "POST", `/api/v1/purchase/orders/${order.id}/submit`, {});
  await call(page, "POST", `/api/v1/purchase/orders/${order.id}/order`, {});
  await receive(order.id, serial);
  const delivery = await call<{ id: string }>(page, "POST", "/api/v1/deliveries/direct", { operationId: randomUUID(), partnerId: bakery, items: [{ productId: product, quantity: "1" }] });
  await call(page, "POST", `/api/v1/deliveries/${delivery.id}/post`, {});
  return { name, serial, order: order.id, delivery: delivery.id, receive };
}

test("Defekte Ware: vom Lieferschein bis zum gelieferten Ersatz, immer mit einem nächsten Schritt", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "inhaber@nordlicht.example");
  const x = await sold(page);
  await page.goto(`/#/stock/deliveries/${x.delivery}`);
  // Unter „Zusammenhang“ stehen die Folgevorgänge dieses Belegs
  await page.getByRole("button", { name: "Folgevorgang anlegen" }).click();
  await page.getByRole("menuitem", { name: "Reklamation anlegen" }).click();
  const create = mask(page, "Reklamation eines Kunden");
  await expect(create.getByText(x.name)).toBeVisible();
  await expect(create.getByRole("textbox", { name: "Reklamiert" })).toHaveValue("1"); // nur ein Exemplar: schon ausgewählt
  await create.getByRole("textbox", { name: "Beschreibung des Mangels" }).fill("Bild flackert nach zehn Minuten");
  await shot(page, "create");
  await create.getByRole("button", { name: "Reklamation anlegen" }).click();

  await status(page, "Angemeldet");
  await expect(page.getByRole("link", { name: x.serial })).toBeVisible();
  await expect(page.getByText(/\(heute\)/).first()).toBeVisible();
  await expect(page.locator(".sapMBtnEmphasized").filter({ visible: true })).toHaveCount(1);
  await accessible(page);
  await shot(page, "open");
  const claim = page.url();
  await headerAction(page, "Ware angekommen");
  const arrival = mask(page, /^Ware angekommen/);
  await choose(page, arrival, "Lagerort", /^HL /); // die Quarantäne zählt ein anderer Test
  await shot(page, "arrival");
  await arrival.getByRole("button", { name: "Ware angekommen" }).click();
  await status(page, "Ware da");
  await headerAction(page, "Entscheiden");
  const decision = mask(page, /^Entscheiden/);
  await expect(decision.getByText(/Die Rücknahme wird gebucht und der Ersatz/)).toBeVisible();
  await shot(page, "decide");
  await decision.getByRole("button", { name: "Entscheiden" }).click();
  await status(page, "Entschieden · Ersatz");
  await shot(page, "decided");

  // Weiter zum Lieferanten: Bestellung und Seriennummer sind schon gefunden
  await headerAction(page, "An Lieferanten reklamieren");
  const pass = mask(page, "Reklamation beim Lieferanten");
  await expect(pass.getByRole("textbox", { name: "Reklamiert" })).toHaveValue("1");
  await expect(pass.getByRole("textbox", { name: "Beschreibung des Mangels" })).toHaveValue("Bild flackert nach zehn Minuten");
  await pass.getByRole("button", { name: "Reklamation anlegen" }).click();
  await expect(page.locator("[id$=next]").filter({ hasText: "Ware zurücksenden" })).toBeVisible();
  await headerAction(page, "Ware zurücksenden");
  const send = mask(page, /^Ware zurücksenden/);
  await send.getByRole("textbox", { name: "Vorgangsnummer" }).fill("RMA-2026-17");
  await shot(page, "send");
  await send.getByRole("button", { name: "Ware zurücksenden" }).click();
  await status(page, "Zurückgesendet");
  await expect(page.getByText("RMA-2026-17").filter({ visible: true }).first()).toBeVisible();
  await shot(page, "sent");
  await x.receive(x.order, `${x.serial}-NEU`);

  await page.goto(claim);
  await headerAction(page, "Ersatz liefern");
  await mask(page, /^Ersatz liefern/).getByRole("button", { name: "Ersatz liefern" }).click();
  await status(page, "Erledigt · Ersatz");
  await expect(page.locator("[id$=claim--next]").filter({ visible: true })).toHaveCount(0);
  await openSection(page, "Schritte");
  await expect(page.getByText("Ersatz geliefert")).toBeVisible();
  await expect(page.getByText("Beim Lieferanten reklamiert")).toBeVisible();
  await accessible(page);
  await shot(page, "done");
  await expectClean(page);
});

test("Liste: Kunden und Lieferanten, Ware über die Seriennummer suchen, Gutschrift", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const x = await sold(page);
  await page.goto("/#/stock/claims");
  await expect(heading(page, "Reklamationen")).toBeVisible();
  await page.getByRole("tab", { name: "Lieferanten" }).click();
  await expect(page.getByRole("row", { name: /SSD 1 TB/ })).toBeVisible();
  await accessible(page);
  await shot(page, "list");
  await page.getByRole("tab", { name: "Kunden" }).click();
  await page.getByRole("button", { name: "Reklamation anlegen" }).click();
  const create = mask(page, "Reklamation eines Kunden");
  await create.getByRole("textbox", { name: "Suchen" }).fill(x.serial);
  await create.getByRole("textbox", { name: "Suchen" }).press("Enter");
  await expect(create.getByText(x.name)).toBeVisible();
  await choose(page, create, "Gewünscht", "Gutschrift");
  await shot(page, "search");
  await accessible(page);
  await create.getByRole("button", { name: "Reklamation anlegen" }).click();
  await status(page, "Angemeldet");
  await headerAction(page, "Ware angekommen");
  await choose(page, mask(page, /^Ware angekommen/), "Lagerort", /^HL /);
  await mask(page, /^Ware angekommen/).getByRole("button", { name: "Ware angekommen" }).click();
  await headerAction(page, "Entscheiden");
  await mask(page, /^Entscheiden/).getByRole("button", { name: "Entscheiden" }).click();
  await status(page, "Erledigt · Gutschrift");
  await expectClean(page);
});

test("Abgeschlossenes Ticket: gelieferte Ware und Arbeit lassen sich noch reklamieren", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const x = await sold(page), bakery = await first(page, "BusinessPartners", "contains(Name,'Bäckerei')");
  const solved = async (partner: string) => {
    const id = (await call<{ ID: string }>(page, "POST", "/odata/v4/Tickets", { PartnerID: partner, Title: unique("Fertig"), Description: "erledigt", Type: "incident" })).ID;
    await call(page, "POST", `/api/v1/tickets/${id}/status`, { status: "in_progress" });
    await call(page, "POST", `/api/v1/tickets/${id}/status`, { status: "resolved", resolution: "Getauscht" });
    await call(page, "POST", `/api/v1/tickets/${id}/status`, { status: "closed" });
    return id;
  };
  await page.goto(`/#/tickets/${await solved(bakery)}`);
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Reklamation anlegen" }).click();
  const create = mask(page, "Reklamation eines Kunden");
  await expect(create).toBeVisible();
  expect(x.serial).toBeTruthy();
  await create.getByRole("button", { name: "Abbrechen" }).click();

  // Ohne gelieferte Ware geht es um die Leistung
  const other = (await call<{ ID: string }>(page, "POST", "/odata/v4/BusinessPartners", { Kind: "company", Name: unique("Neukunde"), IsCustomer: true })).ID;
  await page.goto(`/#/tickets/${await solved(other)}`);
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Reklamation anlegen" }).click();
  const copy = page.getByRole("dialog");
  await expect(copy.getByRole("textbox", { name: "Betreff" })).toHaveValue(/^Reklamation: Fertig/);
  await copy.getByRole("button", { name: /Kopieren|Anlegen/ }).click();
  await expect(page.getByRole("heading", { name: /Reklamation: Fertig/ }).filter({ visible: true }).first()).toBeVisible();
  await expectClean(page);
});
