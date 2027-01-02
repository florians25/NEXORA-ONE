import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowed } from "../../apps/api/src/portal/routes.ts";
import { expect, type Locator, type Page, test } from "@playwright/test";

export const PASSWORD = "Demo-Zugang-2026!";
export const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Jeder Test schlägt fehl, wenn der Browser Fehler protokolliert oder der Server unerwartet ablehnt. */
export const problems = new WeakMap<Page, string[]>();
export const watch = () => test.beforeEach(({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  // Läuft das Kundenportal als eigener Dienst, kommen nur freigegebene Aufrufe durch: Hier fällt jeder auf, der in der Liste fehlt
  page.on("request", (r) => {
    const path = r.url().replace(/^https?:\/\/[^/]+/, "");
    if (/^\/(api|odata)\//.test(path) && page.url().includes("/portal/") && !allowed(r.method(), path)) list.push(`Nicht für das Kundenportal freigegeben: ${r.method()} ${path}`);
  });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
});
export const expectClean = (page: Page) => expect(problems.get(page)).toEqual([]);

/** Der Server begrenzt Anmeldungen je Minute und Rechner. Parallele Tests teilen sich diese Grenze und warten, statt zu scheitern. */
export async function submitLogin(page: Page) {
  for (let attempt = 0; ; attempt++) {
    const [answer] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/login")), page.getByRole("button", { name: "Anmelden" }).click()]);
    if (answer.status() !== 429 || attempt === 4) return;
    const seen = problems.get(page);
    if (seen) seen.push(...seen.splice(0).filter((x) => !x.startsWith("429 "))); // dieselbe Liste füllt watch()
    test.setTimeout(test.info().timeout + 20_000);
    await page.waitForTimeout(20_000);
    const ok = page.getByRole("alertdialog").getByRole("button").first();
    if (await ok.isVisible()) await ok.click();
  }
}
export async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await submitLogin(page);
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
}
/** Anmeldung im Kundenportal; dieselbe Sitzung, eigene Oberfläche */
export async function portalLogin(page: Page, user: string, password = PASSWORD) {
  await page.goto("/portal/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(password);
  await submitLogin(page);
  await expect(page.getByRole("heading", { name: /^Hallo / })).toBeVisible();
}
/** Adresse desselben Tickets in der internen Anwendung */
export const internal = (page: Page) => `/#/tickets/${/tickets\/([0-9a-f-]{36})/.exec(page.url())![1]}`;
export const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });
export const field = (page: Page, label: string) => page.getByRole("textbox", { name: new RegExp(`^${label}:?$`) });
/** Offene Eingabe: Fenster oder Eingabeseite */
export const mask = (page: Page, name?: string | RegExp) => name === undefined
  ? page.locator("[role=dialog], .nxMask").filter({ visible: true })
  : page.getByRole("dialog", { name }).or(page.locator(".nxMask").filter({ has: page.getByRole("heading", { level: 1, name }) }));
/** Reiter, unter denen ein Abschnitt stehen kann (siehe service/tidyPages.ts und die Ansichten mit `tabs`) */
const TABS: [string, string[]][] = [
  ["Leistungsnachweise", []], ["Übersicht", ["Daten", "Verlauf"]], ["Abrechnung", ["Positionen"]],
  ["Daten", ["Überblick", "Gerät", "Laufzeiten", "Einzelheiten", "Zusammenfassung", "Annahme und Befund", "Prüfungen", "Stammdaten", "Ansprechpartner", "Standorte", "Interne Angaben", "Übersicht", "Termine", "Aufgaben und Checkliste", "Eigene Felder und Abläufe", "Positionen", "Preise", "Bestand und Lieferanten", "Bestand", "Lieferanten", "Angebotsvergleich", "Strukturplan"]],
  ["Arbeit und Kosten", ["Ausgeführte Arbeiten"]], ["Teile", ["Entnahmen und Rückgaben"]], ["Technik und Benutzer", ["Herkunft aus dem Lager"]], ["Hersteller und Rückgabe", ["Hersteller und Austausch", "Altteile und Rückgabe"]],
  ["Service", ["Tickets", "Aufträge", "Projekte", "Arbeitszeitblatt"]], ["Vertrieb und Verträge", ["Vertrieb", "Verträge"]], ["Inventar", ["Geräte"]],
  ["Verlauf und Reparaturen", ["Verlauf", "Reparatur und Wartung"]], ["Abhängigkeiten", ["Beziehungen", "Service-Map", "Auswirkung bei Ausfall", "Service Management"]],
  ["Zeiten und Material", ["Zeiten", "Material"]], ["Abrechnung", ["Positionen", "Vertragsdeckung", "Abrechnung", "Kosten und Marge"]], ["Guthaben und Leistungen", ["Guthaben und Kontingente", "Leistungen"]],
  ["Meilensteine und Budget", ["Meilensteine und Raten", "Budget"]], ["Vorgänge und Zeiten", ["Vorgänge und Zeiten", "Zeiten"]], ["Risiken und Berichte", ["Risiken und Änderungen", "Statusberichte"]],
  ["Risiko und Planung", ["Risiko und Auswirkung", "Planung und Kalender", "Planung"]],
  ["Dateien und Verlauf", ["Fotos", "Fotos und Dateien", "Dokumente", "Belegfluss", "Vertragsverlauf", "Historie", "Dateien und Fassungen"]]
];
/** Abschnitt einer Detailseite öffnen; bei wenig Platz steht sein Reiter im Überlauf */
export async function openSection(page: Page, name: string) {
  // Zuerst der Reiter mit genau diesem Namen, sonst der, unter dem der Abschnitt steht. Hinter dem Namen kann die Anzahl stehen
  const names = [name, ...TABS.filter(([, parts]) => parts.includes(name)).map(([title]) => title)].map((n) => new RegExp(`^${n}( \\([\\d/]+\\))?$`));
  const more = page.getByRole("navigation", { name: "Abschnittsnavigationsleiste" }).getByRole("button", { name: /^\+\d+$/ }).or(page.locator(".nxTabs .sapMITHEndOverflow [role=button]").filter({ visible: true }));
  const firstVisible = async (role: "tab" | "menuitem" | "option") => { for (const n of names) { const found = page.getByRole(role, { name: n }).filter({ visible: true }); if (await found.count()) return found.first(); } };
  // Die Leiste misst sich nach dem Laden neu: Ein Abschnitt kann aus dem Überlauf in die Leiste rücken, während das Menü aufgeht
  // Positionen stehen auf den Belegseiten ohne eigenen Reiter unter den Daten
  const heading = page.locator(".nxTabs").getByRole("heading", { level: 2, name: names[0] }).filter({ visible: true });
  await expect(async () => {
    if (name === "Positionen" && await heading.count()) return heading.first().scrollIntoViewIfNeeded({ timeout: 3_000 });
    const tab = await firstVisible("tab");
    if (tab) return tab.click({ timeout: 3_000 });
    await more.first().click({ timeout: 3_000 });
    try {
      await expect(async () => { expect(await firstVisible("menuitem") ?? await firstVisible("option")).toBeDefined(); }).toPass({ timeout: 2_000 });
      await (await firstVisible("menuitem") ?? (await firstVisible("option"))!).click({ timeout: 2_000 });
    } catch (e) { await page.keyboard.press("Escape"); throw e; }
  }).toPass({ timeout: 30_000 });
}
/** Aktion in der Kopfzeile; seltene stehen im Menü „…“ */
export async function headerAction(page: Page, name: string | RegExp) {
  const button = page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true }).first();
  const more = page.getByRole("button", { name: "Zusätzliche Optionen" }).filter({ visible: true });
  await expect(button.or(more).first()).toBeVisible();
  // Lädt die Seite gerade neu, schließt sich das Menü wieder: dann noch einmal öffnen. Seiten haben auch mehrere Leisten mit eigenem Menü.
  let turn = 0;
  await expect(async () => {
    if (!(await button.isVisible())) await more.nth(turn++ % Math.max(1, await more.count())).click({ timeout: 3_000 });
    await button.click({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

/** Wählt in einem Listenfeld; der Klick wird wiederholt, bis die Liste wirklich offen ist. */
export async function choose(page: Page, scope: Locator, label: string, option: string | RegExp) {
  const wanted = page.getByRole("option", { name: option });
  await expect(async () => {
    if (!(await wanted.isVisible())) await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first().click({ force: true });
    await expect(wanted).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await wanted.click();
  await expect(page.locator(".sapMSltPicker, .sapMPopover").filter({ visible: true })).toHaveCount(0);
}

/** Zustand, den sich alle Tests einer Installation teilen (z. B. die Rechnungsfreigabe): nur ein Test zugleich. Alle Playwright-Prozesse laufen auf demselben Rechner. */
export async function exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const lock = join(tmpdir(), `nexora-e2e-${name}-${new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").port}`);
  for (;;) {
    try { await mkdir(lock); break; } catch {
      // Rest eines abgebrochenen Laufs
      if (await stat(lock).then((s) => Date.now() - s.mtimeMs > 300_000, () => false)) await rm(lock, { recursive: true, force: true });
      else await new Promise((done) => { setTimeout(done, 500); });
    }
  }
  try { return await fn(); } finally { await rm(lock, { recursive: true, force: true }); }
}

/** OpenUI5 setzt Spalten, die unter die Zeile rutschen, in eine Zeile mit role="none"; axe meldet das (docs/module/oberflaeche.md). Nur dann entfällt die Regel. */
export const popinRules = async (page: Page) => {
  const heads = page.locator("[id$=tblPopinHead]");
  // Tabellen ordnen ihre Spalten kurz nach dem Zeichnen noch einmal neu
  if (!(await heads.count())) await heads.first().waitFor({ state: "attached", timeout: 500 }).catch(() => undefined);
  return (await heads.count()) ? ["aria-required-children"] : [];
};

/** Seite einer Position über dem Beleg */
export const linePage = (page: Page, name: string) => page.locator("[id$='--linePage']").filter({ has: page.getByRole("heading", { name, level: 1, exact: true }) });
/** Letzte Artikelnummer der Positionstabelle: die leere Zeile zum Erfassen */
export const articleEntry = (page: Page) => page.locator("[id$='--lines']").getByRole("textbox", { name: "Artikelnummer" }).last();
export async function enterArticle(page: Page, number: string) {
  const rows = page.locator("[id$='--lines']").getByRole("textbox", { name: "Artikelnummer" }), before = await rows.count();
  await articleEntry(page).fill(number);
  await articleEntry(page).press("Enter");
  await expect(rows).toHaveCount(before + 1);
}
