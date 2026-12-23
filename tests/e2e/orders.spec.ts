import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, field, heading, login, problems, unique, watch } from "./helpers.ts";

watch();

/** Ganze Seite; ausgenommen sind nur Bauteile von OpenUI5, deren Aufbau diese Anwendung nicht bestimmt. */
async function accessible(page: Page, frameworkParts: string[] = []) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined); // nach einem Neuladen meldet der Browser das nicht immer
  const scan = new AxeBuilder({ page });
  for (const part of frameworkParts) scan.exclude(part);
  const { violations } = await scan.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  // Kacheln: bekannte Abweichung von OpenUI5, siehe app.spec.ts
  const real = violations.filter((v) => !(v.id === "label-content-name-mismatch" && v.nodes.every((n) => String(n.target).includes("tile"))));
  expect(real.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const fill = (scope: Locator, label: string, value: string) => scope.getByRole("textbox", { name: new RegExp(`^${label}`) }).fill(value);
const saved = (page: Page) => expect(page.locator(".sapMMessageToast").last()).toBeVisible();

async function createOrder(page: Page, title: string) {
  await page.goto("/#/orders");
  await page.getByRole("button", { name: "Auftrag anlegen" }).click();
  const form = dialog(page, "Auftrag anlegen");
  await form.getByRole("textbox", { name: "Kunde" }).fill("Kanzlei Voss");
  await page.getByRole("option", { name: /Kanzlei Voss/ }).click();
  await fill(form, "Titel", title);
  await fill(form, "Leistungsbeschreibung", "Access Point montieren");
  await form.getByRole("combobox", { name: "Checkliste" }).click({ force: true });
  await page.getByRole("option", { name: "Serverwartung" }).click();
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(heading(page, title)).toBeVisible();
}
/** Ein eigener Zeitraum je Testlauf, damit wiederholte Läufe keine Konflikte erben */
const farDay = () => {
  const d = new Date();
  d.setDate(d.getDate() + 30 + Math.floor(Math.random() * 20_000));
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
};
const german = (d: Date, time: string) => `${["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"][d.getDay()]}., ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()} ${time}`;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("Auftrag anlegen, planen, abarbeiten und Leistungsnachweis bestätigen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("WLAN erweitern");
  await createOrder(page, title);
  await expect(page.getByText("0 / 4").filter({ visible: true }).first()).toBeVisible();

  // Termin außerhalb der Arbeitszeit verlangt eine Begründung
  const day = farDay();
  await page.getByRole("button", { name: "Termin planen" }).click();
  const plan = dialog(page, /^Termin planen/);
  await plan.getByRole("textbox", { name: "Beginn" }).fill(german(day, "20:00"));
  await plan.getByRole("textbox", { name: "Beginn" }).press("Tab");
  await expect(plan.getByRole("textbox", { name: "Ende" })).toHaveValue(german(day, "21:00"));
  await page.waitForLoadState("networkidle");
  await plan.getByRole("combobox", { name: "Einsatzteam" }).fill("Kim");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(plan.getByText(/außerhalb der Arbeitszeit/)).toBeVisible();
  await plan.getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeVisible();
  await fill(plan, "Begründung", "Mit dem Kunden so vereinbart");
  await plan.getByRole("button", { name: "Sichern" }).click();
  await expect(plan).toBeHidden();
  await expect(page.getByText(german(day, "20:00")).first()).toBeVisible();

  // Pflichtpunkte müssen erledigt sein
  await page.getByRole("button", { name: "Arbeit beginnen" }).click();
  await saved(page);
  for (const item of ["Datensicherung geprüft", "Updates eingespielt"]) {
    const box = page.getByRole("checkbox", { name: new RegExp(item) });
    await box.click();
    await expect(box).toBeChecked();
    await page.waitForLoadState("networkidle");
  }
  await expect(page.getByRole("heading", { name: "(2/4)" })).toBeVisible();

  await page.getByRole("tab", { name: "Positionen" }).click();
  await page.getByRole("button", { name: "Position hinzufügen" }).click();
  const position = dialog(page, "Position hinzufügen");
  await fill(position, "Bezeichnung", "Anfahrt Hamburg");
  await fill(position, "Menge", "12,5");
  await position.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Anfahrt Hamburg")).toBeVisible();

  await page.getByRole("button", { name: "Erledigt melden" }).click();
  const done = dialog(page, "Erledigt melden");
  await fill(done, "Ausgeführte Arbeiten", "Access Point montiert und geprüft");
  await done.getByRole("button", { name: "Erledigt melden" }).click();
  await expect(done).toBeHidden();
  await page.getByRole("button", { name: "Leistungsnachweis erstellen" }).click();
  await expect(page.getByText("Nicht bestätigt")).toBeVisible();
  await page.getByRole("button", { name: "Leistung bestätigen" }).click();
  const confirm = dialog(page, /^Leistung bestätigen/);
  await fill(confirm, "Name der bestätigenden Person", "Helena Voss");
  const pad = (await confirm.locator("canvas").boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 40);
  await page.mouse.down();
  await page.mouse.move(pad.x + 160, pad.y + 90, { steps: 5 });
  await page.mouse.up();
  await confirm.getByRole("button", { name: "Leistung bestätigen" }).click();
  await expect(page.getByText(/Helena Voss, \d/).first()).toBeVisible();
  await accessible(page);
  // Der Konflikt ohne Begründung wird absichtlich ausgelöst
  expect(problems.get(page)!.filter((p) => !p.startsWith("409"))).toEqual([]);
});

test("Timer läuft in der Kopfleiste und Zeiten lassen sich korrigieren und freigeben", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const timer = page.getByRole("button", { name: /Zeiterfassung/ });
  await timer.click();
  const panel = dialog(page, "Zeiterfassung");
  // Reste eines abgebrochenen Laufs beenden
  await expect(panel.getByRole("button", { name: /^(Arbeit starten|Stoppen)$/ })).toBeVisible();
  if (await panel.getByRole("button", { name: "Stoppen" }).isVisible()) { await panel.getByRole("button", { name: "Stoppen" }).click(); await expect(panel).toBeHidden(); await timer.click(); }
  const work = unique("Büro");
  await fill(panel, "Tätigkeit", work);
  await panel.getByRole("button", { name: "Arbeit starten" }).click();
  await expect(panel).toBeHidden();
  await expect(timer).toContainText(/0:00:0\d/);
  await page.reload();
  await expect(timer).toContainText(/0:00:\d\d/);
  await timer.click();
  await panel.getByRole("button", { name: "Pause" }).click();
  await expect(panel.getByRole("button", { name: "Fortsetzen" })).toBeVisible();
  await accessible(page);
  await panel.getByRole("button", { name: "Fortsetzen" }).click();
  await panel.getByRole("button", { name: "Stoppen" }).click();
  await expect(panel).toBeHidden();

  await page.goto("/#/times");
  await page.getByRole("gridcell", { name: new RegExp(work) }).first().click();
  const entry = dialog(page, "Zeitbuchung");
  await expect(entry.getByRole("button", { name: "Korrigieren" })).toHaveCount(3);
  await entry.getByRole("button", { name: "Korrigieren" }).first().click();
  const correct = dialog(page, "Korrigieren");
  await correct.getByRole("checkbox", { name: /ersatzlos/ }).click();
  await correct.getByRole("button", { name: "Sichern" }).click();
  await expect(correct).toBeVisible();
  await fill(correct, "Begründung", "Versehentlich gestartet");
  await correct.getByRole("button", { name: "Sichern" }).click();
  await expect(correct).toBeHidden();
  await expect(entry.getByText("Ersetzt")).toHaveCount(2);
  await entry.getByRole("button", { name: "Freigeben" }).click();
  await expect(entry.getByText("Freigegeben", { exact: true })).toBeVisible();
  await expect(entry.getByRole("button", { name: "Korrigieren" })).toHaveCount(0);
  await entry.getByRole("button", { name: "Schließen" }).click();
  await accessible(page);
  await page.getByRole("option", { name: "Freigabe" }).click();
  await expect(page).toHaveURL(/tab=approval/);
  await accessible(page);
  expect(problems.get(page)!.filter((p) => !p.startsWith("422"))).toEqual([]);
});

test("Dispositionstafel plant per Ziehen und zeigt Auslastung", async ({ page }) => {
  test.setTimeout(60_000);
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Switch tauschen");
  await createOrder(page, title);
  const day = farDay();
  await page.goto(`/#/dispatch?date=${iso(day)}&q=${encodeURIComponent(title)}`);
  const card = page.locator("[id$=waiting]").getByRole("listitem").filter({ hasText: title });
  await expect(card).toBeVisible();
  await accessible(page, ["[id$=calendar-Table-listUl]", "[id$=calendar-TimesRow]"]);
  await card.dragTo(page.locator(".sapUiCalendarRowAppsInt").nth(5));
  await expect(page.locator(".sapUiCalendarApp").filter({ hasText: title })).toBeVisible();
  await expect(card).toHaveCount(0);
  // Auf eine andere Person ziehen
  const visit = page.locator(".sapUiCalendarApp").filter({ hasText: title });
  const rows = page.locator(".sapUiCalendarRowApps");
  await visit.dragTo(rows.nth(1).locator(".sapUiCalendarRowAppsInt").nth(5));
  await expect(rows.nth(1).locator("..").getByText(title)).toBeVisible();
  // Gleichwertig ohne Ziehen
  await page.locator(".sapUiCalendarApp").filter({ hasText: title }).click();
  const move = dialog(page, /^Termin ändern/);
  await move.getByRole("textbox", { name: "Beginn" }).fill(german(day, "14:00"));
  await move.getByRole("textbox", { name: "Beginn" }).press("Tab");
  await move.getByRole("button", { name: "Sichern" }).click();
  await expect(move).toBeHidden();
  await page.getByRole("option", { name: "Woche" }).click();
  await expect(page).toHaveURL(/view=week/);
  await expect(page.locator(".sapUiCalendarApp").filter({ hasText: title })).toBeVisible();
  expectClean(page);
});

test("Kunde bestätigt nur eigene Termine und sieht nichts Internes", async ({ page }) => {
  await login(page, "mara@lindental.example");
  await expect(page.getByRole("button", { name: /Zeiterfassung/ })).toHaveCount(0);
  await expect(page.getByText("Disposition")).toHaveCount(0);
  await page.goto("/#/orders");
  await expect(page.getByRole("gridcell", { name: /Bondrucker/ })).toBeVisible();
  await expect(page.getByRole("gridcell", { name: /WLAN/ })).toHaveCount(0);
  await expect(page.getByText("Verantwortlich")).toHaveCount(0);
  await accessible(page);
  await page.getByRole("gridcell", { name: /Bondrucker/ }).click();
  await expect(heading(page, "Bondrucker in der Filiale prüfen")).toBeVisible();
  for (const hidden of ["Positionen", "Aufgaben und Checkliste", "Interne Notiz", "Priorität"]) await expect(page.getByText(hidden, { exact: true })).toHaveCount(0);
  const confirm = page.getByRole("button", { name: "Termin bestätigen" });
  if (await confirm.isVisible()) await confirm.click();
  await expect(page.getByText("Vom Kunden bestätigt")).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test.describe("Smartphone", () => {
test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
test("Mein Tag ist auf dem Smartphone bedienbar", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/my-day");
  await expect(heading(page, "Mein Tag")).toBeVisible();
  await expect(page.getByText("Einsätze", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await accessible(page, ["[id$=sideNav]"]); // ausgeblendetes Seitenmenü
  expectClean(page);
});
});

test("Ticket und Partner zeigen Aufträge; Vorlagen und Abwesenheiten lassen sich pflegen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/tickets");
  await page.getByRole("gridcell", { name: /INC-100001/ }).first().click();
  await expect(page.getByRole("gridcell", { name: /Bondrucker in der Filiale prüfen/ })).toBeVisible();
  await page.getByRole("button", { name: "Auftrag anlegen" }).click();
  await expect(field(page, "Titel")).not.toHaveValue("");
  await page.keyboard.press("Escape");
  await page.goto("/#/field-service");
  await page.locator("[id$=templates]").getByRole("button", { name: "Hinzufügen" }).click();
  const form = dialog(page, "Checklisten-Vorlage");
  const name = unique("Vorlage");
  await fill(form, "Name", name);
  await fill(form, "Punkte", "!Sichtprüfung\nFunktionstest");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("gridcell", { name })).toBeVisible();
  await accessible(page);
  expectClean(page);
});
