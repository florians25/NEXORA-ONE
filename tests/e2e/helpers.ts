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
async function submitLogin(page: Page) {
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
/** Abschnitt einer Objektseite öffnen; bei wenig Platz steht er im Überlauf „+n“ */
export async function openSection(page: Page, name: string) {
  const tab = page.getByRole("tab", { name, exact: true }), more = page.getByRole("navigation", { name: "Abschnittsnavigationsleiste" }).getByRole("button", { name: /^\+\d+$/ });
  // Die Leiste misst sich nach dem Laden neu: Ein Abschnitt kann aus dem Überlauf in die Leiste rücken, während das Menü aufgeht
  await expect(async () => {
    await expect(tab.or(more).first()).toBeVisible({ timeout: 3_000 });
    if (await tab.isVisible()) return tab.click({ timeout: 3_000 });
    await more.click({ timeout: 3_000 });
    try { await page.getByRole("menuitem", { name, exact: true }).click({ timeout: 2_000 }); } catch (e) { await page.keyboard.press("Escape"); throw e; }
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
