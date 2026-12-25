import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, watch } from "./helpers.ts";

// Eigener Mandant: Selbsttätiges Buchen griffe sonst in die Kontoumsätze anderer Abläufe
watch();
test.describe.configure({ mode: "serial" });
const F = "/api/v1/finance", day = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const press = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true }).first().click();
const api = (page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ([m, u, b]) => {
  const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  const res = await fetch(u as string, { method: m as string, headers: { "x-csrf-token": token, ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return res.status;
}, [method, url, body] as const);
const row = (page: Page, text: string) => page.getByRole("row").filter({ hasText: text, visible: true });
async function choose(box: Locator, text: string) { await box.fill(text); await expect(box.page().getByRole("option", { name: new RegExp(`^${text}`) }).first()).toBeVisible(); await box.press("Enter"); await expect(box).toHaveValue(text); }
async function statement(page: Page, rows: [string, string, string][]) {
  await page.goto("/#/finance/quick");
  await expect(heading(page, "Schnellbuchen")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await press(page, "Auszug einlesen");
  const text = ["Buchungstag;Wertstellung;Name Zahlungsbeteiligter;Verwendungszweck;Betrag;Waehrung", ...rows.map(([amount, name, purpose]) => [day, day, name, purpose, amount, "EUR"].join(";"))].join("\n");
  await (await chooser).setFiles({ name: `auszug-${rows[0]![2]}.csv`, mimeType: "text/csv", buffer: Buffer.from(text) });
}
const enter = (page: Page) => login(page, "inhaber@suedwind.example");

test("Buchführung einschalten, Umsatz mit einem Klick buchen, Regel anlegen, Rest selbsttätig buchen", async ({ page }) => {
  test.setTimeout(150_000);
  await enter(page);
  if (!(await page.evaluate(async (u) => ((await (await fetch(u)).json()) as { bankAccounts: unknown[] }).bankAccounts.length, `${F}/settings`))) await api(page, "POST", `${F}/bank-accounts`, { name: "Geschäftskonto", holder: "Südwind", iban: "DE02120300000000202051", bic: "BYLADEM1001", isDefault: true });
  await page.goto("/#/finance/quick");
  await expect(page.getByText("Ohne Buchführung lassen sich hier nur")).toBeVisible();
  await page.goto("/#/finance/ledger");
  await press(page, "Buchführung einschalten");
  await press(page.getByRole("dialog"), "Buchführung einschalten");
  await expect(page.getByRole("button", { name: "Buchen", exact: true })).toBeVisible();

  await statement(page, [["-59,50", "Funknetz AG", "Mobilfunk Mai"], ["-59,50", "Funknetz AG", "Mobilfunk Juni"], ["-20,00", "Post", "Briefmarken"]]);
  await press(page.getByRole("alertdialog").or(page.getByRole("dialog")), "OK");
  await accessible(page);
  const may = row(page, "Mobilfunk Mai");
  await press(may, "Buchen");
  await expect(may.getByRole("combobox").first()).toHaveAttribute("aria-invalid", "true");
  await choose(may.getByRole("combobox").first(), "Telefon und Internet");
  await expect(may.getByText("Vorsteuer 19 %").first()).toBeVisible();
  await press(may, "Buchen");
  await expect(may).toHaveCount(0);

  const june = row(page, "Mobilfunk Juni");
  await expect(june.getByText("Wie zuletzt")).toBeVisible();
  await press(june, /^Aktionen/);
  await page.getByRole("menuitem", { name: "Regel daraus anlegen" }).click();
  const form = page.getByRole("dialog", { name: "Regel anlegen" });
  await expect(form.getByRole("textbox", { name: "Gegenseite" })).toHaveValue("Funknetz AG");
  await form.getByRole("checkbox", { name: "Automatisch buchen" }).click();
  await accessible(page);
  await press(form, "Sichern");
  await expect(june.getByText("Regel Funknetz AG")).toBeVisible();
  await press(page, "Alle eindeutigen buchen (1)");
  await press(page.getByRole("alertdialog").or(page.getByRole("dialog")), "Alle eindeutigen buchen");
  await expect(page.getByText("1 Umsätze nach Regel gebucht")).toBeVisible();
  await press(page.getByRole("alertdialog").or(page.getByRole("dialog")), "OK");
  await expect(june).toHaveCount(0);

  // Gleich nach dem Einlesen
  await page.getByRole("switch").click();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await statement(page, [["-59,50", "Funknetz AG", "Mobilfunk Juli"]]);
  await expect(page.getByText("1 davon wurden gleich gebucht.")).toBeVisible();
  await press(page.getByRole("alertdialog").or(page.getByRole("dialog")), "OK");

  // Zurücknehmen
  await page.goto("/#/finance/quick?tab=recent");
  const july = row(page, "Mobilfunk Juli");
  await expect(july.getByText("Automatisch · Funknetz AG")).toBeVisible();
  await accessible(page);
  await press(july, /Stornieren$/);
  await press(page.getByRole("alertdialog").or(page.getByRole("dialog")), "Stornieren");
  await expect(july).toHaveCount(0);
  await page.goto("/#/finance/quick?tab=rules");
  await expect(row(page, "Funknetz AG").getByText("Automatisch")).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test("Barbeleg erfassen: Pflichtfelder, Steueranteil, nächster Beleg", async ({ page }) => {
  await enter(page);
  await page.goto("/#/finance/quick?tab=entry");
  await expect(page.getByRole("textbox", { name: "Betrag brutto" })).toBeVisible();
  await accessible(page);
  await press(page, "Buchen und nächste");
  await expect(page.getByRole("textbox", { name: "Betrag brutto" })).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("textbox", { name: "Betrag brutto" }).fill("11,90");
  await choose(page.getByRole("combobox", { name: "Kategorie" }), "Bürobedarf");
  await expect(page.getByText(/Netto 10,00.*Steuer 1,90/)).toBeVisible();
  await press(page, "Buchen und nächste");
  await expect(page.getByText("Gerade gebucht (1)")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Betrag brutto" })).toHaveValue("");
  await row(page, "Bürobedarf").click();
  const entry = page.getByRole("dialog");
  await expect(entry.getByText("Kasse")).toBeVisible();
  await expect(entry.getByText("1,90").first()).toBeVisible();
  expectClean(page);
});

test.describe("Smartphone", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Schnellbuchen passt auf das Smartphone", async ({ page }) => {
    await enter(page);
    for (const tab of ["bank", "entry", "rules", "recent"]) {
      await page.goto(`/#/finance/quick?tab=${tab}`);
      await expect(heading(page, "Schnellbuchen")).toBeVisible();
      await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), tab).toBeLessThanOrEqual(390);
    }
    expectClean(page);
  });
});
