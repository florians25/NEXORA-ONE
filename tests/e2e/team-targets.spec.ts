import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, login, problems, unique, watch, mask, popinRules } from "./helpers.ts";

// Interne Fristen je Priorität einstellen; Mehrfachaktionen über alle Treffer eines Filters
watch();
test.setTimeout(70_000);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(500); await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); } };
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const dialog = (page: Page) => mask(page).last();
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Legt Einträge über die Schnittstelle der angemeldeten Seite an */
const create = (page: Page, set: string, bodies: object[]) => page.evaluate(async ([url, list]) => {
  const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  for (let i = 0; i < list.length; i += 5)
    for (const r of await Promise.all(list.slice(i, i + 5).map((b) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": token }, body: JSON.stringify(b) }))))
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
}, [`/odata/v4/${set}`, bodies] as const);
const many = (label: string) => Array.from({ length: 55 }, (_, i) => `${label} ${String(i + 1).padStart(2, "0")}`);

test("Interne Fristen: eigene Geschäftszeit und Zeiten je Priorität", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const name = unique("Leitstelle");
  await page.goto("/#/itsm-settings");
  await button(page, "Warteschlange anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(name);
  await dialog(page).getByRole("textbox", { name: /^Übernahme binnen Stunden/ }).fill("4");
  await expect(dialog(page).getByText("Wie Standard-SLA (Standard)").last()).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: /Kritisch/ })).toHaveCount(0);
  await dialog(page).getByRole("checkbox", { name: /Eigene Zeiten je Priorität/ }).click();
  await dialog(page).getByRole("textbox", { name: "1 Kritisch, Übernahme binnen Stunden" }).fill("0,5");
  await shot(page, "team");
  await accessible(page);
  await button(page, "Sichern").click();
  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("Übernahme 4 h");
  await expect(row).toContainText("1 Kritisch: Übernahme 30 min");
  // Wieder geöffnet stehen die Werte da; Haken heraus verwirft die Abweichungen
  await row.click();
  await expect(dialog(page).getByRole("textbox", { name: "1 Kritisch, Übernahme binnen Stunden" })).toHaveValue("0,5");
  await dialog(page).getByRole("checkbox", { name: /Eigene Zeiten je Priorität/ }).click();
  await button(page, "Sichern").click();
  await expect(row).not.toContainText("Kritisch");
  expectClean(page);
});

test("Alle Treffer auswählen: Wiedervorlagen erledigen, auch die noch nicht geladenen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const label = unique("Nachfassen"), partner = await page.evaluate(async () => ((await (await fetch("/odata/v4/BusinessPartners?$select=ID&$filter=IsCustomer eq true&$top=1")).json()) as { value: { ID: string }[] }).value[0].ID);
  await create(page, "Activities", many(label).map((Subject) => ({ Kind: "task", Subject, PartnerID: partner, DueAt: new Date().toISOString() })));
  await page.goto(`/#/sales-activities?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: /\(55\)/ })).toBeVisible();
  const all = button(page, "Alle 55 auswählen"), select = page.getByRole("checkbox", { name: "Alle markieren" }).first();
  await expect(all).toHaveCount(0);
  await select.click();
  await expect(all).toBeVisible();
  await shot(page, "auswahl");
  await accessible(page);
  // Eine Zeile abgewählt: Es geht wieder nur um die gewählten
  await page.getByRole("row", { name: new RegExp(label) }).first().getByRole("checkbox").click();
  await expect(all).toHaveCount(0);
  await select.click();
  await all.click();
  await expect(all).toHaveCount(0);
  await button(page, "Auswahl erledigen").click();
  // Der Server lehnt zwischendurch ab: Die Aktion wartet und macht weiter
  let refused = 0;
  await page.route("**/odata/v4/Activities(*)", (route) => route.request().method() === "PATCH" && refused < 3
    ? (refused++, route.fulfill({ status: 429, json: { error: { code: "RATE_LIMITED", message: "Zu viele Anfragen." } } })) : route.continue());
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("55 Wiedervorlagen");
  await ask.getByRole("button", { name: "Erledigen" }).click();
  await expect(dialog(page)).toContainText("55 von 55 geändert", { timeout: 30_000 });
  expect(refused).toBe(3);
  await expect(dialog(page).getByRole("listitem")).toHaveCount(0);
  await shot(page, "ergebnis");
  await button(page, "Schließen").click();
  await expect(page.getByRole("heading", { name: /\(0\)/ })).toBeVisible();
  expect(problems.get(page)).toEqual([1, 2, 3].map(() => expect.stringMatching(/^429 .*Activities/)));
});

test("Alle Treffer auswählen: Artikel gemeinsam ändern", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const label = unique("Kabel");
  await create(page, "Products", many(label).map((Name) => ({ Name, SalesPrice: "10.00" })));
  await page.goto(`/#/products?q=${encodeURIComponent(label)}`);
  await expect(page.getByRole("heading", { name: /\(55\)/ })).toBeVisible();
  await page.getByRole("checkbox", { name: "Alle markieren" }).first().click();
  await button(page, "Alle 55 auswählen").click();
  await page.locator("[id$='--bulk']").click();
  await expect(dialog(page)).toContainText("55");
  await dialog(page).getByRole("combobox").first().press("F4");
  await page.getByRole("option", { name: "Status" }).click();
  await dialog(page).getByRole("combobox", { name: "Status" }).press("F4");
  await page.getByRole("option", { name: "Inaktiv" }).click();
  await button(page, "Sichern").click();
  await expect(page.getByRole("heading", { name: /\(0\)/ })).toBeVisible();
  expectClean(page);
});
