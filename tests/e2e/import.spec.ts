import { readFile } from "node:fs/promises";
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
