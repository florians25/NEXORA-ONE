import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { exclusive, expectClean, heading, login, problems, unique, watch, mask, popinRules, headerAction, openSection } from "./helpers.ts";

watch();
const F = "/api/v1/finance";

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

/** Freie Rechnung mit einer Position über 100 € netto */
async function createInvoice(page: Page, title: string) {
  await page.goto("/#/finance/invoices");
  await press(page, "Rechnung anlegen");
  const form = dialog(page, "Rechnung anlegen");
  await form.getByRole("textbox", { name: "Kunde" }).fill("Lindental");
  await page.getByRole("option", { name: /Bäckerei Lindental/ }).click();
  await fill(form, "Betreff", title);
  await press(form, "Anlegen");
  await expect(heading(page, "Rechnung (Entwurf)")).toBeVisible();
  await press(page, "Position hinzufügen");
  const item = dialog(page, /^Position/);
  await fill(item, "Leistung", "Beratung");
  await fill(item, "Menge", "1,25");
  await fill(item, "Einzelpreis netto", "80,00");
  await press(item, "Sichern");
  await expect(item).toBeHidden();
  await expect(page.getByText("119,00 €").filter({ visible: true }).first()).toBeVisible();
}

const PAGES: [route: string, title: string][] = [
  ["finance", "Finanzen"], ["finance/invoices", "Ausgangsrechnungen"], ["finance/billables", "Fakturavorrat"], ["finance/open-items", "Offene Posten"], ["finance/open-items?side=payable", "Offene Posten"], ["finance/bank", "Zahlungsabgleich"], ["finance/bank?tab=payments", "Zahlungsabgleich"], ["finance/bank?tab=statements", "Zahlungsabgleich"],
  ["finance/payment-runs", "Zahlläufe"], ["finance/dunning", "Mahnwesen"], ["finance/e-invoices", "E-Rechnungseingang"], ["finance/ledger", "Buchführung"], ["finance/settings", "Finanzeinstellungen"], ["finance/settings?tab=invoice", "Finanzeinstellungen"], ["finance/settings?tab=dunning", "Finanzeinstellungen"], ["finance/settings?tab=ledger", "Finanzeinstellungen"], ["finance/settings?tab=rules", "Finanzeinstellungen"]
];

for (const scheme of ["light", "dark"] as const) {
  test(`Finanzseiten sind barrierefrei (${scheme === "dark" ? "dunkel" : "hell"})`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme });
    await login(page, "buchhaltung@nordlicht.example");
    for (const [route, title] of PAGES) {
      await page.goto(`/#/${route}`);
      await expect(heading(page, title)).toBeVisible();
      await accessible(page);
    }
    const { body } = await api(page, "GET", `${F}/open-items?side=receivable`);
    const [first] = (body as unknown as { value: { invoiceId: string; partnerId: string; partnerName: string; number: string }[] }).value.filter((i) => i.number.startsWith("RE-"));
    await page.goto(`/#/finance/invoices/${first.invoiceId}`);
    await expect(page.getByRole("heading", { name: new RegExp(first.number) }).first()).toBeVisible();
    await accessible(page);
    await page.goto(`/#/finance/partners/${first.partnerId}`);
    await expect(heading(page, first.partnerName)).toBeVisible();
    await accessible(page);
    expectClean(page);
  });
}

test("Ohne Freigabe entsteht nur ein gekennzeichneter Testbeleg", async ({ page }) => exclusive("finance-release", async () => {
  test.setTimeout(180_000);
  await login(page, "buchhaltung@nordlicht.example");
  const title = unique("Testbeleg");
  await createInvoice(page, title);
  const id = page.url().split("/").pop()!;
  await press(page, "Testbeleg erzeugen");
  await expect(heading(page, /Rechnung TEST-/ as unknown as string)).toBeVisible();
  await expect(page.getByText(/Testbeleg, keine Rechnung/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Senden", exact: true }).filter({ visible: true })).toHaveCount(0);
  await accessible(page);
  // Entwurf ändern und verwerfen
  await page.goto(`/#/finance/invoices/${id}`);
  await expect(heading(page, "Rechnung (Entwurf)")).toBeVisible();
  await openSection(page, "Daten");
  await press(page, "Zahlungsbedingungen");
  const terms = dialog(page, "Zahlungsbedingungen");
  await fill(terms, "Zahlungsziel (Tage)", "30");
  await press(terms, "Sichern");
  await expect(terms).toBeHidden();
  await headerAction(page, "Verwerfen");
  await press(page.getByRole("alertdialog"), "Verwerfen");
  await expect(heading(page, "Ausgangsrechnungen")).toBeVisible();
  expectClean(page);
}));

test("Freigabe eintragen, festschreiben, Zahlung abgleichen, stornieren und Freigabe widerrufen", async ({ page }) => exclusive("finance-release", async () => {
  test.setTimeout(240_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/finance/settings");
  await expect(heading(page, "Finanzeinstellungen")).toBeVisible();
  const enter = page.getByRole("button", { name: "Freigabe eintragen" }), revoke = page.getByRole("button", { name: "Freigabe widerrufen" });
  await expect(enter.or(revoke)).toBeVisible();
  if (await revoke.isVisible()) { await revoke.click(); await fill(dialog(page, "Freigabe widerrufen"), "Begründung", "Rest eines früheren Testlaufs"); await press(dialog(page, "Freigabe widerrufen"), "Freigabe widerrufen"); }
  await enter.click();
  const release = dialog(page, "Freigabe eintragen");
  await fill(release, "Steuerberatung (Name, Kanzlei)", "Erfundene Kanzlei Test");
  await fill(release, "Umfang der Freigabe", "Nur für diesen automatischen Test");
  await release.getByRole("combobox", { name: "Freigegebene Steuerfälle" }).fill("Regel");
  await page.keyboard.press("Enter");
  await press(release, "Freigabe eintragen");
  await expect(page.getByRole("alertdialog").getByText("Bitte die dokumentierte Freigabe bestätigen")).toBeVisible();
  await press(page.getByRole("alertdialog"), "Schließen");
  await release.getByRole("checkbox", { name: /Die Freigabe liegt dokumentiert vor/ }).click();
  await accessible(page);
  await press(release, "Freigabe eintragen");
  await expect(page.getByRole("heading", { name: "Festschreiben ist freigegeben" })).toBeVisible();

  // Ein Schritt: festschreiben und senden; eine falsche Adresse verhindert beides
  await createInvoice(page, unique("Festschreiben"));
  await press(page, "Festschreiben und senden");
  const send = dialog(page, "Festschreiben und senden");
  await expect(send.getByText(/unveränderlich/)).toBeVisible();
  await fill(send, "Empfänger (E-Mail)", "keine-adresse");
  await press(send, "Festschreiben und senden");
  await expect(page.getByText("Bitte eine gültige E-Mail-Adresse eingeben.").first()).toBeVisible();
  const problem = page.getByRole("alertdialog");
  if (await problem.isVisible()) await press(problem, "Schließen");
  await fill(send, "Empfänger (E-Mail)", "rechnung@lindental.example");
  await press(send, "Festschreiben und senden");
  await expect(send).toBeHidden();
  // Ohne eingerichteten Versand bleibt die Rechnung festgeschrieben, und die Seite sagt es
  const sent = page.getByText("Rechnung ist festgeschrieben", { exact: false }).first(), unsent = page.getByText(/festgeschrieben, aber noch nicht gesendet/);
  await expect(sent.or(unsent)).toBeVisible();
  if (await unsent.isVisible()) {
    await press(page.getByRole("alertdialog"), "OK");
    expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^409 .*\/send$/)]);
  }
  const title = page.getByRole("heading", { name: /^Rechnung RE-\d+$/, level: 1 });
  await expect(title).toBeVisible();
  const number = /RE-\d+/.exec((await title.textContent())!)![0], url = page.url();
  await expect(page.getByRole("button", { name: "Position hinzufügen" }).filter({ visible: true })).toHaveCount(0);
  // Danach führt genau ein Knopf weiter: die Zahlung
  await expect(page.getByRole("button", { name: "Zahlung erfassen" }).filter({ visible: true }).first()).toBeVisible();

  // Kontoauszug mit Teilzahlung einlesen und Vorschlag übernehmen
  const today = await page.evaluate(() => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date()));
  await page.goto("/#/finance/bank");
  await expect(heading(page, "Zahlungsabgleich")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await press(page, "Auszug einlesen");
  await (await chooser).setFiles({ name: `${number}.csv`, mimeType: "text/csv", buffer: Buffer.from(`Buchungstag;Valuta;Name;IBAN;Verwendungszweck;Betrag\n${today};${today};Baeckerei Lindental GmbH;;Teilzahlung ${number};50,00\n`) });
  await expect(page.getByText(/1 neue Umsätze eingelesen/)).toBeVisible();
  await press(page.getByRole("alertdialog"), "OK");
  const card = page.locator(".nxFinMatch").filter({ hasText: `Teilzahlung ${number}` });
  await expect(card.getByText(/Belegnummer/)).toBeVisible();
  await card.getByRole("button", { name: "Übernehmen" }).first().click();
  await expect(card).toHaveCount(0);

  // Zuordnung aufheben, dann vollständig stornieren
  await page.goto("/#/finance/bank?tab=payments");
  const row = page.getByRole("row").filter({ hasText: number });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").first().click();
  await page.getByRole("menuitem", { name: "Zuordnung aufheben" }).click();
  await fill(dialog(page, "Zuordnung aufheben"), "Begründung", "Falsch zugeordnet");
  await press(dialog(page, "Zuordnung aufheben"), "Zuordnung aufheben");
  await expect(row.getByText(/Nicht zugeordnet/)).toBeVisible();
  await page.goto(url);
  await expect(title).toBeVisible();
  await headerAction(page, "Stornieren");
  await fill(dialog(page, "Stornieren"), "Begründung (die Stornorechnung wird sofort festgeschrieben)", "Automatischer Test");
  await press(dialog(page, "Stornieren"), "Stornieren");
  await expect(page.getByRole("heading", { name: /^Stornorechnung RE-\d+$/, level: 1 })).toBeVisible();
  await expect(page.getByText(number).filter({ visible: true }).first()).toBeVisible();

  // Siegelkette bleibt lückenlos; danach wieder sperren
  await page.goto("/#/finance/settings?tab=rules");
  await press(page, "Siegelkette prüfen");
  await expect(page.getByText(/festgeschriebene Belege geprüft/)).toBeVisible();
  await page.goto("/#/finance/settings");
  await revoke.click();
  await fill(dialog(page, "Freigabe widerrufen"), "Begründung", "Testende");
  await press(dialog(page, "Freigabe widerrufen"), "Freigabe widerrufen");
  await expect(enter).toBeVisible();
  expectClean(page);
}));

test("Fakturavorrat zeigt eine Vorschau, ohne etwas anzulegen", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await page.goto("/#/finance/billables");
  await expect(page.getByRole("row", { name: /Anfahrt Zone 1/ })).toHaveCount(0);
  await press(page, "Alle aufklappen");
  await page.getByRole("row", { name: /Anfahrt Zone 1/ }).getByRole("checkbox").click();
  await press(page, "Vorschau");
  const preview = dialog(page, /Vorschau/);
  await expect(preview.getByText(/46,41/)).toBeVisible();
  // Die Liste dahinter ist gesperrt; am Dialogrand halb verdeckte Zeilen wertet axe sonst als zu kleines Ziel
  await accessible(page, [".nxBillables"]);
  await preview.getByRole("button", { name: /Schließen|Abbrechen/ }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByRole("row", { name: /Anfahrt Zone 1/ })).toBeVisible();
  expectClean(page);
});

test("Mehrere Vorgänge eines Kunden werden zu einer Rechnung", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  const { body } = await api(page, "GET", `${F}/billables`);
  const groups = (body as unknown as { value: { partnerId: string; partnerName: string; items: unknown[] }[] }).value;
  const customer = groups.find((g) => groups.filter((o) => o.partnerId === g.partnerId).length > 1)!, mine = groups.filter((g) => g.partnerId === customer.partnerId);
  await page.goto("/#/finance/billables");
  const rows = page.getByRole("row", { name: new RegExp(customer.partnerName) });
  await expect(rows).toHaveCount(mine.length);
  for (const i of [0, 1]) await rows.nth(i).getByRole("checkbox").click();
  await page.setViewportSize({ width: 1280, height: 3600 });
  await accessible(page);
  await press(page, "Rechnung aus Auswahl");
  await expect(heading(page, "Rechnung (Entwurf)")).toBeVisible();
  const id = page.url().split("/").pop()!, invoice = (await api(page, "GET", `/api/v1/invoices/${id}`)).body as unknown as { version: number; items: unknown[] };
  expect(invoice.items.length).toBeGreaterThan(1);
  // Verwerfen gibt alles in den Vorrat zurück
  await headerAction(page, "Verwerfen");
  await press(page.getByRole("alertdialog"), "Verwerfen");
  await expect(heading(page, "Ausgangsrechnungen")).toBeVisible();
  await page.goto("/#/finance/billables");
  await expect(rows).toHaveCount(mine.length);
  expectClean(page);
});

test("Mahnvorschlag prüfen und verwerfen", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await page.goto("/#/finance/dunning");
  const { body } = await api(page, "GET", `${F}/dunning-runs`);
  for (const r of (body as unknown as { value: { id: string; version: number; status: string }[] }).value) if (r.status === "proposed") await api(page, "POST", `${F}/dunning-runs/${r.id}/discard`, undefined, r.version);
  await press(page, "Mahnvorschlag erstellen");
  const run = page.getByRole("heading", { name: /^MA-\d+ · / });
  await expect(run).toBeVisible();
  await accessible(page);
  const first = page.getByRole("checkbox", { name: "Schreiben auswählen" }).first();
  await first.click();
  await expect(first).not.toBeChecked();
  await press(page, "Verwerfen");
  await press(page.getByRole("alertdialog"), "Verwerfen");
  await expect(page.getByText("Verworfen").first()).toBeVisible();
  expectClean(page);
});

test("E-Rechnung hochladen, prüfen und zurückweisen", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  // Vorlage: XML der festgeschriebenen Demorechnung mit fremder Nummer
  const xml = await page.evaluate(async (base) => {
    const { value } = (await (await fetch(`${base}/open-items?side=receivable`)).json()) as { value: { invoiceId: string; number: string }[] };
    const item = value.find((i) => i.number === "RE-100003")!;
    return (await fetch(`/api/v1/invoices/${item.invoiceId}/xml`)).text();
  }, F);
  const number = unique("LX").replace(" ", "-");
  await page.goto("/#/finance/e-invoices");
  await expect(heading(page, "E-Rechnungseingang")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await press(page, "E-Rechnung hochladen");
  await (await chooser).setFiles({ name: `${number}.xml`, mimeType: "application/xml", buffer: Buffer.from(xml.replaceAll("RE-100003", number)) });
  await expect(page.getByRole("heading", { name: new RegExp(number) })).toBeVisible();
  await expect(page.getByText("1.808,80 €").filter({ visible: true }).first()).toBeVisible();
  await accessible(page);
  await press(page, "Zurückweisen");
  await fill(dialog(page, "Zurückweisen"), "Begründung", "Automatischer Test");
  await press(dialog(page, "Zurückweisen"), "Zurückweisen");
  await expect(page.getByRole("button", { name: "In Einkauf übernehmen" }).filter({ visible: true })).toHaveCount(0);
  // Eine Datei ohne Rechnung wird verständlich abgelehnt
  problems.set(page, []);
  const again = page.waitForEvent("filechooser");
  await press(page, "E-Rechnung hochladen");
  await (await again).setFiles({ name: "notiz.xml", mimeType: "application/xml", buffer: Buffer.from("<a/>") });
  await expect(page.getByRole("alertdialog")).toBeVisible();
  expect(problems.get(page)!.every((p) => p.startsWith("422 "))).toBe(true);
});

test("Zahllauf vorbereiten, SEPA-Datei erzeugen und abbrechen", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await page.goto("/#/finance/open-items?side=payable");
  await expect(heading(page, "Offene Posten")).toBeVisible();
  await page.getByRole("row", { name: /ER-100001/ }).getByRole("checkbox").click();
  await press(page, "Überweisungen vorbereiten");
  const form = dialog(page, "Überweisungen vorbereiten");
  await accessible(page);
  await press(form, "Anlegen");
  await expect(page.getByRole("heading", { name: /^ZL-\d+ · Überweisungen/ })).toBeVisible();
  await accessible(page);
  const download = page.waitForEvent("download");
  await press(page, "SEPA-Datei erzeugen");
  await press(page.getByRole("alertdialog"), "SEPA-Datei erzeugen");
  expect((await download).suggestedFilename()).toMatch(/ZL-\d+.*\.xml$/);
  await expect(page.getByText(/nicht an die Bank übertragen/)).toBeVisible();
  await press(page, "Zahllauf abbrechen");
  await fill(dialog(page, "Zahllauf abbrechen"), "Begründung", "Automatischer Test");
  await press(dialog(page, "Zahllauf abbrechen"), "Zahllauf abbrechen");
  await expect(page.getByText("Abgebrochen").filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Finanzangaben des Partners pflegen und Steuerfall dokumentiert entscheiden", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await createInvoice(page, unique("Steuerfall"));
  await page.getByRole("button", { name: /Aktion/, description: /^Weitere Aktionen: / }).filter({ visible: true }).first().click();
  await page.getByRole("menuitem", { name: "Steuer der Position" }).click();
  const tax = dialog(page, /^Steuer der Position/);
  await expect(tax.getByText(/§ 12/)).toBeVisible();
  await accessible(page);
  await press(tax, "Entscheidung dokumentieren");
  const decide = dialog(page, "Entscheidung dokumentieren");
  await fill(decide, "Begründung und Grundlage", "Erfundener Testfall");
  await press(decide, "Sichern");
  await expect(decide).toBeHidden();
  await page.getByRole("button", { name: /Aktion/, description: /^Weitere Aktionen: / }).filter({ visible: true }).first().click();
  await page.getByRole("menuitem", { name: "Steuer der Position" }).click();
  await expect(tax.getByText("Von Hand entschieden")).toBeVisible();
  await press(tax, "Entscheidung zurücknehmen");
  await expect(tax).toBeHidden();
  await openSection(page, "Daten");
  await page.getByRole("link", { name: "Finanzangaben" }).click();
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  await press(page, "Bankverbindung anlegen");
  const account = dialog(page, "Bankverbindung anlegen");
  await fill(account, "IBAN", "DE00123456780000000000");
  await fill(account, "Herkunft und Prüfung", "Erfunden für den Test");
  problems.set(page, []);
  await press(account, "Sichern");
  await expect(account.getByRole("textbox", { name: "IBAN", exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(problems.get(page)!.every((p) => p.startsWith("422 "))).toBe(true);
  problems.set(page, []);
  await press(account, "Abbrechen");
  await press(page, "Bearbeiten");
  const edit = dialog(page, "Finanzangaben");
  await accessible(page);
  await fill(edit, "Rechnungs-E-Mail", "rechnung@lindental.example");
  await press(edit, "Sichern");
  await expect(edit).toBeHidden();
  await expect(page.getByText("rechnung@lindental.example")).toBeVisible();
  // Neue Rechnungen dieses Kunden entstehen im gewählten Format, danach gilt wieder der Standard
  for (const wanted of ["XRechnung UBL (XML)", "Standard"]) {
    await press(page, "Bearbeiten");
    const option = page.getByRole("option", { name: wanted, exact: true });
    await expect(async () => {
      if (!(await option.isVisible())) await edit.getByRole("combobox", { name: "Rechnungsformat" }).click({ force: true });
      await option.click({ timeout: 1_000 });
    }).toPass();
    await press(edit, "Sichern");
    await expect(edit).toBeHidden();
    await expect(page.getByText("XRechnung UBL (XML)").filter({ visible: true })).toHaveCount(wanted === "Standard" ? 0 : 1);
  }
  expectClean(page);
});

test("Technik sieht keine Finanzdaten", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await expect(page.getByRole("treeitem", { name: "Finanzen", exact: true })).toHaveCount(0);
  expect((await api(page, "GET", `${F}/overview`)).status).toBe(403);
});

test.describe("Smartphone", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Finanzseiten passen auf das Smartphone", async ({ page }) => {
    test.setTimeout(90_000);
    await login(page, "buchhaltung@nordlicht.example");
    for (const [route, title] of PAGES) {
      await page.goto(`/#/${route}`);
      await expect(heading(page, title)).toBeVisible();
      await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(390);
    }
    await page.goto("/#/finance");
    await expect(heading(page, "Finanzen")).toBeVisible();
    await accessible(page, ["[id$=sideNav]"]);
    expectClean(page);
  });
});
