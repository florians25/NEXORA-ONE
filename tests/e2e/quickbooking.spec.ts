import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type FileChooser, type Locator, type Page, test } from "@playwright/test";
import { expectClean, heading, login, watch, mask, popinRules } from "./helpers.ts";

// Eigener Mandant: Selbsttätiges Buchen griffe sonst in die Kontoumsätze anderer Abläufe
watch();
test.describe.configure({ mode: "serial" });
const F = "/api/v1/finance", day = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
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
  // Der Beispielbon ist vom Dezember 2026, also muss die Buchführung davor beginnen
  await mask(page).getByRole("textbox", { name: /^Beginn/ }).fill("01.01.2026");
  await press(mask(page), "Buchführung einschalten");
  await expect(page.getByRole("button", { name: "Buchen", exact: true })).toBeVisible();

  await statement(page, [["-59,50", "Funknetz AG", "Mobilfunk Mai"], ["-59,50", "Funknetz AG", "Mobilfunk Juni"], ["-20,00", "Post", "Briefmarken"]]);
  await press(page.getByRole("alertdialog").or(mask(page)), "OK");
  await accessible(page);
  const may = row(page, "Mobilfunk Mai");
  await press(may, "Buchen");
  await expect(may.getByRole("combobox").first()).toHaveAttribute("aria-invalid", "true");
  await choose(may.getByRole("combobox").first(), "Telefon und Internet");
  await expect(may.getByText("Vorsteuer 19 %").first()).toBeVisible();
  await press(may, "Buchen");
  await expect(may).toHaveCount(0);

  const june = row(page, "Mobilfunk Juni");
  await expect(june.getByText("Letzte Buchung")).toBeVisible();
  await press(june, /^Aktionen/);
  await page.getByRole("menuitem", { name: "Regel daraus anlegen" }).click();
  const form = mask(page, "Regel anlegen");
  await expect(form.getByRole("textbox", { name: "Gegenseite" })).toHaveValue("Funknetz AG");
  await form.getByRole("checkbox", { name: "Automatisch buchen" }).click();
  await accessible(page);
  await press(form, "Sichern");
  await expect(june.getByText("Regel Funknetz AG")).toBeVisible();
  await press(page, "Alle eindeutigen buchen (1)");
  await press(page.getByRole("alertdialog").or(mask(page)), "Alle eindeutigen buchen");
  await expect(page.getByText("1 Umsätze nach Regel gebucht")).toBeVisible();
  await press(page.getByRole("alertdialog").or(mask(page)), "OK");
  await expect(june).toHaveCount(0);

  // Gleich nach dem Einlesen
  await page.getByRole("switch").click();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await statement(page, [["-59,50", "Funknetz AG", "Mobilfunk Juli"]]);
  await expect(page.getByText("1 davon wurden gleich gebucht.")).toBeVisible();
  await press(page.getByRole("alertdialog").or(mask(page)), "OK");

  // Zurücknehmen
  await page.goto("/#/finance/quick?tab=recent");
  const july = row(page, "Mobilfunk Juli");
  await expect(july.getByText("Automatisch · Funknetz AG")).toBeVisible();
  await accessible(page);
  await press(july, /Stornieren$/);
  await press(page.getByRole("alertdialog").or(mask(page)), "Stornieren");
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
  // Entnahmen und Abhebungen laufen über Konten mit fester Aufgabe und müssen wählbar bleiben
  for (const account of ["Kasse", "Privatentnahmen"]) await choose(page.getByRole("combobox", { name: "Kategorie" }), account);
  await choose(page.getByRole("combobox", { name: "Kategorie" }), "Bürobedarf");
  await expect(page.getByText(/Netto 10,00.*Steuer 1,90/)).toBeVisible();
  await press(page, "Buchen und nächste");
  await expect(page.getByText("Gerade gebucht (1)")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Betrag brutto" })).toHaveValue("");
  await row(page, "Bürobedarf").click();
  const entry = mask(page);
  await expect(entry.getByText("Kasse")).toBeVisible();
  await expect(entry.getByText("1,90").first()).toBeVisible();
  expectClean(page);
});

const PHOTO = "apps/api/test/fixtures/kassenbon.jpg";
async function upload(page: Page, files: Parameters<FileChooser["setFiles"]>[0]) {
  const chooser = page.waitForEvent("filechooser");
  await press(page, "Belege hochladen");
  await (await chooser).setFiles(files);
  await press(mask(page, "Foto zuschneiden"), "Hochladen");
}
test("Beleg: Foto ablegen, gelesene Werte prüfen, auf zwei Konten bar buchen, an der Buchung ansehen", async ({ page }) => {
  test.setTimeout(70_000);
  await enter(page);
  await page.goto("/#/finance/quick?tab=receipts");
  await upload(page, PHOTO);
  const bon = row(page, "Bürowelt Hansen GmbH");
  await expect(bon.getByText("93,82")).toBeVisible({ timeout: 30_000 });
  await accessible(page);
  await press(bon, "Buchen");
  const form = mask(page, /^Beleg 33\d{5} buchen$/);
  await expect(form.getByRole("textbox", { name: "Aussteller" })).toHaveValue("Bürowelt Hansen GmbH");
  await expect(form.getByRole("textbox", { name: "Belegnummer" })).toHaveValue("4711-0815");
  await expect(form.getByText("Mit Karte oder Überweisung bezahlt?")).toBeVisible();
  await expect.poll(() => form.getByRole("img", { name: "kassenbon.jpg" }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await press(form, "Buchen");
  await expect(form.getByRole("combobox", { name: "Kategorie" })).toHaveAttribute("aria-invalid", "true");
  await choose(form.getByRole("combobox", { name: "Kategorie" }), "Bürobedarf");
  await press(form, "Zeile hinzufügen");
  await choose(form.getByRole("combobox", { name: "Kategorie" }).nth(1), "Reisekosten");
  const amounts = form.getByRole("grid").getByRole("textbox", { name: "Betrag brutto" });
  await amounts.nth(1).fill("30");
  await amounts.nth(1).press("Tab");
  await press(form, "Buchen");
  await expect(form.getByText("Die Zeilen ergeben nicht den Gesamtbetrag")).toBeVisible();
  await accessible(page);
  await amounts.nth(0).fill("63,82");
  await amounts.nth(0).press("Tab");
  await expect(form.getByText(/Noch zu verteilen: 0,00/)).toBeVisible();
  await press(form, "Buchen");
  await expect(form).toHaveCount(0);
  await expect(bon).toHaveCount(0);

  // Wiederfinden: gebuchte Belege und Volltextsuche der Dokumente
  await page.locator('[id$="--receiptState"]').click();
  await page.getByRole("option", { name: "Gebucht", exact: true }).click();
  await bon.click();
  const entry = mask(page, /^Buchung/).or(mask(page).filter({ hasText: "Reisekosten" }));
  await expect(entry.getByText("63,82").or(entry.getByText("53,63")).first()).toBeVisible();
  await accessible(page);
  await entry.getByRole("link", { name: /kassenbon\.jpg/ }).click();
  await expect(mask(page).getByRole("img", { name: /kassenbon/ })).toBeVisible();
  await page.goto("/#/documents?q=Druckerpapier");
  await expect(row(page, "kassenbon.jpg").or(row(page, "Bürowelt Hansen GmbH")).first()).toBeVisible();
  expectClean(page);
});

test("Kontoumsatz ohne Beleg aufteilen; Beleg verwerfen und wieder öffnen; dieselbe Datei nur einmal", async ({ page }) => {
  test.setTimeout(70_000);
  await enter(page);
  await statement(page, [["-100,00", "Baumarkt Nord", "Werkzeug und Blumen"]]);
  await press(page.getByRole("alertdialog").or(mask(page)), "OK");
  const split = row(page, "Werkzeug und Blumen");
  await press(split, /^Aktionen/);
  await page.getByRole("menuitem", { name: "Auf mehrere Konten aufteilen" }).click();
  const form = mask(page, "Umsatz aufteilen");
  for (const [i, [account, amount]] of ([["Bürobedarf", "60"], ["Reisekosten", "40"]] as const).entries()) {
    await choose(form.getByRole("combobox", { name: "Kategorie" }).nth(i), account);
    await form.getByRole("textbox", { name: "Betrag brutto" }).nth(i).fill(amount);
    await form.getByRole("textbox", { name: "Betrag brutto" }).nth(i).press("Tab");
  }
  await accessible(page);
  await press(form, "Buchen");
  await expect(form).toBeHidden();
  await expect(split).toHaveCount(0);

  await page.goto("/#/finance/quick?tab=receipts");
  await upload(page, PHOTO);
  await expect(page.getByText(/kassenbon\.jpg liegt bereits als Beleg 33\d{5} vor/)).toBeVisible();
  await press(page.getByRole("alertdialog"), "OK");
  // Leeres Bild: nichts erkannt, Betrag von Hand
  await upload(page, { name: "leer.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  const empty = row(page, "leer.png");
  await expect(empty.getByText("Betrag nicht erkannt")).toBeVisible({ timeout: 30_000 });
  await press(empty, /^Aktionen/);
  await page.getByRole("menuitem", { name: "Verwerfen" }).click();
  const why = mask(page, "Verwerfen");
  await why.getByRole("textbox").fill("Nicht lesbar");
  await press(why, "Verwerfen");
  await expect(empty).toHaveCount(0);
  await page.locator('[id$="--receiptState"]').click();
  await page.getByRole("option", { name: "Verworfen", exact: true }).click();
  await expect(empty.getByText("Nicht lesbar")).toBeVisible();
  await press(empty, /^Aktionen/);
  await page.getByRole("menuitem", { name: "Wieder öffnen" }).click();
  await expect(empty).toHaveCount(0);
  expectClean(page);
});

test("Eingereichter Beleg nennt Person, Zweck und Zahlweise und verlangt bei Auslagen eine Wahl", async ({ page }) => {
  await enter(page);
  const note = `Parken ${Date.now()}`;
  // So überträgt die App; der Zusatz am Dateiende macht aus dem leeren Bild eine neue Datei
  const status = await page.evaluate(async (note) => {
    const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const query = new URLSearchParams({ operationId: crypto.randomUUID(), fileName: "beleg.png", paidWith: "private", note });
    return (await fetch(`/api/v1/mobile/receipts?${query}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-CSRF-Token": token }, body: new Blob([png, note]) })).status;
  }, note);
  expect(status).toBe(201);
  await page.goto("/#/finance/quick?tab=receipts");
  const bon = row(page, note);
  await expect(bon.getByText("Betrag nicht erkannt")).toBeVisible({ timeout: 30_000 });
  await press(bon, "Buchen");
  const form = mask(page, /^Beleg 33\d{5} buchen$/);
  await expect(form.getByText(new RegExp(`selbst ausgelegt · ${note}`))).toBeVisible();
  await expect(form.getByText(/^Selbst ausgelegt: Wird das Geld überwiesen/)).toBeVisible();
  await accessible(page); // vor den Feldfehlern: deren Verweis beanstandet axe bei OpenUI5 immer, siehe portal.spec.ts
  await press(form, "Buchen");
  await expect(form.getByRole("combobox", { name: "Bezahlt über" })).toHaveAttribute("aria-invalid", "true");
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  expectClean(page);
});

test.describe("Smartphone", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Schnellbuchen passt auf das Smartphone", async ({ page }) => {
    await enter(page);
    for (const tab of ["bank", "receipts", "entry", "rules", "recent"]) {
      await page.goto(`/#/finance/quick?tab=${tab}`);
      await expect(heading(page, "Schnellbuchen")).toBeVisible();
      await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), tab).toBeLessThanOrEqual(390);
    }
    // Buchungsmaske mit Beleg, nur mit einer Spalte
    await page.goto("/#/finance/quick?tab=receipts");
    await expect(page.getByRole("button", { name: "Foto aufnehmen" })).toBeVisible();
    // Schmal rutschen die Schaltflächen in eine eigene Tabellenzeile
    await press(page, "Buchen");
    await expect(mask(page).getByRole("textbox", { name: "Aussteller" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expectClean(page);
  });
});
