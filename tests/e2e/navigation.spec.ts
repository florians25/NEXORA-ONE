import { expect, test } from "@playwright/test";
import { expectClean, login, unique, watch } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();

test("Die Seitennavigation zeigt offene Vorgänge und zählt nach dem nächsten Seitenwechsel mit", async ({ page, baseURL }) => {
  const desk = await Desk.open(baseURL!), open = async () => (await desk.get<{ counts: Record<string, number> }>("/api/v1/navigation/counts")).counts;
  const { ID: PartnerID } = await desk.send("POST", "/odata/v4/BusinessPartners", { Name: unique("Zählwerk"), IsCustomer: true });
  const make = () => desk.send("POST", "/odata/v4/Tickets", { Type: "incident", PartnerID, Title: unique("Zählt mit"), Description: "Offen" });
  await make();
  await login(page, "inhaber@nordlicht.example");
  const tickets = page.getByRole("treeitem", { name: "Tickets" }), entry = page.getByRole("listitem").or(page.locator("li")).filter({ has: tickets }).last();
  await expect(entry).toHaveAttribute("data-count", String((await open()).tickets));
  await make();
  await tickets.click();
  // Andere Testläufe legen gleichzeitig Tickets an; verglichen wird mit dem Stand des Servers
  await expect.poll(async () => { const now = String((await open()).tickets); await page.getByRole("treeitem", { name: "Startseite" }).click(); await tickets.click(); return (await entry.getAttribute("data-count")) === now; }).toBe(true);
  await expect(tickets).toHaveAttribute("title", /^Tickets: \d+ offen$/);
  // Zugeklappt steht die Summe am Oberpunkt, aufgeklappt jede Zahl an ihrem Eintrag
  await expect(page.locator("li[data-total]").filter({ has: page.getByRole("treeitem", { name: "Einkauf", exact: true }) }).last()).toHaveAttribute("data-total", /^\d+$/);
  expectClean(page);
  await desk.close();
});
