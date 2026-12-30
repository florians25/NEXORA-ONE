import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, portalLogin, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
test.slow();

type Json = Record<string, unknown> & { ID: string; Number: string; id: string; version: number };
const OWNER = "inhaber@nordlicht.example", TECH = "technik@nordlicht.example";
/** Aufruf mit der Sitzung der Seite; prüft den Erfolg */
async function api(page: Page, method: string, url: string, body?: object, headers: Record<string, string> = {}): Promise<Json> {
  const { status, text } = await page.evaluate(async ([method, url, body, headers]) => {
    let token = "";
    // Antwort ganz lesen, sonst gilt das Netz für Playwright nie als ruhig
    if (method !== "GET") { const me = await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } }); await me.text(); token = me.headers.get("X-CSRF-Token")!; }
    const res = await fetch(url as string, { method: method as string, headers: { ...(token ? { "X-CSRF-Token": token } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...(headers as object) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, text: await res.text() };
  }, [method, url, body ?? null, headers] as const);
  expect([url, status < 300 ? "ok" : `${status} ${text}`]).toEqual([url, "ok"]);
  return text ? JSON.parse(text) as Json : {} as Json;
}
const list = async (page: Page, url: string) => (await api(page, "GET", url)).value as Json[];
const partner = async (page: Page) => (await list(page, "/odata/v4/BusinessPartners?$filter=contains(Name,'Lindental')&$select=ID"))[0]!.ID;
const ticket = async (page: Page, Title: string) => api(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: await partner(page), Title, Description: "Beispiel für den Test, Rückruf unter 040 5550199", Impact: 2, Urgency: 2 });
const go = async (page: Page, hash: string) => { await page.evaluate((h) => { location.hash = `#/${h}`; }, hash); };
const dialog = (page: Page) => mask(page).last();
const select = async (scope: Page | Locator, page: Page, name: string | RegExp, option: string) => {
  const wanted = page.getByRole("option", { name: option, exact: true }).filter({ visible: true });
  // Während ein Dialog noch aufgeht, verpufft der erste Klick
  await expect(async () => {
    if (!(await wanted.isVisible())) await scope.getByRole("combobox", { name, exact: true }).click({ force: true, timeout: 2_000 });
    await expect(wanted).toBeVisible({ timeout: 1_500 });
  }).toPass();
  await wanted.click();
  // Die Auswahl zeichnet abhängige Felder neu; wer sofort tippt, träfe noch das alte Feld
  await expect(wanted).toBeHidden();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));
};
const multi = async (page: Page, name: string, option: string) => {
  const box = dialog(page).getByRole("combobox", { name });
  await box.fill(option);
  await page.getByRole("option", { name: option }).filter({ visible: true }).first().click();
  await box.press("Tab");
};
const axe = async (page: Page, where: string) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${where} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(", ")}`)).toEqual([]);
};

for (const scheme of ["light", "dark"] as const) test(`Alle Seiten: ohne Fehler und barrierefrei, auch am Telefon (${scheme})`, async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, OWNER);
  const workflows = await list(page, "/api/v1/workflows"), goodwill = workflows.find((w) => w.name === "Kulanz anfragen")!, sla = workflows.find((w) => w.name === "SLA-Eskalation")!;
  const t = await ticket(page, unique("Ausführung ansehen"));
  const run = await api(page, "POST", `/api/v1/workflows/${goodwill.id}/start`, { object: "ticket", recordId: t.ID, operationId: await page.evaluate(() => crypto.randomUUID()) });
  const pages: [string, string][] = [
    ["approvals", "Zu genehmigen"], ["approvals?view=all", "Zu genehmigen"], ["approvals?view=delegates", "Zu genehmigen"], ["workflow-center", "Automatische Abläufe"], ["workflow-center/runs", "Automatische Abläufe"], ["workflow-center/chains", "Automatische Abläufe"], ["workflow-center/endpoints", "Automatische Abläufe"],
    [`workflows/${sla.id}`, "SLA-Eskalation"], [`workflow-runs/${run.id}`, "Kulanz anfragen"], ["customizing", "Eigene Felder und Nummern"], ["customizing/numbers", "Eigene Felder und Nummern"], ["customizing/texts", "Eigene Felder und Nummern"], ["assistant", "KI-Hilfe"], [`tickets/${t.ID}`, String(t.Title)]
  ];
  await page.emulateMedia({ colorScheme: scheme });
  for (const [hash, title] of pages) {
    await go(page, hash);
    await expect(page.getByRole("heading", { name: title, level: 1 }).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, `${scheme} ${hash}`);
    const row = page.locator(".sapMListTblRow.sapMLIBActionable").filter({ visible: true }).first();
    if (await row.count()) { await row.hover(); await axe(page, `${scheme} ${hash} Zeile`); }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [hash] of pages) {
    await go(page, hash);
    await page.waitForLoadState("networkidle");
    expect([hash, await page.evaluate(() => document.documentElement.scrollWidth)]).toEqual([hash, 390]);
  }
  expectClean(page);
});

test("Ablauf bauen: Schritte, Verzweigung, Prüfung, Testlauf, Veröffentlichen, Starten und Protokoll", async ({ page }) => {
  await login(page, OWNER);
  const name = unique("Rückfrage"), title = unique("Netzlaufwerk fehlt"), t = await ticket(page, title);
  await go(page, "workflow-center");
  await page.getByRole("button", { name: "Ablauf anlegen" }).click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(name);
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText("Muss behoben werden").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Veröffentlichen" })).toBeDisabled();

  await page.locator("[id$=wfEditor--editTrigger]").click();
  await select(dialog(page), page, "Startet durch", "Von Hand");
  await dialog(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.locator("[id$=wfEditor--triggerText]")).toHaveText("Von Hand");

  // Bedingung und Schritte nur mit der Tastatur
  await page.locator("[id$=wfEditor--editCondition]").press("Enter");
  await dialog(page).getByRole("button", { name: "Bedingung hinzufügen" }).press("Enter");
  await select(dialog(page), page, "Feld", "Titel");
  await select(dialog(page), page, "Vergleich", "enthält");
  await dialog(page).getByRole("textbox", { name: "Wert" }).fill("Netzlaufwerk");
  await axe(page, "Bedingung");
  await dialog(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.locator("[id$=wfEditor--conditionText]")).toHaveText(/enthält Netzlaufwerk/);

  await page.getByRole("button", { name: "Schritt hinzufügen" }).press("Enter");
  await page.getByRole("menuitem", { name: "Verzweigung" }).click();
  await dialog(page).getByRole("button", { name: "Bedingung hinzufügen" }).click();
  await select(dialog(page), page, "Feld", "Priorität");
  await multi(page, "Priorität: Wert", "Kritisch");
  await dialog(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByRole("heading", { name: "Schritte (1)" })).toBeVisible();

  const add = async (menu: string, kind: string) => {
    await page.getByRole("button", { name: "Weitere Aktionen zu Schritt 1" }).click();
    await page.getByRole("menuitem", { name: menu }).click();
    await page.getByRole("menuitem", { name: kind }).click();
  };
  await add("Im Zweig „Ja“ hinzufügen", "Benachrichtigen");
  await dialog(page).getByRole("textbox", { name: "Text" }).fill("Kritisch: {{number}}");
  await multi(page, "Empfänger", "Angelegt von");
  await axe(page, "Schritt");
  await dialog(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByRole("heading", { name: "Schritte (2)" })).toBeVisible();
  await add("Im Zweig „Nein“ hinzufügen", "Aufgabe anlegen");
  await dialog(page).getByRole("textbox", { name: "Aufgabe" }).fill("Freigabe prüfen");
  await dialog(page).getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByRole("heading", { name: "Schritte (3)" })).toBeVisible();
  await expect(page.locator("[id$=wfEditor--graph]").getByRole("button")).toHaveCount(5);

  await page.getByRole("button", { name: "Testlauf" }).click();
  await dialog(page).getByRole("searchbox").fill(title);
  await dialog(page).getByRole("searchbox").press("Enter");
  await dialog(page).getByRole("option", { name: title }).or(dialog(page).getByRole("listitem").filter({ hasText: title })).first().click();
  await expect(dialog(page).getByText("Der Ablauf würde vollständig durchlaufen.")).toBeVisible();
  await expect(dialog(page).getByRole("row").filter({ hasText: "Freigabe prüfen" })).toBeVisible();
  await axe(page, "Testlauf");
  await dialog(page).getByRole("button", { name: "Schließen" }).click();
  const tasks = async () => (await list(page, `/odata/v4/TicketSteps?$filter=TicketID eq ${t.ID}`)).length;
  expect(await tasks()).toBe(0);

  await page.getByRole("button", { name: "Veröffentlichen" }).click();
  await dialog(page).getByRole("textbox", { name: "Vermerk" }).fill("Erste Fassung");
  await dialog(page).getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(page.getByText("Eingeschaltet", { exact: true }).filter({ visible: true })).toBeVisible();

  await go(page, `tickets/${t.ID}`);
  await page.getByRole("button", { name: "Ablauf starten" }).click();
  await page.getByRole("menuitem", { name }).click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("Ablauf gestartet")).toBeVisible();
  await expect.poll(async () => (await list(page, `/api/v1/workflow-runs?workflow=${(await list(page, "/api/v1/workflows")).find((w) => w.name === name)!.id}`))[0]?.status, { timeout: 20_000 }).toBe("done");
  await page.reload();
  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`^${name}`), level: 1 })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Freigabe prüfen" })).toBeVisible();
  expectClean(page);
});

test("Fehlgeschlagene Ausführungen gesammelt abbrechen", async ({ page }) => {
  await login(page, OWNER);
  // Kim Petersen legt an, fragt an und ist die einzige Inhaberin: Es bleibt niemand, der genehmigen darf
  const title = unique("Sammelabbruch"), goodwill = (await list(page, "/api/v1/workflows")).find((w) => w.name === "Kulanz anfragen")!;
  for (const n of [1, 2]) await api(page, "POST", `/api/v1/workflows/${goodwill.id}/start`, { object: "ticket", recordId: (await ticket(page, `${title} ${n}`)).ID, operationId: await page.evaluate(() => crypto.randomUUID()) });
  const states = async () => (await list(page, `/api/v1/workflow-runs?search=${encodeURIComponent(title)}`)).map((r) => r.status);
  await expect.poll(states, { timeout: 25_000 }).toEqual(["failed", "failed"]);
  await go(page, `workflow-center/runs?q=${encodeURIComponent(title)}`);
  await expect(page.getByRole("heading", { name: "Ausführungen (2)" })).toBeVisible();
  await expect(page.locator("[id$=cancelRuns]")).toBeDisabled();
  await page.locator("[id$=runsTable-sa]").click();
  await page.locator("[id$=cancelRuns]").click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("2 Ausführungen bearbeitet")).toBeVisible();
  expect(await states()).toEqual(["cancelled", "cancelled"]);
  expectClean(page);
});

test("Genehmigung: anfragen am Ticket, nicht selbst, entscheiden mit Begründung", async ({ page, browser }) => {
  await login(page, TECH);
  const title = unique("Kulanzfall"), t = await ticket(page, title);
  // Die anlegende Person ist ausgeschlossen; ihre vorgesetzte Stelle entscheidet
  await go(page, `tickets/${t.ID}`);
  await page.getByRole("button", { name: "Ablauf starten" }).click();
  await page.getByRole("menuitem", { name: "Kulanz anfragen" }).click();
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("Ablauf gestartet")).toBeVisible();
  await expect.poll(async () => JSON.stringify(await api(page, "GET", "/api/v1/approvals?view=requested")), { timeout: 25_000 }).toContain(title);
  await go(page, "approvals?view=requested");
  await expect(page.getByRole("row").filter({ hasText: title })).toBeVisible();
  expect(((await api(page, "GET", "/api/v1/approvals")).chain as Json[]).filter((a) => String(a.title).includes(title))).toEqual([]);

  const boss = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await login(boss, OWNER);
  await go(boss, "approvals");
  await boss.getByRole("row").filter({ hasText: title }).click();
  await dialog(boss).getByRole("button", { name: "Ablehnen" }).click();
  await expect(dialog(boss).getByRole("textbox", { name: "Begründung" })).toHaveAttribute("aria-invalid", "true");
  await dialog(boss).getByRole("textbox", { name: "Begründung" }).fill("Kein Kulanzfall");
  await axe(boss, "Entscheidung");
  await dialog(boss).getByRole("button", { name: "Ablehnen" }).click();
  await expect(boss.getByRole("row").filter({ hasText: title })).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await api(boss, "GET", `/odata/v4/Tickets(${t.ID})?$expand=Messages`)), { timeout: 20_000 }).toContain("Kulanz wurde abgelehnt");
  expectClean(page);
});

test("Eigene Felder: anlegen, am Ticket pflegen, filtern, Kunde sieht nur Freigegebenes", async ({ page, browser }) => {
  await login(page, OWNER);
  const label = unique("Raum"), hidden = unique("Risikonotiz"), key = `r${Date.now().toString(36)}`, title = unique("Beamer defekt"), t = await ticket(page, title);
  await go(page, "customizing");
  await page.getByRole("button", { name: "Feld hinzufügen" }).click();
  const d = dialog(page);
  await select(d, page, "Art", "Auswahl");
  await d.getByRole("textbox", { name: "Bezeichnung (Deutsch)" }).fill(label);
  await d.getByRole("textbox", { name: "Schlüssel" }).fill(key);
  await d.getByRole("textbox", { name: "Auswahlwerte" }).fill("Saal\nBüro");
  await d.getByRole("checkbox", { name: "Kunden sehen das Feld" }).click();
  await axe(page, "Felddialog");
  await d.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("row").filter({ hasText: label })).toBeVisible();
  await api(page, "POST", "/api/v1/custom-fields", { object: "ticket", key: `${key}x`, type: "text", labelDe: hidden });

  await go(page, `tickets/${t.ID}`);
  await page.getByRole("button", { name: "Eigene Felder ändern" }).click();
  await select(dialog(page), page, new RegExp(`^${label}`), "Saal");
  await dialog(page).getByRole("textbox", { name: hidden }).fill("nur intern");
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("nur intern")).toBeVisible();

  await go(page, `tickets?custom=${encodeURIComponent(encodeURIComponent(`${key}=Saal`))}`);
  await expect(page.getByRole("heading", { name: "Tickets (1)" })).toBeVisible();
  await expect(page.getByRole("grid", { name: "Tickets (1)" }).getByText(title)).toBeVisible();

  const customer = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await portalLogin(customer, "mara@lindental.example");
  await go(customer, `tickets/${t.ID}`);
  await expect(customer.getByText(label)).toBeVisible();
  await expect(customer.getByText("Saal")).toBeVisible();
  await expect(customer.getByText(hidden)).toHaveCount(0);
  await axe(customer, "Portal");
  // Aufräumen: weitere Tickets sollen das Testfeld nicht zeigen
  for (const f of (await list(page, "/api/v1/custom-fields")).filter((x) => String(x.key).startsWith(key))) await api(page, "PUT", `/api/v1/custom-fields/${f.id}`, { object: f.object, key: f.key, type: f.type, labelDe: f.labelDe, options: f.options, customerVisible: f.customerVisible, active: false }, { "If-Match": `W/"${f.version}"` });
  expectClean(page);
});

test("KI-Hilfe: ab Werk aus, Einwilligung, Vorschau mit Schwärzung, Entwurf nur nach Übernahme", async ({ page }) => {
  await login(page, OWNER);
  const t = await ticket(page, unique("Telefon stumm"));
  await go(page, `tickets/${t.ID}`);
  await expect(page.getByRole("heading", { name: String(t.Title), level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "KI-Hilfe" })).toHaveCount(0);

  await go(page, "assistant");
  await expect(page.getByText(/nur gegen einen Ersatzserver getestet/)).toBeVisible();
  await select(page, page, "Anbieter", "Eigene Adresse, OpenAI-kompatibel");
  await page.getByRole("textbox", { name: "Adresse" }).fill("https://ki.nordlicht.example/v1");
  await page.getByRole("textbox", { name: "Modell" }).fill("hausmodell");
  await page.getByRole("checkbox", { name: "KI-Hilfe für dieses Unternehmen einschalten" }).click();
  await page.getByRole("checkbox", { name: /Ich habe den Datenschutzhinweis gelesen/ }).click();
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Eingewilligt: Kim Petersen", { exact: false })).toBeVisible();

  // Die Antwort des Anbieters ist hier nachgestellt; gesendet wird nichts
  await page.route("**/api/v1/ai/tickets/*/run", (r) => r.fulfill({ json: { id: "00000000-0000-0000-0000-000000000000", kind: "reply", text: "Guten Tag, wir prüfen das." } }));
  await page.route("**/api/v1/ai/requests/*/used", (r) => r.fulfill({ status: 204 }));
  await go(page, `tickets/${t.ID}`);
  await page.getByRole("button", { name: "Empfehlungen", exact: true }).click();
  await page.getByRole("button", { name: "Antwort entwerfen" }).click();
  const sent = dialog(page).getByRole("textbox", { name: "Gesendeter Text" });
  await expect(sent).toHaveValue(/\[TELEFON 1\]/);
  await expect(sent).not.toHaveValue(/5550199/);
  await expect(dialog(page).getByText(/Ziel: ki\.nordlicht\.example/)).toBeVisible();
  await axe(page, "Vorschau");
  await dialog(page).getByRole("button", { name: "Daten senden" }).click();
  await expect(dialog(page).getByText(/Von einer KI erzeugter Entwurf/)).toBeVisible();
  await dialog(page).getByRole("button", { name: "In die Antwort übernehmen" }).click();
  await expect(page.getByRole("textbox", { name: "Nachricht" })).toHaveValue("Guten Tag, wir prüfen das."); // genau einmal: Erst die Übernahme schreibt

  const s = await api(page, "GET", "/api/v1/ai/settings");
  await api(page, "PUT", "/api/v1/ai/settings", { enabled: false, provider: "claude", baseUrl: "", model: "", redactEmail: true, redactPhone: true, redactIban: true, includeInternal: false, monthlyRequests: 200 }, { "If-Match": `W/"${s.version}"` });
  expectClean(page);
});
