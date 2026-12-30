import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { exclusive, expectClean, heading, login, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
const F = "/api/v1/finance", L = `${F}/ledger`;
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date()), year = today.slice(0, 4);

async function accessible(page: Page, parts: string[] = []) {
  await page.mouse.move(0, 0); // Farben beim Überfahren gehören zum Design von OpenUI5
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const scan = new AxeBuilder({ page }).disableRules(await popinRules(page));
  for (const part of parts) scan.exclude(part);
  const { violations } = await scan.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const fill = (scope: Locator, label: string, value: string) => scope.getByRole("textbox", { name: label, exact: true }).fill(value);
const press = (page: Page | Locator, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true }).first().click();
/** Ruft die Schnittstelle mit der Anmeldung des Browsers auf */
const api = (page: Page, method: string, url: string, body?: unknown, version?: number) => page.evaluate(async ([m, u, b, v]) => {
  const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  const res = await fetch(u as string, { method: m as string, headers: { "x-csrf-token": token, ...(b ? { "content-type": "application/json" } : {}), ...(v ? { "if-match": `W/"${v as number}"` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, never>) : null };
}, [method, url, body, version] as const);


/** Schaltet die Buchführung ein, falls noch nicht geschehen. Den Weg über die Oberfläche prüft quickbooking.spec.ts. */
const ready = (page: Page) => exclusive("ledger", async () => {
  const { settings } = (await api(page, "GET", `${F}/settings`)).body as unknown as { settings: { version: number; ledgerChart: string | null } };
  if (!settings.ledgerChart) expect((await api(page, "POST", `${L}/activate`, { chart: "SKR03", from: `${year}-01-01` }, settings.version)).status).toBe(204);
});
const account = async (page: Page, number: string) => ((await api(page, "GET", `${L}/choices`)).body as unknown as { accounts: { id: string; number: string }[] }).accounts.find((a) => a.number === number)!.id;
async function pick(page: Page, line: Locator, text: string) { const box = line.getByRole("combobox").first(); await box.fill(text); await expect(page.getByRole("option", { name: new RegExp(`^${text}`) }).first()).toBeVisible(); await box.press("Enter"); await expect(box).toHaveValue(new RegExp(`^${text} `)); }
const table = (page: Page, id: string) => page.locator(`[id$='--${id}'] tbody tr`).filter({ visible: true });

const PAGES: [route: string, title: string | RegExp][] = [
  ["finance/ledger", "Buchführung"], ["finance/ledger?tab=journal", "Buchführung"], ["finance/ledger?tab=periods", "Buchführung"], ["finance/posting", "Buchen"], ["finance/posting?template=new", "Vorlage anlegen"], ["finance/accounts", "Kontenplan"], ["finance/posting-templates", "Buchungsvorlagen"],
  ["finance/coding", "Kontierung"], ["finance/reports", "Auswertungen"], ["finance/reports?tab=result&compare=months", "Auswertungen"], ["finance/reports?tab=balance", "Auswertungen"], ["finance/reports?tab=vat", "Auswertungen"], ["finance/fixed-assets", "Anlagen"],
];

for (const scheme of ["light", "dark"] as const) {
  test(`Buchhaltungsseiten sind barrierefrei (${scheme === "dark" ? "dunkel" : "hell"})`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme });
    await login(page, "buchhaltung@nordlicht.example");
    await ready(page);
    for (const [route, title] of PAGES) {
      await page.goto(`/#/${route}`);
      await expect(heading(page, title as string)).toBeVisible();
      await accessible(page);
    }
    const [period] = ((await api(page, "GET", `${L}/periods`)).body as unknown as { value: { id: string }[] }).value;
    await page.goto(`/#/finance/closing/${period.id}`);
    await expect(page.getByText("Bankumsätze zugeordnet")).toBeVisible();
    await accessible(page);
    await page.goto(`/#/finance/accounts/${await account(page, "1200")}`);
    await expect(heading(page, "1200 Bankkonto")).toBeVisible();
    await accessible(page);
    expectClean(page);
  });
}

test("Mehrzeilig mit Vorsteuer buchen, ansehen, als neue Buchung übernehmen und stornieren", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "buchhaltung@nordlicht.example");
  await ready(page);
  await page.goto("/#/finance/ledger");
  await expect(page.getByRole("heading", { name: "Summen- und Saldenliste" })).toBeVisible();
  await press(page, "Buchen");
  await expect(heading(page, "Buchen")).toBeVisible();
  const text = unique("Testbuchung"), rows = table(page, "lines");
  await press(page, "Buchen");
  await expect(page.getByText("Bitte die markierten Felder prüfen")).toBeVisible();
  await page.getByRole("textbox", { name: "Buchungstext", exact: true }).fill(text);
  await pick(page, rows.nth(0), "4600");
  await expect(rows.nth(0).getByText("Vorsteuer 19 %").first()).toBeVisible(); // Vorschlag des Kontos
  await rows.nth(0).getByRole("textbox", { name: "Soll" }).fill("119");
  await rows.nth(0).getByRole("textbox", { name: "Soll" }).press("Tab");
  await pick(page, rows.nth(1), "1200");
  await rows.nth(1).getByRole("textbox", { name: "Haben" }).fill("100");
  await rows.nth(1).getByRole("textbox", { name: "Haben" }).press("Enter"); // öffnet die nächste Zeile, solange etwas fehlt
  await expect(rows).toHaveCount(3);
  await pick(page, rows.nth(2), "1600");
  await press(page, "Differenz ausgleichen");
  await expect(rows.nth(2).getByRole("textbox", { name: "Haben" })).toHaveValue("19");
  await accessible(page);
  await press(page, "Buchen");
  await expect(rows.nth(2).getByRole("textbox", { name: "Partner" })).toHaveAttribute("aria-invalid", "true");
  await pick(page, rows.nth(2), "1200");
  await rows.nth(2).getByRole("textbox", { name: "Soll" }).focus();
  await expect(table(page, "preview")).toHaveCount(4);
  await expect(table(page, "preview").nth(1)).toContainText("19,00 €");
  await press(page, "Buchen");
  await expect(heading(page, "Buchführung")).toBeVisible();
  const entry = page.getByRole("row").filter({ hasText: text }).first();
  await entry.click();
  const shown = dialog(page, /^Buchung \d+/);
  await expect(shown).toContainText("4600 Werbung");
  await accessible(page);
  await press(shown, "Als neue Buchung");
  await expect(page.getByRole("textbox", { name: "Buchungstext", exact: true })).toHaveValue(text);
  await expect(rows).toHaveCount(4);
  await press(page, "Abbrechen");
  await page.getByRole("row").filter({ hasText: text }).first().click();
  await press(dialog(page, /^Buchung \d+/), "Stornobuchung");
  const reversal = dialog(page, "Stornobuchung");
  await fill(reversal, "Begründung", "Automatischer Test");
  await press(reversal, "Stornobuchung");
  await expect(reversal).toBeHidden();
  await page.goto(`/#/finance/accounts/${await account(page, "4600")}`);
  await expect(page.getByRole("row").filter({ hasText: text }).first()).toContainText("Storniert");
  expectClean(page);
});

test("Konto anlegen, Vorlage buchen und Eingangsrechnung kontieren", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "buchhaltung@nordlicht.example");
  await ready(page);
  const name = unique("Konto"), used = new Set(((await api(page, "GET", `${L}/accounts?from=${today}&to=${today}`)).body as unknown as { value: { number: string }[] }).value.map((a) => a.number));
  let number = 4700; while (used.has(String(number))) number += 1;
  await page.goto("/#/finance/accounts?show=all");
  await press(page, "Konto anlegen");
  const form = dialog(page, "Konto anlegen");
  await fill(form, "Nummer", String(number));
  await fill(form, "Name", name);
  await accessible(page);
  await press(form, "Sichern");
  await expect(form).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: name })).toBeVisible();

  const template = unique("Vorlage");
  await page.goto("/#/finance/posting?template=new");
  await expect(table(page, "lines")).toHaveCount(2); // Maske ist geladen
  await fill(page.locator("[id$='--head']"), "Name der Vorlage", template);
  await fill(page.locator("[id$='--head']"), "Buchungstext", template);
  const rows = table(page, "lines");
  await pick(page, rows.nth(0), String(number));
  await rows.nth(0).getByRole("textbox", { name: "Soll" }).fill("49,90");
  await pick(page, rows.nth(1), "1200");
  await press(page, "Differenz ausgleichen");
  await press(page, "Sichern");
  await expect(heading(page, "Buchungsvorlagen")).toBeVisible();
  await press(page.getByRole("row").filter({ hasText: template }), "Verwenden");
  await expect(rows.nth(0).getByRole("textbox", { name: "Soll" })).toHaveValue("49,9");
  await press(page, "Buchen");
  await expect(heading(page, "Buchführung")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: template }).first()).toContainText("49,90 €");
  await page.goto("/#/finance/posting-templates");
  await page.getByRole("row").filter({ hasText: template }).getByRole("button", { name: /Vorlage löschen/ }).click();
  await press(page.getByRole("alertdialog"), "Vorlage löschen");
  await expect(page.getByRole("row").filter({ hasText: template })).toHaveCount(0);

  await page.goto("/#/finance/coding");
  await expect(table(page, "coding").first()).toContainText(/34\d{5}/);
  const invoice = (await table(page, "coding").first().textContent())!.slice(0, 7);
  await table(page, "coding").first().click();
  const coding = dialog(page, `Kontierung ${invoice}`);
  const boxes = coding.locator("[id$='codingItems'] tbody").first().getByRole("combobox");
  await expect(boxes.first()).toBeVisible(); // Zeilen erscheinen kurz nach dem Dialog
  const count = await boxes.count();
  for (let i = 0; i < count; i++) { await boxes.nth(i).fill(String(number)); await boxes.nth(i).press("Enter"); await expect(boxes.nth(i)).toHaveValue(new RegExp(`^${number} `)); }
  await accessible(page);
  await press(coding, "Kontierung speichern");
  await expect(coding).toBeHidden();
  await expect(table(page, "coding").filter({ hasText: invoice })).toHaveCount(0);
  expectClean(page);
});

test("Anlage anlegen, abschreiben und Abgang erfassen; Monatsabschluss verlangt eine Begründung", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "buchhaltung@nordlicht.example");
  await ready(page);
  const name = unique("Server");
  await page.goto("/#/finance/fixed-assets");
  await press(page, "Anlage anlegen");
  const form = dialog(page, "Anlage anlegen");
  await fill(form, "Name", name);
  await fill(form, "Anschaffungskosten", "1.200,00");
  await accessible(page);
  await press(form, "Sichern"); // ohne Nutzungsdauer
  await expect(form.getByRole("textbox", { name: "Nutzungsdauer in Monaten" })).toHaveAttribute("aria-invalid", "true");
  await fill(form, "Nutzungsdauer in Monaten", "24");
  await press(form, "Sichern");
  await expect(heading(page, new RegExp(name) as unknown as string)).toBeVisible();
  await expect(table(page, "plan").first()).toContainText("1.200,00 €");
  await accessible(page);
  await exclusive("depreciation", async () => {
    await page.goto("/#/finance/fixed-assets");
    await press(page, "Abschreiben");
    await press(dialog(page, "Abschreiben"), "Weiter");
    const sure = page.getByRole("alertdialog");
    await expect(sure).toContainText(`${name}: 50,00 €`);
    await press(sure, "Abschreiben");
    await expect(sure).toBeHidden();
  });
  await page.getByRole("row").filter({ hasText: name }).click();
  await expect(table(page, "runs").first()).toContainText("1.150,00 €");
  await press(page, "Abgang erfassen");
  const gone = dialog(page, "Abgang erfassen");
  await fill(gone, "Begründung", "Defekt");
  await press(gone, "Abgang erfassen");
  await expect(gone).toBeHidden();
  await expect(page.getByText("Abgegangen").filter({ visible: true }).first()).toBeVisible();

  await page.goto("/#/finance/ledger?tab=periods");
  await table(page, "periods").first().click();
  await expect(page.getByText("Bankumsätze zugeordnet")).toBeVisible();
  await press(page, "Abschließen");
  const close = dialog(page, "Abschließen");
  await press(close, "Abschließen");
  await expect(close.getByText("Bitte ausfüllen").or(close.locator("[aria-invalid=true]")).first()).toBeVisible();
  await press(close, "Abbrechen");
  expectClean(page);
});

test.describe("Smartphone", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Buchhaltungsseiten passen auf das Smartphone", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "buchhaltung@nordlicht.example");
    await ready(page);
    for (const [route, title] of PAGES) {
      await page.goto(`/#/${route}`);
      await expect(heading(page, title as string)).toBeVisible();
      await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(390);
    }
    expectClean(page);
  });
});
