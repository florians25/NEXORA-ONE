import { expect, type Page, test } from "@playwright/test";

export const PASSWORD = "Demo-Zugang-2026!";
export const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Jeder Test schlägt fehl, wenn UI5 Fehler protokolliert oder der Server unerwartet ablehnt. */
export const problems = new WeakMap<Page, string[]>();
export const watch = () => test.beforeEach(({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on("pageerror", (e) => list.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/unload is not allowed|Failed to load resource/.test(m.text())) list.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400 && r.status() !== 401) list.push(`${r.status()} ${r.url()}`); });
});
export const expectClean = (page: Page) => expect(problems.get(page)).toEqual([]);

export async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Startseite" })).toBeVisible();
}
export const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });
export const field = (page: Page, label: string) => page.getByRole("textbox", { name: new RegExp(`^${label}:?$`) });
