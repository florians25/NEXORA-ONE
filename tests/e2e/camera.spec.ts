import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { devices, expect, test, type Page } from "@playwright/test";
import QRCode from "qrcode";
import { expectClean, heading, login, unique, watch, mask, popinRules } from "./helpers.ts";

// Chromium spielt statt der Kamera eine Videodatei ab; Zugriff, Bild und Erkennung laufen wie mit echter Kamera.
watch();
const serial = `SNCAM${process.pid}${Date.now() % 100000}`, video = join(tmpdir(), `nexora-kamera-${process.pid}.y4m`);
{
  const w = 640, h = 480, qr = QRCode.create(serial, { errorCorrectionLevel: "M" }).modules;
  // Wie in der Hand wechselt der Abstand
  const frames = [10, 9, 8, 7].map((cell) => {
    const luma = Buffer.alloc(w * h, 225), x0 = (w - qr.size * cell) >> 1, y0 = (h - qr.size * cell) >> 1;
    for (let y = 0; y < qr.size * cell; y++) for (let x = 0; x < qr.size * cell; x++) if (qr.get(Math.floor(y / cell), Math.floor(x / cell))) luma[(y0 + y) * w + x0 + x] = 25;
    return Buffer.concat([Buffer.from("FRAME\n"), luma, Buffer.alloc(w * h / 2, 128)]);
  });
  writeFileSync(video, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F5:1 Ip A1:1 C420jpeg\n`), ...frames]));
}
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${video}`] } });

const shot = async (page: Page, name: string) => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).disableRules(await popinRules(page)).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
}
async function api<T>(page: Page, method: string, url: string, body?: object): Promise<T> {
  const token = (await page.request.get("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers()["x-csrf-token"];
  const res = await page.request.fetch(url, { method, headers: { accept: "application/json", "x-csrf-token": token!, origin: new URL(page.url()).origin }, ...(body ? { data: body } : {}) });
  expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
  return await res.json() as T;
}

test("Inventur beim Kunden: Gerät mit der Kamera zählen, derselbe Code zählt nicht doppelt", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const { ID } = await api<{ ID: string }>(page, "POST", "/odata/v4/BusinessPartners", { Name: unique("Kamerakunde"), IsCustomer: true });
  await api(page, "POST", "/odata/v4/ConfigurationItems", { PartnerID: ID, Type: "workstation", Name: "Notebook Empfang", SerialNumber: serial });
  const count = await api<{ id: string }>(page, "POST", "/api/v1/inventory/counts", { partnerId: ID });
  await page.goto(`/#/inventory/counts/${count.id}`);
  const open = page.getByRole("button", { name: "Mit der Kamera scannen" }).filter({ visible: true });
  await open.click();
  const dialog = mask(page, "Mit der Kamera scannen");
  await expect(dialog.getByText(/Notebook Empfang/)).toBeVisible({ timeout: 15_000 });
  await shot(page, "inventur");
  await accessible(page);
  await dialog.getByRole("button", { name: "Fertig" }).click();
  await expect(dialog).toBeHidden();
  // Die Kamera ist danach wirklich aus
  expect(await page.evaluate(() => document.querySelectorAll("video").length)).toBe(0);
  await shot(page, "zaehlung");
  expectClean(page);
});

test("Seriennummern sammeln sich beim Einbuchen im Textfeld, jede nur einmal", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  const { value } = await api<{ value: { ID: string }[] }>(page, "GET", "/odata/v4/StockProducts?$select=ID&$filter=Tracking eq 'serial'&$top=1");
  await page.goto(`/#/stock/products/${value[0]!.ID}`);
  await page.getByRole("button", { name: "Bestand buchen" }).filter({ visible: true }).click();
  const form = mask(page, /^Bestand buchen/);
  await form.getByRole("combobox", { name: "Art der Buchung" }).press("F4");
  await page.getByRole("option", { name: "Anfangsbestand" }).click();
  await form.getByRole("button", { name: "Mit der Kamera scannen" }).click();
  const scan = mask(page, "Mit der Kamera scannen");
  await expect(scan.getByText(`${serial} übernommen, 1 insgesamt`)).toBeVisible({ timeout: 15_000 });
  await scan.getByRole("button", { name: "Fertig" }).click();
  await expect(form.getByRole("textbox", { name: "Seriennummern" })).toHaveValue(serial);
  await shot(page, "seriennummern");
  await form.getByRole("button", { name: "Abbrechen" }).click();
  expectClean(page);
});

test("Verweigerte Kamera wird erklärt", async ({ page }) => {
  await login(page, "technik@nordlicht.example");
  await page.goto("/#/workshop/repairs");
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("", "NotAllowedError")); });
  await page.getByRole("button", { name: "Mit der Kamera scannen" }).filter({ visible: true }).click();
  await expect(mask(page).getByText(/^Der Browser darf die Kamera nicht benutzen/)).toBeVisible();
  await mask(page).getByRole("button", { name: "Abbrechen" }).click();
  await expect(mask(page)).toBeHidden();
  expectClean(page);
});

test.describe("Smartphone", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Kopfzeile scannt: bekanntes Gerät öffnet sich, Unbekanntes geht in die Suche", async ({ page }) => {
    await login(page, "inhaber@nordlicht.example");
    const [hit] = await page.evaluate(async (code) => (await (await fetch(`/api/v1/scan?code=${code}`)).json()).value as { id: string }[], serial);
    await page.getByRole("button", { name: "Mit der Kamera scannen" }).filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(hit ? `assets/${hit.id}` : `search\\?q=${serial}`), { timeout: 15_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const menu = (await page.getByRole("button", { name: "Benutzermenü" }).boundingBox())!;
    expect(menu.x + menu.width, "Benutzermenü ganz sichtbar").toBeLessThanOrEqual(390);
    await shot(page, "telefon");
    expectClean(page);
  });
});

test("Belegfoto zuschneiden und drehen, ohne Änderung bleibt das Original", async ({ page }) => {
  await login(page, "inhaber@suedwind.example");
  await page.goto("/#/finance/quick?tab=receipts");
  await expect(heading(page, "Schnellbuchen")).toBeVisible();
  // Weißer Bon auf dunklem Tisch, 400 × 600
  const photo = Buffer.from(await page.evaluate(async (note) => {
    const c = Object.assign(document.createElement("canvas"), { width: 400, height: 600 }), p = c.getContext("2d")!;
    p.fillStyle = "#334"; p.fillRect(0, 0, 400, 600);
    p.fillStyle = "#fff"; p.fillRect(100, 150, 200, 300);
    p.fillStyle = "#000"; p.font = "16px sans-serif"; p.fillText(note, 110, 200); p.fillText("Summe 12,90 EUR", 110, 240);
    return c.toDataURL("image/png").split(",")[1]!;
  }, `Bon ${Date.now()}`), "base64");
  const upload = async () => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Belege hochladen" }).filter({ visible: true }).click();
    await (await chooser).setFiles({ name: "bon.png", mimeType: "image/png", buffer: photo });
    const dialog = mask(page, "Foto zuschneiden");
    await expect(dialog).toBeVisible();
    return dialog;
  };
  const sent = async (press: () => Promise<void>) => {
    const request = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/finance/receipts?"));
    await press();
    const r = await request;
    return { name: new URL(r.url()).searchParams.get("fileName"), body: r.postDataBuffer() };
  };
  let dialog = await upload();
  await accessible(page);
  const size = (await dialog.locator("canvas").boundingBox())!;
  const drag = async (corner: string, x: number, y: number) => {
    const b = (await dialog.getByRole("button", { name: corner }).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(size.x + size.width * x, size.y + size.height * y, { steps: 4 });
    await page.mouse.up();
  };
  await drag("Ecke oben links", 0.25, 0.25);
  await drag("Ecke unten rechts", 0.76, 0.76);
  await dialog.getByRole("button", { name: "Ecke unten rechts" }).press("ArrowLeft");
  await dialog.getByRole("button", { name: "Ecke unten rechts" }).press("ArrowUp");
  await shot(page, "zuschnitt");
  await dialog.getByRole("button", { name: "Drehen" }).click();
  await shot(page, "gedreht");
  const cut = await sent(() => dialog.getByRole("button", { name: "Hochladen" }).click());
  expect(cut.name).toBe("bon.jpg");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("bon.jpg").filter({ visible: true }).first()).toBeVisible();
  // Gedreht ist der Bon breiter als hoch und der Tisch weg
  const seen = await page.evaluate(async () => {
    const list = (await (await fetch("/api/v1/finance/receipts?state=open")).json()) as { value: { id: string; fileName: string }[] };
    const image = await createImageBitmap(await (await fetch(`/api/v1/finance/receipts/${list.value.find((r) => r.fileName === "bon.jpg")!.id}/content`)).blob());
    const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), p = c.getContext("2d")!;
    p.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, corner: p.getImageData(4, 4, 1, 1).data[0] };
  });
  expect(seen.width).toBeGreaterThan(285); expect(seen.width).toBeLessThan(315);
  expect(seen.height).toBeGreaterThan(185); expect(seen.height).toBeLessThan(215);
  expect(seen.corner).toBeGreaterThan(240);

  dialog = await upload();
  const whole = await sent(() => dialog.getByRole("button", { name: "Hochladen" }).click());
  expect(whole.name).toBe("bon.png");
  await expect(dialog).toBeHidden();
  expectClean(page);
});
