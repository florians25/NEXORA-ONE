import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, portalLogin, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();

const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Fachdaten über die API derselben Sitzung; die Oberfläche prüft danach nur ihren eigenen Teil. */
async function api<T>(page: Page, method: string, url: string, body?: object): Promise<T> {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"];
  const res = await page.request.fetch(url, { method, headers: { accept: "application/json", ...(token ? { "x-csrf-token": token } : {}), origin: new URL(page.url()).origin }, ...(body ? { data: body } : {}) });
  expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return await res.json() as T;
}
/** Eigener Kunde je Test, damit die Prüfungen einander nicht stören */
async function customer(page: Page, devices: object[]) {
  const name = unique("Inventarkunde");
  const { ID } = await api<{ ID: string }>(page, "POST", "/odata/v4/BusinessPartners", { Name: name, IsCustomer: true });
  const site = (await api<{ ID: string }>(page, "POST", `/odata/v4/BusinessPartners(${ID})/Sites`, { Name: "Zentrale", City: "Hamburg", Country: "DE" })).ID;
  await api(page, "POST", `/odata/v4/BusinessPartners(${ID})/Contacts`, { FirstName: "Pia", LastName: "Prüfung" });
  const items = [];
  for (const d of devices) items.push(await api<{ ID: string; Number: string }>(page, "POST", "/odata/v4/ConfigurationItems", { PartnerID: ID, Type: "workstation", SiteID: site, ...d }));
  return { id: ID, name, items };
}
async function choose(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string | RegExp) {
  await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).press("F4");
  await page.getByRole("option", { name: option }).first().click();
}
async function sign(page: Page) {
  const pad = mask(page).locator("canvas");
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 20, { steps: 4 });
  await page.mouse.move(box.x + 150, box.y + 60, { steps: 4 });
  await page.mouse.up();
}

test("Gerät: Inventardaten, technische Daten, Ausgabe mit Unterschrift, gesammelte Rücknahme, Entsorgung", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const k = await customer(page, [{ Name: "Notebook Ausgabe", Status: "stock" }]), device = k.items[0]!;
  await page.goto(`/#/assets/${device.ID}`);
  await expect(heading(page, "Notebook Ausgabe")).toBeVisible();
  const dialog = mask(page);

  await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
  await dialog.getByRole("textbox", { name: /^Anschaffungswert/ }).fill("1.249,90");
  await dialog.getByRole("textbox", { name: /^Raum oder Platz/ }).fill("Büro 3");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Büro 3").filter({ visible: true }).first()).toBeVisible();
  await openSection(page, "Technik und Benutzer");
  await page.getByRole("button", { name: "Technische Daten ändern" }).click();
  await dialog.getByRole("textbox", { name: /^MAC-Adresse/ }).fill("001a2b3c4d5e");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("00:1A:2B:3C:4D:5E")).toBeVisible();
  expect((await api<{ value: string }>(page, "GET", `/api/v1/inventory/items/${device.ID}`)).value).toBe("1249.90");

  await page.getByRole("button", { name: "Ausgeben", exact: true }).click();
  await choose(page, dialog, "Person", "Pia Prüfung");
  await expect(dialog.getByRole("textbox", { name: /^Empfangen von/ })).toHaveValue("Pia Prüfung");
  await dialog.getByRole("textbox", { name: /^Zubehör/ }).fill("Netzteil, Tasche");
  await sign(page);
  await shot(page, "dialog-ausgabe");
  await accessible(page);
  await dialog.getByRole("button", { name: "Ausgeben", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Zurücknehmen", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Pia Prüfung" }).click();

  await expect(heading(page, "Pia Prüfung")).toBeVisible();
  await openSection(page, "Aktuell");
  await expect(page.getByRole("row", { name: /Notebook Ausgabe/ })).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Gesammelt zurücknehmen" }).click();
  await dialog.getByRole("textbox", { name: /^Bemerkung/ }).fill("Austritt, Gerät per Post zurück");
  await dialog.getByRole("button", { name: "Zurücknehmen", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Keine Geräte zugeordnet")).toBeVisible();
  await openSection(page, "Verlauf");
  await expect(page.getByRole("link", { name: /52\d{5} \(PDF\)/ })).toHaveCount(2);

  await page.goto(`/#/assets/${device.ID}`);
  await expect(heading(page, "Notebook Ausgabe")).toBeVisible();
  await page.getByRole("button", { name: "Zustand ändern" }).click();
  await choose(page, dialog, "Neuer Zustand", "Entsorgt");
  await dialog.getByRole("textbox", { name: /^Begründung/ }).fill("Totalschaden");
  await choose(page, dialog, "Datenträger", "Vernichtet");
  await dialog.getByRole("textbox", { name: /^Nachweis/ }).fill("Zertifikat 88");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Lager/Reserve → Entsorgt")).toBeVisible();
  await shot(page, "geraet-verlauf");
  await accessible(page);
  expectClean(page);
});

test("Inventur: scannen, unbekanntes Gerät, fehlend, Abschluss übernimmt die Auswahl", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const k = await customer(page, [{ Name: "Zählgerät A", SerialNumber: unique("SN").replace(" ", "-") }, { Name: "Zählgerät B" }]);
  await page.goto(`/#/assets?partner=${k.id}`);
  await expect(page.getByRole("heading", { name: k.name })).toBeVisible();
  await page.getByRole("button", { name: "Inventur starten" }).click();
  const dialog = mask(page);
  await dialog.getByRole("button", { name: "Inventur starten" }).click();
  await expect(page.getByRole("heading", { name: /^Inventur 54/, level: 1 })).toBeVisible();

  const scan = page.getByRole("searchbox", { name: "Etikett scannen" });
  await scan.fill(k.items[0]!.Number);
  await scan.press("Enter");
  await expect(page.getByText(new RegExp(`Zählgerät A · ${k.items[0]!.Number}: Gefunden`)).first()).toBeVisible();
  await expect(scan).toBeFocused();
  await scan.fill(k.items[0]!.Number);
  await scan.press("Enter");
  await expect(page.getByText(/^Bereits erfasst:/).first()).toBeVisible();
  const serial = unique("NEU").replace(" ", "-");
  await scan.fill(serial);
  await scan.press("Enter");
  await expect(dialog.getByRole("textbox", { name: /^Seriennummer/ })).toHaveValue(serial);
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("Neuer Drucker");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row", { name: /Neuer Drucker/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Inventur abschließen" })).toBeDisabled();
  await page.getByRole("button", { name: "Rest als fehlend" }).click();
  await page.getByRole("alertdialog").or(dialog).getByRole("button", { name: "Rest als fehlend" }).click();
  await expect(page.getByRole("button", { name: "Inventur abschließen" })).toBeEnabled();
  await shot(page, "inventur");
  await accessible(page);
  await page.getByRole("button", { name: "Inventur abschließen" }).click();
  await dialog.getByRole("checkbox", { name: /^Zählgerät B/ }).click(); // bleibt im Bestand
  await shot(page, "dialog-abschluss");
  await accessible(page);
  await dialog.getByRole("button", { name: "Inventur abschließen" }).click();
  await expect(page.getByRole("button", { name: "Protokoll öffnen" })).toBeVisible();
  await expect(page.getByText("Ins Inventar übernommen")).toHaveCount(1);

  await page.goto(`/#/assets?partner=${k.id}&status=present`);
  await expect(page.getByRole("heading", { name: "Geräte (3)" })).toBeVisible();
  await page.goto("/#/inventory/counts");
  await expect(page.getByRole("row", { name: new RegExp(k.name) })).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test("Inventar eines Kunden: Kennzahlen, Filter, Sammelaktion, Bericht", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const k = await customer(page, [{ Name: "Sammel A" }, { Name: "Sammel B", SerialNumber: unique("S").replace(" ", "-"), PurchaseValue: "100.00" }]);
  await page.goto(`/#/assets?partner=${k.id}`);
  await expect(page.getByRole("button", { name: /^Im Bestand 2/ })).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: /^Ohne Seriennummer 1/ }).click();
  await expect(page.getByRole("heading", { name: "Geräte (1)" })).toBeVisible();
  await page.getByRole("button", { name: /^Ohne Person 2/ }).click();
  await expect(page.getByRole("heading", { name: "Geräte (2)" })).toBeVisible();
  await page.getByRole("columnheader").getByRole("checkbox").first().click();
  await page.getByRole("button", { name: "Auswahl ändern" }).click();
  const dialog = mask(page);
  await choose(page, dialog, "Zu ändernde Angabe", "Person");
  await choose(page, dialog, "Person", "Pia Prüfung");
  await dialog.getByRole("button", { name: "Weiter" }).click();
  await expect(page.getByText("2 von 2 geändert")).toBeVisible();
  await mask(page).getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByRole("heading", { name: "Geräte (0)" })).toBeVisible();
  const [report] = await Promise.all([page.context().waitForEvent("request", (r) => r.url().includes("/inventory/report?")), page.getByRole("button", { name: "Bericht (PDF)" }).click()]);
  expect(new URL(report.url()).searchParams.get("partnerId")).toBe(k.id);
  expectClean(page);
});

test("Kundenportal: Inventar sehen, neue Person melden", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/devices");
  await page.getByRole("listitem").filter({ hasText: "Warenwirtschaftsserver" }).click();
  await expect(heading(page, "Warenwirtschaftsserver")).toBeVisible();
  await expect(page.getByText("2.890,00 €")).toBeVisible();
  await expect(page.getByText("192.168.20.10")).toBeVisible();
  await expect(page.getByText("Hardwarehandel Elbe")).toHaveCount(0);
  await shot(page, "portal-geraet");
  await accessible(page);
  await page.getByRole("button", { name: "Änderung melden" }).click();
  const dialog = mask(page);
  await dialog.getByRole("textbox", { name: "Name der Person" }).fill("Jonas Lindental");
  await accessible(page);
  await dialog.getByRole("button", { name: "Melden", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "Neuer Besitzer: Warenwirtschaftsserver" }).first()).toBeVisible();
  expectClean(page);
});
