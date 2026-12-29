import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, heading, login, unique, watch, mask, popinRules } from "./helpers.ts";

watch();

const printed = (page: Page, kind: string) => page.waitForRequest((r) => r.method() === "HEAD" && r.url().includes(`/api/v1/labels/${kind}?`));
const labelDialog = (page: Page) => mask(page, /^Etiketten drucken/);

test("Annahmeetikett: Größe wählen, drucken, sofort drucken nach der nächsten Annahme, Etikett scannen", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/workshop/repairs");

  const intake = async (device: string) => {
    await page.getByRole("button", { name: "Reparatur anlegen" }).click();
    const form = mask(page, "Reparatur anlegen");
    await form.getByRole("textbox", { name: /^Kunde/ }).fill("Bäckerei");
    await page.getByRole("option", { name: /Lindental/ }).first().click();
    await form.getByRole("textbox", { name: /^Gerätebezeichnung/ }).fill(device);
    await form.getByRole("textbox", { name: /^Seriennummer/ }).fill(device.replaceAll(" ", "-"));
    await form.getByRole("textbox", { name: /^Fehlerbeschreibung/ }).fill("Lüfter schleift");
    await form.getByRole("textbox", { name: /^Zustand/ }).fill("gut");
    await form.getByRole("textbox", { name: /^Zubehör/ }).fill("Netzteil");
    for (const [label, option] of [["Verantwortung für die Datensicherung", "Gerät ohne Daten"], ["Zugang zum Gerät", "Nicht erforderlich"]] as const) await choose(page, form, label, option);
    await form.getByRole("button", { name: "Anlegen" }).click();
    await expect(heading(page, new RegExp(device))).toBeVisible();
  };
  const first = unique("Etikett");
  await intake(first);
  await page.getByRole("button", { name: "Etikett", exact: true }).click();
  await expect(labelDialog(page)).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  // Eigene Größe: unvollständig druckt nicht, danach wird genau sie verwendet
  await choose(page, labelDialog(page), "Etikettengröße", "Eigene Größe …");
  await labelDialog(page).getByRole("button", { name: "Drucken", exact: true }).click();
  await expect(labelDialog(page).getByRole("textbox", { name: /^Breite oder Bandlänge/ })).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Ganze Zahl von 25 bis 200").first()).toBeVisible();
  await labelDialog(page).getByRole("textbox", { name: /^Breite oder Bandlänge/ }).fill("80");
  await labelDialog(page).getByRole("textbox", { name: /^Höhe oder Bandbreite/ }).fill("24");
  const own = printed(page, "repairs");
  await labelDialog(page).getByRole("button", { name: "Drucken", exact: true }).click();
  expect((await own).url()).toContain("format=80x24");
  await expect(labelDialog(page)).toBeHidden();
  await page.getByRole("button", { name: "Etikett", exact: true }).click();
  await expect(labelDialog(page).getByRole("textbox", { name: /^Breite oder Bandlänge/ })).toHaveValue("80");
  await choose(page, labelDialog(page), "Etikettengröße", "62 × 50 mm");
  await labelDialog(page).getByRole("checkbox").click();
  const request = printed(page, "repairs");
  await labelDialog(page).getByRole("button", { name: "Drucken", exact: true }).click();
  expect((await request).url()).toContain("format=62x50");
  await expect(labelDialog(page)).toBeHidden();

  // Der Arbeitsplatz druckt nun nach jeder Annahme von selbst
  await page.goto("/#/workshop/repairs");
  const next = printed(page, "repairs"), second = unique("Sofort");
  await intake(second);
  const url = new URL((await next).url());
  expect(url.searchParams.get("format")).toBe("62x50");
  expect(page.url()).toContain(url.searchParams.get("ids")!);
  const number = (await heading(page, new RegExp(second)).textContent())!.split(" ")[0]!;

  await page.goto("/#/workshop/repairs");
  const scan = page.getByRole("searchbox", { name: /^Etikett scannen/ });
  await scan.fill(number);
  await scan.press("Enter");
  await expect(heading(page, new RegExp(second))).toBeVisible();
});

test("Inventaretiketten: mehrere Geräte und Artikel auswählen und gemeinsam drucken", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  for (const [hash, kind] of [["assets", "assets"], ["stock", "products"]] as const) {
    await page.goto(`/#/${hash}`);
    const boxes = page.getByRole("row").getByRole("checkbox");
    await expect(boxes.nth(2)).toBeVisible();
    await boxes.nth(1).click();
    await boxes.nth(2).click();
    await page.getByRole("button", { name: "Etiketten drucken" }).click();
    await expect(labelDialog(page)).toHaveAccessibleName(/\(2\)/);
    const request = printed(page, kind);
    await labelDialog(page).getByRole("button", { name: "Drucken", exact: true }).click();
    expect(new URL((await request).url()).searchParams.get("ids")!.split(",")).toHaveLength(2);
    await expect(labelDialog(page)).toBeHidden();
  }
});
