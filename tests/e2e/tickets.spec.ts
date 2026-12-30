import { expect, test, type Browser } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { expectClean, heading, internal, login, portalLogin, unique, watch, mask, choose, openSection, popinRules } from "./helpers.ts";

watch();
const second = async (browser: Browser) => (await browser.newContext({ locale: "de-DE" })).newPage();

test("Portal bis Lösung: Kunde meldet, Technik antwortet und löst, Kunde bestätigt", async ({ page, browser }) => {
  const title = unique("Kasse startet nicht");
  await portalLogin(page, "mara@lindental.example");
  await page.getByRole("button", { name: "Anliegen melden" }).click();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Kurz in einem Satz" })).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Seit dem Update bleibt der Bildschirm schwarz.");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByText("Zuständig")).toHaveCount(0);
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Absenden" }).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText("Nächste Frist")).toHaveCount(0);
  const url = internal(page);

  const tech = await second(browser);
  await login(tech, "technik@nordlicht.example");
  await tech.goto(url);
  await tech.getByRole("button", { name: "Bearbeitung starten" }).click();
  await expect(tech.getByRole("button", { name: "Warten", exact: true })).toBeVisible();
  await openSection(tech, "Verlauf");
  await tech.getByRole("option", { name: "Interne Notiz" }).click();
  await tech.getByRole("textbox", { name: "Interne Notiz" }).fill("Grafiktreiber verdächtig");
  await tech.getByRole("button", { name: "Notiz speichern" }).click();
  await expect(tech.getByText("Grafiktreiber verdächtig")).toBeVisible();
  await tech.getByRole("option", { name: "Antwort an Kunden" }).click();
  await tech.getByRole("textbox", { name: "Nachricht" }).fill("Wir schalten uns auf.");
  await tech.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(tech.getByText("Wir schalten uns auf.")).toBeVisible();
  await tech.getByRole("button", { name: "Lösen", exact: true }).click();
  await mask(tech).getByRole("textbox", { name: "Lösung" }).fill("Treiber zurückgesetzt");
  await mask(tech).getByRole("button", { name: "Lösen" }).click();
  await expect(tech.getByText("Eingehalten").first()).toBeAttached();

  await page.reload();
  await expect(page.getByText("Wir schalten uns auf.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ist das Problem gelöst?" })).toBeVisible();
  await expect(page.getByText("Treiber zurückgesetzt", { exact: true })).toBeVisible();
  await expect(page.getByText("Grafiktreiber verdächtig")).toHaveCount(0);
  await page.getByRole("button", { name: "Ja, gelöst" }).click();
  await expect(page.locator("[id$=status]").getByText("Abgeschlossen", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Nachricht senden" })).toHaveCount(0);
  expectClean(page);
});

test("Service Desk: Ticket für Kunden anlegen, filtern, warten, veralteten Stand erkennen", async ({ page, browser }) => {
  const title = unique("Neues Postfach");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Ticket anlegen" }).click();
  const form = mask(page);
  await expect(form.getByRole("option", { name: "Etwas funktioniert nicht" })).toBeVisible();
  await form.getByRole("option", { name: "Ich brauche etwas" }).click();
  // Der Dialog setzt nach der Öffnungsanimation den Fokus; bis dahin kann eine sehr schnelle Eingabe verloren gehen
  await expect(async () => {
    await form.getByRole("textbox", { name: "Kunde" }).fill("");
    await form.getByRole("textbox", { name: "Kunde" }).pressSequentially("Voss");
    await page.getByRole("option", { name: /Kanzlei Voss/ }).click({ timeout: 3000 });
  }).toPass();
  await form.getByRole("textbox", { name: "Betreff" }).fill(title);
  await form.getByRole("textbox", { name: "Beschreibung" }).fill("Für die neue Kollegin");
  await form.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText("Nicht zugewiesen").filter({ visible: true }).first()).toBeVisible();

  const other = await second(browser);
  await login(other, "technik@nordlicht.example");
  await other.goto(page.url());
  await other.getByRole("button", { name: "Bearbeitung starten" }).click();
  await expect(other.getByRole("button", { name: "Warten", exact: true })).toBeVisible();

  // Der erste Benutzer hat noch den alten Stand vor sich
  await page.getByRole("button", { name: "Bearbeitung starten" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("von jemand anderem geändert");
  await page.getByRole("alertdialog").getByRole("button", { name: "Schließen" }).click();
  await page.getByRole("button", { name: "Warten", exact: true }).click();
  await mask(page).getByRole("button", { name: "Warten", exact: true }).click();
  await expect(page.getByText("Wartet auf Kunden").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Angehalten").filter({ visible: true }).first()).toBeVisible();

  await page.goto("/#/tickets?view=waiting");
  await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible();
  await page.goto("/#/tickets?view=unassigned");
  await expect(page.getByRole("row", { name: new RegExp(title) })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Alles durchsuchen" }).fill(title);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  await expect(heading(page, title)).toBeVisible();
});

test("Servicevereinbarung: Zeiten prüfen, sichern und dem Kunden zuordnen", async ({ page }) => {
  const name = unique("Premium");
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/service");
  await page.getByRole("button", { name: "Vereinbarung hinzufügen" }).click();
  const dialog = mask(page);
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Montag" }).fill("17:00-8:00");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog.getByRole("textbox", { name: "Montag" })).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("textbox", { name: "Montag" }).fill("8:00-12:00, 13:00-18:00");
  await dialog.getByRole("textbox", { name: "Weitere freie Tage" }).fill("24.12.2027, 31.12.2027");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("row", { name: new RegExp(name) }).click();
  await expect(dialog.getByRole("textbox", { name: "Montag" })).toHaveValue("08:00-12:00, 13:00-18:00");
  await expect(dialog.getByRole("textbox", { name: "Weitere freie Tage" })).toHaveValue("24.12.2027, 31.12.2027");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  await page.goto("/#/partners");
  await page.getByRole("row", { name: /Autohaus Bergblick GmbH/ }).click();
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  await page.getByRole("combobox", { name: "Servicevereinbarung" }).press("F4");
  await page.getByRole("option", { name }).click();
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
});

test("Serviceanliegen ohne Gerät: Vorlage, Person in Kopie, antworten und lösen mit Zeit, Lösung beim nächsten Mal übernehmen", async ({ page }) => {
  test.setTimeout(150_000);
  const word = `Kalender${Date.now().toString(36)}`, title = `Passwort zurücksetzen ${word}`;
  const accessible = async () => expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/templates");
  await page.getByRole("button", { name: "Übliche Vorlagen übernehmen" }).click();
  await expect(page.getByRole("row", { name: /Phishing/ }).first()).toBeVisible();

  const create = async (subject: string) => {
    await page.goto("/#/tickets");
    await page.getByRole("button", { name: "Ticket anlegen" }).click();
    const form = mask(page);
    await expect(form.getByRole("combobox", { name: "Vorlage" })).toBeVisible();
    await page.waitForTimeout(600); // Fokus nach der Öffnungsanimation
    await form.getByRole("combobox", { name: "Vorlage" }).fill("Passwort");
    await page.getByRole("option", { name: /Passwort/ }).first().click();
    await expect(form.getByRole("textbox", { name: /^Kurz in einem Satz|^Betreff|^Titel/ })).toHaveValue(/Passwort/);
    await form.getByRole("textbox", { name: /^Kurz in einem Satz|^Betreff|^Titel/ }).fill(subject);
    await form.getByRole("textbox", { name: "Kunde" }).pressSequentially("Lindental");
    await page.getByRole("option", { name: /Bäckerei Lindental/ }).first().click();
    await form.getByRole("button", { name: "Anlegen", exact: true }).click();
    await expect(heading(page, subject)).toBeVisible();
  };
  await create(title);
  await openSection(page, "Checkliste");
  await openSection(page, "Daten");
  await page.getByRole("button", { name: "Person hinzufügen" }).click();
  const add = mask(page, "Person hinzufügen");
  await choose(page, add, "Ansprechpartner", "Neue Person anlegen");
  await add.getByRole("textbox", { name: "Nachname" }).fill(word);
  await add.getByRole("textbox", { name: "E-Mail" }).fill(`${word.toLowerCase()}@example.com`);
  await add.getByRole("checkbox", { name: "E-Mails in Kopie" }).click();
  await add.getByRole("button", { name: "Sichern" }).click();
  const people = page.getByRole("list", { name: "Weitere Personen" });
  await expect(people.getByText(word).first()).toBeVisible();
  await expect(people.getByRole("checkbox", { name: "E-Mails in Kopie" })).toBeChecked();

  await openSection(page, "Verlauf");
  await page.getByRole("textbox", { name: "Nachricht" }).fill(`${word} neu verbunden und Passwort gesetzt.`);
  await page.getByRole("spinbutton", { name: "Arbeitszeit in Minuten" }).fill("15");
  await accessible();
  await page.getByRole("button", { name: "Senden und …" }).click();
  await page.getByRole("menuitem", { name: "Senden und lösen" }).click();
  await expect(page.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText("Gelöst");
  await openSection(page, "Aufträge und Zeiten");
  await expect(page.getByText(/0:15/).filter({ visible: true }).first()).toBeVisible();

  await create(`Zugang zu ${word} gesperrt`);
  const solved = page.getByRole("list", { name: /^Schon einmal gelöst/ });
  await openSection(page, "Daten");
  await page.getByRole("button", { name: /^Empfehlungen/ }).click();
  await expect(solved.getByRole("link", { name: title })).toBeVisible();
  await solved.getByRole("button", { name: /In die Antwort übernehmen/ }).first().click();
  await expect(page.getByRole("textbox", { name: "Nachricht" })).toHaveValue(new RegExp(`${word} neu verbunden`));
  await page.getByRole("button", { name: "Senden und …" }).click();
  await page.getByRole("menuitem", { name: "Senden und auf Kunden warten" }).click();
  await expect(page.getByText("Wartet auf Kunden").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Nachricht" })).toHaveValue("");
  await page.getByRole("button", { name: /^Vorgänge/ }).click();
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Angebot erstellen" }).click();
  await expect(page).toHaveURL(/#\/quotes\/[0-9a-f-]{36}/);
  expectClean(page);
});
