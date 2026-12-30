import AxeBuilder from "@axe-core/playwright";
import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { expectClean, heading, login, PASSWORD, portalLogin, problems, unique, watch, mask, popinRules } from "./helpers.ts";
import { Desk } from "./portal.arrange.ts";

// Die Regeln gelten für den ganzen Mandanten: nacheinander, und nur für eigene Rollen und Zugänge
test.describe.configure({ mode: "default", timeout: 90_000 });
watch();
const S = "/api/v1/security";
const main = (page: Page) => page.getByRole("article");
const shots = process.env.SHOTS;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };

async function accessible(page: Page) {
  await page.mouse.move(0, 0); // Farben beim Überfahren gehören zum Design von OpenUI5
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  // Schmal: eingeklappte Navigation und die Kopfzeile umbrochener Tabellen zeichnet OpenUI5 selbst (bekannt, siehe finance.spec.ts)
  const narrow = page.viewportSize()!.width < 600, scan = new AxeBuilder({ page }).disableRules(narrow ? ["aria-required-children"] : await popinRules(page));
  if (narrow) scan.exclude("[id$=sideNav]");
  const { violations } = await scan.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${page.url()} ${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
/** Passkey-Gerät von Chromium: bestätigt die Person selbst */
async function virtualKey(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
}
/** Eigener eingeladener Zugang, damit die Demo-Zugänge unverändert bleiben */
async function person(baseURL: string, roleId?: string) {
  const desk = await Desk.open(baseURL), email = `e2e-${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}@nordlicht.example`;
  const role = roleId ?? (await desk.get<{ value: { id: string; key: string }[] }>("/api/v1/roles")).value.find((r) => r.key === "technician")!.id;
  const user = await desk.send<{ id: string; inviteUrl: string }>("POST", "/api/v1/users", { email, displayName: "Test Person", roleIds: [role] });
  await desk.send("POST", "/api/v1/auth/accept-invite", { token: user.inviteUrl.split("/").at(-1), password: PASSWORD });
  await desk.close();
  return { email, id: user.id };
}
async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
}
async function addPasskey(page: Page, name: string) {
  await page.getByRole("button", { name: "Passkey hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Weiter", exact: true }).click();
}

test("Passkey hinzufügen, damit anmelden, umbenennen und entfernen", async ({ page, baseURL }) => {
  const { email } = await person(baseURL!);
  await virtualKey(page);
  await login(page, email);
  await page.goto("/#/profile");
  await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
  await addPasskey(page, "Laptop Büro");
  const codes = mask(page, "Wiederherstellungscodes");
  await expect(codes.getByRole("textbox", { name: "Wiederherstellungscodes" })).toHaveValue(/(\S+\n){9}\S+/);
  await accessible(page);
  await codes.getByRole("button", { name: "Ich habe die Codes gesichert" }).click();
  await expect(main(page).getByText("Laptop Büro", { exact: true })).toBeVisible();
  await expect(main(page).getByText("10 übrig")).toBeVisible();
  await accessible(page);
  await shot(page, "profil");

  await page.request.post("/api/v1/auth/logout", { headers: { "x-csrf-token": (await page.request.get("/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers()["x-csrf-token"]!, origin: baseURL! } });
  await page.goto("/?neu");
  await page.getByRole("button", { name: "Passkey verwenden" }).click();
  await expect(heading(page, "Startseite")).toBeVisible();

  // Mit Passwort allein geht es jetzt nicht mehr; der Passkey ist der zweite Faktor
  await page.context().clearCookies();
  await page.goto("/?zwei");
  await page.getByRole("textbox", { name: "E-Mail" }).fill(email);
  await page.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("textbox", { name: /Code/ })).toBeVisible();
  await page.getByRole("button", { name: "Passkey verwenden" }).click();
  await expect(heading(page, "Startseite")).toBeVisible();

  await page.goto("/#/profile");
  await page.getByRole("button", { name: "Passkey umbenennen: Laptop Büro" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Notebook");
  await page.getByRole("button", { name: "Sichern", exact: true }).click();
  await page.getByRole("button", { name: "Entfernen: Notebook" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Entfernen" }).click();
  await expect(main(page).getByText("Noch kein Passkey")).toBeVisible();
  await expectClean(page);
});

test("Rolle aus einer Standardrolle, Wirkungsvorschau, Pflicht mit abgelaufener Frist führt zur Einrichtung", async ({ page, browser, baseURL }) => {
  const name = unique("Lagerteam");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/security/roles");
  await expect(main(page).getByText("Inhaber", { exact: true })).toBeVisible();
  await accessible(page);
  await shot(page, "rollen");
  await page.getByRole("button", { name: "Als neue Rolle kopieren: Technik" }).click();
  await expect(heading(page, "Rolle anlegen")).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Rolle anlegen" }).click();
  await expect(heading(page, name)).toBeVisible();
  const roleId = /roles\/([0-9a-f-]{36})/.exec(page.url())![1]!, user = await person(baseURL!, roleId);

  await page.reload();
  const box = page.getByRole("checkbox", { name: "Bestand bewegen" });
  const before = await box.isChecked();
  await box.click();
  await page.locator("[id$='--compare']").click();
  await page.getByRole("option", { name: "Technik" }).click();
  await page.getByRole("checkbox", { name: "Nur Unterschiede" }).click();
  await expect(page.getByRole("checkbox", { name: "Bestand bewegen" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Tickets ansehen" })).toHaveCount(0);
  await accessible(page);
  await page.getByRole("button", { name: "Wirkung prüfen und sichern" }).click();
  const effect = mask(page, "Wirkung auf vorhandene Zugänge");
  await expect(effect.getByRole("row", { name: /Test Person/ })).toContainText("Bestand bewegen");
  await accessible(page);
  await shot(page, "wirkung");
  await effect.getByRole("button", { name: "Änderung sichern" }).click();
  await expect(effect).toBeHidden();
  await expect(page.getByRole("checkbox", { name: "Bestand bewegen" })).toBeChecked({ checked: !before });
  await shot(page, "rolle");

  const desk = await Desk.open(baseURL!);
  const policy = (body: object) => desk.send("PUT", `${S}/policy`, { mfaGraceDays: 0, mfaRoles: [], mfaScope: "off", ...body });
  try {
    await policy({ mfaScope: "roles", mfaRoles: [roleId] });
    const other = await (await browser.newContext({ locale: "de-DE" })).newPage();
    await virtualKey(other);
    await signIn(other, user.email);
    await expect(other.getByRole("heading", { name: "Zweiten Faktor einrichten" })).toBeVisible();
    await accessible(other);
    await shot(other, "einrichten");
    await addPasskey(other, "Telefon");
    await other.getByRole("button", { name: "Ich habe die Codes gesichert" }).click();
    await expect(heading(other, "Startseite")).toBeVisible();
    await other.context().close();
  } finally { await policy({ mfaGraceDays: 14 }); await desk.close(); }

  // Zurücksetzen durch die Verwaltung
  await page.goto("/#/users");
  await page.getByRole("row", { name: new RegExp(user.email) }).click();
  await page.getByRole("button", { name: "Zweiten Faktor zurücksetzen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByText("Zweiter Faktor zurückgesetzt").first()).toBeVisible();
  await expectClean(page);
});

test("Heikle Aktion fragt erneut nach dem Passwort und läuft danach weiter", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/security/features");
  const toggle = page.getByRole("switch", { name: "Massenexporte" });
  await expect(toggle).toBeVisible();
  await accessible(page);
  // Eine Bestätigung gilt 15 Minuten; der Ablauf selbst ist im API-Test geprüft, hier nur einmal die Antwort darauf
  let refused = 0;
  await page.route(`**${S}/policy`, async (route) => {
    if (refused++) return route.continue();
    await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { code: "STEP_UP_REQUIRED", message: "Bitte bestätigen" } }) });
  });
  await page.goto("/#/security");
  await expect(page.getByText("Die Pflicht ist ab Werk ausgeschaltet.")).toBeVisible();
  await accessible(page);
  await shot(page, "uebersicht");
  await page.getByRole("button", { name: "Sichern", exact: true }).click();
  const dialog = mask(page, "Bitte bestätigen");
  await dialog.getByRole("textbox", { name: "Passwort" }).fill("falsch");
  await dialog.getByRole("button", { name: "Bestätigen" }).click();
  await expect(dialog.getByRole("textbox", { name: "Passwort" })).toBeVisible();
  await accessible(page);
  await shot(page, "bestaetigen");
  await dialog.getByRole("textbox", { name: "Passwort" }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Bestätigen" }).click();
  await expect(page.getByText("Gesichert", { exact: true }).first()).toBeVisible();
  expect(refused).toBe(2);
  problems.set(page, problems.get(page)!.filter((p) => !p.startsWith("403")));
  await expectClean(page);
});

test("Firmenanmeldung anlegen, Domäne eintragen, entfernen", async ({ page }) => {
  const name = unique("Entra");
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/security/sso");
  await page.getByRole("button", { name: "Firmenanmeldung anlegen" }).click();
  const dialog = mask(page, "Firmenanmeldung anlegen");
  await dialog.getByRole("textbox", { name: "Verzeichnis-ID (Mandant)" }).fill("11111111-2222-4333-8444-555555555555");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Anwendungs-ID (Client)" }).fill("nexora-test");
  await dialog.getByRole("textbox", { name: "Geheimnis" }).fill("nur-ein-test");
  await dialog.getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("button", { name: "Domäne hinzufügen" }).last().click();
  await page.getByRole("textbox", { name: "Domäne" }).fill("nordlicht.example");
  await mask(page).getByRole("button", { name: "Sichern" }).click();
  await expect(page.getByText("Noch nicht bestätigt").first()).toBeVisible();
  await accessible(page);
  await shot(page, "firmenanmeldung");
  await page.getByRole("button", { name: `Löschen: ${name}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("heading", { name })).toHaveCount(0);
  await expectClean(page);
});

test("Sitzungen und Protokoll filtern; der Filter steht in der Adresse", async ({ page, browser, baseURL }) => {
  const { email } = await person(baseURL!), other = await (await browser.newContext({ locale: "de-DE" })).newPage();
  await login(other, email);
  await login(page, "inhaber@nordlicht.example");
  await page.goto("/#/security/sessions");
  await main(page).getByRole("searchbox").fill(email);
  await main(page).getByRole("searchbox").press("Enter");
  await expect(page).toHaveURL(/sessions\/?\?q=/);
  await expect(page.getByRole("button", { name: "Beenden", exact: true })).toHaveCount(1);
  await accessible(page);
  await shot(page, "sitzungen");
  await page.getByRole("button", { name: "Beenden", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Beenden" }).click();
  await expect(main(page).getByText("Keine passenden Sitzungen")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("button", { name: "Anmelden" })).toBeVisible();
  await other.context().close();

  // Die Antwort auf den ersten Filter trifft absichtlich nach der zweiten ein und darf sie nicht überschreiben
  await page.route(/security\/events\?.*group=device/, async (route) => { await new Promise((done) => setTimeout(done, 2_500)); await route.continue(); });
  const late = page.waitForResponse(/security\/events\?.*group=device/);
  const early = page.waitForRequest(/security\/events\?.*group=device/);
  await page.goto("/#/security/events?group=device");
  await early;
  await page.goto("/#/security/events?group=login");
  await expect(main(page).getByText("Sitzung beendet").first()).toBeVisible();
  await late;
  await page.waitForTimeout(300);
  await expect(main(page).getByText("Sitzung beendet").first()).toBeVisible();
  await accessible(page);
  await shot(page, "protokoll");
  await expectClean(page);
});

test("App verbinden und wieder abmelden", async ({ page, baseURL }) => {
  const { email } = await person(baseURL!);
  await login(page, email);
  const query = new URLSearchParams({ client_id: "nexora-ios", redirect_uri: "nexoraone://oauth/callback", response_type: "code", state: "zustand-1234", code_challenge_method: "S256", device_name: "Testtelefon", code_challenge: createHash("sha256").update("x".repeat(43)).digest("base64url") });
  await page.goto(`/oauth/authorize?${query.toString()}`);
  await expect(heading(page, "App verbinden")).toBeVisible();
  await expect(page.getByText("Testtelefon")).toBeVisible();
  await accessible(page);
  await shot(page, "app");
  await page.getByRole("button", { name: "Zugriff erlauben" }).click();
  await expect(page.getByText("Erlaubt. Sie können zur App zurückkehren.")).toBeVisible();
});

test("Kundenportal: Sicherheit im Konto", async ({ page }) => {
  await portalLogin(page, "jonas@lindental.example");
  await page.goto("/portal/#/account");
  await expect(page.getByRole("heading", { name: "Anmeldung und zweiter Faktor" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
  await accessible(page);
  await shot(page, "portal");
  await expectClean(page);
});

for (const mode of ["dunkel", "schmal"] as const) {
  test(`Barrierefreiheit der Sicherheitsseiten, ${mode}`, async ({ page }) => {
    if (mode === "dunkel") await page.emulateMedia({ colorScheme: "dark" }); else await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "inhaber@nordlicht.example");
    for (const [path, title] of [["security", "Zugänge"], ["security/roles", "Rollen"], ["security/sessions", "Offene Sitzungen"], ["security/sso", "Firmenanmeldung"], ["security/events", "Ereignisse"], ["security/features", "Funktionen"], ["security/roles/new", "Tickets"], ["profile", "Passkeys"]] as const) {
      await page.goto(`/#/${path}`);
      await expect(page.getByRole("heading", { name: new RegExp(`^${title}`) }).first()).toBeVisible();
      await accessible(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await shot(page, `${mode}-${path.replaceAll("/", "-")}`);
    }
    await expectClean(page);
  });
}

for (const [where, path] of [["Anwendung", "/"], ["Kundenportal", "/portal/"]] as const) test(`Passwort vergessen: neutrale Auskunft (${where})`, async ({ page }) => {
  await page.goto(path);
  await page.getByText("Passwort vergessen?").click();
  await expect(page.getByText("Bitte geben Sie zuerst Ihre E-Mail-Adresse ein.")).toBeVisible();
  await page.getByRole("textbox", { name: "E-Mail" }).fill("niemand@nordlicht.example");
  await page.getByText("Passwort vergessen?").click();
  await expect(page.getByText(/^Gibt es zu dieser Adresse einen Zugang/)).toBeVisible();
  await accessible(page);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${where}.png` });
});
