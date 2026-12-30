import { expect, test, type Page } from "@playwright/test";
import { expectClean, PASSWORD, problems, watch } from "./helpers";

/** Kasse unter /kasse/ und, wenn E2E_POS_URL gesetzt ist, als eigener Dienst (./nexora pos on) */
watch();
const signIn = async (page: Page, url: string, user = "inhaber@nordlicht.example") => {
  await page.goto(url);
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
};
/** Legt eine eigene Übungskasse an und öffnet sie, damit sich gleichzeitige Tests nicht stören */
async function openRegister(page: Page, code: string) {
  await page.getByRole("link", { name: "Einrichtung" }).first().click();
  await page.locator("#createRegister").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Kürzel/).fill(code);
  await dialog.getByLabel(/^Name/).fill(`Laden ${code}`);
  await dialog.getByRole("button", { name: "Kasse anlegen" }).click();
  await expect(page.getByRole("heading", { name: `${code} Laden ${code}` })).toBeVisible();
  await page.getByRole("link", { name: "Verkauf" }).click();
  await page.getByRole("button", { name: "Kasse öffnen" }).click();
  await expect(page.locator("#find")).toBeFocused();
}
const code = () => `T${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`.toUpperCase();
const line = (page: Page, name: string) => page.locator(".pos-lines li").filter({ hasText: name });

test("Verkaufen wie am Tresen: scannen, bar bezahlen, Bon, Storno, Abschluss", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  await expect(page.locator(".pos-training")).toContainText("Übungsbetrieb");
  await expectClean(page);
  // Der Scanner tippt den Code und schickt die Eingabetaste
  for (let i = 0; i < 2; i++) { await page.locator("#find").fill("412003"); await page.keyboard.press("Enter"); await expect(page.locator("#find")).toHaveValue(""); }
  await page.locator("#find").fill("412024");
  await page.keyboard.press("Enter");
  await expect(line(page, "Patchkabel")).toContainText("18,80");
  await expect(line(page, "Diagnosepauschale")).toContainText("46,41");
  await expect(page.locator(".pos-total strong")).toHaveText(/65,21/);
  // Neu laden verliert den Vorgang nicht
  await page.reload();
  await expect(page.locator(".pos-total strong")).toHaveText(/65,21/);
  await expect(page.locator("#payCash")).toBeEnabled();
  await page.keyboard.press("F8");
  const pay = page.getByRole("dialog");
  await pay.locator("#given").fill("50");
  await expect(pay.getByRole("button", { name: "Buchen" })).toBeDisabled();
  await pay.getByRole("button", { name: "100,00" }).click();
  await expect(pay.locator(".pos-due").last()).toContainText("34,79");
  await expectClean(page);
  await pay.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator(".pos-back")).toContainText("34,79");
  await expect(page.locator(".pos-bon-frame")).toContainText("ÜBUNG");
  await expectClean(page);
  // Gedruckt wird nur der Bon, auf eine Seite in Papierbreite
  await page.evaluate(() => { window.print = () => { document.body.dataset.printed = "1"; }; });
  await page.getByRole("button", { name: "Bon drucken" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed", "1");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".pos-print .pos-bon")).toBeVisible();
  await expect(page.locator("#app")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => { window.dispatchEvent(new Event("afterprint")); });
  await page.getByRole("button", { name: "Weiter", exact: true }).click();

  await page.getByRole("link", { name: "Belege" }).click();
  await page.getByRole("row", { name: /Verkauf/ }).getByRole("button").click();
  await page.getByRole("dialog").getByRole("button", { name: "Stornieren" }).click();
  await page.getByLabel(/Grund/).fill("Vertippt");
  await page.getByRole("dialog").getByRole("button", { name: "Stornieren" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("-65,21");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(page.getByRole("row", { name: /storniert/ })).toBeVisible();
  await expectClean(page);

  await page.getByRole("link", { name: "Kassentag" }).click();
  await page.locator("#move").click();
  await page.getByLabel(/Was geschieht/).selectOption("transit_in");
  await page.getByLabel(/Betrag/).fill("20,50");
  await page.getByRole("dialog").getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator("#inRegister")).toContainText("20,50");
  await expectClean(page);
  await page.locator("#closeDay").click();
  await page.getByRole("button", { name: /Scheine und Münzen/ }).click();
  await page.getByLabel("20,00 €", { exact: true }).fill("1");
  await expect(page.locator("#difference")).toContainText("-0,50");
  await page.getByLabel(/Erklärung der Differenz/).fill("Münze verloren");
  await expectClean(page);
  await page.getByRole("button", { name: "Endgültig abschließen" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Kassenabschluss Z 1");
  await page.getByRole("dialog").getByRole("button", { name: "Schließen" }).first().click();
  await expect(page.getByRole("button", { name: "Kasse öffnen" })).toBeVisible();
});

test("Nur mit Tasten: Warengruppe, Menge, Rabatt, Storno, Artikelnummer, bar", async ({ page }) => {
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  const pad = page.locator(".pos-keypad-wide"), type = async (keys: string[]) => { for (const k of keys) await pad.getByRole("button", { name: k, exact: true }).click(); };
  const group = (name: string) => page.getByRole("navigation", { name: "Warengruppen" }).getByRole("button", { name }), tile = (name: string) => page.locator(".pos-tiles button").filter({ hasText: name });
  await group("Netzwerk").click();
  await expect(tile("Diagnosepauschale")).toHaveCount(0);
  await type(["1", "2"]);
  await page.locator("#keyTimes").click();
  await expect(page.locator(".pos-entry")).toContainText("12 ×");
  await tile("Patchkabel").click();
  await expect(line(page, "Patchkabel")).toContainText("112,81");
  await page.locator("#keyLess").click();
  await page.locator("#keyLess").click();
  await expect(line(page, "Patchkabel")).toContainText("94,01");
  await type(["1", "0"]);
  await page.locator("#keyDiscount").click();
  await expect(line(page, "Patchkabel")).toContainText("10 % Rabatt");
  await expect(line(page, "Patchkabel")).toContainText("94,01"); // voller Betrag, der Rabatt steht darunter
  await expect(line(page, "Patchkabel")).toContainText("−9,40");
  await expect(page.locator(".pos-total")).toContainText("84,61");
  // Artikel über die Nummer, dann die markierte Zeile wieder entfernen
  await type(["4", "1", "2", "00", "5"]);
  await page.locator("#keyNumber").click();
  await expect(line(page, "Wärmeleitpaste").getByRole("button")).toHaveAttribute("aria-current", "true");
  await expectClean(page);
  await page.locator("#keyRemove").click();
  await expect(line(page, "Wärmeleitpaste")).toHaveCount(0);
  // Der Scanner schreibt nach jeder Taste weiter ins Suchfeld
  await expect(page.locator("#find")).toBeFocused();
  await type(["9", "0"]);
  await expect(page.locator("#payCash")).toBeEnabled();
  await page.locator("#payCash").click();
  const pay = page.getByRole("dialog");
  await expect(pay.locator("#given")).toHaveValue("90");
  await expect(pay.locator(".pos-due").last()).toContainText("5,39");
  await pay.locator("#givenClear").click();
  for (const k of ["1", "00"]) await pay.getByRole("group", { name: "Ziffernblock" }).getByRole("button", { name: k, exact: true }).click();
  await pay.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator(".pos-back")).toContainText("15,39");
});

test("Seriennummer, Kunde und klare Hinweise", async ({ page }) => {
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  // Nicht vorrätig: Der Hinweis nennt den Artikel, bezahlen geht nicht
  await page.locator("#find").fill("412021");
  await page.keyboard.press("Enter");
  await expect(page.locator(".pos-foot")).toContainText("„Fixiereinheit MX 450“ ist nicht vorrätig");
  await expect(page.locator("#payCash")).toBeDisabled();
  problems.get(page)!.length = 0; // die Absage des Servers ist gewollt
  await page.getByRole("button", { name: "Vorgang abbrechen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Vorgang abbrechen" }).click();
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Bon");
  // Mehrere Treffer: Es wird nichts geraten, die Auswahl steht in der Liste
  await page.locator("#find").fill("Arbeitsplatz");
  await page.keyboard.press("Enter");
  await expect(page.locator(".pos-goods").getByText("Einrichtung je Arbeitsplatz")).toBeVisible();
  await expect(page.locator(".pos-goods").getByText("Patchkabel")).toHaveCount(0);
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Bon");
  for (let i = 0; i < 2; i++) { await page.locator("#find").fill("412008"); await page.keyboard.press("Enter"); await expect(page.locator("#find")).toHaveValue(""); }
  await expect(page.locator(".pos-foot")).toContainText("Über 250 €");
  await expect(page.locator("#payCard")).toBeDisabled();
  await page.locator("#customer").click();
  await page.getByRole("dialog").getByRole("searchbox").fill("Lindental");
  await expectClean(page);
  await page.getByRole("button", { name: "Bäckerei Lindental GmbH übernehmen" }).click();
  await expect(page.locator("#customer")).toContainText("Bäckerei Lindental");
  await page.locator("#payCard").click();
  await expect(page.getByRole("dialog")).toContainText("am Kartengerät");
  await page.getByRole("button", { name: "Zahlung ist erfolgt" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Bäckerei Lindental GmbH");
});

test("Ohne Recht kein Zugang; das Menü der Anwendung führt zur Kasse", async ({ page }) => {
  await signIn(page, "/kasse/", "technik@nordlicht.example");
  await expect(page.getByText("darf die Kasse nicht bedienen")).toBeVisible();
  await page.getByRole("button", { name: "Abmelden" }).click();
  // Erst wenn der Server abgemeldet hat: Ein früheres Neuladen bräche die Anfrage ab
  await expect(page.getByRole("textbox", { name: "E-Mail" })).toBeVisible();
  await signIn(page, "/kasse/", "vertrieb@nordlicht.example");
  await expect(page.getByRole("link", { name: "Kassentag" })).toBeVisible();
  // Einrichten darf nur, wer Kassen verwaltet
  await expect(page.getByRole("link", { name: "Einrichtung" })).toHaveCount(0);
  await page.goto("/");
  await expect(page.locator("[id$='posNav'] a[href='/kasse/'], a[href='/kasse/']").first()).toBeAttached();
});

test("Als eigener Dienst unter eigener Adresse", async ({ page }) => {
  const url = process.env.E2E_POS_URL;
  test.skip(!url, "E2E_POS_URL fehlt");
  await signIn(page, `${url}/`);
  await openRegister(page, code());
  await page.locator("#find").fill("412024");
  await page.keyboard.press("Enter");
  await page.locator("#payCash").click();
  await page.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("46,41");
  expect(problems.get(page)).toEqual([]);
});

test("Freie Position, eigener Text, Sperre mit PIN, Bon scannen und Auswertung", async ({ page }) => {
  test.setTimeout(120_000);
  const own = code();
  await signIn(page, "/kasse/");
  await openRegister(page, own);
  await page.locator("#freeLine").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(dialog.getByText("Bitte ausfüllen").first()).toBeVisible();
  await page.locator("#lineName").fill("Kleinteile");
  await page.locator("#lineQuantity").fill("2");
  await page.locator("#linePrice").fill("11,90");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(line(page, "Kleinteile")).toContainText("23,80");
  await page.locator("#find").fill("412024");
  await page.keyboard.press("Enter");
  await expect(line(page, "Diagnosepauschale")).toBeVisible();
  await page.locator("#editLine").click();
  await page.locator("#lineName").fill("Diagnose Drucker");
  await page.locator("#linePrice").fill("35,70");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(line(page, "Diagnose Drucker")).toContainText("35,70");
  await expect(page.locator(".pos-total strong")).toHaveText(/59,50/);

  // Sperren: erst PIN festlegen, danach verdeckt die Sperre den Vorgang und gibt ihn unverändert zurück
  await page.locator("#ownPin").click();
  await page.locator("#pin").fill("4711");
  await page.locator("#pinAgain").fill("4711");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("dialog", { name: "PIN und Sperre" })).toBeHidden();
  await page.keyboard.press("F4");
  await expect(page.getByRole("heading", { name: "Kasse gesperrt" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Kasse gesperrt" })).toBeVisible();
  await expect(page.locator(".pos-lines")).toHaveCount(0);
  await page.keyboard.type("0815");
  await page.locator("#unlock").click();
  await expect(page.getByText("Die PIN stimmt nicht.")).toBeVisible();
  // Die Absage der falschen PIN ist gewollt
  expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^422 .*\/cash\/unlock$/)]);
  await page.keyboard.type("4711");
  await page.keyboard.press("Enter");
  await expect(page.locator(".pos-total strong")).toHaveText(/59,50/);

  await expect(page.locator("#payCard")).toBeEnabled();
  await page.keyboard.press("F9");
  await dialog.getByRole("button", { name: "Zahlung ist erfolgt" }).click();
  await expect(page.locator(".pos-code")).toContainText(`${own}-2`);
  await expect(page.locator(".pos-bon-frame")).toContainText("Diagnose Drucker");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.locator("#find").fill(`${own}-2`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Beleg.*2/ })).toBeVisible();
  await dialog.getByRole("button", { name: /schließen/i }).first().click();
  await page.getByRole("link", { name: "Auswertung" }).click();
  await expect(page.locator("#reportRevenue")).toContainText("59,50");
  await expectClean(page);
});

test("Positionsrabatt, Gesamtrabatt, Kundenanzeige und Bon aufs Handy", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  const free = async (name: string, price: string) => {
    await page.locator("#freeLine").click();
    await page.locator("#lineName").fill(name);
    await page.locator("#linePrice").fill(price);
    await page.getByRole("dialog").getByRole("button", { name: "Übernehmen" }).click();
  };
  const display = await context.newPage();
  await display.goto("/kasse/#/display");
  await expect(display.locator(".pos-welcome")).toBeVisible();
  await free("Tasche", "119,00");
  await free("Kabelbinder", "11,90");
  await page.locator(".pos-lines li").filter({ hasText: "Tasche" }).getByRole("button").click();

  await expect(page.locator(".pos-total strong")).toHaveText(/130,90/);

  // Position in Euro: Was höher als der Betrag ist, lehnt die Maske ab
  const dialog = page.getByRole("dialog");
  await page.locator("#discountLine").click();
  await dialog.getByText("Euro", { exact: true }).click();
  await page.locator("#discountValue").fill("120");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(dialog.getByText(/höchstens 119,00/)).toBeVisible();
  await expectClean(page);
  await page.locator("#discountValue").fill("19");
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(line(page, "Tasche")).toContainText("−19,00");
  await expect(page.locator(".pos-total strong")).toHaveText(/111,90/);
  // Ganzer Bon in Prozent, danach geändert
  await page.locator("#discountAll").click();
  await dialog.getByRole("button", { name: "10 %" }).click();
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.locator(".pos-total strong")).toHaveText(/100,71/);
  await expect(page.locator(".pos-off")).toContainText("10 % auf alles");
  await expect(display.locator(".pos-display-off")).toContainText("30,19");
  await expect(display.locator(".pos-display-sum")).toContainText("100,71");
  await page.locator("#editOff").click();
  await dialog.getByRole("button", { name: "Rabatt entfernen" }).click();
  await expect(page.locator(".pos-total strong")).toHaveText(/111,90/);
  await page.locator("#discountAll").click();
  await dialog.getByText("Euro", { exact: true }).click();
  await page.locator("#discountValue").fill("11,90");
  await page.keyboard.press("Enter");
  await expect(page.locator(".pos-total strong")).toHaveText(/100,00/);
  await expectClean(page);

  await page.keyboard.press("F8");
  await page.locator("#given").fill("150");
  const [link] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/link")), dialog.getByRole("button", { name: "Buchen" }).click()]);
  await expect(page.locator(".pos-phone")).toBeVisible();
  await expect(page.locator(".pos-bon-frame")).toContainText("Rabatt gesamt");
  await expectClean(page);
  await expect(display.locator(".pos-display-qr svg")).toBeVisible();
  await expect(display.locator(".pos-display-sum")).toContainText("50,00");

  // Der Kunde ist nicht angemeldet
  const { url } = await link.json() as { url: string }, phone = await browser.newContext({ viewport: { width: 390, height: 844 } }), own = await phone.newPage();
  await own.goto(`/portal/${new URL(url).hash}`);
  await expect(own.getByRole("heading", { name: "Kassenbon" })).toBeVisible();
  await expect(own.locator(".nx-bon-sum")).toContainText("100,00");
  const [file] = await Promise.all([own.waitForEvent("download"), own.getByRole("button", { name: "Als PDF speichern" }).click()]);
  expect(file.suggestedFilename()).toMatch(/^Kassenbon .*\.pdf$/);
  await phone.close();

  // Der Code bleibt nach „Weiter“ stehen, bis der nächste Kunde dran ist
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(display.locator(".pos-display-qr svg")).toBeVisible();
  await free("Neu", "5,00");
  await expect(display.locator(".pos-display-qr")).toHaveCount(0);
  await expect(display.locator(".pos-display-sum")).toContainText("5,00");
});
