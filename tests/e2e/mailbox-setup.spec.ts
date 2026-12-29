import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { login, watch, mask, popinRules } from "./helpers.ts";

watch();
const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
const accessible = async (page: Page) => expect((await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => `${v.id} ${v.nodes[0]!.target.join(" ")}`)).toEqual([]);

test("Postfach einrichten: Anbieter erkannt, unbekannter Server verständlich gemeldet, nichts gesichert", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/communication/outgoing");
  await page.getByRole("button", { name: "Postfach einrichten" }).click();
  const form = mask(page, "Postfach einrichten"), field = (name: RegExp) => form.getByRole("textbox", { name });
  await expect(form.getByText(/zuerst der Testbetrieb/)).toBeVisible();
  await expect(field(/^Server für den Versand/)).toHaveCount(0);
  await field(/^E-Mail-Adresse/).fill("beispiel@gmx.de");
  await field(/^E-Mail-Adresse/).press("Tab");
  await expect(form.getByText("GMX erkannt. Die Serverdaten sind eingetragen.")).toBeVisible();
  await accessible(page);
  await shot(page, "found");
  await field(/^E-Mail-Adresse/).fill("beispiel@gmail.com");
  await field(/^E-Mail-Adresse/).press("Tab");
  await expect(form.getByText(/liegt bei Google/)).toBeVisible();
  // Eigene Domain ohne Angaben im DNS: Server von Hand. Ändert ein anderer Test gerade die Einstellungen, meldet der Server 412: neu öffnen
  for (let status = 412; status !== 422;) {
    expect(status).toBe(412);
    if (await page.getByRole("alertdialog").isVisible()) await page.getByRole("alertdialog").getByRole("button").first().click();
    await form.getByRole("button", { name: "Abbrechen" }).click();
    await page.getByRole("button", { name: "Postfach einrichten" }).click();
    await field(/^E-Mail-Adresse/).fill("service@firma.invalid");
    await field(/^E-Mail-Adresse/).press("Tab");
    await expect(form.getByText(/Anbieter wurde nicht erkannt/)).toBeVisible({ timeout: 30_000 });
    await form.getByLabel(/^Passwort/).fill("falsch");
    await field(/^Server für den Versand/).fill("smtp.firma.invalid");
    await field(/^Server für den Empfang/).fill("imap.firma.invalid");
    const answer = page.waitForResponse((r) => r.url().endsWith("/communication/setup"));
    await form.getByRole("button", { name: "Anmelden und sichern" }).click();
    status = (await answer).status();
  }
  await expect(field(/^Server für den Versand/)).toHaveAttribute("aria-invalid", "true");
  await shot(page, "error");
  await expect(form).toBeVisible();
  expect((await (await page.request.get("/api/v1/communication/settings")).json()).fromAddress).not.toBe("service@firma.invalid");
});

// Die Prüfung selbst läuft in apps/api/test/mailbox-setup.test.ts gegen echte lokale Mailserver; hier geht es um die Anzeige
test("Postfach prüfen: Ergebnis in Sätzen, Vorschläge zum Übernehmen", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.route("**/communication/settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    return route.fulfill({ response: res, json: { ...(await res.json()), fromAddress: "service@firma.example", smtpHost: "smtp.firma.example" } });
  });
  await page.route("**/communication/check", (route) => route.fulfill({ json: { mode: "redirect", version: 1, recommend: { plusAddressing: false, trustedAuthserv: "mx.firma.example" }, findings: [
    { key: "smtp", state: "ok", code: "ok", value: "" }, { key: "imap", state: "ok", code: "ok", value: "" }, { key: "arrival", state: "ok", code: "ok", value: "4" }, { key: "tagged", state: "warning", code: "warning", value: "" },
    { key: "spf", state: "ok", code: "ok", value: "firma.example" }, { key: "dkim", state: "ok", code: "ok", value: "firma.example" }, { key: "dmarc", state: "error", code: "missing", value: "firma.example" }] } }));
  await page.goto("/#/communication/outgoing");
  await page.getByRole("button", { name: "Postfach prüfen" }).click();
  const result = mask(page, "Ergebnis der Prüfung");
  for (const text of [/Kunden erhalten noch nichts/, "Nach 4 Sekunden im Postfach angekommen.", /fehlt der DMARC-Eintrag/, /Nur Nachrichten, die mx.firma.example für echt hält/]) await expect(result.getByText(text)).toBeVisible();
  await accessible(page);
  await shot(page, "check");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "check-phone");
  await expect(result.getByRole("button", { name: "Vorschläge übernehmen" })).toBeVisible();
  await result.getByRole("button", { name: "Schließen" }).click();
  await expect(result).toBeHidden();
});
