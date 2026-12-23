import { expect, test, type Browser } from "@playwright/test";
import { expectClean, heading, internal, login, portalLogin, problems, unique, watch } from "./helpers.ts";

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
  await tech.getByRole("option", { name: "Interne Notiz" }).click();
  await tech.getByRole("textbox", { name: "Interne Notiz" }).fill("Grafiktreiber verdächtig");
  await tech.getByRole("button", { name: "Notiz speichern" }).click();
  await expect(tech.getByText("Grafiktreiber verdächtig")).toBeVisible();
  await tech.getByRole("option", { name: "Antwort an Kunden" }).click();
  await tech.getByRole("textbox", { name: "Nachricht" }).fill("Wir schalten uns auf.");
  await tech.getByRole("button", { name: "Senden" }).click();
  await expect(tech.getByText("Wir schalten uns auf.")).toBeVisible();
  await tech.getByRole("button", { name: "Lösen", exact: true }).click();
  await tech.getByRole("dialog").getByRole("textbox", { name: "Lösung" }).fill("Treiber zurückgesetzt");
  await tech.getByRole("dialog").getByRole("button", { name: "Lösen" }).click();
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
  const form = page.getByRole("dialog");
  await expect(form.getByRole("option", { name: "Etwas funktioniert nicht" })).toBeFocused(); // Dialog ist fertig geöffnet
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
  await page.getByRole("dialog").getByRole("button", { name: "Warten", exact: true }).click();
  await expect(page.getByText("Wartet auf Kunden").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Angehalten").filter({ visible: true }).first()).toBeVisible();

  await page.goto("/#/tickets?view=waiting");
  await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible();
  await page.goto("/#/tickets?view=unassigned");
  await expect(page.getByRole("row", { name: new RegExp(title) })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Kunden, Kontakte" }).fill(title);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  await expect(heading(page, title)).toBeVisible();
});

test("Servicevereinbarung: Zeiten prüfen, sichern und dem Kunden zuordnen", async ({ page }) => {
  const name = unique("Premium");
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/service");
  await page.getByRole("button", { name: "Vereinbarung hinzufügen" }).click();
  const dialog = page.getByRole("dialog");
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
  await page.getByRole("tab", { name: "Interne Angaben" }).click();
  await page.getByRole("combobox", { name: "Servicevereinbarung" }).press("F4");
  await page.getByRole("option", { name }).click();
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
});
