import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { choose, expectClean, login, problems, unique, watch, mask, popinRules, headerAction, openSection } from "./helpers.ts";

watch();
const dialog = (page: Page, name: string | RegExp) => mask(page, name);
async function accessible(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
const text = async (page: Page, name: RegExp, value: string) => dialog(page, "Schnellannahme").getByRole("textbox", { name }).fill(value);

/** Annahme am Tresen: Laufkundschaft, die noch niemand kennt */
async function intake(page: Page, serial: string, lastName: string, phone: string) {
  await page.goto("/#/workshop/repairs");
  await page.getByRole("button", { name: "Schnellannahme" }).click();
  const find = dialog(page, "Schnellannahme");
  await find.getByRole("searchbox").fill(serial);
  await find.getByRole("searchbox").press("Enter");
  await expect(find.getByText("Nichts gefunden")).toBeVisible();
  await find.getByRole("button", { name: "Neuer Kunde" }).click();
  await expect(find.getByRole("textbox", { name: /^Seriennummer/ })).toHaveValue(serial);
  await text(page, /^Vorname/, "Jule"); await text(page, /^Nachname/, lastName); await text(page, /^Telefon/, phone);
  await text(page, /^Gerätebezeichnung/, "Laptop privat");
  await text(page, /^Fehlerbeschreibung/, "Bildschirm bleibt schwarz"); await text(page, /^Zustand/, "Gebrauchsspuren"); await text(page, /^Zubehör/, "Netzteil");
  await choose(page, find, "Verantwortung für die Datensicherung", "Gerät ohne Daten");
  await choose(page, find, "Zugang zum Gerät", "Nicht erforderlich");
  await find.getByRole("button", { name: "Gerät annehmen" }).click();
}

test("Fremdgerät: annehmen, reparieren, Ticket lösen und beim zweiten Mal wiedererkennen", async ({ page }) => {
  test.setTimeout(75_000);
  const serial = unique("FG").replace(" ", "-").toUpperCase(), lastName = unique("Hansen"), phone = `0461 ${Date.now().toString().slice(-8)}`;
  await login(page, "technik@nordlicht.example");
  await intake(page, serial, lastName, phone);
  await expect(page.getByRole("heading", { level: 1, name: /Laptop privat/ })).toBeVisible();
  await expect(page.getByText("Laufkundschaft · Fremdgerät")).toBeVisible();
  await page.keyboard.press("Escape"); // Etikettendialog
  const id = /repairs\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Die Werkstattschritte prüft repair.spec.ts; hier zählt, was danach mit dem Ticket geschieht
  const token = (await page.request.get("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers()["x-csrf-token"]!;
  const send = async (method: string, path: string, data: object) => {
    const r = await page.request.fetch(`/api/v1/${path}`, { method, data, headers: { "x-csrf-token": token, "if-match": "*" } });
    expect(r.ok(), await r.text()).toBe(true);
    return await r.json() as { id?: string };
  };
  const status = (to: string, more = {}) => send("POST", `repairs/${id}/status`, { status: to, ...more });
  await status("diagnosis");
  await send("PATCH", `repairs/${id}`, { diagnosis: "Displaykabel lose", workSummary: "Displaykabel erneuert", budgetLimit: "200.00" });
  await status("in_repair");
  await send("POST", `repairs/${id}/checks`, { phase: "quality", items: [{ title: "Bild geprüft" }] });
  await status("quality");
  const repair = await (await page.request.get(`/api/v1/repairs/${id}`)).json() as { taskId: string; ciId: string; checks: { id: string }[] };
  await send("PATCH", `repair-checks/${repair.checks[0]!.id}`, { result: "passed" });
  await status("ready");

  await page.reload();
  await page.getByRole("button", { name: "Gerät übergeben" }).click();
  const handover = dialog(page, /Gerät übergeben|Übergabe/);
  await handover.getByRole("textbox", { name: /^Empfangen von/ }).fill("Jule Hansen");
  await handover.getByRole("textbox", { name: /^Bemerkung/ }).fill("Ohne Unterschrift abgeholt");
  await handover.getByRole("button", { name: "Übergabe", exact: true }).click();
  await page.getByRole("button", { name: "Ticket öffnen" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Reparatur: Laptop privat" })).toBeVisible();
  await expect(page.getByText("Alle Reparaturen zu diesem Ticket sind abgeschlossen.")).toBeVisible();
  await expect(page.getByText(/Fremdgerät · erster Vorgang/)).toBeVisible();
  await accessible(page);
  await page.getByRole("link", { name: "Ticket lösen" }).click();
  const resolve = mask(page).filter({ has: page.getByRole("textbox", { name: /^Lösung/ }) });
  await expect(resolve.getByRole("textbox", { name: /^Lösung/ })).toHaveValue("Displaykabel erneuert");
  await resolve.getByRole("button", { name: "Lösen" }).click();
  await expect(page.getByText("Lösung: Displaykabel erneuert")).toBeVisible();

  // Dasselbe Gerät kommt wieder
  await page.goto("/#/workshop/repairs");
  await page.getByRole("button", { name: "Schnellannahme" }).click();
  await dialog(page, "Schnellannahme").getByRole("searchbox").fill(serial.toLowerCase());
  await dialog(page, "Schnellannahme").getByRole("searchbox").press("Enter");
  await expect(dialog(page, "Schnellannahme").getByText(/Fremdgerät · Reparaturen: 1/)).toBeVisible();
  await dialog(page, "Schnellannahme").getByText("Laptop privat").click();
  await expect(dialog(page, "Schnellannahme").getByRole("textbox", { name: /^Gerätebezeichnung/ })).toHaveValue("Laptop privat");
  await dialog(page, "Schnellannahme").getByRole("button", { name: "Abbrechen" }).click();

  // Geräteseite mit ganzem Verlauf; das Inventar zählt das Gerät erst nach der Übernahme
  await page.goto(`/#/assets/${repair.ciId}`);
  await expect(page.getByText("zählt aber nicht zum Inventar des Kunden")).toBeVisible();
  await openSection(page, "Verlauf");
  await expect(page.getByRole("row", { name: /Reparatur.*Bildschirm bleibt schwarz/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Ticket.*Reparatur: Laptop privat/ })).toBeVisible();
  await accessible(page);
  await headerAction(page, "Ins Inventar übernehmen");
  await page.getByRole("alertdialog").getByRole("button", { name: "Ins Inventar übernehmen" }).click();
  await expect(page.getByText("zählt aber nicht zum Inventar des Kunden")).toBeHidden();
  expectClean(page);
});

test("Schnellannahme erkennt bekannte Kunden an der Telefonnummer", async ({ page }) => {
  const phone = `0461 ${(Date.now() + 5).toString().slice(-8)}`;
  await login(page, "technik@nordlicht.example");
  await intake(page, unique("FG").replace(" ", "-"), unique("Petersen"), phone);
  await expect(page.getByRole("heading", { level: 1, name: /Laptop privat/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await intake(page, unique("FG").replace(" ", "-"), unique("Petersen"), phone);
  await expect(page.getByText(/Es gibt bereits einen Kunden/).first()).toBeVisible();
  problems.set(page, []);
  await page.getByRole("alertdialog").getByRole("button").first().click({ timeout: 2_000 }).catch(() => undefined);
  await expect(dialog(page, "Schnellannahme").getByRole("checkbox", { name: /Trotzdem als neuen Kunden/ })).toBeVisible();
  await dialog(page, "Schnellannahme").getByRole("button", { name: "Abbrechen" }).click();
  expectClean(page);
});
