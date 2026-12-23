import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, unique, watch } from "./helpers.ts";

watch();
const call = (page: Page, method: string, url: string, body?: object, headers: Record<string, string> = {}) => page.evaluate(async ([method, url, body, headers]) => {
  const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
  const res = await fetch(url, { method, headers: { "X-CSRF-Token": token, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}, [method, url, body, headers] as const);
/** Eigene Tickets über die Schnittstelle: die Prüfungen laufen parallel zu anderen auf denselben Demodaten. */
async function tickets(page: Page, count: number) {
  const { value: [partner] } = await call(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=Name eq 'Bäckerei Lindental GmbH'");
  const label = unique("Fall");
  for (let i = 1; i <= count; i++) await call(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: partner.ID, Title: `${label} Nr${i}`, Description: "Bitte prüfen", Impact: 3, Urgency: 3 });
  return label;
}
const scan = async (page: Page) => {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
};
const column = (page: Page, name: string) => page.locator(".nxBoardColumn").filter({ has: page.getByRole("heading", { name: new RegExp(`^${name} \\(`) }) });

test("Startseite: Kennzahl führt zur gefilterten Liste, Bereiche lassen sich ausblenden und zurücksetzen", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const cards = page.getByRole("heading", { level: 2 });
  await expect(cards.filter({ hasText: "Auslastung im Team" })).toBeVisible();
  await page.getByRole("button", { name: "Startseite anpassen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("row", { name: /Auslastung im Team/ }).or(dialog.getByRole("option", { name: /Auslastung im Team/ })).or(dialog.getByRole("listitem").filter({ hasText: "Auslastung im Team" })).first().getByRole("checkbox").click();
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(cards.filter({ hasText: "Auslastung im Team" })).toHaveCount(0);
  await page.reload();
  await expect(cards.filter({ hasText: "Eingang und Lösung" })).toBeVisible();
  await expect(cards.filter({ hasText: "Auslastung im Team" })).toHaveCount(0);
  await page.getByRole("button", { name: "Startseite anpassen" }).click();
  await dialog.getByRole("button", { name: "Zurücksetzen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(cards.filter({ hasText: "Auslastung im Team" })).toBeVisible();
  const tile = page.getByRole("button", { name: /^Nicht zugewiesen/ }).first();
  const count = /\d+/.exec((await tile.textContent())!)![0];
  await tile.click();
  await expect(page.getByRole("heading", { name: `Tickets (${count})` })).toBeVisible();
  expectClean(page);
});

test("Kunde: Startseite zeigt nur eigene Vorgänge ohne interne Angaben", async ({ page }) => {
  await login(page, "mara@lindental.example");
  await expect(page.getByRole("heading", { name: "Offene Tickets", level: 2 })).toBeVisible();
  for (const text of ["Auslastung im Team", "Überfällig", "Dringendste Fristen", "Kanzlei Voss"]) await expect(page.getByText(text)).toHaveCount(0);
  await page.goto("/#/tickets?mode=board");
  await expect(page.getByRole("heading", { name: /^Neu \(/ })).toBeVisible();
  await expect(page.getByText("Zuständig")).toHaveCount(0);
  expectClean(page);
});

test("Board: Status über Menü und durch Ziehen ändern, Pflichtangaben werden abgefragt", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const label = await tickets(page, 1);
  await page.goto(`/#/tickets?mode=board&q=${encodeURIComponent(label)}`);
  const card = (name: string) => column(page, name).getByRole("listitem").filter({ hasText: label });
  await card("Neu").getByRole("button", { name: "Verschieben" }).click();
  await page.getByRole("menuitem", { name: "Bearbeitung starten" }).click();
  await expect(card("In Bearbeitung")).toBeVisible();
  const [from, to] = [(await card("In Bearbeitung").boundingBox())!, (await column(page, "Gelöst").boundingBox())!];
  await page.mouse.move(from.x + 60, from.y + 40);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 50, { steps: 5 });
  await page.mouse.move(to.x + 40, to.y + 120, { steps: 10 });
  await page.mouse.up();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Lösung" }).fill("Kabel getauscht");
  await dialog.getByRole("button", { name: "Lösen" }).click();
  await expect(card("Gelöst")).toBeVisible();
  expectClean(page);
});

test("Zwei Spalten: Liste bleibt neben dem Ticket stehen, Adresse führt wieder dorthin", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const label = await tickets(page, 2);
  await page.goto(`/#/tickets?mode=split&q=${encodeURIComponent(label)}`);
  await expect(page).toHaveURL(/\/split\?/);
  await page.getByRole("row", { name: /Nr1/ }).click();
  await expect(heading(page, `${label} Nr1`)).toBeVisible();
  await expect(page.getByRole("row", { name: /Nr2/ })).toBeVisible();
  await page.reload();
  await expect(heading(page, `${label} Nr1`)).toBeVisible();
  await expect(page.getByRole("row", { name: /Nr2/ })).toBeVisible();
  await page.getByRole("button", { name: "Im Vollbild öffnen" }).click();
  await expect(page.getByRole("row", { name: /Nr2/ })).toHaveCount(0);
  await expect(heading(page, `${label} Nr1`)).toBeVisible();
  expectClean(page);
});

test("Mehrfachaktion meldet je Ticket das Ergebnis", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const label = await tickets(page, 3);
  await page.goto(`/#/tickets?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: "Tickets (3)" })).toBeVisible();
  const { value: [stale] } = await call(page, "GET", `/odata/v4/Tickets?$filter=Title eq '${label} Nr2'`);
  // Nach dem Laden der Liste geändert: dieses Ticket darf die Mehrfachaktion nicht überschreiben
  await call(page, "PATCH", `/odata/v4/Tickets(${stale.ID})`, { Urgency: 2 }, { "If-Match": stale["@odata.etag"] });
  await page.getByRole("columnheader").getByRole("checkbox").first().click();
  await page.getByRole("button", { name: "Zuweisen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Anwenden auf 3" }).click();
  const result = page.getByRole("dialog");
  await expect(result.getByText("2 von 3 geändert")).toBeVisible();
  await expect(result.getByRole("listitem").filter({ hasText: "Nr2" })).toContainText("Nicht geändert");
  await result.getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByRole("row", { name: /Nr1/ })).toContainText("Alex Brandt");
  await expect(page.getByRole("row", { name: /Nr2/ })).not.toContainText("Alex Brandt");
});

test("Ansicht speichern, als Standard setzen und löschen", async ({ page }) => {
  await login(page, "inhaber@suedwind.example"); // eigener Benutzer: die Standardansicht gilt sonst auch für andere Prüfungen
  const name = unique("Hoch");
  await page.goto("/#/assets?type=server&sort=Number");
  const views = page.getByRole("button", { name: /Ansicht|Standard/ }).first();
  await expect(page.getByRole("heading", { name: /^Geräte \(\d/ })).toBeVisible();
  await views.click();
  await page.getByRole("button", { name: "Sichern als" }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByRole("textbox").first().fill(name);
  await dialog.getByRole("checkbox", { name: /Standard/ }).click();
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(page).toHaveURL(/v=[0-9a-f-]{36}/);
  await page.goto("/#/tickets");
  await page.goto("/#/assets");
  await expect(page).toHaveURL(/type=server/); // Standardansicht greift ohne Angaben in der Adresse
  await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  const { value } = await call(page, "GET", "/api/v1/views?list=assets");
  const view = (value as { id: string; name: string; version: number }[]).find((v) => v.name === name)!;
  await call(page, "DELETE", `/api/v1/views/${view.id}`, undefined, { "If-Match": `W/"${view.version}"` });
  await call(page, "PUT", "/api/v1/me/preferences/view:assets", { value: null });
  expectClean(page);
});

test("Ticket als Arbeitsplatz: zuweisen, Entwurf behalten, Gerät verknüpfen, Verlauf", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const label = await tickets(page, 1);
  await page.goto(`/#/tickets?q=${encodeURIComponent(label)}`);
  await page.getByRole("row", { name: new RegExp(label) }).click();
  await expect(page.getByRole("progressbar", { name: /^Lösung/ })).toBeVisible();
  await page.getByRole("button", { name: "Mir zuweisen" }).click();
  await expect(page.getByText(/Zuständig: Alex Brandt \(/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Mir zuweisen" })).toHaveCount(0);

  await page.getByRole("option", { name: "Interne Notiz" }).click();
  const note = page.getByRole("textbox", { name: "Interne Notiz" });
  await note.fill("Noch nicht fertig");
  await page.reload();
  await expect(note).toHaveValue("Noch nicht fertig"); // bleibt Notiz, wird nicht zur Antwort
  await note.press("Control+Enter");
  await expect(page.getByRole("listitem").filter({ hasText: "Noch nicht fertig" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Interne Notiz" })).toHaveValue("");

  await page.getByRole("button", { name: "Gerät verknüpfen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Kassen-VM", { exact: true }).click();
  await dialog.getByRole("button", { name: "Auswählen" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Kassen-VM" })).toBeVisible();
  expectClean(page);
});

test("Kundenakte und Service-Map: Kennzahlen, Geräte, Karte mit gleichwertiger Liste", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/partners");
  await page.getByRole("row", { name: /Bäckerei Lindental GmbH/ }).click();
  await page.getByRole("button", { name: /^Geräte \d/ }).click();
  await expect(heading(page, "Geräte")).toBeVisible();
  await page.getByRole("row", { name: /Kassen-VM/ }).click();
  await expect(heading(page, "Kassen-VM")).toBeVisible();
  await page.getByRole("tab", { name: "Service-Map" }).click();
  await expect(page.getByRole("link", { name: /^Warenwirtschaftsserver/ })).toBeVisible();
  await page.getByRole("option", { name: "Liste" }).click();
  await expect(page.getByText("Kassen-VM läuft auf Warenwirtschaftsserver")).toBeVisible();
  await page.getByRole("option", { name: "Karte" }).click();
  await page.getByRole("link", { name: /^Warenwirtschaftsserver/ }).press("Enter");
  await expect(heading(page, "Warenwirtschaftsserver")).toBeVisible();
  expectClean(page);
});

for (const scheme of ["light", "dark"] as const)
  test(`Barrierefreiheit der Arbeitsplätze (axe), Darstellung ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme });
    await login(page, "technik@nordlicht.example");
    const findings: string[] = [];
    for (const hash of ["", "tickets?mode=board", "tickets?mode=split", "tickets?group=status", "assets"]) {
      await page.goto(`/#/${hash}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      // Beim Wechsel aus der geteilten Ansicht klappt die Tabelle Spalten kurz ein; dieses Markup kommt aus OpenUI5 (docs/module/oberflaeche.md)
      if (hash === "tickets?group=status") await expect(page.locator(".sapMListTblSubRow").filter({ visible: true })).toHaveCount(0);
      findings.push(...(await scan(page)).map((f) => `${hash || "home"}: ${f}`));
    }
    await page.getByRole("row", { name: /Kassen-VM/ }).click();
    await expect(heading(page, "Kassen-VM")).toBeVisible();
    findings.push(...(await scan(page)).map((f) => `asset: ${f}`));
    expect(findings).toEqual([]);
  });

test("Smartphone: Arbeitsplätze ohne waagerechtes Scrollen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "technik@nordlicht.example");
  for (const hash of ["", "tickets", "tickets?mode=board", "tickets?mode=split", "assets"]) {
    await page.goto(`/#/${hash}`);
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), hash).toBeLessThanOrEqual(0);
  }
  expectClean(page);
});
