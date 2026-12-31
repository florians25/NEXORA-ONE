import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, portalLogin, problems, unique, watch, mask, openSection, popinRules } from "./helpers.ts";

watch();
test.slow();

type Json = Record<string, unknown> & { ID: string; Number: string; id: string };
/** Aufruf mit der Sitzung der Seite; prüft den erwarteten Status */
async function api(page: Page, method: string, url: string, body?: object, headers: Record<string, string> = {}): Promise<Json> {
  const { status, text } = await page.evaluate(async ([method, url, body, headers]) => {
    const token = method === "GET" ? "" : (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
    const res = await fetch(url as string, { method: method as string, headers: { ...(token ? { "X-CSRF-Token": token } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...(headers as object) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, text: await res.text() };
  }, [method, url, body ?? null, headers] as const);
  expect([url, status < 300 ? "ok" : `${status} ${text}`]).toEqual([url, "ok"]);
  return text ? JSON.parse(text) as Json : {} as Json;
}
const first = async (page: Page, query: string) => ((await api(page, "GET", `/odata/v4/${query}`)).value as Json[])[0]!;
const partner = async (page: Page, name: string) => (await first(page, `BusinessPartners?$filter=contains(Name,'${name}')&$select=ID`)).ID;
const ticket = async (page: Page, Title: string, more: object = {}) => api(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: await partner(page, "Lindental"), Title, Description: "Beispiel für den Test", ...more });
const go = async (page: Page, hash: string) => { await page.evaluate((h) => { location.hash = `#/${h}`; }, hash); };
const second = async (browser: Browser, user: string, signIn = login) => {
  const page = await (await browser.newContext({ locale: "de-DE" })).newPage();
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
  await signIn(page, user);
  return page;
};
const axe = async (page: Page, where: string) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  // Kopfzeile und Gitter des OpenUI5-Kalenders weichen selbst ab; die Tabelle darunter trägt denselben Inhalt
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).exclude(".sapMPlanCal").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${where} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(", ")}`)).toEqual([]);
};
/** Auswahlfelder: über dem Vorlese-Element liegt die sichtbare Beschriftung */
const select = async (scope: Page | Locator, page: Page, name: string, option: string) => {
  // Lädt die Seite gerade nach, klappt die Liste wieder zu: dann noch einmal öffnen
  await expect(async () => {
    const entry = page.getByRole("option", { name: option, exact: true }).filter({ visible: true });
    if (!(await entry.count())) await scope.getByRole("combobox", { name }).click({ force: true });
    await entry.click({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
};
const dialog = (page: Page) => mask(page).last();
const choose = async (page: Page, text: string) => {
  const box = dialog(page);
  await box.getByRole("searchbox").fill(text);
  await box.getByRole("searchbox").press("Enter");
  await box.getByRole("option", { name: text }).or(box.getByRole("listitem").filter({ hasText: text })).first().click();
};

for (const scheme of ["light", "dark"] as const) test(`Alle Seiten: ohne Fehler und barrierefrei (${scheme})`, async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, "inhaber@nordlicht.example");
  const id = async (query: string) => (await first(page, `${query}&$select=ID&$top=1`)).ID;
  const pages: [string, string][] = [
    ["problems", "Probleme"], [`problems/${await id("Problems?$filter=contains(Title,'Bondrucker')")}`, "Bondrucker verliert nach Updates die Verbindung"], ["changes", "Changes"], [`changes/${await id("Changes?$filter=contains(Title,'Firmware')")}`, "Firmware des Routers aktualisieren"], ["change-planning", "Planung"],
    ["majors", "Major Incidents"], ["licenses", "Lizenzen"], [`licenses/${await id("Licenses?$filter=Name eq 'Bürosoftware Standard'")}`, "Bürosoftware Standard"], ["expiring", "Abläufe"], ["alerts", "Meldungen"], ["ratings", "Bewertungen"], ["quality", "Servicequalität"], ["status", "Statusseite"],
    ...["queues", "rules", "priority", "templates", "events"].map((tab): [string, string] => [`itsm-settings/${tab}`, "ITSM-Einstellungen"]), [`tickets/${await id("Tickets?$filter=contains(Title,'Bons')")}`, "Kasse in der Filiale druckt keine Bons"]
  ];
  await page.emulateMedia({ colorScheme: scheme });
  for (const [hash, title] of pages) {
    await go(page, hash);
    await expect(heading(page, title).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, `${scheme} ${hash}`);
  }
  expectClean(page);
});

test("Ticket: Warteschlange, Tag, Checkliste, Workaround, Unter-Ticket und Zusammenführen", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const title = unique("Bondrucker verliert Verbindung"), leading = unique("Führendes Ticket"), created = await ticket(page, title), target = await ticket(page, leading);
  await go(page, `tickets/${created.ID}`);
  await expect(heading(page, title)).toBeVisible();

  await select(page, page, "Warteschlange", "Infrastruktur");
  await expect.poll(async () => (await api(page, "GET", `/api/v1/itsm/tickets/${created.ID}`)).queueName).toBe("Infrastruktur");
  await openSection(page, "Checkliste");
  await page.getByRole("button", { name: "Aus Vorlage" }).click();
  await page.getByRole("menuitem", { name: "Neuer Arbeitsplatz" }).click();
  await expect(page.getByRole("heading", { name: "Checkliste (0/4)" })).toBeVisible();
  await page.getByRole("checkbox", { name: "Gerät einrichten" }).click();
  await expect(page.getByRole("heading", { name: "Checkliste (1/4)" })).toBeVisible();

  // Bekannter Fehler wird vorgeschlagen, der Workaround landet in der Antwort
  await openSection(page, "Verlauf");
  await page.getByRole("button", { name: "Workaround in Antwort einfügen" }).first().click();
  await expect(page.getByRole("textbox", { name: "Nachricht" })).toHaveValue(/Druckdienst an der Kasse neu starten/);
  await page.getByRole("button", { name: "Antwortvorlagen" }).click();
  await page.getByRole("menuitem", { name: "Rückfrage zum Fehlerbild" }).click();
  await expect(page.getByRole("textbox", { name: "Nachricht" })).toHaveValue(new RegExp(`${created.Number} brauchen wir`));

  const links = page.getByRole("button", { name: "Verknüpfung hinzufügen" }), child = unique("Kabel tauschen");
  await openSection(page, "Daten");
  // Rollt die Seite noch zum Abschnitt, schließt sich das Menü wieder
  await expect(async () => { await links.click({ timeout: 3_000 }); await page.getByRole("menuitem", { name: "Unter-Ticket anlegen" }).click({ timeout: 3_000 }); }).toPass({ timeout: 20_000 });
  await dialog(page).getByRole("textbox", { name: "Betreff" }).fill(child);
  await dialog(page).getByRole("textbox", { name: "Beschreibung" }).fill("Ersatzkabel mitnehmen");
  await dialog(page).getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: child })).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: child }).getByRole("button", { name: "Verknüpfung lösen" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: child })).toHaveCount(0);

  await links.click();
  await page.getByRole("menuitem", { name: "Als Duplikat zusammenführen" }).click();
  await choose(page, leading);
  await page.getByRole("button", { name: "Als Duplikat zusammenführen" }).last().click();
  await expect(heading(page, leading)).toBeVisible();
  await expect(page.locator("[id$=itmLinks]").getByRole("listitem").filter({ hasText: title })).toBeVisible();
  expect((await first(page, `Tickets?$filter=ID eq ${created.ID}&$select=ID,DuplicateOfID,Status`)).DuplicateOfID).toBe(target.ID);
  expectClean(page);
});

test("Ticketliste: Mehrfachaktionen, eigene Warteschlangen und Regeln", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Sammelfall"), tag = unique("Messe");
  await api(page, "POST", "/odata/v4/TicketTags", { Name: tag });
  await ticket(page, `${title} A`); await ticket(page, `${title} B`);
  await go(page, `tickets?q=${encodeURIComponent(title)}`);
  await expect(page.getByText(`${title} B`)).toBeVisible();
  await page.getByRole("checkbox", { name: /Alle/ }).first().click();
  await page.getByRole("button", { name: "Tag setzen" }).click();
  await select(dialog(page), page, "Tag", tag);
  await dialog(page).getByRole("button", { name: /Anwenden auf/ }).click();
  await expect(dialog(page).getByText("2 von 2 geändert")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await go(page, `tickets?tag=${encodeURIComponent(tag)}`);
  await expect(page.getByRole("heading", { name: "Tickets (2)" })).toBeVisible();

  const word = unique("Zauberwort").replace(" ", ""), rule = unique("Testregel");
  await go(page, "itsm-settings/rules");
  await page.getByRole("button", { name: "Regel anlegen" }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(rule);
  await dialog(page).getByRole("textbox", { name: "Stichwörter" }).fill(word);
  await select(dialog(page), page, "Warteschlange setzen", "Infrastruktur");
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row").filter({ hasText: rule })).toBeVisible();
  await page.getByRole("button", { name: "Regeln testen" }).click();
  await dialog(page).getByRole("textbox", { name: "Betreff" }).fill(`Bitte ${word} prüfen`);
  await dialog(page).getByRole("button", { name: "Testen" }).click();
  await expect(page.getByRole("row").filter({ hasText: rule }).filter({ hasText: "Angewendet" })).toBeVisible();
  await axe(page, "Regeltest");
  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  await ticket(page, `Bitte ${word} prüfen`);
  await go(page, `tickets?view=myQueues&q=${word}`);
  await expect(page.getByRole("heading", { name: "Tickets (0)" })).toBeVisible(); // Inhaber ist nicht Mitglied von Infrastruktur
  await go(page, "itsm-settings/rules");
  await page.getByRole("row").filter({ hasText: rule }).getByRole("button", { name: "Löschen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: rule })).toHaveCount(0);
  expectClean(page);
});

test("Major Incident: ausrufen, Kunden informieren, gesammelt lösen, Kunde bewertet", async ({ page, browser }) => {
  await login(page, "technik@nordlicht.example");
  const title = unique("Internetausfall"), a = await ticket(page, `${title} Zentrale`), b = await ticket(page, `${title} Filiale`, { PartnerID: await partner(page, "Voss") });
  for (const t of [a, b]) await api(page, "POST", `/api/v1/tickets/${t.ID}/status`, { status: "in_progress" }, { "If-Match": "*" });
  await go(page, `tickets/${a.ID}`);
  await page.getByRole("button", { name: "Verknüpfung hinzufügen" }).click();
  await page.getByRole("menuitem", { name: "Major Incident ausrufen" }).click();
  await dialog(page).getByRole("textbox", { name: "Betreff" }).fill(title);
  await dialog(page).getByRole("button", { name: "Major Incident ausrufen" }).click();
  await expect(heading(page, title)).toBeVisible();
  await openSection(page, "Verknüpfungen");
  await page.getByRole("button", { name: "Tickets verknüpfen" }).click();
  await choose(page, `${title} Filiale`);
  await dialog(page).getByRole("button", { name: /Auswählen/ }).click();
  await expect(page.getByRole("heading", { name: "Tickets (2)" })).toBeAttached();
  // Dieselben Vorgänge stehen rechts im Zusammenhang und führen zum Ticket
  await expect(page.getByRole("listitem").filter({ hasText: `${title} Filiale` })).toBeVisible();
  await openSection(page, "Betroffene Kunden");
  await expect(page.getByRole("heading", { name: "Betroffene Kunden (2)" })).toBeVisible();

  await openSection(page, "Verlauf");
  await page.getByRole("option", { name: "Kunden informieren" }).click();
  await page.getByRole("textbox", { name: /Geht als Antwort/ }).fill("Der Anbieter arbeitet an der Leitung.");
  await page.getByRole("button", { name: "Kunden informieren" }).click();
  await expect(page.getByText("Update an 2 Tickets", { exact: false }).first()).toBeAttached();
  await axe(page, "Major Incident");

  await page.getByRole("button", { name: "Als gelöst melden" }).click();
  await dialog(page).getByRole("textbox", { name: "Lösung" }).fill("Leitung wiederhergestellt");
  await dialog(page).getByRole("button", { name: "Als gelöst melden" }).click();
  await expect(page.getByRole("button", { name: "Abschließen" })).toBeVisible();
  await page.getByRole("button", { name: "Abschließen" }).click();
  await dialog(page).getByRole("textbox", { name: "Zusammenfassung" }).fill("Kabelschaden beim Anbieter, zwei Kunden betroffen.");
  await dialog(page).getByRole("button", { name: "Abschließen" }).click();
  await expect(page.getByText("Abgeschlossen").first()).toBeAttached();

  const mara = await second(browser, "mara@lindental.example", portalLogin);
  await mara.goto(`/portal/#/tickets/${a.ID}`);
  await expect(mara.getByText("Der Anbieter arbeitet an der Leitung.")).toBeVisible();
  await expect(mara.getByText("Warteschlange")).toHaveCount(0);
  await expect(mara.getByRole("heading", { name: "Wie zufrieden sind Sie mit der Lösung?" })).toBeVisible();
  await mara.getByRole("radio", { name: "4 von 5 Sternen" }).press("Space");
  await axe(mara, "Bewertung");
  await mara.getByRole("button", { name: "Bewertung abgeben" }).click();
  await expect(mara.getByRole("heading", { name: "Danke für Ihre Bewertung" })).toBeVisible();
  const { ratings } = await api(page, "GET", `/api/v1/itsm/tickets/${a.ID}`) as unknown as { ratings: { score: number }[] };
  expect(ratings.map((r) => r.score)).toEqual([4]);

  expectClean(mara);
  expectClean(page);
});

test("Change: planen, Konflikt erkennen, genehmigen, umsetzen und prüfen", async ({ page, browser }) => {
  await login(page, "technik@nordlicht.example");
  const title = unique("Datenbank umziehen"), server = await first(page, "ConfigurationItems?$filter=Name eq 'Warenwirtschaftsserver'&$select=ID");
  const plan = { Type: "normal", Description: "Neuer Datenträger", ImplementPlan: "Kopieren und umschalten", TestPlan: "Anmeldung prüfen", BackoutPlan: "Zurückschalten", PlannedStart: "2030-05-08T12:00:00Z", PlannedEnd: "2030-05-08T14:00:00Z" };
  const other = await api(page, "POST", "/odata/v4/Changes", { ...plan, Title: unique("Neustart") });
  await api(page, "POST", `/api/v1/itsm/changes/${other.ID}/links`, { itemIds: [server.ID] });
  await go(page, "changes");
  await page.getByRole("button", { name: "Change anlegen" }).click();
  const form = dialog(page);
  await form.getByRole("textbox", { name: "Betreff" }).fill(title);
  await form.getByRole("textbox", { name: "Anlass und Umfang" }).fill("Neuer Datenträger");
  await form.getByRole("textbox", { name: "Umsetzungsplan" }).fill("Kopieren und umschalten");
  await form.getByRole("textbox", { name: "Testplan" }).fill("Anmeldung prüfen");
  await form.getByRole("textbox", { name: "Rückfallplan" }).fill("Zurückschalten");
  await axe(page, "Change-Dialog");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(heading(page, title)).toBeVisible();
  const id = page.url().split("/").pop()!;
  const row = await first(page, `Changes?$filter=ID eq ${id}`);
  await api(page, "PATCH", `/odata/v4/Changes(${id})`, { PlannedStart: plan.PlannedStart, PlannedEnd: plan.PlannedEnd }, { "If-Match": row["@odata.etag"] as string });
  await page.reload();
  // Die erste, ungefilterte Antwort kommt absichtlich nach der Suche an und darf deren Ergebnis nicht ersetzen
  let early = true;
  await page.route(/ConfigurationItems/, async (route) => { if (early) { early = false; await new Promise((done) => setTimeout(done, 1500)); await route.fulfill({ json: { value: [] } }); } else await route.continue(); });
  await openSection(page, "Verknüpfungen");
  await page.getByRole("button", { name: "Geräte verknüpfen" }).click();
  await choose(page, "Warenwirtschaftsserver");
  await page.waitForTimeout(1600);
  await dialog(page).getByRole("button", { name: /Auswählen/ }).click();
  await expect(page.getByRole("heading", { name: "Geräte (1)" })).toBeAttached();
  await page.getByRole("button", { name: "Zur Genehmigung geben" }).click();
  if (await mask(page).isVisible()) await dialog(page).getByRole("button", { name: "Zur Genehmigung geben" }).click();
  await expect(page.getByText("In Genehmigung").first()).toBeAttached();
  await expect(page.getByRole("button", { name: "Genehmigen", exact: true })).toHaveCount(0);

  const boss = await second(browser, "inhaber@nordlicht.example");
  await go(boss, `changes/${id}`);
  await boss.getByRole("button", { name: "Genehmigen", exact: true }).click();
  await dialog(boss).getByRole("button", { name: "Genehmigen", exact: true }).click();
  await expect(boss.getByText(/Genehmigt, Kim Petersen/)).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Umsetzung beginnen" }).click();
  if (await mask(page).isVisible()) await dialog(page).getByRole("button", { name: "Umsetzung beginnen" }).click();
  await page.getByRole("button", { name: "Umsetzung beenden" }).click();
  await dialog(page).getByRole("button", { name: "Umsetzung beenden" }).click();
  await page.getByRole("button", { name: "Abschließen" }).click();
  await dialog(page).getByRole("textbox", { name: "Prüfergebnis" }).fill("Ziel erreicht");
  await dialog(page).getByRole("button", { name: "Abschließen" }).click();
  await openSection(page, "Daten");
  await expect(page.getByText("Ziel erreicht").first()).toBeVisible();
  expectClean(boss);
  expectClean(page);
});

test("Ereigniseingang: Quelle anlegen, signierte Meldung öffnet Ticket, Entwarnung löst es", async ({ page, request }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Überwachung"), text = unique("Speicher fast voll");
  await go(page, "itsm-settings/events");
  await page.getByRole("button", { name: "Quelle anlegen" }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(name);
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Der Schlüssel wird nur jetzt angezeigt.", { exact: false })).toBeVisible();
  const url = await dialog(page).getByRole("textbox", { name: "Adresse" }).inputValue(), key = await dialog(page).getByRole("textbox", { name: "Schlüssel" }).inputValue();
  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  let sent = 0; // dieselbe Unterschrift zählt nur einmal
  const send = async (body: object, secret = key) => {
    const data = JSON.stringify(body), timestamp = String(Math.floor(Date.now() / 1000) - 5 * sent++);
    return request.post(url, { data: Buffer.from(data), headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}`, "X-Nexora-Timestamp": timestamp, "X-Nexora-Signature": createHmac("sha256", secret).update(`${timestamp}.${data}`).digest("hex") } });
  };
  const alert = { key: "disk-1", status: "firing", severity: "critical", title: text, device: "Warenwirtschaftsserver" };
  const opened = await (await send(alert)).json() as { result: string };
  expect(opened.result).toBe("created");
  expect((await send(alert, "falsch")).status()).toBe(401);
  expect((await (await send(alert)).json() as { result: string }).result).toBe("bundled");
  await go(page, `alerts?q=${encodeURIComponent(text)}`);
  await page.getByRole("row").filter({ hasText: text }).click();
  await expect(heading(page, text)).toBeVisible();
  await send({ ...alert, status: "resolved" });
  await page.reload();
  await expect(page.getByText("Gelöst").first()).toBeAttached();
  expectClean(page);
});

test("Lizenz zuweisen, Geräte importieren, Statusmeldung für Kunden", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Virenschutz"), bakery = await partner(page, "Lindental");
  const license = await api(page, "POST", "/odata/v4/Licenses", { PartnerID: bakery, Name: name, Metric: "user", Quantity: 1 });
  await go(page, `licenses/${license.ID}`);
  await page.getByRole("button", { name: "Benutzer zuweisen" }).click();
  await choose(page, "Mara Lindental");
  await dialog(page).getByRole("button", { name: /Auswählen/ }).click();
  await expect(page.getByRole("heading", { name: "Zuweisungen (1)" })).toBeVisible();

  const device = unique("Kassendrucker");
  const number = (await first(page, `BusinessPartners?$filter=ID eq ${bakery}&$select=ID,Number,CustomerNumber`));
  await go(page, "assets");
  await page.getByRole("button", { name: "Importieren" }).click();
  await dialog(page).locator('input[type="file"]').setInputFiles({ name: "geraete.csv", mimeType: "text/csv", buffer: Buffer.from(`Kunde;Name;Typ\n${number.CustomerNumber || number.Number};${device};Drucker\n`) });
  await expect(dialog(page).getByText("In Ordnung", { exact: true })).toBeVisible();
  await axe(page, "Geräteimport");
  await dialog(page).getByRole("button", { name: /1/ }).last().click();
  await expect(page.getByText("1 Geräte importiert")).toBeVisible();

  const title = unique("Anmeldung gestört");
  await go(page, "status");
  await page.getByRole("button", { name: "Statusmeldung anlegen" }).click();
  await dialog(page).getByRole("textbox", { name: "Titel" }).fill(title);
  await dialog(page).getByRole("textbox", { name: "Mitteilung" }).fill("Wir untersuchen die Ursache.");
  await expect(dialog(page).getByRole("checkbox", { name: "Veröffentlichen" })).toBeChecked();
  await expect(dialog(page).getByRole("checkbox", { name: "Für alle Kunden sichtbar" })).toBeChecked();
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const mara = await second(browser, "mara@lindental.example", portalLogin);
  await mara.goto("/portal/#/status");
  await expect(mara.getByRole("heading", { name: title })).toBeVisible();
  await expect(mara.getByRole("button", { name: "Update schreiben" })).toHaveCount(0);
  await axe(mara, "Statusseite Kunde");
  await mara.getByRole("button", { name: /^Benachrichtigungen (einstellen|aktiv)$/ }).click();
  const all = dialog(mara).getByRole("checkbox", { name: "Alle Dienste" });
  if (!(await all.isChecked())) await all.press("Space");
  await axe(mara, "Benachrichtigungen einstellen");
  await dialog(mara).getByRole("button", { name: "Sichern" }).click();
  await expect(mara.getByRole("button", { name: "Benachrichtigungen aktiv" })).toBeVisible();
  await page.getByRole("row").filter({ hasText: title }).getByRole("button", { name: "Update schreiben" }).click();
  await select(dialog(page), page, "Status", "Gelöst");
  await dialog(page).getByRole("textbox", { name: "Mitteilung" }).fill("Die Anmeldung geht wieder.");
  await dialog(page).getByRole("button", { name: "Update schreiben" }).click();
  await expect(page.getByText("Die Anmeldung geht wieder.")).toBeVisible();
  // Der Hinweis kommt über die Warteschlange und führt auf die Statusseite
  await mara.goto("/portal/#/notifications");
  await expect(async () => {
    await mara.reload();
    await mara.getByRole("listitem").filter({ hasText: title }).filter({ hasText: "Gelöst" }).click({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(mara.getByRole("heading", { name: "Status der Dienste" })).toBeVisible();
  expectClean(mara);
  expectClean(page);
});
