import { quiet, type App, type FunctionKey, type View } from "./app.ts";
import type { Paper } from "./forms.ts";
import type { Key } from "./keys.ts";
import { openFlow } from "./modules/flow.ts";
import { printOut, type Original, type Printable } from "./output.ts";
import { chars, fit, S, wrap, type Screen, type Style } from "./screen.ts";

export type Fact = [label: string, value: string, tone?: Style] | null;
interface Panel { title: string; facts: Fact[]; /** Angaben, die selten gebraucht werden: Sie stehen im letzten Reiter */ minor?: string[] }
/** Bausteine einer Akte: Angaben in zwei Spalten, Felder nebeneinander, Text, Tabelle */
export type Block =
  | { panels: Panel[] }
  | { /** Summen rechts unter einer Tabelle */ sum: [label: string, value: string, tone?: Style][] }
  | { head: string; /** Name des Reiters, wenn die Tabelle darunter einen eigenen bekommt */ tab?: string }
  | { facts: Fact[]; columns?: 1 | 2 }
  | { text: string; tone?: Style }
  | { table: { title: string; width: number; grow?: boolean; right?: boolean }[]; rows: string[][]; empty?: string; /** Zeilen lassen sich wählen und öffnen */ open?: (index: number, app: App) => unknown };
export interface Tab { name: string; blocks: Block[] }
export interface RecordAction { key: string; label: string; run: (view: RecordView, app: App) => unknown }
export interface RecordData { title: string; status?: { text: string; tone?: Style }; tabs: Tab[]; actions: RecordAction[];
  /** Seltenere Schritte hinter F9 */
  more?: { label: string; hint?: string; run: (view: RecordView, app: App) => unknown }[];
  /** Eigene Formulare für F12; ohne sie druckt die Akte sich selbst */
  forms?: Printable[]; originals?: Original[];
  /** Belegart und Kennung für den Belegfluss, Taste B */
  flow?: [type: string, id: string] }
/** „Vertrag 9000005“: Die Nummer wird Strichcode und steht für sich. Wissen und Änderungen kennt der Scanner nicht */
const numbered = (title: string) => { const m = /^(Wissen|Änderung) /.test(title) ? null : /^(\D*\S)\s+(\d{4,}[A-Za-z0-9/-]*)$/.exec(title); return m ? { title: m[1]!, number: m[2]! } : { title }; };
/** Die Akte als Ausdruck: alle Reiter untereinander */
export const overview = (d: RecordData): Paper => ({ ...numbered(d.title), refs: d.status ? [["Status", d.status.text]] : [], blocks: d.tabs.flatMap((t) => [...(d.tabs.length > 1 && !(t.blocks[0] && "head" in t.blocks[0]) ? [{ head: t.name }] : []), ...t.blocks.flatMap((b): Paper["blocks"] => ("panels" in b ? b.panels.flatMap((x) => [{ head: x.title }, { facts: x.facts.filter(filled).map((f): [string, string] => [f[0], f[1]]) }]) : "sum" in b ? b.sum.map(([label, value]) => ({ text: `${label}: ${value}` })) : [printed(b)]))]) });
const printed = (b: Exclude<Block, { panels: unknown } | { sum: unknown }>): Paper["blocks"][number] => ("facts" in b ? { facts: b.facts.filter((f) => f !== null).map((f): [string, string] => [f[0], f[1]]) } : "table" in b ? { table: b.table.map((c) => ({ ...c, title: c.title })), rows: b.rows.map((cells) => ({ cells })), ...(b.empty ? { empty: b.empty } : {}) } : "head" in b ? { head: b.head } : { text: b.text });

/** Hinweis unter dem Kopf einer Maske; ohne Text entfällt er */
export const upNext = (text: string | false | null | undefined): Block[] => (text ? [{ text: "" }, { text: `Nächster Schritt: ${text}`, tone: S.strong }] : []);
/** Freitexte mit Überschrift; leere entfallen */
export const notes = (...list: [head: string, text: unknown, tone?: Style][]): Block[] => list.flatMap(([head, text, tone]) => (text ? [{ head }, { text: String(text), ...(tone ? { tone } : {}) }] : []));

/** Der Ausdruck lässt leere Angaben weg; auf der Maske behält jedes Feld seinen Platz */
const filled = (f: Fact): f is NonNullable<Fact> => f !== null && f[1] !== "";
/** „Telefon.....: 089 123“ wie auf einer alten ERP-Maske */
const led = (label: string, width: number) => `${fit(label, Math.min(chars(label).length, width)).padEnd(width, ".")}: `;
const LABEL = 14;
/** Feste Maske wie im ERP der 80er: ohne Rahmen, ausgerichtet in zwei Spalten, jedes Feld immer am selben Platz */
function panels(all: { title: string; facts: Fact[] }[], inner: number, dense: boolean): Drawn[] {
  const list = all.map((p) => ({ title: p.title.toUpperCase(), facts: p.facts.filter((f) => f !== null) })).filter((p) => p.facts.length), per = inner >= (dense ? 72 : 84) ? 2 : 1, wide = Math.floor(inner / per), out: Drawn[] = [];
  for (let i = 0; i < list.length; i += per) {
    const row = list.slice(i, i + per);
    if (i) out.push({ cells: [] });
    out.push({ cells: row.map((p, n) => ({ x: 2 + n * wide, text: p.title, style: S.head })) });
    for (let k = 0; k < Math.max(...row.map((p) => p.facts.length)); k++) out.push({ cells: row.flatMap((p, n) => { const f = p.facts[k], x = 2 + n * wide; return f ? [{ x, text: led(f[0], LABEL), style: S.label }, { x: x + LABEL + 2, text: fit(f[1], wide - LABEL - 4), style: f[2] ?? S.text }] : []; }) });
  }
  return out;
}
/** Leere Felder weglassen, wenn die Maske sonst nicht auf den Schirm passt */
const tight = (blocks: Block[]): Block[] => blocks.map((b) => ("panels" in b ? { panels: b.panels.map((p) => ({ ...p, facts: p.facts.filter(filled) })) } : b));
const LAST = "Weiteres";
/** Eine Maske soll ohne Blättern auf den Schirm passen: Tabellen bekommen einen eigenen Reiter, seltene Angaben den letzten, der Gesamtbetrag bleibt vorn. */
export function arrange(d: RecordData): RecordData {
  const rest: Panel[] = [], tabs = d.tabs.flatMap((t): Tab[] => {
    if (!t.blocks.some((b) => "panels" in b)) return [t];
    const front: Block[] = [], lists: Block[] = []; let name = "", rows = 0, count = 0, sums: [string, string, Style?][] = [];
    for (let i = 0; i < t.blocks.length; i++) {
      const b = t.blocks[i]!, next = t.blocks[i + 1];
      if (!("head" in b && next && "table" in next)) { front.push(b); continue; }
      name ||= b.tab ?? b.head; rows ||= next.rows.length; count++;
      lists.push(b, next); i++;
      while (t.blocks[i + 1] && !("head" in t.blocks[i + 1]!)) { const x = t.blocks[++i]!; lists.push(x); if ("sum" in x) sums = x.sum.filter(([label]) => !t.blocks.some((y) => "panels" in y && y.panels.some((p) => p.facts.some((f) => f?.[0] === label)))); }
    }
    const blocks = front.map((b): Block => {
      if (!("panels" in b)) return b;
      const main = b.panels.map((p) => { const facts = p.facts.filter((f) => f !== null), less = facts.filter((f) => p.minor?.includes(f[0]) && f[1]); if (less.length) rest.push({ title: p.title, facts: less }); return { title: p.title, facts: facts.filter((f) => !p.minor?.includes(f[0])) }; });
      // Eine einzelne Summe gehört zur letzten Gruppe, sonst stehen Netto, Steuer und Gesamt für sich
      const size = Math.max(0, ...sums.map((x) => x[1].length));
      return { panels: sums.length === 1 ? main.map((p, n) => (n === main.length - 1 ? { ...p, facts: [...p.facts, sums[0]!] } : p)) : sums.length ? [...main, { title: "Summen", facts: sums.map(([label, value, tone]): Fact => [label, value.padStart(size), tone]) }] : main };
    });
    // Eine einzelne Tabelle braucht keine Überschrift, der Reiter nennt sie schon
    return [{ name: t.name, blocks }, ...(lists.length ? [{ name: rows && count === 1 ? `${name} (${rows})` : name, blocks: count > 1 ? lists : lists.slice(1) }] : [])];
  });
  return { ...d, tabs: rest.length ? [...tabs, { name: LAST, blocks: [{ panels: rest }] }] : tabs };
}
/** Beschriftung der Reiter; wird es eng, entfallen erst die Anzahlen, dann werden die übrigen Namen kürzer. Der offene bleibt lesbar. */
export function tabLine(names: string[], width: number, active: number): string[] {
  const fits = (list: string[]) => list.reduce((n, x) => n + chars(x).length + 5, 0) <= width;
  if (fits(names)) return names;
  const bare = names.map((n) => n.replace(/ \([^)]*\)$/, "")), cut = (max: number) => bare.map((n, i) => (i === active || (i < 2 && max > 5) || chars(n).length <= max ? n : `${chars(n).slice(0, max - 1).join("").trimEnd()}.`));
  let max = 24;
  while (max > 3 && !fits(cut(max))) max--;
  return cut(max);
}
export interface Drawn { cells: { x: number; text: string; style: Style }[]; pick?: () => unknown }
/** Bausteine einer Akte als Bildschirmzeilen; auch für die Vorschau neben einer Liste */
export function drawn(blocks: Block[], width: number, app: App, dense = false): Drawn[] {
  const out: Drawn[] = [], inner = width - 4;
  for (const b of blocks) {
    if ("facts" in b && !b.facts.some(Boolean)) continue;
    if ("panels" in b) out.push(...panels(b.panels, inner, dense));
    else if ("sum" in b) { out.push({ cells: [{ x: width - 35, text: "═".repeat(32), style: S.frame }] }); for (const [label, value, tone] of b.sum) out.push({ cells: [{ x: width - 35, text: led(label, 18), style: S.label }, { x: width - 15, text: fit(value, 12, "right"), style: tone ?? S.text }] }); }
    else if ("head" in b) { if (out.length) out.push({ cells: [] }); out.push({ cells: [{ x: 2, text: "─".repeat(inner), style: S.frame }, { x: 4, text: ` ${b.head.toUpperCase()} `, style: S.head }] }); }
    else if ("facts" in b) {
      const two = b.columns !== 1 && inner >= 74, half = two ? Math.floor(inner / 2) : inner, facts = b.facts.filter((f) => f !== null), label = Math.min(20, Math.max(8, ...facts.map((f) => chars(f[0]).length + 1))), per = two ? Math.ceil(facts.length / 2) : facts.length;
      for (let i = 0; i < per; i++) out.push({ cells: [facts[i], two ? facts[i + per] : undefined].flatMap((f, n) => (f ? [{ x: 2 + n * half, text: fit(f[0], label), style: S.label }, { x: 2 + n * half + label, text: fit(f[1] || "–", half - label - 1), style: f[2] ?? S.text }] : [])) });
    } else if ("text" in b) for (const text of wrap(b.text, inner)) out.push({ cells: [{ x: 2, text, style: b.tone ?? S.text }] });
    else {
      // In schmalen Fenstern weichen vorn die Zählspalten, damit die Bezeichnung lesbar bleibt
      let keep = b.table.map((_, n) => n);
      const taken = () => keep.reduce((n, c) => n + (b.table[c]!.grow ? 0 : b.table[c]!.width + 1), 0);
      while (keep.some((c) => b.table[c]!.grow) && inner - taken() < 20) { const out_ = keep.find((c, n) => !b.table[c]!.grow && n < keep.length - 1); if (out_ === undefined) break; keep = keep.filter((c) => c !== out_); }
      const table = keep.map((c) => b.table[c]!), weight = table.filter((c) => c.grow).reduce((n, c) => n + c.width, 0), space = inner - taken();
      const sizes = table.map((c) => (c.grow ? Math.max(10, Math.floor(space * c.width / weight) - 1) : c.width));
      const line = (texts: string[], style: Style): Drawn["cells"] => { let x = 2; return keep.map((c, i) => { const text = texts[c] ?? "", at = x; x += sizes[i]! + 1; return { x: at, text: fit(text, sizes[i]!, table[i]!.right ? "right" : "left"), style }; }).filter((c) => c.x < width - 2); };
      out.push({ cells: line(b.table.map((c) => c.title), S.head) });
      if (!b.rows.length) out.push({ cells: [{ x: 2, text: b.empty ?? "Keine Einträge.", style: S.dim }] });
      b.rows.forEach((r, i) => out.push({ cells: line(r, S.text), ...(b.open ? { pick: () => b.open!(i, app) } : {}) }));
    }
  }
  return out;
}
/** Akte mit Reitern (1 … 9) und Aktionen auf F-Tasten. Nach jeder Aktion wird neu geladen. */
export class RecordView implements View {
  title = ""; load: () => Promise<RecordData>; data: RecordData | null = null; tab = 0; from = 0; at = 0; done?: (r: unknown) => void;
  private rows: Drawn[] = []; private page = 10;
  constructor(load: () => Promise<RecordData>) { this.load = load; }
  async refresh(app: App) { const status = app.status; const d = await app.run(this.load); if (d) { this.data = d; this.title = d.title; this.tab = Math.min(this.tab, d.tabs.length - 1); if (status.text) app.say(status.text, status.tone); else app.draw(); } }
  keys(): FunctionKey[] { return [...[...(this.data?.actions ?? [])].sort((a, b) => order(a.key) - order(b.key)), ...(this.data?.more?.length ? [{ key: "f9", label: "Mehr" }] : []), ...(this.data?.flow ? [{ key: "b", label: "Belegfluss" }] : []), { key: "f5", label: "Neu laden", minor: true }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }]; }

  draw(s: Screen, app: App) {
    const height = s.height - 3;
    s.box(0, 1, s.width, height, S.frame, this.data?.title ?? "");
    if (!this.data) return;
    const st = this.data.status;
    if (st) s.put(s.width - chars(st.text).length - 5, 1, `[${st.text}]`, st.tone ?? S.strong);
    let x = 2;
    tabLine(this.data.tabs.map((t) => t.name), s.width - 4, this.tab).forEach((name, i) => { const text = ` ${i + 1} ${name} `; s.put(x, 2, text, i === this.tab ? S.select : S.dim); x += chars(text).length + 1; });
    s.rule(0, 3, s.width, S.frame);
    const blocks = this.data.tabs[this.tab]?.blocks ?? [];
    this.rows = drawn(blocks, s.width, app); this.page = height - 4;
    // Passt es nicht: erst leere Felder weglassen, dann Gruppen nebeneinander, zuletzt so viele Leerzeilen wie nötig
    for (const dense of [false, true]) if (this.rows.length > this.page) this.rows = drawn(tight(blocks), s.width, app, dense);
    for (let i = this.rows.length - 1; i >= 0 && this.rows.length > this.page; i--) if (!this.rows[i]!.cells.length) this.rows.splice(i, 1);
    const picks = this.rows.flatMap((r, i) => (r.pick ? [i] : []));
    this.at = Math.max(0, Math.min(this.at, picks.length - 1));
    const here = picks[this.at];
    if (here !== undefined && this.moved) { if (here < this.from) this.from = here; if (here >= this.from + this.page) this.from = here - this.page + 1; }
    this.from = Math.max(0, Math.min(this.from, this.rows.length - this.page));
    this.rows.slice(this.from, this.from + this.page).forEach((r, i) => {
      const focus = this.from + i === here;
      if (focus) s.fill(1, 4 + i, s.width - 2, 1, S.select);
      for (const c of r.cells) s.put(c.x, 4 + i, c.text, focus ? S.select : c.style);
    });
    if (this.rows.length > this.page) s.put(s.width - 1, 4 + Math.round((this.page - 1) * this.from / Math.max(1, this.rows.length - this.page)), "█", S.frame);
  }
  private moved = false;
  async key(k: Key, app: App) {
    const picks = this.rows.filter((r) => r.pick);
    this.moved = false;
    if (k.name === "esc") return app.close(this);
    const tabs = this.data?.tabs.length ?? 1, show = (n: number) => { this.tab = (n + tabs) % tabs; this.from = 0; this.at = 0; };
    if (/^[1-9]$/.test(k.name) && Number(k.name) <= tabs) return show(Number(k.name) - 1);
    if (k.name === "right" || k.name === "tab") return show(this.tab + 1);
    if (k.name === "left" || k.name === "shift-tab") return show(this.tab - 1);
    if (k.name === "down" || k.name === "up") { const d = k.name === "down" ? 1 : -1; if (picks.length && this.at + d >= 0 && this.at + d < picks.length) { this.at += d; this.moved = true; } else this.from += d; return; }
    if (k.name === "pagedown") { this.from += this.page; return; }
    if (k.name === "pageup") { this.from -= this.page; return; }
    if (k.name === "f5") return this.refresh(app);
    if (k.name === "b" && this.data?.flow) return openFlow(app, ...this.data.flow);
    if (k.name === "f12" && this.data) { const d = this.data; return printOut(app, d.forms?.length ? d.forms : [{ name: d.title, paper: () => overview(d) }], d.originals); }
    if (k.name === "f9" && this.data?.more?.length) { const m = await app.choose("Mehr", this.data.more.map((x) => ({ label: x.label, hint: x.hint ?? "", value: x }))); if (m) await m.run(this, app); return; }
    if (k.name === "enter") { if (picks.length) await picks[this.at]?.pick?.(); else if (this.tab === 0 && tabs > 1) show(1); return; }
    const action = this.data?.actions.find((a) => a.key === k.name);
    if (action) { await action.run(this, app); }
  }
}
/** Funktionstasten nach Nummer, dann die Buchstaben */
const order = (key: string) => Number(/^f(\d+)$/.exec(key)?.[1] ?? 99);
/** Zuletzt geöffnete Akten je Anmeldung */
const recent = new WeakMap<object, { title: string; again: () => Promise<void> }[]>();
export const recents = (app: App) => recent.get(app.api) ?? [];
export async function openRecord(app: App, read: (view: RecordView) => Promise<RecordData>): Promise<void> {
  const load = async (view: RecordView) => arrange(await read(view));
  const peek = quiet.getStore();
  if (peek) { peek.data = await load(new RecordView(() => load(view))); return; }
  const view: RecordView = new RecordView(() => load(view)), closed = app.open(view), greeting = app.greeting;
  app.greeting = "";
  await view.refresh(app);
  if (view.data && greeting) app.say(greeting, "good");
  if (!view.data) { const status = app.status; app.close(view); app.say(status.text, status.tone); return; }
  recent.set(app.api, [{ title: view.data.title, again: () => openRecord(app, load) }, ...recents(app).filter((r) => r.title !== view.data!.title)].slice(0, 20));
  await closed;
}
