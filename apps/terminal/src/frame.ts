import { wrap } from "./screen.ts";

// Positionsblock und Summen, überall derselbe und nur aus Zeichen, die jeder Nadeldrucker kennt. Fünf Fassungen stehen zur Wahl:
// a) offen: keine senkrechten Striche, === um den Kopf
// b) Kasten: ringsum geschlossen, die Summen hängen im selben Kasten
// e) Formular: Vorgabe; === über dem Kopf und am Ende, Positionen mit Zusatztext beginnen fett, der Endbetrag steht zwischen zwei ganzen Linien
// d) Nadeldrucker: nur Strichlinien um den Kopf, Summen direkt unter der letzten Spalte mit kurzen Linien
// c) Liste: eine Zeile je Position, nur der Betrag ist abgesetzt, Summen mit Punkten geführt
export type FrameKind = "a" | "b" | "c" | "d" | "e";
export const FRAMES: { id: FrameKind; name: string }[] = [{ id: "e", name: "Formular 1992" }, { id: "d", name: "Nadeldrucker 1990" }, { id: "a", name: "Klassisch offen" }, { id: "b", name: "Geschlossener Kasten" }, { id: "c", name: "Kompakte Liste" }];

export interface PaperColumn { title: string; /** Einheit zur Menge davor */ unit?: boolean; width: number; grow?: boolean; right?: boolean }
export interface PaperRow { cells: string[]; /** steht unter der Bezeichnung */ more?: string; /** Betrag der Zeile für den Übertrag */ amount?: string; /** Strichcode unter der Bezeichnung; der erste, der in die Zelle passt */ code?: string | string[] }

export interface Grid { kind: FrameKind; /** erste Stelle jeder Zelle */ at: number[]; main: number; widths: number[]; head: string; row(cells: string[]): string; blank: string;
  /** Linien über dem Kopf, darunter und am Ende */ top: string; under: string; end: string;
  /** Ende, wenn die Summen direkt anschließen */ into: string;
  /** Trennung zweier Positionen, für alle Fassungen nur hier festgelegt */ between: string; /** Um den Übertrag */ carry: string }
/** Spaltenbreiten aus dem Inhalt; die Bezeichnung bekommt den Rest. `wide` sind Beträge, die zusätzlich in die letzte Spalte passen müssen. */
export function grid(columns: PaperColumn[], rows: string[][], width: number, wide: string[] = [], kind: FrameKind = "e"): Grid {
  // Im Kasten rückt die Einheit in die Mengenspalte, sonst bliebe für die Bezeichnung zu wenig
  const last = columns.length - 1, box = kind === "b", pair = (i: number) => box && columns[i + 1]?.unit === true, lead = box ? "| " : "", tail = box ? " |" : "", gap = columns.map((_, i) => (i === last ? "" : pair(i) ? " " : box || (kind === "c" && i === last - 1) ? " | " : (kind === "d" || kind === "e") && i === last - 1 ? "    " : "  "));
  const longest = (i: number) => Math.max(pair(i) || (box && columns[i]!.unit) ? 1 : columns[i]!.title.length, ...rows.map((r) => r[i]?.length ?? 0), ...(i === last ? wide.map((x) => x.length) : []));
  // Zahlen brechen nie um; andere Spalten höchstens so breit wie vorgesehen, darüber hinaus wird umbrochen
  const widths = columns.map((c, i) => (c.grow ? 0 : c.right ? longest(i) : Math.min(longest(i), Math.max(c.width, box && c.unit ? 1 : c.title.length)))), growing = columns.flatMap((c, i) => (c.grow ? [i] : [])), weight = growing.reduce((n, i) => n + columns[i]!.width, 0);
  const free = width - lead.length - tail.length - gap.reduce((n, x) => n + x.length, 0) - widths.reduce((a, b) => a + b, 0);
  let rest = free;
  growing.forEach((i, n) => { const w = n === growing.length - 1 ? rest : Math.floor((free * columns[i]!.width) / weight); widths[i] = Math.max(6, w); rest -= widths[i]!; });
  if (!growing.length) widths[last]! += Math.max(0, free);
  columns.forEach((c, i) => { if (pair(i)) widths[i]! += Math.max(0, c.title.length - widths[i]! - widths[i + 1]! - 1); });
  const at: number[] = []; let x = lead.length; widths.forEach((w, i) => { at.push(x); x += w + gap[i]!.length; });
  const row = (cells: string[]) => lead + widths.map((w, i) => (columns[i]!.right ? (cells[i] ?? "").slice(0, w).padStart(w) : (cells[i] ?? "").slice(0, w).padEnd(w)) + gap[i]!).join("") + tail;
  const titles = row(columns.map((c, i) => (pair(i) || (box && c.unit) ? "" : c.title))), n = columns.findIndex((_, i) => pair(i)), both = n < 0 ? 0 : widths[n]! + 1 + widths[n + 1]!;
  const head = n < 0 ? titles : titles.slice(0, at[n]) + columns[n]!.title.padStart(Math.min(both, Math.max(widths[n]!, columns[n]!.title.length))).padEnd(both) + titles.slice(at[n]! + both);
  const blank = row([]), ruled = blank.replace(/[^|]/g, "-").replaceAll("|", "+"), short = "-".repeat(widths[last]!).padStart(width), heavy = "=".repeat(width), light = "-".repeat(width), shut = `+${"=".repeat(width - 2)}+`;
  return { kind, at, widths, main: growing[0] ?? 0, row, head, blank, between: blank.replace(/[^|]/g, "."), ...(box ? { top: shut, under: ruled, end: shut, into: ruled, carry: ruled } : kind === "a" ? { top: heavy, under: heavy, end: heavy, into: heavy, carry: "" } : kind === "d" ? { top: light, under: light, end: light, into: "", carry: short } : kind === "e" ? { top: heavy, under: light, end: heavy, into: light, carry: light } : { top: light, under: light, end: heavy, into: heavy, carry: light }) };
}
/** Umbruch ohne einsames Schlusswort: „Datensicherung Cloud“ und „500 GB“ statt „GB“ allein */
export function calm(text: string, width: number): string[] {
  const out = wrap(text, width), last = out.at(-1)!, before = out.at(-2)?.split(" ") ?? [];
  if (before.length < 3 || last.includes(" ") || last.length + 1 + before.at(-1)!.length > width) return out;
  return [...out.slice(0, -2), before.slice(0, -1).join(" "), `${before.at(-1)!} ${last}`];
}
/** Folgezeilen von „S/N …“ stehen unter der ersten Nummer */
const extra = (text: string, width: number): string[] => text.split("\n").flatMap((t) => { const hang = /^S\/N /.test(t) ? 4 : 0, [first = "", ...rest] = wrap(t, width); return hang && rest.length ? [first, ...wrap(rest.join(" "), width - hang).map((x) => " ".repeat(hang) + x)] : [first, ...rest]; });
/** Zeilen einer Position: lange Texte brechen in ihrer Zelle um */
export function cellLines(g: Grid, columns: PaperColumn[], cells: string[], more = ""): string[] {
  const parts = cells.map((x, i) => (columns[i]!.right ? [x] : calm(x, g.widths[i]!))), last = columns.length - 1, reach = g.at[last]! - 3 - g.at[g.main]!, narrow = more ? extra(more, g.widths[g.main]! - 2) : [];
  // Kurze Zusätze bleiben in ihrer Spalte. Längere laufen ohne senkrechte Striche bis vor die letzte Spalte, sonst wird aus einem Satz ein Turm.
  const wide = narrow.length > 2 && g.main < last - 1;
  if (!wide) parts[g.main]!.push(...narrow.map((x) => `  ${x}`));
  const top = Array.from({ length: Math.max(...parts.map((p) => p.length)) }, (_, n) => g.row(parts.map((p) => p[n] ?? "")));
  return wide ? [...top, ...extra(more, reach - 2).map((x) => `${g.blank.slice(0, g.at[g.main]!)}  ${x.padEnd(reach - 2)}${g.blank.slice(g.at[last]! - 3)}`)] : top;
}
export interface Sum { label: string; value: string; strong?: boolean; /** mit einer Linie davor */ parted?: boolean }
/** Summenblock rechts unter der Tabelle. Mit `at` schließt er an sie an: Beträge unter Beträgen, Bezeichnungen möglichst unter einer Spalte. */
export function sumLines(sums: Sum[], width: number, at?: number[], kind: FrameKind = "e"): { text: string; strong?: boolean | undefined }[] {
  const box = kind === "b", edge = box ? 2 : 0, inner = width - edge, gap = box || kind === "c" ? " | " : kind === "d" || kind === "e" ? "    " : "  ", value = Math.max(...sums.map((s) => s.value.length), at?.length ? inner - at.at(-1)! : 0), label = Math.max(...sums.map((s) => s.label.length)) + (kind === "c" ? 4 : 0), need = label + gap.length + value;
  const left = at?.findLast((c) => inner - c >= need && inner - c <= need + 10) ?? inner - Math.max(need, 38 - edge), room = inner - left - gap.length - value;
  const line = (text: string) => (box ? `| ${text.slice(2)} |` : text), rule = (ch: string) => ({ text: kind === "d" ? " ".repeat(left) + ch.repeat(inner - left) : box ? `+${"-".repeat(width - 2)}+` : " ".repeat(left) + ch.repeat(inner - left) }), name = (x: string) => (kind === "c" ? `${x} `.padEnd(room, ".") : x.padEnd(room));
  const out: { text: string; strong?: boolean | undefined }[] = sums.flatMap((s, i) => { const row = { text: line(`${" ".repeat(left)}${name(s.label)}${gap}${s.value.padStart(value)}`), strong: s.strong }; return s.strong ? [...(i && kind !== "d" ? [rule("=")] : []), row, ...(box ? [] : [rule("=")])] : [...(s.parted ? [rule("-")] : []), row]; });
  // Der Endbetrag geht über die ganze Breite; Strich und Betrag bleiben in ihrer Spalte
  if (kind === "e") { const full = { text: "=".repeat(width) }; return sums.flatMap((s, i) => { const row = { text: `${" ".repeat(left)}${s.strong ? `${s.label} `.padEnd(room, ".") : name(s.label)}${gap}${s.value.padStart(value)}`, strong: s.strong }; return s.strong ? [...(i || !at ? [full] : []), row, full] : [...(s.parted ? [rule("-")] : []), row]; }); }
  const shut = { text: `+${"=".repeat(width - 2)}+` };
  // Eine Zeile Luft vor den Summen; ohne Tabelle davor setzt sie forms.ts
  if (kind === "d") return [rule("-"), ...out];
  if (at) out.unshift({ text: box ? `|${" ".repeat(width - 2)}|` : "" });
  return box ? [...(at ? [] : [shut]), ...out, shut] : out;
}
