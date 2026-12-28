import { expect, test } from "@playwright/test";
import { expectClean, heading, PASSWORD, problems, unique, watch } from "./helpers";

/** Kundenportal als eigener Dienst (./nexora portal on). E2E_PORTAL_URL zeigt auf ihn, dahinter steht die Anwendung mit PORTAL_URL. */
const PORTAL = process.env.E2E_PORTAL_URL;
test.skip(!PORTAL, "E2E_PORTAL_URL fehlt");
test.use(PORTAL ? { baseURL: PORTAL } : {});
watch();

const signIn = async (page: import("@playwright/test").Page, user: string) => {
  await page.getByRole("textbox", { name: "E-Mail" }).fill(user);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
};

test("Alle Seiten laufen über die freigegebenen Aufrufe", async ({ page }) => {
  test.setTimeout(150_000);
  // Alte Adresse mit Ziel: führt nach der Anmeldung zur gewünschten Seite
  await page.goto("/portal/#/tickets");
  expect(new URL(page.url()).pathname).toBe("/");
  await signIn(page, "mara@lindental.example");
  await expect(page.getByRole("heading", { level: 1, name: /Anliegen/ })).toBeVisible();
  const first = async (path: string) => {
    const { value } = await (await page.request.get(path)).json() as { value: { id?: string; ID?: string }[] };
    return value[0]!.id ?? value[0]!.ID!;
  };
  const api = "/api/v1/portal/";
  const details = [`tickets/${await first("/odata/v4/Tickets?$top=1")}`, `visits/${await first("/odata/v4/ServiceOrders?$top=1")}`, `invoices/${await first(`${api}invoices`)}`, `contracts/${await first(`${api}contracts`)}`,
    `quotes/${await first(`${api}quotes`)}`, `repairs/${await first(`${api}repairs`)}`, `devices/${await first(`${api}inventory`)}`];
  for (const path of ["", "tickets", "tickets/new", "catalog", "knowledge", "visits", "repairs", "projects", "devices", "company", "users", "notifications", "account", "quotes", "deliveries", "documents", "invoices", "contracts", "status", ...details]) {
    await page.goto(`/#/${path}`);
    await expect(page.locator("h1").filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    // Eine gesperrte Schnittstelle meldete sich hier mit 404
    expect(problems.get(page), path).toEqual([]);
  }
});

test("Neues Anliegen mit Datei und Nachricht", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "mara@lindental.example");
  await expect(page.getByRole("heading", { name: /^Hallo / })).toBeVisible();
  const title = unique("Getrenntes Portal");
  await page.goto("/#/tickets/new");
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: "Was ist passiert, was brauchen Sie?" }).fill("Kommt über den eigenen Dienst.");
  await page.getByRole("button", { name: "Weiter" }).click();
  await page.locator('input[type="file"]').setInputFiles({ name: "notiz.txt", mimeType: "text/plain", buffer: Buffer.from("Inhalt") });
  await page.getByRole("button", { name: "Weiter" }).click();
  await page.getByRole("button", { name: /absenden|senden/i }).click();
  await expect(heading(page, title)).toBeVisible();
  await expect(page.getByText("notiz.txt").first()).toBeVisible();
  await page.reload();
  await expect(page.getByText("notiz.txt").first()).toBeVisible();
  expectClean(page);
});

test("Zugänge des Teams werden mit klarem Hinweis abgewiesen", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "technik@nordlicht.example");
  await expect(page.getByText("Dieser Zugang gehört zur internen Anwendung. Bitte melden Sie sich dort an.")).toBeVisible();
});
