import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { login, unique, watch, mask, headerAction, popinRules, openSection } from "./helpers.ts";

watch();
test.setTimeout(80_000);
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png`, fullPage: true }); } };
const axe = async (page: Page) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 4)])).toEqual([]);
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const dialog = (page: Page) => mask(page).last();
const choose = async (page: Page, label: string, option: RegExp) => {
  await dialog(page).getByRole("combobox", { name: label }).focus();
  await page.keyboard.press("F4");
  await page.getByRole("option", { name: option }).click();
  await expect(page.getByRole("option", { name: option }).filter({ visible: true })).toHaveCount(0);
};

test("Eigener Status: anlegen, am Ticket setzen, in der Liste sehen und wieder entfernen", async ({ page }) => {
  const name = unique("Teil bestellt"), title = unique("Drucker");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/queues");
  await button(page, "Eigenen Status anlegen").click();
  await dialog(page).getByRole("textbox", { name: "Name" }).fill(name);
  await choose(page, "Zählt als", /Lieferant/);
  await shot(page, "neu");
  await axe(page);
  await button(page, "Sichern").click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Lieferant");

  const id = await page.evaluate(async (Title) => {
    const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
    const partner = (await (await fetch("/odata/v4/BusinessPartners?$filter=startswith(Name,'Bäckerei')&$select=ID")).json() as { value: { ID: string }[] }).value[0]!.ID;
    const res = await fetch("/odata/v4/Tickets", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": token }, body: JSON.stringify({ Type: "incident", Title, Description: "Druckt nicht", PartnerID: partner }) });
    const body = await res.json() as { ID?: string }; if (!body.ID) throw new Error(JSON.stringify(body)); return body.ID;
  }, title);
  await page.goto(`/#/tickets/${id}`);
  await openSection(page, "Verlauf");
  await headerAction(page, "Eigener Status");
  await choose(page, "Eigener Status", new RegExp(name));
  await button(page, "Sichern").click();
  await expect(page.getByText(`Eigener Status: ${name}`)).toBeVisible();
  await shot(page, "ticket");
  await axe(page);

  await page.goto(`/#/tickets?q=${encodeURIComponent(title)}`);
  const row = page.getByRole("row", { name: new RegExp(title) });
  await expect(row).toContainText(name);
  await shot(page, "liste");
  await row.click();
  await headerAction(page, "Eigener Status");
  await choose(page, "Eigener Status", /Kein eigener Status/);
  await button(page, "Sichern").click();
  await expect(page.getByText("Wartet auf Lieferanten").filter({ visible: true }).first()).toBeVisible();
});
