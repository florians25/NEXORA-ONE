import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, login, unique, watch, popinRules } from "./helpers.ts";

watch();

const O = "/odata/v4";
const first = async (page: Page, query: string) => ((await (await page.request.get(`${O}/${query}`)).json()) as { value: { ID: string }[] }).value[0]!.ID;
async function send<T>(page: Page, method: "POST" | "PUT", url: string, data: object, headers: Record<string, string> = {}) {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const r = await page.request.fetch(url, { method, data, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, ...headers } });
  expect(r.ok(), `${url}: ${await r.text()}`).toBe(true);
  return await r.json() as T;
}
const accessible = async (page: Page) => expect.poll(async () => (await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]!.target.join(" ")}`)).toEqual([]);

test("Stern auf jeder Detailseite, Favoriten und Verlauf auf der Startseite", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const pages: [string, string][] = [
    ["Ticket", `tickets/${await first(page, "Tickets?$top=1")}`], ["Serviceauftrag", `orders/${await first(page, "ServiceOrders?$top=1")}`], ["Gerät", `assets/${await first(page, "ConfigurationItems?$top=1")}`],
    ["Artikel", `products/${await first(page, "Products?$top=1")}`], ["Vertrag", `contracts/${await first(page, "Contracts?$top=1")}`], ["Projekt", `projects/${await first(page, "Projects?$filter=Template eq false&$top=1")}`],
    ["Angebot", `quotes/${await first(page, "SalesDocuments?$filter=Kind eq 'quote'&$top=1")}`], ["Geschäftspartner", `partners/${await first(page, "BusinessPartners?$top=1")}`]
  ];
  const star = page.getByRole("button", { name: "Favorit", exact: true }).filter({ visible: true });
  const titles: string[] = [];
  for (const [kind, path] of pages) {
    await page.goto(`/#/${path}`);
    await expect(star, kind).toHaveCount(1);
    if (await star.getAttribute("aria-pressed") === "false") await star.click();
    await expect(star, kind).toHaveAttribute("aria-pressed", "true");
    titles.push((await page.getByRole("heading", { level: 1 }).filter({ visible: true }).first().innerText()).trim());
  }
  await page.goto("/#/");
  const card = page.locator("[id$='--card-favorites']");
  await expect(card.getByRole("listitem").first()).toBeVisible();
  const more = card.getByRole("button", { name: /^Weitere/ }); // die Karte zeigt acht und lädt auf Klick nach
  if (await more.isVisible()) await more.click();
  for (const title of titles) await expect(card.getByText(title, { exact: false }).first()).toBeVisible();
  await expect(page.locator("[id$='--card-recent']").getByRole("listitem").first()).toContainText(titles.at(-1)!);
  await accessible(page);

  // Vom Favoriten zur Seite und wieder ohne Stern
  await card.getByRole("listitem").filter({ hasText: titles[4]! }).first().click();
  await expect(page).toHaveURL(new RegExp(pages[4]![1]));
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await page.goto("/#/");
  await expect(card.getByRole("listitem").filter({ hasText: titles[0]! }).first()).toBeVisible();
  await expect(card.getByRole("listitem").filter({ hasText: titles[4]! })).toHaveCount(0);
  expectClean(page);
});

test("Listen nach eigenen Feldern filtern; ohne passendes Feld bleibt die Leiste schlank", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const key = `kreis${Date.now().toString(36)}`, label = unique("Kundenkreis");
  // Vor dem Anlegen kennt die Auftragsliste kein eigenes Feld
  await page.goto("/#/orders");
  await expect(page.getByRole("combobox", { name: /^Status/ })).toBeVisible();
  const title = unique("Auftrag mit Kreis"), partner = await first(page, "BusinessPartners?$filter=startswith(Name,'Kanzlei')");
  const order = (await send<{ ID: string }>(page, "POST", `${O}/ServiceOrders`, { Title: title, PartnerID: partner, Type: "onsite", Description: "x" })).ID;
  await send(page, "POST", "/api/v1/custom-fields", { object: "order", key, type: "select", labelDe: label, options: ["Nord", "Süd"] });
  await send(page, "PUT", `/api/v1/custom-values/order/${order}`, { values: { [key]: "Süd" } }, { "If-Match": "*" });

  await page.reload();
  const filter = page.locator("[id$='--filter-custom']");
  await expect(filter).toBeVisible();
  const choose = async (value: string) => { await page.locator("[id$='--filter-custom-arrow']").click(); await page.locator("li[role=option]").filter({ hasText: `${label}: ${value}` }).click(); await page.keyboard.press("Escape"); };
  const rows = page.locator("[id$='--table']").getByRole("row");
  await choose("Süd");
  await expect(page).toHaveURL(/custom=/);
  await expect(rows.filter({ hasText: title })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Aufträge (1)" })).toBeVisible();
  await page.reload(); // der Filter steht in der Adresse
  await expect(page.getByRole("heading", { name: "Aufträge (1)" })).toBeVisible();
  await choose("Süd");
  await choose("Nord");
  await expect(page.getByRole("heading", { name: "Aufträge (0)" })).toBeVisible();
  await page.getByRole("button", { name: "Zurücksetzen" }).click();
  await expect(rows.filter({ hasText: title })).toBeVisible();
  await accessible(page);
  expectClean(page);
});
