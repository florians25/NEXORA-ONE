import AxeBuilder from "@axe-core/playwright";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { heading, login, unique, watch } from "./helpers.ts";

watch();

// Ersatzanlage in Node; geprüft ist die eigene Schnittstelle, keine echte Telefonanlage
test("Telefonanlage: einrichten, Anruf in der Kopfzeile übernehmen, über die Anlage wählen", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const dialled: string[] = [], port = Number(process.env.E2E_PBX_PORT ?? 3199);
  const pbx = createServer((req, res) => { let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => { dialled.push(body); res.end("{}"); }); });
  await new Promise<void>((r) => pbx.listen(port, "127.0.0.1", r));
  const name = unique("Büroanlage"), extension = `7${Date.now() % 100000}`;
  try {
    await login(page, "inhaber@nordlicht.example");
    await page.goto("/#/itsm-settings/telephony");
    await page.getByRole("button", { name: "Anlage anbinden" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill(name);
    await dialog.getByRole("textbox", { name: "Adresse zum Wählen" }).fill(`http://127.0.0.1:${port}/calls`);
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("textbox", { name: "Inhalt" })).toHaveAttribute("placeholder", "Mit den Platzhaltern {extension} und {number}");
    await dialog.getByRole("textbox", { name: "Inhalt" }).fill('{"from":"{extension}","to":"{number}"}');
    await dialog.getByRole("button", { name: "Sichern" }).click();
    const address = page.getByRole("dialog", { name: "Schlüssel" }).getByRole("textbox", { name: "Adresse" });
    await expect(address).toHaveValue(/key=nxt_/);
    const url = new URL(await address.inputValue());
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}key.png` });
    await page.getByRole("dialog", { name: "Schlüssel" }).getByRole("button", { name: "Schließen" }).click();
    await page.getByRole("button", { name: "Durchwahl zuordnen" }).click();
    await dialog.getByRole("textbox", { name: "Durchwahl" }).fill(extension);
    for (const [field, value] of [["Telefonanlage", name], ["Person", "Kim Petersen"]] as const) {
      await dialog.getByRole("combobox", { name: field }).focus();
      await page.keyboard.press("F4");
      await page.getByRole("option", { name: value, exact: true }).click();
      await expect(page.getByRole("listbox")).toHaveCount(0);
    }
    await dialog.getByRole("button", { name: "Sichern" }).click();
    await expect(page.getByRole("row", { name: new RegExp(extension) })).toContainText("Kim Petersen");
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}settings.png` });
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.map((v) => v.id)).toEqual([]);

    const send = async (event: string) => { url.searchParams.set("event", event); url.searchParams.set("number", "0305550101"); url.searchParams.set("extension", extension); expect((await request.get(`${baseURL}${url.pathname}${url.search}`)).status()).toBe(204); };
    await page.reload(); // ohne angebundene Anlage fragt die Oberfläche nur alle fünf Minuten nach
    await send("ringing");
    const take = page.getByRole("button", { name: /Anruf übernehmen: Bäckerei Lindental/ });
    await expect(take).toBeVisible({ timeout: 15_000 });
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}ringing.png` });
    await take.click();
    await expect(heading(page, "Telefonannahme")).toBeVisible();
    await expect(page.locator("[id$='--customer']")).toContainText("Bäckerei Lindental GmbH");
    await expect(take).toBeHidden();
    await send("ended");
    await page.getByRole("button", { name: "Gespräch verwerfen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Gespräch verwerfen" }).click();

    // Rufnummer in den Rückrufen: ein Klick wählt über die Anlage
    await send("ringing");
    await send("ended");
    await page.goto("/#/desk?tab=followUps");
    const row = page.getByRole("row").filter({ hasText: "Verpasster Anruf" }).first();
    await expect(row).toContainText("Bäckerei Lindental GmbH");
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}missed.png` });
    await row.getByRole("link", { name: /5550101/ }).click();
    await expect(page.getByText(`Ihr Telefon ${extension} klingelt gleich`)).toBeVisible();
    expect(JSON.parse(dialled[0]!)).toMatchObject({ from: extension });
  } finally {
    pbx.close();
    // Die Anlage darf andere Abläufe nicht stören
    await page.evaluate(async () => {
      const { value } = await (await fetch("/odata/v4/TelephonySources")).json() as { value: { ID: string; Name: string; "@odata.etag": string }[] };
      const token = (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token")!;
      for (const s of value) await fetch(`/api/v1/telephony/sources/${s.ID}`, { method: "PUT", headers: { "content-type": "application/json", "if-match": s["@odata.etag"], "X-CSRF-Token": token }, body: JSON.stringify({ name: s.Name, active: false }) });
    });
  }
});
