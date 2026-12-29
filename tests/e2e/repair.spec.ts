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
const status = (page: Page, text: string) => expect(page.locator("[id$='--status']").filter({ visible: true }).first()).toContainText(text);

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

  // Der nächste Schritt öffnet den Voranschlag
  await page.getByRole("button", { name: "Voranschlag senden" }).click();
  const estimate = dialog(page, /^Voranschlag erstellen/);
  // Nur angelegte Artikel: Die Arbeit kommt aus den Einstellungen, freien Text lehnt der Server ab
  const article = estimate.getByRole("textbox", { name: /^Artikel/ }), price = estimate.getByRole("textbox", { name: /^Einzelpreis/ });
  await expect(article.first()).toHaveValue("Werkstattarbeit");
  await accessible(page);
  await article.first().fill("Druckkopf instand setzen");
  await article.first().press("Tab");
  await estimate.getByRole("button", { name: "Voranschlag bereitstellen" }).click();
  await expect(estimate.getByText(/Freier Text ist hier nicht möglich/).first()).toBeAttached();
  await expect(article.first()).toHaveValue("");
  problems.set(page, []);
  // Auch Pauschalen sind Artikel; Einheit und Preis des Kunden kommen mit, der Preis bleibt änderbar
  await article.first().fill("Einrichtung je");
  await page.getByRole("option", { name: /Einrichtung je Arbeitsplatz/ }).click();
  await expect(estimate.getByText("pauschal", { exact: true })).toBeVisible();
  await expect(price.first()).not.toHaveValue("");
  await estimate.getByRole("textbox", { name: "Zusatz zum Artikel" }).first().fill("Druckkopf instand setzen");
  await price.first().fill("80");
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
  await page.getByRole("button", { name: "Prüfungen hinzufügen" }).click();
  const checks = dialog(page, "Prüfungen hinzufügen");
  await checks.getByRole("textbox", { name: /^Prüfpunkt/ }).fill("Testdruck");
  await checks.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("row", { name: /Testdruck/ }).getByRole("button", { name: "Bestanden" }).click();
  await expect(page.getByRole("row", { name: /Testdruck/ }).getByRole("button", { name: "Bestanden" })).toBeHidden();
  // Nach „Abholbereit“ sind die Kosten fest
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const charge = await page.request.post(`/api/v1/repairs/${id}/charges`, { headers: { "x-csrf-token": token, origin: new URL(page.url()).origin, "if-match": "*" }, data: { kind: "external", name: "Druckkopf instand setzen", amount: "80" } });
  expect(charge.ok(), await charge.text()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Fertig melden" }).click();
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

test("Tafel, Liste und Rücksprung; Reparatur vom Gerät aus", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/workshop/repairs");
  await page.getByText("Kassenterminal K3").first().click();
  await expect(page.getByRole("heading", { level: 1, name: /Kassenterminal K3/ })).toBeVisible();
  await expect(page.getByText("Eigene Kosten", { exact: true })).toHaveCount(0);
  await page.goto("/#/workshop/repairs?mode=table");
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
