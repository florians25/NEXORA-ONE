import { AsyncLocalStorage } from "node:async_hooks";
import type { Api } from "./api.ts";
import { ServerError } from "./api.ts";
import type { Key } from "./keys.ts";
import { calculate } from "./calculate.ts";
import { chars, fit, S, Screen, wrap, type Style } from "./screen.ts";

// Fenster liegen übereinander wie Blätter auf einem Stapel. Das oberste bekommt die Tasten; schließt es, geht das Ergebnis an den Aufrufer zurück.

export interface FunctionKey { key: string; label: string; /** entfällt zuerst, wenn die Leiste zu schmal ist */ minor?: boolean }
export interface View<R = unknown> {
  title: string;
  /** Kurze Fenster liegen über dem, was darunter steht */
  overlay?: boolean;
  /** Ohne Kopfzeile und Tastenleiste: die Kundenanzeige */
  bare?: boolean;
  /** Eigene Uhr im Fenster, jede Sekunde neu geschrieben */
  clock?(s: Screen, now: Date): void;
  keys(): FunctionKey[];
  draw(s: Screen, app: App): void;
  key(k: Key, app: App): void | Promise<void>;
  /** Steht hier gerade nichts in einer Eingabe? Dann öffnet „/“ die Kürzelzeile. Ohne Angabe: ja. */
  idle?(): boolean;
  /** Hilfe zu F1; ohne sie erscheint die allgemeine */
  help?(): string;
  /** Übernimmt ein Ergebnis des Rechners; false, wenn es hier nicht passt */
  accept?(value: string): boolean;
  /** gesetzt beim Öffnen */
  done?: (result: R | undefined) => void;
}

export const F = (n: number) => `f${n}`;
const clock = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }), day = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }), seconds = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", timeStyle: "medium" });
/** Fachliche Tage gelten in Berlin, egal wo der Rechner steht */
export const today = (offset = 0) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + offset * 86_400_000));

/** Wortlaut des Servers; der allgemeine Satz entfällt, sobald die einzelnen Meldungen genauer sind */
export const explain = (e: ServerError): string => { const own = [...new Set(e.issues.map((i) => i.message).filter((m) => m && m !== e.message))]; return (own.length && e.code === "VALIDATION" ? own : [e.message, ...own]).join(" "); };

/** Im Stillen geöffnet: die Vorschau einer Liste liest eine Akte, ohne Fenster, Meldung oder Sperre der Tastatur */
export const quiet = new AsyncLocalStorage<{ data?: unknown }>();

export class App {
  api: Api;
  screen: Screen;
  stack: View[] = [];
  status: { text: string; tone: "info" | "good" | "bad" } = { text: "", tone: "info" };
  busy = 0;
  /** Uhr und Neuzeichnen kommen von außen, damit Tests feste Bilder bekommen */
  now: () => Date = () => new Date();
  onDraw: (s: Screen) => void = () => undefined;
  onQuit: () => void = () => undefined;
  /** F11 sperrt sofort. Von selbst sperrt das Programm nur im Hauptmenü: Ist etwas geöffnet, wird daran gearbeitet, auch wenn gerade niemand tippt */
  onLock: (() => void) | null = null;
  /** Nach jedem Bild: hält die Kundenanzeige auf dem Stand der Kasse */
  onShow: (() => void) | null = null;
  lockAfter = 10;
  /** Umschalt+F-Taste springt von überall; das aktuelle Fenster bleibt darunter liegen */
  /** Schrift größer, kleiner oder zurück */
  onZoom: ((by: number) => unknown) | null = null;
  onHotkey: ((name: string) => unknown) | null = null;
  /** Meldung, die erst beim nächsten geöffneten Vorgang erscheint; sein Laden leert die Statuszeile sonst wieder */
  greeting = "";
  /** Allgemeine Hilfe */
  help = "";
  /** Zeile über den Funktionstasten: offene Zahlen und laufende Uhr */
  onInfo: (() => { left: string; right: string }) | null = null;
  onTick: (() => void) | null = null;
  /** Letzte Eingaben je Feld, für F3; Geheimes kommt nie hinein */
  readonly recall = new WeakMap<object, Map<string, { text: string; id?: string }>>();
  onExpired: () => void = () => undefined;
  touched = Date.now();
  constructor(api: Api, width = 80, height = 25) { this.api = api; this.screen = new Screen(width, height); }

  get top(): View | undefined { return this.stack[this.stack.length - 1]; }
  open<R>(view: View<R>): Promise<R | undefined> {
    if (quiet.getStore()) return Promise.resolve(undefined);
    return new Promise((resolve) => { view.done = resolve; this.stack.push(view as View); this.draw(); });
  }
  close<R>(view: View<R>, result?: R) {
    const at = this.stack.indexOf(view as View);
    if (at < 0) return;
    // Was darüber lag, schließt mit
    for (const v of this.stack.splice(at).reverse()) if (v !== (view as View)) v.done?.(undefined);
    view.done?.(result);
    this.draw();
  }
  say(text: string, tone: "info" | "good" | "bad" = "info") { if (quiet.getStore()) return; this.status = { text, tone }; this.draw(); }
  /** Führt eine Anfrage aus; Fehler erscheinen mit dem Wortlaut des Servers. `undefined` heißt: hat nicht geklappt. */
  async run<T>(work: () => Promise<T>, done = ""): Promise<T | undefined> {
    if (quiet.getStore()) return work();
    this.busy++; this.draw();
    try { const r = await work(); this.say(done, "good"); return r; } catch (e) { this.fail(e); return undefined; } finally { this.busy--; this.draw(); /* und noch einmal, wenn der Aufrufer das Ergebnis eingesetzt hat */ setImmediate(() => { this.draw(); }); }
  }
  fail(e: unknown) {
    if (e instanceof ServerError) {
      // Nur diese Antwort heißt: Sitzung zu Ende. Ein falsches Passwort beim Bestätigen kommt auch mit 401 und darf niemanden abmelden
      if (e.status === 401 && e.code === "AUTH_REQUIRED" && this.api.session) this.onExpired();
      this.say(e.status === 401 && e.code === "AUTH_REQUIRED" ? "Die Anmeldung ist abgelaufen. Mit dem Passwort wird an derselben Stelle fortgesetzt." : explain(e), "bad");
      return;
    }
    this.say("Unerwarteter Fehler im Programm.", "bad");
    if (process.env.NEXORA_TERMINAL_DEBUG) console.error(e);
  }
  async key(k: Key) {
    if (k.name === "c" && k.ctrl) return this.onQuit();
    this.touched = Date.now();
    // Während eine Buchung läuft, darf kein Tastendruck eine zweite auslösen
    if (this.busy) return;
    if (k.name === "f11" && this.onLock) return this.onLock();
    if ((k.alt || k.ctrl) && ["+", "-", "0"].includes(k.name) && this.onZoom) { this.onZoom(k.name === "+" ? 1 : k.name === "-" ? -1 : 0); return; }
    if (this.onHotkey && ((k.shift && /^f\d+$/.test(k.name)) || (k.ctrl && k.name === "k") || (k.text === "/" && (this.top?.idle?.() ?? true)))) { this.status = { text: "", tone: "info" }; try { await this.onHotkey(k.name); } catch (e) { this.fail(e); } this.draw(); return; }
    const help = k.name === "f1" && !k.shift ? this.top?.help?.() ?? (this.onHotkey ? this.help : "") : "";
    if (help) { await this.message("Hilfe", help); return; }
    if (this.status.tone !== "info" || this.status.text) this.status = { text: "", tone: "info" };
    try { await this.top?.key(k, this); } catch (e) { this.fail(e); }
    this.draw();
  }
  /** Regelmäßig aufgerufen: Uhr und Sperre nach einer Pause */
  tick() { if (this.onLock && this.lockAfter && !this.busy && this.stack.length === 1 && (this.top?.idle?.() ?? true) && Date.now() - this.touched > this.lockAfter * 60_000) this.onLock(); this.onTick?.(); this.draw(); }
  /** Jede Sekunde: schreibt nur die Uhr neu, das übrige Bild und die Schreibmarke bleiben stehen */
  second() { if (this.top?.bare) return; this.bar(this.screen); this.top?.clock?.(this.screen, this.now()); this.onDraw(this.screen); }
  /** Kleinstes Bild; die Kundenanzeige kommt mit weniger aus */
  least: [width: number, height: number] = [80, 24];
  resize(width: number, height: number) { this.screen = new Screen(Math.max(this.least[0], width), Math.max(this.least[1], height)); this.draw(); }

  draw() {
    const { width, height } = this.screen, s = (this.screen = new Screen(width, height));
    let from = this.stack.length - 1;
    while (from > 0 && this.stack[from]!.overlay) from--;
    s.fill(0, 0, width, height, S.desk);
    for (const v of this.stack.slice(Math.max(0, from))) { s.cursor = null; v.draw(s, this); }
    if (!this.top?.bare) this.chrome(s);
    this.onDraw(s);
    this.onShow?.();
  }
  private bar(s: Screen) {
    const user = this.api.session, title = ` NEXORA ONE ${this.top ? `│ ${this.top.title}` : ""}`, right = `${user ? `${user.tenant.name} │ ${user.displayName} │ ` : ""}${clock.format(this.now()).replace(",", "")} `;
    s.fill(0, 0, s.width, 1, S.bar);
    s.put(0, 0, fit(title, Math.max(20, s.width - chars(right).length - 1)), S.bar);
    s.put(s.width - chars(right).length, 0, right, S.bar);
    s.put(1, 0, "NEXORA ONE", S.barKey);
  }
  private chrome(s: Screen) {
    this.bar(s);
    const tone: Style = this.status.tone === "bad" ? S.error : this.status.tone === "good" ? S.good : S.strong;
    if (this.busy) s.put(0, s.height - 2, fit(" Einen Moment …", s.width), S.strong);
    // Lange Fehlermeldungen brauchen mehr als eine Zeile; abgeschnitten nützen sie nichts
    else if (this.status.text) { const lines = wrap(this.status.text, s.width - 2).slice(0, 4); lines.forEach((t, i) => { s.put(0, s.height - 1 - lines.length + i, fit(` ${t}`, s.width), tone); }); }
    else if (this.onInfo) { const { left, right } = this.onInfo(); s.put(1, s.height - 2, fit(left, Math.max(0, s.width - chars(right).length - 3)), S.dim); s.put(s.width - chars(right).length - 1, s.height - 2, right, S.good); }
    s.fill(0, s.height - 1, s.width, 1, S.bar);
    const size = (f: FunctionKey, air: number) => f.key.length + chars(f.label).length + air, all = this.top?.keys() ?? [], over = (list: FunctionKey[], air: number) => list.reduce((n, f) => n + size(f, air), 0) > s.width;
    const keys = over(all, 2) ? all.filter((f) => !f.minor) : all, air = over(keys, 2) ? 1 : over(keys, 3) ? 2 : 3;
    let x = 0;
    for (const f of keys) {
      if (x + size(f, Math.min(1, air - 1)) > s.width) break;
      s.put(x, s.height - 1, f.key.toUpperCase(), S.barKey); s.put(x + f.key.length, s.height - 1, `${air === 1 ? "" : " "}${f.label}`, S.bar);
      x += size(f, air);
    }
  }

  // ── Fertige Fenster ──
  message(title: string, text: string): Promise<unknown> { return this.open(new MessageView(title, text)); }
  async confirm(text: string, yes = "Ja", danger = false): Promise<boolean> { return (await this.open(new ConfirmView(text, yes, danger))) === true; }
  choose<T>(title: string, items: Choice<T>[], hint = ""): Promise<T | undefined> { return this.open(new ChooseView(title, items, hint)); }
  form<T>(title: string, fields: Field[], submit: (v: Values) => Promise<T>, action = "Speichern"): Promise<T | undefined> { return this.open(new FormView<T>(title, fields, submit, action)); }
}

/** Eine Zeile Eingabe mit Einfügemarke; das Feld rollt, wenn der Text länger ist */
export class Line {
  value: string;
  at: number;
  /** Vorgabe, die das erste getippte Zeichen überschreibt; wer sie ändern will, geht mit den Pfeiltasten hinein */
  fresh = false;
  constructor(value = "") { this.value = value; this.at = chars(value).length; }
  set(value: string) { this.value = value; this.at = chars(value).length; }
  /** Wahr, wenn die Taste verbraucht ist */
  key(k: Key, allowed = /^[^\p{Cc}]$/u): boolean {
    if (this.fresh && k.text && !k.ctrl && !k.alt && allowed.test(k.text)) this.set("");
    this.fresh = false;
    const c = [...this.value];
    if (k.text && !k.ctrl && !k.alt) { if (!allowed.test(k.text)) return false; c.splice(this.at, 0, k.text); this.value = c.join(""); this.at++; return true; }
    if (k.name === "backspace") { if (this.at) { c.splice(--this.at, 1); this.value = c.join(""); } return true; }
    if (k.name === "delete") { c.splice(this.at, 1); this.value = c.join(""); return true; }
    if (k.name === "left") { this.at = Math.max(0, this.at - 1); return true; }
    if (k.name === "right") { this.at = Math.min(c.length, this.at + 1); return true; }
    if (k.name === "home") { this.at = 0; return true; }
    if (k.name === "end") { this.at = c.length; return true; }
    if (k.name === "u" && k.ctrl) { this.set(""); return true; }
    return false;
  }
  draw(s: Screen, x: number, y: number, width: number, style: Style, focus: boolean, secret = false) {
    const c = chars(secret ? "*".repeat([...this.value].length) : this.value), from = Math.max(0, this.at - width + 1);
    s.put(x, y, c.slice(from, from + width).join("").padEnd(width), style);
    if (focus) s.cursor = { x: x + this.at - from, y };
  }
}

/** Mittig liegendes Fenster mit Schatten; liefert den Innenbereich */
export function dialog(s: Screen, title: string, width: number, height: number, style: Style = S.dialog): { x: number; y: number; width: number } {
  const w = Math.min(width, s.width - 4), h = Math.min(height, s.height - 3), x = Math.floor((s.width - w) / 2), y = Math.max(1, Math.floor((s.height - h) / 2));
  s.shadow(x, y, w, h);
  s.fill(x, y, w, h, style);
  s.box(x, y, w, h, style.bg === "cyan" ? S.dialogFrame : style, title);
  return { x: x + 2, y: y + 1, width: w - 4 };
}

class MessageView implements View {
  title: string; overlay = true; text: string; done?: (r: unknown) => void; at = 0;
  constructor(title: string, text: string) { this.title = title; this.text = text; }
  keys() { return [{ key: "esc", label: "Schließen" }]; }
  draw(s: Screen) {
    const width = Math.min(76, s.width - 6), lines = wrap(this.text, width - 4), rows = Math.min(lines.length, s.height - 8), d = dialog(s, this.title, width, rows + 4);
    this.at = Math.max(0, Math.min(this.at, lines.length - rows));
    lines.slice(this.at, this.at + rows).forEach((t, i) => { s.put(d.x, d.y + 1 + i, t, S.dialog); });
  }
  key(k: Key, app: App) { if (k.name === "down" || k.name === "pagedown") this.at += k.name === "down" ? 1 : 10; else if (k.name === "up" || k.name === "pageup") this.at -= k.name === "up" ? 1 : 10; else app.close(this); }
}

class ConfirmView implements View<boolean> {
  title = "Bestätigen"; overlay = true; text: string; yes: string; danger: boolean; done?: (r: boolean | undefined) => void;
  constructor(text: string, yes: string, danger: boolean) { this.text = text; this.yes = yes; this.danger = danger; }
  idle() { return false; }
  keys() { return [{ key: "j", label: this.yes }, { key: "n", label: "Nein" }]; }
  draw(s: Screen) {
    const width = Math.min(s.width - 8, 72), lines = wrap(this.text, width - 6), d = dialog(s, this.title, width, lines.length + 6, this.danger ? S.error : S.dialog), style = this.danger ? S.error : S.dialog;
    lines.forEach((t, i) => { s.put(d.x, d.y + 1 + i, t, style); });
    s.put(d.x, d.y + lines.length + 2, ` J = ${this.yes} `, S.button); s.put(d.x + chars(this.yes).length + 8, d.y + lines.length + 2, " N = Nein ", S.button);
  }
  key(k: Key, app: App) { if (k.name === "j" || k.name === "y") app.close(this, true); else if (["n", "esc"].includes(k.name)) app.close(this, false); }
}

export interface Choice<T> { label: string; hint?: string; key?: string; value: T; disabled?: string }
class ChooseView<T> implements View<T> {
  title: string; overlay = true; items: Choice<T>[]; hint: string; at = 0; done?: (r: T | undefined) => void;
  constructor(title: string, items: Choice<T>[], hint: string) { this.title = title; this.items = items; this.hint = hint; }
  keys() { return [{ key: "enter", label: "Wählen" }, { key: "esc", label: "Zurück" }]; }
  private letter(i: number) { return this.items[i]!.key ?? (i < 9 ? String(i + 1) : i < 35 ? String.fromCharCode(97 + i - 9) : ""); }
  draw(s: Screen) {
    const width = Math.min(s.width - 6, Math.max(40, chars(this.title).length + 8, ...this.items.map((i) => chars(i.label).length + chars(i.hint ?? "").length + 12))), rows = Math.min(this.items.length, s.height - 9), d = dialog(s, this.title, width, rows + 4 + (this.hint ? 1 : 0));
    const from = Math.max(0, Math.min(this.at - Math.floor(rows / 2), this.items.length - rows));
    if (this.hint) s.put(d.x, d.y + rows + 1, fit(this.hint, d.width), S.dialog);
    this.items.slice(from, from + rows).forEach((item, n) => {
      const i = from + n, focus = i === this.at, style = focus ? S.dialogSelect : S.dialog, y = d.y + 1 + n;
      s.fill(d.x - 1, y, d.width + 2, 1, style);
      s.put(d.x, y, this.letter(i).toUpperCase(), focus ? S.dialogSelect : S.dialogStrong); s.put(d.x + 3, y, fit(item.label, d.width - 3), item.disabled && !focus ? S.dialogOff : style);
      if (item.hint) s.put(d.x + d.width - chars(item.hint).length, y, item.hint, style);
    });
  }
  key(k: Key, app: App) {
    const n = this.items.length, move = (to: number) => { this.at = Math.max(0, Math.min(n - 1, to)); };
    if (k.name === "esc") return app.close(this);
    if (k.name === "down") return move(this.at === n - 1 ? 0 : this.at + 1);
    if (k.name === "up") return move(this.at ? this.at - 1 : n - 1);
    if (k.name === "pagedown") return move(this.at + 10);
    if (k.name === "pageup") return move(this.at - 10);
    if (k.text) { const i = this.items.findIndex((_, x) => this.letter(x) === k.name); if (i < 0) return; this.at = i; } else if (k.name !== "enter") return;
    const item = this.items[this.at];
    if (item?.disabled) app.say(item.disabled, "bad"); else if (item) app.close(this, item.value);
  }
}

// ── Eingabemaske ──
export type Values = Record<string, unknown>;
/** Text, Auswahl mit Anzeige oder leer */
export type Filled = Record<string, string | { id: string; name: string } | null>;
export interface Field {
  key: string; label: string; kind?: "text" | "secret" | "number" | "date" | "long" | "check" | "select" | "lookup" | "head";
  value?: unknown; required?: boolean; help?: string; max?: number;
  options?: { id: string; name: string }[];
  /** Nachschlagen: sucht mit dem getippten Text; das Feld merkt sich Kennung und Anzeige */
  find?: (q: string, values: Values) => Promise<{ id: string; name: string; hint?: string }[]>;
  /** Nach der Wahl: Werte für andere Felder der Maske */
  filled?: (id: string, values: Values) => Filled;
  /** F5 springt aus jedem Feld hierher, ein zweites Mal öffnet es die Auswahl */
  hot?: boolean;
  /** Anzeige zu einem vorbelegten `lookup` */
  shown?: string;
  /** Prüfung gleich beim Verlassen; der Text erscheint am Feld */
  check?: (value: string) => string;
  /** Feld nur zeigen, wenn die Bedingung gilt */
  when?: (values: Values) => boolean;
  /** Tippen ersetzt die Vorgabe, statt sie zu ergänzen */
  retype?: boolean;
}
export const isoDay = (input: string): string | undefined => {
  const t = input.trim().toLowerCase(), rel = /^([+-])(\d{1,3})$/.exec(t);
  if (t === "h" || t === "heute") return today();
  if (t === "m" || t === "morgen") return today(1);
  if (rel) return today(Number(t));
  if (t === "g" || t === "gestern") return today(-1);
  if (t === "u" || t === "ultimo") { const d = new Date(`${today().slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); }
  // Mo … So: der nächste solche Tag, nie heute
  const wd = ["so", "mo", "di", "mi", "do", "fr", "sa"].indexOf(t);
  if (wd >= 0) return today((wd - new Date(`${today()}T12:00:00Z`).getUTCDay() + 6) % 7 + 1);
  const weeks = /^\+(\d{1,2})w$/.exec(t);
  if (weeks) return today(Number(weeks[1]) * 7);
  const m = /^(\d{1,2})[.\s]?(\d{1,2})(?:[.\s]?(\d{2}|\d{4}))?\.?$/.exec(t) ?? (/^\d{4}-\d{2}-\d{2}$/.test(t) ? [t, t.slice(8), t.slice(5, 7), t.slice(0, 4)] : null);
  if (!m) return undefined;
  const year = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : today().slice(0, 4), iso = `${year}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`, d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? undefined : iso;
};
const germanDay = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10).split("-").reverse().join(".") : iso);

export class FormView<T> implements View<T> {
  title: string; fields: Field[]; submit: (v: Values) => Promise<T>; action: string; at = 0; done?: (r: T | undefined) => void;
  private lines = new Map<string, Line>();
  private ids = new Map<string, string>();
  private errors = new Map<string, string>();
  private touched = false;
  /** Anmeldung: Kopf mit Angaben zum Arbeitsplatz; die Maske steht dann groß in der Mitte */
  head: { name: string; line: string; facts: [string, string][] } | null = null;
  private when: { x: number; y: number } | null = null;
  clock(s: Screen, now: Date) { const w = this.when; if (!w) return; s.put(w.x, w.y, day.format(now), S.text); s.put(w.x, w.y + 1, seconds.format(now), S.text); }
  private signOn(s: Screen, now: Date, head: NonNullable<FormView<T>["head"]>) {
    const list = this.shown, room = s.height - 3, step = room >= 24 + list.length * 3 ? 3 : 2, air = step === 3 ? 2 : 1, facts = head.facts.length + 2;
    const width = Math.min(s.width - 4, s.width >= 150 ? 110 : 92), height = facts + (list.length - 1) * step + 4 * air + 5, x = Math.floor((s.width - width) / 2), y = 1 + Math.max(0, Math.floor((room - height) / 2)), left = x + 4;
    s.box(x, y, width, height, S.frame, this.title);
    // Kopf: links das Programm, rechts Arbeitsplatz, Server, Datum und Uhrzeit
    const side = x + width - 40;
    let at = y + 1 + air;
    s.put(left, at, head.name, S.strong); s.put(left, at + 1, head.line, S.label);
    [...head.facts, ["Datum", ""], ["Uhrzeit", ""]].forEach(([label, value], i) => { s.put(side, at + i, `${label} `.padEnd(14, "."), S.label); s.put(side + 15, at + i, fit(value!, 21), S.text); });
    this.when = { x: side + 15, y: at + head.facts.length }; this.clock(s, now);
    at += facts + air - 1; s.rule(x, at, width, S.frame); at += 1 + air;
    const label = Math.max(...list.map((f) => chars(f.label).length)) + 6, field = width - label - 8;
    list.forEach((f, i) => {
      const focus = i === this.at, row = at + i * step;
      s.put(left, row, `${f.label} `.padEnd(label - 2, "."), this.errors.has(f.key) ? S.bad : focus ? S.strong : S.label);
      this.lines.get(f.key)!.draw(s, left + label, row, field, focus ? S.focus : S.field, focus, f.kind === "secret");
    });
    const f = this.field, note = this.errors.get(f.key) ?? f.help ?? "Enter geht weiter, F10 meldet an.";
    s.rule(x, y + height - 3, width, S.frame); s.put(left, y + height - 2, fit(note, width - 8).trimEnd(), this.errors.has(f.key) ? S.bad : S.dim);
  }
  constructor(title: string, fields: Field[], submit: (v: Values) => Promise<T>, action: string) {
    this.title = title; this.fields = fields; this.submit = submit; this.action = action;
    for (const f of fields) {
      const v = f.value;
      if (f.kind === "lookup") { this.lines.set(f.key, new Line(f.shown ?? "")); if (typeof v === "string") this.ids.set(f.key, v); }
      else this.lines.set(f.key, new Line(f.kind === "date" ? germanDay(String(v ?? "")) : f.kind === "number" ? String(v ?? "").replace(".", ",") : f.kind === "check" ? (v ? "1" : "") : String(v ?? (f.kind === "select" && f.required ? f.options?.[0]?.id ?? "" : ""))));
    }
    this.move(0, 1);
  }
  get values(): Values {
    const out: Values = {};
    for (const f of this.fields) {
      if (f.kind === "head") continue;
      const v = this.lines.get(f.key)!.value;
      out[f.key] = f.kind === "lookup" ? this.ids.get(f.key) ?? null : f.kind === "check" ? v === "1" : f.kind === "date" ? (v.trim() ? isoDay(v) ?? null : null) : f.kind === "number" ? (v.trim() ? v.trim().replace(/\./g, v.includes(",") ? "" : ".").replace(",", ".") : null) : f.kind === "secret" ? v : v.trim();
    }
    return out;
  }
  private get shown(): Field[] { const v = this.values; return this.fields.filter((f) => !f.when || f.when(v)); }
  private get field(): Field { return this.shown[this.at] ?? this.shown[0]!; }
  private move(from: number, step: number) {
    const list = this.shown;
    for (let i = from; i >= 0 && i < list.length; i += step) if (list[i]!.kind !== "head") { this.at = i; const l = this.lines.get(list[i]!.key)!; l.at = [...l.value].length; l.fresh = list[i]!.kind === "number" || list[i]!.kind === "date" || list[i]!.retype === true; return true; }
    return false;
  }
  idle() { const f = this.field; return f.kind !== "secret" && (f.kind === "select" || f.kind === "check" || !this.lines.get(f.key)!.value || (f.kind === "lookup" && this.lines.get(f.key)!.fresh)); }
  accept(value: string) { const f = this.field; if (f.kind !== "number") return false; const l = this.lines.get(f.key)!; l.set(value.replace(".", ",")); l.fresh = true; this.errors.delete(f.key); this.touched = true; return true; }
  help() {
    const f = this.field, kind = { text: "Freier Text.", secret: "Die Eingabe bleibt verborgen.", number: "Eine Zahl, mit Komma oder Punkt. Auch eine Rechnung wie 3*12,50 oder 100+19%. Umschalt+F8 öffnet den Rechner, F10 dort übernimmt das Ergebnis.", date: "Ein Tag: 31.12., 31.12.2026, 3112, H = heute, G = gestern, M = morgen, Mo bis So = nächster solcher Tag, +7 = in sieben Tagen, +2W = in zwei Wochen, U = Monatsende.", long: "Mehrzeiliger Text. F2 beginnt eine neue Zeile.", check: "Leertaste schaltet um.", select: `Zur Wahl: ${(f.options ?? []).slice(0, 12).map((o) => o.name).join(", ")}${(f.options?.length ?? 0) > 12 ? " …" : ""}.`, lookup: "Anfang des Namens oder die Nummer tippen, Enter sucht. F4 zeigt die Liste.", head: "" }[f.kind ?? "text"];
    return [f.label.toUpperCase(), f.help ?? "", kind, f.required ? "Pflichtfeld." : "Darf leer bleiben.", f.max ? `Höchstens ${f.max} Zeichen.` : "", "", "Enter geht weiter, Pfeil hoch zurück, F3 wiederholt die letzte Eingabe in diesem Feld, F10 schließt ab. / in einem leeren Feld öffnet die Kürzelzeile, die Maske bleibt darunter stehen."].filter((x, i) => x || i === 5).join("\n");
  }
  keys() {
    const f = this.field;
    return [{ key: "enter", label: "Weiter" }, { key: "f10", label: this.action }, ...(f?.kind === "select" || f?.kind === "lookup" ? [{ key: "f4", label: "Auswahl" }] : []), ...(f?.kind === "long" ? [{ key: "f2", label: "Neue Zeile" }] : []), ...(f?.kind === "secret" ? [] : [{ key: "f3", label: "Wie zuletzt" }]), ...(this.shown.some((x) => x.hot) ? [{ key: "f5", label: this.shown.find((x) => x.hot)!.label }] : []), { key: "f1", label: "Hilfe zum Feld" }, { key: "esc", label: "Abbrechen" }];
  }
  draw(s: Screen, app: App) {
    if (this.head) return this.signOn(s, app.now(), this.head);
    const list = this.shown, tall = s.height >= 44 ? 9 : s.height >= 36 ? 6 : 5, label = Math.min(Math.max(26, Math.floor(s.width * 0.42)), Math.max(...list.filter((f) => f.kind !== "head").map((f) => chars(f.label).length + 2), 12)), room = s.width - label - 10, height = s.height - 3;
    s.box(0, 1, s.width, height, S.frame, this.title);
    const rows: { y: number; f: Field; focus: boolean }[] = [];
    let y = 0;
    list.forEach((f, i) => { rows.push({ y, f, focus: i === this.at }); y += f.kind === "long" ? tall + 1 : f.kind === "head" ? 2 : 1; });
    // Lange Masken rollen so, dass das aktuelle Feld sichtbar bleibt
    const here = rows[this.at]?.y ?? 0, visible = height - 5, from = Math.max(0, Math.min(here - Math.floor(visible / 2), y - visible));
    for (const { y: row, f, focus } of rows) {
      const at = 3 + row - from;
      if (row < from || at > height - 3) continue;
      if (f.kind === "head") { s.put(3, at + 1, `── ${f.label} `.padEnd(s.width - 6, "─"), S.label); continue; }
      const line = this.lines.get(f.key)!, x = 4 + label, wrong = this.errors.get(f.key), style = focus ? S.focus : S.field;
      s.put(3, at, `${f.label}${f.required ? " *" : ""}`, wrong ? S.bad : focus ? S.strong : S.label);
      if (f.kind === "check") { s.put(x, at, line.value === "1" ? "[X]" : "[ ]", style); if (focus) s.cursor = { x: x + 1, y: at }; }
      else if (f.kind === "select") { const name = f.options?.find((o) => o.id === line.value)?.name ?? ""; const w = Math.min(room, Math.max(42, ...(f.options ?? []).map((o) => chars(o.name).length + 2))); s.put(x, at, fit(` ${name}`, w), style); s.put(x + w, at, "▼", focus ? S.strong : S.label); if (focus) s.cursor = { x: x + 1, y: at }; }
      else if (f.kind === "long") {
        const width = room, all = wrap(line.value, width), before = wrap([...line.value].slice(0, line.at).join(""), width), cy = before.length - 1, first = Math.max(0, cy - tall + 1);
        for (let i = 0; i < tall; i++) if (at + i < height - 1) s.put(x, at + i, fit(all[first + i] ?? "", width), style);
        if (focus) s.cursor = { x: x + Math.min(width - 1, before[cy]!.length), y: at + cy - first };
      } else { const width = f.kind === "date" ? 12 : f.kind === "number" ? 14 : Math.min(room, f.max && f.max < 60 ? f.max + 1 : Math.max(60, Math.min(100, Math.floor(s.width * 0.6)))); line.draw(s, x, at, width, style, focus, f.kind === "secret"); if (f.kind === "lookup") s.put(x + width, at, "▼", focus ? S.strong : S.label); }
    }
    s.rule(0, height - 2, s.width, S.frame);
    const f = this.field, note = (f && this.errors.get(f.key)) ?? f?.help ?? (f?.kind === "date" ? "Tag wie 31.12., H = heute, M = morgen, Mo = nächster Montag, +7 = in einer Woche, U = Monatsende" : f?.kind === "lookup" ? "Anfang tippen, Enter sucht. F4 zeigt alle." : f?.kind === "select" ? "Leertaste oder F4 zeigt die Auswahl, ein Buchstabe springt." : f?.kind === "check" ? "Leertaste schaltet um." : f?.kind === "number" ? "Rechnen geht auch hier, etwa 3*12,50 oder 100+19%." : "");
    s.put(2, height - 1, fit(note, s.width - 4), f && this.errors.has(f.key) ? S.bad : S.dim);
  }
  /** Prüft das aktuelle Feld; Nachschlagen löst dabei den getippten Text auf */
  private async leave(app: App, all = false): Promise<boolean> {
    const f = this.field, line = this.lines.get(f.key)!;
    this.errors.delete(f.key);
    if (f.kind === "date" && line.value.trim()) { const iso = isoDay(line.value); if (!iso) { this.errors.set(f.key, "Diesen Tag gibt es nicht."); return false; } line.set(germanDay(iso)); }
    if (f.kind === "number" && line.value.trim() && !/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+([.,]\d+)?$/.test(line.value.trim())) {
      const sum = calculate(line.value);
      if (sum === null) { this.errors.set(f.key, "Bitte eine Zahl oder Rechnung eingeben."); return false; }
      line.set(sum.replace(".", ","));
    }
    const wrong = line.value.trim() && f.kind !== "secret" ? (f.check?.(line.value.trim()) ?? (/e-?mail|recipient/i.test(f.key) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(line.value.trim()) ? "Diese E-Mail-Adresse ist unvollständig." : "")) : "";
    if (wrong) { this.errors.set(f.key, wrong); return false; }
    if (f.kind === "lookup" && !this.ids.has(f.key) && (line.value.trim() || all)) return this.find(app, f, line.value.trim());
    return true;
  }
  private async find(app: App, f: Field, q: string): Promise<boolean> {
    const hits = await app.run(() => f.find!(q, this.values));
    if (!hits) return false;
    if (!hits.length) { this.errors.set(f.key, `Nichts gefunden zu „${q}“.`); return false; }
    const id = hits.length === 1 && q ? hits[0]!.id : await app.choose(f.label, hits.map((h) => ({ label: h.name, hint: h.hint ?? "", value: h.id })));
    const hit = hits.find((h) => h.id === id);
    if (!hit) return false;
    this.ids.set(f.key, hit.id); this.lines.get(f.key)!.set(hit.name);
    for (const [key, v] of Object.entries(f.filled?.(hit.id, this.values) ?? {})) {
      const other = this.lines.get(key);
      if (!other) continue;
      this.errors.delete(key); this.ids.delete(key);
      other.set(v === null ? "" : typeof v === "string" ? v : v.name);
      if (v && typeof v === "object") this.ids.set(key, v.id);
    }
    this.touched = true;
    return true;
  }
  async key(k: Key, app: App) {
    const f = this.field, line = this.lines.get(f.key)!;
    if (k.name === "esc") { if (!this.touched || (await app.confirm("Die Eingaben verwerfen?", "Verwerfen"))) app.close(this); return; }
    if (k.name === "f10" || (k.name === "s" && k.ctrl)) return this.save(app);
    const hot = k.name === "f5" ? this.shown.findIndex((x) => x.hot) : -1;
    if (hot >= 0) {
      // Erst nur hinspringen: In der geöffneten Liste wählte jede Ziffer eines Scanners einen Eintrag
      if (hot !== this.at) { if (await this.leave(app)) this.move(hot, 1); return; }
      const typed = this.lines.get(this.field.key)!, q = this.ids.has(this.field.key) ? "" : typed.value.trim();
      await this.find(app, this.field, q); return;
    }
    if (k.name === "f4" || (f.kind === "select" && k.name === " ")) {
      if (f.kind === "select") { const id = await app.choose(f.label, [...(f.required ? [] : [{ label: "– keine Angabe –", value: "" }]), ...(f.options ?? []).map((o) => ({ label: o.name, value: o.id }))]); if (id !== undefined) { line.set(id); this.touched = true; } }
      if (f.kind === "lookup") await this.find(app, f, "");
      return;
    }
    if (k.name === "f3" && f.kind !== "secret") {
      const last = app.recall.get(app.api)?.get(f.key);
      if (!last || (f.kind === "select" && !f.options?.some((o) => o.id === last.text)) || (f.kind === "lookup" && !last.id)) return app.say("Für dieses Feld gibt es noch keine letzte Eingabe.");
      line.set(last.text); if (f.kind === "lookup") this.ids.set(f.key, last.id!);
      this.touched = true; this.errors.delete(f.key); return;
    }
    if (f.kind === "check" && (k.name === " " || k.name === "x")) { line.set(line.value === "1" ? "" : "1"); this.touched = true; return; }
    if (f.kind === "long") {
      if (k.name === "f2" || (k.name === "enter" && (k.alt || k.shift))) { const c = [...line.value]; c.splice(line.at++, 0, "\n"); line.value = c.join(""); this.touched = true; return; }
    }
    if (["enter", "tab", "down"].includes(k.name)) {
      if (!(await this.leave(app))) return;
      // Pflichtfelder gleich rot zeigen, ohne das Weitergehen zu sperren
      if (f.required && f.kind !== "check" && !line.value.trim()) this.errors.set(f.key, "Bitte ausfüllen.");
      if (!this.move(this.at + 1, 1) && k.name === "enter") await this.save(app);
      return;
    }
    if (k.name === "up" || k.name === "shift-tab") { if (f.kind === "date" || f.kind === "number") await this.leave(app); this.move(this.at - 1, -1); return; }
    if (k.name === "pagedown") { this.move(Math.min(this.shown.length - 1, this.at + 8), -1); return; }
    if (k.name === "pageup") { this.move(Math.max(0, this.at - 8), 1); return; }
    if (f.kind === "select") { if (k.text) { const list = f.options ?? [], now = list.findIndex((o) => o.id === line.value), next = [...list.slice(now + 1), ...list.slice(0, now + 1)].find((o) => o.name.toLowerCase().startsWith(k.name)); if (next) { line.set(next.id); this.touched = true; } } return; }
    if (f.kind === "check") return;
    if (f.max && k.text && !line.fresh && [...line.value].length >= f.max) return;
    if (line.key(k, f.kind === "number" ? /^[\d.,\-+*/x()%:]$/i : undefined) && (k.text || ["backspace", "delete"].includes(k.name) || k.ctrl)) { this.touched = true; this.errors.delete(f.key); this.ids.delete(f.key); }
  }
  private async save(app: App) {
    if (!(await this.leave(app))) return;
    const v = this.values, list = this.shown, missing = list.findIndex((f) => f.kind !== "head" && f.required && (v[f.key] === null || v[f.key] === ""));
    if (missing >= 0) { this.move(missing, 1); this.errors.set(list[missing]!.key, "Bitte ausfüllen."); return; }
    let saved = false;
    const r = await app.run(async () => {
      try { const out = await this.submit(v); saved = true; return out; } catch (e) {
        // Meldungen des Servers stehen am Feld, auf das sie sich beziehen
        if (e instanceof ServerError) for (const i of e.issues) { const at = list.findIndex((f) => f.key.toLowerCase() === (i.field.split("/").pop() ?? "").toLowerCase()); if (at >= 0) { this.errors.set(list[at]!.key, i.message); this.at = at; } }
        throw e;
      }
    });
    if (!saved) return;
    const memory = app.recall.get(app.api) ?? new Map<string, { text: string; id?: string }>(); app.recall.set(app.api, memory);
    for (const f of list) { const text = this.lines.get(f.key)?.value ?? "", id = this.ids.get(f.key); if (text && f.kind !== "secret" && f.kind !== "head") memory.set(f.key, { text, ...(f.kind === "lookup" && id ? { id } : {}) }); }
    app.close(this, r);
  }
}
