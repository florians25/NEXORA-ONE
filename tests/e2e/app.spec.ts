import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, field, heading, login, problems, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();

async function createPartner(page: Page, name: string) {
  await page.goto("/#/partners");
  await page.getByRole("button", { name: "Geschäftspartner anlegen" }).click();
  const dialog = mask(page);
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
  const dialog = mask(page);
  await dialog.getByRole("textbox", { name: "USt-IdNr." }).fill("DE123"); // wird nicht geprüft
  await dialog.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Firmenname" })).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("textbox", { name: "USt-IdNr." })).not.toHaveAttribute("aria-invalid", "true");
  problems.get(page)!.length = 0; // die 422 ist hier erwartet
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  await createPartner(page, name);
  await expect(page.getByText("Testweg 1, 10115 Berlin")).toBeVisible();

  await page.getByRole("button", { name: "Bearbeiten" }).click();
  await field(page, "Telefon").fill("+49 30 123");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
  await openSection(page, "Dateien und Verlauf");
  await expect(page.getByText("Telefon: – → +49 30 123")).toBeVisible();
  await openSection(page, "Überblick");

  await page.getByRole("button", { name: "Ansprechpartner hinzufügen" }).click();
  await mask(page).getByRole("textbox", { name: "Nachname" }).fill("Ahorn");
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(mask(page)).toBeHidden();
  await expect(page.getByText("Ahorn", { exact: true }).first()).toBeVisible();

  await page.reload();
  await expect(heading(page, name)).toBeVisible();
  await openSection(page, "Stammdaten");
  await expect(field(page, "Telefon")).toHaveValue("+49 30 123");

  await page.getByRole("searchbox", { name: "Alles durchsuchen" }).fill(name.slice(-9));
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
  await expect(page.getByText("Filiale Potsdam", { exact: true })).toBeVisible();
  await expect(page.getByText("Interne Angaben")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toHaveCount(0);
  expectClean(page);
});

test("Benutzer einladen und über den Einmal-Link anmelden", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/users");
  await page.getByRole("button", { name: "Benutzer einladen" }).click();
  const dialog = mask(page);
  const email = `${unique("neu").replace(" ", "")}@nordlicht.example`;
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Noor Weber");
  await dialog.getByRole("textbox", { name: "E-Mail" }).fill(email);
  // Unter Last kommt die Eingabe an, bevor die Auswahlliste bereit ist; erst die Marke zeigt die übernommene Rolle
  await expect(async () => {
    await dialog.getByRole("combobox", { name: "Rollen" }).fill("Vertrieb");
    await page.keyboard.press("Enter");
    await expect(dialog.locator(".sapMToken", { hasText: "Vertrieb" })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await dialog.getByRole("button", { name: "Einladung erstellen" }).click();
  const url = await page.getByRole("textbox", { name: "Einmal-Link" }).inputValue();
  const guest = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await guest.goto(url);
  await guest.getByRole("textbox", { name: "Neues Passwort" }).fill("ein-langer-merksatz-42");
  await guest.getByRole("textbox", { name: "Passwort wiederholen" }).fill("ein-langer-merksatz-42");
  expect(guest.url()).not.toContain("invite");
  await guest.getByRole("button", { name: "Passwort festlegen" }).click();
  await guest.getByRole("button", { name: "OK", exact: true }).click();
  await guest.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await guest.getByRole("textbox", { name: "Passwort" }).fill("ein-langer-merksatz-42");
  await guest.getByRole("button", { name: "Anmelden" }).click();
  await expect(guest.getByRole("heading", { name: "Startseite" })).toBeVisible();
  expectClean(page);
});

test("Briefpapier: Logo hinterlegen, Option ändern und Musterbeleg öffnen", async ({ page }) => {
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/company");
  await page.locator("input[type=file]").setInputFiles("apps/api/assets/demo-logo.png");
  await expect(page.getByRole("img", { name: "Firmenlogo auf den Belegen" })).toBeVisible();
  const marks = page.getByRole("checkbox", { name: "Falz- und Lochmarken drucken" });
  const before = await marks.isChecked(); // wiederholbar, auch nach einem früheren Durchlauf
  const saved = page.waitForResponse((r) => r.url().endsWith("/letterhead") && r.request().method() === "PATCH");
  await marks.press("Space");
  expect((await saved).status()).toBe(200);
  await page.getByRole("button", { name: "Farbe wählen" }).click();
  const next = (await page.getByText("#b45309").count()) ? { at: 1, color: "#0f4c81" } : { at: 6, color: "#b45309" };
  await page.locator(".sapMColorPaletteSquare").nth(next.at).click();
  await expect(page.getByText(next.color)).toBeVisible();
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Musterbeleg als PDF öffnen" }).click();
  await popup;
  expect((await page.request.get("/api/v1/letterhead/preview.pdf")).headers()["content-type"]).toBe("application/pdf");
  await page.reload();
  await expect(marks).toBeChecked({ checked: !before });
  await page.getByRole("button", { name: "Logo entfernen" }).click();
  await expect(page.getByText("Kein Logo hinterlegt")).toBeVisible();
  expectClean(page);
});

test("Eigener Text je Belegart: hinterlegen und wieder entfernen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/company");
  const row = page.getByRole("row").filter({ hasText: "Angebot" });
  await row.click();
  const dialog = mask(page, "Angebot");
  await dialog.getByRole("textbox", { name: "Schlusstext" }).fill("Wir freuen uns auf Ihren Auftrag.");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(row).toContainText("Wir freuen uns auf Ihren Auftrag.");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}texte.png`, fullPage: true });
  await row.click();
  await dialog.getByRole("textbox", { name: "Schlusstext" }).fill("");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(row).toContainText("Kein eigener Text");
});

test("Ein eben geöffneter Dialog holt den Fokus nicht aus dem schon gewählten Feld zurück", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/company");
  const row = page.getByRole("row").filter({ hasText: "Auftragsbestätigung" }), dialog = mask(page, "Auftragsbestätigung");
  for (const _ of [1, 2]) {
    await expect(row).toBeVisible();
    // Sofort nach dem Erscheinen in das zweite Feld gehen, noch während sich der Dialog öffnet
    await page.evaluate(() => new MutationObserver((_, o) => { const field = document.querySelectorAll<HTMLElement>("[role=dialog] textarea")[1]; if (field) { o.disconnect(); setTimeout(() => field.focus(), 20); } }).observe(document, { childList: true, subtree: true }));
    await row.click();
    await page.waitForTimeout(700); // OpenUI5 setzt den Fokus nach 0,3 s ein zweites Mal
    await expect(dialog.getByRole("textbox", { name: "Schlusstext" })).toBeFocused();
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await expect(dialog).toBeHidden();
  }
});

// In zwei Hälften je Darstellung, damit sie parallel laufen
const AREAS = {
  Stammdaten: [["partners", "Geschäftspartner"], ["partners", "Autohaus Bergblick GmbH", "row"], ["users", "Benutzer"], ["audit", "Änderungsprotokoll"], ["profile", "Mein Profil"], ["company", "Firmendaten"]],
  Service: [["", "Startseite"], ["tickets", "Tickets"], ["tickets", "WLAN in der Werkstatt fällt aus", "row"], ["tickets", "Tickets", "Ticket anlegen"], ["service", "Service-Einstellungen"]],
} as const;
for (const scheme of ["light", "dark"] as const)
  for (const [area, pages] of Object.entries(AREAS))
    test(`Barrierefreiheit (axe, WCAG 2.2 AA), ${area}, Darstellung ${scheme}`, async ({ page }) => {
      test.setTimeout(60_000); // jede Prüfung liest die ganze Seite
      await page.emulateMedia({ colorScheme: scheme });
      const findings: string[] = [];
      const scan = async (where: string) => {
        const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        // Fehlalarm: axe fügt Kacheltitel und Wert ohne Leerzeichen zusammen ("Kunden1"); das Label enthält beide.
        const real = violations.filter((v) => !(v.id === "label-content-name-mismatch" && v.nodes.every((n) => String(n.target).includes("tile"))));
        findings.push(...real.map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`));
      };
      await page.goto("/");
      await expect(page.getByRole("button", { name: "Anmelden" })).toBeVisible();
      if (area === "Stammdaten") await scan("Anmeldung");
      await login(page, "inhaber@suedwind.example");
      for (const [hash, title, open] of pages) {
        await page.goto(`/#/${hash}`);
        if (open === "row") await page.getByRole("row", { name: new RegExp(title) }).click();
        await expect(heading(page, title)).toBeVisible();
        if (open && open !== "row") {
          await page.getByRole("button", { name: open }).click();
          await expect(mask(page)).toBeVisible();
        }
        // Der verborgene Rahmen des Datei-Uploads wird nie "networkidle", auch nicht auf den Seiten danach; darum steht diese Seite am Schluss, und dort zeigt das geladene Briefpapier das Ende an
        if (hash === "company") await expect(page.getByText(/^#[0-9a-f]{6}$/)).toBeVisible();
        else await page.waitForLoadState("networkidle");
        await scan(open === "Ticket anlegen" ? open : title);
        if (open === "Ticket anlegen") await mask(page).getByRole("button", { name: "Abbrechen" }).click();
      }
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
