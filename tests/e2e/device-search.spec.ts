import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { login, mask, popinRules, unique, watch } from "./helpers.ts";

watch();

/** Öffnet die Gerätesuche einer Maske und sucht */
async function search(page: Page, button: string, term: string) {
  await page.getByRole("button", { name: button }).filter({ visible: true }).click();
  const dialog = page.getByRole("dialog", { name: "Gerät suchen" });
  await dialog.getByRole("searchbox").fill(term);
  return dialog;
}

test("Geräte beim Anlegen in der Gerätedatenbank suchen, ohne den Kunden zu kennen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const { value: [d] } = await (await page.request.get(`/odata/v4/ConfigurationItems?$top=1&$expand=Partner&$filter=${encodeURIComponent("SerialNumber eq 'PX-450-0912'")}`)).json() as { value: { ID: string; Name: string; Model: string; Partner: { Name: string } }[] };

  await page.goto("/#/workshop/repairs");
  await page.getByRole("button", { name: "Reparatur anlegen" }).click();
  const intake = mask(page, "Reparatur anlegen");
  const dialog = await search(page, "In der Gerätedatenbank suchen", "PX-450");
  await expect(dialog.getByRole("row", { name: /PX-450-0912/ })).toBeVisible();
  await expect(dialog.getByText("KV-882190")).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
  await dialog.getByRole("searchbox").press("Enter"); // einziger Treffer
  await expect(dialog).toBeHidden();
  await expect(intake.getByRole("textbox", { name: /^Kunde/ })).toHaveValue(d!.Partner.Name);
  await expect(intake.getByRole("textbox", { name: /^Gerätebezeichnung/ })).toHaveValue(d!.Name);
  await expect(intake.getByRole("textbox", { name: /^Modell/ })).toHaveValue(d!.Model);

  // Ticket: Treffer über den Namen des Kunden, Kunde und Gerät stehen danach im Ticket
  const title = unique("Papierstau");
  await page.goto("/#/tickets");
  await page.getByRole("button", { name: "Ticket anlegen" }).filter({ visible: true }).first().click();
  const list = await search(page, "Geräte in der Datenbank suchen", d!.Partner.Name);
  await list.getByRole("row", { name: /PX-450-0912/ }).getByRole("checkbox").click();
  await list.getByRole("button", { name: "Übernehmen (1)" }).click();
  await page.getByRole("textbox", { name: /^Betreff/ }).fill(title);
  await page.getByRole("textbox", { name: /^Beschreibung/ }).fill("Seit heute früh");
  await mask(page, "Ticket anlegen").getByRole("button", { name: "Ticket anlegen", exact: true }).click();
  await expect(page).toHaveURL(/#\/tickets\/[0-9a-f-]{36}/);
  const { value: [ticket] } = await (await page.request.get(`/odata/v4/Tickets?$expand=Items,Partner&$filter=${encodeURIComponent(`Title eq '${title}'`)}`)).json() as { value: { Items: { CiID: string }[]; Partner: { Name: string } }[] };
  expect([ticket!.Partner.Name, ticket!.Items.map((x) => x.CiID)]).toEqual([d!.Partner.Name, [d!.ID]]);
});
