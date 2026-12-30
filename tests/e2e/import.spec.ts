import { headerAction, openSection, popinRules } from "./helpers.ts";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mask } from "./helpers";

const PASSWORD = "Demo-Zugang-2026!";

async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
}

test("Import: fehlerhafte Zeile, korrigierte Datei, importieren und exportieren", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) problems.push(m.text()); });
  const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const name = `Importfirma ${id}`;
  const file = (email: string) => ({
    name: `kunden-${id}.csv`, mimeType: "text/csv",
    buffer: Buffer.from(`Firmenname;Kunde;E-Mail;Fax\r\n${name};ja;;\r\nZweite ${id};ja;${email};\r\n`),
  });

  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/partners");
  await headerAction(page, "Importieren");
  const dialog = mask(page);
  // Über den Dateidialog wie ein Mensch: der FileUploader leert beim Öffnen seinen Wert
  const upload = async (email: string) => {
    const chooser = page.waitForEvent("filechooser");
    await dialog.locator(".sapUiFupBrowseIcon").click();
    await (await chooser).setFiles(file(email));
  };

  await upload("keine-adresse");
  await expect(dialog.getByText("2 Zeilen: 1 in Ordnung, 0 mögliche Dubletten, 1 fehlerhaft")).toBeVisible();
  await expect(dialog.getByText("Nicht übernommene Spalten: Fax")).toBeVisible();
  await expect(dialog.getByText("E-Mail: Bitte geben Sie eine gültige E-Mail-Adresse ein.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Einträge importieren/ })).toBeDisabled();
  await dialog.getByText("Nur Probleme zeigen").click();
  await expect(dialog.getByRole("gridcell", { name, exact: true })).toBeHidden();
  await dialog.getByText("Nur Probleme zeigen").click();

  await upload(`zweite-${id}@import.example`);
  await expect(dialog.getByText("2 Zeilen: 2 in Ordnung, 0 mögliche Dubletten, 0 fehlerhaft")).toBeVisible();
  await dialog.getByRole("button", { name: "2 Einträge importieren" }).click();
  await expect(mask(page)).toHaveCount(0);
  await expect(page.getByRole("gridcell", { name }).or(page.getByRole("cell", { name })).first()).toBeVisible();

  const download = page.waitForEvent("download");
  await headerAction(page, "Exportieren");
  expect(await readFile(await (await download).path(), "utf8")).toContain(name);
  expect(problems).toEqual([]);
});

/** Auswahl per Tastatur: Der sichtbare Text liegt über dem eigentlichen Listenfeld */
async function choose(page: Page, name: string) {
  await expect(async () => {
    await page.getByRole("combobox", { name: "Was übernehmen Sie?" }).focus();
    await page.keyboard.press("F4");
    await page.getByRole("option", { name, exact: true }).click({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

test("Datenübernahme: offene Posten prüfen, berichtigen, übernehmen und zurücknehmen", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`, number = `ALT-${id}`;
  const upload = async (partner: string) => {
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".sapUiFupBrowseIcon").click();
    await (await chooser).setFiles({ name: `posten-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(`Art;Partner;Belegnummer;Belegdatum;Fällig am;Offener Betrag;Steuersatz\r\nForderung;${partner};${number};03.02.2025;17.02.2025;1.190,00;19\r\n`) });
  };
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/takeover");
  await expect(page.getByText("Es entsteht nur der offene Posten")).toBeVisible();

  await upload("Gibt es nicht");
  await expect(page.getByText("Fehler in 1 von 1 Zeilen.")).toBeVisible();
  await expect(page.getByText("Partner: Diesen Kunden gibt es nicht.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Jetzt übernehmen" })).toBeHidden();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-fehler.png` });

  await upload("Alpen Distribution GmbH");
  await expect(page.getByText("Alles in Ordnung, geprüfte Zeilen: 1.")).toBeVisible();
  await expect(page.getByText(/Bitte mit dem bisherigen Programm vergleichen: Forderungen 1\.190,00/)).toBeVisible();
  expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" "))])).toEqual([]);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ok.png` });
  await page.getByRole("button", { name: "Jetzt übernehmen" }).click();
  const run = page.getByRole("row").filter({ hasText: `posten-${id}.csv` });
  await expect(run.getByText("Übernommen")).toBeVisible();

  await run.getByText(`posten-${id}.csv`).click();
  const origin = mask(page);
  await expect(origin.getByText(number)).toBeVisible();
  await origin.getByRole("button", { name: "Schließen" }).click();
  await page.goto(`/#/finance/open-items?q=${number}`);
  await expect(page.getByText("Aus Altsystem")).toBeVisible();

  await page.goto("/#/takeover");
  await run.getByRole("button", { name: "Zurücknehmen" }).click();
  const dialog = mask(page);
  await dialog.getByRole("textbox", { name: "Begründung" }).fill("Falsche Datei");
  await dialog.getByRole("button", { name: "Zurücknehmen" }).click();
  await expect(run.getByText("Zurückgenommen")).toBeVisible();
  if (process.env.SHOT) { await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(800); await page.screenshot({ path: `${process.env.SHOT}-handy.png` }); }

  // Vorlagen je Art
  await page.setViewportSize({ width: 1280, height: 800 });
  await choose(page, "Verträge");
  await expect(page.getByText("Verträge gleich aktivieren")).toBeVisible();
  await choose(page, "Bestände");
  await expect(page.getByText("Anfangsbestand je Artikel und Lagerort.")).toBeVisible();
  expect(problems).toEqual([]);
});

test("Datenübernahme: Angebot, Ticket und Vertragsguthaben sind übernommen und über die alte Nummer zu finden", async ({ page }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`.toUpperCase();
  const run = async (kind: string, head: string, ...lines: string[]) => {
    await page.goto("/#/takeover");
    await choose(page, kind);
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".sapUiFupBrowseIcon").click();
    await (await chooser).setFiles({ name: `${kind}-${id}.csv`, mimeType: "text/csv", buffer: Buffer.from(`${head}\r\n${lines.join("\r\n")}\r\n`) });
    await expect(page.getByText(/^Alles in Ordnung/)).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${kind}.png` });
    await page.getByRole("button", { name: "Jetzt übernehmen" }).click();
    await expect(page.getByRole("row").filter({ hasText: `${kind}-${id}.csv` }).getByText("Übernommen")).toBeVisible();
    await page.getByRole("row").filter({ hasText: `${kind}-${id}.csv` }).getByText(`${kind}-${id}.csv`).click();
    await mask(page).getByRole("link").first().click();
  };
  await login(page, "inhaber@nordlicht.example");

  await run("Offene Angebote", "Angebotsnummer;Kunde;Titel;Angebotsdatum;Gültig bis;Position;Menge;Einzelpreis netto;Steuersatz", `AN-${id};10001;Neue Kasse ${id};02.02.2026;01.04.2026;Kasse;2;100;19`, `AN-${id};10001;;;;Einrichtung;1;80;19`);
  await expect(page.getByRole("heading", { name: `Neue Kasse ${id}` })).toBeVisible();
  await expect(page.getByText("Entwurf").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`bisherige Nummer AN-${id}`)).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-angebot.png`, fullPage: true });

  await run("Offene Tickets", "Ticketnummer;Kunde;Titel;Priorität;Erstellt am;Bisheriger Verlauf", `T-${id};10001;Drucker ${id};Hoch;02.02.2026;Patrone bestellt`);
  await expect(page.getByRole("heading", { name: `Drucker ${id}` })).toBeVisible();
  await expect(page.getByText(`bisherige Nummer T-${id}`)).toBeVisible();
  await openSection(page, "Verlauf");
  await expect(page.getByText(/Patrone bestellt/)).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ticket.png` });

  await run("Verträge", "Vertragsnummer;Kunde;Bezeichnung;Art;Beginn;Abrechnen ab;Position;Menge;Einzelpreis;Intervall;Zahlweise;Angebrochene Perioden", `V-${id};10001;Betreuung ${id};Support;01.01.2025;01.01.2030;Betreuung;1;50;1;im Voraus;taggenau`);
  await run("Vertragsguthaben", "Vertragsnummer;Kunde;Konto;Guthaben Stunden;Stand am", `V-${id};10001;Stundenpaket;12:30;02.02.2026`);
  await expect(page.getByRole("heading", { name: `Betreuung ${id}` })).toBeVisible();
  await openSection(page, "Guthaben und Leistungen");
  await expect(page.getByText("Anfangsbestand aus der Datenübernahme").first()).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-konto.png` });
  expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" "))])).toEqual([]);
  expect(problems).toEqual([]);
});
