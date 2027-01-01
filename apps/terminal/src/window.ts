import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { App } from "./app.ts";
import { asset, type Asset } from "./assets.ts";
import { configDir, loadConfig, saveConfig } from "./config.ts";
import { parseKeys, type Key } from "./keys.ts";
import { COLORS, type Screen } from "./screen.ts";
import { drive, RGB } from "./tty.ts";

// Eigenes Fenster statt Konsole. Das Programm malt sein Zeichenbild auf eine Seite, die nur dieser Rechner erreicht, und öffnet sie über Microsoft Edge
// als Programmfenster ohne Adresszeile und Reiter. Windows Terminal und die klassische Konsole kommen dabei nicht vor.
// Zugang: Die Adresse gilt einmal, danach zählt ein Cookie. Andere Seiten und andere Rechner erreichen das Fenster nicht.

const LIMIT = 8, FILES: Record<string, [Asset, string]> = { "": ["page/index.html", "text/html; charset=utf-8"], "page.js": ["page/page.js", "text/javascript; charset=utf-8"], "page.css": ["page/page.css", "text/css; charset=utf-8"], "icon.svg": ["page/icon.svg", "image/svg+xml"], "mono.ttf": ["mono.ttf", "font/ttf"] };
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin", "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
const color = new Map(COLORS.map((c, i) => [c, i]));

/** Nur Geändertes, in Stücken gleicher Farbe. Nach einem neuen Fenster oder neuer Größe kommt alles. */
export function framer() {
  let last: string[] = [], size = "", mark = "";
  return { reset() { size = ""; }, frame(s: Screen): Record<string, unknown> | null {
    const out: Record<string, unknown> = {}, runs: [number, number, string, number, number][] = [];
    if (size !== `${s.width}x${s.height}`) { last = []; size = `${s.width}x${s.height}`; Object.assign(out, { width: s.width, height: s.height }); }
    s.cells.forEach((c, i) => {
      const id = `${c.ch}${c.fg}/${c.bg}`, x = i % s.width, y = Math.floor(i / s.width), run = runs.at(-1), fg = color.get(c.fg)!, bg = color.get(c.bg)!;
      if (last[i] === id) return;
      last[i] = id;
      if (run && run[1] === y && run[0] + [...run[2]].length === x && run[3] === fg && run[4] === bg) run[2] += c.ch; else runs.push([x, y, c.ch, fg, bg]);
    });
    const place = s.cursor ? `${s.cursor.x},${s.cursor.y}` : "";
    if (!runs.length && place === mark && !out.width) return null;
    mark = place;
    return { ...out, runs, cursor: s.cursor ? [s.cursor.x, s.cursor.y] : null };
  } };
}

/** Schriftgröße gegenüber der zum Fenster passenden; nur im eigenen Fenster gesetzt */
let setZoom: ((step: number) => void) | null = null;
const step = () => { const z = loadConfig().zoom; return typeof z === "number" && Number.isInteger(z) ? Math.max(-LIMIT, Math.min(LIMIT, z)) : 0; };
const FOREIGN = "Dieses Fenster stellt seine Schrift selbst: Strg und Plus vergrößert, Strg und Minus verkleinert, Strg und 0 setzt zurück.";
function change(app: App, to: number) { saveConfig({ zoom: to }); setZoom!(to); app.say(to ? `Schrift ${to > 0 ? "+" : ""}${to}` : "Schrift passend zum Fenster."); }
/** Alt oder Strg mit Plus, Minus und 0 */
export function zoom(app: App, by: number) { if (!setZoom) return app.say(FOREIGN); change(app, by ? Math.max(-LIMIT, Math.min(LIMIT, step() + by)) : 0); }
export async function chooseFont(app: App) {
  if (!setZoom) { await app.message("Schriftgröße", FOREIGN); return; }
  const to = await app.choose<number>("Schriftgröße", [["Passend zum Fenster", 0], ["Etwas größer", 1], ["Größer", 2], ["Sehr groß", 4], ["Etwas kleiner", -1], ["Kleiner, mehr Zeilen", -3]].map(([label, value]) => ({ label: label as string, value: value as number, hint: value === step() ? "gewählt" : "" })), "Fein stellen: Alt und Plus, Alt und Minus. Gilt auch beim nächsten Start.");
  if (to !== undefined) change(app, to);
}

const NAMES = /^(?:f(?:[1-9]|1[0-2])|enter|tab|shift-tab|esc|backspace|delete|insert|up|down|left|right|home|end|pageup|pagedown|.)$/u;
/** Was die Seite schickt, geprüft: Tasten, Text und die Größe in Zeichen */
export function inputs(body: string): { keys: Key[]; size?: [number, number] } {
  const keys: Key[] = []; let size: [number, number] | undefined;
  const list: unknown = JSON.parse(body);
  if (!Array.isArray(list)) throw new Error("Liste erwartet");
  for (const x of list as { key?: Partial<Key>; text?: unknown; size?: unknown }[]) {
    if (typeof x.text === "string") keys.push(...parseKeys(x.text.replaceAll("\x1b", "")));
    else if (Array.isArray(x.size) && x.size.length === 2 && x.size.every((n) => Number.isInteger(n) && n >= 20 && n <= 300)) size = x.size as [number, number];
    else if (typeof x.key?.name === "string" && NAMES.test(x.key.name)) { const k = x.key; keys.push({ name: k.name!, ...(typeof k.text === "string" && [...k.text].length === 1 ? { text: k.text } : {}), ...(k.shift === true ? { shift: true } : {}), ...(k.alt === true ? { alt: true } : {}), ...(k.ctrl === true ? { ctrl: true } : {}) }); }
  }
  return { keys, size };
}

/** Edge gehört zu Windows 10 und 11; Chrome kann dasselbe */
export const browsers = (env: Record<string, string | undefined> = process.env): string[] => ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"].flatMap((p) => [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((d): d is string => !!d).map((d) => join(d, ...p.split("/"))));
/** Eigenes Profil: ohne Erweiterungen, Verlauf und Anmeldung des Browsers, den jemand sonst benutzt */
export const windowArgs = (url: string, profile: string) => [`--app=${url}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-mode", "--disable-features=Translate,msSleepingTabs", "--window-size=1200,800"];
/** Kundenanzeige: eigenes Profil, damit sie neben der Kasse läuft, auf dem zweiten Bildschirm ohne Rahmen */
export const displayArgs = (url: string, profile: string, at: { x: number; y: number } | null) => [...windowArgs(url, profile).filter((a) => !a.startsWith("--window-size")), ...(at ? [`--window-position=${at.x},${at.y}`, "--start-fullscreen"] : ["--window-size=900,420"])];
/** Der Bildschirm neben dem Hauptbildschirm; nur Windows nennt ihn */
export const secondScreen = (out: string) => { const m = /^False (-?\d+) (-?\d+) *$/m.exec(out.replace(/\r/g, "")); return m ? { x: Number(m[1]), y: Number(m[2]) } : null; };
const findScreen = (): Promise<{ x: number; y: number } | null> => new Promise((resolve) => { if (process.platform !== "win32") { resolve(null); return; } execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { \"$($_.Primary) $($_.Bounds.X) $($_.Bounds.Y)\" }"], { timeout: 15_000, windowsHide: true }, (e, out) => { resolve(e ? null : secondScreen(out)); }); });
const start = (program: string, args: string[]) => { const p = spawn(program, args, { detached: true, stdio: "ignore" }); p.once("error", () => undefined); p.unref(); };
/** Der gewöhnliche Browser, falls sich kein Programmfenster öffnen lässt */
const plain = (url: string) => { if (process.platform === "win32") start(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", url]); else start(process.platform === "darwin" ? "open" : "xdg-open", [url]); };

async function open(url: string, connected: () => boolean, customer: boolean) {
  // Für Prüfungen: Die Adresse ausgeben, das Fenster öffnet der Test
  if (process.env.NEXORA_FENSTER === "adresse") { process.stdout.write(`${url}\n`); return; }
  const program = process.platform === "win32" ? browsers().find((p) => existsSync(p)) : undefined;
  if (!program) return plain(url);
  const home = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Nexora") : configDir();
  start(program, customer ? displayArgs(url, join(home, "Anzeige"), await findScreen()) : windowArgs(url, join(home, "Fenster")));
  setTimeout(() => { if (!connected()) plain(url); }, 25_000).unref();
}

/** Öffnet das Fenster und wartet, bis es steht. Schließt es, endet das Programm über `app.onQuit`. */
export async function attachWindow(app: App, title = "Nexora One", customer = false): Promise<() => Promise<void>> {
  const token = randomBytes(24).toString("base64url"), pass = randomBytes(24).toString("base64url"), frames = framer(), { press, stop } = drive(app);
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  let out: ServerResponse | null = null, used = false, timer: NodeJS.Timeout | undefined, planned = false, ready: () => void = () => undefined, over = false;
  const seen = new Promise<void>((r) => { ready = r; }), write = (data: object) => out?.write(`data: ${JSON.stringify(data)}\n\n`);
  const flush = () => { planned = false; if (!out) return; const f = frames.frame(app.screen); if (f) write(f); };
  app.onDraw = () => { if (!planned) { planned = true; setImmediate(flush); } };
  setZoom = (z) => { write({ zoom: z, runs: [], cursor: app.screen.cursor ? [app.screen.cursor.x, app.screen.cursor.y] : null }); };
  // Geschlossen: gleich beenden. Bricht die Verbindung ohne Abschied ab, etwa weil der Browser schläft, darf er sich wieder melden.
  const leave = (after: number) => { clearTimeout(timer); timer = setTimeout(() => { if (!out && !over) app.onQuit(); }, after); };

  const server = createServer((req, res) => { void answer(req, res).catch(() => { if (!res.headersSent) res.writeHead(400, HEADERS); res.end(); }); });
  async function answer(req: IncomingMessage, res: ServerResponse) {
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`, path = new URL(req.url ?? "/", "http://x").pathname, refuse = (code: number) => { res.writeHead(code, HEADERS).end(); };
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return refuse(403);
    if (req.method === "GET" && path === `/start/${token}`) {
      if (used) return refuse(403);
      used = true;
      res.writeHead(303, { ...HEADERS, location: customer ? "/?anzeige" : "/", "set-cookie": `nexora=${pass}; HttpOnly; SameSite=Strict; Path=/` }).end(); return;
    }
    if (!same(/(?:^|; )nexora=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1] ?? "", pass)) return refuse(403);
    const file = Object.hasOwn(FILES, path.slice(1)) ? FILES[path.slice(1)] : undefined;
    if (req.method === "GET" && file) { res.writeHead(200, { ...HEADERS, "content-type": file[1] }).end(asset(file[0])); return; }
    if (req.method === "GET" && path === "/out") {
      clearTimeout(timer); out?.end(); out = res; frames.reset();
      res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" });
      res.write("retry: 1000\n\n");
      write({ title, colors: COLORS.map((c) => `rgb(${RGB[c].join(",")})`), zoom: step(), runs: [], cursor: null });
      res.once("close", () => { if (out === res) { out = null; leave(10 * 60_000); } });
      flush(); return;
    }
    if (req.method !== "POST" || !req.headers.origin) return refuse(404);
    if (path === "/bye") { out = null; leave(3000); res.writeHead(204, HEADERS).end(); return; }
    if (path !== "/in" || !req.headers["content-type"]?.startsWith("application/json")) return refuse(404);
    let body = "";
    for await (const part of req.setEncoding("utf8")) if ((body += String(part)).length > 200_000) return refuse(413);
    const { keys, size } = inputs(body);
    if (size) { app.resize(...size); ready(); }
    keys.forEach(press);
    res.writeHead(204, HEADERS).end();
  }
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const none = setTimeout(() => { process.exit(1); }, 5 * 60_000);
  void open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/start/${token}`, () => used, customer).catch(() => undefined);
  await seen; clearTimeout(none);
  return () => { over = true; stop(); clearTimeout(timer); setZoom = null; const last = out; out = null; return new Promise((resolve) => { const end = () => { server.closeAllConnections(); server.close(() => { resolve(); }); }; if (last) last.end("event: end\ndata: \n\n", end); else end(); }); };
}
