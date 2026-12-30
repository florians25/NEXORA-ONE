import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, expectClean, login, mask, openSection, popinRules, unique, watch, problems } from "./helpers.ts";

watch();

const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
const accessible = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  expect([url, res.status(), res.ok() ? "" : await res.text()]).toEqual([url, res.ok() ? res.status() : 0, ""]);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};
const partner = async (page: Page, name: string) => (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/BusinessPartners?$top=1&$filter=${encodeURIComponent(`contains(Name,'${name}')`)}`)).value[0]!.ID;
const row = (page: Page, name: string) => page.locator("[id$=partsFlow]").getByRole("row").filter({ hasText: name });

test("Ticket: Teil anfordern, bestellen, Wareneingang buchen und übergeben – alles im Reiter Teile", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "inhaber@nordlicht.example");
  const bakery = await partner(page, "Bäckerei"), name = unique("Funkmaus");
  await call(page, "POST", "/odata/v4/Products", { Name: name, Kind: "goods", Unit: "Stück", Stocked: true, SalesPrice: "29.00", PurchasePrice: "12.00" });
  const t = await call<{ ID: string }>(page, "POST", "/odata/v4/Tickets", { Type: "request", PartnerID: bakery, Title: "Neue Maus am Empfang", Description: "Bitte Ersatz" });
  await page.goto(`/#/tickets/${t.ID}`);
  await openSection(page, "Teile");
  await expect(page.getByText("Noch kein Material zu diesem Ticket.")).toBeVisible();

  await page.getByRole("button", { name: "Teil hinzufügen" }).click();
  const add = mask(page, "Teile für den Kunden"), product = add.getByRole("combobox", { name: /Artikel/ }).or(add.getByRole("textbox", { name: /Artikel/ })).first();
  await product.pressSequentially(name, { delay: 15 });
  await page.getByRole("option", { name: new RegExp(name) }).or(page.getByRole("row", { name: new RegExp(name) })).first().click();
  const quantity = add.getByRole("textbox", { name: /Menge/ });
  await expect(page.getByRole("option", { name: new RegExp(name) }).or(page.getByRole("row", { name: new RegExp(name) }))).toHaveCount(0); // erst danach gibt die Auswahlliste den Fokus frei
  await expect(product).toHaveValue(new RegExp(`${name}$`));
  await quantity.fill("2");
  await expect(quantity).toHaveValue("2");
  await add.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(row(page, name)).toContainText("2 Stück zu bestellen");
  await accessible(page);
  await shot(page, "ticket-need");

  await page.getByRole("button", { name: "Bestellen (1)" }).click();
  const order = mask(page, "Teile bestellen");
  await expect(order.getByText(`2 Stück ${name}`)).toBeVisible();
  await choose(page, order, "Lieferant", /Alpen Distribution/);
  await shot(page, "order");
  await order.getByRole("button", { name: "Bestellen", exact: true }).click();
  await expect(row(page, name)).toContainText(/2 Stück (bestellt|kommt am)/);
  await expect(row(page, name).getByRole("link", { name: /^45/ })).toBeVisible();

  await row(page, name).getByRole("button", { name: /^Wareneingang/ }).click();
  await mask(page, /^Wareneingang/).getByRole("button", { name: /Buchen/ }).click();
  await expect(row(page, name)).toContainText("2 Stück bereit");
  await shot(page, "ticket-ready");

  await row(page, name).getByRole("button", { name: /^Übergeben/ }).click();
  await mask(page, "Übergeben").getByRole("button", { name: "Übergeben", exact: true }).click();
  await expect(row(page, name)).toContainText("erledigt");
  await expect(page.getByText("alles erledigt")).toBeVisible();
  await expectClean(page);
});

test("Reparatur: Teile stehen mit Stand und nächstem Schritt in einem eigenen Reiter", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const bakery = await partner(page, "Bäckerei"), supplier = await partner(page, "Alpen Distribution"), name = unique("Lüfter");
  const product = await call<{ ID: string }>(page, "POST", "/odata/v4/Products", { Name: name, Kind: "goods", Unit: "Stück", Stocked: true, SalesPrice: "49.00", PurchasePrice: "20.00" });
  const repair = await call<{ id: string }>(page, "POST", "/api/v1/repairs", { partnerId: bakery, deviceName: "Kasse", serialNumber: unique("SN"), symptom: "laut", accessories: "keines", condition: "gut", backupDuty: "not_needed", accessDuty: "not_needed", billing: "goodwill", billingReason: "Kulanz", receive: true });
  await call(page, "POST", `/api/v1/repairs/${repair.id}/status`, { status: "diagnosis" });
  await call(page, "POST", `/api/v1/repairs/${repair.id}/parts`, { productId: product.ID, quantity: "1" });
  await page.goto(`/#/workshop/repairs/${repair.id}`);
  await openSection(page, "Teile");
  await expect(row(page, name)).toContainText("1 Stück zu bestellen");
  await accessible(page);
  await shot(page, "repair-need");
  const [line] = (await call<{ value: { requestIds: string[] }[] }>(page, "GET", `/api/v1/parts-flow?repairId=${repair.id}`)).value;
  await call(page, "POST", "/api/v1/parts-flow/order", { operationId: crypto.randomUUID(), place: true, items: line!.requestIds.map((requestId) => ({ requestId, supplierId: supplier })) });
  await page.reload();
  await openSection(page, "Teile");
  await page.getByRole("button", { name: "Wareneingang buchen" }).click();
  await mask(page, /^Wareneingang/).getByRole("button", { name: /Buchen/ }).click();
  await mask(page, /^Etiketten drucken/).getByRole("button", { name: "Abbrechen" }).click();
  await expect(row(page, name)).toContainText("1 Stück bereit");
  await page.getByRole("button", { name: "Alle verwendet (1)" }).click();
  await expect(row(page, name)).toContainText("verwendet");
  await expect(page.getByRole("heading", { name: "Entnahmen und Rückgaben" })).toBeVisible();
  await shot(page, "repair-done");

  // Doch nicht gebraucht: nur mit ausführlicher Begründung, dann ins Ersatzteillager
  const parts = page.locator("[id$=partsFlow]"), unused = parts.getByRole("button", { name: /^Nicht verwendet/ }); // Schaltflächen stehen auf schmalen Seiten in einer eigenen Zeile
  await unused.click();
  const back = mask(page, `Nicht verwendet: ${name}`), reason = back.getByRole("textbox", { name: /Begründung/ });
  await reason.fill("zu kurz");
  await back.getByRole("button", { name: "Ins Ersatzteillager buchen" }).click();
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^422 .*\/unused$/)]);
  await reason.fill("Alter Lüfter war nur verstaubt");
  await shot(page, "repair-unused-mask");
  await back.getByRole("button", { name: "Ins Ersatzteillager buchen" }).click();
  await expect(row(page, name)).toContainText("1 Stück nicht verwendet: Alter Lüfter war nur verstaubt");
  await expect(unused).toHaveCount(0);
  await accessible(page);
  await shot(page, "repair-unused");
  await expectClean(page);
});
