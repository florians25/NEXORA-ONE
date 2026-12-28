import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devices, expect, test } from "@playwright/test";
import QRCode from "qrcode";
import { expectClean, login, watch } from "./helpers.ts";

// Diesen einwandfreien Code liest die Bibliothek in genau gerader Lage bei diesen Größen nie; der Scanner prüft deshalb auch gedrehte Bilder.
watch();
const code = "SNCAM2702239467", video = join(tmpdir(), `nexora-kamera-gerade-${process.pid}.y4m`);
{
  const w = 640, h = 480, qr = QRCode.create(code, { errorCorrectionLevel: "M" }).modules;
  const frames = [10, 9, 8, 7].map((cell) => {
    const luma = Buffer.alloc(w * h, 225), x0 = (w - qr.size * cell) >> 1, y0 = (h - qr.size * cell) >> 1;
    for (let y = 0; y < qr.size * cell; y++) for (let x = 0; x < qr.size * cell; x++) if (qr.get(Math.floor(y / cell), Math.floor(x / cell))) luma[(y0 + y) * w + x0 + x] = 25;
    return Buffer.concat([Buffer.from("FRAME\n"), luma, Buffer.alloc(w * h / 2, 128)]);
  });
  writeFileSync(video, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F5:1 Ip A1:1 C420jpeg\n`), ...frames]));
}
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${video}`] }, userAgent: devices["Pixel 7"].userAgent, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

test("Kamerascan liest auch Codes, die nur gedreht erkannt werden", async ({ page }) => {
  await login(page, "inhaber@nordlicht.example");
  await page.getByRole("button", { name: "Mit der Kamera scannen" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`search\\?q=${code}`), { timeout: 15_000 });
  expectClean(page);
});
