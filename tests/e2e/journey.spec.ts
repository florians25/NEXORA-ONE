import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { exclusive, expectClean, heading, internal, login, openSection, portalLogin, unique, watch, mask } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

watch();
const R = "/api/v1", O = "/odata/v4";
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
const press = (page: Page | Locator, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true }).first().click();
const SIGNATURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
type Row = { ID: string } & Record<string, string>;

/** Die Einsätze erfasst das Team mit der App; hier spricht der Test dieselbe Schnittstelle an. */
async function onSite(tech: Desk, orderId: string) {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const activity = (await tech.get<{ value: Row[] }>(`${O}/ActivityTypes?$filter=Name eq 'Installation'`)).value[0]!.ID;
  // Demodaten und frühere Läufe können den jüngsten Zeitraum schon belegen
  const from = 600 + Math.floor(Math.random() * 50_000);
  await tech.send("POST", `${R}/time-entries`, { id: randomUUID(), orderId, activityTypeId: activity, description: "Access Point eingerichtet", segments: [{ kind: "work", startedAt: ago(from), endedAt: ago(from - 60) }] });
  const act = async (action: string, target: string, data: object) => {
    const { version } = await tech.get<{ version: number }>(`${R}/mobile/snapshot`).then((s) => (s as unknown as { orders: { id: string; version: number }[] }).orders.find((o) => o.id === orderId)!);
    return tech.send<{ id: string; sha256: string }>("POST", `${R}/mobile/operations`, { id: randomUUID(), action, target, data, ifMatch: `W/"${version}"` });
  };
  await act("order.status", orderId, { status: "in_progress" });
  await act("order.status", orderId, { status: "completed", workSummary: "Access Point eingerichtet und geprüft" });
  const report = await act("report.create", orderId, {});
  await tech.send("POST", `${R}/mobile/operations`, { id: randomUUID(), action: "report.confirm", target: report.id, data: { name: "Mara Lindental", sha256: report.sha256, signature: SIGNATURE } });
}

test("Vom Anliegen im Portal bis zur bezahlten Rechnung", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const title = unique("WLAN fällt aus");

  // Kunde meldet im Portal
  await portalLogin(page, "mara@lindental.example");
  await page.goto("/portal/#/tickets/new");
  await page.getByRole("textbox", { name: "Kurz in einem Satz" }).fill(title);
  await page.getByRole("textbox", { name: /^Was ist passiert/ }).fill("Seit heute früh keine Verbindung.");
  await press(page, "Weiter");
  await expect(page.getByRole("heading", { name: "Was ist betroffen?" })).toBeFocused();
  await press(page, "Weiter");
  await press(page, "Absenden");
  await expect(heading(page, title)).toBeVisible();

  page.setDefaultTimeout(30_000);
  // Büro: Ticket mit Frist, daraus ein Serviceauftrag
  const office = await (await browser.newContext({ locale: "de-DE", contextOptions: { reducedMotion: "reduce" } })).newPage();
  office.setDefaultTimeout(30_000);
  await login(office, "inhaber@nordlicht.example");
  await office.goto(internal(page));
  await openSection(office, "Verlauf");
  await expect(heading(office, title)).toBeVisible();
  await expect(office.getByText(/Reaktion/).filter({ visible: true }).first()).toBeVisible();
  await openSection(office, "Aufträge und Zeiten");
  await press(office, "Auftrag anlegen");
  await press(dialog(office, "Auftrag anlegen"), "Anlegen");
  await expect(office).toHaveURL(/#\/orders\/[0-9a-f-]{36}/);
  const orderUrl = office.url(), orderId = /orders\/([0-9a-f-]{36})/.exec(orderUrl)![1]!;

  const [desk, tech] = await Promise.all([Desk.open(baseURL!), Desk.open(baseURL!, "technik@nordlicht.example")]);
  try {
    const alex = await tech.get<{ id: string }>(`${R}/me`), start = new Date(Date.now() + 86_400_000);
    await desk.send("POST", `${R}/service-orders/${orderId}/appointments`, { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), technicianIds: [alex.id], overrideReason: "Ausfall, mit dem Kunden vereinbart" });
    await onSite(tech, orderId);

    // Büro prüft den Nachweis und gibt die Zeit frei
    await office.reload();
    await openSection(office, "Leistungsnachweise");
    await expect(office.getByText(/Mara Lindental, \d/).first()).toBeVisible();
    await openSection(office, "Zeiten");
    await office.getByRole("gridcell", { name: /Access Point eingerichtet/ }).first().click();
    await expect(heading(office, "Zeiten")).toBeVisible();
    await office.getByRole("row", { name: new RegExp(title) }).getByRole("gridcell").nth(1).click();
    await press(dialog(office, "Zeitbuchung"), "Freigeben");
    await expect(dialog(office, "Zeitbuchung").getByText("Freigegeben", { exact: true })).toBeVisible();

    await exclusive("finance-release", async () => {
      await desk.send("POST", `${R}/finance/release`, { advisorName: "Erfundene Kanzlei Test", approvedOn: "2026-01-02", scope: "Nur für diesen automatischen Test", scheme: "regular", accounting: "accrual", treatments: ["standard"], confirmed: true });
      try {
        // Aus dem Fakturavorrat wird die Rechnung
        const number = (await desk.get(`${O}/ServiceOrders(${orderId})`)).Number as string;
        await office.goto("/#/finance/billables");
        await office.getByRole("row", { name: new RegExp(number) }).first().getByRole("checkbox").click();
        await press(office, "Rechnung vorbereiten");
        await expect(heading(office, "Rechnung (Entwurf)")).toBeVisible();
        await press(office, "Festschreiben");
        await press(office.getByRole("alertdialog"), "Festschreiben");
        await expect(office.getByRole("heading", { name: /^Rechnung RE-\d+$/, level: 1 })).toBeVisible();
      } finally { await desk.send("POST", `${R}/finance/release/revoke`, { reason: "Testende" }); }
    });
    const invoice = /RE-\d+/.exec((await office.getByRole("heading", { name: /^Rechnung RE-\d+$/, level: 1 }).textContent())!)![0], invoiceUrl = office.url();

    // Kunde sieht sie mit PDF und E-Rechnung
    await page.goto(`/portal/#/invoices/${invoiceUrl.split("/").pop()!}`);
    await expect(heading(page, `Rechnung ${invoice}`)).toBeVisible();
    await expect(page.getByText("Noch keine Zahlung verbucht.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Rechnung als PDF" })).toBeVisible();
    await expect(page.getByRole("button", { name: /E-Rechnung/ })).toBeVisible();

    // Zahlung erfassen: der Posten ist ausgeglichen
    await press(office, "Zahlung erfassen");
    await press(dialog(office, "Zahlung erfassen"), "Buchen");
    await expect(dialog(office, "Zahlung erfassen")).toBeHidden();
    await page.reload();
    await expect(page.getByRole("list", { name: "Zahlungen" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Bezahlen" })).toHaveCount(0);

    // Belegfluss vom Ticket bis zur Zahlung
    await office.reload();
    await openSection(office, "Belegfluss");
    const flow = office.getByRole("grid", { name: "Vorgänger und Nachfolger" });
    for (const [kind, relation] of [["Ticket INC-", "Vorgänger"], ["Serviceauftrag SA-", "Vorgänger"], [`Rechnung ${invoice}`, "Dieser Beleg"], ["Zahlung ", "Nachfolger"]] as const)
      await expect(flow.getByRole("row").filter({ hasText: kind }).filter({ hasText: relation })).toHaveCount(1);
    expectClean(page);
  } finally { await Promise.all([desk.close(), tech.close(), office.context().close()]); }
});
