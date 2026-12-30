import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectClean, login, portalLogin, unique, watch, mask, popinRules, headerAction } from "./helpers.ts";

watch();
test.slow();
// Nacheinander: Ein Test stellt die Schwelle des Betriebs um, die der andere voraussetzt
test.describe.configure({ mode: "default" });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const shot = async (page: Page, name: string) => { if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOT}-${name}.png`, fullPage: true }); } };
const axe = async (page: Page) => {
  await expect(page.locator(".sapUiLocalBusyIndicator").filter({ visible: true })).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 4)])).toEqual([]);
};
const dialog = (page: Page) => mask(page).last();
/** Vorbereitung über die Schnittstelle, mit derselben Anmeldung wie im Browser */
async function caller(page: Page) {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  return async (method: string, url: string, data?: object): Promise<Json> => {
    const res = await page.request.fetch(url, { method, headers: { accept: "application/json", "x-csrf-token": token, origin: new URL(page.url()).origin, "if-match": "*" }, ...(data ? { data } : {}) });
    expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
    return res.status() === 204 ? null : res.json();
  };
}
const R = "/api/v1", O = "/odata/v4";
const bakery = async (call: Awaited<ReturnType<typeof caller>>) => (await call("GET", `${O}/BusinessPartners?$filter=${encodeURIComponent("startswith(Name,'Bäckerei Lindental')")}`)).value[0].ID as string;
const inform = async (page: Page, note: string) => {
  await page.getByRole("button", { name: "Kunde informiert", exact: true }).click();
  await expect(dialog(page).getByText(/Nexora One verschickt nichts.*§ 649 BGB/)).toBeVisible();
  await dialog(page).getByRole("textbox", { name: /^Notiz/ }).fill(note);
  await shot(page, "informieren");
  await axe(page);
  await dialog(page).getByRole("button", { name: "Kunde informiert" }).click();
  await expect(page.getByText(new RegExp(`Kunde über den Mehraufwand informiert am .* von .*, damals .*${note}`))).toBeVisible();
};

test("Reparatur: Aufwand über dem Voranschlag, Hinweis in der Glocke, Kunde informiert, im Portal nichts", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  const call = await caller(page), device = unique("Notebook");
  const { id } = await call("POST", `${R}/repairs`, { partnerId: await bakery(call), deviceName: device, serialNumber: unique("SN").replace(" ", "-"), symptom: "startet nicht", accessories: "Netzteil", condition: "gut", backupDuty: "not_needed", accessDuty: "not_needed", receive: true });
  await call("POST", `${R}/repairs/${id}/status`, { status: "diagnosis" });
  await call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Hauptplatine defekt" });
  const productId = (await call("GET", `${O}/Products?$select=ID&$filter=${encodeURIComponent("Name eq 'Werkstattarbeit'")}`)).value[0].ID as string;
  await call("POST", `${R}/repairs/${id}/estimates`, { items: [{ productId, quantity: "1", unitPrice: "500" }] });
  const estimate = (await call("GET", `${R}/repairs/${id}`)).estimates[0];
  await call("POST", `${R}/repair-estimates/${estimate.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: estimate.sha256, channel: "phone" });
  await call("POST", `${R}/repairs/${id}/charges`, { kind: "external", name: "Datenrettung", amount: "60" });
  await page.goto(`/#/workshop/repairs/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(device) })).toBeVisible();
  await expect(page.getByText(/Angenommen waren/)).toHaveCount(0); // 12 % liegen unter der Schwelle

  await call("POST", `${R}/repairs/${id}/charges`, { kind: "shipping", name: "Versand", amount: "60" });
  await page.reload();
  await expect(page.getByText(/Angenommen waren 500,00\s€, bisher sind es 620,00\s€: 120,00\s€ mehr als im Kostenvoranschlag \(24 %\)\./)).toBeVisible();
  await shot(page, "reparatur");
  await axe(page);

  // Der Hinweis kommt aus dem Hintergrund und führt zur Reparatur
  const mine = async () => (await call("GET", `${R}/notifications`)).value.filter((n: Json) => n.event === "estimate_overrun" && n.data.title === device);
  await expect.poll(async () => (await mine()).length, { timeout: 60_000 }).toBe(1);
  await page.reload();
  await page.locator("button[id$=main--bell]").click();
  const notice = page.locator(".sapMPopover, [role=dialog]").getByText(new RegExp(device)).filter({ visible: true }).last();
  await expect(page.getByText(/Aufwand liegt 24 % über dem angenommenen Kostenvoranschlag/).first()).toBeVisible();
  await shot(page, "glocke");
  await notice.click();
  await expect(page).toHaveURL(new RegExp(`workshop/repairs/${id}`));
  await page.keyboard.press("Escape");

  await inform(page, "Telefonat mit Frau Lindental");
  await expect(page.getByText(/Angenommen waren/)).toHaveCount(0);
  await expect(page.getByText(/Bisher sind es 620,00\s€, angenommen waren 500,00\s€/)).toBeVisible();
  await shot(page, "reparatur-informiert");
  await axe(page);
  await call("POST", `${R}/repairs/${id}/charges`, { kind: "shipping", name: "Express", amount: "80" });
  await page.reload();
  await expect(page.getByText(/bisher sind es 700,00\s€: 200,00\s€ mehr als im Kostenvoranschlag \(40 %\)/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Kunde informiert", exact: true })).toBeVisible();

  const mara = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await portalLogin(mara, "mara@lindental.example");
  await mara.goto(`/portal/#/repairs/${id}`);
  await expect(mara.getByText(device).first()).toBeVisible();
  await expect(mara.getByText(/Angenommen waren|Mehraufwand|620,00|700,00/)).toHaveCount(0);
  await mara.context().close();
  expectClean(page);
});

test("Reparatur nach angenommenem Voranschlag: Zeit zählt gegen die Vereinbarung, Mehrzeit warnt beim Buchen und kommt nur auf Wunsch dazu", async ({ page, browser }) => {
  await login(page, "inhaber@nordlicht.example");
  const call = await caller(page), device = unique("Notebook"), partnerId = await bakery(call), title = unique("Startet nicht");
  const ticket = (await call("POST", `${O}/Tickets`, { PartnerID: partnerId, Type: "incident", Title: title, Description: "bleibt dunkel" })).ID as string;
  const { id } = await call("POST", `${R}/repairs`, { partnerId, taskId: ticket, deviceName: device, serialNumber: unique("SN").replace(" ", "-"), symptom: "startet nicht", accessories: "Netzteil", condition: "gut", backupDuty: "not_needed", accessDuty: "not_needed", receive: true });
  await call("POST", `${R}/repairs/${id}/status`, { status: "diagnosis" });
  await call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Netzteil defekt" });
  const productId = (await call("GET", `${O}/Products?$select=ID&$filter=${encodeURIComponent("Name eq 'Werkstattarbeit'")}`)).value[0].ID as string;
  await call("POST", `${R}/repairs/${id}/estimates`, { items: [{ productId, quantity: "1", unitPrice: "90" }] });
  const estimate = (await call("GET", `${R}/repairs/${id}`)).estimates[0];
  await call("POST", `${R}/repair-estimates/${estimate.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: estimate.sha256, channel: "phone" });

  await page.goto(`/#/workshop/repairs/${id}`);
  await page.getByRole("tab", { name: /^Arbeit/ }).click();
  await page.getByRole("button", { name: "Arbeitszeit erfassen", exact: true }).filter({ visible: true }).click();
  await expect(dialog(page).getByText("Laut Voranschlag sind noch 1:00 h von 1:00 h frei.")).toBeVisible();
  await dialog(page).getByRole("spinbutton", { name: /Minuten/ }).or(dialog(page).getByRole("textbox", { name: /Minuten/ })).first().fill("90");
  await dialog(page).getByRole("textbox", { name: /Tätigkeit|Beschreibung/ }).fill("Netzteil getauscht");
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Gebucht sind jetzt 1:30 h, der angenommene Voranschlag sieht 1:00 h vor. Das sind 0:30 h mehr.")).toBeVisible();
  await shot(page, "mehrzeit-meldung");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText(/0:30 h mehr werden nicht berechnet/)).toBeVisible();
  await shot(page, "mehrzeit");
  await axe(page);
  expect((await call("GET", `${R}/repairs/${id}`)).net).toBe("90.00");

  await page.getByRole("button", { name: "Mehrzeit berechnen", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Mehrzeit berechnen", exact: true }).click();
  await expect(page.getByText(/0:30 h mehr werden zusätzlich berechnet/)).toBeVisible();
  await page.getByRole("tab", { name: /^Rechnung/ }).click();
  await expect(page.getByRole("heading", { name: "Voranschlag, Fassung 1: Wie angenommen, Mehrzeit zusätzlich" })).toBeVisible();
  await expect(page.getByText("Werkstattarbeit über dem Voranschlag").filter({ visible: true })).toBeVisible();
  await shot(page, "voranschlag-stand");
  await axe(page);

  // Im Kundenportal führen Anliegen und Reparatur zueinander
  const mara = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await portalLogin(mara, "mara@lindental.example");
  await mara.goto(`/portal/#/tickets/${ticket}`);
  await expect(mara.getByRole("heading", { name: "Reparaturen dazu" })).toBeVisible();
  await shot(mara, "portal-anliegen");
  await axe(mara);
  await mara.getByRole("link", { name: new RegExp(device) }).click();
  await expect(mara.getByRole("heading", { level: 1, name: device })).toBeVisible();
  await expect(mara.getByText(/Mehrzeit|0:30/)).toHaveCount(0);
  await shot(mara, "portal-reparatur");
  await axe(mara);
  await mara.getByRole("link", { name: new RegExp(title) }).click();
  await expect(mara).toHaveURL(new RegExp(`tickets/${ticket}`));
  await mara.context().close();
  expectClean(page);
});

test("Kundenauftrag aus Kostenvoranschlag: Warnung am Auftrag und am Voranschlag, Schwelle unter Firmendaten", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const call = await caller(page), title = unique("Umzug Kasse");
  const productId = (await call("GET", `${O}/Products?$select=ID&$filter=${encodeURIComponent("Name eq 'Werkstattarbeit'")}`)).value[0].ID as string;
  const line = (name: string, unitPrice: string) => ({ kind: "item", productId, name, quantity: "1", unitPrice });
  const quote = (await call("POST", `${O}/SalesDocuments`, { PartnerID: await bakery(call), Title: title, Estimate: true })).ID as string;
  await call("PUT", `${R}/sales/documents/${quote}/items`, { items: [line("Umzug", "400")] });
  await call("POST", `${R}/sales/documents/${quote}/send`, {});
  await call("POST", `${R}/sales/documents/${quote}/decision`, { decision: "accept", name: "Mara Lindental", channel: "phone" });
  const order = (await call("GET", `${R}/sales/documents/${quote}`)).orders[0].id as string; // entsteht mit der Zusage
  await page.goto(`/#/sales-orders/${order}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText(/Angenommen waren/)).toHaveCount(0);
  const [item] = (await call("GET", `${R}/sales/documents/${order}`)).items;
  await call("PUT", `${R}/sales/documents/${order}/items`, { items: [{ ...line("Umzug", "400"), id: item.id }, line("Zweite Anfahrt", "90")] });
  await page.reload();
  await expect(page.getByText(/Angenommen waren 400,00\s€, bisher sind es 490,00\s€: 90,00\s€ mehr als im Kostenvoranschlag \(22 %\)\./)).toBeVisible();
  await shot(page, "auftrag");
  await axe(page);

  // Der Betrieb stellt die Schwelle selbst ein
  const threshold = async (value: string) => {
    await page.goto("/#/company");
    await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
    const input = page.getByRole("spinbutton", { name: "Warnen bei Mehraufwand ab" });
    await input.fill(value);
    await input.press("Tab");
    await shot(page, "schwelle");
    await page.getByRole("button", { name: "Sichern", exact: true }).click();
    await expect(page.getByRole("button", { name: "Bearbeiten", exact: true })).toBeVisible();
  };
  await threshold("30");
  await axe(page);
  await page.goto(`/#/sales-orders/${order}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText(/Angenommen waren/)).toHaveCount(0);
  await threshold("15");

  await page.goto(`/#/quotes/${quote}`);
  await expect(page.getByText(/bisher sind es 490,00\s€/)).toBeVisible();
  await page.goto(`/#/sales-orders/${order}`);
  await inform(page, "Per Telefon");
  await expect(page.getByText(/Angenommen waren/)).toHaveCount(0);
  expectClean(page);
});

test("Wartungsplan: Qualifikation in der Planliste, am erzeugten Auftrag und als Warnung beim Einplanen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const call = await caller(page), skill = unique("Klimatechnik"), title = unique("Wartung Klima");
  await call("POST", `${O}/Qualifications`, { Name: skill });
  const due = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() - 5 * 86_400_000));
  await call("POST", `${O}/MaintenancePlans`, { PartnerID: await bakery(call), Title: title, IntervalUnit: "year", IntervalCount: 1, FirstDue: due, LeadDays: 0, Automatic: false });
  await page.goto("/#/workshop/maintenance");
  await page.getByRole("option", { name: "Wartungspläne" }).click();
  await page.getByRole("button", { name: `Bearbeiten: ${title}` }).click();
  await dialog(page).getByRole("combobox", { name: "Verlangte Qualifikationen" }).fill(skill);
  await page.getByRole("option", { name: skill }).click();
  await page.keyboard.press("Tab");
  await dialog(page).getByRole("button", { name: "Sichern" }).click();
  await expect(mask(page)).toHaveCount(0);
  await expect(page.getByRole("row", { name: new RegExp(title) }).getByText(`Verlangt: ${skill}`)).toBeVisible();
  await shot(page, "planliste");
  await axe(page);

  await page.getByRole("button", { name: "Fällige Aufträge erzeugen" }).click();
  const order = async () => (await call("GET", `${O}/ServiceOrders?$filter=${encodeURIComponent(`Title eq '${title}'`)}`)).value[0]?.ID as string | undefined;
  await expect.poll(order).toBeTruthy();
  await page.goto(`/#/orders/${await order()}`);
  await expect(page.getByText(skill).filter({ visible: true }).first()).toBeVisible();
  await headerAction(page, "Termin planen");
  const plan = dialog(page);
  await plan.getByRole("combobox", { name: "Einsatzteam" }).fill("Alex");
  await page.getByRole("option", { name: /Alex/ }).click();
  await page.keyboard.press("Tab");
  await expect(plan.getByText(new RegExp(`Qualifikation fehlt \\(${skill}\\)`))).toBeVisible();
  await expect(plan.getByRole("textbox", { name: /Begründung/ })).toBeVisible();
  await shot(page, "einplanen");
  await axe(page);
  expectClean(page);
});
