import { expect, test, type Page } from "@playwright/test";
import { expectClean, PASSWORD, problems, submitLogin, watch } from "./helpers";

/** Kasse unter /kasse/ und, wenn E2E_POS_URL gesetzt ist, als eigener Dienst (./nexora pos on) */
watch();
const signIn = async (page: Page, url: string, user = "inhaber@nordlicht.example") => {
  await page.goto(url);
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await submitLogin(page);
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
/** Der Drucker des Tests: hebt den Text jedes Papiers auf und meldet sich wie ein geschlossenes Druckfenster */
const printer = (page: Page) => page.addInitScript(() => {
  const papers: string[] = []; Object.assign(window, { papers });
  window.print = () => { papers.push([...document.querySelectorAll(".pos-print .pos-bon > *")].map((x) => x.textContent).join("\n")); setTimeout(() => window.dispatchEvent(new Event("afterprint"))); };
});
/** Wartet auf ein Papier und liefert seinen Text */
const paper = async (page: Page, text: RegExp) => { let found: string | undefined; await expect.poll(async () => { found = (await page.evaluate(() => (window as unknown as { papers: string[] }).papers)).find((x) => text.test(x)); return !!found; }, { message: `Papier ${String(text)}` }).toBe(true); return found!; };
const scan = async (page: Page, value: string) => { await page.locator("#find").fill(value); await page.keyboard.press("Enter"); };
const toSale = async (page: Page) => { await page.getByRole("link", { name: "Verkauf", exact: true }).click(); await expect(page.locator("#payCash, #payNone")).toBeVisible(); };
const next = (page: Page) => page.getByRole("button", { name: "Weiter", exact: true }).click();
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
  await page.getByRole("button", { name: "Bon drucken", exact: true }).click();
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

test("Gutschein verkaufen, prüfen, einlösen, sperren; Rückgabe als Gutschein und Geschenkbon", async ({ page, context }) => {
  test.setTimeout(150_000);
  await printer(page);
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  const dialog = page.getByRole("dialog");
  await page.locator("#voucherSell").click();
  await dialog.getByRole("button", { name: "50,00" }).click();
  await expectClean(page);
  await dialog.getByRole("button", { name: "Übernehmen" }).click();
  await expect(line(page, "Gutschein")).toContainText("50,00");
  await expect(page.locator("#payCash")).toBeEnabled();
  await page.keyboard.press("F8");
  // Mit einem Gutschein lässt sich kein Gutschein bezahlen
  await expect(dialog.locator("#payVoucher")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Buchen" }).click();
  const voucher = (/(\d{4} ){3}\d{4}$/m.exec(await paper(page, /50,00/)) ?? [""])[0].replace(/ /g, "");
  expect(voucher).toMatch(/^\d{16}$/);
  await next(page);

  // Im Zahlfenster einlösen: Der Rest wird bar bezahlt, das Rückgeld steht in Scheinen und Münzen da
  const display = await context.newPage();
  await display.goto("/kasse/#/display");
  for (let i = 0; i < 2; i++) { await scan(page, "412024"); await expect(page.locator("#find")).toHaveValue(""); }
  await expect(page.locator(".pos-total strong")).toHaveText(/92,82/);
  await page.keyboard.press("F8");
  await dialog.locator("#payVoucher").click();
  await dialog.locator("#voucherCode").fill(voucher);
  await page.keyboard.press("Enter");
  await expect(dialog.locator(".pos-topay")).toContainText("42,82");
  await expect(dialog.locator(".pos-redeemed")).toContainText("50,00");
  await expect(display.locator(".pos-display-sum")).toContainText("42,82");
  await expect(display.locator(".pos-display-sum")).toContainText("−50,00");
  await dialog.getByRole("group", { name: "Gegeben" }).getByRole("button", { name: "50,00" }).click();
  await expect(dialog.locator(".pos-due").last()).toContainText("7,18");
  await expect(dialog.locator(".pos-pieces li")).toHaveText([/1 ×5/, /1 ×2/, /1 ×10/, /1 ×5/, /1 ×2/, /1 ×1/]);
  await expectClean(page);
  await dialog.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator(".pos-back")).toContainText("7,18");
  await expect(page.locator(".pos-bon-frame")).toContainText("Restguthaben 0,00");
  await page.locator("#giftBon").click();
  expect(await paper(page, /Geschenk/i)).not.toContain("46,41");
  await expectClean(page);
  await next(page);

  // Leer ist leer: gescannt sagt die Kasse es sofort
  await scan(page, voucher);
  await expect(page.locator(".pos-goods")).toContainText("aufgebraucht");

  // Ein Stück zurück, das Geld als neuer Gutschein
  await page.getByRole("link", { name: "Belege" }).click();
  await page.getByRole("row", { name: /42,82/ }).getByRole("button").click();
  await dialog.getByRole("button", { name: "Rückgabe einzelner Artikel" }).click();
  await dialog.getByLabel(/Diagnosepauschale/).fill("1");
  await dialog.getByLabel(/Grund/).fill("Passt nicht");
  await dialog.getByText("Gutschein", { exact: true }).click();
  await expectClean(page);
  await dialog.getByRole("button", { name: "Rückgabe buchen" }).click();
  const second = (/(\d{4} ){3}\d{4}$/m.exec(await paper(page, /GUTSCHEIN[^]*46,41|Gutschein[^]*46,41/)) ?? [""])[0].replace(/ /g, "");
  expect(second).not.toBe(voucher);
  await next(page);

  // Guthaben prüfen, sperren; gesperrt löst ihn niemand ein
  await page.getByRole("link", { name: "Gutscheine" }).click();
  await expectClean(page);
  await page.locator("#balanceCode").fill(second);
  await page.keyboard.press("Enter");
  await expect(page.locator("#voucherBalance")).toContainText("46,41");
  await page.locator("#voucherBlock").click();
  await dialog.locator("#voucherNote").fill("Verloren gemeldet");
  await dialog.getByRole("button", { name: "Sperren" }).click();
  await expect(page.locator(".pos-side")).toContainText("gesperrt");
  await expectClean(page);
  await toSale(page);
  await scan(page, "412024");
  await expect(page.locator(".pos-total strong")).toHaveText(/46,41/);
  await page.locator("#voucherRedeem").click();
  await dialog.locator("#voucherCode").fill(second);
  await dialog.locator("#voucherTake").click();
  await expect(dialog).toContainText("gesperrt");
  expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^422 .*\/preview$/)]);
  await dialog.getByRole("button", { name: /Abbrechen|Schließen/ }).first().click();
  await page.getByRole("link", { name: "Gutscheine" }).click();
  await page.locator("#balanceCode").fill(second);
  await page.keyboard.press("Enter");
  await page.locator("#voucherBlock").click();
  await dialog.getByRole("button", { name: "Freigeben" }).click();
  await expect(page.locator(".pos-side")).toContainText("gültig");
  // Deckt der Gutschein alles, fließt kein Geld
  await toSale(page);
  await scan(page, second);
  await expect(page.locator(".pos-total strong")).toHaveText(/^0,00/);
  await page.locator("#payNone").click();
  await dialog.getByRole("button", { name: "Abschließen" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Gutschein");
});

test("Verkäuferplatz, Kaufzettel, Kasse und Warenausgabe", async ({ page }) => {
  test.setTimeout(150_000);
  await printer(page);
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  const dialog = page.getByRole("dialog");
  // Auskunft an der Kasse lässt den Bon, wie er ist
  await page.keyboard.press("F3");
  await scan(page, "412003");
  await expect(dialog).toContainText("9,40");
  await expect(dialog).toContainText("Lagerplatz");
  await dialog.getByRole("button", { name: /Abbrechen|Schließen/ }).first().click();
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Bon");

  await page.getByRole("link", { name: "Verkäuferplatz" }).click();
  await expect(page.locator("#makeSlip")).toBeVisible();
  await expectClean(page);
  await scan(page, "412003");
  await dialog.locator("#infoQuantity").fill("2");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Auf den Kaufzettel" }).click();
  await expect(line(page, "Patchkabel")).toContainText("18,80");
  await expect(page.locator("#makeSlip")).toBeEnabled();
  await page.keyboard.press("F8");
  await dialog.locator("#slipName").fill("Frau Sommer");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Kaufzettel drucken" }).click();
  await paper(page, /KAUFZETTEL|Kaufzettel/);
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Kaufzettel");

  // Ändern: zurück an den Verkäuferplatz, derselbe Zettel
  await page.getByRole("link", { name: "Kaufzettel", exact: true }).click();
  const row = page.getByRole("row", { name: /Frau Sommer/ }).first(), number = (await row.getByRole("button").textContent())!.trim();
  await row.getByRole("button").click();
  await expect(page.locator(".pos-side")).toContainText("Patchkabel");
  await expectClean(page);
  await page.locator("#slipEdit").click();
  await expect(page.locator(".pos-facts")).toContainText(number);
  await page.locator("#keyMore").click();
  await expect(page.locator(".pos-total strong")).toHaveText(/28,20/);
  await page.locator("#makeSlip").click();
  await dialog.getByText("Ausgabe im Lager").click();
  await dialog.getByRole("button", { name: "Kaufzettel drucken" }).click();
  await paper(page, /28,20/);

  // Kasse: gescannter Zettel steht auf dem Bon, der Abholschein kommt mit
  await toSale(page);
  await scan(page, number);
  await expect(line(page, "Patchkabel")).toContainText("28,20");
  await expect(page.locator(".pos-facts")).toContainText("Ausgabe im Lager");
  await expect(page.locator("#payCash")).toBeEnabled();
  await page.keyboard.press("F8");
  await dialog.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator("#pickupBon")).toBeVisible();
  const pickup = /(\S+) drucken/.exec((await page.locator("#pickupBon").textContent())!)![1]!;
  await paper(page, new RegExp(pickup));
  await next(page);

  // Warenausgabe: Der Abholschein gilt genau einmal
  await scan(page, pickup);
  await expect(page.getByRole("heading", { name: "Warenausgabe" })).toBeVisible();
  await expect(page.locator(".pos-side")).toContainText("Patchkabel");
  await page.locator("#handOut").click();
  await expect(page.locator(".pos-side")).toContainText("Bitte ausfüllen");
  await page.locator("#collectedBy").fill("Frau Sommer");
  await expectClean(page);
  await page.locator("#handOut").click();
  await expect(page.locator("#handOut")).toHaveCount(0);
  await expect(page.locator(".pos-side")).toContainText("ausgegeben");

  // Einmal kassiert ist er abgegolten: kein zweites Mal auf den Bon
  await toSale(page);
  await scan(page, number);
  await expect(page.locator(".pos-goods")).toContainText("schon abgegolten mit Beleg");
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Bon");
  await page.getByRole("link", { name: "Kaufzettel", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Kaufzettel" }).first()).toBeVisible();
  await expect(page.getByRole("row", { name: new RegExp(number) })).toHaveCount(0);

  // Verworfen lässt er sich auch nicht mehr kassieren
  await page.getByRole("link", { name: "Verkäuferplatz" }).click();
  await expect(page.locator("#makeSlip")).toBeVisible();
  await scan(page, "412003");
  await dialog.getByRole("button", { name: "Auf den Kaufzettel" }).click();
  await expect(page.locator("#makeSlip")).toBeEnabled();
  await page.keyboard.press("F8");
  await dialog.locator("#slipName").fill("Herr Winter");
  await dialog.getByRole("button", { name: "Kaufzettel drucken" }).click();
  await paper(page, /9,40/);
  await page.getByRole("link", { name: "Kaufzettel", exact: true }).click();
  const second = page.getByRole("row", { name: /Herr Winter/ }).first().getByRole("button"), discarded = (await second.textContent())!.trim();
  await second.click();
  await page.locator("#slipCancel").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.locator(".pos-side")).toContainText("verworfen");
  await toSale(page);
  await scan(page, discarded);
  await expect(page.locator(".pos-goods")).toContainText("wurde verworfen");
  await expect(page.locator(".pos-lines")).toContainText("Noch nichts auf dem Bon");
  await page.getByRole("link", { name: "Auswertung" }).click();
  await expect(page.locator("#vouchersOpen")).toBeVisible();
  await expectClean(page);
});

test("Für Kunden bestellen: Bestellschein, Anzahlung, Abholung", async ({ page }) => {
  test.setTimeout(150_000);
  await printer(page);
  await signIn(page, "/kasse/");
  await openRegister(page, code());
  const dialog = page.getByRole("dialog");
  await page.getByRole("link", { name: "Verkäuferplatz" }).click();
  await expect(page.locator("#makeSlip")).toBeVisible();
  await scan(page, "412005");
  await dialog.getByRole("button", { name: "Auf den Kaufzettel" }).click();
  await expect(page.locator("#makeOrder")).toBeEnabled();
  // Ohne Kunden fragt die Maske danach
  await page.keyboard.press("F9");
  await dialog.getByRole("searchbox").fill("Lindental");
  await page.getByRole("button", { name: "Bäckerei Lindental GmbH übernehmen" }).click();
  await expect(dialog).toContainText("Bäckerei Lindental GmbH");
  await dialog.locator("#orderNote").fill("Bitte anrufen");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Bestellen und drucken" }).click();
  await paper(page, /Bestellschein|BESTELLSCHEIN/);
  const side = page.locator(".pos-side");
  await expect(side.getByRole("heading", { name: /^Auftrag / })).toBeVisible();
  const number = (await side.getByRole("heading", { name: /^Auftrag / }).textContent())!.replace("Auftrag ", "");
  await expectClean(page);

  await page.locator("#orderDeposit").click();
  await dialog.locator("#depositAmount").fill("5");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Kassieren" }).click();
  await expect(page.locator(".pos-facts")).toContainText(number);
  await expect(page.locator(".pos-total strong")).toHaveText(/^5,00/);
  // Ein Artikel kommt zu einer Anzahlung nicht dazu
  await page.locator(".pos-tiles button").first().click();
  await expect(page.locator(".pos-lines li")).toHaveCount(1);
  await page.locator("#payCard").click();
  await dialog.getByRole("button", { name: "Zahlung ist erfolgt" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("5,00");
  await next(page);

  // Der Kunde kommt mit dem Bestellschein zurück
  await scan(page, number);
  // Im Übungsbetrieb ändert die Anzahlung den Auftrag nicht
  await expect(side).toContainText("abholbereit");
  await page.locator("#orderGive").click();
  await expectClean(page);
  await dialog.getByRole("button", { name: "Kassieren" }).click();
  await expect(page.locator(".pos-lines")).toContainText("Wärmeleitpaste");
  await expect(page.locator("#payCash")).toBeEnabled();
  await expectClean(page);
  await page.keyboard.press("F8");
  await dialog.getByRole("button", { name: "Buchen" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Wärmeleitpaste");
  await next(page);
});

test("Ladenpreise mit Aktion, Auskunft mit Garantie und Alternativen, Kaufnachweis ohne Bon", async ({ page }) => {
  test.setTimeout(150_000);
  const own = code(), dialog = page.getByRole("dialog");
  await signIn(page, "/kasse/");
  await openRegister(page, own);
  const berlin = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + days * 86_400_000));
  const price = async (article: string, gross: string, from: string, to: string) => {
    await page.locator("#priceNew").click();
    await dialog.getByRole("searchbox").fill(article);
    await dialog.getByRole("button", { name: new RegExp(article) }).click();
    await dialog.locator("#priceGross").fill(gross);
    await dialog.locator("#priceFrom").fill(from);
    await dialog.locator("#priceTo").fill(to);
    await dialog.locator("#priceNote").fill(own);
    await dialog.getByRole("button", { name: "Anlegen" }).click();
  };
  const row = page.getByRole("row", { name: new RegExp(own) });
  await page.getByRole("link", { name: "Ladenpreise" }).click();
  // 99,99 gibt es bei 19 % nicht: Die Maske nennt den Betrag, den die Kasse wirklich berechnet
  await price("412023", "99,99", berlin(0), berlin(7));
  await expect(page.getByText(/99,99\s€ ist mit der Umsatzsteuer nicht/)).toBeVisible();
  await expect(row).toContainText("109,48");
  await expectClean(page);
  const gross = /(?:99,98|100,00|100,01)/.exec((await row.textContent())!)![0];
  // Ein Paket hat keinen eigenen Preis; die Maske zeigt die Absage des Servers
  await price("412016", "1999,00", berlin(0), "");
  const refusal = page.getByRole("alertdialog");
  await expect(refusal).toContainText("Paket");
  await refusal.getByRole("button").last().click();
  expect(problems.get(page)!.splice(0)).toEqual([expect.stringMatching(/^422 .*\/prices$/)]);
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  // Geplant und wieder entfernt
  await price("412009", "35,70", berlin(3), berlin(5));
  await expect(row).toContainText("geplant");
  await row.getByRole("button", { name: /Entfernen/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Entfernen" }).click();
  await expect(row).toHaveCount(0);

  await toSale(page);
  const tile = page.locator(".pos-tiles button").filter({ hasText: "Werkstattarbeit" });
  await expect(tile).toContainText("Aktion bis");
  await expect(tile.locator("s")).toContainText("109,48");
  await page.keyboard.press("F3");
  await scan(page, "412023");
  await expect(dialog.locator(".pos-offer")).toContainText("statt 109,48");
  await expectClean(page);
  await dialog.getByRole("button", { name: "Auf den Bon" }).click();
  await expect(line(page, "Werkstattarbeit")).toContainText(gross);
  await expect(page.locator("#payCard")).toBeEnabled();
  await page.keyboard.press("F9");
  await dialog.getByRole("button", { name: "Zahlung ist erfolgt" }).click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Werkstattarbeit");
  await next(page);
  // Nicht vorrätig: Die Auskunft nennt, was stattdessen da ist, und wechselt dorthin
  await page.keyboard.press("F3");
  await scan(page, "412021");
  await expect(dialog).toContainText("Ähnliche Artikel am Lager");
  await dialog.getByRole("button", { name: /^Display-Einheit 14 Zoll$/ }).click();
  await expect(page.getByRole("dialog", { name: /^Display-Einheit 14 Zoll$/ })).toContainText("260,61");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();

  await page.getByRole("link", { name: "Belege" }).click();
  await page.getByText("Kauf ohne Bon suchen").click();
  await page.getByRole("searchbox").fill(`${own}-2 Werkstatt`);
  await page.getByRole("row", { name: /Werkstattarbeit/ }).getByRole("button").click();
  await expect(page.locator(".pos-bon-frame")).toContainText("Werkstattarbeit");
  await expect(dialog.getByRole("button", { name: "Stornieren" })).toBeVisible();
  await expectClean(page);
});

test("Aktion mit PLU pflegen und freigeben, Angebotspreis beim Eintippen der PLU, Bericht, beenden", async ({ page }) => {
  test.setTimeout(120_000);
  const own = code(), dialog = page.getByRole("dialog"), sure = page.getByRole("alertdialog");
  await signIn(page, "/kasse/");
  await openRegister(page, own);
  const berlin = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + days * 86_400_000));
  await page.getByRole("link", { name: "Aktionen" }).first().click();
  await page.locator("#promoNew").click();
  await dialog.locator("#promoTitle").fill(`Angebot ${own}`);
  await dialog.locator("#promoFrom").fill(berlin(0));
  await dialog.locator("#promoTo").fill(berlin(0));
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { name: `Angebot ${own}` })).toBeVisible();
  // PLU 109 ist die Display-Einheit, davon liegt eine da; 260,61 mit 10 % Nachlass und Preisendung
  await page.locator("#promoCode").fill("109");
  await page.locator("#promoPercent").fill("10");
  await page.keyboard.press("Enter");
  const item = page.getByRole("row", { name: /Display-Einheit/ });
  await expect(item).toContainText("233,99");
  await page.locator("#promoRelease").click();
  await sure.getByRole("button", { name: "Freigeben" }).click();
  await expect(page.locator("#promoEnd")).toBeVisible();
  // Ohne gedrucktes Etikett: PLU tippen
  await toSale(page);
  await scan(page, "109");
  await expect(line(page, "Display-Einheit")).toContainText("233,99");
  await page.getByRole("link", { name: "Aktionen" }).first().click();
  await page.getByRole("link", { name: `Angebot ${own}` }).or(page.getByRole("button", { name: `Angebot ${own}` })).click();
  await expect(page.locator("#reportPdf")).toBeVisible();
  const list = await page.request.get("/api/v1/cash/scan-list?format=pdf");
  expect(list.headers()["content-type"]).toContain("application/pdf");
  await page.locator("#promoEnd").click();
  await sure.getByRole("button", { name: "Heute beenden" }).click();
  await expectClean(page);
});

test("Coupon pflegen, auf den Bon drucken, beim nächsten Einkauf scannen; als eigener Zettel nach dem Schnitt", async ({ page }) => {
  test.setTimeout(150_000);
  await printer(page);
  const own = code(), dialog = page.getByRole("dialog"), sure = page.getByRole("alertdialog");
  await signIn(page, "/kasse/");
  await openRegister(page, own);
  const berlin = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + days * 86_400_000));
  const coupons = page.getByRole("link", { name: "Coupons" }).first();
  await coupons.click();
  await page.locator("#couponNew").click();
  await dialog.locator("#couponTitle").fill(`Danke ${own}`);
  await dialog.locator("#couponText").fill("Bis zum nächsten Mal");
  await dialog.locator("#couponOff").fill("zehn");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog).toContainText("Bitte einen Prozentsatz");
  await dialog.locator("#couponOff").fill("10%");
  await dialog.locator("#couponMinimum").fill("80");
  await dialog.locator("#couponFrom").fill(berlin(0));
  await dialog.locator("#couponTo").fill(berlin(0));
  await expectClean(page);
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(page.getByRole("heading", { name: `Danke ${own}` })).toBeVisible();

  // Der erste Einkauf bringt den Coupon unter dem Bon mit
  await toSale(page);
  await scan(page, "412024");
  await expect(page.locator(".pos-total strong")).toHaveText(/46,41/);
  await page.keyboard.press("F8");
  await dialog.getByRole("button", { name: "Buchen" }).click();
  await page.getByRole("button", { name: "Bon drucken", exact: true }).click();
  const under = await paper(page, new RegExp(`hier abtrennen[\\s\\S]*Danke ${own}`)), ticket = (/(97\d{2} (?:\d{4} ){2}\d{4})/.exec(under) ?? [""])[0]!.replace(/ /g, "");
  expect(under).toContain("Summe EUR"); expect(ticket).toMatch(/^97\d{14}$/);
  await next(page);

  // Erst fehlt der Mindesteinkauf, mit dem zweiten Stück zählt er
  await scan(page, "412024");
  await expect(page.locator("#find")).toHaveValue("");
  await scan(page, ticket);
  const row = page.locator(".pos-redeemed");
  await expect(row).toContainText("Mindesteinkauf ist noch nicht erreicht");
  await scan(page, "412024");
  await expect(row).toContainText("9,28");
  await expect(page.locator(".pos-total strong")).toHaveText(/83,54/);
  await expectClean(page);
  await page.locator("#couponDrop").click();
  await expect(page.locator(".pos-total strong")).toHaveText(/92,82/);
  await page.locator("#voucherRedeem").click();
  await dialog.locator("#voucherCode").fill(ticket);
  await dialog.locator("#voucherTake").click();
  await expect(page.locator(".pos-total strong")).toHaveText(/83,54/);

  // Einstellung: nach dem Bon schneiden, der Coupon ist ein eigener Druckauftrag
  await page.getByRole("link", { name: "Einrichtung" }).click();
  await page.getByRole("button", { name: "Kasse bearbeiten" }).click();
  await dialog.getByText("Coupons als einzelnen Zettel drucken").click();
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toHaveCount(0);
  await toSale(page);
  await expect(page.locator(".pos-total strong")).toHaveText(/83,54/);
  await expect(page.locator("#payCash")).toBeEnabled();
  await page.evaluate(() => { (window as unknown as { papers: string[] }).papers.length = 0; });
  await page.keyboard.press("F8");
  await dialog.getByRole("button", { name: "Buchen" }).click();
  await page.getByRole("button", { name: "Bon drucken", exact: true }).click();
  const receipt = await paper(page, /davon Coupon/), slip = await paper(page, /COUPON/);
  expect(receipt).not.toContain("Bis zum nächsten Mal"); expect(slip).toContain("Bis zum nächsten Mal"); expect(slip).not.toContain("Summe EUR");
  await next(page);

  await coupons.click();
  await page.getByRole("button", { name: `Danke ${own}` }).click();
  // Übungen zählen nicht im Ergebnis
  await expect(page.locator("main")).toContainText("Bis zum nächsten Mal");
  await page.locator("#couponEnd").click();
  await sure.getByRole("button", { name: "Druck beenden" }).click();
  await expect(page.locator("#couponStart")).toBeVisible();
  await expectClean(page);
});
