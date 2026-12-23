import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "Demo-Zugang-2026!";
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Jeder Test schlägt fehl, wenn UI5 Fehler protokolliert oder der Server ablehnt. */
const problems = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
});

async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
}
const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}

async function createAsset(page: Page, name: string) {
  await page.goto("/#/assets");
  await page.getByRole("button", { name: "Gerät anlegen" }).click();
  const dialog = page.getByRole("dialog");
  // Nach dem Öffnen setzt der Dialog den Fokus auf das erste Feld; vorher Getipptes landet sonst dort
  await expect(dialog.getByRole("combobox", { name: "Kunde" })).toBeFocused();
  await dialog.getByRole("combobox", { name: "Kunde" }).fill("Bäckerei Lindental GmbH");
  await page.keyboard.press("Enter");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(heading(page, name)).toBeVisible();
}

test("Geräte: anlegen, bearbeiten, Beziehung, Auswirkung, Filter in der URL", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  const host = unique("Host"), guest = unique("Gast");
  await createAsset(page, host);
  await createAsset(page, guest);

  await page.getByRole("button", { name: "Bearbeiten" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Seriennummer" }).fill("SN-E2E");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("SN-E2E")).toBeVisible();

  await page.getByRole("button", { name: "Beziehung hinzufügen" }).click();
  await dialog.getByRole("combobox", { name: "Gerät" }).fill(host);
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("gridcell", { name: new RegExp(host) });
  await expect(row).toBeVisible();

  await row.click();
  await expect(heading(page, host)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: guest })).toContainText("Ebene 1");

  await page.goto(`/#/assets?q=${encodeURIComponent(host)}`);
  await expect(page.getByRole("heading", { name: "Geräte (1)" })).toBeVisible();
  await page.goto("/#/assets?expiring=1");
  await expect(page.getByRole("gridcell", { name: /^lindental\.example/ })).toBeVisible();
  await expect(page.getByRole("gridcell", { name: new RegExp(host) })).toBeHidden();
  expect(problems.get(page)).toEqual([]);
});

test("Externer Kunde sieht nur eigene Geräte, ohne interne Angaben und ohne abgelehnte Anfragen", async ({ page }) => {
  await login(page, "h.voss@voss-partner.example");
  await page.goto("/#/assets");
  await expect(page.getByRole("heading", { name: "Geräte (0)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Gerät anlegen" })).toBeHidden();
  expect(problems.get(page)).toEqual([]);

  await page.context().clearCookies();
  await login(page, "mara@lindental.example");
  await page.goto("/#/assets");
  await expect(page.getByRole("gridcell", { name: /^Warenwirtschaftsserver/ })).toBeVisible();
  await accessible(page);
  await page.getByRole("gridcell", { name: /^Warenwirtschaftsserver/ }).click();
  await expect(heading(page, "Warenwirtschaftsserver")).toBeVisible();
  await expect(page.getByRole("gridcell", { name: /^Kassen-VM/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Bearbeiten" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Beziehung hinzufügen" })).toBeHidden();
  await expect(page.getByText("Tresor-Verweis")).toHaveCount(0);
  await expect(page.getByText("Backstube")).toHaveCount(0);
  await accessible(page);
  expect(problems.get(page)).toEqual([]);
});
