import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Page, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { enterArticle, expectClean, heading, login, openSection, problems, unique, watch, mask, popinRules, linePage } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();

async function accessible(page: Page, frameworkParts: string[] = []) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  // Solange eine Tabelle lädt, hat sie noch keine Zeilen; bleibende Befunde fallen auch nach der Wiederholung auf
  const scan = async () => {
    const axe = new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
    for (const part of frameworkParts) axe.exclude(part);
    return axe.analyze();
  };
  await expect.poll(async () => (await scan()).violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), { timeout: 30_000 }).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const id = async (page: Page, set: string, filter = "") => {
  const { value } = await (await page.request.get(`/odata/v4/${set}?$top=1${filter ? `&$filter=${encodeURIComponent(filter)}` : ""}`)).json() as { value: { ID: string }[] };
  return value[0]!.ID;
};
async function choose(page: Page, scope: ReturnType<typeof dialog>, label: string, option: string | RegExp) {
  // Während der Dialog aufgeht, schließt UI5 die Auswahl wieder
  const wanted = page.getByRole("option", { name: option });
  await expect(async () => {
    if (!(await wanted.isVisible())) await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first().click({ force: true });
    await expect(wanted).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await wanted.click();
  // Erst nach dem Schließen gibt UI5 den Fokus an die Auswahl zurück
  await expect(page.locator(".sapMSltPicker, .sapMPopover").filter({ visible: true })).toHaveCount(0);
  await expect(scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first()).toBeFocused();
}

const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined);
/** Aktion im Seitenkopf; passt sie nicht nebeneinander, steht sie im Menü */
const headAction = async (page: Page, name: string) => {
  const button = page.getByRole("button", { name, exact: true });
  await expect(async () => {
    if (!(await button.isVisible())) await page.getByRole("button", { name: "Zusätzliche Optionen" }).click({ timeout: 1_000 });
    await button.click({ timeout: 2_000 });
  }).toPass();
};
/** Versandmodus des Mandanten setzen */
const mailMode = async (page: Page, mode: "record") => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = await (await page.request.get("/api/v1/communication/settings")).json() as Record<string, unknown>;
  const res = await page.request.put("/api/v1/communication/settings", { headers: { "x-csrf-token": token, "if-match": `W/"${version as number}"` }, data: { ...current, mode, fromAddress: "service@nordlicht.example", smtpHost: "mail.nordlicht.example" } });
  expect(res.status(), await res.text()).toBe(200);
};
/** Eine absichtlich ausgelöste Ablehnung des Servers aus der Fehlerliste nehmen */
const refused = async (page: Page, status: number) => {
  await expect.poll(() => problems.get(page)!.filter((x) => x.startsWith(`${status} `)).length).toBe(1);
  problems.get(page)!.splice(problems.get(page)!.findIndex((x) => x.startsWith(`${status} `)), 1);
};

async function addProduct(page: Page, term: string, option: RegExp) {
  const search = page.getByRole("textbox", { name: "Artikel hinzufügen" }), wanted = page.getByRole("option", { name: option });
  await expect(async () => {
    await search.fill("");
    await search.pressSequentially(term);
    await expect(wanted).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await wanted.click();
}

test("Bestellpositionen: kompakte Zeilen, Details mit Konditionen, Gebinde und Schutz vor Verlust", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/purchase/orders");
  await page.getByRole("button", { name: "Bestellung anlegen" }).click();
  const form = dialog(page, "Bestellung anlegen");
  await choose(page, form, "Lieferant", /^Alpen Distribution/);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(form).toBeHidden();
  await enterArticle(page, "412001");
  const lines = page.locator("[id$='--lines']"), dirty = page.getByText("Positionen nicht gespeichert");
  await expect(lines.getByText("890,00 €", { exact: true })).toBeVisible();
  await expect(dirty).toBeVisible();

  // Freie Position: Pflichtfelder und Zahlen, danach Summen vom Server
  await page.getByRole("button", { name: "Freie Position" }).click();
  const free = linePage(page, "Freie Position");
  await free.getByRole("textbox", { name: "Menge" }).fill("0");
  await free.getByRole("textbox", { name: "Menge" }).press("Tab");
  await page.waitForTimeout(600); // länger als die Verzögerung vor dem Nachrechnen
  await free.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await expect(free.getByRole("textbox", { name: "Position" })).toHaveAttribute("aria-invalid", "true");
  await free.getByRole("textbox", { name: "Position" }).fill("Fracht");
  await free.getByRole("textbox", { name: "Menge" }).fill("1");
  await free.getByRole("textbox", { name: "Einzelpreis" }).fill("10");
  await free.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await expect(free).toBeHidden();
  await expect(page.getByRole("tabpanel").getByText("1.071,00 €", { exact: true }).last()).toBeVisible();

  // Details mit Konditionen; Blättern übernimmt die Eingabe
  await lines.getByText("Notebook ProLine 14", { exact: true }).click();
  const first = linePage(page, "Notebook ProLine 14");
  await expect(first.getByText("Position 1 von 2")).toBeVisible();
  await expect(first.getByText(/Lieferzeit \d+ Tage/)).toBeVisible();
  await expect(first.getByText(/verfügbar/)).toBeVisible();
  await first.getByRole("textbox", { name: "Rabatt" }).fill("10");
  await first.getByRole("textbox", { name: "Rabatt" }).press("Tab");
  await expect(first.getByText("801,00 €").first()).toBeVisible();
  await accessible(page);
  await first.getByRole("button", { name: "Nächste Position" }).click();
  await expect(linePage(page, "Fracht").getByText("Position 2 von 2")).toBeVisible();
  await linePage(page, "Fracht").getByRole("button", { name: "Abbrechen" }).click();
  await expect(lines.getByRole("textbox", { name: "Rabatt" }).first()).toHaveValue("10");

  // Seitenwechsel verliert nichts, und Abschließen fragt nach dem Speichern
  await page.goto("/#/purchase/demand");
  await expect(heading(page, "Bestellvorschläge")).toBeVisible();
  await page.goBack();
  await expect(page.getByText(/nicht gespeicherten Änderungen wurden wiederhergestellt/)).toBeVisible();
  await expect(lines.getByRole("textbox", { name: "Rabatt" }).first()).toHaveValue("10");
  await accessible(page);
  await page.getByRole("button", { name: "Bestellen", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Bestellen", exact: true }).click();
  await expect(dirty).toBeHidden();
  await expect(lines).toBeHidden();

  // Nach dem Abschließen: gleiche Zeilen ohne Eingabefelder, Details nur zum Lesen
  const items = page.locator("[id$='--items']");
  await expect(items.getByRole("textbox")).toHaveCount(0);
  await items.getByText("Notebook ProLine 14", { exact: true }).click();
  await expect(first.getByRole("button", { name: "Übernehmen", exact: true })).toHaveCount(0);
  await expect(first.getByText("801,00 €").first()).toBeVisible();
  await accessible(page);
  await first.getByRole("button", { name: "Schließen" }).click();
  expectClean(page);
});

test("Bestellen, Ware annehmen, Serienakte ansehen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/purchase/orders");
  await page.getByRole("button", { name: "Bestellung anlegen" }).click();
  const form = dialog(page, "Bestellung anlegen");
  await choose(page, form, "Lieferant", /^Alpen Distribution/);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await enterArticle(page, "412001");
  const lines = page.locator("[id$='--lines']");
  await lines.getByRole("textbox", { name: "Menge" }).fill("2");
  await lines.getByRole("textbox", { name: "Menge" }).press("Tab");
  await expect(lines.getByText("1.780,00 €", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Positionen speichern" }).click();
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();

  // Über der Grenze: Freigabe nötig, die eigene Freigabe wird ausgewiesen
  await page.getByRole("button", { name: "Bestellen", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Bestellen", exact: true }).click();
  await page.getByRole("button", { name: "Freigeben" }).click();
  const approve = dialog(page, "Freigeben");
  await expect(approve.getByText(/eigenen Beleg/)).toBeVisible();
  await approve.getByRole("button", { name: "Freigeben" }).click();
  await openSection(page, "Daten");
  await expect(page.getByText(/eigene Freigabe/)).toBeVisible();
  await page.getByRole("button", { name: "Bestellen", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Bestellen", exact: true }).click();

  // Teillieferung mit Seriennummer
  await page.getByRole("button", { name: "Wareneingang erfassen" }).click();
  const receipt = dialog(page, /^Wareneingang erfassen/);
  const serial = unique("SN").replace(" ", "-");
  await receipt.getByRole("textbox", { name: "Jetzt geliefert" }).fill("1");
  await receipt.getByRole("textbox", { name: "Seriennummern" }).fill(serial);
  await receipt.getByRole("button", { name: "Buchen" }).click();
  await expect(receipt).toBeHidden();
  await expect(page).toHaveURL(/stock\/receipts\//);
  await accessible(page);
  await openSection(page, "Positionen");
  await page.getByRole("link", { name: serial }).click();
  await expect(heading(page, serial)).toBeVisible();
  await expect(page.getByText("im Lager").first()).toBeVisible();
  const label = await page.request.get(`/api/v1/labels/serials?ids=${page.url().split("/").pop()}`);
  expect(label.headers()["content-type"]).toContain("application/pdf");
  await accessible(page);

  // Suche nach der Nummer führt zur Akte
  await page.goto("/#/stock");
  await page.getByRole("searchbox", { name: /scannen/ }).fill(serial);
  await page.keyboard.press("Enter");
  await expect(heading(page, serial)).toBeVisible();
  expectClean(page);
});

test("Kundenauftrag beliefern, Übergabe bestätigen, Ware zurücknehmen", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/stock/fulfilment/${await id(page, "Fulfilments", "Number eq '2000003'")}`);
  await page.getByRole("button", { name: "Lieferung vorbereiten" }).click();
  const plan = dialog(page, /^Lieferung vorbereiten/), amount = plan.getByRole("textbox", { name: "Liefermenge" }).first();
  await expect(amount).toHaveValue("2");
  await accessible(page);
  await plan.getByRole("button", { name: "Nichts", exact: true }).click();
  await plan.getByRole("button", { name: "Lieferung anlegen" }).click();
  await page.getByRole("alertdialog").getByRole("button").first().click(); // ohne Menge nicht
  await plan.getByRole("button", { name: "Alles", exact: true }).click();
  await plan.getByRole("button", { name: "Lieferung anlegen" }).click();
  await expect(page).toHaveURL(/stock\/deliveries\//);

  // Liefersplit: eines geht später mit eigener Lieferung
  await headAction(page, "Teilen");
  const split = dialog(page, /^Teilen/), move = split.getByRole("textbox", { name: "Neue Lieferung" });
  await move.fill("3");
  await split.getByRole("button", { name: "Teilen", exact: true }).click();
  await expect(move).toHaveAttribute("aria-invalid", "true"); // mehr als vorhanden
  await refused(page, 422);
  await move.fill("1");
  await split.getByRole("textbox", { name: "Geplant am" }).fill("11.01.2027");
  await split.getByRole("button", { name: "Teilen", exact: true }).click();
  await expect(split).toBeHidden();
  await expect(page.getByText("Geteilt aus")).toBeVisible();
  await expect(page.getByText("11.01.2027").filter({ visible: true }).first()).toBeVisible();
  await accessible(page);
  await page.getByRole("link", { name: /^Geteilt aus/ }).click();
  await expect(page.getByText("Geteilt aus")).toBeHidden();
  await page.getByRole("button", { name: "Kommissionieren" }).click();
  await dialog(page, /^Kommissionieren/).getByRole("button", { name: "Kommissionierung bestätigen" }).click();
  await page.getByRole("button", { name: "Lieferung buchen" }).click();
  await dialog(page, /^Lieferung buchen/).getByRole("button", { name: "Lieferung buchen" }).click();
  await page.getByRole("button", { name: "Übergabe bestätigen" }).click();
  const handover = dialog(page, /^Übergabe bestätigen/);
  await handover.getByRole("textbox", { name: "Empfangen von" }).fill("Mara Voss");
  await handover.getByRole("button", { name: "Übergabe bestätigen" }).click();
  await expect(page.getByText(/Empfangen von: Mara Voss/)).toBeVisible();
  const pdf = await page.request.get(`/api/v1/deliveries/${page.url().split("/").pop()}/pdf`);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  await accessible(page);

  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Rücknahme erfassen" }).click();
  const back = dialog(page, /^Rücknahme erfassen/);
  await back.getByRole("textbox", { name: "Rückgabemenge" }).fill("1");
  await back.getByRole("button", { name: "Buchen" }).click();
  await expect(back).toBeVisible(); // ohne Begründung nicht
  await back.getByRole("textbox", { name: "Begründung" }).fill("Zu viel bestellt");
  await back.getByRole("button", { name: "Buchen" }).click();
  await expect(back).toBeHidden();
  await expect(page.getByText(/Zu viel bestellt/).filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Material am Serviceauftrag entnehmen und zurücklegen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/orders/${await id(page, "ServiceOrders", "Number eq '1500002'")}`);
  await openSection(page, "Material");
  await page.getByRole("button", { name: "Material entnehmen" }).click();
  const form = dialog(page, /^Material entnehmen/);
  await choose(page, form, "Von Lagerort", /Hauptlager/);
  await choose(page, form, "Artikel", /Patchkabel/);
  await form.getByRole("textbox", { name: "Menge" }).fill("1");
  await form.getByRole("button", { name: "Buchen" }).click();
  await expect(form).toBeHidden();
  const row = page.getByRole("row", { name: /Patchkabel/ }).first();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Zurücklegen" }).click();
  const back = dialog(page, /^Zurücklegen/);
  await back.getByRole("button", { name: "Buchen" }).click();
  await expect(back).toBeHidden();
  await expect(page.getByRole("row", { name: /Rückgabe/ }).first()).toBeVisible();
  expectClean(page);
});

test("Rechnung mit Abweichung verlangt eine Begründung", async ({ page }) => {
  await login(page, "buchhaltung@nordlicht.example");
  await page.goto(`/#/purchase/invoices/${await id(page, "SupplierInvoices", "SupplierNumber eq 'AD-RE-20931'")}`);
  await expect(page.getByText(/Preis weicht ab/).first()).toBeVisible();
  await openSection(page, "Dateien und Verlauf");
  await page.locator('input[type="file"]').setInputFiles({ name: "rechnung.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
  await expect(page.getByText("rechnung.pdf").first()).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Freigeben", exact: true }).click();
  const form = dialog(page, "Freigeben");
  await form.getByRole("button", { name: "Freigeben" }).click();
  await expect(form).toBeVisible();
  await form.getByRole("textbox", { name: /Begründung/ }).fill("Preiserhöhung telefonisch bestätigt");
  await form.getByRole("button", { name: "Freigeben" }).click();
  await expect(page.getByText(/steht der Finanzbuchhaltung/)).toBeAttached();
  expectClean(page);
});

test("Verdeckte Inventur mit Differenz", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/stock/counts");
  await page.getByRole("button", { name: "Inventur anlegen" }).click();
  const form = dialog(page, "Inventur anlegen");
  await choose(page, form, "Lagerort", /Quarantäne/);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/stock\/counts\/[0-9a-f-]{36}/);
  await expect(page.getByText("verdeckt", { exact: true }).first()).toBeVisible();
  await accessible(page);
  const row = page.getByRole("row", { name: /SSD/ }).first();
  const counted = row.getByRole("textbox", { name: /^Zählmenge/ }), reason = page.getByRole("textbox", { name: /^Begründung/ }).first();
  await counted.fill("1");
  await counted.press("Tab");
  await reason.fill("Ein Stück fehlt");
  await reason.press("Tab");
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(row.getByText("verdeckt", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Differenzen buchen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Differenzen buchen" }).click();
  await expect(page.getByText("gebucht").filter({ visible: true }).first()).toBeVisible();
  expectClean(page);
});

test("Seiten von Einkauf und Lager sind barrierefrei", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page, "inhaber@nordlicht.example");
  const product = await id(page, "StockProducts", "Number eq '412001'"), order = await id(page, "PurchaseOrders", "Number eq '4500001'"), fulfilment = await id(page, "Fulfilments", "Number eq '2000001'");
  for (const [path, name] of [
    ["stock", "Bestand"], ["stock/movements", "Bewegungen"], ["stock/serials", "Seriennummern"], ["stock/counts", "Inventuren"], ["stock/setup", "Lagerorte und Regeln"], ["stock/receiving", "Wareneingang"], ["stock/fulfilment", "Kundenaufträge beliefern"], ["stock/deliveries", "Lieferungen"],
    ["purchase/orders", "Bestellungen"], ["purchase/demand", "Bestellvorschläge"], ["purchase/invoices", "Eingangsrechnungen"], [`stock/products/${product}`, "Notebook ProLine 14"], [`purchase/orders/${order}`, "4500001"], [`stock/fulfilment/${fulfilment}`, "Notebooks für die Verwaltung"]
  ] as const) {
    await page.goto(`/#/${path}`);
    await expect(heading(page, name)).toBeVisible();
    // „Mehr“ unter langen Listen benennt OpenUI5 anders, als es beschriftet ist
    await accessible(page, ["[id$=related-trigger]"]);
  }
  expectClean(page);
});

test("Rechte: Techniker sieht Bestand ohne Einkaufspreise und keinen Einkauf", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto(`/#/stock/products/${await id(page, "StockProducts", "Number eq '412001'")}`);
  await expect(heading(page, "Notebook ProLine 14")).toBeVisible();
  await openSection(page, "Bestand");
  await expect(page.getByText("Bestand je Lagerort").first()).toBeVisible();
  await expect(page.getByText("Lieferanten und Preise")).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: "Einkauf", exact: true })).toHaveCount(0);
  expect((await page.request.get("/odata/v4/PurchaseOrders?$top=1")).status()).toBe(403);
  expect((problems.get(page) ?? []).filter((p) => !p.includes("PurchaseOrders"))).toEqual([]);
});

test.describe("Telefon", () => {
  test.use({ viewport: devices["iPhone 13"].viewport, hasTouch: true, isMobile: true });
  test("Bestand und Lieferung passen auf das Telefon", async ({ page }) => {
    await login(page, "inhaber@nordlicht.example");
    for (const path of ["stock", "stock/receiving", `stock/deliveries/${await id(page, "Deliveries", "Number eq '3500001'")}`]) {
      await page.goto(`/#/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
    expectClean(page);
  });
});

test("Anlieferung anmelden, teilen, vereinnahmen; Restmenge am Auftrag schließen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const order = await id(page, "PurchaseOrders", "Number eq '4500001'");
  await page.goto(`/#/purchase/orders/${order}`);
  await openSection(page, "Eingänge und Rechnungen");
  await expect(page.getByText("AD-LS-8902").first()).toBeVisible();
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Anlieferung anmelden" }).click();
  const form = dialog(page, /^Anlieferung anmelden/);
  await expect(form.getByRole("textbox", { name: "Angekündigt" })).toHaveValue("1"); // eines ist schon angekündigt
  await form.getByRole("textbox", { name: "Lieferscheinnummer" }).fill("AD-LS-8960");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(page).toHaveURL(/stock\/inbound\//);
  // Die Kette bleibt auf „Angekündigt“, bis wirklich Ware gebucht ist
  await expect(page.locator('[id$="--steps"]').filter({ visible: true }).locator('[data-state="current"]')).toHaveText("Angekündigt");
  await expect(page.getByText("AD-LS-8960").first()).toBeVisible();
  await openSection(page, "Weitere Anlieferungen der Bestellung");
  await accessible(page);

  await page.getByRole("button", { name: "Teilen", exact: true }).click();
  const split = dialog(page, /^Teilen/);
  await split.getByRole("textbox", { name: "Neue Lieferung" }).fill("1");
  await split.getByRole("button", { name: "Teilen", exact: true }).click();
  await expect(page.getByText(/muss etwas übrig bleiben/).first()).toBeVisible();
  await refused(page, 409);
  await page.getByRole("alertdialog").getByRole("button").first().click();
  await split.getByRole("button", { name: "Abbrechen" }).click();
  await expect(split).toBeHidden();

  await page.getByRole("button", { name: "Wareneingang erfassen" }).click();
  const receipt = dialog(page, /Wareneingang/);
  await expect(receipt.getByRole("textbox", { name: "Lieferscheinnummer" })).toHaveValue("AD-LS-8960");
  await receipt.getByRole("textbox", { name: /Seriennummern/ }).fill("NVPL-49001");
  await receipt.getByRole("button", { name: "Buchen" }).click();
  await expect(page).toHaveURL(/stock\/receipts\//);

  await page.goto(`/#/stock/fulfilment/${await id(page, "Fulfilments", "Number eq '2000002'")}`);
  await headAction(page, "Restmenge schließen");
  const rest = dialog(page, /^Restmenge schließen/);
  await rest.getByRole("textbox", { name: "Begründung" }).fill("Kunde verzichtet auf einen");
  await rest.getByRole("textbox", { name: "Nicht mehr liefern" }).fill("1");
  await rest.getByRole("button", { name: "Restmenge schließen" }).click();
  await expect(rest).toBeHidden();
  await openSection(page, "Positionen");
  await expect(page.getByText(/1 entfällt/)).toBeVisible();
  await page.getByRole("button", { name: "Geschlossene Menge wieder öffnen" }).click();
  const again = dialog(page, /^Geschlossene Menge/);
  await again.getByRole("textbox", { name: "Begründung" }).fill("Doch gewünscht");
  await again.getByRole("button").first().click();
  await expect(again).toBeHidden();
  await expect(page.getByText(/entfällt/)).toBeHidden();
  await headAction(page, "Nur komplett liefern");
  await expect(page.getByText(/Teillieferungen sind gesperrt/)).toBeVisible();
  await accessible(page);
  await headAction(page, "Teillieferungen erlauben");
  await expect(page.getByText(/Teillieferungen sind gesperrt/)).toBeHidden();
  expectClean(page);
});

test("Bestellen für einen Kundenauftrag oder eine Reparatur: Fehlendes steht schon in der Bestellung", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/stock/fulfilment/${await id(page, "Fulfilments", "Number eq '2000002'")}`);
  await page.getByRole("button", { name: /^Folgevorgang anlegen/ }).click();
  await page.getByRole("menuitem", { name: "Fehlendes bestellen" }).click();
  const form = dialog(page, "Bestellung anlegen");
  await expect(form.getByRole("combobox", { name: /^Bestellt für/ })).toHaveText("Kundenauftrag");
  await choose(page, form, "Lieferant", /^Alpen Distribution/);
  await accessible(page);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/purchase\/orders\/[0-9a-f-]{36}/);
  await expect(page.getByText(/2000002 · /).first()).toBeVisible();
  await expect(page.locator("[id$='--lines']").getByText(/Access Point/).first()).toBeVisible();

  // Fürs Lager fragt der Dialog keinen Auftrag ab
  await page.goto("/#/purchase/orders");
  await page.getByRole("button", { name: "Bestellung anlegen" }).click();
  await expect(form.getByRole("combobox", { name: /^Bestellt für/ })).toHaveText("Lager");
  await expect(form.getByRole("combobox", { name: /^Kundenauftrag/ })).toHaveCount(0);
  await choose(page, form, "Bestellt für", "Kundenauftrag");
  await expect(form.getByRole("combobox", { name: /^Kundenauftrag/ })).toBeVisible();
  expectClean(page);
});

test("Bestellung: Herstellerteilenummer an der freien Position, per E-Mail senden, Nachweis am Beleg", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/purchase/orders");
  await page.getByRole("button", { name: "Bestellung anlegen" }).click();
  const form = dialog(page, "Bestellung anlegen");
  await choose(page, form, "Lieferant", /^Alpen Distribution/);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Freie Position" }).click();
  const free = linePage(page, "Freie Position"), part = unique("NT-65");
  await free.getByRole("textbox", { name: "Position" }).fill("Netzteil 65 W");
  await free.getByRole("textbox", { name: "Herstellerteilenummer (MPN)" }).fill(part);
  await free.getByRole("textbox", { name: /^Einzelpreis/ }).fill("19,90");
  await free.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await expect(page.locator("[id$='--lines']").getByText(`Hersteller-Nr. ${part}`)).toBeVisible();
  await page.getByRole("button", { name: "Positionen speichern" }).click();
  await expect(page.getByText("Positionen nicht gespeichert")).toBeHidden();
  await headAction(page, "Bestellen");
  await page.getByRole("alertdialog").getByRole("button", { name: "Bestellen", exact: true }).click();
  await mailMode(page, "record");
  await headAction(page, "Per E-Mail senden");
  const mail = dialog(page, /^Per E-Mail senden/), address = mail.getByRole("textbox", { name: "E-Mail-Adresse" });
  await expect(address).toHaveValue(/@alpen/);
  await accessible(page);
  await address.fill("keine-adresse");
  await mail.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(address).toHaveAttribute("aria-invalid", "true");
  await refused(page, 422);
  await address.fill("einkauf@alpen.example");
  await mail.getByRole("textbox", { name: "Nachricht (optional)" }).fill("Bitte ohne Teillieferung.");
  await mail.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(mail).toBeHidden();
  const mails = page.locator("[id$='--mails']");
  await openSection(page, "E-Mail");
  await expect(mails.getByRole("row", { name: /einkauf@alpen\.example/ })).toContainText("Nur aufgezeichnet");
  await accessible(page);
  // Wer die Bestellung hatte, soll auch das Storno erfahren: Der Versand schließt sich direkt an
  await headAction(page, "Stornieren");
  const why = dialog(page, "Stornieren");
  await why.getByRole("textbox", { name: "Begründung" }).fill("Kunde hat abgesagt");
  await why.getByRole("button", { name: "Stornieren" }).click();
  const notice = dialog(page, /^Storno per E-Mail mitteilen/);
  await expect(notice.getByText(/ohne Ihren internen Grund/)).toBeVisible();
  await accessible(page);
  await notice.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(mails.getByRole("row", { name: /Storno 45/ })).toContainText("Nur aufgezeichnet");
  await expect(page.getByRole("button", { name: "Storno per E-Mail mitteilen" })).toBeHidden();
  expectClean(page);
});

test("Lieferantenanfrage: anfragen, Angebote erfassen, vergleichen und je Artikel bestellen", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/purchase/inquiries");
  await page.getByRole("button", { name: "Lieferanten anfragen" }).click();
  const form = dialog(page, "Lieferanten anfragen");
  await expect(form.getByRole("combobox", { name: /^Angefragt für/ })).toHaveText("Lager");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(form.getByRole("combobox", { name: /^Lieferanten/ })).toHaveAttribute("aria-invalid", "true");
  const suppliers = form.getByRole("combobox", { name: /^Lieferanten/ });
  for (const name of [/Alpen Distribution/, /Serverwerk/]) { await suppliers.press("F4"); await page.getByRole("option", { name }).click(); }
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/purchase\/inquiries\/[0-9a-f-]{36}/);

  await addProduct(page, "SSD", /SSD 1 TB/);
  const items = page.locator("[id$='--items']");
  await expect(items.getByText(/1\. SSD 1 TB/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Artikel hinzufügen" })).toHaveValue("");
  await addProduct(page, "Patchkabel", /Patchkabel/);
  await expect(items.getByText(/2\. Patchkabel/)).toBeVisible();
  await items.getByRole("textbox", { name: "Menge" }).first().fill("4");
  await items.getByRole("textbox", { name: "Menge" }).first().press("Enter");
  await expect(page.getByText("Gesichert").first()).toBeVisible();
  await accessible(page);
  // Das Sichern zeichnet den Kopf neu; ein Klick genau dann geht ins Leere
  const sure = page.getByRole("alertdialog").getByRole("button", { name: "Als angefragt festhalten" });
  await expect(async () => { if (!(await sure.isVisible())) await headAction(page, "Als angefragt festhalten"); await expect(sure).toBeVisible({ timeout: 2_000 }); }).toPass();
  await sure.click();
  await openSection(page, "Lieferanten");
  await expect(page.getByText("wartet auf Antwort")).toHaveCount(2);

  // Im Modus „nur aufzeichnen“ steht der Nachweis beim Lieferanten
  await expect(page.getByText("noch nicht gesendet")).toHaveCount(2);
  await headAction(page, "Per E-Mail senden");
  const mail = dialog(page, /^Per E-Mail senden/), addresses = mail.getByRole("textbox", { name: "E-Mail-Adresse" });
  await expect(addresses.first()).toHaveValue(/@alpen/);
  await expect(mail.getByRole("checkbox", { name: /Serverwerk/ })).toBeChecked();
  await mail.getByRole("checkbox", { name: /Serverwerk/ }).press("Space");
  await expect(addresses.nth(1)).toBeDisabled();
  await accessible(page);
  await mailMode(page, "record");
  await mail.getByRole("button", { name: "Senden", exact: true }).click();
  await expect(mail).toBeHidden();
  await expect(page.locator("[id$='--suppliers']").getByRole("row", { name: /Alpen Distribution/ })).toContainText("Nur aufgezeichnet");
  await expect(page.getByText("noch nicht gesendet")).toHaveCount(1);
  await accessible(page);

  const quote = async (supplier: RegExp, prices: string[], shipping: string) => {
    await openSection(page, "Lieferanten");
    await page.locator("[id$='--suppliers']").getByRole("row", { name: supplier }).getByRole("button", { name: "Angebot erfassen" }).click();
    const offer = dialog(page, /^Angebot erfassen/), fields = offer.getByRole("textbox", { name: "Einzelpreis netto" });
    for (const [i, price] of prices.entries()) await fields.nth(i).fill(price);
    await offer.getByRole("textbox", { name: "Versandkosten netto" }).fill(shipping);
    await accessible(page);
    await offer.getByRole("button", { name: "Sichern" }).click();
    await expect(offer).toBeHidden();
  };
  await quote(/Alpen Distribution/, ["78", "2,35"], "9,90");
  await quote(/Serverwerk/, ["74,50", "2,60"], "");
  await openSection(page, "Angebotsvergleich");
  const compare = page.locator("[id$='--compare']");
  await expect(compare.getByRole("row", { name: /Gesamt netto/ })).toContainText("324,25 €");
  await expect(compare.getByRole("row", { name: /Gesamt netto/ })).toContainText("300,60 €");
  await expect(compare.getByRole("row", { name: /Gesamt netto/ })).toContainText("günstigstes Angebot");
  await accessible(page);

  await headAction(page, "Bestellen");
  const award = dialog(page, /^Bestellen/), picks = award.getByRole("gridcell").getByRole("combobox");
  await expect(picks.first()).toHaveText(/^Serverwerk/);
  await choose(page, award, "Bestellen bei", "Je Artikel der günstigste");
  await expect(picks.nth(1)).toHaveText(/^Alpen/);
  await accessible(page);
  await award.getByRole("button", { name: "Bestellentwurf anlegen" }).click();
  await expect(award).toBeHidden();
  await openSection(page, "Lieferanten");
  await expect(page.locator("[id$='--suppliers']").getByRole("link", { name: /^Bestellung 45/ })).toHaveCount(2);
  await page.locator("[id$='--suppliers']").getByRole("link", { name: /^Bestellung 45/ }).first().click();
  await expect(page.locator("[id$='--lines']").getByText("Versandkosten", { exact: true })).toBeVisible();
  expectClean(page);
});

test("Sammellieferung: zwei Aufträge eines Kunden auf einem Lieferschein", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  // eigener Kunde, Artikel und Bestand, damit andere Abläufe nichts wegnehmen
  const desk = await Desk.open(baseURL!), name = unique("Tischlerei"), O = "/odata/v4", R = "/api/v1";
  const { ID: PartnerID } = await desk.send("POST", `${O}/BusinessPartners`, { Name: name, IsCustomer: true });
  const { ID: productId } = await desk.send("POST", `${O}/Products`, { Name: unique("Dockingstation"), Kind: "goods", Unit: "Stück", SalesPrice: "120.00", Stocked: true });
  const { value: [place] } = await desk.get<{ value: { ID: string }[] }>(`${O}/StockLocations?$filter=Code eq 'HL'`);
  await desk.send("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId, quantity: "5", toLocationId: place!.ID, unitCost: "80", reason: "Anfangsbestand" });
  const order = async (title: string, quantity: string) => {
    const { ID } = await desk.send("POST", `${O}/SalesDocuments`, { PartnerID, Title: title });
    await desk.send("PUT", `${R}/sales/documents/${ID}/items`, { items: [{ kind: "item", name: "Dockingstation", productId, quantity, unitPrice: "120" }] });
    await desk.send("POST", `${R}/sales/documents/${ID}/send`, {});
    await desk.send("POST", `${R}/sales/documents/${ID}/decision`, { decision: "accept", name: "Test", channel: "phone" });
    const { id: key } = await desk.send<{ id: string }>("POST", `${R}/sales/documents/${ID}/order`, {});
    return { id: key, number: (await desk.get<{ number: string }>(`${R}/fulfilment/${key}`)).number };
  };
  const first = await order("Büro", "2"), second = await order("Werkstatt", "3");
  await login(page, "inhaber@nordlicht.example");
  await page.goto(`/#/stock/fulfilment/${first.id}`);
  await page.getByRole("button", { name: "Lieferung vorbereiten" }).click();
  const plan = dialog(page, /^Lieferung vorbereiten/), amount = plan.getByRole("textbox", { name: "Liefermenge" });
  await expect(plan.getByText(/weitere Aufträge offen/)).toBeVisible();
  await expect(plan.getByText(new RegExp(`Kundenauftrag ${second.number}`)).first()).toBeVisible();
  await expect(amount).toHaveCount(2);
  await expect(amount.nth(0)).toHaveValue("2");
  await expect(amount.nth(1)).toHaveValue("0"); // geht nur mit, wenn jemand eine Menge einträgt
  await accessible(page);
  await plan.getByRole("button", { name: "Alles", exact: true }).click();
  await expect(amount.nth(1)).toHaveValue("0");
  await amount.nth(1).fill("4");
  await amount.nth(1).press("Tab");
  await plan.getByRole("button", { name: "Lieferung anlegen" }).click();
  await expect(amount.nth(1)).toHaveAttribute("aria-invalid", "true");
  await refused(page, 422);
  await amount.nth(1).fill("3");
  await amount.nth(1).press("Tab");
  await plan.getByRole("button", { name: "Lieferung anlegen" }).click();
  await expect(page).toHaveURL(/stock\/deliveries\//);
  await expect(page.getByText(`${first.number}, ${second.number}`).first()).toBeVisible();
  await expect(page.getByRole("link", { name: `Kundenauftrag ${first.number}` })).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: "Kommissionieren" }).click();
  await dialog(page, /^Kommissionieren/).getByRole("button", { name: "Kommissionierung bestätigen" }).click();
  await page.getByRole("button", { name: "Lieferung buchen" }).click();
  await dialog(page, /^Lieferung buchen/).getByRole("button", { name: "Lieferung buchen" }).click();
  await expect(page.getByRole("button", { name: "Übergabe bestätigen" })).toBeVisible();
  // Vom zweiten Auftrag aus: vollständig geliefert, derselbe Lieferschein
  // Direkt nach dem Buchen lädt die Seite nach; ein Klick mitten hinein geht ins Leere
  await expect(async () => {
    if (!page.url().includes(second.id)) await page.getByRole("link", { name: `Kundenauftrag ${second.number}` }).click({ timeout: 2000 });
    await expect(page).toHaveURL(new RegExp(second.id), { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Rechnung erstellen" })).toBeVisible();
  expectClean(page);
  await desk.close();
});

test("Rahmenvereinbarung: Gesamtmenge vereinbaren, abschließen und in Teilen abrufen", async ({ page }) => {
  test.setTimeout(75_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/purchase/agreements");
  await expect(page.getByRole("heading", { level: 1, name: "Rahmenvereinbarungen" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Alpen Distribution.*Druckerpapier/ })).toContainText("läuft");
  await accessible(page);
  await page.getByRole("button", { name: "Rahmenvereinbarung anlegen" }).click();
  const form = dialog(page, "Rahmenvereinbarung anlegen");
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(form.getByRole("combobox", { name: /^Lieferant/ })).toHaveAttribute("aria-invalid", "true");
  await choose(page, form, "Lieferant", /Alpen Distribution/);
  await accessible(page);
  await form.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(/purchase\/agreements\/[0-9a-f-]{36}/);

  await addProduct(page, "Wärmeleitpaste", /Wärmeleitpaste/);
  const items = page.locator("[id$='purchaseAgreement--items']"), row = items.getByRole("row", { name: /Wärmeleitpaste/ });
  await expect(row.getByRole("textbox", { name: "Einzelpreis" })).toHaveValue("3,10");
  await row.getByRole("textbox", { name: "Vereinbart" }).fill("50");
  await row.getByRole("textbox", { name: "Vereinbart" }).press("Tab");
  await expect(row).toContainText("155,00");
  await row.getByRole("textbox", { name: "Einzelpreis" }).fill("2,50");
  await row.getByRole("textbox", { name: "Einzelpreis" }).press("Tab");
  await expect(row).toContainText("125,00");
  await accessible(page);
  await headAction(page, "Abschließen");
  await page.getByRole("alertdialog").getByRole("button", { name: "Abschließen" }).click();
  await openSection(page, "Abrufe");
  await expect(page.getByText("Noch nichts abgerufen.")).toBeVisible();
  await openSection(page, "Positionen");
  await expect(row.getByRole("textbox")).toHaveCount(0);
  await accessible(page);
  await mailMode(page, "record");
  await headAction(page, "Per E-Mail senden");
  const mail = dialog(page, /^Per E-Mail senden/);
  await expect(mail.getByRole("textbox", { name: "E-Mail-Adresse" })).toHaveValue(/@alpen/);
  await mail.getByRole("button", { name: "Senden", exact: true }).click();
  await openSection(page, "E-Mail");
  await expect(page.locator("[id$='purchaseAgreement--mails']").getByRole("row", { name: /@alpen/ })).toContainText("Nur aufgezeichnet");

  await headAction(page, "Abrufen");
  const call = dialog(page, /^Abrufen: 42/), quantity = call.getByRole("textbox", { name: "Jetzt abrufen" });
  await accessible(page);
  await quantity.fill("51");
  await call.getByRole("button", { name: "Bestellung anlegen" }).click();
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await refused(page, 422);
  await quantity.fill("20");
  await call.getByRole("button", { name: "Bestellung anlegen" }).click();
  await expect(page).toHaveURL(/purchase\/orders\/[0-9a-f-]{36}/);

  // Der Abruf ist eine gewöhnliche Bestellung zum vereinbarten Preis und führt zurück zur Vereinbarung
  const lines = page.locator("[id$='purchaseOrder--lines']");
  await expect(lines.getByRole("textbox", { name: "Einzelpreis" })).toHaveValue("2,50");
  await lines.getByRole("textbox", { name: "Menge" }).fill("60");
  await lines.getByRole("textbox", { name: "Menge" }).press("Tab");
  await page.getByRole("button", { name: "Positionen speichern", exact: true }).click();
  await expect(lines.getByRole("textbox", { name: "Menge" })).toHaveAttribute("aria-invalid", "true");
  await refused(page, 422);
  await lines.getByRole("textbox", { name: "Menge" }).fill("15");
  await lines.getByRole("textbox", { name: "Menge" }).press("Tab");
  await page.getByRole("button", { name: "Positionen speichern", exact: true }).click();
  await expect(page.getByText("Gesichert").first()).toBeVisible();
  await openSection(page, "Daten");
  await page.getByRole("link", { name: /42/ }).first().click();
  await expect(page).toHaveURL(/purchase\/agreements\//);
  await openSection(page, "Positionen");
  await expect(row.getByRole("gridcell").last()).toHaveText(/35/);
  await openSection(page, "Abrufe");
  await expect(page.locator("[id$='purchaseAgreement--orders']")).toContainText("37,50");
  await accessible(page);
  expectClean(page);
});

test("Ohne Auftrag liefern: Kunde und Ware genügen, der Auftrag schließt sich mit der Lieferung", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/stock/deliveries");
  await page.getByRole("button", { name: "Ohne Auftrag liefern" }).click();
  const form = dialog(page, "Ohne Auftrag liefern");
  await expect(form.getByRole("button", { name: "Lieferung anlegen" })).toBeVisible();
  // Die Vorschläge öffnen sich, sobald das leere Feld den Fokus hat: mit offener Liste prüfen
  // Auf der Eingabeseite hat es ihn schon; erst der neue Fokus öffnet sie
  await form.getByRole("textbox", { name: "Zeichen des Kunden" }).focus();
  await form.getByRole("textbox", { name: /^Kunde/ }).first().click();
  await expect(page.getByRole("listbox", { name: "Verfügbare Werte" })).toBeVisible();
  await accessible(page);
  await form.getByRole("button", { name: "Lieferung anlegen" }).click();
  await expect(form.getByRole("textbox", { name: /^Kunde/ }).first()).toHaveAttribute("aria-invalid", "true");
  await form.getByRole("textbox", { name: /^Kunde/ }).first().pressSequentially("Bäck");
  await page.getByRole("option", { name: /Bäckerei/ }).first().click();
  const product = form.getByRole("textbox", { name: "Position" }).or(form.getByRole("textbox", { name: "Artikel" })).first();
  await product.pressSequentially("Patch");
  await page.getByRole("option", { name: /Patch/ }).first().click();
  await shot(page, "ohne-auftrag");
  await form.getByRole("button", { name: "Lieferung anlegen" }).click();
  await expect(page).toHaveURL(/stock\/deliveries\/[0-9a-f-]{36}/);
  await accessible(page);
  await shot(page, "ohne-auftrag-lieferung");
  expectClean(page);
});

test("Antworten der Lieferanten: Hinweis in der Liste, Nachrichten am Beleg, Prüfung und Angebot ablegen", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const desk = await Desk.open(baseURL!), supplier = await id(page, "BusinessPartners", "startswith(Name,'Alpen Distribution')");
  const inquiry = await desk.send<{ id: string }>("POST", "/api/v1/purchase/inquiries", { supplierIds: [supplier], items: [{ name: "Lüfter", quantity: "3" }] });
  await desk.close();
  // Den Weg vom Postfach bis hierher prüft supplier-replies.test.ts; hier stehen zwei Nachrichten im Beleg
  const url = `**/api/v1/purchase/inquiries/${inquiry.id}`, file = { id: randomUUID(), fileName: "angebot.pdf", mimeType: "application/pdf", size: 2048, scanStatus: "clean", documentId: null as string | null, documentNumber: null as string | null };
  const reply = { id: randomUUID(), version: 1, from: "eva@alpen.example", fromName: "Eva Kern", subject: "AW: Anfrage", body: "Anbei unser Angebot.\n<b>Lieferzeit</b> 3 Tage", automatic: false, receivedAt: "2026-12-01T09:00:00Z", readAt: null as string | null, readBy: "", files: [file] };
  let pending = [{ id: randomUUID(), version: 1, from: "neu@anderswo.example", fromName: "", subject: "Anfrage", body: "Ich vertrete Frau Kern.", reason: "sender_mismatch", attachmentCount: 1, receivedAt: "2026-12-02T09:00:00Z" }];
  const calls: string[] = [];
  await page.route(url, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch(), body = await res.json() as { suppliers: { id: string }[] }, ref = body.suppliers[0]!.id;
    return route.fulfill({ response: res, json: { ...body, replies: [{ ...reply, ref }], pendingReplies: pending.map((m) => ({ ...m, ref })) } });
  });
  await page.route("**/api/v1/purchase/replies/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/.*replies\//, "").replace(/[0-9a-f-]{36}/, "#");
    calls.push(`${path} ${route.request().postData() ?? ""}`.trim());
    if (path === "files/#/quote") { Object.assign(file, { documentId: randomUUID(), documentNumber: "DOK-1" }); return route.fulfill({ status: 201, json: { id: file.documentId, number: "DOK-1" } }); }
    if (path === "#/read") { reply.readAt = "2026-12-02T10:00:00Z"; return route.fulfill({ status: 204 }); }
    pending = [];
    return route.fulfill({ json: { id: randomUUID() } });
  });
  await page.goto(`/#/purchase/inquiries/${inquiry.id}`);
  await page.getByRole("button", { name: "2 neue Antworten" }).click();
  const list = page.locator("[id$='--replies']"), messages = list.getByRole("listitem");
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(0)).toContainText("Diese Adresse ist beim Lieferanten nicht hinterlegt");
  await expect(messages.nth(1)).toContainText("<b>Lieferzeit</b> 3 Tage");
  await expect(messages.nth(1)).toContainText("Alpen Distribution");
  await accessible(page);
  await shot(page, "antworten");

  await messages.nth(1).getByRole("button", { name: "Als Angebot ablegen" }).click();
  await expect(messages.nth(1)).toContainText("Abgelegt als DOK-1");
  await messages.nth(1).getByRole("button", { name: "Als gelesen markieren" }).click();
  await expect(page.getByRole("button", { name: "Neue Antwort" })).toBeVisible();
  await messages.nth(0).getByRole("button", { name: "Übernehmen" }).click();
  const accept = dialog(page, "Übernehmen");
  await expect(accept).toContainText("neu@anderswo.example");
  await accept.getByRole("checkbox").click();
  await accessible(page);
  await accept.getByRole("button", { name: "Übernehmen" }).click();
  await expect(messages).toHaveCount(1);
  expect(calls).toEqual(["files/#/quote", "#/read", 'pending/#/accept {"createContact":true}']);

  await page.goto("/#/purchase/inquiries");
  await expect(page.getByRole("checkbox", { name: "Neue Antwort" }).or(page.getByText("Neue Antwort")).first()).toBeVisible();
  await accessible(page);
  expectClean(page);
});

test("Grundbestand für noch nie gebuchte Artikel vorschlagen und buchen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/stock");
  await headAction(page, "Grundbestand buchen");
  const base = mask(page, "Grundbestand buchen");
  await expect(base.getByRole("row", { name: /Kabel, Stecker, Adapter unter 50 €/ }).getByRole("textbox")).toHaveValue("20");
  await accessible(page);
  const run = base.getByRole("button", { name: "Bestand buchen" });
  if (await run.isEnabled()) { await run.click(); await expect(base).toBeHidden(); } else await base.getByRole("button", { name: "Abbrechen" }).click();
  expectClean(page);
});
