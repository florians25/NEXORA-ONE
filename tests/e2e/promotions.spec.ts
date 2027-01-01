import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectClean, heading, login, mask, popinRules, unique, watch } from "./helpers.ts";

watch();

test("Aktion anlegen, Artikel per PLU und Warengruppe aufnehmen, freigeben, Bericht und Scanliste", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/promotions");
  const id = (name: string) => page.locator(`[id$="--${name}"]`).filter({ visible: true });
  const name = unique("Aktion"), day = (days: number) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(Date.now() + days * 86_400_000));
  await id("create").click();
  const form = mask(page, "Aktion anlegen");
  await form.getByRole("textbox", { name: /^Bezeichnung/ }).fill(name);
  for (const [label, value] of [["Gültig von", day(0)], ["Gültig bis", day(1)]] as const) { const box = form.getByRole("combobox", { name: new RegExp(`^${label}`) }).or(form.getByRole("textbox", { name: new RegExp(`^${label}`) })); await box.fill(value); await box.press("Tab"); }
  await form.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(heading(page, name)).toBeVisible();

  // PLU 111 ist die Fixiereinheit; Festpreis
  const entry = (field: string) => id(field).locator("input");
  await entry("code").fill("111");
  await id("kind").click();
  await page.getByRole("option", { name: /preis/i }).first().click();
  await entry("value").fill("179,00");
  await id("add").click();
  const row = id("items").getByRole("row", { name: /Fixiereinheit/ });
  await expect(row).toContainText("195,16");
  await expect(row).toContainText("111");
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  await id("release").click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Freigeben" }).click();
  await expect(id("end")).toBeVisible();
  // Nach der Freigabe stehen Preise fest, der Bericht läuft mit
  await expect(id("add")).toHaveCount(0);
  await expect(id("reportHost")).toContainText("Fixiereinheit");
  const key = /promotions\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  for (const path of [`promotions/${key}/report?format=pdf`, `scan-list?promotionId=${key}&format=pdf`]) { const file = await page.request.get(`/api/v1/cash/${path}`); expect(file.headers()["content-type"]).toContain("application/pdf"); }

  // Die Vorschau zeigt das PDF eingebettet; eine Ablehnung stünde unten in expectClean
  await id("ownScanList").click();
  await expect(page.locator('iframe[src*="scan-list"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await id("end").click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Heute beenden" }).click();
  await page.goto("/#/promotions");
  await expect(id("table").getByRole("row", { name: new RegExp(name) })).toContainText(day(0));
  await expectClean(page);
});
