import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, expectClean, heading, login, mask, popinRules, unique, watch } from "./helpers.ts";

watch();

const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).disableRules(await popinRules(page)).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  expect([url, res.ok() ? "ok" : `${res.status()} ${await res.text()}`]).toEqual([url, "ok"]);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};

test("Reparatur einem Ticket zuordnen: Das Ticket geht mit und warnt vor offener Arbeit", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  const partnerId = (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/BusinessPartners?$top=1&$filter=${encodeURIComponent("contains(Name,'Bäckerei')")}`)).value[0]!.ID, title = unique("Kasse startet nicht");
  const ticket = await call<{ ID: string; Number: string }>(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: partnerId, Title: title, Description: "Seit heute früh" });
  const intake = { partnerId, deviceName: unique("Kasse"), serialNumber: unique("K").replace(" ", "-"), symptom: "Startet nicht", condition: "gebraucht", accessories: "keines", backupDuty: "not_needed", accessDuty: "not_needed", receive: true };
  const repair = await call<{ id: string; number: string }>(page, "POST", "/api/v1/repairs", intake);

  await page.goto(`/#/workshop/repairs/${repair.id}`);
  await page.getByRole("link", { name: "Ticket zuordnen" }).click();
  const link = mask(page, "Ticket zuordnen");
  await choose(page, link, "Ticket", new RegExp(title));
  await shot(page, "link");
  await accessible(page);
  await link.getByRole("button", { name: "Zuordnen" }).click();
  await expect(page.getByRole("link", { name: ticket.Number }).filter({ visible: true }).first()).toBeVisible();
  await call(page, "POST", `/api/v1/repairs/${repair.id}/status`, { status: "diagnosis" });

  await page.goto(`/#/tickets/${ticket.ID}`);
  await expect(page.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText("In Bearbeitung");
  await page.getByRole("button", { name: "Lösen", exact: true }).filter({ visible: true }).first().click();
  await expect(mask(page).getByText(`Noch nicht fertig: Reparatur ${repair.number}`)).toBeVisible();
  await shot(page, "warn");
  await accessible(page);
  await mask(page).getByRole("button", { name: "Abbrechen" }).click();

  // Ist die Arbeit fertig, löst sich das Ticket mit den ausgeführten Arbeiten
  await call(page, "PATCH", `/api/v1/repairs/${repair.id}`, { diagnosis: "Netzteil defekt", workSummary: "Netzteil getauscht" });
  for (const status of ["in_repair", "quality", "ready"]) await call(page, "POST", `/api/v1/repairs/${repair.id}/status`, { status });
  await call(page, "POST", `/api/v1/repairs/${repair.id}/handover`, { way: "pickup", name: "Frau Lindental", handedOverAt: new Date().toISOString(), note: "abgeholt" });
  await page.reload();
  await expect(page.locator("[id$='--status'], [id$='--statusSmall']").filter({ visible: true }).first()).toContainText("Gelöst");
  await expect(page.getByText("Netzteil getauscht").filter({ visible: true }).first()).toBeVisible();
  await shot(page, "resolved");

  // Firmenkunden bekommen bei der Annahme von selbst ein Ticket
  const own = await call<{ taskId: string | null }>(page, "POST", "/api/v1/repairs", { ...intake, serialNumber: unique("K").replace(" ", "-"), openTicket: "auto" });
  expect(own.taskId).not.toBeNull();
  await expectClean(page);
});

test("Schalter für das Mitgehen des Tickets und für das Ticket bei der Annahme", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/itsm-settings/priority");
  await expect(heading(page, "ITSM-Einstellungen")).toBeVisible();
  for (const name of [/^Beginnt die Arbeit/, /^Wartet die Arbeit/, /^Ist die letzte Arbeit fertig/, /^Beim Lösen vor offenen/]) await expect(page.getByRole("checkbox", { name })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^Beginnt die Arbeit/ })).toBeEnabled();
  await shot(page, "settings");
  await accessible(page);
  await page.goto("/#/workshop/repairs");
  const button = page.getByRole("button", { name: "Werkstatteinstellungen", exact: true }).filter({ visible: true }).first(), more = page.getByRole("button", { name: /^(Weitere|Zusätzliche) Optionen$/ }).filter({ visible: true }).first();
  await expect(async () => {
    if (!(await button.isVisible())) await more.click({ timeout: 2_000 });
    await button.click({ timeout: 2_000 });
  }).toPass();
  await expect(mask(page).getByText("Automatisch bei Firmenkunden").first()).toBeVisible();
  await shot(page, "workshop-settings");
  await expectClean(page);
});
