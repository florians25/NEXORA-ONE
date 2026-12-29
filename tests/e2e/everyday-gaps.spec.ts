import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, field, heading, internal, login, portalLogin, unique, watch, mask, popinRules, openSection, headerAction } from "./helpers.ts";

// Kleine Lücken im Alltag: Dateien unter ihrer Nachricht, Angebot als Datei, Exemplare beim Teilen, alte Nummern, letzter Arbeitstag, Erreichbarkeit
watch();
const SHOT = process.env.SHOT, PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const shot = async (page: Page, name: string) => { if (SHOT) await page.screenshot({ path: `${SHOT}-${name}.png` }); };
async function accessible(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const call = async <T>(page: Page, method: string, url: string, body?: object): Promise<T> => {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"]!;
  const res = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": token, "If-Match": "*" }, ...(body ? { data: body } : {}) });
  if (!res.ok()) throw new Error(`${res.status()} ${await res.text()}`);
  return (res.status() === 204 ? undefined : await res.json()) as T;
};
const partner = async (page: Page, name: string) => (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/BusinessPartners?$top=1&$filter=${encodeURIComponent(`startswith(Name,'${name}')`)}`)).value[0]!.ID;

test("Datei steht direkt unter ihrer Nachricht, im Portal und intern", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await portalLogin(page, "mara@lindental.example");
  const own = await partner(page, "Bäckerei"), title = unique("Foto vom Fehler"), said = unique("Hier das Foto"), file = `Fehler ${Date.now().toString(36)}.png`;
  const { ID } = await call<{ ID: string }>(page, "POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: own, Title: title, Description: "Seit heute" });
  await page.goto(`/portal/#/tickets/${ID}`);
  await expect(heading(page, title)).toBeVisible();
  await page.locator("input[type=file][id*=pendingPicker]").setInputFiles({ name: file, mimeType: "image/png", buffer: PNG });
  await page.getByRole("textbox", { name: "Ihre Nachricht" }).fill(said);
  await page.getByRole("button", { name: "Nachricht senden" }).click();
  const bubble = page.getByRole("listitem").filter({ hasText: said });
  await expect(bubble.getByRole("button", { name: file })).toBeVisible();
  await bubble.scrollIntoViewIfNeeded();
  await shot(page, "portal");
  await accessible(page);

  const tech = await (await browser.newContext()).newPage();
  await login(tech, "technik@nordlicht.example");
  await tech.goto(internal(page));
  await openSection(tech, "Verlauf");
  const row = tech.getByRole("listitem").filter({ has: tech.getByRole("link", { name: file }) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(said); // Datei und Nachricht in einer Blase
  await row.scrollIntoViewIfNeeded();
  await shot(tech, "ticket");
  await accessible(tech);
  await row.getByRole("link", { name: file }).click();
  await expect(mask(tech).getByRole("img", { name: file })).toBeVisible();
  await tech.keyboard.press("Escape");
  expectClean(page);
});

test("Lieferantenangebot als Datei an der Anfrage; die Suche findet die Anfrage", async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, "inhaber@nordlicht.example");
  const supplier = await partner(page, "Alpen Distribution"), word = unique("Serverraum");
  const { id } = await call<{ id: string }>(page, "POST", "/api/v1/purchase/inquiries", { supplierIds: [supplier], note: word, items: [{ name: "Netzteil", quantity: "2", unit: "Stück" }] });
  await call(page, "POST", `/api/v1/purchase/inquiries/${id}/send`);
  await page.goto(`/#/search?q=${encodeURIComponent(word)}`);
  await expect(page.getByText("Lieferantenanfrage", { exact: true }).first()).toBeVisible();
  await page.getByText("Alpen Distribution").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`purchase/inquiries/${id}`));
  const row = page.locator("[id$='--suppliers']"); // schmal stehen die Aktionen in einer eigenen Zeile darunter
  await openSection(page, "Lieferanten");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), row.getByRole("button", { name: "Angebot als Datei ablegen" }).click()]);
  await chooser.setFiles({ name: "Angebot Alpen.png", mimeType: "image/png", buffer: PNG });
  await expect(row.getByRole("link", { name: "Angebot Alpen.png" })).toBeVisible();
  await shot(page, "inquiry");
  await accessible(page);
  await row.getByRole("link", { name: "Angebot Alpen.png" }).click();
  await expect(mask(page).getByRole("img", { name: /^Angebot/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Angebot Alpen.png" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, "inquiry-schmal");
  expectClean(page);
});

test("Lieferung teilen: Seriennummern anklicken, die Menge folgt", async ({ page }) => {
  // Welche Exemplare wirklich wandern, prüft supply.test.ts an der Datenbank; hier geht es um die Auswahl
  await login(page, "inhaber@nordlicht.example");
  const { ID } = (await call<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/Deliveries?$top=1")).value[0]!;
  let sent: { items: { quantity: string; serials?: string[] }[] } | undefined;
  await page.route(`**/api/v1/deliveries/${ID}`, async (route) => {
    const d = (await (await route.fetch()).json()) as { items: object[] };
    await route.fulfill({ json: { ...d, status: "draft", kind: "delivery", items: [{ ...d.items[0], quantity: "3.000", open: "3.000", serials: ["SN-1", "SN-2", "SN-3"].map((number, i) => ({ id: String(i), number, here: true })) }] } });
  });
  await page.route(`**/api/v1/deliveries/${ID}/split`, (route) => { sent = route.request().postDataJSON() as typeof sent; return route.fulfill({ status: 201, json: { id: ID } }); });
  await page.goto(`/#/stock/deliveries/${ID}`);
  await headerAction(page, "Teilen");
  const split = mask(page, /^Teilen/), amount = split.getByRole("textbox", { name: "Neue Lieferung" }), serials = split.getByRole("combobox", { name: /Seriennummern/ });
  await expect(amount).not.toBeEditable();
  for (const n of ["SN-1", "SN-3"]) { await serials.press("F4"); await page.getByRole("option", { name: n }).click(); }
  await expect(amount).toHaveValue("2");
  await shot(page, "split");
  await accessible(page);
  await split.getByRole("button", { name: "Teilen", exact: true }).click();
  await expect(split).toBeHidden();
  expect(sent!.items).toEqual([expect.objectContaining({ quantity: "2", serials: ["SN-1", "SN-3"] })]);
  expectClean(page);
});

test("Bisherige Kundennummer steht am Partner und wird gefunden", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const old = `ALT-${Date.now().toString(36)}`, name = unique("Übernahme GmbH");
  const { ID } = await call<{ ID: string }>(page, "POST", "/odata/v4/BusinessPartners", { Name: name, IsCustomer: true, LegacyNumber: old });
  await page.goto(`/#/search?q=${old}`);
  await page.getByText(name).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(ID));
  await openSection(page, "Stammdaten");
  await expect(field(page, "Bisherige Nummer")).toHaveValue(old);
  await shot(page, "partner");
  await accessible(page);
  expectClean(page);
});

test("Letzter Arbeitstag: eintragen, sehen, zurücknehmen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const today = new Date(), month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
  const { value } = await call<{ value: { id: string; name: string }[] }>(page, "GET", `/api/v1/worktime/overview?month=${month}`), user = value.find((x) => x.name !== "Kim Petersen")!;
  await page.goto(`/#/worktime?user=${user.id}&month=${month}`);
  const open = async () => {
    const button = page.getByRole("button", { name: "Einstellungen", exact: true }).filter({ visible: true }).first(), more = page.getByRole("button", { name: /^(Weitere|Zusätzliche) Optionen$/ }).filter({ visible: true }).first();
    await expect(button.or(more).first()).toBeVisible();
    if (await button.isVisible()) await button.click(); else { await more.click(); await page.getByRole("button", { name: "Einstellungen", exact: true }).or(page.getByRole("menuitem", { name: "Einstellungen", exact: true })).filter({ visible: true }).first().click(); }
    return mask(page).getByRole("textbox", { name: /^Letzter Arbeitstag/ });
  };
  await (await open()).fill("31.12.2099");
  await shot(page, "worktime");
  await accessible(page);
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Letzter Arbeitstag: 31.12.2099")).toBeVisible();
  await (await open()).fill("");
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Letzter Arbeitstag: 31.12.2099")).toBeHidden();
  expectClean(page);
});

test("Auftrag und Reparatur sagen, wenn der Kunde keine E-Mails bekommt", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  let answer = { reason: "no_address", recipient: "" };
  await page.route("**/api/v1/communication/reach?**", (route) => route.fulfill({ json: answer }));
  const first = async (set: string) => (await call<{ value: { ID: string }[] }>(page, "GET", `/odata/v4/${set}?$top=1`)).value[0]!.ID;
  await page.goto(`/#/orders/${await first("ServiceOrders")}`);
  await expect(page.locator("[id$='order--reach']")).toContainText("E-Mail");
  await shot(page, "order");
  await accessible(page);
  answer = { reason: "undeliverable", recipient: "weg@example.com" };
  await page.goto(`/#/workshop/repairs/${await first("Repairs")}`);
  await expect(page.locator("[id$='repair--reach']")).toContainText("weg@example.com");
  await shot(page, "repair");
  await accessible(page);
  expectClean(page);
});

test("Startseite lädt sich nach zwei Minuten selbst neu", async ({ page }) => {
  await page.clock.install();
  await login(page, "inhaber@nordlicht.example");
  await page.waitForLoadState("networkidle");
  const loads: string[] = [];
  page.on("request", (r) => { if (/\/api\/v1\/home/.test(r.url())) loads.push(r.url()); });
  await page.clock.runFor(60_000);
  expect(loads).toEqual([]);
  await page.clock.runFor(100_000);
  await expect.poll(() => loads.length).toBeGreaterThan(0);
  await expect(heading(page, "Startseite")).toBeVisible();
  expectClean(page);
});
