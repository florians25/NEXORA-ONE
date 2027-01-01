import type { App } from "./app.ts";
import { parseKeys, type Key } from "./keys.ts";
import { COLORS, type Color, type Screen } from "./screen.ts";

// Die 16 Farben von damals als feste Farbwerte; so sieht es in jedem Terminal gleich aus
export const RGB: Record<Color, [number, number, number]> = { amber: [232, 150, 20], bright: [255, 190, 70], black: [0, 0, 0], blue: [0, 0, 128], green: [0, 130, 0], cyan: [0, 118, 122], red: [170, 0, 0], magenta: [170, 0, 170], brown: [170, 85, 0], light: [192, 192, 192], gray: [85, 85, 85], lightblue: [85, 85, 255], lightgreen: [85, 255, 85], lightcyan: [85, 255, 255], lightred: [255, 120, 120], pink: [255, 85, 255], yellow: [255, 255, 85], white: [255, 255, 255] };
const ESC = "\x1b[", FG = Object.fromEntries(COLORS.map((c) => [c, `38;2;${RGB[c].join(";")}`])), BG = Object.fromEntries(COLORS.map((c) => [c, `48;2;${RGB[c].join(";")}`]));

/** Schreibt nur, was sich gegenüber dem letzten Bild geändert hat – sonst flackert die Windows-Konsole */
export function painter(write: (s: string) => void): (s: Screen) => void {
  let last: string[] = [], size = "", mark = "";
  return (s) => {
    let out = "", style = "", cells = 0;
    if (size !== `${s.width}x${s.height}`) { last = []; size = `${s.width}x${s.height}`; out += `${ESC}2J`; }
    for (let y = 0; y < s.height; y++) {
      let x = 0;
      while (x < s.width) {
        const at = y * s.width + x, c = s.cells[at]!, id = `${c.ch}${c.fg}/${c.bg}`;
        // Die letzte Zelle bleibt leer: dort zu schreiben, rollt manche Konsole eine Zeile weiter
        if (last[at] === id || at === s.width * s.height - 1) { x++; continue; }
        out += `${ESC}${y + 1};${x + 1}H`;
        for (; x < s.width; x++) {
          const i = y * s.width + x, d = s.cells[i]!, key = `${d.ch}${d.fg}/${d.bg}`;
          if (last[i] === key || i === s.width * s.height - 1) break;
          const now = `${ESC}${FG[d.fg]};${BG[d.bg]}m`;
          if (now !== style) { out += now; style = now; }
          out += d.ch; last[i] = key; cells++;
        }
      }
    }
    const place = s.cursor ? `${s.cursor.x},${s.cursor.y}` : "";
    if (!out && place === mark) return;
    // Bei wenigen Zeichen, etwa der Uhr, bleibt die Schreibmarke an: Aus- und Einschalten jede Sekunde flackert
    if (cells > 24 || place !== mark) out = `${ESC}?25l${out}`;
    mark = place;
    write(`${out}${ESC}0m${s.cursor ? `${ESC}${s.cursor.y + 1};${s.cursor.x + 1}H${ESC}?25h` : ""}`);
  };
}

/** Takt und Tasten, gleich für jedes Fenster. Tasten laufen der Reihe nach: Wer schnell tippt, darf keine verlieren. */
export function drive(app: App): { press: (k: Key) => void; stop: () => void } {
  let queue = Promise.resolve(), beat: NodeJS.Timeout;
  const clock = setInterval(() => app.tick(), 15_000);
  // Auf den Sekundenwechsel gelegt, sonst überspränge die Anzeige ab und zu eine Sekunde
  const next = () => { beat = setTimeout(() => { app.second(); next(); }, 1005 - (Date.now() % 1000)); }; next();
  return { press: (k) => { queue = queue.then(() => step(app, k)); }, stop: () => { clearInterval(clock); clearTimeout(beat); } };
}
/** Im Terminal von Linux und macOS */
export function attach(app: App, title = "Nexora One"): () => void {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Bitte in einem Terminal starten oder mit --fenster.");
  stdout.write(`${ESC}?1049h\x1b]0;${title}\x07`);
  stdin.setRawMode(true); stdin.setEncoding("utf8"); stdin.resume();
  app.onDraw = painter((s) => stdout.write(s));
  const size = () => app.resize(stdout.columns, stdout.rows), { press, stop } = drive(app);
  stdout.on("resize", size); size();
  stdin.on("data", (chunk) => { parseKeys(String(chunk)).forEach(press); });
  return () => { stop(); stdin.setRawMode(false); stdin.pause(); stdout.write(`${ESC}0m${ESC}?25h${ESC}?1049l`); };
}
/** Öffnet eine Taste ein neues Fenster, läuft ihre Behandlung weiter, bis es schließt. Die nächste Taste wartet deshalb nur, bis nichts mehr lädt. */
export async function step(app: App, k: Parameters<App["key"]>[0]): Promise<void> {
  let over = false;
  const before = app.top, run = app.key(k).finally(() => { over = true; });
  void run;
  const tick = () => new Promise<void>((r) => { setImmediate(r); });
  for (let i = 0; !over && (i < 3 || app.busy || app.top === before); i++) await (i < 5 ? tick() : new Promise((r) => { setTimeout(r, 5); }));
  while (app.busy) await new Promise((r) => { setTimeout(r, 5); });
}
