import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Page, test } from "@playwright/test";
import { choose, expectClean, heading, login, portalLogin, problems, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();

async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const first = async (page: Page, set: string, filter = "") => {
  const { value } = await (await page.request.get(`/odata/v4/${set}?$top=1${filter ? `&$filter=${encodeURIComponent(filter)}` : ""}`)).json() as { value: { ID: string; Name: string }[] };
  return value[0]!;
};
const status = (page: Page, text: string) => expect(page.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText(text);

test("Annahme, Diagnose, Freigabe im Portal, Reparatur, Endprüfung und Übergabe", async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000);
  const device = unique("Kassendrucker");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/workshop/repairs");
  await page.getByRole("button", { name: "Reparatur anlegen" }).click();
  const intake = dialog(page, "Reparatur anlegen");
  await expect(intake.getByText(/keine Kennwörter/)).toBeVisible();
  await intake.getByRole("textbox", { name: /^Kunde/ }).fill("Bäckerei");
  await page.getByRole("option", { name: /Lindental/ }).first().click();
  await intake.getByRole("textbox", { name: /^Gerätebezeichnung/ }).fill(device);
  await intake.getByRole("textbox", { name: /^Seriennummer/ }).fill(unique("KD").replace(" ", "-"));
  await intake.getByRole("textbox", { name: /^Fehlerbeschreibung/ }).fill("Druckt nicht. PIN: 4711");
  await intake.getByRole("textbox", { name: /^Zustand/ }).fill("Leichte Kratzer");
  await intake.getByRole("textbox", { name: /^Zubehör/ }).fill("Netzteil");
  await choose(page, intake, "Verantwortung für die Datensicherung", "Gerät ohne Daten");
  await choose(page, intake, "Zugang zum Gerät", "Nicht erforderlich");
  // Zugangsdaten im Freitext lehnt der Server ab
  await intake.getByRole("button", { name: "Anlegen" }).click();
  await expect.poll(() => problems.get(page)!.some((x) => x.startsWith("422"))).toBe(true);
  problems.set(page, []);
  await page.getByRole("alertdialog").getByRole("button").first().click({ timeout: 2_000 }).catch(() => undefined);
  await intake.getByRole("textbox", { name: /^Fehlerbeschreibung/ }).fill("Druckt nicht");
  await intake.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(device) })).toBeVisible();
  await status(page, "Angenommen");
  await page.getByRole("button", { name: "Diagnose beginnen" }).click();
  await status(page, "In Diagnose");

  await page.getByRole("button", { name: "Befund eintragen" }).click();
  const findings = dialog(page, "Befund");
  await findings.getByRole("textbox", { name: /^Diagnose/ }).fill("Druckkopf verschlissen");
  await findings.getByRole("button", { name: "Sichern" }).click();
  await expect(findings).toBeHidden();

  // Ein Voranschlag ist freiwillig und steht deshalb unter den weiteren Schritten; er führt zu den Positionen
  await page.getByRole("button", { name: "Weitere Schritte" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "Voranschlag senden" }).click();
  const lines = page.getByRole("grid", { name: /^Positionen des Voranschlags/ }).or(page.getByRole("table", { name: /^Positionen des Voranschlags/ })), entry = page.getByRole("textbox", { name: "Artikelnummer" }).last(), first = page.getByRole("textbox", { name: "Artikelnummer" }).first();
  await expect(lines.getByText("Werkstattarbeit", { exact: true })).toBeVisible();
  await accessible(page);
  // Nur angelegte Artikel: Eine unbekannte Nummer bleibt am Feld stehen
  await entry.fill("499999");
  await entry.press("Enter");
  await expect(page.getByText("Kein Artikel mit der Nummer 499999").first()).toBeAttached();
  // Artikelnummer bringt Bezeichnung, Einheit und Preis des Kunden mit
  const flat = (await page.evaluate(async () => (await fetch("/odata/v4/Products?$select=Number&$filter=startswith(Name,'Einrichtung je')")).json()) as { value: { Number: string }[] }).value[0]!.Number;
  await first.fill(flat);
  await first.press("Enter");
  await expect(lines.getByText("Einrichtung je Arbeitsplatz", { exact: true })).toBeVisible();
  await expect(lines.getByText("pauschal", { exact: true })).toBeVisible();
  // Einzelheiten der Position auf eigener Seite
  await lines.getByText("Einrichtung je Arbeitsplatz", { exact: true }).click();
  await expect(page.getByText("Position 1 von 1")).toBeVisible();
  await accessible(page);
  await page.getByRole("textbox", { name: "Zusatz zum Artikel" }).fill("Druckkopf instand setzen");
  await page.getByRole("textbox", { name: "Einzelpreis" }).fill("80");
  await page.getByRole("button", { name: "Übernehmen" }).click();
  await expect(lines.getByText("Druckkopf instand setzen", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Positionen speichern" }).click();
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  await page.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  const estimate = dialog(page, "Voranschlag bereitstellen");
  await estimate.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  await expect(estimate).toBeHidden();
  await status(page, "Wartet auf Freigabe");
  await expect(page.getByText(/fehlt noch: Freigabe des Kunden/)).toBeVisible();
  const id = /repairs\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const context = await browser.newContext({ baseURL, locale: "de-DE", timezoneId: "Europe/Berlin" }), customer = await context.newPage();
  await portalLogin(customer, "mara@lindental.example");
  await customer.goto(`/portal/#/repairs/${id}`);
  await expect(customer.getByRole("heading", { level: 1, name: device })).toBeVisible();
  await expect(customer.getByText(/Einrichtung je Arbeitsplatz/)).toContainText("Druckkopf instand setzen");
  await accessible(customer);
  await customer.getByRole("button", { name: "Freigeben" }).click();
  const decide = dialog(customer, /^Freigeben/);
  await expect(decide.getByText(/zum Gesamtbetrag von/)).toBeVisible();
  await decide.getByRole("button", { name: "Freigeben" }).click();
  await expect(customer.getByText(/^Angenommen von/)).toBeVisible();
  await context.close();

  await page.reload();
  await expect(page.getByText("Freigabe liegt vor")).toBeVisible();
  // Die Zustimmung setzt die Reparatur von selbst fort
  await status(page, "In Reparatur");
  // Fehlen die ausgeführten Arbeiten, fragt der Schritt gleich danach
  await page.getByRole("button", { name: "Zur Endprüfung" }).click();
  const finish = dialog(page, "Zur Endprüfung");
  await finish.getByRole("textbox", { name: /^Ausgeführte Arbeiten/ }).fill("Druckkopf gereinigt und justiert");
  await finish.getByRole("button", { name: "Zur Endprüfung" }).click();
  await status(page, "Endprüfung");
  await expect(page.getByText("Druckkopf gereinigt und justiert").filter({ visible: true }).first()).toBeVisible();
  // Zurückstellen verlangt eine Begründung, danach geht es ohne Prüfpunkte weiter
  await page.getByRole("button", { name: "Zurückstellen" }).click();
  const back = dialog(page, "Zurückstellen");
  await back.getByRole("textbox").fill("Testdruck streifig, noch einmal reinigen");
  await back.getByRole("button", { name: "Zurückstellen" }).click();
  await status(page, "In Reparatur");
  await page.getByRole("button", { name: "Zur Endprüfung" }).click();
  await status(page, "Endprüfung");
  await page.getByRole("button", { name: "Endprüfung bestanden" }).click();
  await status(page, "Abholbereit");
  // Rechnung direkt aus der Reparatur; beide Vorgänge verweisen aufeinander
  const number = (await page.getByRole("heading", { level: 1 }).filter({ visible: true }).textContent())!.split(" ")[0]!;
  await openSection(page, "Rechnung");
  await accessible(page);
  await page.getByRole("button", { name: "Rechnung erstellen" }).filter({ visible: true }).last().click();
  await expect(page).toHaveURL(/finance\/invoices\/[0-9a-f-]{36}/);
  await expect(page.getByText("Entwurf").filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: number }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`repairs/${id}`));
  await openSection(page, "Rechnung");
  await expect(page.getByRole("button", { name: "Rechnung erstellen" })).toHaveCount(0);
  await openSection(page, "Überblick");
  await page.getByRole("button", { name: "Gerät übergeben" }).click();
  const handover = dialog(page, /^Übergabe/);
  await handover.getByRole("textbox", { name: /^Empfangen von/ }).fill("Mara Linden");
  await handover.getByRole("textbox", { name: /^Bemerkung/ }).fill("Kundin in Eile");
  await handover.getByRole("button", { name: "Übergabe" }).click();
  await expect(handover).toBeHidden();
  await status(page, "Übergeben");
  await page.getByRole("button", { name: "Abschließen" }).click();
  await status(page, "Abgeschlossen");
  const report = await page.request.get(`/api/v1/repairs/${id}/report.pdf`);
  expect(report.headers()["content-type"]).toContain("application/pdf");
  expectClean(page);
});

test("Übersicht mit Statusleiste und Suche; Reparatur vom Gerät aus", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/workshop/repairs");
  await page.getByText("Kassenterminal K3").filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: /Kassenterminal K3/ })).toBeVisible();
  await expect(page.getByText("Eigene Kosten", { exact: true })).toHaveCount(0);
  // Statusleiste: ein Klick filtert, ein zweiter zeigt wieder alle offenen
  await page.goto("/#/workshop/repairs");
  const parts = page.getByRole("button", { name: /^Wartet auf Teile/ }).filter({ visible: true });
  await expect(parts).toHaveAttribute("aria-pressed", "false");
  await parts.click();
  await expect(page).toHaveURL(/status=parts/); await expect(parts).toHaveAttribute("aria-pressed", "true");
  const list = page.getByRole("grid", { name: /^Reparaturen/ }).or(page.getByRole("table", { name: /^Reparaturen/ })).filter({ visible: true });
  await expect(list).toContainText("Teile beschaffen"); await expect(list).not.toContainText("Freigabe einholen");
  await parts.click();
  await expect(list).toContainText("Freigabe einholen");
  await page.goto("/#/workshop/repairs");
  await page.getByRole("searchbox", { name: "Suche", exact: true }).fill("Kassenterminal");
  await page.getByRole("searchbox", { name: "Suche", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Reparaturen (1)" })).toBeVisible();
  await expect(page).toHaveURL(/Kassenterminal/);
  const { ID } = await first(page, "ConfigurationItems", "SerialNumber ne ''");
  await page.goto(`/#/assets/${ID}`);
  await openSection(page, "Reparatur und Wartung");
  await page.getByRole("button", { name: "Zählerstand erfassen" }).click();
  const unit = `Seiten ${Date.now().toString(36).slice(-5)}`, meter = dialog(page, /^Zählerstand erfassen/);
  await meter.getByRole("textbox", { name: /^Einheit/ }).fill(unit);
  await meter.getByRole("textbox", { name: /^Zählerstand/ }).fill("1200");
  await meter.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText(`1.200 ${unit}`).first()).toBeVisible();
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Reparatur anlegen" }).click();
  await expect(dialog(page, "Reparatur anlegen").getByRole("textbox", { name: /^Gerätebezeichnung/ })).not.toHaveValue("");
  expectClean(page);
});

test("Wartungsplan anlegen, verschieben und Verlauf ansehen", async ({ page }) => {
  test.setTimeout(90_000);
  const title = unique("USV prüfen");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/workshop/maintenance");
  await expect(heading(page, "Wartung")).toBeVisible();
  await expect(page.getByRole("heading", { name: "In diesem Monat fällig" })).toBeVisible();
  await page.getByRole("button", { name: "Wartungsplan anlegen" }).click();
  const plan = dialog(page, "Wartungsplan anlegen");
  await plan.getByRole("textbox", { name: /^Kunde/ }).fill("Bäckerei");
  await page.getByRole("option", { name: /Lindental/ }).first().click();
  await plan.getByRole("textbox", { name: /^Titel/ }).fill(title);
  await plan.getByRole("textbox", { name: /^Erste Fälligkeit/ }).fill("01.06.2027");
  await plan.getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeHidden();
  await page.getByRole("option", { name: "Wartungspläne" }).click();
  await page.getByRole("button", { name: `Verschieben: ${title}` }).click();
  const move = dialog(page, /^Verschieben/);
  await move.getByRole("textbox", { name: /^Neuer Termin/ }).fill("15.06.2027");
  await move.getByRole("textbox", { name: /^Begründung/ }).fill("Betriebsferien");
  await move.getByRole("button", { name: "Verschieben" }).click();
  await expect(page.getByRole("row", { name: new RegExp(title) }).getByText("15.06.2027")).toBeVisible();
  await page.getByRole("button", { name: `Verlauf des Plans: ${title}` }).click();
  await expect(dialog(page, /^Verlauf des Plans/).getByText("Betriebsferien")).toBeVisible();
  expectClean(page);
});

test("Ausfallzeit im Wartungsprotokoll festhalten und je Plan auswerten", async ({ page }) => {
  const title = unique("Kassenwartung");
  await login(page, "inhaber@nordlicht.example");
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const post = async (url: string, data?: object) => { const r = await page.request.post(url, { ...(data ? { data } : {}), headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*", Accept: "application/json" } }); expect(r.ok()).toBe(true); };
  const today = new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" }), partner = await first(page, "BusinessPartners", "startswith(Name,'Bäckerei')");
  await post("/odata/v4/MaintenancePlans", { PartnerID: partner.ID, Title: title, FirstDue: today, DowntimeMinutes: 30 });
  await post("/api/v1/maintenance-plans/run");
  const order = await first(page, "ServiceOrders", `Title eq '${title}'`);
  await post(`/api/v1/service-orders/${order.ID}/status`, { status: "in_progress" });
  await page.goto(`/#/workshop/maintenance?mode=orders&q=${encodeURIComponent(title)}`);
  await page.getByRole("row", { name: new RegExp(title) }).getByRole("button", { name: "Wartungsprotokoll" }).click();
  const protocol = dialog(page, /^Wartungsprotokoll/);
  await protocol.getByRole("textbox", { name: /^Zusammenfassung/ }).fill("Gereinigt");
  await protocol.getByRole("textbox", { name: /^Ausfallzeit/ }).fill("eine Stunde");
  await protocol.getByRole("button", { name: "Protokoll festschreiben" }).click();
  await expect(page.getByText("Bitte ganze Minuten eingeben.").filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button").first().click({ timeout: 2_000 }).catch(() => undefined);
  await protocol.getByRole("textbox", { name: /^Ausfallzeit/ }).fill("75");
  await protocol.getByRole("button", { name: "Protokoll festschreiben" }).click();
  await expect(protocol).toBeHidden();
  await page.goto("/#/workshop/maintenance?mode=downtime");
  const row = page.getByRole("row", { name: new RegExp(title) });
  await expect(row).toContainText("1 h 15 min");
  await expect(row).toContainText("30 min");
  await expect(row).toContainText("1 von 1 Wartungen");
  await accessible(page);
  await page.locator('[id$="--downtimeMonths"]').click();
  await page.getByRole("option", { name: "Letzter Monat" }).click();
  await expect(row).toContainText("1 h 15 min");
  expectClean(page);
});

for (const scheme of ["light", "dark"] as const)
  test(`Werkstatt: Barrierefreiheit (axe, WCAG 2.2 AA), Darstellung ${scheme}`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme });
    await login(page, "inhaber@nordlicht.example");
    const { value } = await (await page.request.get("/odata/v4/Repairs?$filter=DeviceName eq 'Kassenterminal K3'")).json() as { value: { ID: string }[] };
    for (const [path, shown] of [["repairs", "Kassenterminal K3"], ["repairs?mode=table", "Belegscanner DS-20"], [`repairs/${value[0]!.ID}`, "Terminal startet nur nach mehreren Versuchen."], ["maintenance", "In diesem Monat fällig"], ["maintenance?mode=orders", /^Wiederkehrende Aufträge \(\d/], ["maintenance?mode=plans", "Quartalswartung Server"], ["spare-parts", "Fixiereinheit MX 450"], ["analytics", "Häufige Fehler"]] as const) {
      await page.goto(`/#/workshop/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
      await expect(page.getByText(shown).filter({ visible: true }).first()).toBeVisible();
      await accessible(page);
    }
    expectClean(page);
  });

test.describe("Smartphone", () => {
  test.use({ viewport: devices["iPhone 13"].viewport, hasTouch: true, isMobile: true });
  test("Werkstatt passt in die Breite", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "technik@nordlicht.example");
    const { value } = await (await page.request.get("/odata/v4/Repairs?$filter=DeviceName eq 'Kassenterminal K3'")).json() as { value: { ID: string }[] };
    for (const path of ["repairs", "repairs?mode=table", `repairs/${value[0]!.ID}`, "maintenance", "spare-parts", "analytics"]) {
      await page.goto(`/#/workshop/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
    expectClean(page);
  });
});

test("Teile und Voranschlag gehören zusammen; Kundenreferenz lässt sich nachtragen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const device = unique("Laptop");
  const id = await page.evaluate(async (name) => {
    const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
    const call = async (method: string, url: string, body?: object, version?: number) => {
      const r = await fetch(url, { method, headers: { "x-csrf-token": token, ...(body ? { "content-type": "application/json" } : {}), ...(version !== undefined ? { "if-match": `W/"${version}"` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
      return r.json() as Promise<{ id: string; version: number; value: { ID: string }[] }>;
    };
    const [partner, part] = await Promise.all(["BusinessPartners?$select=ID&$filter=startswith(Name,'Bäckerei Lindental')", "Products?$select=ID&$filter=startswith(Name,'Hauptplatine')"].map(async (q) => (await call("GET", `/odata/v4/${q}`)).value[0]!.ID));
    const r = await call("POST", "/api/v1/repairs", { partnerId: partner, deviceName: name, symptom: "Startet nicht", serialMissingReason: "Kein Typenschild", condition: "gut", accessories: "keins", backupDuty: "customer", accessDuty: "customer_present", receive: true });
    await call("POST", `/api/v1/repairs/${r.id}/status`, { status: "diagnosis" }, (await call("GET", `/api/v1/repairs/${r.id}`)).version);
    await call("POST", `/api/v1/repairs/${r.id}/parts`, { productId: part, quantity: "2" });
    // Ein gesicherter Entwurf ohne das Teil
    const work = (await call("GET", "/odata/v4/Products?$select=ID&$filter=Name eq 'Werkstattarbeit'")).value[0]!.ID;
    await call("PUT", `/api/v1/repairs/${r.id}/estimate-draft`, { items: [{ productId: work, quantity: "1", unitPrice: "90" }] }, 0);
    return r.id;
  }, device);
  problems.set(page, []);
  await page.goto(`/#/workshop/repairs/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(device) })).toBeVisible();
  await page.getByRole("button", { name: "Bearbeiten", exact: true }).filter({ visible: true }).last().click();
  const refs = dialog(page, "Kundenreferenz");
  await refs.getByRole("textbox", { name: "Bestellnummer" }).fill("PO-77");
  await refs.getByRole("textbox", { name: "Kostenstelle" }).fill("4100");
  await refs.getByRole("button", { name: "Sichern" }).click();
  await expect(refs).toBeHidden();
  await expect(page.getByText("PO-77", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("tab", { name: /^Voranschläge/ }).click();
  await expect(page.getByText(/Ein geplantes Teil fehlt im Voranschlag/)).toBeVisible();
  await page.getByRole("button", { name: "Teile übernehmen" }).click();
  await expect(page.getByText(/Ein geplantes Teil fehlt im Voranschlag/)).toBeHidden();
  await expect(page.getByText(/^Hauptplatine/, { exact: false }).filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Positionen speichern" }).click();
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();

  // Zusage am Telefon: Das Teil steht als Bestellvorschlag bereit und lässt sich gleich bestellen
  await page.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  const issue = dialog(page, "Voranschlag bereitstellen");
  await issue.getByRole("textbox", { name: "Diagnose" }).fill("Hauptplatine defekt");
  await issue.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  await expect(issue).toBeHidden();
  await page.getByRole("button", { name: "Entscheidung erfassen" }).click();
  const decision = dialog(page, "Entscheidung erfassen");
  await decision.getByRole("textbox", { name: /^Entschieden/ }).fill("Mara Lindental");
  await decision.getByRole("button", { name: "Sichern" }).click();
  const planned = page.getByRole("alertdialog", { name: "Voranschlag angenommen" }).or(dialog(page, "Voranschlag angenommen"));
  await expect(planned.getByText(/(Reserviert|Bestellvorschlag erstellt): .*Hauptplatine/)).toBeVisible();
  await planned.getByRole("button", { name: /Jetzt bestellen|Schließen/ }).first().click();
  expectClean(page);
});

test("Garantiereparatur: freie Position ohne Artikel, Preis immer 0", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const token = (await page.request.get("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers()["x-csrf-token"]!;
  const send = async (method: string, path: string, data: object = {}) => {
    const r = await page.request.fetch(`/api/v1/${path}`, { method, data, headers: { "x-csrf-token": token, "if-match": "*" } });
    expect(r.ok(), await r.text()).toBe(true);
    return await r.json() as { id: string };
  };
  const { ID: partner } = await first(page, "BusinessPartners", "startswith(Name,'Kanzlei')");
  const { id } = await send("POST", "repairs", { partnerId: partner, deviceName: unique("Garantiefall"), serialNumber: unique("GA"), symptom: "Netzteil ohne Funktion", billing: "warranty", backupDuty: "not_needed", accessDuty: "not_needed", receive: true });
  await send("POST", `repairs/${id}/status`, { status: "diagnosis" });
  await send("PATCH", `repairs/${id}`, { diagnosis: "Netzteil defekt" });

  await page.goto(`/#/workshop/repairs/${id}`);
  await openSection(page, "Voranschläge");
  await page.getByRole("button", { name: "Freie Position" }).click();
  await page.getByPlaceholder("Bezeichnung eingeben").filter({ visible: true }).last().fill("Kleinteile und Reinigung");
  await page.keyboard.press("Tab");
  await accessible(page);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/frei.png` });
  await page.getByRole("button", { name: "Voranschlag bereitstellen" }).filter({ visible: true }).click();
  const issue = dialog(page, "Voranschlag bereitstellen");
  await issue.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  await expect(issue).toBeHidden();
  await expect(page.getByText("Kleinteile und Reinigung").filter({ visible: true }).first()).toBeVisible();
  const { estimates } = await (await page.request.get(`/api/v1/repairs/${id}`)).json() as { estimates: { net: string; items: { productId: string | null; name: string }[] }[] };
  expect(estimates[0]).toMatchObject({ net: "0.00" });
  expect(estimates[0]!.items).toContainEqual(expect.objectContaining({ productId: null, name: "Kleinteile und Reinigung" }));
  expectClean(page);
});

test("Reparatur vor Ort: Voranschlag bis zur Freigabe gilt sofort, der Termin entsteht aus der Reparatur", async ({ page }) => {
  test.setTimeout(75_000);
  await login(page, "inhaber@nordlicht.example");
  const token = (await page.request.get("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers()["x-csrf-token"]!;
  const send = async (method: string, path: string, data: object = {}) => {
    const r = await page.request.fetch(`/api/v1/${path}`, { method, data, headers: { "x-csrf-token": token, "if-match": "*" } });
    expect(r.ok(), await r.text()).toBe(true);
    return await r.json() as { id: string };
  };
  const partner = (await (await page.request.get("/odata/v4/BusinessPartners?$filter=startswith(Name,'Kanzlei')&$select=ID")).json() as { value: { ID: string }[] }).value[0]!.ID;
  const { id } = await send("POST", "repairs", { partnerId: partner, deviceName: unique("Drucker"), serialNumber: unique("VO"), symptom: "Papierstau", condition: "gut", accessories: "keins", backupDuty: "not_needed", accessDuty: "not_needed", budgetLimit: "300.00", receive: true });
  await send("POST", `repairs/${id}/status`, { status: "diagnosis" });
  await send("PATCH", `repairs/${id}`, { diagnosis: "Einzugsrolle verschlissen" });

  await page.goto(`/#/workshop/repairs/${id}`);
  await expect(page.getByText("Noch keine Positionen erfasst")).toBeVisible();
  await expectClean(page); await accessible(page);
  await openSection(page, "Voranschläge");
  await page.getByRole("button", { name: "Voranschlag bereitstellen" }).filter({ visible: true }).click();
  const issue = dialog(page, "Voranschlag bereitstellen");
  await expect(issue.getByText(/gilt sofort als angenommen/)).toBeVisible();
  await issue.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  await expect(page.getByText(/Voranschlag automatisch angenommen/)).toBeVisible();
  await expect(page.locator("[id$='repair--status']")).toContainText("In Reparatur");

  await openSection(page, "Daten");
  await page.getByRole("button", { name: "Vor-Ort-Termin" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/orders\/[0-9a-f-]{36}/);
  const plan = dialog(page, /^Termin planen/);
  await expect(plan).toBeVisible();
  await plan.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByText(/Termin zu einer Reparatur/)).toBeVisible();
  await page.getByRole("link", { name: "Reparatur öffnen" }).click();
  await expect(page.getByText("Noch kein Termin geplant")).toBeVisible();
  await expectClean(page); await accessible(page);
});
