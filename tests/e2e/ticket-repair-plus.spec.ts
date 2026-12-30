import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, expectClean, heading, login, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();

const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Anfrage mit der Anmeldung der Seite */
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  expect([url, res.status()]).toEqual([url, res.ok() ? res.status() : 0]);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};
const partner = async (page: Page, name: string) => (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/BusinessPartners?$top=1&$filter=${encodeURIComponent(`contains(Name,'${name}')`)}`)).value[0]!.ID;

test("Ticket: Aufwand planen, Nachricht abtrennen, Wiederholung und Nachfassen einrichten", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const bakery = await partner(page, "Bäckerei"), title = unique("Kasse langsam"), extra = unique("Der Drucker druckt auch nicht");
  const t = await call<{ ID: string }>(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: bakery, Title: title, Description: "Seit heute" });
  await call(page, "POST", "/odata/v4/TicketMessages", { TicketID: t.ID, Body: extra });
  await page.goto(`/#/tickets/${t.ID}`);
  await expect(page.getByText("Nicht geplant, 0 min gebucht")).toBeVisible();
  await page.getByRole("button", { name: "Aufwand planen" }).click();
  await dialog(page, "Aufwand").getByRole("textbox", { name: "Geplante Stunden" }).fill("1,5");
  await dialog(page, "Aufwand").getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("1 h 30 min geplant, 0 min gebucht")).toBeVisible();
  await shot(page, "ticket");
  await accessible(page);

  await openSection(page, "Verlauf");
  const said = page.getByRole("listitem").filter({ hasText: extra });
  await said.getByRole("button", { name: "Aktionen zur Nachricht" }).click();
  await page.getByRole("menuitem", { name: "Als neues Ticket abtrennen" }).click();
  const split = dialog(page, "Als neues Ticket abtrennen");
  await expect(split.getByRole("textbox", { name: /^Titel|^Betreff/ })).toHaveValue(extra);
  await shot(page, "split");
  await split.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { name: extra }).first()).toBeVisible();
  await openSection(page, "Daten");
  await expect(page.getByText(title).first()).toBeVisible(); // verwandtes Ticket

  await page.goto("/#/itsm-settings/recurring");
  await page.getByRole("button", { name: "Wiederholung anlegen" }).click();
  const add = dialog(page, "Wiederholung anlegen"), name = unique("Datensicherung prüfen");
  await choose(page, add, "Kunde", /Bäckerei Lindental/);
  await add.getByRole("textbox", { name: /^Titel|^Betreff/ }).fill(name);
  await add.getByRole("textbox", { name: /^Erstes Ticket am/ }).fill("15.01.2030");
  await add.getByRole("textbox", { name: /^Erstes Ticket am/ }).press("Tab");
  await shot(page, "schedule-dialog");
  await add.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText("jeden Monat");
  await shot(page, "schedules");
  await accessible(page);

  await page.goto("/#/itsm-settings/priority");
  await page.getByRole("checkbox", { name: "Nachfragen, wenn der Kunde nicht antwortet" }).click();
  await expect(page.getByRole("textbox", { name: "Text der Nachfrage" })).toHaveValue(/fehlt uns noch Ihre Antwort/);
  await shot(page, "followup");
  await accessible(page);
});

test("Reparatur: Vorlage anlegen und übernehmen, mehrere Geräte annehmen, an Abholung erinnern", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/workshop/repairs");
  await expect(heading(page, "Reparaturen")).toBeVisible();
  const press = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
    const more = page.getByRole("button", { name: /^(Weitere|Zusätzliche) Optionen$/ }).filter({ visible: true }).first();
    await expect(async () => {
      if (!(await button.isVisible())) await more.click({ timeout: 2_000 });
      await button.click({ timeout: 2_000 });
    }).toPass();
  };
  await press("Vorlagen");
  const list = dialog(page, "Vorlagen"), name = unique("Akkutausch");
  await list.getByRole("button", { name: "Vorlage anlegen" }).click();
  const add = dialog(page, "Vorlage anlegen");
  await add.getByRole("textbox", { name: /^Name/ }).fill(name);
  await add.getByRole("textbox", { name: "Diagnose", exact: true }).fill("Akku verschlissen");
  await add.getByRole("textbox", { name: "Prüfpunkte zum Abschluss" }).fill("!Ladetest");
  await shot(page, "template");
  await accessible(page);
  await add.getByRole("button", { name: "Sichern" }).click();
  await expect(list.getByText(name)).toBeVisible();
  await shot(page, "templates");
  await list.getByRole("button", { name: "Schließen" }).click();

  await press("Mehrere Geräte annehmen");
  const many = dialog(page, "Mehrere Geräte annehmen"), device = unique("Kasse");
  await many.getByRole("textbox", { name: /^Kunde/ }).fill("Bäckerei");
  await page.getByRole("option", { name: /Lindental/ }).first().click();
  await choose(page, many, "Verantwortung für die Datensicherung", "Gerät ohne Daten");
  await choose(page, many, "Zugang zum Gerät", "Nicht erforderlich");
  const field = (label: RegExp, n: number) => many.getByRole("textbox", { name: label }).nth(n);
  await field(/^Gerätebezeichnung/, 0).fill(device);
  await field(/^Seriennummer/, 0).fill(unique("K1").replace(" ", "-"));
  await field(/^Fehlerbeschreibung/, 0).fill("Startet nicht");
  await field(/^Zubehör/, 0).fill("keines");
  await field(/^Zustand/, 0).fill("gebraucht");
  await many.getByRole("button", { name: "Weiteres Gerät" }).click();
  // Gleiche Angaben sind übernommen, Seriennummer und Fehler bleiben leer
  await expect(field(/^Gerätebezeichnung/, 1)).toHaveValue(device);
  await expect(field(/^Fehlerbeschreibung/, 1)).toHaveValue("");
  await field(/^Seriennummer/, 1).fill(unique("K2").replace(" ", "-"));
  await field(/^Fehlerbeschreibung/, 1).fill("Bildschirm flackert");
  await shot(page, "batch");
  await accessible(page);
  await many.getByRole("button", { name: "Alle annehmen" }).click();
  const print = dialog(page, "Etiketten drucken (2)");
  await expect(print).toBeVisible();
  await print.getByRole("button", { name: "Abbrechen" }).click();
  const cards = page.getByRole("row").filter({ hasText: device, visible: true });
  await expect(cards).toHaveCount(2);
  await cards.first().click();

  await press("Vorlage übernehmen");
  const apply = dialog(page, "Vorlage übernehmen");
  await choose(page, apply, "Vorlage", name);
  await shot(page, "apply");
  await apply.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByText("Akku verschlissen").first()).toBeVisible();
  const id = page.url().split("/").pop()!;
  await call(page, "POST", `/api/v1/repairs/${id}/status`, { status: "diagnosis" });
  await call(page, "POST", `/api/v1/repairs/${id}/status`, { status: "ready", outcome: "no_fault", note: "Kein Fehler" });
  await page.reload();
  await expect(page.getByText("seit heute")).toBeVisible();
  await expect(page.getByRole("button", { name: "An Abholung erinnern" })).toBeVisible();
  await shot(page, "ready");
  await accessible(page);
  await expectClean(page);
});

test("Wareneingang für eine Reparatur bietet gleich die Aufkleber für die Teile an", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const bakery = await partner(page, "Bäckerei"), supplier = await partner(page, "Alpen Distribution"), number = unique("ET").replace(" ", "-");
  const ticket = await call<{ ID: string; Number: string }>(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: bakery, Title: "Kasse defekt", Description: "aus" });
  const product = await call<{ ID: string }>(page, "POST", "/odata/v4/Products", { Name: `Netzteil ${number}`, Kind: "goods", Unit: "Stück", Stocked: true, SalesPrice: "49.00", PurchasePrice: "20.00" });
  const repair = await call<{ id: string }>(page, "POST", "/api/v1/repairs", { partnerId: bakery, taskId: ticket.ID, deviceName: "Kasse", serialNumber: number, symptom: "aus", accessories: "keines", condition: "gut", backupDuty: "not_needed", accessDuty: "not_needed", receive: true });
  await call(page, "POST", `/api/v1/repairs/${repair.id}/status`, { status: "diagnosis" });
  await call(page, "POST", `/api/v1/repairs/${repair.id}/parts`, { productId: product.ID, quantity: "2" });
  const { value } = await call<{ value: { requestIds: string[] }[] }>(page, "GET", `/api/v1/purchase/needs?kind=repair&id=${repair.id}`);
  const { orders } = await call<{ orders: { id: string }[] }>(page, "POST", "/api/v1/purchase/requests/order", { operationId: crypto.randomUUID(), ids: value[0]!.requestIds, supplierId: supplier });
  for (const step of ["submit", "order"]) await call(page, "POST", `/api/v1/purchase/orders/${orders[0]!.id}/${step}`);
  await page.goto(`/#/purchase/orders/${orders[0]!.id}`);
  await page.getByRole("button", { name: /Wareneingang/ }).first().click();
  const receipt = mask(page).first();
  await receipt.getByRole("button", { name: /Buchen|Sichern|Wareneingang/ }).last().click();
  const print = dialog(page, "Etiketten drucken (1)");
  await expect(print).toBeVisible();
  await shot(page, "receipt-labels");
  await print.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByRole("button", { name: "Teile-Aufkleber drucken" })).toBeVisible();
  // Die Zeile nennt die Reparatur, das Ticket steht unter „Zusammenhang“
  await openSection(page, "Positionen");
  await expect(page.getByRole("link", { name: /^für 70\d{5}/ })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: String(ticket.Number) })).toBeVisible();
  await shot(page, "receipt");
  await accessible(page);
  const pdf = await page.request.get(`/api/v1/labels/receipts?ids=${page.url().split("/").pop()!}&format=70x24`);
  expect(pdf.status()).toBe(200);
  if (process.env.SHOT) (await import("node:fs")).writeFileSync(`${process.env.SHOT}-label.pdf`, await pdf.body());
  await expectClean(page);
});
