import { add } from "@nexora/domain";
import { ServerError } from "./api.ts";
import { explain, Line, quiet, type App, type FunctionKey, type View } from "./app.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { money } from "./format.ts";
import { WIDTH, type Paper } from "./forms.ts";
import type { Key } from "./keys.ts";
import { scan } from "./modules/scan.ts";
import { printMany, printOut } from "./output.ts";
import { drawn, overview, type RecordData } from "./record.ts";
import { chars, fit, S, type Screen, type Style } from "./screen.ts";

export interface Column<T> { title: string; width: number; /** nimmt den übrigen Platz */ grow?: boolean; right?: boolean; get: (row: T) => string; /** entfällt zuerst, wenn der Platz nicht reicht */ minor?: boolean; /** in der Summenzeile; Beträge in EUR stehen dort von selbst */ sum?: boolean; tone?: (row: T) => Style | undefined }
export interface Action<T> { key: string; label: string; /** ohne markierte Zeile möglich */ free?: boolean; run: (row: T, view: ListView<T>, app: App) => unknown }
/** Sammelaktion für die markierten Zeilen */
export interface Batch<T> { label: string; run: (rows: T[], view: ListView<T>, app: App) => unknown }
export interface ListOptions<T> {
  title: string; columns: Column<T>[]; load: (q: string, skip: number, filter: string) => Promise<{ rows: T[]; count: number }>;
  open?: (row: T, app: App) => unknown; /** Leertaste markiert auch ohne Öffnen */ mark?: boolean; actions?: Action<T>[]; batch?: Batch<T>[]; filters?: { id: string; name: string }[]; filter?: string; search?: string; empty?: string; searchable?: boolean; /** ersetzt den einfachen Ausdruck der Spalten */ paper?: (rows: T[], subtitle: string) => Paper;
}
/** Liste: tippen sucht, Enter öffnet, F-Tasten handeln */
export class ListView<T> implements View<T> {
  title: string; o: ListOptions<T>; rows: T[] = []; count = 0; at = 0; from = 0; filter: string; search: Line; page = 10; done?: (r: T | undefined) => void; loaded = false;
  marks = new Set<string>(); private sorted: { column: number; down: boolean } | null = null;
  private asked = ""; private side: boolean; private peeked = new Map<string, RecordData | null>(); private timer: NodeJS.Timeout | null = null;
  constructor(o: ListOptions<T>) { this.title = o.title; this.o = o; this.filter = o.filter ?? o.filters?.[0]?.id ?? ""; this.search = new Line(o.search ?? ""); this.asked = this.search.value; this.side = loadConfig().preview ?? true; }
  private id(row: T): string { const r = row as { ID?: unknown; id?: unknown }; return String(r.ID ?? r.id ?? this.rows.indexOf(row)); }
  /** Markierte Zeilen, sonst die aktuelle */
  get chosen(): T[] { const m = this.rows.filter((r) => this.marks.has(this.id(r))); return m.length ? m : this.row ? [this.row] : []; }
  get row(): T | undefined { return this.rows[this.at]; }
  async load(app: App, keep = false) {
    const said = app.status, r = await app.run(() => this.o.load(this.search.value.trim(), 0, this.filter));
    if (!r) return;
    // Die Meldung der Aktion, nach der neu geladen wird, bleibt stehen
    if (keep) app.status = said;
    this.rows = r.rows; this.count = r.count; this.loaded = true; this.asked = this.search.value; this.peeked.clear();
    if (this.sorted) await this.arrange(app);
    const known = new Set(this.rows.map((x) => this.id(x))); for (const m of this.marks) if (!known.has(m)) this.marks.delete(m);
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
  /** Alles laden und nach der Spalte ordnen. Der Server blättert in seiner eigenen Reihenfolge, deshalb geht das nur vollständig. */
  private async arrange(app: App): Promise<boolean> {
    const by = this.sorted, c = by && this.o.columns[by.column];
    if (!c) return true;
    if (this.count > 3000) { app.say(`${this.count} Einträge sind zu viele zum Sortieren. Bitte erst suchen oder filtern (F9).`, "bad"); this.sorted = null; return false; }
    while (this.rows.length < this.count) { const r = await app.run(() => this.o.load(this.asked.trim(), this.rows.length, this.filter)); if (!r?.rows.length) { this.count = this.rows.length; break; } this.rows.push(...r.rows); }
    const turn = by.down ? -1 : 1, keyed = this.rows.map((row) => ({ row, k: rank(c.get(row)) }));
    // Leere Felder stehen immer hinten
    keyed.sort((x, y) => (x.k === "" || y.k === "" ? Number(x.k === "") - Number(y.k === "") : turn * (typeof x.k === "number" && typeof y.k === "number" ? x.k - y.k : String(x.k).localeCompare(String(y.k), "de"))));
    this.rows = keyed.map((x) => x.row);
    return true;
  }
  private async sort(app: App) {
    const now = this.sorted, column = await app.choose("Sortieren nach", [...this.o.columns.map((c, i) => ({ label: c.title, hint: now?.column === i ? (now.down ? "absteigend" : "aufsteigend") : "", value: i })), ...(now ? [{ label: "Übliche Reihenfolge", key: "0", value: -1 }] : [])], "Noch einmal dieselbe Spalte dreht um.");
    if (column === undefined) return;
    if (column < 0) { this.sorted = null; return this.load(app); }
    this.sorted = { column, down: now?.column === column && !now.down };
    if (await this.arrange(app)) this.at = 0;
  }
  private async together(app: App) {
    const rows = this.chosen, list = [...(this.o.batch ?? []), ...(this.o.open ? [{ label: "Formulare drucken", run: () => this.papers(app, rows) }] : [])];
    if (!rows.length) return app.say("Erst Zeilen mit der Leertaste markieren.", "bad");
    const what = await app.choose(rows.length === 1 ? "1 Eintrag" : `${rows.length} Einträge`, list.map((b) => ({ label: b.label, value: b })));
    if (what) await what.run(rows, this, app);
  }
  /** Das Formular jeder Akte, wie F12 in der Akte es druckt */
  private async papers(app: App, rows: T[]) {
    const data = await app.run(async () => { const out: RecordData[] = []; for (const r of rows) { const d = await this.read(r, app); if (d) out.push(d); } return out; });
    if (!data?.length) return;
    const names = [...new Set(data.flatMap((d) => (d.forms ?? []).map((f) => f.name)))].filter((n) => data.every((d) => d.forms?.some((f) => f.name === n)));
    const name = names.length > 1 ? await app.choose("Was drucken?", names.map((n) => ({ label: n, value: n }))) : names[0] ?? "";
    if (name !== undefined) await printMany(app, name || this.title, () => Promise.all(data.map(async (d) => (name ? d.forms!.find((f) => f.name === name)!.paper() : d.forms?.[0]?.paper() ?? overview(d)))));
  }
  private async read(row: T, app: App): Promise<RecordData | null> { const slot: { data?: unknown } = {}; await quiet.run(slot, async () => { await this.o.open?.(row, app); }); return (slot.data as RecordData | undefined) ?? null; }
  /** Vorschau erst holen, wenn die Marke ruht: Blättern soll den Server nicht beschäftigen */
  private peek(app: App) {
    const row = this.row;
    if (!row || !this.o.open || app.top !== (this as unknown)) return;
    const id = this.id(row);
    if (this.timer) clearTimeout(this.timer);
    if (this.peeked.has(id)) return;
    this.timer = setTimeout(() => { this.timer = null; if (app.top !== (this as unknown)) return; void this.read(row, app).catch(() => null).then((d) => { this.peeked.set(id, d); if (app.top === (this as unknown)) app.draw(); }); }, 120);
    this.timer.unref();
  }
  idle() { return !this.search.value; }
  keys(): FunctionKey[] {
    return [{ key: "enter", label: this.o.open ? "Öffnen" : "Wählen" }, ...(this.o.actions ?? []), ...(this.o.open ? [{ key: "f4", label: this.marks.size ? `Mit ${this.marks.size}` : "Sammeln" }] : []), { key: "f7", label: "Sortieren" }, ...(this.o.filters ? [{ key: "f9", label: "Filter" }] : []), { key: "f5", label: "Neu laden", minor: true }, { key: "f12", label: "Drucken" }, ...(this.o.open || this.o.mark ? [{ key: "leer", label: "Markieren", minor: !this.o.mark }] : []), ...(this.o.open ? [{ key: "tab", label: "Vorschau", minor: true }] : []), { key: "esc", label: "Zurück" }];
  }
  /** Summe der Markierten, sonst aller geladenen Zeilen, aus den angezeigten Beträgen */
  private sum(c: Column<T>, rows: T[]): string { return money(rows.reduce((n, r) => { const v = c.get(r).replace(/\./g, "").replace(",", "."); return /^-?\d+(\.\d+)?$/.test(v) ? add(n, v) : n; }, "0.00")); }
  draw(s: Screen, app: App) {
    const full = s.width, split = this.side && this.o.open !== undefined && full >= 120, width = split ? Math.min(Math.floor(full * 0.6), full - 52) : full;
    const height = s.height - 3, inner = width - 4, fixed = this.o.columns.filter((c) => !c.grow).reduce((n, c) => n + c.width + 1, 0), growing = this.o.columns.filter((c) => c.grow), room = Math.max(0, inner - fixed), weight = growing.reduce((n, c) => n + c.width, 0);
    // Auf schmalen Bildschirmen fallen Spalten weg, Beträge zuletzt, statt alles zu quetschen
    const shown = this.o.columns.map((c, i) => ({ ...c, i, size: c.grow ? Math.max(14, Math.floor(room * c.width / weight) - 1) : c.width })), cash = (c: Column<T>) => c.right && c.title.endsWith("EUR"), used = () => shown.reduce((n, c) => n + c.size + 1, 0);
    while (shown.length > 2 && used() > inner + 1) { const minor = shown.findLastIndex((c) => c.minor), plain = shown.findLastIndex((c, i) => i > 0 && !c.grow && !cash(c)); shown.splice(minor >= 0 ? minor : plain > 0 ? plain : shown.length - 1, 1); }
    const columns = shown, left = inner + 1 - used();
    // Was die weggefallenen Spalten übrig lassen, bekommen die wachsenden
    const wide = columns.filter((c) => c.grow); if (left > 0 && wide.length) wide.forEach((c, i) => { c.size += Math.floor(left / wide.length) + (i < left % wide.length ? 1 : 0); });
    s.box(0, 1, width, height, S.frame, this.title);
    const filter = this.o.filters?.find((f) => f.id === this.filter);
    if (filter) s.put(width - chars(filter.name).length - 5, 1, ` ${filter.name} `, S.strong);
    if (this.o.searchable !== false) { s.put(2, 2, "Suche:", S.label); this.search.draw(s, 9, 2, Math.min(40, inner - 30), S.field, true); }
    const total = `${this.marks.size ? `${this.marks.size} markiert, ` : ""}${this.rows.length ? this.at + 1 : 0} von ${this.count}`;
    s.put(width - total.length - 2, 2, total, this.marks.size ? S.strong : S.dim);
    s.rule(0, 3, width, S.frame);
    let x = 2;
    for (const c of columns) { s.put(x, 4, fit(`${c.title}${this.sorted?.column === c.i ? (this.sorted.down ? " ▼" : " ▲") : ""}`, c.size, c.right ? "right" : "left"), S.head); x += c.size + 1; }
    const summed = columns.filter((c) => c.sum || (c.right && c.title.endsWith("EUR"))), foot = summed.length && this.rows.length ? 2 : 0;
    this.page = height - 5 - foot;
    if (this.at < this.from) this.from = this.at;
    if (this.at >= this.from + this.page) this.from = this.at - this.page + 1;
    this.from = Math.max(0, Math.min(this.from, Math.max(0, this.rows.length - this.page)));
    this.rows.slice(this.from, this.from + this.page).forEach((row, i) => {
      const y = 5 + i, focus = this.from + i === this.at, mark = this.marks.has(this.id(row));
      if (focus) s.fill(1, y, width - 2, 1, S.select);
      if (mark) s.put(1, y, "►", focus ? S.select : S.strong);
      let cx = 2;
      for (const c of columns) { s.put(cx, y, fit(c.get(row), c.size, c.right ? "right" : "left"), focus ? S.select : mark ? S.strong : c.tone?.(row) ?? S.text); cx += c.size + 1; }
    });
    const end = height - foot;
    // Senkrechte Linien zwischen den Spalten wie im Kontenblatt
    let vx = 1;
    if (foot) s.rule(0, end, width, S.frame);
    for (const c of columns.slice(0, -1)) { vx += c.size + 1; s.put(vx, 3, "┬", S.frame); for (let y = 4; y < end; y++) s.put(vx, y, "│", y === 5 + this.at - this.from && this.rows.length ? S.select : S.frame); s.put(vx, end, foot ? "┴" : "╧", S.frame); }
    if (foot) {
      const marked = this.rows.filter((r) => this.marks.has(this.id(r))), rows = marked.length ? marked : this.rows, name = marked.length ? `Summe der ${marked.length} Markierten` : rows.length < this.count ? `Summe der ersten ${rows.length}` : "Summe";
      s.put(2, end + 1, name, S.label); let cx = 2;
      for (const c of columns) { if (summed.includes(c)) s.put(cx, end + 1, fit(this.sum(c, rows), c.size, "right"), S.strong); cx += c.size + 1; }
    }
    if (this.loaded && !this.rows.length) s.put(2, 6, fit(this.o.empty ?? "Nichts gefunden.", inner), S.dim);
    // Rollbalken im Rahmen
    if (this.count > this.page) s.put(width - 1, 5 + Math.round((this.page - 1) * this.at / Math.max(1, this.count - 1)), "█", S.frame);
    if (split) this.preview(s, app, width, full - width, height);
  }
  private preview(s: Screen, app: App, x: number, width: number, height: number) {
    const row = this.row, d = row && this.peeked.get(this.id(row));
    s.box(x, 1, width, height, S.frame, d ? d.title : "Vorschau");
    if (!row) return;
    if (d === undefined) { s.put(x + 2, 3, "…", S.dim); return this.peek(app); }
    if (!d) { s.put(x + 2, 3, fit("Keine Vorschau. Enter öffnet.", width - 4), S.dim); return; }
    if (d.status) s.put(x + width - chars(d.status.text).length - 5, 1, `[${d.status.text}]`, d.status.tone ?? S.strong);
    const lines = d.tabs.slice(0, 2).flatMap((t, i) => drawn([...(i && !("head" in (t.blocks.filter((b) => !("facts" in b) || b.facts.length)[0] ?? {})) ? [{ head: t.name }] : []), ...t.blocks], width, app)), room = height - 2;
    lines.slice(0, room).forEach((l, i) => { for (const c of l.cells) s.put(x + c.x, 2 + i, c.text, c.style); });
    if (lines.length > room) s.put(x + width - 14, height, " Enter: mehr ", S.dim);
  }
  /** Druckt die ganze Liste, nicht nur was schon geladen ist */
  private print(app: App) {
    return printOut(app, [{ name: this.title, paper: async () => {
      const rows = [...this.rows];
      while (rows.length < this.count && rows.length < 5000) { const r = await this.o.load(this.asked.trim(), rows.length, this.filter); if (!r.rows.length) break; rows.push(...r.rows); this.count = r.count; }
      const subtitle = [this.o.filters?.find((f) => f.id === this.filter)?.name, this.asked.trim() && `Suche: ${this.asked.trim()}`].filter(Boolean).join(", ");
      if (this.o.paper) return this.o.paper(rows, subtitle);
      const cols = this.o.columns, short = (n: number) => Math.min(n, 18);
      // Was nicht aufs Blatt passt, entfällt von hinten
      let left = WIDTH - 1; const fit = cols.map((c, i) => ({ c, i })).filter(({ c }) => { const w = (c.grow ? 14 : short(c.width)) + 1; if (left < w) return false; left -= w; return true; });
      return { title: this.title, refs: [["Auswahl", subtitle || "Alle"], ["Einträge", String(rows.length)]], blocks: [{ table: fit.map(({ c }) => ({ title: c.title, width: short(c.width), ...(c.grow ? { grow: true } : {}), ...(c.right ? { right: true } : {}) })), rows: rows.map((r) => ({ cells: fit.map(({ c }) => c.get(r)) })) }] };
    } }]);
  }
  async key(k: Key, app: App) {
    const move = async (to: number) => { this.at = Math.max(0, Math.min(this.rows.length - 1, to)); await this.more(app); };
    if (k.name === "esc") { if (this.marks.size) { this.marks.clear(); return; } if (this.search.value) { this.search.set(""); return this.load(app); } return app.close(this); }
    if (k.name === "down") return move(this.at + 1);
    if (k.name === "up") return move(this.at - 1);
    if (k.name === "pagedown") return move(this.at + this.page);
    if (k.name === "pageup") return move(this.at - this.page);
    if (k.ctrl && k.name === "home") return move(0);
    if (k.name === "f5") return this.load(app, true);
    if (k.name === "f12") return this.print(app);
    if (k.name === "f7") return this.sort(app);
    if (k.name === "f4" && this.o.open) return this.together(app);
    if (k.name === "tab" && this.o.open) {
      if (app.screen.width < 120) return app.say("Die Vorschau braucht ein Fenster ab 120 Zeichen Breite.");
      this.side = !this.side; saveConfig({ preview: this.side }); return;
    }
    if (k.name === " " && !this.search.value && this.row && (this.o.open || this.o.mark)) { const id = this.id(this.row); if (!this.marks.delete(id)) this.marks.add(id); return move(this.at + 1); }
    if (k.name === "a" && k.ctrl && (this.o.open || this.o.mark)) { if (this.marks.size) this.marks.clear(); else for (const r of this.rows) this.marks.add(this.id(r)); return; }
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
/** Wert einer Zelle zum Ordnen: Tag, Zahl oder Text */
function rank(text: string): number | string {
  const t = text.trim(), d = /^(\d{2})\.(\d{2})\.(\d{2,4})?(?:,? (\d{2}):(\d{2}))?/.exec(t);
  if (d) return Number(`${d[3] ? d[3].padStart(4, "20") : "0000"}${d[2]}${d[1]}${d[4] ?? "00"}${d[5] ?? "00"}`);
  const n = t.replace(/ ?(%|Std\.?|EUR)$/, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
  return t && /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : t;
}
/** Eine Änderung nacheinander an mehreren Einträgen. Der Server entscheidet je Eintrag; was er ablehnt, wird genannt. */
export async function each<T>(app: App, rows: T[], name: (row: T) => string, work: (row: T) => Promise<unknown>, done: string): Promise<void> {
  const failed: string[] = [];
  await app.run(async () => { for (const r of rows) try { await work(r); } catch (e) { if (e instanceof ServerError && e.status === 401) throw e; failed.push(`${name(r)}: ${e instanceof ServerError ? explain(e) : "unbekannter Fehler"}`); } });
  if (failed.length) await app.message(`${rows.length - failed.length} von ${rows.length} erledigt`, failed.join("\n")); else app.say(`${rows.length} × ${done}`, "good");
}
/** Gemeinsamer nächster Status mehrerer Vorgänge: nur was der Server bei jedem anbietet und was keine weiteren Angaben braucht */
export async function together<T>(app: App, rows: T[], o: { path: (row: T) => string; name: (row: T) => string; word: (status: string) => string; ask: string[] }): Promise<boolean> {
  const next = await app.run(() => Promise.all(rows.map((r) => app.api.get<{ etag: string; value: string[] }>(`${o.path(r)}/transitions`))));
  if (!next) return false;
  const all = next[0]!.value.filter((s) => !o.ask.includes(s) && next.every((n) => n.value.includes(s)));
  if (!all.length) { app.say("Einen gemeinsamen nächsten Status ohne weitere Angaben gibt es nicht. Bitte einzeln öffnen.", "bad"); return false; }
  const to = await app.choose("Neuer Status", all.map((s) => ({ label: o.word(s), value: s })));
  if (!to) return false;
  await each(app, rows, o.name, (r) => app.api.call("POST", `${o.path(r)}/status`, { status: to }, { "if-match": next[rows.indexOf(r)]!.etag }), o.word(to));
  return true;
}
export async function openList<T>(app: App, o: ListOptions<T>): Promise<T | undefined> {
  const view = new ListView(o), result = app.open(view);
  await view.load(app);
  return result;
}
