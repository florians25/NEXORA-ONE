import type { Api } from "./api.ts";
import { ServerError } from "./api.ts";
import type { Key } from "./keys.ts";
import { chars, fit, S, Screen, wrap, type Style } from "./screen.ts";

// Fenster liegen übereinander wie Blätter auf einem Stapel. Das oberste bekommt die Tasten; schließt es, geht das Ergebnis an den Aufrufer zurück.

export interface FunctionKey { key: string; label: string; /** entfällt zuerst, wenn die Leiste zu schmal ist */ minor?: boolean }
export interface View<R = unknown> {
  title: string;
  /** Kurze Fenster liegen über dem, was darunter steht */
  overlay?: boolean;
  /** Ohne Kopfzeile und Tastenleiste: die Kundenanzeige */
  bare?: boolean;
  keys(): FunctionKey[];
  draw(s: Screen, app: App): void;
  key(k: Key, app: App): void | Promise<void>;
  /** gesetzt beim Öffnen */
  done?: (result: R | undefined) => void;
}

export const F = (n: number) => `f${n}`;
const clock = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** Fachliche Tage gelten in Berlin, egal wo der Rechner steht */
export const today = (offset = 0) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + offset * 86_400_000));

/** Wortlaut des Servers; der allgemeine Satz entfällt, sobald die einzelnen Meldungen genauer sind */
export const explain = (e: ServerError): string => { const own = [...new Set(e.issues.map((i) => i.message).filter((m) => m && m !== e.message))]; return (own.length && e.code === "VALIDATION" ? own : [e.message, ...own]).join(" "); };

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
  /** F11 sperrt sofort; nach einer Pause sperrt das Programm selbst */
  onLock: (() => void) | null = null;
  /** Nach jedem Bild: hält die Kundenanzeige auf dem Stand der Kasse */
  onShow: (() => void) | null = null;
  lockAfter = 10;
  /** Umschalt+F-Taste springt von überall; das aktuelle Fenster bleibt darunter liegen */
  onHotkey: ((name: string) => unknown) | null = null;
  onExpired: () => void = () => undefined;
  private touched = Date.now();
  constructor(api: Api, width = 80, height = 25) { this.api = api; this.screen = new Screen(width, height); }

  get top(): View | undefined { return this.stack[this.stack.length - 1]; }
  open<R>(view: View<R>): Promise<R | undefined> {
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
  say(text: string, tone: "info" | "good" | "bad" = "info") { this.status = { text, tone }; this.draw(); }
  /** Führt eine Anfrage aus; Fehler erscheinen mit dem Wortlaut des Servers. `undefined` heißt: hat nicht geklappt. */
  async run<T>(work: () => Promise<T>, done = ""): Promise<T | undefined> {
    this.busy++; this.draw();
    try { const r = await work(); this.say(done, "good"); return r; } catch (e) { this.fail(e); return undefined; } finally { this.busy--; this.draw(); /* und noch einmal, wenn der Aufrufer das Ergebnis eingesetzt hat */ setImmediate(() => { this.draw(); }); }
  }
  fail(e: unknown) {
    if (e instanceof ServerError) {
      if (e.status === 401 && this.api.session) { this.api.session = null; this.onExpired(); }
      this.say(e.status === 401 && e.code === "AUTH_REQUIRED" ? "Die Anmeldung ist abgelaufen. Bitte neu anmelden." : explain(e), "bad");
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
    if (this.onHotkey && ((k.shift && /^f\d+$/.test(k.name)) || (k.ctrl && k.name === "k"))) { this.status = { text: "", tone: "info" }; try { await this.onHotkey(k.name); } catch (e) { this.fail(e); } this.draw(); return; }
    if (this.status.tone !== "info" || this.status.text) this.status = { text: "", tone: "info" };
    try { await this.top?.key(k, this); } catch (e) { this.fail(e); }
    this.draw();
  }
  /** Regelmäßig aufgerufen: Uhr und Sperre nach einer Pause */
  tick() { if (this.onLock && this.lockAfter && !this.busy && Date.now() - this.touched > this.lockAfter * 60_000) this.onLock(); this.draw(); }
  resize(width: number, height: number) { this.screen = new Screen(Math.max(80, width), Math.max(24, height)); this.draw(); }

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
  private chrome(s: Screen) {
    const user = this.api.session, title = ` NEXORA ONE ${this.top ? `│ ${this.top.title}` : ""}`, right = `${user ? `${user.tenant.name} │ ${user.displayName} │ ` : ""}${clock.format(this.now()).replace(",", "")} `;
    s.fill(0, 0, s.width, 1, S.bar);
    s.put(0, 0, fit(title, Math.max(20, s.width - chars(right).length - 1)), S.bar);
    s.put(s.width - chars(right).length, 0, right, S.bar);
    s.put(1, 0, "NEXORA ONE", S.barKey);
    const tone: Style = this.status.tone === "bad" ? S.error : this.status.tone === "good" ? S.good : S.strong;
    if (this.busy) s.put(0, s.height - 2, fit(" Einen Moment …", s.width), S.strong);
    // Lange Fehlermeldungen brauchen mehr als eine Zeile; abgeschnitten nützen sie nichts
    else if (this.status.text) { const lines = wrap(this.status.text, s.width - 2).slice(0, 4); lines.forEach((t, i) => { s.put(0, s.height - 1 - lines.length + i, fit(` ${t}`, s.width), tone); }); }
    s.fill(0, s.height - 1, s.width, 1, S.bar);
    const size = (f: FunctionKey, air: number) => f.key.length + chars(f.label).length + air, all = this.top?.keys() ?? [], over = (list: FunctionKey[], air: number) => list.reduce((n, f) => n + size(f, air), 0) > s.width;
    const keys = over(all, 1) ? all.filter((f) => !f.minor) : all, tight = over(keys, 3);
    let x = 0;
    for (const f of keys) {
      if (x + size(f, tight ? 0 : 1) > s.width) break;
      s.put(x, s.height - 1, f.key.toUpperCase(), S.barKey); s.put(x + f.key.length, s.height - 1, `${tight ? "" : " "}${f.label}`, S.bar);
      x += size(f, tight ? 1 : 3);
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
  keys() { return [{ key: "j", label: this.yes }, { key: "n", label: "Nein" }]; }
  draw(s: Screen) {
    const lines = wrap(this.text, 52), d = dialog(s, this.title, 58, lines.length + 6, this.danger ? S.error : S.dialog), style = this.danger ? S.error : S.dialog;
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
export interface Field {
  key: string; label: string; kind?: "text" | "secret" | "number" | "date" | "long" | "check" | "select" | "lookup" | "head";
  value?: unknown; required?: boolean; help?: string; max?: number;
  options?: { id: string; name: string }[];
  /** Nachschlagen: sucht mit dem getippten Text; das Feld merkt sich Kennung und Anzeige */
  find?: (q: string, values: Values) => Promise<{ id: string; name: string; hint?: string }[]>;
  /** Anzeige zu einem vorbelegten `lookup` */
  shown?: string;
  /** Feld nur zeigen, wenn die Bedingung gilt */
  when?: (values: Values) => boolean;
}
const isoDay = (input: string): string | undefined => {
  const t = input.trim().toLowerCase(), rel = /^([+-])(\d{1,3})$/.exec(t);
  if (t === "h" || t === "heute") return today();
  if (t === "m" || t === "morgen") return today(1);
  if (rel) return today(Number(t));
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
    for (let i = from; i >= 0 && i < list.length; i += step) if (list[i]!.kind !== "head") { this.at = i; const l = this.lines.get(list[i]!.key)!; l.at = [...l.value].length; l.fresh = list[i]!.kind === "number" || list[i]!.kind === "date"; return true; }
    return false;
  }
  keys() {
    const f = this.field;
    return [{ key: "enter", label: "Weiter" }, { key: "f10", label: this.action }, ...(f?.kind === "select" || f?.kind === "lookup" ? [{ key: "f4", label: "Auswahl" }] : []), ...(f?.kind === "long" ? [{ key: "f2", label: "Neue Zeile" }] : []), { key: "esc", label: "Abbrechen" }];
  }
  draw(s: Screen) {
    const list = this.shown, label = Math.min(26, Math.max(...list.filter((f) => f.kind !== "head").map((f) => chars(f.label).length + 2), 12)), room = s.width - label - 10, height = s.height - 3;
    s.box(0, 1, s.width, height, S.frame, this.title);
    const rows: { y: number; f: Field; focus: boolean }[] = [];
    let y = 0;
    list.forEach((f, i) => { rows.push({ y, f, focus: i === this.at }); y += f.kind === "long" ? 6 : f.kind === "head" ? 2 : 1; });
    // Lange Masken rollen so, dass das aktuelle Feld sichtbar bleibt
    const here = rows[this.at]?.y ?? 0, visible = height - 5, from = Math.max(0, Math.min(here - Math.floor(visible / 2), y - visible));
    for (const { y: row, f, focus } of rows) {
      const at = 3 + row - from;
      if (row < from || at > height - 3) continue;
      if (f.kind === "head") { s.put(3, at + 1, `── ${f.label} `.padEnd(s.width - 6, "─"), S.label); continue; }
      const line = this.lines.get(f.key)!, x = 4 + label, wrong = this.errors.get(f.key), style = focus ? S.focus : S.field;
      s.put(3, at, `${f.label}${f.required ? " *" : ""}`, wrong ? S.bad : focus ? S.strong : S.label);
      if (f.kind === "check") { s.put(x, at, line.value === "1" ? "[X]" : "[ ]", style); if (focus) s.cursor = { x: x + 1, y: at }; }
      else if (f.kind === "select") { const name = f.options?.find((o) => o.id === line.value)?.name ?? ""; s.put(x, at, fit(` ${name}`, Math.min(room, 42)), style); s.put(x + Math.min(room, 42), at, "▼", focus ? S.strong : S.label); if (focus) s.cursor = { x: x + 1, y: at }; }
      else if (f.kind === "long") {
        const width = room, all = wrap(line.value, width), before = wrap([...line.value].slice(0, line.at).join(""), width), cy = before.length - 1, first = Math.max(0, cy - 4);
        for (let i = 0; i < 5; i++) if (at + i < height - 1) s.put(x, at + i, fit(all[first + i] ?? "", width), style);
        if (focus) s.cursor = { x: x + Math.min(width - 1, before[cy]!.length), y: at + cy - first };
      } else { const width = f.kind === "date" ? 12 : f.kind === "number" ? 14 : Math.min(room, f.max && f.max < 60 ? f.max + 1 : 60); line.draw(s, x, at, width, style, focus, f.kind === "secret"); if (f.kind === "lookup") s.put(x + width, at, "▼", focus ? S.strong : S.label); }
    }
    s.rule(0, height - 2, s.width, S.frame);
    const f = this.field, note = (f && this.errors.get(f.key)) ?? f?.help ?? (f?.kind === "date" ? "Tag wie 31.12. oder H = heute, M = morgen, +7 = in einer Woche" : f?.kind === "lookup" ? "Anfang tippen, Enter sucht. F4 zeigt alle." : f?.kind === "select" ? "Leertaste oder F4 zeigt die Auswahl, ein Buchstabe springt." : f?.kind === "check" ? "Leertaste schaltet um." : "");
    s.put(2, height - 1, fit(note, s.width - 4), f && this.errors.has(f.key) ? S.bad : S.dim);
  }
  /** Prüft das aktuelle Feld; Nachschlagen löst dabei den getippten Text auf */
  private async leave(app: App, all = false): Promise<boolean> {
    const f = this.field, line = this.lines.get(f.key)!;
    this.errors.delete(f.key);
    if (f.kind === "date" && line.value.trim()) { const iso = isoDay(line.value); if (!iso) { this.errors.set(f.key, "Diesen Tag gibt es nicht."); return false; } line.set(germanDay(iso)); }
    if (f.kind === "number" && line.value.trim() && !/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+([.,]\d+)?$/.test(line.value.trim())) { this.errors.set(f.key, "Bitte eine Zahl eingeben."); return false; }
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
    // Was vom geänderten Feld abhängt, stimmt nicht mehr
    this.touched = true;
    return true;
  }
  async key(k: Key, app: App) {
    const f = this.field, line = this.lines.get(f.key)!;
    if (k.name === "esc") { if (!this.touched || (await app.confirm("Die Eingaben verwerfen?", "Verwerfen"))) app.close(this); return; }
    if (k.name === "f10" || (k.name === "s" && k.ctrl)) return this.save(app);
    if (k.name === "f4" || (f.kind === "select" && k.name === " ")) {
      if (f.kind === "select") { const id = await app.choose(f.label, [...(f.required ? [] : [{ label: "– keine Angabe –", value: "" }]), ...(f.options ?? []).map((o) => ({ label: o.name, value: o.id }))]); if (id !== undefined) { line.set(id); this.touched = true; } }
      if (f.kind === "lookup") await this.find(app, f, "");
      return;
    }
    if (f.kind === "check" && (k.name === " " || k.name === "x")) { line.set(line.value === "1" ? "" : "1"); this.touched = true; return; }
    if (f.kind === "long") {
      if (k.name === "f2" || (k.name === "enter" && (k.alt || k.shift))) { const c = [...line.value]; c.splice(line.at++, 0, "\n"); line.value = c.join(""); this.touched = true; return; }
    }
    if (["enter", "tab", "down"].includes(k.name)) {
      if (!(await this.leave(app))) return;
      if (!this.move(this.at + 1, 1) && k.name === "enter") await this.save(app);
      return;
    }
    if (k.name === "up" || k.name === "shift-tab") { this.move(this.at - 1, -1); return; }
    if (k.name === "pagedown") { this.move(Math.min(this.shown.length - 1, this.at + 8), -1); return; }
    if (k.name === "pageup") { this.move(Math.max(0, this.at - 8), 1); return; }
    if (f.kind === "select") { if (k.text) { const list = f.options ?? [], now = list.findIndex((o) => o.id === line.value), next = [...list.slice(now + 1), ...list.slice(0, now + 1)].find((o) => o.name.toLowerCase().startsWith(k.name)); if (next) { line.set(next.id); this.touched = true; } } return; }
    if (f.kind === "check") return;
    if (f.max && k.text && !line.fresh && [...line.value].length >= f.max) return;
    if (line.key(k, f.kind === "number" ? /^[\d.,-]$/ : undefined) && (k.text || ["backspace", "delete"].includes(k.name) || k.ctrl)) { this.touched = true; this.errors.delete(f.key); this.ids.delete(f.key); }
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
    if (saved) app.close(this, r);
  }
}
