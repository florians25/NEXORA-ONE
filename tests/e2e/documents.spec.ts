import AxeBuilder from "@axe-core/playwright";
import { devices, expect, type Locator, type Page, test } from "@playwright/test";
import { expectClean, headerAction, heading, login, openSection, portalLogin, unique, watch, mask, popinRules } from "./helpers.ts";

test.use({ viewport: { width: 1440, height: 1000 } });
watch();

/** `narrow`: Seitenmenü ausgeblendet; die Pop-in-Zeilen von sap.m.Table hängen dort als gridcell direkt an der Tabelle (Aufbau von OpenUI5). */
async function accessible(page: Page, narrow = false) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const scan = new AxeBuilder({ page }).disableRules(await popinRules(page));
  if (narrow) scan.exclude("[id$=sideNav]").disableRules(["aria-required-children"]);
  const { violations } = await scan.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const fill = (scope: Locator, label: string, value: string) => scope.getByRole("textbox", { name: new RegExp(`^${label}`) }).fill(value);
const choose = async (page: Page, scope: Locator, label: string, option: string) => {
  await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).first().press("Alt+ArrowDown");
  await page.getByRole("option", { name: option, exact: true }).click();
};
const press = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true }).click();
/** Kleinste gültige PDF-Datei mit einem Wort */
const pdf = (word: string) => {
  const text = `BT /F1 18 Tf 40 100 Td (${word}) Tj ET`, parts = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${text.length}>>stream\n${text}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n"; const at: number[] = [];
  parts.forEach((p, i) => { at.push(out.length); out += `${i + 1} 0 obj${p}endobj\n`; });
  return Buffer.from(`${out}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`);
};
const attach = async (page: Page, trigger: () => Promise<void>, name: string, content: Buffer) => {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), trigger()]);
  await chooser.setFiles({ name, mimeType: "application/octet-stream", buffer: content });
};

test("Dokument beim Kunden ablegen, ansehen, neue Fassung, im Volltext finden", async ({ page }) => {
  test.setTimeout(120_000);
  const title = unique("Notfallplan"), word = `Zebra${Date.now().toString(36)}`;
  await login(page, "inhaber@nordlicht.example");
  const partner = ((await (await page.request.get("/api/v1/documents?q=Netzplan")).json()) as { value: { partnerId: string }[] }).value[0]!.partnerId;
  await page.goto(`/#/partners/${partner}`);
  await openSection(page, "Dokumente");
  await attach(page, () => press(page, "Dokument ablegen"), "Notfallplan.pdf", pdf("Entwurf"));
  const form = dialog(page, "Dokument ablegen");
  await fill(form, "Titel", title);
  await choose(page, form, "Sichtbarkeit", "Für Kunden");
  await press(form, "Ablegen");
  await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible();
  await page.getByRole("row", { name: new RegExp(title) }).getByText(title).click();
  await expect(heading(page, title)).toBeVisible();

  await attach(page, () => headerAction(page, "Neue Fassung"), "Notfallplan.pdf", pdf(word));
  await fill(dialog(page, "Neue Fassung"), "Änderungen gegenüber der Vorversion", "Rufnummern ergänzt");
  await press(dialog(page, "Neue Fassung"), "Ablegen");
  await expect(page.getByRole("heading", { name: "Fassungen (2)" })).toBeVisible();
  const [answer] = await Promise.all([page.waitForResponse((r) => r.url().includes("inline=true")), press(page, "Vorschau")]);
  expect(answer.status()).toBe(200);
  expect(answer.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
  await expect(dialog(page, title).locator("iframe")).toHaveAttribute("title", title);
  await press(dialog(page, title), "Schließen");

  // Der Textauszug läuft im Hintergrund
  await expect(async () => {
    await page.goto("/#/documents");
    await page.goto(`/#/documents?q=${word}`);
    await expect(page.getByRole("row", { name: new RegExp(title) })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 80_000 });

  await page.context().clearCookies();
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/documents");
  const row = page.getByRole("listitem").filter({ hasText: title });
  const [file] = await Promise.all([page.waitForEvent("download"), row.getByRole("button", { name: /Herunterladen/ }).click()]);
  expect(file.suggestedFilename()).toBe("Notfallplan.pdf");
  await expect(page.getByText("Netzplan Hauptsitz")).toHaveCount(0);
  expectClean(page);
});

/** Schreibender Aufruf mit Sitzungsprüfung */
const send = async (page: Page, url: string, data: unknown, origin: string, type = "application/json") => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const answer = await page.request.post(url, { data, headers: { Origin: origin, "Content-Type": type, "X-CSRF-Token": token } });
  expect(answer.ok(), await answer.text()).toBe(true);
  return (await answer.json()) as { id: string; number: string };
};

test("Löschlauf: vorschlagen, die zweite Person gibt frei, das Protokoll bleibt", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const { id, number } = await send(page, "/api/v1/documents", { title: unique("Altvorgang"), classKey: "business_letter", documentDate: "2012-05-01" }, baseURL!);
  await send(page, `/api/v1/documents/${id}/versions?fileName=alt.txt`, Buffer.from("alt"), baseURL!, "application/octet-stream");
  await page.goto("/#/doc-evidence?tab=deletions");
  await press(page, "Löschlauf vorschlagen");
  await press(dialog(page, "Löschlauf vorschlagen"), "Löschlauf vorschlagen");
  await expect(heading(page, "Löschlauf")).toBeVisible();
  await expect(page.getByText("Eine zweite berechtigte Person muss ihn freigeben.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Freigeben und löschen" })).toHaveCount(0);
  // Nur den eigenen Eintrag löschen, die Demodaten bleiben
  for (const box of await page.getByRole("row").filter({ hasNotText: number }).getByRole("checkbox").all()) if (await box.isChecked()) { await box.click(); await expect(box).not.toBeChecked(); }
  await accessible(page);
  const url = page.url();

  const second = await browser.newPage();
  await login(second, "buchhaltung@nordlicht.example");
  await second.goto(url);
  await press(second, "Freigeben und löschen");
  await press(dialog(second, "Freigeben und löschen"), "Freigeben und löschen");
  await expect(second.getByRole("row").filter({ hasText: number }).getByText("Gelöscht", { exact: true })).toBeVisible({ timeout: 40_000 });
  expect((await page.request.get(`/api/v1/documents/${id}`)).status()).toBe(404);
  await second.close();
  expectClean(page);
});

test("Prüflauf und Prüfexport laufen im Hintergrund und liefern ein Ergebnis", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/doc-evidence?tab=integrity");
  await press(page, "Jetzt prüfen");
  await expect(page.getByRole("row", { name: /Von Hand/ }).first().getByText("In Ordnung")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("row", { name: /Von Hand/ }).first().click();
  await expect(dialog(page, "Prüfbericht").getByText("Keine Abweichungen")).toBeVisible();
  await press(dialog(page, "Prüfbericht"), "Schließen");
  await page.getByRole("tab", { name: "Prüfexporte" }).click();
  await press(page, "Prüfexport anfordern");
  await press(dialog(page, "Prüfexport anfordern"), "Anfordern");
  await expect(page.getByText("Fertig", { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Herunterladen/ }).filter({ visible: true }).first().click()]);
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  expectClean(page);
});

test("Betroffenenanfrage: aufnehmen, Person zuordnen, Identität, Auskunft, Abschluss", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/privacy");
  await press(page, "Anfrage aufnehmen");
  const form = dialog(page, "Anfrage aufnehmen");
  await fill(form, "Name der Person", "Helena Voss");
  await press(form, "Sichern");
  await expect(heading(page, "Auskunft: Helena Voss")).toBeVisible();
  await press(page, "Person zuordnen");
  await dialog(page, "Person zuordnen").getByText("Helena Voss").first().click();
  await expect(page.getByRole("heading", { name: "Vorschau: was gelöscht wird und was bleibt" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Auskunft zusammenstellen" })).toHaveCount(0);
  await press(page, "Identität prüfen");
  await fill(dialog(page, "Identität prüfen"), "Vorgehen", "Rückruf unter der bekannten Nummer");
  await press(dialog(page, "Identität prüfen"), "Sichern");
  await press(page, "Auskunft zusammenstellen");
  await expect(page.getByText("Fertig", { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  await accessible(page);
  await press(page, "Abschließen");
  await fill(dialog(page, "Abschließen"), "Antwort und Ergebnis", "Auskunft per Post versandt");
  await press(dialog(page, "Abschließen"), "Abschließen");
  await expect(page.getByText("Beantwortet").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Identität prüfen" })).toHaveCount(0);
  expectClean(page);
});

test("Vorfall: Uhr, Bewertung, Entscheidung und Abschluss", async ({ page }) => {
  test.setTimeout(120_000);
  const title = unique("Fehlversand");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/privacy?tab=incidents");
  await press(page, "Vorfall aufnehmen");
  await fill(dialog(page, "Vorfall aufnehmen"), "Titel", title);
  await press(dialog(page, "Vorfall aufnehmen"), "Sichern");
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Meldung bis" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Über Meldung entscheiden" })).toHaveCount(0);
  await press(page, "Bearbeiten");
  await choose(page, dialog(page, "Vorfall bearbeiten"), "Risiko für Betroffene", "Voraussichtlich kein Risiko");
  await press(dialog(page, "Vorfall bearbeiten"), "Sichern");
  await press(page, "Über Meldung entscheiden");
  const decide = dialog(page, "Über Meldung entscheiden");
  await choose(page, decide, "Meldeentscheidung", "Keine Meldung");
  await fill(decide, "Begründung(?!,)", "Empfänger hat die Löschung bestätigt");
  await fill(decide, "Begründung, falls", "Kein Risiko für Betroffene");
  await press(decide, "Sichern");
  await press(page, "Abschließen");
  await press(page.getByRole("alertdialog").or(dialog(page, "Abschließen")).first(), "Abschließen");
  await expect(page.getByText("Vorfall abgeschlossen")).toBeVisible();
  expectClean(page);
});

test("Verfahrensdokumentation und Verzeichnis bearbeiten", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/doc-evidence?tab=procedure");
  await page.getByRole("button", { name: "Bearbeiten: Betrieb und Hosting" }).click();
  await dialog(page, "Betrieb und Hosting").getByRole("textbox").fill("Eigener Server im verschlossenen Technikraum.");
  await press(dialog(page, "Betrieb und Hosting"), "Sichern");
  await expect(page.getByRole("row", { name: /Betrieb und Hosting/ }).getByText("Vollständig")).toBeVisible();
  await press(page, "PDF erzeugen");
  await expect(page.getByRole("link", { name: /60\d{5}, Fassung/ })).toBeVisible({ timeout: 30_000 });
  const name = unique("Videoüberwachung");
  await page.goto("/#/privacy?tab=processing");
  await page.getByRole("button", { name: "Anlegen", exact: true }).filter({ visible: true }).click();
  await fill(dialog(page, "Verarbeitungstätigkeit anlegen"), "Name", name);
  await press(dialog(page, "Verarbeitungstätigkeit anlegen"), "Sichern");
  await expect(page.getByRole("row", { name: new RegExp(name) }).getByText("Entwurf")).toBeVisible();
  expectClean(page);
});

test("Technik sieht Dokumente, aber weder Datenschutzzentrale noch Prüfungen", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/doc-evidence?tab=integrity");
  await expect(page.getByRole("tab", { name: "Aufbewahrung" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Prüfsummen" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Löschläufe" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Klasse anlegen" })).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: "Datenschutzzentrale" })).toHaveCount(0);
  await accessible(page);
  expectClean(page);
});

for (const mode of ["hell", "dunkel", "Smartphone"] as const) test.describe(`Ansicht ${mode}`, () => {
  test.use(mode === "dunkel" ? { colorScheme: "dark" } : mode === "Smartphone" ? { userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } } : {});
  test("Dokumentseiten sind zugänglich und passen in die Breite", async ({ page }) => {
    test.setTimeout(180_000);
    await login(page, "inhaber@nordlicht.example");
    const first = async (url: string) => ((await (await page.request.get(url)).json()) as { value: { id: string; partnerId: string }[] }).value[0]!;
    const doc = await first("/api/v1/documents?q=Netzplan"), request = await first("/api/v1/privacy/requests"), incident = await first("/api/v1/privacy/incidents");
    const { links } = (await (await page.request.get(`/api/v1/documents/${doc.id}`)).json()) as { links: { objectId: string }[] };
    for (const path of ["documents", "documents?q=Switches", `documents/${doc.id}`, ...["matrix", "holds", "deletions", "integrity", "exports", "procedure"].map((t) => `doc-evidence?tab=${t}`), ...["requests", "incidents", "processing", "processors", "papers", "consents"].map((t) => `privacy?tab=${t}`), `privacy-requests/${request.id}`, `privacy-incidents/${incident.id}`, `assets/${links[0]!.objectId}`]) {
      await page.goto(`/#/${path}`);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true }).first()).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
      await accessible(page, mode === "Smartphone");
    }
    expectClean(page);
  });
});
