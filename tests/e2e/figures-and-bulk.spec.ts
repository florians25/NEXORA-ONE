import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, expectClean, login, problems, unique, watch, mask, popinRules } from "./helpers.ts";

// Eigene Kennzahlen der Startseite, frei wählbare Zeiträume und Mehrfachaktionen in weiteren Listen
watch();
test.setTimeout(90_000);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); } };
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const dialog = (page: Page) => mask(page).last();
async function accessible(page: Page, within?: string) {
  const axe = new AxeBuilder({ page }).disableRules(await popinRules(page));
  const { violations } = await (within ? axe.include(within) : axe).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const call = <T = { id: string; ID: string }>(page: Page, method: string, url: string, body?: object, headers: Record<string, string> = {}) => page.evaluate(async ([m, u, b, h]) => {
  const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
  const res = await fetch(u, { method: m, headers: { "X-CSRF-Token": token, ...(b ? { "Content-Type": "application/json" } : {}), ...h }, ...(b ? { body: JSON.stringify(b) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}, [method, url, body, headers] as const) as Promise<T>;
const customer = async (page: Page) => (await call<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=Name eq 'Bäckerei Lindental GmbH'")).value[0].ID;
const selectAll = (page: Page) => page.getByRole("checkbox", { name: "Alle markieren" }).filter({ visible: true }).first().click();
async function result(page: Page, summary: string) {
  await expect(dialog(page)).toContainText(summary, { timeout: 30_000 });
  await button(page, "Schließen").click();
}

test("Eigene Kennzahlen: anlegen, hervorheben, umordnen, öffnen, gelöschte Ansicht, entfernen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const label = unique("Kennzahl"), partner = await customer(page);
  for (const i of [1, 2, 3]) await call(page, "POST", "/odata/v4/Leads", { Company: `${label} ${i}` });
  await call(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: partner, Title: label, Description: "Bitte prüfen", Impact: 3, Urgency: 3 });
  const leads = await call(page, "POST", "/api/v1/views", { list: "leads", name: `${label} Leads`, shared: false, state: { q: label } });
  const tickets = await call<{ id: string }>(page, "POST", "/api/v1/views", { list: "tickets", name: `${label} Tickets`, shared: false, state: { q: label, mode: "board", view: "all" } });
  await page.goto("/#/");
  await page.reload();
  const section = page.locator("[id$='card-tiles']");
  const add = async (view: string, title?: string, threshold?: string) => {
    await button(page, "Kennzahl hinzufügen").click();
    await choose(page, dialog(page), "Gespeicherte Ansicht", view);
    await expect(dialog(page).getByRole("textbox", { name: /^Bezeichnung/ })).toHaveValue(view.replace(/^\w+: /, ""));
    if (title) await dialog(page).getByRole("textbox", { name: /^Bezeichnung/ }).fill(title);
    if (threshold) await dialog(page).getByRole("textbox", { name: /^Hervorheben ab/ }).fill(threshold);
    await button(page, "Sichern").click();
  };
  await button(page, "Eigene Kennzahlen").click();
  await accessible(page);
  await add(`Leads: ${label} Leads`, `${label} A`, "0");
  await expect(dialog(page)).toContainText("Bezeichnung"); // 0 ist keine Schwelle, der Dialog bleibt offen
  await dialog(page).getByRole("textbox", { name: /^Hervorheben ab/ }).fill("3");
  await button(page, "Sichern").click();
  await expect(dialog(page).getByRole("row", { name: new RegExp(`${label} A`) })).toBeVisible();
  await add(`Tickets: ${label} Tickets`);
  const rows = dialog(page).getByRole("row").filter({ hasText: label });
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByRole("button", { name: /^Nach oben/ }).click();
  await expect(rows.nth(0)).toContainText(`${label} Tickets`);
  await shot(page, "kennzahlen-verwalten");
  await accessible(page);
  await button(page, "Schließen").click();
  const figures = section.getByRole("button").filter({ hasText: label });
  await expect(figures).toHaveCount(2);
  await expect(figures.nth(0)).toContainText(/1/);
  await expect(figures.nth(1)).toContainText("Leads · 3 oder mehr");
  await page.waitForLoadState("networkidle");
  await shot(page, "startseite");
  await accessible(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "startseite-schmal");
  await page.setViewportSize({ width: 1280, height: 800 });
  await figures.nth(1).click();
  await expect(page.getByRole("heading", { name: "Leads (3)" })).toBeVisible();
  // Auch eine als Tafel gespeicherte Ansicht öffnet die Tabelle mit denselben Treffern
  await page.goto("/#/");
  await figures.nth(0).click();
  await expect(page.getByRole("heading", { name: "Tickets (1)" })).toBeVisible();
  // Ansicht gelöscht: verständlicher Text; ein Klick führt zur Verwaltung
  await call(page, "DELETE", `/api/v1/views/${tickets.id}`, undefined, { "If-Match": "*" });
  await page.goto("/#/");
  await page.reload();
  const gone = section.locator(".nxKpi").filter({ hasText: "Ansicht gelöscht oder nicht mehr geteilt" });
  await expect(gone).toContainText(label);
  await gone.click();
  await expect(rows).toHaveCount(2);
  for (const left of [1, 0]) { await rows.first().getByRole("button", { name: /^Entfernen/ }).click(); await expect(rows).toHaveCount(left); }
  await button(page, "Schließen").click();
  await expect(figures).toHaveCount(0);
  await call(page, "DELETE", `/api/v1/views/${leads.id}`, undefined, { "If-Match": "*" });
  expectClean(page);
});

test("Zeitraum: Vorgabe, Auswahl und eigener Zeitraum bleiben je Auswertung erhalten", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const flow = page.locator("[id$='flowPeriod-preset']").filter({ visible: true }), sla = page.locator("[id$='slaPeriod-preset']").filter({ visible: true });
  await expect(flow).toContainText("14 Tage");
  await expect(sla).toContainText("30 Tage");
  const pick = async (at: typeof flow, option: string) => {
    await at.click();
    // Geschlossene Listen anderer Auswahlen liegen noch im Dokument
    await page.getByRole("option", { name: option, exact: true }).filter({ visible: true }).click();
    await expect(page.locator(".sapMSltPicker").filter({ visible: true })).toHaveCount(0);
  };
  await pick(flow, "Letzte 90 Tage");
  await page.waitForLoadState("networkidle");
  await accessible(page);
  await shot(page, "zeitraum-startseite");
  await page.reload();
  await expect(flow).toContainText("90 Tage");
  await expect(sla).toContainText("30 Tage"); // jede Auswertung für sich
  await pick(flow, "Eigener Zeitraum");
  const range = page.locator("[id$='flowPeriod-range'] input");
  await range.fill("01.02.2026 - 28.02.2026");
  await range.press("Enter");
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(range).toHaveValue(/01\.02\.2026.*28\.02\.2026/);
  await pick(flow, "Letzte 14 Tage");
  await expect(range).toHaveCount(0);
  for (const [route, id] of [["workshop/analytics", "period-preset"], ["pipeline", "period-preset"], ["quality", "period-preset"]]) {
    await page.goto(`/#/${route}`);
    const select = page.locator(`[id$='${id}']`).filter({ visible: true });
    await expect(select).toContainText("90 Tage");
    await pick(select, "Letzte 30 Tage");
    await page.waitForLoadState("networkidle");
    await accessible(page);
    await shot(page, `zeitraum-${route.replace("/", "-")}`);
    await page.goto(`/#/${route}`); // ohne den Zeitraum in der Adresse
    await page.reload();
    await expect(select).toContainText("30 Tage");
    await pick(select, "Letzte 90 Tage");
    await page.waitForLoadState("networkidle");
  }
  expectClean(page);
});

test("Mehrfachaktionen: Leads aller Treffer, Angebote, Aufträge und Partner; ein Konflikt steht in Worten da", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const label = unique("Masse"), partner = await customer(page);
  for (let i = 1; i <= 52; i++) await call(page, "POST", "/odata/v4/Leads", { Company: `${label} ${i}` });
  await page.goto(`/#/leads?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: "Leads (52)" })).toBeVisible();
  await expect(button(page, "Status setzen")).toHaveCount(0);
  await selectAll(page);
  await button(page, "Alle 52 auswählen").click();
  // Mitgescrollt bleiben die Aktionen im Blick; geprüft wird von oben, wo keine Zeile halb unter der Leiste liegt
  await expect(button(page, "Status setzen")).toBeInViewport();
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -5000);
  await shot(page, "leads");
  await accessible(page);
  await button(page, "Status setzen").click();
  await choose(page, dialog(page), "Status", "Qualifiziert");
  await button(page, "Übernehmen").click();
  await result(page, "52 von 52 geändert");
  expect((await call<{ "@odata.count": number }>(page, "GET", `/odata/v4/Leads?$count=true&$top=0&$filter=${encodeURIComponent(`contains(Company,'${label}') and Status eq 'qualified'`)}`))["@odata.count"]).toBe(52);

  // Angebote: Datum zum Nachfassen
  for (const i of [1, 2]) await call(page, "POST", "/odata/v4/SalesDocuments", { Kind: "quote", PartnerID: partner, Title: `${label} ${i}` });
  await page.goto(`/#/quotes?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: /\(2\)$/ })).toBeVisible();
  await selectAll(page);
  await button(page, "Nachfassen am").click();
  await dialog(page).getByRole("combobox").or(dialog(page).getByRole("textbox")).first().fill("15.03.2027");
  await button(page, "Übernehmen").click();
  await result(page, "2 von 2 geändert");
  await expect(page.getByRole("row").filter({ hasText: label }).first()).toContainText("15.03.2027");

  // Serviceaufträge: Einer wurde zwischenzeitlich geändert, die übrigen gehen durch
  const orders: string[] = [];
  for (const i of [1, 2]) orders.push((await call(page, "POST", "/odata/v4/ServiceOrders", { PartnerID: partner, Title: `${label} ${i}` })).ID);
  await page.goto(`/#/orders?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: /\(2\)$/ })).toBeVisible();
  await call(page, "PATCH", `/odata/v4/ServiceOrders(${orders[0]})`, { Priority: 4 }, { "If-Match": "*" });
  await selectAll(page);
  await button(page, "Priorität setzen").click();
  await choose(page, dialog(page), "Priorität", "2 Hoch");
  await button(page, "Übernehmen").click();
  await expect(dialog(page)).toContainText("1 von 2 geändert");
  await expect(dialog(page).getByRole("listitem").filter({ hasText: `${label} 1` })).toContainText(/zwischenzeitlich|inzwischen/);
  await shot(page, "konflikt");
  await accessible(page, "[role=dialog]"); // die Kacheln der Auftragsliste dahinter prüft orders.spec.ts
  await button(page, "Schließen").click();

  // Geschäftspartner archivieren
  for (const i of [1, 2]) await call(page, "POST", "/odata/v4/BusinessPartners", { Kind: "company", Name: `${label} ${i}`, IsProspect: true });
  await page.goto(`/#/partners?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: /\(2\)$/ })).toBeVisible();
  await selectAll(page);
  await button(page, "Status setzen").click();
  await choose(page, dialog(page), "Status", "Archiviert");
  await button(page, "Übernehmen").click();
  await result(page, "2 von 2 geändert");
  expect(problems.get(page)).toEqual([expect.stringMatching(/^412 .*ServiceOrders/)]);
});

test("Mehrfachaktionen: Reparaturen, Bestellungen und Rechnungen, ohne Festschreiben und Storno", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const label = unique("Werk"), partnerId = await customer(page);
  for (const i of [1, 2]) await call(page, "POST", "/api/v1/repairs", { partnerId, deviceName: `${label} ${i}`, symptom: "startet nicht" });
  await page.goto(`/#/workshop/repairs?mode=table&q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: "Reparaturen (2)" })).toBeVisible();
  await selectAll(page);
  await shot(page, "reparaturen");
  await expect(button(page, "Etiketten drucken")).toBeVisible();
  await button(page, "Techniker zuweisen").click();
  await button(page, "Übernehmen").click();
  await result(page, "2 von 2 geändert");

  const supplier = (await call<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=IsSupplier eq true&$top=1")).value[0].ID;
  // Eine Bestellung ohne Positionen lässt sich nicht abschließen und wird mit Grund genannt
  const full = await call<{ id: string; number: string }>(page, "POST", "/api/v1/purchase/orders", { supplierId: supplier, items: [{ name: label, quantity: "1", unitPrice: "10" }] });
  const empty = await call<{ id: string }>(page, "POST", "/api/v1/purchase/orders", { supplierId: supplier });
  const numbers = await Promise.all([full.id, empty.id].map(async (id) => (await call<{ number: string }>(page, "GET", `/api/v1/purchase/orders/${id}`)).number));
  await page.goto("/#/purchase/orders");
  for (const n of numbers) await page.getByRole("row").filter({ hasText: n }).first().getByRole("checkbox").click();
  await button(page, "Abschließen").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Abschließen" }).click();
  await expect(dialog(page)).toContainText("1 von 2 geändert");
  await expect(dialog(page).getByRole("listitem").filter({ hasText: numbers[1] })).toContainText("Nicht geändert");
  await button(page, "Schließen").click();

  await page.goto("/#/finance/invoices");
  await expect(page.getByRole("heading", { name: /^Ausgangsrechnungen \(\d+\)$/ })).toBeVisible();
  await call(page, "POST", "/api/v1/invoices", { partnerId, kind: "invoice", title: label });
  await page.goto(`/#/finance/invoices?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: "Ausgangsrechnungen (1)" })).toBeVisible();
  await selectAll(page);
  await expect(button(page, "PDFs laden")).toBeVisible();
  for (const name of [/Festschreiben/, /Storn/]) await expect(button(page, name)).toHaveCount(0);
  await shot(page, "rechnungen");
  await accessible(page);
  await button(page, "PDFs laden").click();
  await expect(page.getByRole("alertdialog")).toContainText("Entwürfe haben noch kein festes PDF");
  await page.keyboard.press("Escape");
  await button(page, "Per E-Mail senden").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Senden", exact: true }).click();
  await expect(dialog(page)).toContainText("0 von 1 an den Postausgang übergeben");
  await expect(dialog(page)).toContainText("nur bei festgeschriebenen Rechnungen");
  await button(page, "Schließen").click();
  expect(problems.get(page)!.every((p) => /^(422 .*submit|409 .*send)/.test(p))).toBe(true);
});
