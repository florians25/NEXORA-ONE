import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "Demo-Zugang-2026!";
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Jeder Test schlägt fehl, wenn UI5 Fehler protokolliert oder der Server unerwartet ablehnt. */
const problems = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
});
const expectClean = (page: Page) => expect(problems.get(page)).toEqual([]);

async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
}
const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });
const field = (page: Page, label: string) => page.getByRole("textbox", { name: new RegExp(`^${label}:?$`) });

async function createPartner(page: Page, name: string) {
  await page.goto("/#/partners");
  await page.getByRole("button", { name: "Geschäftspartner anlegen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Firmenname" }).fill(name);
  await dialog.getByRole("textbox", { name: "Straße und Hausnummer" }).fill("Testweg 1");
  await dialog.getByRole("textbox", { name: "Postleitzahl" }).fill("10115");
  await dialog.getByRole("textbox", { name: "Ort", exact: true }).fill("Berlin");
  await dialog.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
}

test("Anmeldung: falsches Passwort wird erklärt, Abmelden beendet die Sitzung", async ({ page }) => {
  await page.goto("/");
  await field(page, "E-Mail").fill("inhaber@suedwind.example");
  await field(page, "Passwort").fill("falsch");
  await page.keyboard.press("Enter");
  await expect(page.getByText("E-Mail-Adresse, Passwort oder Code ist falsch.").first()).toBeVisible();
  await login(page, "inhaber@suedwind.example");
  await page.getByRole("button", { name: "Benutzermenü" }).click();
  await page.getByRole("menuitem", { name: "Abmelden" }).click();
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
  await page.goto("/#/partners");
  await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
  expectClean(page);
});

test("Kunde: Feldfehler, anlegen, bearbeiten, Standort und Kontakt, Historie, Suche", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Tischlerei Eiche");
  await page.goto("/#/partners");
  await page.getByRole("button", { name: "Geschäftspartner anlegen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "USt-IdNr." }).fill("DE123");
  await dialog.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Firmenname" })).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("textbox", { name: "USt-IdNr." })).toHaveAttribute("aria-invalid", "true");
  problems.get(page)!.length = 0; // die 422 ist hier erwartet
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  await createPartner(page, name);
  await expect(page.getByText("Testweg 1, 10115 Berlin")).toBeVisible();

  await page.getByRole("button", { name: "Bearbeiten" }).click();
  await field(page, "Telefon").fill("+49 30 123");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
  await expect(page.getByText("Telefon: – → +49 30 123")).toBeVisible();

  await page.getByRole("button", { name: "Ansprechpartner hinzufügen" }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Nachname" }).fill("Ahorn");
  await page.getByRole("dialog").getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Ahorn", { exact: true }).first()).toBeVisible();

  await page.reload();
  await expect(heading(page, name)).toBeVisible();
  await expect(field(page, "Telefon")).toHaveValue("+49 30 123");

  await page.getByRole("searchbox", { name: "Kunden, Kontakte, Standorte suchen" }).fill(name.slice(-9));
  await expect(page.getByRole("option", { name: new RegExp(name) })).toBeVisible();
  expectClean(page);
});

test("Gleichzeitige Bearbeitung: kein stilles Überschreiben", async ({ page, context }) => {
  await login(page, "inhaber@nordlicht.example");
  await createPartner(page, unique("Konflikt"));
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByRole("button", { name: "Bearbeiten" }).click();
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  await field(page, "Telefon").fill("111");
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
  await field(other, "Telefon").fill("222");
  await other.getByRole("button", { name: "Sichern" }).click();
  await expect(other.getByText("inzwischen von jemand anderem geändert").first()).toBeVisible();
  await other.getByRole("button", { name: "Aktuellen Stand laden" }).click();
  await expect(field(other, "Telefon")).toHaveValue("111");
  expectClean(page);
});

test("Technik: liest Partner, sieht weder interne Angaben noch Verwaltung", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await expect(page.getByRole("treeitem", { name: "Benutzer" })).toHaveCount(0);
  await page.goto("/#/partners?q=Lindental");
  await page.getByRole("row", { name: /Bäckerei Lindental GmbH/ }).click();
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  await expect(page.getByText("Filiale Potsdam")).toBeVisible();
  await expect(page.getByText("Interne Angaben")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toHaveCount(0);
  expectClean(page);
});

test("Kundenbenutzer sieht nur das eigene Unternehmen", async ({ page }) => {
  await login(page, "mara@lindental.example");
  await page.goto("/#/partners");
  await expect(page.getByText("Geschäftspartner (1)")).toBeVisible();
  await expect(page.getByText("Kanzlei Voss")).toHaveCount(0);
  await page.getByRole("row", { name: /Bäckerei Lindental GmbH/ }).click();
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  expectClean(page);
});

test("Benutzer einladen und über den Einmal-Link anmelden", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/users");
  await page.getByRole("button", { name: "Benutzer einladen" }).click();
  const dialog = page.getByRole("dialog");
  const email = `${unique("neu").replace(" ", "")}@nordlicht.example`;
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Noor Weber");
  await dialog.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await dialog.getByRole("combobox", { name: "Rollen" }).fill("Vertrieb");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Einladung erstellen" }).click();
  const url = await page.getByRole("textbox", { name: "Einmal-Link" }).inputValue();
  const guest = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await guest.goto(url);
  await guest.getByRole("textbox", { name: "Neues Passwort" }).fill("ein-langer-merksatz-42");
  await guest.getByRole("textbox", { name: "Passwort wiederholen" }).fill("ein-langer-merksatz-42");
  expect(guest.url()).not.toContain("invite");
  await guest.getByRole("button", { name: "Passwort festlegen" }).click();
  await guest.getByRole("button", { name: "OK" }).click();
  await guest.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await guest.getByRole("textbox", { name: "Passwort" }).fill("ein-langer-merksatz-42");
  await guest.getByRole("button", { name: "Anmelden" }).click();
  await expect(guest.getByRole("heading", { name: "Startseite" })).toBeVisible();
  expectClean(page);
});

for (const scheme of ["light", "dark"] as const)
  test(`Barrierefreiheit (axe, WCAG 2.2 AA), Darstellung ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const findings: string[] = [];
    const scan = async (where: string) => {
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      // Fehlalarm: axe fügt Kacheltitel und Wert ohne Leerzeichen zusammen ("Kunden1"); das Label enthält beide.
      const real = violations.filter((v) => !(v.id === "label-content-name-mismatch" && v.nodes.every((n) => String(n.target).includes("tile"))));
      findings.push(...real.map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`));
    };
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
    await scan("Anmeldung");
    await login(page, "inhaber@suedwind.example");
    await scan("Startseite");
    for (const [hash, title] of [["partners", "Geschäftspartner"], ["users", "Benutzer"], ["company", "Firmendaten"], ["audit", "Änderungsprotokoll"], ["profile", "Mein Profil"]]) {
      await page.goto(`/#/${hash}`);
      await expect(heading(page, title!)).toBeVisible();
      await page.waitForLoadState("networkidle");
      await scan(title!);
    }
    await page.goto("/#/partners");
    await page.getByRole("row", { name: /Autohaus Bergblick GmbH/ }).click();
    await expect(heading(page, "Autohaus Bergblick GmbH")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await scan("Partner");
    expect(findings).toEqual([]);
  });

test("Smartphone: Navigation und Liste ohne waagerechtes Scrollen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "inhaber@suedwind.example");
  await page.getByRole("button", { name: "Navigation ein- oder ausklappen" }).click();
  await page.getByRole("treeitem", { name: "Geschäftspartner" }).click();
  await expect(page.getByRole("row", { name: /Autohaus Bergblick GmbH/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expectClean(page);
});
