import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, openSection, portalLogin, unique, watch, mask, popinRules } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();

const SAVE = /^(Sichern)$/, R = "/api/v1", O = "/odata/v4";
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const ready = (form: Locator) => expect(form.locator(":focus")).toHaveCount(1);
async function fill(form: Locator, label: string, value: string) {
  await ready(form);
  await form.getByRole("textbox", { name: new RegExp(`^${label}`) }).fill(value);
}
async function choose(page: Page, form: Locator, label: string, option: string) {
  await ready(form);
  await form.getByRole("combobox", { name: new RegExp(`^${label}`) }).click({ force: true }); // das Listenfeld liegt unter seiner Anzeige
  await page.getByRole("option", { name: option, exact: true }).click();
}
test.use({ actionTimeout: 15_000 });
const press = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
async function add(page: Page, kind: string, name: string, more?: (form: Locator) => Promise<void>) {
  const item = page.getByRole("menuitem", { name: kind, exact: true });
  await expect(async () => { if (!(await item.isVisible())) await press(page, "Hinzufügen"); await item.click({ timeout: 2_000 }); }).toPass({ timeout: 15_000 });
  const form = mask(page).last();
  await fill(form, "Vorgang", name);
  await more?.(form);
  await press(form, /^(Anlegen|Sichern)$/);
  await expect(form).toBeHidden();
}
const section = openSection;
const berlin = (days = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(Date.now() + days * 86_400_000);

/** Laufendes Projekt mit einer Phase, einer Aufgabe und einem erreichten, abnahmepflichtigen Meilenstein */
async function project(baseURL: string, title: string, partner = "Kanzlei") {
  const desk = await Desk.open(baseURL);
  const { value } = await desk.get<{ value: { ID: string }[] }>(`${O}/BusinessPartners?$filter=startswith(Name,'${partner}')&$select=ID`);
  const { id } = await desk.send<{ id: string }>("POST", `${R}/projects`, { title, partnerId: value[0]!.ID, billingType: "fixed", startDate: berlin(), leadId: (await desk.get<{ id: string }>(`${R}/me`)).id });
  const item = async (body: object) => (await desk.send<{ id: string }>("POST", `${R}/projects/${id}/items`, body)).id;
  const phase = await item({ kind: "phase", name: "Umsetzung", portalVisible: true });
  const task = await item({ kind: "task", parentId: phase, name: "Einrichtung", durationDays: 3, effortMinutes: 480 });
  const milestone = await item({ kind: "milestone", parentId: phase, name: "Übergabe", acceptanceRequired: true, portalVisible: true });
  return { desk, id, phase, task, milestone, start: () => desk.send("POST", `${R}/projects/${id}/status`, { status: "active" }) };
}

test("Festpreisprojekt: planen, Balkenplan mit Tastatur, starten, melden, abnehmen und Rate abrechnen", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Ablage");
  await page.goto("/#/projects");
  await press(page, "Projekt anlegen");
  const form = dialog(page, "Projekt anlegen");
  await fill(form, "Bezeichnung", title);
  await fill(form, "Kunde", "Kanzlei Voss");
  await page.getByRole("option", { name: /Kanzlei Voss/ }).click();
  await press(form, "Anlegen");
  await expect(heading(page, title)).toBeVisible();

  await section(page, "Strukturplan");
  await add(page, "Phase", "Vorbereitung");
  await add(page, "Aufgabe", "Aufnahme");
  await add(page, "Meilenstein", "Konzept steht");
  const plan = page.getByRole("table", { name: "Strukturplan" });
  await expect(plan.getByRole("button", { name: "Konzept steht" })).toBeVisible();

  // Abhängigkeit im Dialog des Meilensteins
  await plan.getByRole("button", { name: "Konzept steht" }).click();
  const item = dialog(page, "Meilenstein: Konzept steht");
  await press(item, "Vorgänger hinzufügen");
  const link = dialog(page, "Vorgänger hinzufügen");
  await choose(page, link, "Vorgänger", "Aufnahme");
  await press(link, /^(Sichern|Anlegen|Hinzufügen)$/);
  await expect(link).toBeHidden();
  await expect(item.getByRole("row", { name: /Aufnahme Ende–Anfang/ })).toBeVisible();
  await press(item, "Schließen");

  // Verschieben und Verlängern mit der Tastatur
  const task = plan.getByRole("button", { name: "Aufnahme" });
  await task.press("Alt+Shift+ArrowRight");
  await expect(page.getByText(/^Aufnahme: Dauer jetzt 2 Arbeitstage/)).toBeVisible();
  // Der Plan zeichnet sich nach der Meldung neu; ein Tastendruck genau dabei träfe die alte Zeile
  await expect(async () => {
    await task.press("Alt+ArrowRight");
    await expect(page.getByText(/^Aufnahme beginnt jetzt am/)).toBeVisible({ timeout: 5_000 });
  }).toPass();

  await press(page, "Projekt starten");
  await press(page.getByRole("alertdialog").or(dialog(page, /./)).last(), "Projekt starten");
  await expect(page.getByRole("button", { name: "Ampel setzen" })).toBeVisible();

  // Rate planen: ohne erreichten Meilenstein nicht abrechenbar
  await section(page, "Meilensteine und Raten");
  await press(page, "Rate planen");
  const rate = dialog(page, "Rate planen");
  await fill(rate, "Betrag netto", "1.250,00");
  await press(rate, "Anlegen");
  await expect(rate).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: /1\.250,00/ });
  await expect(row).toContainText("Meilenstein offen");
  await expect(row.getByRole("button", { name: "Abrechnen" })).toBeHidden();

  // Aufgabe und Meilenstein erledigen
  for (const name of ["Aufnahme", "Konzept steht"]) {
    await section(page, "Strukturplan");
    await plan.getByRole("button", { name }).click();
    const open = dialog(page, new RegExp(`^(Aufgabe|Meilenstein): ${name}$`));
    await press(open, "Stand melden");
    const report = dialog(page, /^Stand melden/);
    await choose(page, report, "Status", "Erledigt");
    await press(report, SAVE);
    await expect(open.getByText("Erledigt")).toBeVisible();
    await press(open, "Schließen");
  }
  await section(page, "Meilensteine und Raten");
  await press(row, "Abrechnen");
  await press(page.getByRole("alertdialog").or(dialog(page, /./)).last(), "Abrechnen");
  await expect(row).toContainText("Im Fakturavorrat");

  // Abnahme des Meilensteins mit Name; bleibt als Protokoll stehen
  await section(page, "Strukturplan");
  await plan.getByRole("button", { name: "Konzept steht" }).click();
  await press(item, "Abnahme festhalten");
  const accept = dialog(page, /^Abnahme festhalten/);
  await press(accept, "Abnahme festhalten");
  await expect(accept.getByRole("textbox", { name: /^Name der abnehmenden Person/ })).toHaveAttribute("aria-invalid", "true");
  await fill(accept, "Name der abnehmenden Person", "Helena Voss");
  await press(accept, "Abnahme festhalten");
  await expect(accept).toBeHidden();
  await press(item, "Schließen");
  await section(page, "Meilensteine und Raten");
  await expect(page.getByRole("row").filter({ hasText: /Helena Voss/ })).toContainText("Abgenommen");
  await expectClean(page);
});

test("Budget, Risiko, Änderungsantrag und Statusbericht", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const title = unique("Steuerung"), { id, desk, start } = await project(baseURL!, title);
  await start();
  await page.setViewportSize({ width: 1600, height: 1000 }); // alle Abschnitte ohne Überlauf erreichbar
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/projects/${id}`);
  await expect(heading(page, title)).toBeVisible();
  await section(page, "Budget");
  await page.getByRole("row").filter({ hasText: /Umsetzung.*von/ }).click();
  const budget = dialog(page, "Budget: Umsetzung");
  await fill(budget, "Stunden", "8");
  await fill(budget, "Personalkosten", "100,00");
  await press(budget, SAVE);
  await expect(budget).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: /Umsetzung.*Budget überschritten/ })).toBeVisible();
  await press(page, "Kosten buchen");
  const cost = dialog(page, "Kosten buchen");
  await fill(cost, "Bezeichnung", "Fremder Monteur");
  await fill(cost, "Betrag netto", "80,50");
  await press(cost, SAVE);
  const line = page.getByRole("row").filter({ hasText: /Fremder Monteur.*[^-]80,50/ });
  await press(line, /Stornieren$/);
  await press(page.getByRole("alertdialog").or(dialog(page, /./)).last(), "Stornieren");
  await expect(page.getByRole("row").filter({ hasText: /Storno: Fremder Monteur.*-80,50/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Stornieren$/ })).toHaveCount(0);

  await section(page, "Risiken und Änderungen");
  await press(page, "Risiko oder Chance erfassen");
  const risk = dialog(page, "Risiko oder Chance erfassen");
  await fill(risk, "Bezeichnung", "Lieferung verzögert sich");
  await choose(page, risk, "Auswirkung", "5 sehr hoch");
  await press(risk, SAVE);
  await expect(page.getByRole("row").filter({ hasText: /Lieferung verzögert sich.*15 · hoch/ })).toBeVisible();
  await press(page, "Punkt erfassen");
  const issue = dialog(page, "Punkt erfassen");
  await fill(issue, "Bezeichnung", "Zugang zum Serverraum");
  await press(issue, SAVE);
  await expect(page.getByRole("row").filter({ hasText: /Zugang zum Serverraum/ })).toBeVisible();
  await press(page, "Änderung beantragen");
  const change = dialog(page, "Änderung beantragen");
  await fill(change, "Bezeichnung", "Zweiter Drucker");
  await fill(change, "Begründung", "Wunsch des Kunden");
  await fill(change, "Verschiebung", "3");
  await fill(change, "Kosten", "200");
  await press(change, SAVE);
  await press(page.getByRole("row").filter({ hasText: /Zweiter Drucker/ }), "Entscheiden");
  const decide = dialog(page, /^Entscheiden/);
  await press(decide, SAVE);
  await expect(page.getByRole("row").filter({ hasText: /Zweiter Drucker/ })).toContainText("Genehmigt");

  await section(page, "Statusberichte");
  await press(page, "Statusbericht erstellen");
  const report = dialog(page, "Statusbericht erstellen");
  await fill(report, "Zusammenfassung", "Alles nach Plan.");
  await press(report, "Statusbericht erstellen");
  await expect(page.getByRole("row").filter({ hasText: /Alles nach Plan/ })).toBeVisible();
  const { reports } = await desk.get<{ reports: { id: string }[] }>(`${R}/projects/${id}/overview`);
  const pdf = await page.request.get(`${R}/project-reports/${reports[0]!.id}/pdf`);
  expect([pdf.status(), pdf.headers()["content-type"], (await pdf.body()).subarray(0, 5).toString()]).toEqual([200, "application/pdf", "%PDF-"]);
  await desk.close();
  await expectClean(page);
});

test("Liste filtert über die Adresse; Meine Aufgaben und Auslastung", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const title = unique("Rollout"), { id, desk, task, start } = await project(baseURL!, title);
  await start();
  await login(page, "inhaber@nordlicht.example");
  const me = (await desk.get<{ id: string }>(`${R}/me`)).id;
  await desk.send("PATCH", `${R}/project-items/${task}`, { assigneeId: me });
  await page.goto(`/#/projects?q=${encodeURIComponent(title)}`);
  const table = page.getByRole("grid").filter({ visible: true });
  await expect(table.getByRole("row", { name: new RegExp(title) })).toBeVisible();
  await page.goto(`/#/projects?q=${encodeURIComponent(title)}&status=completed`);
  await expect(page.getByText("Keine Projekte gefunden").filter({ visible: true })).toBeVisible();

  await page.goto("/#/project-tasks?view=list");
  await expect(heading(page, "Meine Aufgaben")).toBeVisible();
  await page.getByRole("row", { name: new RegExp(title) }).click();
  const item = dialog(page, "Aufgabe: Einrichtung");
  await expect(item).toBeVisible();
  await expect(page).toHaveURL(new RegExp(id));
  await press(item, "Schließen");
  await expect(page).not.toHaveURL(/item=/);

  await page.goto(`/#/project-workload?project=${id}`);
  await expect(heading(page, "Auslastung")).toBeVisible();
  await page.getByRole("button", { name: /Kim Petersen/ }).first().click();
  await expect(dialog(page, /Kim Petersen · Woche/)).toContainText("Aufgaben von Kim Petersen");
  await desk.close();
  await expectClean(page);
});

test("Technik sieht weder Budget noch Beträge und kann nicht planen", async ({ page, baseURL }) => {
  const title = unique("Ohne Zahlen"), { id, desk, milestone, start } = await project(baseURL!, title);
  await desk.send("POST", `${R}/projects/${id}/billings`, { itemId: milestone, amount: "777.00" });
  await start();
  await login(page, "technik@nordlicht.example");
  await page.goto(`/#/projects/${id}`);
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Budget" })).toHaveCount(0);
  for (const name of ["Bearbeiten", "Hinzufügen", "Rate planen", "Weitere Aktionen"]) await expect(page.getByRole("button", { name, exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText("777,00")).toHaveCount(0);
  expect((await page.request.get(`${R}/projects/${id}/budget`)).status()).toBe(403);
  await desk.close();
});

test("Portal: Kunde sieht nur Freigegebenes und nimmt den Meilenstein ab", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const title = unique("Kundenprojekt"), { id, desk, task, milestone, start } = await project(baseURL!, title, "Bäckerei");
  await desk.send("PATCH", `${O}/Projects(${id})`, { InternalNote: "GEHEIM-Kalkulation" });
  await start();
  for (const item of [task, milestone]) await desk.send("POST", `${R}/project-items/${item}/status`, { status: "done" });
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/projects");
  await expect(heading(page, "Projekte")).toBeVisible();
  await expect(page.getByText(title)).toHaveCount(0); // noch nicht freigegeben
  await desk.send("PATCH", `${O}/Projects(${id})`, { PortalVisible: true, PortalNote: "Bitte prüfen Sie die Übergabe." });
  await page.reload();
  await page.getByText(title).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText("Bitte prüfen Sie die Übergabe.")).toBeVisible();
  for (const hidden of ["Einrichtung", "GEHEIM-Kalkulation", "Budget"]) await expect(page.getByText(hidden)).toHaveCount(0);
  await accessible(page);
  await page.getByRole("button", { name: /^Abnahme erklären/ }).click();
  const accept = dialog(page, "Abnahme erklären: Übergabe");
  await accept.getByRole("radio", { name: "Mit Mängeln abnehmen" }).press("Space");
  await accept.getByRole("button", { name: "Verbindlich senden" }).click();
  await expect(accept.getByRole("textbox", { name: /^Mängel oder Begründung/ })).toHaveAttribute("aria-invalid", "true");
  await accept.getByRole("textbox", { name: /^Mängel oder Begründung/ }).fill("Beschriftung fehlt");
  await accept.getByRole("button", { name: "Verbindlich senden" }).click();
  await expect(accept).toBeHidden();
  await expect(page.getByRole("listitem").getByText(/^Mit Mängeln abgenommen von/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Abnahme erklären/ })).toHaveCount(0);
  const { acceptances } = await desk.get<{ acceptances: { result: string; channel: string; note: string }[] }>(`${R}/projects/${id}/overview`);
  expect(acceptances).toMatchObject([{ result: "accepted_with_defects", channel: "portal", note: "Beschriftung fehlt" }]);
  await desk.close();
  await expectClean(page);
});

for (const scheme of ["light", "dark"] as const) {
  test(`Projektseiten sind barrierefrei (${scheme})`, async ({ page, baseURL }) => {
    test.setTimeout(150_000);
    const title = unique("Prüfung"), { id, desk, task, start } = await project(baseURL!, title);
    await start();
    await desk.close();
    await page.emulateMedia({ colorScheme: scheme });
    // Ohne umbrochene Tabellenspalten: deren Zeilen zeichnet OpenUI5 ohne Rolle. Rechts steht die Spalte mit Zusammenhang und Rahmen
    await page.setViewportSize({ width: 1920, height: 1000 });
    await login(page, "inhaber@nordlicht.example");
    await page.goto("/#/projects");
    await expect(heading(page, "Projekte")).toBeVisible();
    await accessible(page);
    for (const view of ["", "?view=table", "?view=board"]) {
      await page.goto(`/#/projects/${id}${view}`);
      await expect(heading(page, title)).toBeVisible();
      await accessible(page);
    }
    await page.goto(`/#/projects/${id}?item=${task}`);
    await expect(dialog(page, "Aufgabe: Einrichtung")).toBeVisible();
    await accessible(page);
    await page.keyboard.press("Escape");
    for (const [hash, name] of [["project-tasks", "Meine Aufgaben"], ["project-workload", "Auslastung"], ["project-settings", "Einstellungen"]]) {
      await page.goto(`/#/${hash}`);
      await expect(heading(page, name)).toBeVisible();
      await accessible(page);
    }
    await expectClean(page);
  });
}

test("Projektseiten passen auf das Smartphone", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const title = unique("Mobil"), { id, desk, start } = await project(baseURL!, title);
  await start();
  await desk.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "inhaber@nordlicht.example");
  for (const [hash, name] of [["projects", "Projekte"], [`projects/${id}`, title], ["project-tasks", "Meine Aufgaben"], ["project-workload", "Auslastung"], ["project-settings", "Einstellungen"]]) {
    await page.goto(`/#/${hash}`);
    await expect(heading(page, name)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
  await expectClean(page);
});

test("Planstand festhalten und vergleichen, Plan herunterladen und in ein anderes Projekt einlesen", async ({ page, baseURL }) => {
  const title = unique("Umzug Rechenzentrum"), desk = await Desk.open(baseURL!), task = unique("Kabel ziehen");
  const start = berlin(7), { id } = await desk.send<{ id: string }>("POST", `${R}/projects`, { title, billingType: "internal", startDate: start }), { id: target } = await desk.send<{ id: string }>("POST", `${R}/projects`, { title: `${title} Kopie`, billingType: "internal", startDate: start });
  const { id: phase } = await desk.send<{ id: string }>("POST", `${R}/projects/${id}/items`, { kind: "phase", name: "Aufbau" });
  await desk.send("POST", `${R}/projects/${id}/items`, { kind: "task", name: task, parentId: phase, durationDays: 2, effortMinutes: 90 });
  await page.setViewportSize({ width: 1920, height: 1000 }); // ohne umgebrochene Tabellen, siehe docs/module/oberflaeche.md
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/projects/${id}`);
  await expect(heading(page, title)).toBeVisible();
  await section(page, "Strukturplan");
  // Direkt nach dem Sichern zeichnet UI5 die Leiste neu und schließt das Menü wieder
  const more = (entry: string) => expect(async () => {
    const item = page.getByRole("menuitem", { name: entry });
    if (!(await item.isVisible())) await page.locator('[id$="--planMore"]').click({ timeout: 2_000 });
    await item.click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await more("Planstand festhalten");
  const save = dialog(page, "Planstand festhalten");
  await fill(save, "Name", "Vor Umplanung");
  await press(save, SAVE);
  await expect(save).toBeHidden();
  await desk.send("POST", `${R}/projects/${id}/items`, { kind: "milestone", name: "Abnahme" });
  await page.reload();
  await section(page, "Strukturplan");
  const plan = page.getByRole("table", { name: "Strukturplan" });
  // Nach rechts geschoben: Der Vorgang liegt danach später als im Planstand
  await plan.getByRole("button", { name: task }).focus();
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Alt+ArrowRight"); await expect(page.locator("#sap-ui-blocklayer-popup")).toBeHidden(); }
  await page.locator('[id$="--compare"]').click();
  await page.getByRole("option", { name: /Vor Umplanung/ }).click();
  await expect(page.getByText(/Aufgaben und Meilensteine: 1 geändert, 1 neu, 0 entfallen/).first()).toBeVisible();
  await expect(plan.getByRole("row", { name: new RegExp(task) })).toContainText(/Tage später/);
  await expect(plan.locator(".prjBase")).toHaveCount(2);
  await accessible(page);
  await page.getByRole("option", { name: "Tabelle" }).click();
  await expect(page.locator('[id$="--planTable"]').getByRole("row", { name: /Abnahme/ })).toContainText("neu");
  await accessible(page);

  const file = page.waitForEvent("download");
  await more("Plan als Tabelle herunterladen");
  const saved = await file, path = await saved.path();
  expect(saved.suggestedFilename()).toMatch(/^28\d{5}-plan\.csv$/);
  await page.goto(`/#/projects/${target}`);
  await expect(heading(page, `${title} Kopie`)).toBeVisible();
  await section(page, "Strukturplan");
  await more("Plan aus Tabelle einlesen");
  const load = dialog(page, "Plan aus Tabelle einlesen"), input = load.locator('input[type="file"]');
  await input.setInputFiles({ name: "falsch.csv", mimeType: "text/csv", buffer: Buffer.from("Vorgang;Vorgänger\nEins;7\nZwei;1") });
  await expect(load.getByText("1 von 2 Zeilen haben Fehler", { exact: false }).first()).toBeVisible();
  await expect(load.getByRole("row", { name: /Eins/ })).toContainText("Vorgänger:");
  await accessible(page);
  await input.setInputFiles({ name: saved.suggestedFilename(), mimeType: "text/csv", buffer: readFileSync(path) });
  await press(load, "3 Vorgänge übernehmen");
  await expect(load).toBeHidden();
  await expect(plan.getByRole("button", { name: task })).toBeVisible();
  expectClean(page);
});
