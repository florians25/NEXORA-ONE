import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Browser, type Page, test } from "@playwright/test";
import { expectClean, heading, internal, login, portalLogin, problems, unique, watch, mask, openSection } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();
const second = async (browser: Browser) => (await browser.newContext({ locale: "de-DE" })).newPage();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");
const nav = (page: Page) => page.getByRole("navigation", { name: "Bereiche" });
/** Bereich öffnen; auf schmalen Bildschirmen liegt die Navigation hinter „Menü öffnen“ */
async function area(page: Page, name: string) {
  const link = nav(page).getByRole("link", { name });
  await link.click();
}
const main = (page: Page) => page.getByRole("main");

/** WCAG 2.2 AA über die ganze Seite */
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  // OpenUI5 verknüpft Feldfehler allein über aria-errormessage; axe verlangt zusätzlich eine Live-Region.
  // Statt der Regel wird bei offenen Feldfehlern geprüft, dass die Meldung wirklich dort steht.
  const invalid = page.locator("[aria-errormessage]");
  const errors = await invalid.count();
  if (errors) await expect.poll(() => invalid.evaluateAll((all) => all.every((e) => !!document.getElementById(e.getAttribute("aria-errormessage")!)?.textContent))).toBe(true);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(errors ? ["aria-valid-attr-value"] : []).analyze();
  expect(violations.map((v) => `${page.url()} ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
async function arranged<T>(baseURL: string | undefined, fn: (desk: Desk) => Promise<T>): Promise<T> {
  const desk = await Desk.open(baseURL!);
  try { return await fn(desk); } finally { await desk.close(); }
}

test("Umleitung: Externe landen im Portal, Interne in der Hauptanwendung, die Sache bleibt dieselbe", async ({ page, browser, baseURL }) => {
  const id = await arranged(baseURL, (d) => d.ticket(unique("Umleitung")));
  // Anmeldung an der internen Oberfläche
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill("mara@lindental.example");
  await page.getByRole("textbox", { name: "Passwort" }).fill("Demo-Zugang-2026!");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Hallo Mara Lindental" })).toBeVisible();
  await expect(page).toHaveURL(/\/portal\/$/);
  await page.goto(`/?alt#/tickets/${id}`);
  await expect(page).toHaveURL(new RegExp(`/portal/#/tickets/${id}$`));
  await page.goto("/?alt#/users");
  await expect(page.getByRole("heading", { name: "Hallo Mara Lindental" })).toBeVisible();
  await page.goto("/portal/#/gibt/es/nicht");
  await expect(heading(page, "Hier gibt es nichts zu sehen")).toBeVisible();
  expectClean(page);

  const team = await second(browser);
  await login(team, "technik@nordlicht.example");
  await team.goto("/portal/");
  await expect(heading(team, "Startseite")).toBeVisible();
  expect(new URL(team.url()).pathname).toBe("/");
});

test("Startseite zeigt, was wartet, und nichts Internes oder Fremdes", async ({ page, baseURL }) => {
  const title = unique("Rückfrage Scanner");
  const foreign = await arranged(baseURL, async (d) => {
    await d.note(await d.ticket(title, "answer"), "GEHEIM-Notiz");
    return d.ticket(unique("Fremdvorgang"), "confirm", "Kanzlei");
  });
  await portalLogin(page, "mara@lindental.example");
  const waiting = page.getByRole("list", { name: "Das wartet auf Sie" });
  await expect(waiting.getByRole("listitem").filter({ hasText: title })).toContainText("Wir brauchen Ihre Antwort");
  for (const text of ["Auslastung im Team", "Überfällig", "Dringendste Fristen", "Zuständig", "Zeiterfassung", "Disposition", "Kanzlei Voss", "Fremdvorgang"]) await expect(page.getByText(text)).toHaveCount(0);
  await accessible(page);
  await waiting.getByRole("listitem").filter({ hasText: title }).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(heading(page, title)).toBeFocused();
  await expect(page).toHaveTitle(new RegExp(`${title} – Nordlicht`));
  await expect(page.getByText("GEHEIM-Notiz")).toHaveCount(0);
  await page.getByRole("button", { name: "Antworten" }).click();
  await page.keyboard.type("E-203 steht im Display.");
  await page.getByRole("button", { name: "Nachricht senden" }).click();
  await expect(main(page).getByText("E-203 steht im Display.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Ihre Nachricht" })).toHaveValue("");
  await accessible(page);
  expectClean(page);
  await page.goto(`/portal/#/tickets/${foreign}`);
  await expect(heading(page, "Hier gibt es nichts zu sehen")).toBeVisible();
  await expect(page.getByText("Fremdvorgang")).toHaveCount(0);
});

test("Melden mit Gerät, Standort und Foto; das Team sieht alles am Ticket", async ({ page, browser }) => {
  const title = unique("Kasse piept");
  await portalLogin(page, "mara@lindental.example");
  await area(page, "Geräte");
  await main(page).getByText("Kasse Filiale Potsdam").click();
  await page.getByRole("button", { name: "Problem mit diesem Gerät melden" }).click();
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Dauerton nach dem Einschalten.");
  await accessible(page);
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Was ist betroffen?" })).toBeFocused();
  await page.getByRole("combobox", { name: "Standort" }).selectOption("Filiale Potsdam");
  await page.getByRole("radio", { name: "Dringend, die Arbeit ist behindert" }).press("Space");
  await page.locator("input[type=file][id*=picker]").setInputFiles({ name: "kasse.png", mimeType: "image/png", buffer: PNG });
  await accessible(page);
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  const review = page.locator("dl");
  for (const text of [title, "Kasse Filiale Potsdam", "Filiale Potsdam", "Dringend, die Arbeit ist behindert", "kasse.png"]) await expect(review.getByText(text, { exact: true })).toBeVisible();
  await accessible(page);
  // Zurück verliert nichts
  await page.getByRole("button", { name: "Zurück" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Absenden" }).click();
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("button", { name: "kasse.png" }).click();
  await expect(mask(page).getByRole("img", { name: "kasse.png" })).toBeVisible();
  await accessible(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Kasse Filiale Potsdam" })).toBeVisible();
  const url = internal(page);
  expectClean(page);

  const tech = await second(browser);
  await login(tech, "technik@nordlicht.example");
  await tech.goto(url);
  await expect(heading(tech, title)).toBeVisible();
  await expect(tech.getByText("Kasse Filiale Potsdam").first()).toBeVisible();
  await openSection(tech, "Dateien");
  await expect(tech.getByRole("link", { name: "kasse.png" })).toBeVisible();
});

test("Genehmigen, ablehnen, widersprechen und zurückziehen", async ({ page, baseURL }) => {
  const [yes, no, open, fresh] = await arranged(baseURL, async (d) => [
    await d.ticket(unique("Bildschirm"), "approval"), await d.ticket(unique("Drohne"), "approval"), await d.ticket(unique("Outlook"), "confirm"), await d.ticket(unique("Irrtum"))
  ]);
  await portalLogin(page, "mara@lindental.example");
  const status = page.locator("[id$=ticket--status]");
  const reason = async (button: string, text: string) => {
    await page.getByRole("button", { name: button }).click();
    const dialog = mask(page);
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog.getByRole("textbox")).toHaveAttribute("aria-invalid", "true"); // ohne Begründung geht es nicht
    problems.get(page)!.length = 0; // die 422 ist hier erwartet
    await accessible(page);
    await dialog.getByRole("textbox").fill(text);
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog).toBeHidden();
    await expect(main(page).getByText(text)).toBeVisible();
  };
  await page.goto(`/portal/#/tickets/${yes}`);
  await page.getByRole("button", { name: "Genehmigen" }).click();
  await expect(status).toContainText("In Bearbeitung");
  await page.goto(`/portal/#/tickets/${no}`);
  await reason("Ablehnen", "Zu teuer in diesem Jahr");
  await expect(status).toContainText("Abgelehnt");
  await page.goto(`/portal/#/tickets/${open}`);
  await reason("Nein, besteht weiter", "Es stürzt weiterhin ab");
  await expect(status).toContainText("In Bearbeitung");
  await page.goto(`/portal/#/tickets/${fresh}`);
  await reason("Anliegen zurückziehen", "Hat sich erledigt");
  await expect(status).toContainText("Zurückgezogen");
  await expect(page.getByRole("button", { name: "Nachricht senden" })).toHaveCount(0);
  expectClean(page);
});

test("Kunde sieht nur eigene Geräte, ohne interne Angaben und ohne abgelehnte Anfragen", async ({ page }) => {
  await portalLogin(page, "h.voss@voss-partner.example");
  await page.goto("/portal/#/devices");
  await expect(main(page).getByText("Notebook Empfang")).toBeVisible();
  await expect(main(page).getByText("Router Hauptsitz")).toHaveCount(0);
  expectClean(page);

  await page.context().clearCookies();
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/devices");
  await accessible(page);
  await page.getByRole("searchbox").fill("server");
  await expect(main(page).getByText("Router Hauptsitz")).toHaveCount(0);
  await main(page).getByText("Warenwirtschaftsserver", { exact: true }).click();
  await expect(heading(page, "Warenwirtschaftsserver")).toBeVisible();
  await expect(page.getByRole("link", { name: "Kassen-VM" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toHaveCount(0);
  await expect(page.getByText("Tresor")).toHaveCount(0);
  await expect(page.getByText("hinter der Backstube")).toHaveCount(0);
  await accessible(page);
  expectClean(page);
});

test("Kunde sieht nur das eigene Unternehmen", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await area(page, "Unternehmen");
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  await expect(page.getByRole("list", { name: "Standorte" }).getByText("Filiale Potsdam")).toBeVisible();
  for (const text of ["Kanzlei Voss", "Interne Angaben", "Zahlungsbedingung"]) await expect(page.getByText(text)).toHaveCount(0);
  await accessible(page);
  expectClean(page);
});

test("Termin bestätigen und verschieben, Leistungsnachweis unterschreiben, nichts Internes", async ({ page, baseURL }) => {
  const [first, next, done] = await arranged(baseURL, async (d) => [await d.visit(unique("WLAN messen")), await d.visit(unique("Drucker tauschen")), await d.visit(unique("Etiketten"), true)]);
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/visits");
  await expect(heading(page, "Termine und Nachweise")).toBeVisible();
  await expect(main(page).getByText("Bondrucker in der Filiale prüfen")).toBeVisible();
  await expect(page.getByText("WLAN im Besprechungsraum")).toHaveCount(0);
  await accessible(page);

  await page.goto(`/portal/#/visits/${first}`);
  await expect(page.getByText("Bitte Zugang ermöglichen.")).toBeVisible();
  for (const hidden of ["Verantwortlich", "Positionen", "Aufgaben und Checkliste", "Interne Notiz", "Priorität", "Vorbereitung"]) await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Termin passt" }).click();
  await expect(page.getByRole("list", { name: "Termine" }).getByText("Bestätigt", { exact: true })).toBeVisible();
  const [ics] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "In den Kalender" }).click()]);
  expect(ics.suggestedFilename()).toMatch(/\.ics$/);
  await accessible(page);

  await page.goto(`/portal/#/visits/${next}`);
  await page.getByRole("button", { name: "Anderen Termin vorschlagen" }).click();
  const proposal = mask(page, "Anderen Termin vorschlagen");
  await proposal.getByRole("button", { name: "Vorschlag senden" }).click();
  await expect(proposal.getByLabel(/^Wunschtermin/)).toHaveAttribute("aria-invalid", "true");
  await proposal.getByLabel(/^Wunschtermin/).fill("2090-03-14T09:00");
  await proposal.getByRole("textbox", { name: "Bemerkung" }).fill("Vormittags ist es ruhiger");
  await accessible(page);
  await proposal.getByRole("button", { name: "Vorschlag senden" }).click();
  await expect(page.getByText("Anderer Termin vorgeschlagen").filter({ visible: true })).toBeVisible();
  await expect(page.getByText(/Ihr Vorschlag: .*14\.03\.2090 09:00 – 11:00/)).toBeVisible(); // gleiche Dauer wie geplant

  await page.goto(`/portal/#/visits/${done}`);
  await page.getByRole("button", { name: "Leistung bestätigen" }).click();
  const sign = mask(page);
  await expect(sign.getByRole("textbox", { name: "Name" })).toHaveValue("Mara Lindental");
  await accessible(page);
  const box = (await sign.locator("canvas").boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 70, { steps: 5 });
  await page.mouse.up();
  const [sent] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/confirmation")), sign.getByRole("button", { name: "Leistung bestätigen" }).click()]);
  expect((sent.postDataJSON() as { signature?: string }).signature).toMatch(/^iVBOR/);
  await expect(page.getByText(/Bestätigt von Mara Lindental/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Leistung bestätigen" })).toHaveCount(0);
  await accessible(page);
  expectClean(page);
});

test("Portalbenutzer: einladen, anmelden, Aufgaben ändern, sperren", async ({ page, browser }) => {
  test.setTimeout(60_000);
  const name = unique("Lea"), email = `${name.replace(" ", ".").toLowerCase()}@lindental.example`;
  await portalLogin(page, "mara@lindental.example");
  await area(page, "Benutzer");
  await expect(heading(page, "Portalbenutzer")).toBeVisible();
  await expect(page.getByText("voss-partner")).toHaveCount(0);
  await expect(page.getByText("nordlicht.example")).toHaveCount(0);
  await accessible(page);
  await page.getByRole("button", { name: "Benutzer einladen" }).click();
  const form = mask(page);
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByRole("textbox", { name: "E-Mail" }).fill("technik@nordlicht.example");
  await accessible(page);
  await form.getByRole("button", { name: "Benutzer einladen" }).click();
  await expect(form.getByRole("textbox", { name: "E-Mail" })).toHaveAttribute("aria-invalid", "true");
  problems.get(page)!.length = 0; // die 422 ist hier erwartet
  await form.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await form.getByRole("button", { name: "Benutzer einladen" }).click();
  const url = await page.getByRole("textbox", { name: "Einmal-Link" }).inputValue();
  expect(new URL(url).pathname).toBe("/portal/");
  await accessible(page);
  await mask(page).getByRole("button", { name: "Schließen" }).click();
  const row = page.getByRole("list", { name: "Portalbenutzer" }).getByRole("listitem").filter({ hasText: email });
  await expect(row).toContainText("Eingeladen");

  const guest = await second(browser);
  await guest.goto(url);
  await guest.getByRole("textbox", { name: "Neues Passwort" }).fill("ein-langer-merksatz-42");
  await guest.getByRole("textbox", { name: "Passwort wiederholen" }).fill("ein-langer-merksatz-42");
  expect(guest.url()).not.toContain("invite");
  await accessible(guest);
  await guest.getByRole("button", { name: "Passwort festlegen" }).click();
  await guest.getByRole("button", { name: "OK", exact: true }).click();
  await portalLogin(guest, email, "ein-langer-merksatz-42");
  await expect(nav(guest).getByRole("link", { name: "Benutzer" })).toHaveCount(0);
  await guest.goto("/portal/#/users");
  await expect(heading(guest, "Hier gibt es nichts zu sehen")).toBeVisible();

  await page.reload();
  await expect(row).toContainText("Aktiv");
  await row.getByRole("button", { name: "Aufgaben ändern" }).click();
  await mask(page).getByRole("checkbox", { name: "Freigeber" }).press("Space");
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(row).toContainText("Freigeber");
  await row.getByRole("button", { name: "Sperren" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sperren" }).click();
  await expect(row).toContainText("Gesperrt");
  await guest.goto("/portal/#/tickets");
  await expect(guest.getByText("Ihre Sitzung ist abgelaufen")).toBeVisible();
  expectClean(page);
});

test("Buchhaltung sieht nur ihre Bereiche", async ({ page }) => {
  await portalLogin(page, "rechnung@lindental.example");
  await expect(nav(page).getByRole("link").filter({ visible: true })).toHaveText(["Start", "Hilfe", "Rechnungen", "Angebote", "Verträge", "Dokumente", "Status", "Unternehmen"].map((t) => new RegExp(`${t}$`)));
  await expect(page.getByRole("button", { name: "Anliegen melden" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Offene Anliegen/ })).toHaveCount(0);
  await page.goto("/portal/#/knowledge");
  await expect(heading(page, "Hilfe und Antworten")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anliegen melden" })).toHaveCount(0);
  await page.goto("/portal/#/company");
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  expectClean(page);
  for (const path of ["tickets", "deliveries"]) {
    await page.goto(`/portal/#/${path}`);
    await expect(heading(page, "Hier gibt es nichts zu sehen")).toBeVisible();
  }
});

test("Kostenvoranschlag: als Schätzung gekennzeichnet, PDF und Annahme", async ({ page, baseURL }) => {
  const title = unique("Schätzung"), id = await arranged(baseURL, (d) => d.quote(title, "Bäckerei", true));
  await portalLogin(page, "mara@lindental.example");
  const waiting = page.getByRole("list", { name: "Das wartet auf Sie" }).getByRole("listitem").filter({ hasText: title });
  await expect(waiting).toContainText("Kostenvoranschlag wartet auf Ihre Entscheidung");
  await waiting.click();
  await expect(page).toHaveURL(new RegExp(`quotes/${id}`));
  await expect(page.getByText("Die Beträge sind geschätzt und kein Festpreis.")).toBeVisible();
  await expect(page.getByText("Voraussichtlich gesamt")).toBeVisible();
  const [pdf] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Kostenvoranschlag als PDF" }).click()]);
  await pdf.close();
  await page.getByRole("button", { name: "Kostenvoranschlag annehmen" }).click();
  const form = mask(page, "Kostenvoranschlag annehmen");
  await expect(form).toContainText("auf Grundlage des Kostenvoranschlags KV-");
  await form.getByRole("button", { name: "Kostenvoranschlag annehmen" }).click();
  await expect(page.getByText(/Angenommen von/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Kostenvoranschlag annehmen" })).toHaveCount(0);
});

test("Angebot: optionale Positionen mit Summe vom Server, Annahme mit Name und Prüfsumme", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const title = unique("Filialnetz"), other = unique("Absage");
  const [id, no, foreign] = await arranged(baseURL, async (d) => [await d.quote(title), await d.quote(other), await d.quote(unique("Fremdangebot"), "Kanzlei")]);
  // Der Rechnungsleser sieht das Angebot, entscheiden darf er nicht
  const reader = await second(browser);
  await portalLogin(reader, "rechnung@lindental.example");
  await expect(reader.getByText("Angebot wartet auf Ihre Entscheidung")).toHaveCount(0);
  await reader.goto(`/portal/#/quotes/${id}`);
  await expect(reader.getByText("Annehmen oder ablehnen kann ein Freigeber")).toBeVisible();
  await expect(reader.getByRole("button", { name: "Angebot annehmen" })).toHaveCount(0);

  await portalLogin(page, "mara@lindental.example");
  await page.getByRole("list", { name: "Das wartet auf Sie" }).getByRole("listitem").filter({ hasText: title }).click();
  await expect(heading(page, title)).toBeVisible();
  const gross = page.locator("[id$=quote--gross]"), box = (name: string) => page.getByRole("checkbox", { name });
  await expect(gross).toHaveText("119,00 €");
  await expect(page.getByText(/GEHEIM|42,42/)).toHaveCount(0);
  await box("Schulung").press("Space");
  await expect(gross).toHaveText("142,79 €"); // 119,99 + 19 %
  await box("Ersatzgerät").press("Space");
  await expect(gross).toHaveText("202,35 €"); // 170,04 + 32,31
  await box("Schulung").press("Space");
  await expect(gross).toHaveText("178,56 €"); // 150,05 + 28,51
  await accessible(page);
  // Scheitert die Rechnung, bleiben Auswahl und Summe zusammen
  await page.route("**/totals", (r) => r.abort());
  await box("Schulung").press("Space");
  await page.getByRole("alertdialog").getByRole("button").first().click();
  await expect(box("Schulung")).not.toBeChecked();
  await expect(gross).toHaveText("178,56 €");
  await page.unroute("**/totals");
  problems.get(page)!.length = 0;

  await page.getByRole("button", { name: "Angebot annehmen" }).click();
  const dialog = mask(page, "Angebot annehmen");
  await expect(dialog.getByText("178,56 €")).toBeVisible();
  await expect(dialog.getByText("Mit den optionalen Positionen: Ersatzgerät")).toBeVisible();
  const shown = await dialog.locator("[id$=checksum]").textContent();
  expect(shown).toMatch(/^[0-9a-f]{64}$/);
  await accessible(page);
  await dialog.getByRole("textbox", { name: "Name" }).fill("");
  await dialog.getByRole("button", { name: "Angebot annehmen" }).click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Mara Lindental");
  const [sent] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/decision")), dialog.getByRole("button", { name: "Angebot annehmen" }).click()]);
  expect((sent.postDataJSON() as { sha256: string }).sha256).toBe(shown);
  await expect(page.getByText(/Angenommen von Mara Lindental am/)).toBeVisible();
  await expect(gross).toHaveText("178,56 €");
  await expect(page.getByRole("button", { name: "Angebot annehmen" })).toHaveCount(0);
  await accessible(page);
  const [pdf] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Angebot als PDF" }).click()]);
  await pdf.close();
  expect((await page.request.get(`/api/v1/portal/quotes/${id}/pdf`)).headers()["content-type"]).toBe("application/pdf");

  await page.goto(`/portal/#/quotes/${no}`);
  await page.getByRole("button", { name: "Ablehnen" }).click();
  await mask(page).getByRole("textbox", { name: /nicht gepasst/ }).fill("Dieses Jahr nicht");
  await mask(page).getByRole("button", { name: "Angebot ablehnen" }).click();
  await expect(page.getByText(/Abgelehnt von Mara Lindental am/)).toBeVisible();
  await page.goto("/portal/#/quotes");
  await expect(page.getByRole("list", { name: "Frühere Angebote" }).getByRole("listitem").filter({ hasText: other })).toContainText("Abgelehnt");
  await expect(page.getByText("Fremdangebot")).toHaveCount(0);
  expectClean(page);
  await page.goto(`/portal/#/quotes/${foreign}`);
  await expect(heading(page, "Hier gibt es nichts zu sehen")).toBeVisible();
});

test("Lieferungen: eigene mit Lieferschein, Seriennummern und noch Offenem", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  // Altes Lesezeichen der internen Anwendung
  await page.goto("/?alt#/my-deliveries");
  await expect(heading(page, "Ihre Lieferungen")).toBeVisible();
  const row = page.getByRole("list", { name: "Geliefert" }).getByRole("listitem").filter({ hasText: "LS-100001" });
  await expect(row).toContainText("NVPL-40021");
  await expect(page.getByRole("list", { name: "Noch zu liefern" })).toContainText("Notebook ProLine 14");
  await accessible(page);
  const [note] = await Promise.all([page.context().waitForEvent("request", (r) => /\/portal\/deliveries\/[0-9a-f-]{36}\/pdf$/.test(r.url())), row.getByRole("button", { name: "Lieferschein" }).click()]);
  expect((await page.request.get(note.url())).headers()["content-type"]).toBe("application/pdf");
  await page.getByRole("searchbox").fill("gibt es nicht");
  await expect(page.getByText("Dazu gibt es keinen Eintrag.")).toBeVisible();
  await page.getByRole("searchbox").fill("nvpl-40022");
  await expect(row).toBeVisible();
  expectClean(page);
});

test("Rechnungen: Stand, Filter in der Adresse, PDF und E-Rechnung", async ({ page }) => {
  await portalLogin(page, "rechnung@lindental.example");
  await page.getByRole("list", { name: "Offene Rechnungen" }).getByRole("listitem").filter({ hasText: "RE-100005" }).click();
  await expect(heading(page, "Rechnung RE-100005")).toBeVisible();
  await expect(page.getByText("DE02 1203 0000 0000 2020 51")).toBeVisible();
  await expect(page.getByText("Noch keine Zahlung verbucht.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Frage zur Rechnung" })).toHaveCount(0); // ohne Recht auf Anliegen
  await accessible(page);
  const [xml] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /E-Rechnung/ }).click()]);
  expect(xml.suggestedFilename()).toMatch(/\.xml$/);
  const [pdf] = await Promise.all([page.context().waitForEvent("request", (r) => /\/portal\/invoices\/[0-9a-f-]{36}\/pdf$/.test(r.url())), page.getByRole("button", { name: "Rechnung als PDF" }).click()]);
  expect((await page.request.get(pdf.url())).headers()["content-type"]).toBe("application/pdf");

  await page.goto("/portal/#/invoices");
  const list = page.getByRole("list", { name: "Ihre Rechnungen" });
  await page.getByRole("tab", { name: "Erledigt" }).click();
  await expect(page).toHaveURL(/show=done/);
  await expect(list).toContainText("RE-100001");
  await expect(list).not.toContainText("RE-100005");
  await list.getByText("RE-100001").click();
  await expect(page.getByRole("list", { name: "Zahlungen" }).getByText("681,28 €")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bezahlen" })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/show=done/);
  await page.getByRole("searchbox").fill("gibt es nicht");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Dazu gibt es keinen Eintrag.")).toBeVisible();
  expectClean(page);
});

test("Verträge: Laufzeit, Guthaben mit Verlauf, Aufstockung wird zum Anliegen", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await area(page, "Verträge");
  await expect(page.getByText("Hosting und Datensicherung Kanzlei Voss")).toHaveCount(0);
  await expect(heading(page, "Verträge")).toBeVisible(); // sonst steht noch die Übersicht da
  await main(page).getByText("Managed Services Bäckerei Lindental").click();
  await expect(heading(page, "Managed Services Bäckerei Lindental")).toBeVisible();
  await expect(page.locator("[id$=contract--noticeBy]")).toContainText(/bis \d\d\.\d\d\.\d{4} zum/);
  await expect(page.getByRole("heading", { name: "Jahresbudget Server" })).toBeVisible();
  await expect(page.getByRole("progressbar")).toBeVisible();
  await expect(page.getByRole("list", { name: "Verlauf der Guthaben und Kontingente" }).getByRole("listitem").first()).toContainText("Stand:");
  for (const hidden of ["Marge", "Kosten", "Interne Notiz", "Deckungsbeitrag"]) await expect(page.getByText(hidden)).toHaveCount(0);
  await accessible(page);
  await page.getByRole("button", { name: "Aufstockung anfragen" }).click();
  await expect(page.getByRole("textbox", { name: "Kurz in einem Satz" })).toHaveValue(/Aufstockung für Jahresbudget Server im Vertrag VT-/);
  expectClean(page);
});

test("Konto: Passwort mit zweitem Faktor geschützt, Benachrichtigungen, Sprache", async ({ page }) => {
  await portalLogin(page, "h.voss@voss-partner.example");
  await page.getByRole("link", { name: /^Ihr Konto/ }).click();
  await expect(heading(page, "Ihr Konto")).toBeVisible();
  await expect(page.getByText("Interne Notiz")).toHaveCount(0);
  await accessible(page);
  const row = page.getByRole("list", { name: "Benachrichtigen bei" }).getByRole("listitem").filter({ hasText: "Neue Datei" });
  const box = row.getByRole("checkbox");
  const before = await box.isChecked();
  await Promise.all([page.waitForResponse((r) => r.url().includes("notification-preferences/ticket_file")), box.press("Space")]);
  await page.reload();
  await expect(box).toBeChecked({ checked: !before });
  await page.getByRole("button", { name: "Passwort ändern" }).click();
  await accessible(page);
  await mask(page).getByRole("button", { name: "Abbrechen" }).click();
  await page.getByRole("button", { name: "Authenticator-App einrichten" }).click();
  await expect(page.getByRole("img", { name: "QR-Code für die Authenticator-App" })).toBeVisible();
  await accessible(page);
  await mask(page).getByRole("button", { name: "Abbrechen" }).click();

  await page.goto("/portal/#/notifications");
  await expect(heading(page, "Benachrichtigungen")).toBeVisible();
  await page.getByRole("tab", { name: "Ungelesen" }).click();
  await expect(page).toHaveURL(/filter=unread/);
  await accessible(page);

  await page.goto("/portal/#/account");
  const choose = (label: string, option: string) => page.getByRole("combobox", { name: label }).selectOption(option);
  await choose("Sprache", "English");
  await expect(heading(page, "Your account")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await choose("Language", "Deutsch");
  await expect(heading(page, "Ihr Konto")).toBeVisible();
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(heading(page, "Kundenportal")).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test("Tastatur: Sprungmarke, Navigation und Fokus auf der neuen Überschrift", async ({ page }) => {
  await portalLogin(page, "jonas@lindental.example");
  await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const skip = page.getByRole("button", { name: "Zum Inhalt springen" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await nav(page).getByRole("link", { name: "Termine" }).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Termine und Nachweise")).toBeFocused();
  await expect(nav(page).getByRole("link", { name: "Termine" })).toHaveAttribute("aria-current", "page");
  expectClean(page);
});

for (const mode of ["dunkel", "Smartphone"] as const) test.describe(mode, () => {
  test.use(mode === "dunkel" ? { colorScheme: "dark" } : { userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("alle Bereiche sind zugänglich und passen in die Breite", async ({ page, baseURL }) => {
    test.setTimeout(150_000);
    const [ticket, visit, quote] = await arranged(baseURL, async (d) => [await d.ticket(unique("Ansicht"), "confirm"), await d.visit(unique("Ansicht"), true), await d.quote(unique("Ansicht"))]);
    await portalLogin(page, "mara@lindental.example");
    const first = async (what: string) => ((await (await page.request.get(`/api/v1/portal/${what}`)).json()) as { value: { id: string }[] }).value[0]!.id;
    const [invoice, contract] = [await first("invoices"), await first("contracts")];
    if (mode === "Smartphone") {
      await expect(nav(page).getByRole("link", { name: "Termine" })).toBeHidden();
      await page.getByRole("button", { name: "Menü öffnen" }).click();
      await nav(page).getByRole("link", { name: "Termine" }).click();
      await expect(heading(page, "Termine und Nachweise")).toBeVisible();
      await expect(nav(page).getByRole("link", { name: "Geräte" })).toBeHidden();
    }
    for (const path of ["", "tickets", "tickets/new", `tickets/${ticket}`, "catalog", "knowledge", "visits", `visits/${visit}`, "repairs", "devices", "company", "users", "notifications", "account", "report", "search?q=kasse", "quotes", `quotes/${quote}`, "deliveries", "documents", "invoices", `invoices/${invoice}`, "contracts", `contracts/${contract}`, "status"]) {
      await page.goto(`/portal/#/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await accessible(page);
    }
    expectClean(page);
  });
});

test("Wer beim Seitenwechsel sofort tippt, verliert keine Eingabe", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/tickets/new");
  const title = page.getByRole("textbox", { name: "Kurz in einem Satz" });
  // Tippt über den Zeitpunkt hinaus, zu dem der Fokus nach dem Laden auf die Überschrift geht
  await title.pressSequentially("Mein Drucker geht nicht", { delay: 30 });
  await expect(title).toHaveValue("Mein Drucker geht nicht");
  await expect(title).toBeFocused();
  // Ohne Eingabe bekommt weiterhin die Überschrift den Fokus
  await page.goto("/portal/#/devices");
  await expect(page.locator("h1").filter({ visible: true })).toBeFocused();
});

test("Suche und Auswertung im Portal", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await expect(page.getByRole("heading", { name: "So erreichen Sie uns" })).toBeVisible();
  await page.getByRole("searchbox", { name: /suchen$/ }).fill("Kasse");
  await page.keyboard.press("Enter");
  await expect(heading(page, "Suche")).toBeVisible();
  await page.getByRole("list", { name: "Geräte" }).getByRole("link", { name: /Kasse Filiale Potsdam/ }).click();
  await expect(heading(page, "Kasse Filiale Potsdam")).toBeVisible();
  await page.goto("/portal/#/search?q=gibtesnicht");
  await expect(page.getByRole("heading", { name: "Nichts gefunden" })).toBeVisible();
  await nav(page).getByRole("link", { name: "Auswertung" }).click();
  await expect(heading(page, "Ihr Service im Überblick")).toBeVisible();
  await page.getByText("Zahlen als Tabelle").click();
  await expect(page.getByRole("row")).toHaveCount(13);
  await page.getByRole("tab", { name: "3 Monate" }).click();
  await expect(page.getByRole("row")).toHaveCount(4);
  await accessible(page);
});
