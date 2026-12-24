import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { expectClean, field, heading, internal, login, portalLogin, problems, unique, watch } from "./helpers.ts";

watch();
const second = async (browser: Browser) => (await browser.newContext({ locale: "de-DE" })).newPage();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");

async function report(page: Page, title: string) {
  await page.getByRole("button", { name: "Anliegen melden" }).click();
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Siehe Bild.");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Absenden" }).click();
  await expect(heading(page, title)).toBeVisible();
}
async function choose(page: Page, label: string, option: { name: string | RegExp; exact?: boolean }) {
  await page.getByRole("combobox", { name: label }).focus();
  await page.keyboard.press("F4");
  await page.getByRole("option", option).click();
}
const bellOf = (page: Page) => page.locator("button[id$=main--bell]");
const files = (page: Page) => page.getByRole("grid", { name: /^Dateien/ });
const portalFiles = (page: Page) => page.getByRole("list", { name: /^Dateien \(/ });

test("Dateien und Glocke: Kunde hängt an, Technik wird benachrichtigt, Internes bleibt intern", async ({ page, browser }) => {
  test.setTimeout(60_000); // wartet auf den Hintergrunddienst
  const title = unique("Fehlermeldung am Drucker");
  await portalLogin(page, "mara@lindental.example");
  await report(page, title);

  // Abgelehnte Datei nennt den Grund und lässt sich entfernen
  await page.locator("[id$=filePicker] input[type=file], input[type=file][id*=filePicker]").setInputFiles({ name: "programm.exe", mimeType: "image/png", buffer: Buffer.from("MZ") });
  await expect(page.getByText("Dieser Dateityp ist nicht erlaubt")).toBeVisible();
  expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^415 /)]);
  await page.getByRole("button", { name: "Entfernen" }).click();

  await page.locator("input[type=file][id*=pendingPicker]").setInputFiles({ name: "Foto Büro.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("list", { name: "Dateien zur Nachricht" }).getByText("Foto Büro.png")).toBeVisible();
  await page.getByRole("textbox", { name: "Ihre Nachricht" }).fill("Hier das Foto.");
  await page.getByRole("button", { name: "Nachricht senden" }).click();
  await expect(portalFiles(page).getByRole("link", { name: "Foto Büro.png" })).toBeVisible();
  await expect(portalFiles(page).getByText("Ungeprüft")).toHaveCount(1); // genau einmal übertragen
  const url = internal(page);

  const tech = await second(browser);
  await login(tech, "technik@nordlicht.example");
  const bell = bellOf(tech);
  await expect(async () => {
    await tech.reload();
    await expect(bell).toHaveAccessibleName(/\d+ ungelesen/);
    await bell.click();
    await expect(tech.getByRole("dialog").getByText(new RegExp(title)).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 25_000 });
  await tech.getByRole("dialog").getByText(new RegExp(title)).first().click();
  await expect(heading(tech, title)).toBeVisible();
  expect(tech.url()).toBe(new URL(url, page.url()).href);

  await files(tech).getByRole("link", { name: "Foto Büro.png" }).click();
  await expect(tech.getByRole("dialog").getByRole("img", { name: "Foto Büro.png" })).toBeVisible();
  await tech.keyboard.press("Escape");

  // Ablegen mit der Maus; ohne Häkchen bleibt die Datei intern
  const transfer = await tech.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(["Zählerstand 7"], "messung.txt", { type: "text/plain" })); return d; });
  await tech.locator(".nxDropZone[id$=ticket--fileZone]").dispatchEvent("drop", { dataTransfer: transfer });
  await expect(files(tech).getByRole("row", { name: /messung\.txt/ })).toContainText("Intern");
  const [download] = await Promise.all([tech.waitForEvent("download"), files(tech).getByRole("link", { name: "messung.txt" }).click()]);
  expect(download.suggestedFilename()).toBe("messung.txt");

  await page.reload();
  await expect(portalFiles(page).getByRole("link", { name: "Foto Büro.png" })).toBeVisible();
  await expect(page.getByText("messung.txt")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Datei löschen" })).toHaveCount(0);

  await files(tech).getByRole("row", { name: /messung\.txt/ }).getByRole("button", { name: "Datei löschen" }).click();
  await tech.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
  await expect(tech.getByText("messung.txt")).toHaveCount(0);
  expectClean(page);
});

test("Benachrichtigungen: Einstellung bleibt erhalten, Filter steht in der Adresse", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await page.goto("/#/notifications");
  await expect(heading(page, "Benachrichtigungen")).toBeVisible();
  const box = page.getByRole("checkbox", { name: "Neue Datei: In der Anwendung" });
  const before = await box.isChecked();
  await Promise.all([page.waitForResponse((r) => r.url().includes("notification-preferences/ticket_file")), box.click()]);
  await page.reload();
  await expect(box).toBeChecked({ checked: !before });
  await choose(page, "Anzeigen", { name: "Nur ungelesene" });
  await expect(page).toHaveURL(/unread=true/);
  expectClean(page);
});

test("Einstellungen: Versandart, Vorlage mit Vorschau, Eskalation, Aufgaben", async ({ page }) => {
  // Alles nacheinander: die Einstellungen gelten für den ganzen Mandanten
  test.setTimeout(60_000);
  await login(page, "inhaber@suedwind.example");
  await page.getByRole("treeitem", { name: "Verwaltung", exact: true }).click();
  await page.getByRole("treeitem", { name: "Kommunikation" }).click();
  await expect(page).toHaveURL(/communication\/outgoing/);
  const save = page.getByRole("button", { name: "Sichern" });
  await expect(page.getByRole("combobox", { name: "Versandart" })).toBeVisible();
  await field(page, "Absenderadresse").fill("keine-adresse");
  await page.keyboard.press("Tab");
  await save.click();
  await expect(field(page, "Absenderadresse")).toHaveAttribute("aria-invalid", "true");
  problems.get(page)!.length = 0; // die 422 ist hier erwartet
  await choose(page, "Versandart", { name: "Nur aufzeichnen" });
  await field(page, "Absenderadresse").fill("service@suedwind.example");
  await page.locator("[id*=outgoingForm] input[type=password]").fill("nur-hier-sichtbar");
  await page.keyboard.press("Tab");
  await save.click();
  await expect(page.getByText("E-Mails erscheinen unten in der Liste")).toBeVisible();
  await expect(page.getByPlaceholder("Hinterlegt, zum Ändern neu eingeben")).toHaveValue("");
  await expect(save).toBeDisabled();

  await page.getByRole("tab", { name: "Vorlagen" }).click();
  await expect(page.getByText("INC-100001 eingegangen: Drucker reagiert nicht")).toBeVisible();
  const subject = page.getByRole("textbox", { name: "Betreff" });
  await subject.fill("Danke für {{ticket.nummer}}");
  await expect(page.getByText("unbekannten Platzhalter")).toBeVisible();
  problems.get(page)!.length = 0;
  await subject.fill("Danke für {{ticket.number}}");
  await expect(page.getByRole("heading", { name: "Danke für INC-100001" })).toBeVisible();
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Eigener Text")).toBeVisible();
  await page.getByRole("button", { name: "Mitgelieferten Text wiederherstellen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(page.getByText("Mitgelieferter Text")).toBeVisible();

  await page.getByRole("tab", { name: "Eskalation" }).click();
  await page.getByRole("button", { name: "Stufe hinzufügen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("spinbutton").fill("45");
  await page.keyboard.press("Tab");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("row", { name: /45 min vor der Frist/ }).click();
  await dialog.getByRole("button", { name: "Löschen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(page.getByRole("row", { name: /45 min vor der Frist/ })).toHaveCount(0);

  await page.getByRole("tab", { name: "Aufgaben" }).click();
  await expect(page.getByRole("row", { name: /Neues Ticket melden/ }).first()).toBeVisible();
  await choose(page, "Status", { name: /^Fehlgeschlagen/ });
  await expect(page).toHaveURL(/jobs\/?\?status=failed/);

  await page.getByRole("tab", { name: "Postausgang" }).click();
  await choose(page, "Versandart", { name: "Aus", exact: true });
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Es werden keine E-Mails erzeugt.")).toBeVisible();
  expectClean(page);
});

test("Technik sieht nur die Prüfablage", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/communication/outgoing");
  await expect(page).toHaveURL(/communication\/review/);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByText("Nichts zu prüfen")).toBeVisible();
  expectClean(page);
});

test("Ereignisse: Einstellung sichern, Termin melden, Kunde öffnet ihn aus dem Portal", async ({ page, browser }) => {
  test.setTimeout(90_000); // wartet auf den Hintergrunddienst
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/communication/notices");
  const settle = page.getByRole("spinbutton", { name: /^Ruhezeit nach einer Änderung/ }), save = page.getByRole("button", { name: "Sichern" }), reminder = page.getByRole("checkbox", { name: "Erinnerung vor dem Termin" });
  await expect(reminder).toBeChecked();
  await expect(save).toBeDisabled();
  await settle.fill("0");
  await page.keyboard.press("Tab");
  await reminder.click();
  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(settle).toHaveValue("0");
  await expect(reminder).not.toBeChecked();
  await reminder.click();
  await save.click();
  await expect(save).toBeDisabled();

  // Alle Vorlagen und Platzhalter haben Bezeichnungen
  await page.getByRole("tab", { name: "Vorlagen" }).click();
  await choose(page, "Vorlage", { name: "Kunde: Termin verschoben" });
  await expect(page.getByRole("heading", { name: /^Termin verschoben: Dienstag, 5\. Oktober 2027/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "{{visit.previous}}" })).toBeVisible();

  const title = unique("Kasse tauschen"), token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const headers = { Origin: new URL(page.url()).origin, "X-CSRF-Token": token }, get = async (url: string) => ((await (await page.request.get(url)).json()) as { value: { ID: string }[] }).value[0]!.ID;
  const partner = await get("/odata/v4/BusinessPartners?$filter=startswith(Name,'Bäckerei')"), contact = await get(`/odata/v4/Contacts?$filter=PartnerID eq ${partner} and Email eq 'mara@lindental.example'`), tech = await get("/odata/v4/Agents?$filter=startswith(DisplayName,'Alex')");
  const order = (await (await page.request.post("/odata/v4/ServiceOrders", { headers, data: { PartnerID: partner, ContactID: contact, Title: title, Type: "onsite" } })).json()) as { ID: string };
  expect((await page.request.post(`/api/v1/service-orders/${order.ID}/appointments`, { headers, data: { technicianIds: [tech], startsAt: "2027-12-07T09:00:00+01:00", endsAt: "2027-12-07T10:00:00+01:00", overrideReason: "Test" } })).status()).toBe(201);

  const mara = await second(browser);
  await portalLogin(mara, "mara@lindental.example");
  await expect(async () => { await mara.goto("/portal/#/notifications"); await mara.reload(); await expect(mara.getByText(title).first()).toBeVisible({ timeout: 2000 }); }).toPass({ timeout: 30_000 });
  await expect(mara.getByText(/Neuer Termin: Di\.?, 07\.12\.2027 09:00 – 10:00/).first()).toBeVisible();
  await mara.getByText(title).first().click();
  await expect(mara).toHaveURL(new RegExp(`visits/${order.ID}`));
  await mara.context().close();

  const alex = await second(browser);
  await login(alex, "technik@nordlicht.example");
  await alex.goto("/#/notifications");
  await expect(alex.getByText(/Einsatz zugewiesen bei Bäckerei Lindental GmbH: Di\.?, 07\.12\.2027 09:00 – 10:00/).first()).toBeVisible();
  await alex.getByText(title).first().click();
  await expect(alex).toHaveURL(new RegExp(`orders/${order.ID}`));
  await alex.context().close();

  await page.goto("/#/communication/notices");
  await settle.fill("5");
  await page.keyboard.press("Tab");
  await save.click();
  await expect(save).toBeDisabled();
  expectClean(page);
});

const TABS = ["outgoing", "incoming", "review", "notices", "templates", "escalation", "jobs"];
for (const scheme of ["light", "dark"] as const)
  test(`Barrierefreiheit (axe, WCAG 2.2 AA), Kommunikation, Darstellung ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme });
    const findings: string[] = [];
    const scan = async (where: string) => {
      await page.waitForLoadState("networkidle");
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      findings.push(...violations.map((v) => `${where}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`));
    };
    await login(page, "inhaber@suedwind.example");
    for (const tab of TABS) {
      await page.goto(`/#/communication/${tab}`);
      await expect(page.locator(`[id$=tabs-content] table, [id$=tabs-content] textarea, [id$=settleMinutes]`).filter({ visible: true }).first()).toBeVisible();
      await scan(tab);
    }
    await page.goto("/#/communication/escalation");
    await page.getByRole("button", { name: "Stufe hinzufügen" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await scan("Stufe");
    await page.keyboard.press("Escape");
    await page.goto("/#/notifications");
    await expect(heading(page, "Benachrichtigungen")).toBeVisible();
    await scan("Benachrichtigungen");
    await bellOf(page).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await scan("Glocke");
    expect(findings).toEqual([]);
  });

test("Smartphone: Kommunikation, Benachrichtigungen und Dateien ohne waagerechtes Scrollen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "inhaber@suedwind.example");
  for (const [hash, title] of [["communication/outgoing", "Kommunikation"], ["communication/templates", "Kommunikation"], ["communication/notices", "Kommunikation"], ["communication/jobs", "Kommunikation"], ["notifications", "Benachrichtigungen"]] as const) {
    await page.goto(`/#/${hash}`);
    await expect(heading(page, title)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  expectClean(page);
});
