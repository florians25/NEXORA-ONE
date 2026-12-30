import { Line, type App, type FunctionKey, type View } from "./app.ts";
import type { Paper } from "./forms.ts";
import type { Key } from "./keys.ts";
import { scan } from "./modules/scan.ts";
import { printOut } from "./output.ts";
import { chars, fit, S, type Screen, type Style } from "./screen.ts";

export interface Column<T> { title: string; width: number; /** nimmt den übrigen Platz */ grow?: boolean; right?: boolean; get: (row: T) => string; tone?: (row: T) => Style | undefined }
export interface Action<T> { key: string; label: string; /** ohne markierte Zeile möglich */ free?: boolean; run: (row: T, view: ListView<T>, app: App) => unknown }
export interface ListOptions<T> {
  title: string; columns: Column<T>[]; load: (q: string, skip: number, filter: string) => Promise<{ rows: T[]; count: number }>;
  open?: (row: T, app: App) => unknown; actions?: Action<T>[]; filters?: { id: string; name: string }[]; filter?: string; search?: string; empty?: string; searchable?: boolean; /** ersetzt den einfachen Ausdruck der Spalten */ paper?: (rows: T[], subtitle: string) => Paper;
}
/** Liste: tippen sucht, Enter öffnet, F-Tasten handeln */
export class ListView<T> implements View<T> {
  title: string; o: ListOptions<T>; rows: T[] = []; count = 0; at = 0; from = 0; filter: string; search: Line; page = 10; done?: (r: T | undefined) => void; loaded = false;
  private asked = "";
  constructor(o: ListOptions<T>) { this.title = o.title; this.o = o; this.filter = o.filter ?? o.filters?.[0]?.id ?? ""; this.search = new Line(o.search ?? ""); this.asked = this.search.value; }
  get row(): T | undefined { return this.rows[this.at]; }
  async load(app: App, keep = false) {
    const r = await app.run(() => this.o.load(this.search.value.trim(), 0, this.filter));
    if (!r) return;
    this.rows = r.rows; this.count = r.count; this.loaded = true; this.asked = this.search.value;
    if (!keep) this.at = 0;
    this.at = Math.max(0, Math.min(this.at, this.rows.length - 1));
    app.draw();
  }
  private async more(app: App) {
    if (this.rows.length >= this.count || this.at < this.rows.length - 3) return;
    const r = await app.run(() => this.o.load(this.asked.trim(), this.rows.length, this.filter));
    if (r?.rows.length) this.rows.push(...r.rows); else this.count = this.rows.length;
    app.draw();
  }
  keys(): FunctionKey[] {
    return [{ key: "enter", label: this.o.open ? "Öffnen" : "Wählen" }, ...(this.o.actions ?? []), ...(this.o.filters ? [{ key: "f9", label: "Filter" }] : []), { key: "f5", label: "Neu laden", minor: true }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }];
  }
  draw(s: Screen) {
    const height = s.height - 3, inner = s.width - 4, fixed = this.o.columns.filter((c) => !c.grow).reduce((n, c) => n + c.width + 1, 0), growing = this.o.columns.filter((c) => c.grow), room = Math.max(0, inner - fixed), weight = growing.reduce((n, c) => n + c.width, 0);
    // Auf schmalen Bildschirmen fallen Spalten hinten weg, statt alles zu quetschen
    let left = inner;
    const columns = this.o.columns.map((c) => ({ ...c, size: c.grow ? Math.max(12, Math.floor(room * c.width / weight) - 1) : c.width })).filter((c) => { if (left < c.size) return false; left -= c.size + 1; return true; });
    s.box(0, 1, s.width, height, S.frame, this.title);
    const filter = this.o.filters?.find((f) => f.id === this.filter);
    if (filter) s.put(s.width - chars(filter.name).length - 5, 1, ` ${filter.name} `, S.strong);
    if (this.o.searchable !== false) { s.put(2, 2, "Suche:", S.label); this.search.draw(s, 9, 2, Math.min(40, inner - 30), S.field, true); }
    const total = `${this.rows.length ? this.at + 1 : 0} von ${this.count}`;
    s.put(s.width - total.length - 2, 2, total, S.dim);
    s.rule(0, 3, s.width, S.frame);
    let x = 2;
    for (const c of columns) { s.put(x, 4, fit(c.title, c.size, c.right ? "right" : "left"), S.head); x += c.size + 1; }
    this.page = height - 5;
    if (this.at < this.from) this.from = this.at;
    if (this.at >= this.from + this.page) this.from = this.at - this.page + 1;
    this.from = Math.max(0, Math.min(this.from, Math.max(0, this.rows.length - this.page)));
    this.rows.slice(this.from, this.from + this.page).forEach((row, i) => {
      const y = 5 + i, focus = this.from + i === this.at;
      if (focus) s.fill(1, y, s.width - 2, 1, S.select);
      let cx = 2;
      for (const c of columns) { s.put(cx, y, fit(c.get(row), c.size, c.right ? "right" : "left"), focus ? S.select : c.tone?.(row) ?? S.text); cx += c.size + 1; }
    });
    // Senkrechte Linien zwischen den Spalten wie im Kontenblatt
    let vx = 1;
    for (const c of columns.slice(0, -1)) { vx += c.size + 1; s.put(vx, 3, "┬", S.frame); for (let y = 4; y < height; y++) s.put(vx, y, "│", y === 5 + this.at - this.from && this.rows.length ? S.select : S.frame); s.put(vx, height, "╧", S.frame); }
    if (this.loaded && !this.rows.length) s.put(2, 6, fit(this.o.empty ?? "Nichts gefunden.", inner), S.dim);
    // Rollbalken im Rahmen
    if (this.count > this.page) s.put(s.width - 1, 5 + Math.round((this.page - 1) * this.at / Math.max(1, this.count - 1)), "█", S.frame);
  }
  /** Druckt die ganze Liste, nicht nur was schon geladen ist */
  private print(app: App) {
    return printOut(app, [{ name: this.title, paper: async () => {
      const rows = [...this.rows];
      while (rows.length < this.count && rows.length < 5000) { const r = await this.o.load(this.asked.trim(), rows.length, this.filter); if (!r.rows.length) break; rows.push(...r.rows); this.count = r.count; }
      const subtitle = [this.o.filters?.find((f) => f.id === this.filter)?.name, this.asked.trim() && `Suche: ${this.asked.trim()}`].filter(Boolean).join(", ");
      if (this.o.paper) return this.o.paper(rows, subtitle);
      const cols = this.o.columns, short = (n: number) => Math.min(n, 18);
      // Was auf 80 Zeichen nicht passt, entfällt von hinten
      let left = 79; const fit = cols.map((c, i) => ({ c, i })).filter(({ c }) => { const w = (c.grow ? 14 : short(c.width)) + 1; if (left < w) return false; left -= w; return true; });
      return { title: this.title, refs: [["Auswahl", subtitle || "Alle"], ["Einträge", String(rows.length)]], blocks: [{ table: fit.map(({ c }) => ({ title: c.title, width: short(c.width), ...(c.grow ? { grow: true } : {}), ...(c.right ? { right: true } : {}) })), rows: rows.map((r) => ({ cells: fit.map(({ c }) => c.get(r)) })) }] };
    } }]);
  }
  async key(k: Key, app: App) {
    const move = async (to: number) => { this.at = Math.max(0, Math.min(this.rows.length - 1, to)); await this.more(app); };
    if (k.name === "esc") { if (this.search.value) { this.search.set(""); return this.load(app); } return app.close(this); }
    if (k.name === "down") return move(this.at + 1);
    if (k.name === "up") return move(this.at - 1);
    if (k.name === "pagedown") return move(this.at + this.page);
    if (k.name === "pageup") return move(this.at - this.page);
    if (k.ctrl && k.name === "home") return move(0);
    if (k.name === "f5") return this.load(app, true);
    if (k.name === "f12") return this.print(app);
    if (k.name === "f9" && this.o.filters) { const id = await app.choose("Filter", this.o.filters.map((f) => ({ label: f.name, value: f.id }))); if (id !== undefined) { this.filter = id; await this.load(app); } return; }
    const action = this.o.actions?.find((a) => a.key === k.name);
    if (action) { if (action.free || this.row) await action.run(this.row as T, this, app); else app.say("Bitte erst eine Zeile wählen.", "bad"); return; }
    if (k.name === "enter") {
      // Nach dem Tippen sucht Enter, danach öffnet es
      if (this.search.value !== this.asked) {
        await this.load(app);
        // Hier gescannt, gehört aber woanders hin: gleich den Beleg öffnen
        const code = this.search.value.trim();
        if (!this.rows.length && /^\d{7}$/.test(code)) { await scan(app, code); return; }
        if (this.rows.length !== 1) return;
      }
      if (this.row) { if (this.o.open) await this.o.open(this.row, app); else app.close(this, this.row); }
      return;
    }
    if (this.o.searchable !== false) this.search.key(k);
  }
}
export async function openList<T>(app: App, o: ListOptions<T>): Promise<T | undefined> {
  const view = new ListView(o), result = app.open(view);
  await view.load(app);
  return result;
}
