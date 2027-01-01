import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { enterArticle, expectClean, heading, login, openSection, portalLogin, problems, unique, watch, mask, popinRules, headerAction, linePage } from "./helpers.ts";

watch();

async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).exclude("[id$=openProcesses-trigger]").disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
/** Erst wenn der Dialog den Fokus hat, ist er fertig geöffnet; vorher holt UI5 ihn ins erste Feld zurück. */
const ready = (form: Locator) => expect(form.locator(":focus")).toHaveCount(1);
async function fill(form: Locator, label: string, value: string) {
  await ready(form);
  await form.getByRole("textbox", { name: new RegExp(`^${label}`) }).fill(value);
}
const press = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true }).click();
async function partner(page: Page, form: Locator, name: string) {
  await fill(form, "Kunde", name);
  await page.getByRole("option", { name: new RegExp(name) }).click();
}
async function createQuote(page: Page, title: string) {
  await page.goto("/#/quotes");
  await press(page, "Angebot anlegen");
  const form = dialog(page, "Angebot anlegen");
  await partner(page, form, "Kanzlei Voss");
  await fill(form, "Betreff", title);
  await press(form, "Anlegen");
  await expect(heading(page, title)).toBeVisible();
}

test("Vom Angebot über Annahme und Auftrag bis zur Abrechnung", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Serverumzug");
  await createQuote(page, title);

  // Artikel mit Kundenpreis und eine freie, optionale Position
  await enterArticle(page, "412006");
  await expect(page.getByText("Kundenpreis").filter({ visible: true })).toBeVisible();
  await press(page, "Freie Position");
  const free = linePage(page, "Freie Position");
  await fill(free, "Position", "Einweisung");
  await fill(free, "Menge", "1");
  await fill(free, "Einzelpreis", "abc");
  await press(free, "Übernehmen");
  await expect(free.getByRole("textbox", { name: /^Einzelpreis/ })).toHaveAttribute("aria-invalid", "true");
  await fill(free, "Einzelpreis", "250,00");
  await free.getByRole("checkbox", { name: /^Zählt nicht zur Summe|^Optional/ }).click();
  await press(free, "Übernehmen");
  await expect(free).toBeHidden();
  const quantity = page.locator("[id$='--lines']").getByRole("textbox", { name: "Menge" }).first();
  await quantity.fill("10");
  await quantity.press("Tab");
  await expect(page.getByText("1.150,00 €").filter({ visible: true }).first()).toBeVisible();
  await press(page, "Positionen speichern");
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  await expect(page.getByText("1.368,50 €").filter({ visible: true }).first()).toBeVisible();
  await accessible(page);

  await headerAction(page, "Versenden");
  const send = dialog(page, "Versenden");
  const byMail = send.getByRole("checkbox");
  if (await byMail.isChecked()) await byMail.click();
  await press(send, "Versenden");
  await expect(page.getByText("Das Angebot wartet auf die Antwort des Kunden.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Artikel suchen" })).toBeHidden();

  // Annahme mit der optionalen Position
  await headerAction(page, "Antwort erfassen");
  const reply = dialog(page, "Antwort erfassen");
  await fill(reply, "Erklärt durch", "Helena Voss");
  await reply.getByRole("checkbox", { name: "Einweisung" }).click();
  await accessible(page);
  await press(reply, "Antwort erfassen");
  await expect(page.getByText(/Angenommen von Helena Voss/).filter({ visible: true })).toBeVisible();

  // Teilmenge beauftragen
  await headerAction(page, "Auftrag anlegen");
  const order = dialog(page, "Auftrag anlegen");
  await order.getByRole("textbox", { name: "Menge: IT-Beratung" }).fill("6");
  await press(order, "Auftrag anlegen");
  await expect(page.getByText(/^20\d{5}/).filter({ visible: true }).first()).toBeVisible();
  await openSection(page, "Positionen");
  await expect(page.getByText("690,00 €").filter({ visible: true }).first()).toBeVisible();

  // Anteil und Rest an die Abrechnung geben
  await openSection(page, "Abwicklung");
  await page.getByRole("row").filter({ hasText: "Einweisung" }).getByRole("button", { name: "In Prozent" }).click();
  const share = dialog(page, /^Nach Prozent abrechnen/);
  await fill(share, "Anteil jetzt", "40");
  await press(share, "Übergeben");
  await expect(share).toBeHidden();
  await expect(page.getByText("40 %").filter({ visible: true }).first()).toBeVisible();
  await headerAction(page, "Leistungen abrechnen");
  const rest = dialog(page, "Leistungen abrechnen");
  await rest.getByRole("checkbox", { name: /Rechnung gleich anlegen/ }).click(); // hier bleibt es bei der Übergabe
  await press(rest, "Leistungen abrechnen");
  await expect(rest).toBeHidden();
  // Der Kopf kann eingeklappt sein, der Wert ist trotzdem aktuell
  await expect(page.getByText("0 von 2 Positionen")).toBeAttached();
  await accessible(page);

  // Serviceauftrag und Belegfluss
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Serviceauftrag anlegen" }).click();
  await press(dialog(page, "Serviceauftrag anlegen"), "Serviceauftrag anlegen");
  await expect(page.getByText(/15\d{5}/).filter({ visible: true }).first()).toBeVisible();
  await page.goBack();
  await expect(page.getByText("0 von 2 Positionen")).toBeAttached();
  await openSection(page, "Belegfluss");
  await expect(page.getByRole("link", { name: /^Serviceauftrag 15\d{5}$/ })).toBeVisible();
  await page.getByRole("table", { name: "Belegfluss" }).getByRole("link", { name: /^Angebot 30\d{5}/ }).click();
  await expect(page).toHaveURL(/#\/quotes\//);
  expectClean(page);
});

test("Kostenvoranschlag: anlegen, PDF-Vorschau, versenden und als Angebot übernehmen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "vertrieb@nordlicht.example");
  await page.goto("/#/quotes");
  await headerAction(page, "Kostenvoranschlag anlegen");
  const form = dialog(page, "Kostenvoranschlag anlegen"), title = unique("Umzug");
  await expect(form.getByRole("combobox", { name: "Art" })).toContainText("Kostenvoranschlag");
  await partner(page, form, "Kanzlei Voss");
  await fill(form, "Betreff", title);
  await press(form, "Anlegen");
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText(/^23\d{5}/).filter({ visible: true }).first()).toBeVisible();
  // Ein Kostenvoranschlag nimmt nur angelegte Artikel
  await expect(page.getByRole("button", { name: "Freie Position", exact: true })).toHaveCount(0);
  await enterArticle(page, "412006");
  await press(page, "Positionen speichern");
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  const [preview] = await Promise.all([page.waitForEvent("popup"), headerAction(page, "PDF-Vorschau")]);
  await preview.close();
  await headerAction(page, "Versenden");
  const send = dialog(page, "Versenden"), byMail = send.getByRole("checkbox");
  if (await byMail.isChecked()) await byMail.click();
  await press(send, "Versenden");
  await page.locator("[id$='-expandBtn']").filter({ visible: true }).click({ timeout: 2_000 }).catch(() => undefined); // Der Kopf ist nach dem Erfassen eingeklappt
  await expect(page.getByText("Der Kostenvoranschlag wartet auf die Antwort des Kunden.")).toBeVisible();
  await accessible(page);
  await headerAction(page, "Als Angebot übernehmen");
  await press(page.getByRole("alertdialog").or(mask(page)).filter({ hasText: "Die Preise gelten darin als fest" }), "Als Angebot übernehmen");
  await expect(page.getByText(/^30\d{5}/).filter({ visible: true }).first()).toBeVisible();
  await openSection(page, "Belegfluss");
  await expect(page.getByRole("link", { name: /^Kostenvoranschlag 23\d{5}/ })).toBeVisible();
  expectClean(page);
});

test("Neue Fassung löst die versendete ab, ungespeicherte Positionen bleiben erhalten", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "vertrieb@nordlicht.example");
  await createQuote(page, unique("Fassungen"));
  await press(page, "Freie Position");
  const free = linePage(page, "Freie Position");
  await fill(free, "Position", "Konzept");
  await fill(free, "Menge", "2");
  await fill(free, "Einzelpreis", "300");
  await press(free, "Übernehmen");
  await expect(page.getByText("Positionen nicht gespeichert")).toBeVisible();
  await page.goto("/#/leads");
  await expect(heading(page, "Leads")).toBeVisible();
  await page.goBack();
  await expect(page.getByText("Ihre nicht gespeicherten Änderungen wurden wiederhergestellt.")).toBeVisible();
  await press(page, "Positionen speichern");
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  await headerAction(page, "Versenden");
  const send = dialog(page, "Versenden");
  if (await send.getByRole("checkbox").isChecked()) await send.getByRole("checkbox").click();
  await press(send, "Versenden");
  await headerAction(page, "Neue Fassung");
  await press(page.getByRole("alertdialog"), "Neue Fassung");
  await expect(page.getByText(/^30\d{5}-F2$/).filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Positionen: kompakte Zeilen, Details mit Blättern und fortlaufendes Erfassen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await createQuote(page, unique("Erfassung"));
  await press(page, "Freie Position");
  const free = linePage(page, "Freie Position");
  await ready(free);
  await press(free, "Übernehmen");
  await expect(free.getByRole("textbox", { name: /^Position/ })).toHaveAttribute("aria-invalid", "true");
  for (const [name, price] of [["Verkabelung", "300"], ["Abnahme", "80"]]) {
    await fill(free, "Position", name);
    await fill(free, "Einzelpreis", price);
    await press(free, name === "Abnahme" ? "Übernehmen" : "Übernehmen und weitere");
    if (name !== "Abnahme") await expect(free.getByRole("textbox", { name: /^Position/ })).toHaveValue("");
  }
  await expect(free).toBeHidden();

  // Die Zeile öffnet die Details, Blättern übernimmt die Eingabe
  await page.locator("[id$='--lines']").getByText("Verkabelung", { exact: true }).click();
  const first = linePage(page, "Verkabelung");
  await expect(first.getByText("Position 1 von 2")).toBeVisible();
  await fill(first, "Kosten je Einheit", "200");
  await fill(first, "Menge", "2");
  await first.getByRole("textbox", { name: /^Menge/ }).press("Tab");
  await expect(first.getByText("600,00 €")).toBeVisible();
  await expect(first.getByText("200,00 € · 33,3 %")).toBeVisible();
  await accessible(page);
  await press(first, "Nächste Position");
  const second = linePage(page, "Abnahme");
  await expect(second.getByText("Position 2 von 2")).toBeVisible();
  await expect(second.getByRole("button", { name: "Nächste Position" })).toBeDisabled();
  // Abbrechen verwirft nur die offene Position
  await fill(second, "Menge", "9");
  await press(second, "Abbrechen");
  const amounts = page.locator("[id$='--lines']").getByRole("textbox", { name: "Menge" });
  await expect(amounts.nth(0)).toHaveValue("2");
  await expect(amounts.nth(1)).toHaveValue("1");
  await press(page, "Positionen speichern");
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  await expect(page.getByText("809,20 €").filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Lead umwandeln, Chance auf dem Board verschieben und verlieren", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "vertrieb@nordlicht.example");
  const company = unique("Atelier");
  await page.goto("/#/leads");
  await press(page, "Lead anlegen");
  const form = dialog(page, "Lead anlegen");
  await fill(form, "Firma", company);
  await fill(form, "Nachname", "Berger");
  await fill(form, "Bedarf", `Telefonanlage ${company}`);
  await press(form, "Anlegen");
  await expect(heading(page, company)).toBeVisible();
  await headerAction(page, "Umwandeln");
  await press(dialog(page, "Umwandeln"), "Umwandeln");
  const title = `Telefonanlage ${company}`;
  await expect(heading(page, title)).toBeVisible();
  await expect(page).toHaveURL(/#\/opportunities\//);

  await page.goto("/#/pipeline");
  const column = (name: string) => page.locator(".nxBoardColumn").filter({ has: page.getByRole("heading", { name: new RegExp(`^${name} \\(`) }) });
  await expect(column("Neu").getByRole("link", { name: title })).toBeVisible();
  await accessible(page);
  // Menü als gleichwertiger Weg zum Ziehen
  await page.getByRole("button", { name: `Phase ändern: ${title}` }).click();
  await page.getByRole("menuitem", { name: "Qualifiziert" }).click();
  await expect(column("Qualifiziert").getByRole("link", { name: title })).toBeVisible();
  await column("Qualifiziert").getByRole("listitem").filter({ hasText: title }).dragTo(column("Angebot"));
  await expect(column("Angebot").getByRole("link", { name: title })).toBeVisible();
  // Verlieren verlangt einen Grund
  await page.getByRole("button", { name: `Phase ändern: ${title}` }).click();
  await page.getByRole("menuitem", { name: "Verloren" }).click();
  const lost = dialog(page, /^Verloren/);
  await lost.getByRole("combobox", { name: /^Verlustgrund/ }).click({ force: true });
  await page.getByRole("option", { name: "Preis", exact: true }).click();
  await press(lost, "Als verloren kennzeichnen");
  await expect(lost).toBeHidden();
  await expect(page.getByRole("link", { name: title })).toHaveCount(0);
  expectClean(page);
});

test("Wiedervorlage anlegen und mit Ergebnis erledigen", async ({ page }) => {
  await login(page, "vertrieb@nordlicht.example");
  const subject = unique("Rückruf");
  await page.goto("/#/sales-activities");
  await press(page, "Aktivität anlegen");
  const form = dialog(page, "Aktivität anlegen");
  await partner(page, form, "Lindental");
  await fill(form, "Betreff", subject);
  await fill(form, "Fällig am", "Mi., 06.01.2027 10:00");
  await press(form, "Anlegen");
  await expect(form).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: subject });
  await press(row, "Erledigen");
  const done = dialog(page, /^Erledigen/);
  await fill(done, "Ergebnis", "Termin vereinbart");
  await press(done, "Erledigen");
  await expect(row).toHaveCount(0);
  await expect(page).toHaveURL(/#\/sales-activities/);
  expectClean(page);
});

test("Artikel mit Sonderpreis: die Preisfindung ist nachvollziehbar", async ({ page }) => {
  test.setTimeout(60_000);
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Prüfpaket");
  await page.goto("/#/products");
  await press(page, "Artikel anlegen");
  const form = dialog(page, "Artikel anlegen");
  await fill(form, "Artikel", name);
  await fill(form, "Verkaufspreis", "1.200,50");
  await press(form, "Anlegen");
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText("1.200,50 €").filter({ visible: true }).first()).toBeVisible();
  await openSection(page, "Preise");
  await press(page, "Preis hinzufügen");
  const price = dialog(page, "Preis hinzufügen");
  await fill(price, "Einzelpreis", "999");
  await fill(price, "Ab Menge", "5");
  await press(price, "Sichern");
  await expect(price).toBeHidden();
  await accessible(page);
  // Unter der Staffel gilt der Artikelpreis
  await expect(page.getByRole("row").filter({ hasText: "Artikelpreis" }).filter({ hasText: "Verwendet" })).toBeVisible();
  expectClean(page);
});

test("Artikel-Import prüft zuerst und übernimmt erst nach Bestätigung", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Importartikel");
  await page.goto("/#/products");
  await press(page, "Importieren");
  const form = dialog(page, "Artikel importieren");
  await form.locator("input[type=file]").setInputFiles({ name: "artikel.csv", mimeType: "text/csv", buffer: Buffer.from(`Name;Verkaufspreis\n${name};19,90\n`) });
  await expect(form.getByText("1 Zeilen: 1 neu, 0 geändert, 0 unverändert, 0 zusammengeführt, 0 fehlerhaft")).toBeVisible();
  await form.getByRole("button", { name: /1/ }).click();
  await expect(form).toBeHidden();
  await page.getByRole("searchbox").filter({ visible: true }).last().fill(name);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("row").filter({ hasText: name })).toBeVisible();
  expectClean(page);
});

test("Preisliste einlesen: Warengruppen, Lieferant und Anfangsbestand; der Artikel ist über die Herstellernummer da", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const key = unique("x").replace(/[^a-z0-9]/gi, "").slice(-8), name = `Listentoner ${key}`, head = "Warengruppe;Untergruppe;Artikelbezeichnung;Hersteller / Marke;Herstellerteilenummer (MPN);Einheit;Anfangsbestand (VE);Onlineshop;EK netto;VK netto";
  await page.goto("/#/products");
  await press(page, "Importieren");
  const form = dialog(page, "Artikel importieren");
  await form.locator("input[type=file]").setInputFiles({ name: "liste.csv", mimeType: "text/csv", buffer: Buffer.from(`${head}\nGruppe ${key};Toner;${name};Musterwerk;MW-${key}/A;Stk;4;Shop ${key};10,00;15,00\nGruppe ${key};Papier;Ohne Preis ${key};;;Stk;;;;falsch\n`) });
  await expect(form.getByText("2 Zeilen: 1 neu, 0 geändert, 0 unverändert, 0 zusammengeführt, 1 fehlerhaft")).toBeVisible();
  await expect(form.getByText(`Neue Lieferanten: Shop ${key}`)).toBeVisible(); await expect(form.getByText(`Gruppe ${key} / Toner`)).toBeVisible();
  const run = form.getByRole("button", { name: /Artikel übernehmen|importieren/i }).last();
  await expect(run).toBeDisabled();
  await form.getByRole("checkbox", { name: "Fehlerhafte Zeilen auslassen" }).click();
  await form.getByRole("combobox", { name: "Anfangsbestand buchen auf" }).focus(); await page.keyboard.press("F4"); await page.getByRole("option").nth(1).click();
  await expect(run).toBeEnabled(); await run.click();
  await expect(form).toBeHidden();
  // Ohne Trennzeichen getippt
  await page.getByRole("searchbox").filter({ visible: true }).last().fill(`mw${key}a`);
  await page.keyboard.press("Enter");
  await page.getByRole("row").filter({ hasText: name }).click();
  await expect(page.getByText(`Gruppe ${key} / Toner`).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/#/sales-settings/groups");
  await expect(page.getByRole("row").filter({ hasText: `Gruppe ${key}` })).toBeVisible();
  expectClean(page);
});

test("Materialpflege: Ersatzteil mit Lieferant, Staffelpreis und passendem Gerät; Pauschale mit Stundensatz", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const pick = async (scope: Locator, label: string, option: string) => {
    await scope.getByRole("combobox", { name: label, exact: true }).focus();
    await page.keyboard.press("F4");
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const create = async (name: string, type: string, price: string) => {
    await page.goto("/#/products");
    await press(page, "Artikel anlegen");
    const form = dialog(page, "Artikel anlegen");
    await ready(form);
    await pick(form, "Artikelart", type);
    await fill(form, "Artikel", name);
    await fill(form, "Verkaufspreis", price);
    return form;
  };
  const flat = await create(unique("Pauschale Prüfung"), "Pauschale", "150");
  await expect(flat.getByRole("combobox", { name: "Einheit" })).toHaveText(/pauschal/i);
  await fill(flat, "Zeitbedarf in Minuten", "90");
  await accessible(page);
  await press(flat, "Anlegen");
  await expect(page.getByText("100,00 €").filter({ visible: true }).first()).toBeVisible();

  const name = unique("Lüfter Prüfung"), spare = await create(name, "Ersatzteil", "40");
  await expect(spare.getByRole("checkbox", { name: "Lagerartikel" })).toBeChecked();
  await press(spare, "Anlegen");
  await expect(heading(page, name)).toBeVisible();

  await openSection(page, "Bestand und Lieferanten");
  await press(page, "Lieferant zuordnen");
  const offer = dialog(page, "Lieferant zuordnen");
  await ready(offer);
  await pick(offer, "Lieferant", "Alpen Distribution GmbH");
  await fill(offer, "Einzelpreis", "20");
  await press(offer, "Staffel hinzufügen");
  await offer.getByRole("textbox", { name: "Ab Menge" }).fill("10");
  await offer.getByRole("gridcell").getByRole("textbox", { name: "Einzelpreis" }).fill("17,50");
  await offer.getByRole("checkbox", { name: "Als Einkaufspreis des Artikels übernehmen" }).click();
  await accessible(page);
  await press(offer, "Sichern");
  await expect(offer).toBeHidden();
  const suppliers = page.locator("[id$='--suppliers']");
  await expect(suppliers).toContainText("ab 10: 17,50 €");
  await expect(suppliers).toContainText("Hauptlieferant");
  await expect(page.getByText("50 %", { exact: true }).first()).toBeAttached();

  await openSection(page, "Passende Geräte");
  await press(page, "Geräte und Alternativen bearbeiten");
  const fits = mask(page).last();
  await fits.getByRole("textbox", { name: "Hersteller" }).fill("Testmarke");
  await fits.getByRole("textbox", { name: "Modell" }).fill("T-100");
  await press(fits, "Sichern");
  await expect(fits).toBeHidden();
  await expect(page.locator("[id$='--fits']")).toContainText("T-100");
  await accessible(page);

  // Sammeländerung zeigt den neuen Preis vor dem Sichern
  await page.goto(`/#/products?q=${encodeURIComponent(name)}`);
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("Ersatzteil");
  await expect(row).toContainText("Alpen Distribution GmbH");
  await row.getByRole("checkbox").click();
  await press(page, "Ausgewählte ändern");
  const bulk = dialog(page, "1 Artikel ändern");
  await fill(bulk, "Zuschlag in Prozent", "10");
  await page.keyboard.press("Tab");
  await expect(bulk.getByRole("row").filter({ hasText: name })).toContainText("44,00 €");
  await accessible(page);
  await press(bulk, "Sichern");
  await expect(bulk).toBeHidden();
  await expect(row).toContainText("44,00 €");
  expectClean(page);
});

test("Ohne Vertriebsrechte kein Zugang, ohne interne Rechte keine Kosten", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  expect((await page.request.get("/api/v1/sales/overview")).status()).toBe(403);
  for (const set of ["Opportunities", "SalesDocuments", "SalesItems", "Leads", "Activities"]) expect(((await (await page.request.get(`/odata/v4/${set}`)).json()) as { value: object[] }).value, set).toEqual([]);
  const quotes = await page.request.get("/api/v1/portal/quotes");
  expect(quotes.status()).toBe(200);
  expect(await quotes.text()).not.toMatch(/cost|margin|internal/i);
  expect(problems.get(page)).toEqual([]);
});

test("Alle Vertriebsseiten sind barrierefrei und fehlerfrei", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "vertrieb@nordlicht.example");
  for (const [route, title] of [["leads", "Leads"], ["pipeline?mode=table", "Verkaufschancen"], ["sales-activities", "Wiedervorlagen"], ["quotes", "Angebote und Kostenvoranschläge"], ["sales-orders", "Kundenaufträge"], ["products", "Artikel"], ["sales-settings/prices", "Vertrieb einrichten"], ["sales-settings/stages", "Vertrieb einrichten"]]) {
    await page.goto(`/#/${route}`);
    await expect(heading(page, title)).toBeVisible();
    await accessible(page);
  }
  await page.goto("/#/sales-settings/prices");
  await page.getByText("Rahmenvertrag").click();
  await expect(heading(page, "Rahmenvertrag")).toBeVisible();
  await accessible(page);
  await page.goto("/#/leads?status=all&q=Musikschule");
  await page.getByRole("row").filter({ hasText: "Musikschule Klangraum" }).click();
  await expect(heading(page, "Musikschule Klangraum")).toBeVisible();
  await accessible(page);
  await page.goto("/#/pipeline?mode=table");
  await page.getByRole("row").filter({ hasText: "Umzug in die Cloud" }).click();
  await expect(heading(page, "Umzug in die Cloud")).toBeVisible();
  await accessible(page);
  await page.goto("/#/partners");
  await page.getByRole("row").filter({ hasText: "Bäckerei Lindental GmbH" }).click();
  await openSection(page, "Vertrieb");
  await expect(page.getByRole("heading", { name: "Kommunikationsverlauf" })).toBeVisible();
  await accessible(page);
  expectClean(page);
});
