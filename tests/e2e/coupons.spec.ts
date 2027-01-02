import { expect, test } from "@playwright/test";
import { expectClean, heading, login, mask, unique, watch } from "./helpers.ts";

watch();

test("Coupon und Werbetext pflegen, einzeln drucken, sperren", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/coupons");
  // Druckort je Kasse: auf einzelnen Zettel und wieder zurück an den Bon
  const place = page.locator('[id$="--placing"]').getByRole("combobox").first(), option = async (name: string) => { await place.focus(); await page.keyboard.press("F4"); await page.getByRole("option", { name }).click(); };
  await expect(place).toContainText("Am Bon");
  await option("Einzelner Zettel"); await expect(place).toContainText("Einzelner Zettel");
  await page.reload(); await expect(place).toContainText("Einzelner Zettel");
  await option("Am Bon"); await expect(place).toContainText("Am Bon");
  await page.reload(); await expect(place).toContainText("Am Bon");
  const id = (name: string) => page.locator(`[id$="--${name}"]`).filter({ visible: true }), name = unique("Coupon");
  await id("create").click();
  const form = mask(page, "Coupon oder Werbetext anlegen"), field = (label: string) => form.getByRole("textbox", { name: new RegExp(`^${label}`) });
  await field("Überschrift").fill(name);
  await field("Nachlass").fill("5");
  await field("Mindesteinkauf").fill("25");
  await form.getByRole("button", { name: "Anlegen", exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
  const main = page.locator('[id$="--main"]').filter({ visible: true }).last();
  await expect(main).toContainText("25,00"); await expect(main).toContainText("60 Tage ab Druck");
  await expectClean(page);
  await id("print").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Einzeln drucken" }).click();
  const frame = page.locator('iframe[src*="coupon-prints"]');
  await expect(frame).toBeVisible();
  const pdf = await page.request.get((await frame.getAttribute("src"))!);
  expect([pdf.status(), pdf.headers()["content-type"], pdf.headers()["content-security-policy"]]).toEqual([200, "application/pdf", expect.stringContaining("frame-ancestors 'self'")]);
  await page.keyboard.press("Escape");
  // Ausgegeben: Der Nachlass steht fest, der Text nicht
  await id("edit").click();
  const edit = mask(page, "Bearbeiten");
  await expect(edit.getByText(/schon ausgegeben/)).toBeVisible();
  await expect(edit.getByRole("textbox", { name: /^Nachlass/ })).toHaveCount(0);
  await edit.getByRole("textbox", { name: /^Text/ }).fill("Gilt in unserem Laden");
  await edit.getByRole("button", { name: "Sichern", exact: true }).click();
  await expect(main).toContainText("Gilt in unserem Laden");
  await id("block").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sperren" }).click();
  await expect(id("start")).toBeVisible();
  await page.goto("/#/coupons");
  await expect(id("table").getByRole("row", { name: new RegExp(name) })).toContainText("Gesperrt");
  await expectClean(page);
});
