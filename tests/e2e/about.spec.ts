import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectClean, login, watch, mask, popinRules } from "./helpers.ts";

watch();

test("Info-Dialog zeigt Version und ist barrierefrei", async ({ page }) => {
  await login(page, "inhaber@suedwind.example");
  await page.getByRole("button", { name: "Benutzermenü" }).click();
  await page.getByRole("menuitem", { name: "Über Nexora One" }).click();
  const dialog = mask(page, "Über Nexora One");
  await expect(dialog).toContainText(/\d+\.\d+\.\d+/);
  const result = await new AxeBuilder({ page }).disableRules(await popinRules(page)).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations).toEqual([]);
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(dialog).toBeHidden();
  expectClean(page);
});
