import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { App, View } from "./app.ts";
import { configDir, loadConfig, saveConfig } from "./config.ts";
import type { Key } from "./keys.ts";
import { findScreen } from "./place.ts";
import { chars, fit, type Screen, type Style } from "./screen.ts";

// Kasse und Kundenanzeige sind zwei Programme desselben Benutzers auf einem Rechner. Die Kasse schreibt den Stand in eine Datei, die nur dieser
// Benutzer lesen darf; die Anzeige liest sie. So ist die Startreihenfolge egal, und es gibt keinen offenen Port und keine Frage der Firewall.

export interface ShownLine { quantity: string; text: string; gross: string }
/** closed: Kasse zu oder gesperrt, idle: bereit, sale: Verkauf läuft, paid: bezahlt */
export type Shown = { state: "closed" | "idle" } | { state: "sale" | "paid"; lines: ShownLine[]; discount: string; gross: string; /** eingelöste Gutscheine und was danach zu zahlen bleibt */ voucher?: string; due?: string; /** Der Kunde zahlt gerade */ paying?: boolean; given: string; change: string };
export type Stand = Shown & { company: string };
const path = () => join(configDir(), "anzeige.json");
/** Ohne Lebenszeichen der Kasse gilt sie als geschlossen: Nach einem Absturz soll kein alter Bon stehen bleiben */
const STALE = 40_000, BEAT = 10_000;

let last = "", wrote = 0;
/** Schreibt nur bei Änderung und alle paar Sekunden als Lebenszeichen. Erst daneben, dann umbenennen: Die Anzeige liest nie eine halbe Datei. */
export function publish(stand: Stand, now = Date.now()): void {
  const text = JSON.stringify(stand);
  if (text === last && now - wrote < BEAT) return;
  try {
    mkdirSync(dirname(path()), { recursive: true });
    const draft = `${path()}.${process.pid}`;
    writeFileSync(draft, text, { mode: 0o600 });
    // Windows lehnt das Umbenennen ab, solange die Anzeige gerade liest; der nächste Versuch folgt sofort
    for (let n = 0; ; n++) try { renameSync(draft, path()); break; } catch (e) { if (n === 5) { rmSync(draft, { force: true }); throw e; } }
    last = text; wrote = now;
  } catch { /* die Kasse arbeitet auch ohne Anzeige; der nächste Stand versucht es wieder */ }
}
export function unpublish(): void { last = ""; try { rmSync(path(), { force: true }); } catch { /* veraltet nach kurzer Zeit von selbst */ } }

const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
export function read(now = Date.now()): Stand {
  const none: Stand = { state: "closed", company: "" };
  try {
    const age = now - statSync(path()).mtimeMs, v = JSON.parse(readFileSync(path(), "utf8")) as Record<string, unknown>, company = text(v.company);
    if (age > STALE || !["idle", "sale", "paid"].includes(str(v.state))) return { state: "closed", company };
    if (v.state === "idle") return { state: "idle", company };
    const lines = (Array.isArray(v.lines) ? v.lines : []).slice(0, 200) as Record<string, unknown>[];
    return { state: v.state as "sale" | "paid", company, lines: lines.map((l) => ({ quantity: text(l?.quantity, 40), text: text(l?.text), gross: text(l?.gross, 20) })), discount: text(v.discount, 20), gross: text(v.gross, 20), ...(v.voucher ? { voucher: text(v.voucher, 20), due: text(v.due, 20) } : {}), ...(v.paying === true ? { paying: true } : {}), given: text(v.given, 20), change: text(v.change, 20) };
  } catch { return none; }
}
const str = (v: unknown) => (typeof v === "string" ? v : "");

const DATE = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium" }), TIME = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

/** Bernstein auf Schwarz wie ein einfarbiger Monitor; Balken stehen umgekehrt */
const K = { desk: { fg: "amber", bg: "black" }, text: { fg: "amber", bg: "black" }, strong: { fg: "bright", bg: "black" }, bar: { fg: "black", bg: "amber" } } as const satisfies Record<string, Style>;
/** Fenster für den Kunden, ohne Anmeldung und ohne Eingabe */
export class DisplayView implements View {
  title = "Kundenanzeige"; bare = true; stand: Stand = { state: "closed", company: "" }; done?: (r: unknown) => void;
  private until = 0;
  now: () => Date = () => new Date();
  keys() { return []; }
  key(_k: Key) { /* hier gibt es nichts zu bedienen */ }
  /** Der Dank bleibt noch kurz stehen, wenn die Kasse schon für den Nächsten bereit ist */
  update(next: Stand, now = Date.now()): boolean {
    if (this.stand.state === "paid" && next.state === "idle") { if (!this.until) this.until = now + 8000; if (now < this.until) return false; }
    this.until = 0;
    const same = JSON.stringify(next) === JSON.stringify(this.stand);
    this.stand = next;
    return !same;
  }
  /** Dasselbe Programm wie an der Kasse, im breiten Textmodus mit 40 Zeichen je Zeile: auf 10 Zoll aus zwei Metern zu lesen */
  draw(s: Screen) {
    const v = this.stand, w = s.width, h = s.height, center = (y: number, t: string, style: Style) => { const c = fit(t, Math.min(chars(t).length, w - 4)); s.put(Math.max(2, Math.floor((w - chars(c).length) / 2)), y, c, style); };
    s.fill(0, 0, w, h, K.desk);
    s.fill(0, 0, w, 1, K.bar); center(0, v.company || "NEXORA ONE", K.bar);
    const rule = (y: number) => { s.put(0, y, "═".repeat(w), K.text); }, line = (y: number, label: string, value: string, tone: Style = K.text) => { s.put(1, y, label, K.text); s.put(w - 13, y, fit(value, 12, "right"), tone); };
    /** Beträge als Balken über die ganze Breite, gesperrt geschrieben, solange es passt */
    const bar = (y: number, word: string, value: string) => { const wide = [...word].join(" "), sum = [...value].join(" "), fits = wide.length + sum.length + 4 <= w; s.fill(0, y, w, 1, K.bar); s.put(1, y, fits ? wide : word, K.bar); const t = fits ? sum : value; s.put(w - 1 - t.length, y, t, K.bar); };
    if (!("lines" in v)) {
      const mid = Math.floor((h - 1) / 2), now = this.now();
      center(mid, v.state === "idle" ? "Herzlich willkommen" : "Diese Kasse ist geschlossen", K.strong);
      rule(h - 2); s.put(1, h - 1, DATE.format(now), K.text); { const t = `${TIME.format(now)} Uhr`; s.put(w - 1 - t.length, h - 1, t, K.text); }
      return;
    }
    const due = v.due === undefined ? null : v.due, sums: ((y: number) => void)[] = [];
    if (v.discount) sums.push((y) => { line(y, "Rabatt", v.discount); });
    if (due !== null) sums.push((y) => { line(y, "Summe EUR", v.gross); }, (y) => { line(y, "Gutschein", v.voucher ?? ""); });
    sums.push((y) => { bar(y, due === null ? "SUMME EUR" : "ZU ZAHLEN EUR", due ?? v.gross); });
    if (v.given) sums.push((y) => { line(y, "Gegeben", v.given, K.strong); });
    if (v.change) sums.push((y) => { bar(y, "RÜCKGELD EUR", v.change); });
    if (v.state === "paid") {
      const top = 1 + Math.max(0, Math.floor((h - 3 - sums.length) / 2));
      sums.forEach((f, i) => { f(top + i); });
      rule(h - 2); center(h - 1, "Vielen Dank für Ihren Einkauf", K.strong);
      return;
    }
    const at = h - sums.length;
    rule(at - 1); sums.forEach((f, i) => { f(at + i); });
    // Neues steht unten; was nicht mehr passt, rollt oben heraus
    const shown = v.lines.slice(-(at - 2)).map((l) => ({ ...l, count: l.quantity.split(" ")[0]! })), count = Math.max(...shown.map((l) => l.count.length), 1), from = count + 2, gross = Math.max(...shown.map((l) => l.gross.length), 1);
    shown.forEach((l, i) => { const style = i === shown.length - 1 ? K.strong : K.text; s.put(1, 1 + i, fit(l.count, count, "right"), style); s.put(from, 1 + i, fit(l.text, w - from - gross - 2), style); s.put(w - 1 - gross, 1 + i, fit(l.gross, gross, "right"), style); });
  }
}
// Die Anzeige hinterlässt ein Lebenszeichen: So merkt die Kasse, ob sie wirklich offen ist, und eine neue Anzeige löst die alte ab.
const ALIVE = 25_000, alivePath = () => join(configDir(), "anzeige-offen.txt");
const holder = () => { try { return readFileSync(alivePath(), "utf8"); } catch { return ""; } };
export const displayOpen = (now = Date.now()): boolean => { try { return now - statSync(alivePath()).mtimeMs < ALIVE; } catch { return false; } };

/** Liest zehnmal je Sekunde und zeichnet nur, wenn sich etwas geändert hat */
export function runDisplay(app: App): () => void {
  const view = new DisplayView(), me = `${process.pid}-${Date.now()}`; let shown = "", beat = 0;
  const claim = () => { try { mkdirSync(configDir(), { recursive: true }); writeFileSync(alivePath(), me, { mode: 0o600 }); beat = Date.now(); } catch { /* ohne Lebenszeichen zeigt sie trotzdem */ } };
  // Ohne neuen Stand zählt noch die Uhrzeit auf der Anzeige
  const look = () => {
    if (Date.now() - beat > BEAT) { const other = holder(); if (beat && other && other !== me) return app.onQuit(); claim(); }
    const changed = view.update(read()), now = TIME.format(view.now()); if (changed || now !== shown) { shown = now; app.draw(); }
  };
  void app.open(view); look();
  const timer = setInterval(look, 100);
  return () => { clearInterval(timer); if (holder() === me) rmSync(alivePath(), { force: true }); };
}

/** Startet die Anzeige als eigenes Programm: auf dem zweiten Bildschirm, sonst in einem Fenster */
export function openDisplay(): void {
  // Das fertige Programm ist eine Datei; aus den Quellen gehört das Startskript dazu
  const script = process.argv[1], own = script && /\.(ts|js|cjs|mjs)$/.test(script) && script !== process.execPath ? [...process.execArgv, script] : [];
  const p = spawn(process.execPath, [...own, "--anzeige", "--fenster"], { detached: true, stdio: "ignore" });
  p.once("error", () => undefined); p.unref();
}
/** Mit der Kasse: öffnet sich von selbst, sobald ein zweiter Bildschirm angeschlossen ist, außer jemand hat es abgestellt */
export async function autoDisplay(): Promise<void> {
  const { displayAuto } = loadConfig();
  if (displayAuto === false || displayOpen()) return;
  if (displayAuto || (await findScreen())) openDisplay();
}
const ONE = "Windows meldet nur einen Bildschirm. Ist der zweite angeschlossen, Windows-Taste und P drücken und „Erweitern“ wählen. Zeigen beide Bildschirme dasselbe Bild, kann die Anzeige nicht auf den zweiten.";
export async function chooseDisplay(app: App): Promise<void> {
  const auto = loadConfig().displayAuto !== false, to = await app.choose("Kundenanzeige", [
    { label: displayOpen() ? "Neu öffnen" : "Jetzt öffnen", hint: displayOpen() ? "ist offen" : "zweiter Bildschirm", value: "open" }, { label: auto ? "Nicht mehr mit der Kasse öffnen" : "Immer mit der Kasse öffnen", value: "auto" },
  ]);
  if (to === "auto") { saveConfig({ displayAuto: !auto }); app.say(auto ? "Die Anzeige öffnet sich nicht mehr von selbst." : "Die Anzeige öffnet sich künftig mit der Kasse.", "good"); }
  if (to !== "open") return;
  app.say("Die Kundenanzeige wird geöffnet.");
  const two = process.platform !== "win32" || (await findScreen());
  if (!two && !(await app.confirm(`${ONE} Trotzdem in einem Fenster öffnen?`, "Öffnen"))) return;
  const before = holder(); openDisplay();
  const until = Date.now() + 40_000, wait = setInterval(() => {
    if (holder() && holder() !== before) { clearInterval(wait); app.say("Die Kundenanzeige ist offen.", "good"); }
    else if (Date.now() > until) { clearInterval(wait); app.say("Die Kundenanzeige ließ sich nicht öffnen. Bitte nexora-dos.exe --anzeige starten.", "bad"); }
  }, 500);
  wait.unref();
}
