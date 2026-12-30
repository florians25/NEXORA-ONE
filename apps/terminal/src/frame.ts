import { wrap } from "./screen.ts";

// Der Rahmen um Positionen und Summen, überall derselbe und nur aus Zeichen, die jeder Nadeldrucker kennt: = außen und unter dem Kopf,
// - zwischen den Positionen, | zwischen den Spalten. Alle Linien gehen über die ganze Breite, der Text beginnt und endet bündig mit ihnen.

export interface PaperColumn { title: string; width: number; grow?: boolean; right?: boolean }
export interface PaperRow { cells: string[]; /** steht unter der Bezeichnung */ more?: string; /** Betrag der Zeile für den Übertrag */ amount?: string; /** Strichcode unter der Bezeichnung; der erste, der in die Zelle passt */ code?: string | string[] }

/** Zahlen stehen mit dem Komma untereinander, eine Einheit dahinter linksbündig */
function align(cells: string[]): string[] {
  const parts = cells.map((c) => /^(\(?[-+]?\d[\d.]*)(,\d+)?(\D.*)?$/.exec(c)), most = (n: number) => Math.max(0, ...parts.map((p) => p?.[n]?.length ?? 0)), a = most(1), b = most(2), c = most(3);
  return cells.map((t, i) => { const p = parts[i]; return p ? `${p[1]!.padStart(a)}${(p[2] ?? "").padEnd(b)}${(p[3] ?? "").padEnd(c)}` : t; });
}
const SPLIT = " | ";
export interface Grid { /** erste Spalte jeder Zelle */ at: number[]; main: number; heavy: string; light: string; row(cells: string[]): string; cells: string[][]; widths: number[] }
/** Spaltenbreiten aus dem Inhalt; die Bezeichnung bekommt den Rest. `wide` sind Beträge, die zusätzlich in die letzte Spalte passen müssen. */
export function grid(columns: PaperColumn[], rows: string[][], width: number, wide: string[] = []): Grid {
  const last = columns.length - 1, body = rows.map((r) => [...r]);
  columns.forEach((c, i) => { if (c.right) align(body.map((r) => r[i] ?? "")).forEach((t, n) => { body[n]![i] = t; }); });
  const longest = (i: number) => Math.max(columns[i]!.title.length, ...body.map((r) => r[i]?.length ?? 0), ...(i === last ? wide.map((t) => t.length) : []));
  // Zahlen brechen nie um; andere Spalten höchstens so breit wie vorgesehen, darüber hinaus wird umbrochen
  const widths = columns.map((c, i) => (c.grow ? 0 : c.right ? longest(i) : Math.min(longest(i), Math.max(c.width, c.title.length)))), growing = columns.flatMap((c, i) => (c.grow ? [i] : [])), weight = growing.reduce((n, i) => n + columns[i]!.width, 0);
  const free = width - (columns.length - 1) * SPLIT.length - widths.reduce((a, b) => a + b, 0);
  let rest = free;
  growing.forEach((i, n) => { const w = n === growing.length - 1 ? rest : Math.floor((free * columns[i]!.width) / weight); widths[i] = Math.max(6, w); rest -= widths[i]!; });
  if (!growing.length) widths[last]! += Math.max(0, free);
  const at: number[] = []; let x = 0; for (const w of widths) { at.push(x); x += w + SPLIT.length; }
  const row = (cells: string[]) => widths.map((w, i) => (columns[i]!.right ? (cells[i] ?? "").slice(0, w).padStart(w) : (cells[i] ?? "").slice(0, w).padEnd(w))).join(SPLIT);
  return { at, widths, main: growing[0] ?? 0, cells: body, row, heavy: "=".repeat(width), light: "-".repeat(width) };
}
/** Zeilen einer Position: lange Texte brechen in ihrer Zelle um */
export function cellLines(g: Grid, columns: PaperColumn[], cells: string[], more = ""): string[] {
  const parts = cells.map((t, i) => (columns[i]!.right ? [t] : wrap(t, g.widths[i]!)));
  if (more) parts[g.main]!.push(...wrap(more, g.widths[g.main]! - 2).map((t) => `  ${t}`));
  return Array.from({ length: Math.max(...parts.map((p) => p.length)) }, (_, n) => g.row(parts.map((p) => p[n] ?? "")));
}
export interface Sum { label: string; value: string; strong?: boolean; /** mit einer Linie davor */ parted?: boolean }
/** Summenblock rechts: Die Beträge stehen unter der letzten Spalte, die Bezeichnungen beginnen mit einer Spalte der Tabelle */
export function sumLines(sums: Sum[], width: number, at?: number[]): { text: string; strong?: boolean | undefined }[] {
  const value = Math.max(...sums.map((s) => s.value.length)), label = Math.max(...sums.map((s) => s.label.length)) + 2, left = Math.min(at?.findLast((c) => width - c >= label + value) ?? width, width - Math.max(label + value, 40)), pad = " ".repeat(left), rule = (ch: string) => ({ text: pad + ch.repeat(width - left) });
  return sums.flatMap((s, i) => { const row = { text: `${pad}${s.label.padEnd(width - left - value)}${s.value.padStart(value)}`, strong: s.strong }; return s.strong ? [...(i ? [rule("=")] : []), row, rule("=")] : [...(s.parted ? [rule("-")] : []), row]; });
}
