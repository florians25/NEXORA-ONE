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
  await expect(portalFiles(page).getByRole("button", { name: "Foto Büro.png" })).toBeVisible();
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
  await expect(portalFiles(page).getByRole("button", { name: "Foto Büro.png" })).toBeVisible();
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
  await page.getByRole("alertdialog").getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("Mitgelieferter Text")).toBeVisible();

  await page.getByRole("tab", { name: "Eskalation" }).click();
  await page.getByRole("button", { name: "Stufe hinzufügen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("spinbutton").fill("45");
  await page.keyboard.press("Tab");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("row", { name: /45 min vor der Frist/ }).click();
  await dialog.getByRole("button", { name: "Löschen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK", exact: true }).click();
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
  // Der gesicherte Stand lädt nach und kann eine zu frühe Eingabe überschreiben
  await expect(async () => {
    await settle.fill("5");
    await page.keyboard.press("Tab");
    await expect(save).toBeEnabled({ timeout: 1_000 });
  }).toPass();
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

test("Postfach verbinden: Angaben sichern, Rückkehr vom Anbieter, erst der Verbindungstest gilt als verbunden", async ({ page }) => {
  // Statt des Anbieters antwortet eine Ersatzseite; die Person bricht dort ab, daher spricht auch der Server mit niemandem
  await page.context().route("https://login.microsoftonline.com/**", (route) => {
    const url = new URL(route.request().url()), target = new URL(url.searchParams.get("redirect_uri")!);
    expect(url.pathname).toBe("/firma.example/oauth2/v2.0/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    target.search = new URLSearchParams({ state: url.searchParams.get("state")!, error: "access_denied" }).toString();
    return route.fulfill({ contentType: "text/html", body: `<a href="${target.href.replaceAll("&", "&amp;")}">Abbrechen</a>` });
  });
  const main = page.locator("[id$=tabs-content]");
  const save = async (secret: string) => {
    await main.getByRole("textbox", { name: "Client-Kennung" }).fill(unique("kennung"));
    if (secret) await main.locator("input[type=password]").fill(secret);
    await main.getByRole("button", { name: "Sichern" }).click();
  };
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/communication/account");
  await expect(main.getByText("Verbunden ist das Postfach erst")).toBeVisible();
  await main.getByRole("textbox", { name: "Verzeichnis" }).fill("firma.example");
  await main.getByRole("textbox", { name: "Postfach" }).fill("service@suedwind.example");
  await save("");
  await expect(main.locator("input[type=password]")).toHaveAttribute("aria-invalid", "true");
  await save("nur-ein-test");
  await expect(main.getByText("Nicht verbunden")).toBeVisible();
  await expect(main.locator("input[type=password]")).toHaveValue("");
  await main.getByRole("button", { name: "Beim Anbieter anmelden" }).click();
  await page.getByRole("link", { name: "Abbrechen" }).click();
  await expect(page.getByRole("alertdialog").getByText("beim Anbieter abgebrochen")).toBeVisible();
  await expect(page).toHaveURL(/communication\/account$/);
  await page.getByRole("alertdialog").getByRole("button").first().click();
  await expect(main.getByText("Nicht verbunden")).toBeVisible();
  // Mit OAuth 2 stehen Server und Kennwort fest und verschwinden samt Beschriftung
  await page.goto("/#/communication/outgoing");
  await expect(main.getByText("Port", { exact: false }).first()).toBeVisible();
  await choose(page, "Anmeldung", { name: /Microsoft 365 oder Google/ });
  await expect(main.getByRole("link", { name: "Anmeldung verwalten" })).toBeVisible();
  await expect(main.locator("label:visible").filter({ hasText: /^(Server|Port|Kennwort)/ })).toHaveCount(0);
  await main.getByRole("button", { name: "Verwerfen" }).click();
  await page.goto("/#/communication/account");
  await expect(main.getByText("Nicht verbunden")).toBeVisible();

  // Darstellung der übrigen Zustände mit vorgegebener Antwort
  const show = async (state: object) => {
    await page.route("**/api/v1/communication/oauth", async (route) => { const res = await route.fetch(); await route.fulfill({ json: { ...(await res.json()), ...state } }); });
    await page.reload();
  };
  await show({ status: "connected", connectedAt: "2026-07-01T08:00:00Z", connectedBy: "Kim" });
  await expect(main.getByText("Zugriff erteilt, noch nicht vollständig geprüft")).toBeVisible();
  await expect(main.getByText("zeigt erst der Verbindungstest")).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForLoadState("networkidle");
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await show({ status: "reauth", error: "invalid_client" });
  await expect(main.getByText("Neu anmelden nötig")).toBeVisible();
  await expect(main.getByText("lehnt das Client-Geheimnis ab")).toBeVisible();
});

test("Rückläufer: Ticket, Ansprechpartner und Postausgang zeigen sie, vor dem Versand kommt eine Rückfrage", async ({ page }) => {
  // Erkennung und Zuordnung prüft mailbox.test.ts mit Ersatz-Mailserver; hier geht es um die Anzeige
  await login(page, "inhaber@nordlicht.example");
  const get = async (path: string) => (await (await page.request.get(path)).json()) as { value: Record<string, string>[] };
  const contact = (await get("/odata/v4/Contacts?$filter=Email ne ''&$top=50")).value.find((c) => c.Email)!, email = contact.Email!, since = "2026-07-01T08:00:00Z";
  let flags = [{ id: "00000000-0000-4000-8000-000000000001", address: email.toLowerCase(), code: "5.1.1", since }];
  await page.route("**/api/v1/communication/undeliverable?**", (route) => route.fulfill({ json: { value: flags } }));
  await page.route("**/api/v1/communication/undeliverable/*", (route) => { flags = []; return route.fulfill({ status: 204 }); });
  await page.route("**/api/v1/tickets/*/mail-problems", (route) => route.fulfill({ json: { undeliverable: [email.toLowerCase()], bounces: [{ recipient: "voll@example.com", kind: "failed", code: "5.2.2", at: since }] } }));
  await page.route("**/api/v1/communication/outbound**", (route) => route.fulfill({ json: { value: [{ id: "1", template: "customer_reply", audience: "customer", recipient: email, sentTo: email, subject: "Antwort", body: "Text", status: "sent", detail: "", bounce: "address", bounceCode: "5.1.1", bounceText: "550 User unknown", bouncedAt: since, createdAt: since }] } }));
  const axe = async () => {
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  };
  await page.goto("/#/communication/outgoing");
  await page.getByRole("row").filter({ hasText: "Adresse unzustellbar" }).click();
  await expect(page.getByRole("dialog").getByText("5.1.1 · 550 User unknown")).toBeVisible();
  await axe();
  await page.getByRole("dialog").getByRole("button", { name: "Schließen" }).click();

  const ticket = (await get("/odata/v4/Tickets?$filter=Status eq 'new' or Status eq 'open'&$top=1")).value[0] ?? (await get("/odata/v4/Tickets?$top=1")).value[0]!;
  await page.goto(`/#/tickets/${ticket.ID}`);
  await expect(page.getByText(`${email.toLowerCase()} ist unzustellbar.`)).toBeVisible();
  await expect(page.getByText("E-Mail an voll@example.com: Nicht zugestellt (5.2.2)")).toBeVisible();

  await page.goto(`/#/partners/${contact.PartnerID}`);
  const row = page.locator("[id$=contacts-tblBody] tr").filter({ hasText: email });
  await expect(row.getByText("Unzustellbar")).toBeVisible();
  await row.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("als unzustellbar gemeldet (5.1.1)")).toBeVisible();
  await axe();
  await dialog.getByRole("button", { name: "Adresse ist wieder erreichbar" }).click();
  await expect(dialog.getByText("als unzustellbar gemeldet")).toBeHidden();
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(row.getByText("Unzustellbar")).toBeHidden();

  // Der Server verlangt eine Bestätigung; ohne sie geht nichts hinaus
  const quote = (await get("/odata/v4/SalesDocuments?$filter=Kind eq 'quote' and Status eq 'sent'&$top=1")).value[0]!, sent: string[] = [];
  await page.route("**/api/v1/sales/documents/*/remind", (route) => {
    sent.push(route.request().postData()!);
    return route.request().postData()!.includes("confirmUndeliverable") ? route.fulfill({ json: { mailed: true } }) : route.fulfill({ status: 409, json: { error: { code: "MAIL_UNDELIVERABLE", message: "x" } } });
  });
  await page.goto(`/#/quotes/${quote.ID}`);
  const remind = async (answer: string) => {
    // Je nach Breite steht die Schaltfläche in der Kopfzeile oder im Menü „…“
    const start = page.getByRole("button", { name: "Nachfassen", exact: true }), more = page.locator("[id$=title-_actionsToolbar-overflowButton], .sapUxAPObjectPageHeaderContentActions, .sapFDynamicPageTitle").getByRole("button", { name: "Zusätzliche Optionen" }).filter({ visible: true }).first();
    await expect(start.or(more).first()).toBeVisible();
    if (!await start.isVisible()) await more.click();
    await start.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Nachfassen" }).click();
    await page.getByRole("alertdialog").filter({ hasText: "Trotzdem senden?" }).getByRole("button", { name: answer }).click();
  };
  await remind("Abbrechen");
  expect(sent).toEqual(["{}"]);
  await remind("Trotzdem senden");
  await expect.poll(() => sent).toEqual(["{}", "{}", '{"confirmUndeliverable":true}']);
});
