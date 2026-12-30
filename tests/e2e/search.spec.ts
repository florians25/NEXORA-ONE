import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, heading, login, problems, unique, watch, mask, popinRules, openSection } from "./helpers.ts";

watch();

const O = "/odata/v4";
async function create(page: Page, set: string, data: object) {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const r = await page.request.post(`${O}/${set}`, { data, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token } });
  expect(r.status()).toBe(201);
  return await r.json() as { ID: string; Number: string };
}
/** Zwei ähnliche Kunden am selben Ort; der zweite mit Ticket und Kundennummer */
async function twins(page: Page) {
  const name = unique("Uhrmacherei Zwilling"), phone = (n: number) => `+49 341 ${n}${Math.floor(Math.random() * 1e6)}`, site = [{ Name: "Laden", Street: "Markt 1", PostalCode: "04109", City: "Leipzig", IsPrimary: true }];
  const keep = await create(page, "BusinessPartners", { Name: `${name} GmbH`, IsCustomer: true, Phone: phone(1), Sites: site });
  const drop = await create(page, "BusinessPartners", { Name: name, IsCustomer: true, Email: `${name.split(" ")[2]}@zwilling.example`, Phone: phone(2), Sites: site });
  const ticket = await create(page, "Tickets", { PartnerID: drop.ID, Type: "incident", Title: `Uhr steht ${name}`, Description: "x", Impact: 2, Urgency: 2 });
  return { name, keep, drop, ticket };
}
async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
}

test("Globale Suche: Tastaturkürzel, Vorschläge, Ergebnisseite mit Art, zurück aus dem Treffer", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const box = page.getByRole("searchbox", { name: "Alles durchsuchen" });
  await page.keyboard.press("Control+k");
  await expect(box).toBeFocused();
  await box.fill("Lindental");
  await expect(page.getByRole("option", { name: /Bäckerei Lindental GmbH/ }).first()).toBeVisible();
  await box.press("Enter");
  await expect(heading(page, "Suche nach „Lindental“")).toBeVisible();
  await expect(page).toHaveURL(/#\/search\?q=Lindental$/);
  await page.getByRole("tab", { name: /^Vertrag/ }).click();
  await expect(page).toHaveURL(/type=contract/);
  await expect(page.getByRole("row", { name: /Geschäftspartner/ })).toHaveCount(0);
  await page.getByRole("row", { name: /Managed Services Bäckerei Lindental/ }).first().click();
  await expect(page).toHaveURL(/#\/contracts\//);
  await page.goBack();
  await expect(page.getByRole("tab", { name: /^Vertrag/ })).toHaveAttribute("aria-selected", "true");

  await page.goto("/#/search?q=gibtesnicht");
  await expect(page.getByText("Nichts gefunden.")).toBeVisible();
  expectClean(page);
});

test("Technik findet Tickets, aber keine Rechnungen, und sieht keine Dublettenprüfung", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/search?q=3000");
  await expect(page.getByText("Nichts gefunden.").or(page.getByRole("tab", { name: /^Alle/ }))).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Rechnung/ })).toHaveCount(0);
  await page.goto("/#/partners");
  await expect(heading(page, "Geschäftspartner")).toBeVisible();
  await expect(page.getByRole("button", { name: "Dubletten" })).toHaveCount(0);
  expectClean(page);
});

test("Dublette: Begründung, Vergleich, Zusammenführen und Verweis auf das Ziel", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const { name, keep, drop, ticket } = await twins(page);
  await page.goto("/#/partner-duplicates");
  const row = page.getByRole("row", { name: new RegExp(`${name}.*${name}`) });
  await expect(row).toContainText("Gleicher Name ohne Rechtsform");
  await page.goto(`/#/partner-merge/${drop.ID}/${keep.ID}`);
  await expect(heading(page, "Geschäftspartner zusammenführen")).toBeVisible();
  await expect(page.getByRole("row", { name: /^E-Mail/ }).getByRole("checkbox")).toBeChecked();
  await expect(page.getByRole("row", { name: /^Telefon/ }).getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("row", { name: /^Ticket 1 Geht über/ })).toBeVisible();
  await page.getByRole("button", { name: "Richtung tauschen" }).click();
  await expect(page).toHaveURL(new RegExp(`${keep.ID}/${drop.ID}`));
  await page.getByRole("button", { name: "Richtung tauschen" }).click();
  await expect(page).toHaveURL(new RegExp(`${drop.ID}/${keep.ID}`));
  await expect(page.getByRole("row", { name: /^Ticket 1 Geht über/ })).toBeVisible();

  await page.getByRole("button", { name: "Zusammenführen", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Zusammenführen" }).click();
  await expect(heading(page, `${name} GmbH`)).toBeVisible();
  await openSection(page, "Stammdaten");
  await expect(page.getByRole("textbox", { name: "E-Mail" }).first()).toHaveValue(`${name.split(" ")[2]}@zwilling.example`);
  await page.goto(`/#/tickets/${ticket.ID}`);
  await openSection(page, "Verlauf");
  await expect(page.getByText(`${name} GmbH`).filter({ visible: true }).first()).toBeVisible();
  await page.goto(`/#/partners/${drop.ID}`);
  await expect(page.getByText(`Stillgelegt und überführt in ${keep.Number} ${name} GmbH`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Bearbeiten", exact: true })).toHaveCount(0);
  expectClean(page);
});

test("Paar als verschieden vermerken und wieder öffnen; Belege verhindern das Zusammenführen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const { name, keep } = await twins(page);
  await page.goto("/#/partner-duplicates");
  const row = page.getByRole("row", { name: new RegExp(`${name}.*${name}`) });
  await row.getByRole("button", { name: "Kein Duplikat" }).click();
  await mask(page).getByRole("textbox", { name: "Begründung" }).fill("Vater und Sohn");
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(row).toHaveCount(0);
  await page.goto("/#/partner-duplicates?show=distinct");
  await expect(row).toContainText("Vater und Sohn");
  await row.getByRole("button", { name: "Vermerk zurücknehmen" }).click();
  await expect(row).toHaveCount(0);

  const { value: [busy] } = await (await page.request.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei Lindental')`)).json() as { value: { ID: string }[] };
  await page.goto(`/#/partner-merge/${busy.ID}/${keep.ID}`);
  await expect(page.getByText("Zusammenführen ist so nicht möglich.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Zusammenführen", exact: true })).toBeDisabled();
  await expect(page.getByRole("heading", { name: "Kundenzugänge", exact: true })).toBeVisible();
  expectClean(page);
});

for (const scheme of ["light", "dark"] as const)
  test(`Barrierefreiheit (axe, WCAG 2.2 AA): Suche und Zusammenführen, Darstellung ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme });
    await login(page, "inhaber@nordlicht.example");
    const { keep, drop } = await twins(page);
    const { value: [busy] } = await (await page.request.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei Lindental')`)).json() as { value: { ID: string }[] };
    const findings: Record<string, string[]> = {}, shots = process.env.E2E_SHOTS;
    const open: [name: string, hash: string, ready: string][] = [
      ["suche", "search?q=Lindental", "Treffer"], ["dubletten", "partner-duplicates", "Paare"], ["vergleich", `partner-merge/${drop.ID}/${keep.ID}`, "Was geschieht"], ["gesperrt", `partner-merge/${busy.ID}/${keep.ID}`, "Hinderungsgründe"],
    ];
    for (const [name, hash, ready] of open) {
      await page.goto(`/#/${hash}`);
      await expect(page.getByRole("heading", { name: new RegExp(`^${ready}`) })).toBeVisible();
      await expect(page.getByRole("row").nth(1)).toBeVisible();
      findings[name] = await axe(page);
      if (shots) {
        await page.screenshot({ path: `${shots}/${name}-${scheme}.png` });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${shots}/${name}-${scheme}-390.png` });
        await page.setViewportSize({ width: 1280, height: 720 });
      }
    }
    expect(findings).toEqual({ suche: [], dubletten: [], vergleich: [], gesperrt: [] });
    expect(problems.get(page)).toEqual([]);
  });

test("Gescannter Strichcode im Suchfeld öffnet den Beleg sofort", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const box = page.getByRole("searchbox", { name: "Alles durchsuchen" });
  for (const [set, route] of [["Invoices", "finance/invoices"], ["Deliveries", "stock/deliveries"], ["Repairs", "workshop/repairs"], ["Tickets", "tickets"]] as const) {
    const row = await page.evaluate(async (name) => (await (await fetch(`/odata/v4/${name}?$top=100`)).json()).value.find((x: { Number: string | null }) => x.Number) as { ID: string; Number: string }, set);
    // Wie ein Scanner: sehr schnell getippt und mit Eingabetaste abgeschlossen
    await page.keyboard.press("Control+k");
    await expect(box).toBeFocused();
    await page.keyboard.type(row.Number);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`#/${route}/${row.ID}`));
    await expect(box).toHaveValue("");
  }
  expectClean(page);
});
