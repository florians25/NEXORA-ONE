import { localDay } from "@nexora/domain";
import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Page, test } from "@playwright/test";
import { expectClean, heading, login, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

// Liefermeldung durch Lieferanten, eigene Geräte, Auslagen und Abfrage der USt-IdNr.
watch();
const SHOT = process.env.SHOT;
const shot = async (page: Page, name: string) => { if (SHOT) await page.screenshot({ path: `${SHOT}-${name}.png`, fullPage: true }); };
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Ruft die API mit der Sitzung der Seite auf */
const api = <T>(page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ([m, u, b]) => {
  const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  const res = await fetch(u as string, { method: m as string, headers: { "x-csrf-token": token, "if-match": "*", ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as unknown;
}, [method, url, body] as const) as Promise<T>;
const inDays = (n: number) => localDay(Date.now() + n * 86_400_000, "Europe/Berlin");

test("Lieferant meldet eine Teillieferung über den Link, die Bestellung zeigt sie an", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const supplier = (await api<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=Name eq 'Alpen Distribution GmbH'")).value[0]!.ID, item = unique("Netzkabel");
  const { id } = await api<{ id: string }>(page, "POST", "/api/v1/purchase/orders", { supplierId: supplier, items: [{ name: item, quantity: "10", unitPrice: "4.44", unit: "Stück" }] });
  await api(page, "POST", `/api/v1/purchase/orders/${id}/submit`, {});
  await api(page, "POST", `/api/v1/purchase/orders/${id}/order`, {});
  await page.goto(`/#/purchase/orders/${id}`);
  await page.getByRole("button", { name: "Weitere Optionen" }).or(page.getByRole("button", { name: "Zusätzliche Optionen" })).filter({ visible: true }).first().click();
  await page.getByRole("button", { name: "Link für den Lieferanten" }).or(page.getByRole("menuitem", { name: "Link für den Lieferanten" })).filter({ visible: true }).first().click();
  const dialog = mask(page, "Link für den Lieferanten");
  await expect(dialog.getByText("Er sieht die Positionen, aber keine Preise")).toBeVisible();
  const url = await dialog.getByRole("textbox").inputValue();
  expect(url).toMatch(/\/portal\/#\/delivery\/[\w-]{43}$/);
  await shot(page, "link");

  const guest = await (await browser.newContext({ ...devices["iPhone 13"], baseURL: baseURL! })).newPage();
  await guest.goto(`${baseURL}/portal/${url.slice(url.indexOf("#"))}`);
  await expect(guest.getByRole("heading", { level: 1 })).toContainText("Bestellung BE-");
  expect(guest.url()).toMatch(/#\/delivery$/); // das Geheimnis steht nicht mehr in der Adresse
  await expect(guest.getByText("4,44")).toHaveCount(0);
  await accessible(guest);
  await shot(guest, "lieferant");
  await guest.getByRole("button", { name: "Lieferung melden" }).click();
  await expect(guest.getByLabel("Kommt an am")).toHaveAttribute("aria-invalid", "true");
  await guest.getByLabel("Kommt an am").fill(inDays(3));
  await guest.getByLabel(new RegExp(item)).fill("11");
  await guest.getByRole("button", { name: "Lieferung melden" }).click();
  await expect(guest.getByText("Bitte eine Menge von 0 bis 10")).toBeVisible();
  await guest.getByLabel(new RegExp(item)).fill("6");
  await guest.getByLabel("Sendungsnummer").fill("JJD-1");
  await guest.getByRole("button", { name: "Lieferung melden" }).click();
  await expect(guest.getByText("Vielen Dank. Die Lieferung ist unter AL-")).toBeVisible();
  await expect(guest.getByLabel(new RegExp(item))).toHaveValue("4");
  await expect(guest.getByText("Wird erwartet")).toBeVisible();
  await accessible(guest);
  await shot(guest, "gemeldet");
  await guest.context().close();

  await page.reload();
  await openSection(page, "Eingänge und Rechnungen");
  await expect(page.getByText("Vom Lieferanten gemeldet").filter({ visible: true }).first()).toBeVisible();
  await accessible(page);
  await shot(page, "bestellung");
  await page.getByRole("link", { name: /^AL-/ }).first().click();
  await expect(page.getByText("Vom Lieferanten gemeldet").filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Eigenes Gerät ohne Kunde anlegen und in der Liste finden", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/assets?managed=own");
  await page.getByRole("button", { name: "Gerät anlegen" }).click();
  const dialog = mask(page, "Gerät anlegen"), name = unique("Messkoffer");
  const own = dialog.getByRole("checkbox", { name: "Eigenes Gerät" });
  if (!(await own.isChecked())) await own.click();
  await expect(dialog.getByRole("combobox", { name: "Kunde" })).toHaveCount(0);
  await dialog.getByRole("textbox", { name: /^Name|^Bezeichnung/ }).fill(name);
  await shot(page, "eigen-dialog");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText("Eigenes Gerät").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Ausgeben" })).toHaveCount(0);
  await accessible(page);
  await shot(page, "eigen");
  await page.goto("/#/assets?managed=own");
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText("Eigenes Gerät");
  await shot(page, "eigen-liste");
  expectClean(page);
});

test("Auslage einreichen, erstatten und zurücknehmen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const status = await page.evaluate(async ([data, note]) => {
    const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!, bytes = Uint8Array.from(atob(data!), (c) => c.charCodeAt(0));
    const query = new URLSearchParams({ operationId: crypto.randomUUID(), fileName: "beleg.png", paidWith: "private", note: note! }).toString();
    return (await fetch(`/api/v1/mobile/receipts?${query}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-CSRF-Token": token }, body: new Blob([bytes, note!]) })).status;
  }, [png, unique("Parkschein")] as const);
  expect(status).toBeLessThan(300);
  await page.goto("/#/finance/expenses");
  await expect(heading(page, "Auslagen")).toBeVisible();
  const mine = page.getByRole("row").filter({ hasText: "Kim Petersen" }).filter({ has: page.getByRole("button", { name: "Erstatten" }) });
  await expect(mine).toBeVisible();
  await accessible(page);
  await mine.getByRole("button", { name: "Erstatten" }).click();
  const dialog = mask(page, /^Auslagen erstatten: Kim Petersen/);
  const amount = dialog.getByRole("textbox", { name: /Parkschein/ }).first();
  await amount.fill("abc");
  await dialog.getByRole("button", { name: "Erstatten" }).click();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await amount.fill("12,30");
  await shot(page, "auslage-dialog");
  await dialog.getByRole("button", { name: "Erstatten" }).click();
  await expect(dialog).toHaveCount(0);
  const done = page.getByRole("row").filter({ hasText: "12,30" }).filter({ has: page.getByRole("button", { name: "Zurücknehmen" }) }).first();
  await expect(done).toContainText("Überweisung");
  await shot(page, "auslagen");
  await done.getByRole("button", { name: "Zurücknehmen" }).click();
  const why = mask(page, "Zurücknehmen");
  await why.getByRole("textbox").fill("Falscher Betrag");
  await why.getByRole("button", { name: "Zurücknehmen" }).click();
  await expect(page.getByText("Zurückgenommen: Falscher Betrag").filter({ visible: true }).first()).toBeVisible();
  await expect(mine).toBeVisible();
  expectClean(page);
});

test("USt-IdNr. abfragen: Ergebnis in Worten und Verlauf", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const partner = (await api<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=Name eq 'Alpen Distribution GmbH'")).value[0]!.ID;
  // Der Browsertest fragt nie bei der Behörde an: Die Antwort des eigenen Servers wird hier vorgegeben
  const check = { id: "1", result: "differs", vatId: "ATU12345678", statusCode: "evatr-0000", requestId: "abc", nameMatch: "A", streetMatch: "B", postalCodeMatch: "A", cityMatch: "B", createdAt: new Date().toISOString(), createdBy: "Kim Petersen" };
  let asked = false;
  await page.route(`**/api/v1/finance/partners/${partner}`, async (route) => { const answer = await route.fetch(); await route.fulfill({ response: answer, json: { ...await answer.json(), vatId: "ATU12345678", vatChecks: asked ? [check] : [] } }); });
  await page.route("**/vat-check", (route) => { asked = true; return route.fulfill({ status: 201, json: check }); });
  await page.goto(`/#/finance/partners/${partner}`);
  await page.getByRole("button", { name: "USt-IdNr. abfragen" }).click();
  const answer = page.getByRole("alertdialog");
  await expect(answer).toContainText("Gültig, aber abweichend: Straße, Ort");
  await answer.getByRole("button").first().click();
  await expect(page.getByRole("row").filter({ hasText: "ATU12345678" })).toContainText("abweichend");
  await accessible(page);
  await shot(page, "ust");
  expectClean(page);
});
