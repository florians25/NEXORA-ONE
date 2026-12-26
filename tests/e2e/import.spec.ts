import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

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
  await page.getByRole("button", { name: "Importieren", exact: true }).click();
  const dialog = page.getByRole("dialog");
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
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("gridcell", { name }).or(page.getByRole("cell", { name })).first()).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportieren", exact: true }).click();
  expect(await readFile(await (await download).path(), "utf8")).toContain(name);
  expect(problems).toEqual([]);
});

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
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" "))])).toEqual([]);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ok.png` });
  await page.getByRole("button", { name: "Jetzt übernehmen" }).click();
  const run = page.getByRole("row").filter({ hasText: `posten-${id}.csv` });
  await expect(run.getByText("Übernommen")).toBeVisible();

  await run.getByText(`posten-${id}.csv`).click();
  const origin = page.getByRole("dialog");
  await expect(origin.getByText(number)).toBeVisible();
  await origin.getByRole("button", { name: "Schließen" }).click();
  await page.goto(`/#/finance/open-items?q=${number}`);
  await expect(page.getByText("Aus Altsystem")).toBeVisible();

  await page.goto("/#/takeover");
  await run.getByRole("button", { name: "Zurücknehmen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Begründung" }).fill("Falsche Datei");
  await dialog.getByRole("button", { name: "Zurücknehmen" }).click();
  await expect(run.getByText("Zurückgenommen")).toBeVisible();
  if (process.env.SHOT) { await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(800); await page.screenshot({ path: `${process.env.SHOT}-handy.png` }); }

  // Vorlagen je Art
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("option", { name: "Verträge" }).click();
  await expect(page.getByText("Verträge gleich aktivieren")).toBeVisible();
  await page.getByRole("option", { name: "Bestände" }).click();
  await expect(page.getByText("Anfangsbestand je Artikel und Lagerort.")).toBeVisible();
  expect(problems).toEqual([]);
});
