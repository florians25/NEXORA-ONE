import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { App, View } from "./app.ts";
import { configDir } from "./config.ts";
import type { Key } from "./keys.ts";
import { fit, S, type Screen, type Style } from "./screen.ts";

// Kasse und Kundenanzeige sind zwei Programme desselben Benutzers auf einem Rechner. Die Kasse schreibt den Stand in eine Datei, die nur dieser
// Benutzer lesen darf; die Anzeige liest sie. So ist die Startreihenfolge egal, und es gibt keinen offenen Port und keine Frage der Firewall.

export interface ShownLine { quantity: string; text: string; gross: string }
/** closed: Kasse zu oder gesperrt, idle: bereit, sale: Verkauf läuft, paid: bezahlt */
export type Shown = { state: "closed" | "idle" } | { state: "sale" | "paid"; lines: ShownLine[]; discount: string; gross: string; given: string; change: string };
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
    return { state: v.state as "sale" | "paid", company, lines: lines.map((l) => ({ quantity: text(l?.quantity, 40), text: text(l?.text), gross: text(l?.gross, 20) })), discount: text(v.discount, 20), gross: text(v.gross, 20), given: text(v.given, 20), change: text(v.change, 20) };
  } catch { return none; }
}
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Fenster für den Kunden, ohne Anmeldung und ohne Eingabe */
export class DisplayView implements View {
  title = "Kundenanzeige"; bare = true; stand: Stand = { state: "closed", company: "" }; done?: (r: unknown) => void;
  private until = 0;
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
  draw(s: Screen) {
    const v = this.stand, w = s.width, h = s.height, center = (y: number, t: string, style: Style) => { const c = fit(t, Math.min([...t].length, w - 6)); s.put(Math.max(2, Math.floor((w - [...c].length) / 2)), y, c, style); };
    s.fill(0, 0, w, h, S.desk); s.box(0, 0, w, h, S.frame);
    s.fill(1, 1, w - 2, 1, S.bar); { const t = fit(v.company || "NEXORA ONE", Math.min([...(v.company || "NEXORA ONE")].length, w - 6)); s.put(Math.floor((w - [...t].length) / 2), 1, t, S.bar); }
    s.put(0, 2, `╠${"═".repeat(w - 2)}╣`, S.frame);
    if (!("lines" in v)) { center(Math.floor(h / 2), "Willkommen", S.strong); return; }
    const foot = v.state === "paid" ? 8 : 6, room = h - 5 - foot, qty = 12, amount = 12, name = w - qty - amount - 6;
    s.put(2, 3, fit("Menge", qty), S.head); s.put(3 + qty, 3, fit("Artikel", name), S.head); s.put(4 + qty + name, 3, fit("EUR", amount, "right"), S.head);
    // Neues steht unten; was nicht mehr passt, rollt oben heraus
    v.lines.slice(-room).forEach((l, i, all) => { const y = 4 + i, style = i === all.length - 1 && v.state === "sale" ? S.strong : S.text; s.put(2, y, fit(l.quantity, qty), style); s.put(3 + qty, y, fit(l.text, name), style); s.put(4 + qty + name, y, fit(l.gross, amount, "right"), style); });
    let y = h - foot;
    const line = (label: string, value: string, tone: Style = S.text) => { s.put(2, y, label, S.label); s.put(w - 2 - 16, y, fit(value, 16, "right"), tone); y++; }, bar = (label: string, value: string) => { s.fill(1, y, w - 2, 1, S.bar); s.put(2, y, label, S.bar); s.put(w - 2 - 16, y, fit(value, 16, "right"), S.bar); y++; };
    s.rule(0, y++, w, S.frame);
    line("Rabatt", v.discount || "0,00"); bar("S U M M E  EUR", v.gross);
    line("Gegeben", v.given); if (v.state === "paid" && v.change) bar("R Ü C K G E L D  EUR", v.change); else line("Rückgeld", v.change);
    if (v.state === "paid") { y++; center(y, "Vielen Dank", S.strong); }
  }
}
/** Liest zehnmal je Sekunde und zeichnet nur, wenn sich etwas geändert hat */
export function runDisplay(app: App): () => void {
  const view = new DisplayView(), look = () => { if (view.update(read())) app.draw(); };
  void app.open(view); look();
  const timer = setInterval(look, 100);
  return () => clearInterval(timer);
}
