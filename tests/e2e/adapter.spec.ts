import AxeBuilder from "@axe-core/playwright";
import { createServer } from "node:http";
import { expect, type Page, test } from "@playwright/test";
import { login, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.map((v) => v.id)).toEqual([]);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}${name}.png` }); };
const choose = async (page: Page, label: string, value: string | RegExp) => {
  await mask(page).getByRole("combobox", { name: label, exact: true }).focus();
  await page.keyboard.press("F4");
  const option = page.getByRole("option", { name: value, exact: true });
  await option.click();
  await expect(option).toBeHidden();
};
const save = (page: Page) => mask(page).getByRole("button", { name: "Sichern" }).click();

test("Ereigniseingang: Alertmanager anbinden, Alarm wird ein Ticket", async ({ page, request, baseURL }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/events");
  await page.getByRole("button", { name: "Quelle anlegen" }).click();
  const dialog = mask(page), name = unique("Prometheus");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await choose(page, "Art", "Prometheus Alertmanager");
  await choose(page, "Kunde der Quelle", /^Bäckerei Lindental GmbH/);
  await expect(dialog.getByText("Ohne Signatur: Dieses System")).toBeVisible();
  await shot(page, "source");
  await axe(page);
  await save(page);
  const keys = mask(page, "Schlüssel"), address = await keys.getByRole("textbox", { name: "Adresse" }).inputValue(), key = await keys.getByRole("textbox", { name: "Schlüssel" }).inputValue();
  await expect(keys.getByText(/webhook_configs/)).toBeVisible();
  await shot(page, "key");
  await keys.getByRole("button", { name: "Schließen" }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Ohne Signatur");
  const title = unique("Dienst antwortet nicht");
  const sent = await request.post(`${baseURL}${new URL(address).pathname}`, { headers: { authorization: `Bearer ${key}` }, data: { version: "4", status: "firing", truncatedAlerts: 0, alerts: [{ status: "firing", labels: { alertname: "Down", severity: "critical" }, annotations: { summary: title }, startsAt: new Date().toISOString(), fingerprint: title }] } });
  expect(sent.status()).toBe(202);
  await page.reload();
  await expect(page.getByRole("row", { name: new RegExp(title) })).toContainText("Ticket angelegt");
  await shot(page, "events");
  await axe(page);
});

// Ersatzserver in Node; geprüft ist der eigene Abgleich, kein echtes Fernwartungssystem
test("Geräteabgleich: Quelle anlegen, Vorschau ansehen, Auswahl übernehmen", async ({ page }) => {
  test.setTimeout(90_000);
  const port = Number(process.env.E2E_DEVICES_PORT ?? 3198), tag = Date.now().toString(36), name = unique("Fernwartung"), list = (n: number) => Array.from({ length: n }, (_x, i) => ({ id: `${tag}-${i}`, name: `EMPFANG-${tag}-${i}`, serialNumber: i === 2 || i === 3 ? `DOPPELT-${tag}` : `SN-${tag}-${i}`, manufacturer: "Beispiel", model: "Desk 5", lastSeen: "2026-03-02T08:00:00Z" }));
  let count = 4, calls = 0;
  const rmm = createServer((_req, res) => { calls++; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(list(count))); });
  await new Promise<void>((r) => rmm.listen(port, "127.0.0.1", r));
  try {
    await login(page, "inhaber@nordlicht.example");
    await page.goto("/#/itsm-settings/devices");
    await page.getByRole("button", { name: "Gerätequelle anlegen" }).click();
    const dialog = mask(page);
    await dialog.getByRole("textbox", { name: "Name" }).first().fill(name);
    await choose(page, "Art", "Microsoft 365 (Intune)");
    await expect(dialog.getByRole("textbox", { name: "Verzeichnis-ID (Mandant)" })).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Adresse der Liste" })).toBeHidden();
    await shot(page, "intune");
    await choose(page, "Art", "JSON-Liste");
    await choose(page, "Kunde", /^Bäckerei Lindental GmbH/);
    await dialog.getByRole("textbox", { name: "Adresse der Liste" }).fill(`http://127.0.0.1:${port}/devices`);
    await dialog.getByLabel("Geheimnis").fill("nur-ein-test");
    await choose(page, "Abruf", "Täglich");
    await shot(page, "device-source");
    await axe(page);
    await save(page);
    const row = page.getByRole("row", { name: new RegExp(name) });
    await expect(row).toContainText("Noch nie");
    await expect(row).toContainText("Täglich");
    await shot(page, "devices");
    await row.getByRole("button", { name: /Abrufen/ }).click();
    const preview = mask(page, /^Vorschau/);
    await expect(preview.getByText("Neu: 2 · Geändert: 0 · Unverändert: 0 · Fehlt in der Quelle: 0 · Nicht eindeutig: 2")).toBeVisible();
    await shot(page, "preview");
    await axe(page);
    // Die Vorschau bleibt liegen und öffnet sich ohne neuen Abruf
    await preview.getByRole("button", { name: "Schließen" }).click();
    const before = calls;
    await row.getByRole("button", { name: /Prüfen \(2\)/ }).click();
    await expect(preview.getByRole("button", { name: "Übernehmen (2)" })).toBeEnabled();
    expect(calls).toBe(before);
    await preview.getByRole("button", { name: "Neu abrufen" }).click();
    await expect.poll(() => calls).toBe(before + 1);
    await preview.getByRole("button", { name: "Übernehmen (2)" }).click();
    await expect(preview).toBeHidden();
    count = 1;
    await row.getByRole("button", { name: /Abrufen/ }).click();
    await expect(preview.getByRole("row", { name: new RegExp(`EMPFANG-${tag}-1`) })).toContainText("Fehlt in der Quelle");
    await expect(preview.getByRole("button", { name: "Übernehmen (0)" })).toBeDisabled();
    await preview.getByRole("button", { name: "Schließen" }).click();

    // Am Gerät steht, wann die Quelle es zuletzt gesehen hat
    const id = await page.evaluate(async (serial) => ((await (await fetch(`/odata/v4/ConfigurationItems?$select=ID&$filter=SerialNumber eq '${serial}'`)).json()) as { value: { ID: string }[] }).value[0]!.ID, `SN-${tag}-0`);
    await page.goto(`/#/assets/${id}`);
    await expect(page.getByText(new RegExp(`02\\.03\\.2026.*\\(${name}\\)`))).toBeVisible();
    await shot(page, "asset");
    await axe(page);
  } finally { rmm.close(); }
});

test("Wartung nach Grenzwert: Plan anlegen, Messwert löst einen Auftrag aus", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const title = unique("Toner tauschen"), unit = `Toner % ${Date.now().toString(36).slice(-5)}`;
  const { ID, Name, Partner } = await page.evaluate(async () => ((await (await fetch(`/odata/v4/ConfigurationItems?$select=ID,Name&$expand=Partner($select=Name)&$top=1&$orderby=Number&$filter=${encodeURIComponent("Type eq 'printer' and Present eq true and PartnerID ne null")}`)).json()) as { value: { ID: string; Name: string; Partner: { Name: string } }[] }).value[0]!);
  await page.goto("/#/workshop/maintenance?mode=plans");
  await page.getByRole("button", { name: "Wartungsplan anlegen" }).click();
  const dialog = mask(page);
  await dialog.getByPlaceholder("Kunden suchen").fill(Partner.Name);
  await page.getByRole("option", { name: new RegExp(Partner.Name) }).first().click();
  await dialog.getByRole("textbox", { name: "Titel" }).fill(title);
  await choose(page, "Gerät", new RegExp(`^${Name}`));
  await choose(page, "Auslöser", "Grenzwert");
  await dialog.getByRole("textbox", { name: "Einheit" }).fill(unit);
  await dialog.getByRole("textbox", { name: "Grenzwert" }).fill("20");
  await shot(page, "plan");
  await axe(page);
  await save(page);
  await expect(page.getByRole("row", { name: new RegExp(title) })).toContainText(`Unter 20 ${unit}`);
  await shot(page, "plans");
  await page.goto(`/#/assets/${ID}`);
  await openSection(page, "Reparatur und Wartung");
  await page.getByRole("button", { name: "Zählerstand erfassen" }).click();
  await dialog.getByRole("textbox", { name: "Einheit" }).fill(unit);
  await dialog.getByRole("textbox", { name: "Zählerstand oder Messwert" }).fill("18");
  await dialog.getByRole("checkbox", { name: /Wert kann steigen und fallen/ }).click();
  await shot(page, "reading");
  await axe(page);
  await save(page);
  await expect(page.getByText(`18 ${unit}`).first()).toBeVisible();
  await page.goto("/#/workshop/maintenance?mode=plans");
  // Je nach Breite steht die Schaltfläche in der Kopfzeile oder im Menü „…“
  const more = page.locator(".sapFDynamicPageTitle").filter({ visible: true }).getByRole("button", { name: "Zusätzliche Optionen" }), run = page.getByRole("button", { name: "Fällige Aufträge erzeugen" });
  await expect(run.or(more).first()).toBeVisible();
  if (await more.isVisible()) await more.click();
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/maintenance-plans/run") && r.ok()), run.click()]);
  await page.goto(`/#/assets/${ID}`);
  await expect(page.getByRole("row", { name: new RegExp(title) }).first()).toBeVisible();
});
