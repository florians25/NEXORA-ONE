import { localDay } from "@nexora/domain";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, login, portalLogin, unique, watch } from "./helpers.ts";

watch();
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const api = (page: Page, method: string, url: string, body?: unknown, version?: number | "*") => page.evaluate(async ([m, u, b, v]) => {
  const token = (await fetch("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  const res = await fetch(u as string, { method: m as string, headers: { "x-csrf-token": token, ...(b ? { "content-type": "application/json" } : {}), ...(v ? { "if-match": v === "*" ? "*" : `W/"${v as number}"` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, never> };
}, [method, url, body, version] as const);

test("Eingangsrechnung ohne Steuer: Steuerschuld prüfen und entscheiden", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const supplier = await api(page, "GET", "/odata/v4/BusinessPartners?$select=ID&$filter=startswith(Name,'Alpen')"), number = unique("AT");
  const made = await api(page, "POST", "/api/v1/supplier-invoices", { supplierId: (supplier.body.value as { ID: string }[])[0]!.ID, supplierNumber: number, invoiceDate: localDay(Date.now(), "Europe/Berlin"), receivedOn: localDay(Date.now(), "Europe/Berlin"), netTotal: "100.00", taxTotal: "0.00", grossTotal: "100.00", items: [{ name: "Lizenz", quantity: "1", unitPrice: "100", netAmount: "100.00", taxRate: "0" }] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await page.goto(`/#/purchase/invoices/${made.body.id as string}`);
  await page.getByRole("button", { name: "Steuerschuld prüfen" }).click();
  const form = page.getByRole("dialog", { name: /Steuerschuld prüfen/ });
  await expect(form.getByText("Auf dieser Rechnung steht keine Umsatzsteuer.")).toBeVisible();
  await accessible(page);
  await choose(page, form, "Steuerschuld", "Keine Steuerschuld");
  await form.getByRole("button", { name: "Sichern" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("Keine Steuerschuld").filter({ visible: true }).first()).toBeVisible();
});

test("Fakturavorrat: Teilmenge abtrennen und wieder zusammenführen; Kontoauszug des Kunden", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const [item] = (await api(page, "GET", "/api/v1/finance/billables")).body.value as unknown as { partnerId: string }[];
  await page.goto("/#/finance/billables");
  const joins = page.getByRole("link", { name: "Zusammenführen" });
  await page.getByRole("link", { name: "Teilen" }).first().click();
  const form = page.getByRole("dialog", { name: /Nur einen Teil abrechnen/ });
  await form.getByRole("textbox", { name: "Menge, die jetzt berechnet wird" }).fill("0,25");
  await accessible(page);
  await form.getByRole("button", { name: "Teilen" }).click();
  await expect(form).toBeHidden();
  await expect(joins).toHaveCount(2);
  await accessible(page);
  await joins.first().click();
  await expect(joins).toHaveCount(0);
  await page.goto(`/#/finance/partners/${item!.partnerId}`);
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Kontoauszug" }).click();
  expect((await file).suggestedFilename()).toMatch(/^Kontoauszug .*\.pdf$/);
});

test("Kundenportal: Kontoauszug als PDF", async ({ page }) => {
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/invoices");
  const button = page.getByRole("button", { name: "Kontoauszug als PDF" });
  await expect(button).toBeVisible();
  await accessible(page);
  const res = await page.request.get("/api/v1/portal/open-items/pdf");
  expect([res.status(), res.headers()["content-type"]]).toEqual([200, "application/pdf"]);
});
