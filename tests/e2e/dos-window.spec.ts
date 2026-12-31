import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { PASSWORD } from "./helpers";

/** Das DOS-Programm in seinem eigenen Fenster: Der Browser zeigt, was unter Windows Edge als Programmfenster zeigt. */
let program: ChildProcess;
test.afterEach(() => { program?.kill(); });

test("DOS-Programm im eigenen Fenster: anmelden, bedienen, größer stellen, schließen", async ({ page, baseURL }) => {
  program = spawn(process.execPath, ["apps/terminal/src/main.ts", "--fenster", baseURL!], { env: { ...process.env, NEXORA_FENSTER: "adresse", NEXORA_CONFIG_DIR: mkdtempSync(join(tmpdir(), "nexora-")) }, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((resolve) => { program.stdout!.once("data", (d) => { resolve(String(d).trim()); }); }), over = new Promise<number | null>((resolve) => { program.once("exit", resolve); });
  const faults: string[] = []; page.on("pageerror", (e) => faults.push(e.message)); page.on("console", (m) => { if (m.type() === "error") faults.push(m.text()); });
  // Was auf dem Schirm steht, aus denselben Bildern mitgelesen, die auch die Seite bekommt
  await page.addInitScript(() => {
    const Real = window.EventSource; let grid: string[][] = [];
    window.EventSource = class extends Real { constructor(u: string) { super(u); this.addEventListener("message", (e) => { const f = JSON.parse((e as MessageEvent).data as string) as { width?: number; height?: number; runs: [number, number, string][] }; if (f.height) grid = Array.from({ length: f.height }, () => Array<string>(f.width!).fill(" ")); for (const [x, y, t] of f.runs) [...t].forEach((c, i) => { grid[y]![x + i] = c; }); (window as unknown as { shown: string }).shown = grid.map((r) => r.join("")).join("\n"); }); } };
  });
  const shown = () => page.evaluate(() => (window as unknown as { shown?: string }).shown ?? ""), see = (text: string | RegExp) => expect.poll(shown, { timeout: 20_000 }).toMatch(text);
  await page.goto(url);
  await see(/Uhrzeit \.+ \d\d:\d\d:\d\d/); await see("Stand");
  const type = async (text: string) => { await page.keyboard.type(text); await page.keyboard.press("Enter"); };
  // Kein Eingabefeld: Schreibhilfen des Browsers hängen sonst einen farbigen Punkt daran
  await expect(page.locator("input, textarea, [contenteditable]")).toHaveCount(0);
  // Akzente aus zwei Tasten und AltGr-Zeichen kommen als fertiges Zeichen, Eingefügtes als Ganzes
  const keyboard = await page.context().newCDPSession(page);
  for (const text of ["é", "@", "ß"]) await keyboard.send("Input.dispatchKeyEvent", { type: "char", text });
  await see("é@ß");
  await page.evaluate(() => { const data = new DataTransfer(); data.setData("text/plain", "Größe 7"); document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, cancelable: true })); });
  await see("é@ßGröße 7");
  for (let i = 0; i < 10; i++) await page.keyboard.press("Backspace");
  await type("inhaber@nordlicht.example"); await type(PASSWORD);
  await see("Hauptmenü"); await see("Kim Petersen");
  await type("21"); await see("Serien-Nr");
  // F5 lädt nicht die Seite neu, sondern die Liste
  await page.keyboard.press("F5"); await see("Serien-Nr");
  const wide = (await shown()).split("\n")[0]!.length;
  await page.keyboard.press("Alt+="); await page.keyboard.press("Alt++"); await see(/Schrift \+1/);
  await expect.poll(async () => (await shown()).split("\n")[0]!.length).toBeLessThan(wide);
  await page.keyboard.press("Escape"); await see("Hauptmenü");
  expect(faults).toEqual([]);
  await page.close();
  expect(await over).toBe(0);
});
