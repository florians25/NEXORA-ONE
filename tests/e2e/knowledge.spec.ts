import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { expectClean, field, heading, internal, login, portalLogin, problems, unique, watch, mask, popinRules } from "./helpers.ts";

watch();
/** Zweiter Benutzer mit derselben Fehlerüberwachung wie die erste Seite. */
const second = async (browser: Browser) => {
  const page = await (await browser.newContext({ locale: "de-DE" })).newPage();
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
  return page;
};
const shown = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
const axe = async (page: Page) => {
  await expect(page.locator("#sap-ui-blocklayer-popup")).toBeHidden();
  await expect(page.locator(".sapMPopover .sapMSelectList").filter({ visible: true })).toHaveCount(0); // schließende Auswahllisten abwarten
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? ""}`).slice(0, 4).join(", ")}`)).toEqual([]);
};

test.slow();

test("Wissen: Artikel schreiben, sicher anzeigen, freigeben; Kunde findet, liest und bewertet", async ({ page, browser }) => {
  const title = unique("Scanner einrichten");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/knowledge/edit/new");
  await field(page, "Betreff").fill(title);
  await page.getByRole("textbox", { name: "Text (Markdown)" }).fill("## Schritte\n\n- Gerät einschalten\n\n<img src=x onerror=alert(1)> [böse](javascript:alert(1))");
  await expect(page.getByRole("heading", { name: "Schritte" })).toBeVisible();
  await expect(page.getByText("<img src=x onerror=alert(1)>").last()).toBeVisible();
  await expect(page.locator(".nxArticle img, .nxArticle a")).toHaveCount(0);
  await page.getByRole("tab", { name: "Einstellungen" }).click();
  await page.locator('.sapMSlt[id$="editVisibility"]').click();
  await page.getByRole("option", { name: "Alle Kunden" }).click();
  await page.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("button", { name: "Zur Prüfung geben" }).click();
  await page.getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(shown(page, "Veröffentlicht")).toBeVisible();
  await expect(page.getByRole("button", { name: "Zurückweisen" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Inhalt" }).click();
  await axe(page);
  await page.getByRole("textbox", { name: "Text (Markdown)" }).fill("## Schritte\n\n- Gerät einschalten\n- Treiber laden");
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("tab", { name: /Versionen/ })).toContainText("2"); // Erst mit der neuen Fassung vergleichen
  await page.getByRole("tab", { name: /Versionen/ }).click();
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await expect(page.getByText("+ - Treiber laden")).toBeVisible();
  await axe(page);
  await page.goto("/#/knowledge/editorial?status=draft");
  await expect(shown(page, title)).toBeVisible();
  await axe(page);

  const customer = await second(browser);
  await portalLogin(customer, "mara@lindental.example");
  await customer.goto("/portal/#/knowledge");
  await expect(heading(customer, "Hilfe und Antworten")).toBeVisible();
  await expect(customer.getByText("Ausfall des Warenwirtschaftsservers")).toHaveCount(0);
  await axe(customer);
  await customer.getByRole("searchbox").fill(title);
  await customer.getByRole("searchbox").press("Enter");
  await customer.getByRole("button", { name: title }).click();
  await customer.getByRole("link", { name: "Als eigene Seite öffnen" }).click();
  await expect(heading(customer, title)).toBeVisible();
  await expect(customer.getByText("Treiber laden")).toHaveCount(0); // unveröffentlichte Fassung
  await customer.getByRole("button", { name: "Ja", exact: true }).filter({ visible: true }).click();
  await expect(customer.getByRole("heading", { name: "Danke für Ihre Rückmeldung." })).toBeVisible();
  await axe(customer);

  // Vorschläge beim Melden: im Portal und im Dialog des Teams
  await customer.goto("/portal/#/tickets/new");
  await customer.getByRole("textbox", { name: "Kurz in einem Satz" }).pressSequentially("Mein Drucker geht nicht");
  await expect(customer.getByRole("link", { name: "Drucker neu verbinden" })).toBeVisible();
  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Ticket anlegen" }).click();
  const form = mask(page);
  await expect(form.getByRole("textbox", { name: "Betreff" })).toBeVisible();
  await expect(async () => {
    await form.getByRole("textbox", { name: "Betreff" }).fill("");
    await form.getByRole("textbox", { name: "Betreff" }).pressSequentially("Mein Drucker geht nicht");
    await expect(form.getByRole("link", { name: "Drucker neu verbinden" })).toBeVisible({ timeout: 3000 });
  }).toPass();
  expectClean(page);
  expectClean(customer);
});

test("Katalog: Kunde bestellt geführt, Technik erledigt Aufgaben am Ticket, Artikel aus Ticket", async ({ page, browser }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/catalog");
  await expect(page.getByText("149,00")).toBeVisible();
  await axe(page);
  await page.locator("a[href^='#/catalog/']").filter({ hasText: "Neuer Arbeitsplatz" }).click(); // frühere Bestellungen heißen genauso
  await expect(heading(page, "Neuer Arbeitsplatz")).toBeVisible();
  await page.getByRole("button", { name: "Bestellung prüfen" }).click();
  await expect(field(page, "Für wen ist der Arbeitsplatz\\?")).toHaveAttribute("aria-invalid", "true");
  await field(page, "Für wen ist der Arbeitsplatz\\?").fill("Lea Kern");
  await page.getByLabel(/^Arbeitsbeginn/).fill("2027-01-04");
  await expect(page.getByRole("checkbox", { name: "Ja" })).toHaveCount(0);
  await page.getByRole("combobox", { name: /^Geräteart/ }).selectOption("Notebook");
  await expect(page.getByRole("checkbox", { name: /Ja|Dockingstation/ })).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Bestellung prüfen" }).click();
  await expect(page.getByText("Lea Kern").last()).toBeVisible();
  await page.getByRole("button", { name: "Verbindlich absenden" }).click();
  await expect(page.getByText("Bestellte Leistung")).toBeVisible();
  await expect(page.getByText("Hardware bestellen")).toHaveCount(0);
  const url = internal(page);
  await page.getByRole("button", { name: "Genehmigen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Genehmigen", exact: true })).toHaveCount(0);
  await page.goto("/portal/#/catalog");
  await expect(page.getByRole("list", { name: "Bestellungen Ihres Unternehmens" }).getByText("Neuer Arbeitsplatz").first()).toBeVisible();
  await axe(page);

  const tech = await second(browser);
  await login(tech, "technik@nordlicht.example");
  await tech.goto(url);
  const task = tech.getByRole("checkbox", { name: "1. Hardware bestellen" });
  await task.click();
  await expect(tech.getByText(/Erledigt von Alex Brandt/)).toBeVisible();
  await axe(tech);
  await tech.getByRole("button", { name: /^Empfehlungen/ }).click();
  await tech.getByRole("button", { name: "Artikel aus Ticket erstellen" }).click();
  await tech.getByRole("alertdialog").getByRole("button", { name: "Artikel aus Ticket erstellen" }).click();
  await expect(field(tech, "Betreff")).toHaveValue("Neuer Arbeitsplatz");
  expectClean(page);
  expectClean(tech);
});

test("Katalog pflegen: Leistung mit Formular und Aufgaben anlegen und bestellen", async ({ page }) => {
  const name = unique("Headset");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/catalog/manage");
  await expect(page.getByText("Firewall-Regel ändern")).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Neue Leistung" }).click();
  await field(page, "Name").fill(name);
  await page.getByRole("checkbox", { name: "Im Katalog bestellbar" }).click();
  await axe(page);
  await page.getByRole("tab", { name: /Bestellformular/ }).click();
  await page.getByRole("button", { name: "Feld hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Beschriftung" }).fill("Farbe");
  await page.getByRole("textbox", { name: "Beschriftung" }).press("Tab");
  await expect(page.getByRole("textbox", { name: "Farbe" })).toBeVisible();
  await axe(page);
  await page.getByRole("tab", { name: /Aufgaben/ }).click();
  await page.getByRole("button", { name: "Aufgabe hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Aufgabe", exact: true }).fill("Ausgeben");
  await axe(page);
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(heading(page, name)).toBeVisible();
  await page.goto("/#/catalog");
  await shown(page, name).click();
  await expect(heading(page, name)).toBeVisible();
  await page.locator(".sapMSlt", { has: page.getByRole("combobox", { name: "Kunde" }) }).click();
  await page.getByRole("option", { name: /Bäckerei/ }).click();
  await field(page, "Farbe").fill("Schwarz");
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
  await page.getByRole("button", { name: "Weiter zur Prüfung" }).click();
  await page.getByRole("button", { name: "Verbindlich anfragen" }).click();
  await expect(page.getByText("Angaben aus der Bestellung")).toBeAttached();
  expectClean(page);
});

test("Wissen: Bild hochladen, Tabelle schreiben, freigeben; der Kunde sieht beides und lädt die Datei", async ({ page, browser }) => {
  const title = unique("Netzwerkquittenplan"), body = () => page.getByRole("textbox", { name: "Text (Markdown)" });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/knowledge/edit/new");
  await field(page, "Betreff").fill(title);
  await body().fill("| Gerät | Port |\n|---|---|\n| Kasse | 9100 |\n\n");
  await expect(page.getByRole("cell", { name: "9100" })).toBeVisible();
  await expect(shown(page, "Bilder und Dateien lassen sich hinzufügen")).toBeVisible();
  await page.getByRole("tab", { name: "Einstellungen" }).click();
  await page.locator('.sapMSlt[id$="editVisibility"]').click();
  await page.getByRole("option", { name: "Alle Kunden" }).click();
  await page.getByRole("button", { name: "Sichern" }).click();
  await expect(page).toHaveURL(/knowledge\/edit\/[0-9a-f-]{36}/);
  await page.getByRole("tab", { name: "Inhalt" }).click();
  const files = page.locator('[id$="articleFile"] input[type="file"]');
  await body().fill("| Gerät | Port |\n|---|---|\n| Kasse | 9100 |\n\nNoch nicht gesichert\n\n");
  await files.setInputFiles({ name: "Plan (neu).png", mimeType: "image/png", buffer: png });
  await expect(body()).toHaveValue(/Noch nicht gesichert[\s\S]*!\[Plan _neu_\]\(Plan _neu_\.png\)/);
  await expect(page.getByRole("img", { name: "Plan _neu_" })).toBeVisible();
  await files.setInputFiles({ name: "Handbuch.txt", mimeType: "text/plain", buffer: Buffer.from("Bitte lesen") });
  await expect(page.getByRole("link", { name: "Handbuch.txt" })).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Sichern" }).click();
  await page.getByRole("button", { name: "Zur Prüfung geben" }).click();
  await page.getByRole("button", { name: "Veröffentlichen" }).click();
  await page.getByRole("button", { name: "Als Leser ansehen" }).click();
  await expect(page.getByRole("img", { name: "Plan _neu_" })).toBeVisible();
  await expect(shown(page, "Handbuch.txt")).toBeVisible();
  await axe(page);

  const customer = await second(browser);
  await portalLogin(customer, "mara@lindental.example");
  // Teil eines Wortes genügt
  await customer.goto(`/portal/#/knowledge?q=${encodeURIComponent("quittenplan")}`);
  await customer.getByRole("button", { name: title }).click();
  await customer.getByRole("link", { name: "Als eigene Seite öffnen" }).click();
  await expect(customer.getByRole("cell", { name: "9100" })).toBeVisible();
  const image = customer.getByRole("img", { name: "Plan _neu_" });
  await expect.poll(() => image.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(1);
  const download = customer.waitForEvent("download");
  await customer.getByRole("link", { name: "Handbuch.txt" }).click();
  expect((await download).suggestedFilename()).toBe("Handbuch.txt");
  await axe(customer);
  expectClean(page);
  expectClean(customer);
});
