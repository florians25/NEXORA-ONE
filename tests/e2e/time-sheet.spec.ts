import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, openSection, problems, watch, mask, popinRules } from "./helpers.ts";

watch();

async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  // „Mehr“ unter der langen Verlaufsliste: OpenUI5 benennt die Schaltfläche anders, als sie beschriftet ist
  const real = violations.filter((v) => !(v.id === "label-content-name-mismatch" && v.nodes.every((n) => String(n.target).endsWith("-trigger"))));
  expect(real.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}

test("Arbeitszeitblatt in der Kundenakte: Monat wählen, Eintrag ergänzen, PDF, senden", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/partners");
  await page.getByRole("gridcell", { name: /^Bäckerei Lindental GmbH/ }).first().click();
  await expect(heading(page, "Bäckerei Lindental GmbH")).toBeVisible();
  await openSection(page, "Arbeitszeitblatt");

  const month = page.getByRole("textbox", { name: "Monat des Arbeitszeitblatts" });
  await month.fill("02.2025");
  await month.press("Enter");
  await expect(page.getByText("In diesem Monat gibt es keine Zeiten für diesen Kunden.")).toBeVisible();
  // Der Versand steht bei wenig Platz im Menü der Leiste; ohne Zeiten ist er gesperrt
  const sendButton = async () => { const b = page.getByRole("button", { name: "Per E-Mail senden" }); if (!(await b.isVisible())) await page.locator("[id$=timeSheet], .nxWorkMain").getByRole("button", { name: "Zusätzliche Optionen" }).filter({ visible: true }).last().click(); return b; };
  await expect(await sendButton()).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Voriger Monat" }).click();
  await expect(month).toHaveValue("01.2025");
  await page.getByRole("button", { name: "Nächster Monat" }).click();
  await expect(month).toHaveValue("02.2025");

  await page.getByRole("button", { name: "Eintrag ergänzen" }).click();
  const add = mask(page, "Eintrag ergänzen");
  await add.getByRole("textbox", { name: "Leistung" }).fill("Sonderschicht Serverumzug");
  await add.getByRole("textbox", { name: /^Arbeit:?$/ }).fill("1:30");
  await add.getByRole("textbox", { name: /^Von:?$/ }).fill("8:00");
  await add.getByRole("textbox", { name: /^Bis:?$/ }).fill("9:30");
  await accessible(page);
  await add.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("heading", { name: "1:30 Stunden Arbeit, 0:00 Stunden Anfahrt" })).toBeVisible();
  await expect(page.getByText("08:00 – 09:30")).toBeVisible();

  await page.getByRole("button", { name: "Eintrag bearbeiten" }).click();
  const edit = mask(page, "Eintrag bearbeiten");
  await edit.getByRole("textbox", { name: /^Arbeit:?$/ }).fill("1,25");
  await edit.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("heading", { name: "1:15 Stunden Arbeit, 0:00 Stunden Anfahrt" })).toBeVisible();
  await accessible(page);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zeitblatt.png` });

  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF herunterladen" }).click();
  expect((await file).suggestedFilename()).toMatch(/^AZ-.+-2025-02\.pdf$/);

  await (await sendButton()).click();
  const send = mask(page, "Arbeitszeitblatt 02.2025");
  await send.getByRole("textbox", { name: "E-Mail-Adresse" }).fill("buero@lindental.example");
  await send.getByRole("button", { name: "Senden", exact: true }).click();
  // Je nach Betriebsart der Installation: aufgezeichnet oder verständlich abgelehnt
  const off = page.getByRole("alertdialog").getByText("Der E-Mail-Versand ist ausgeschaltet."), sent = page.getByRole("link", { name: /^AZ-.+-2025-02/ }).first();
  await expect(off.or(sent)).toBeVisible();
  if (await off.isVisible()) {
    await page.getByRole("alertdialog").getByRole("button").first().click();
    await send.getByRole("button", { name: "Abbrechen" }).click();
    problems.get(page)!.splice(0); // die Ablehnung selbst
  } else await expect(page.getByText(/buero@lindental\.example/).first()).toBeVisible();

  // Erinnerung merken; der Schalter bleibt nach dem Neuladen
  const remind = page.getByRole("checkbox", { name: "Monatlich erinnern" });
  await remind.click();
  await expect(page.getByText("Sie werden ab Anfang des nächsten Monats erinnert.")).toBeVisible();
  await expect(remind).toBeChecked();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zeitblatt-erinnern.png` });
  await expect(remind).toBeEnabled();
  await remind.click();
  await expect(remind).not.toBeChecked();

  // Entfernen räumt den Monat wieder leer
  await page.getByRole("button", { name: "Eintrag bearbeiten" }).click();
  await edit.getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByText("In diesem Monat gibt es keine Zeiten für diesen Kunden.")).toBeVisible();
  expectClean(page);
});
