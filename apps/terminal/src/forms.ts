import { add, germanNumber } from "@nexora/domain";
import { code128 } from "../../api/src/modules/code128.ts";
import { cellLines, grid, sumLines, type Grid, type PaperColumn, type PaperRow, type Sum } from "./frame.ts";
import { wrap } from "./screen.ts";

// Formulare wie vom Nadeldrucker: 80 Zeichen breit (12 je Zoll), 66 Zeilen hoch, Rahmen aus frame.ts. Diese Datei setzt nur Text; gedruckt wird in output.ts.
// Mit 25 mm linkem Rand liegt die Anschrift im Fenster nach DIN 5008 Form B (20 bis 105 mm von links, 45 bis 90 mm von oben).
// Beträge und Steuern kommen fertig vom Server. Selbst gerechnet wird allein der Übertrag am Seitenende.

export const WIDTH = 80, LINES = 66;
/** Kennzeichnet eine Zeile, die der Drucker fett schreibt */
export const BOLD = "\x02";

/** Strichcode in einer Zeile: hinter dem Text stehen Spalte, Höhe in Zeilen und Inhalt. Höhe 0 ist klein gedruckter Text. So bleibt eine Seite eine Liste von Zeilen. */
const CODE = "\x03";
export interface Barcode { col: number; rows: number; value: string }
export interface PageLine { text: string; bold: boolean; codes: Barcode[] }
export const parse = (line: string): PageLine => { const [text = "", ...codes] = line.split(CODE), bold = text.startsWith(BOLD); return { text: bold ? text.slice(1) : text, bold, codes: codes.map((c) => { const [col, rows, ...value] = c.split(":"); return { col: Number(col), rows: Number(rows), value: value.join(":") }; }) }; };
const withCode = (line: string, c: Barcode) => `${line}${CODE}${c.col}:${c.rows}:${c.value}`;
/** Modulbreite 1/60 Zoll = 0,42 mm: auf 24 und auf 9 Nadeln eine ganze Zahl von Punkten, fünf Module je Zeichenspalte */
export const MODULES = 5;
/** Zeilen und Spalten des Anschriftfensters. Davor und danach bleibt je eine Zeile frei, rechts beginnen die Belegdaten erst hinter dem Fenster. */
export const WINDOW = { from: 9, to: 18, columns: 36, beside: 42 };
const QUIET = 2;
export const barcode = (value: string): number[] | undefined => code128(value);
/** Breite in Spalten ohne Ruhezone */
const columns = (value: string): number => { const bars = barcode(value); return bars ? Math.ceil(bars.reduce((a, b) => a + b, 0) / MODULES) : 0; };

export interface House { name: string; street: string; city: string; phone: string; email: string }
export type { PaperColumn, PaperRow } from "./frame.ts";
export type PaperBlock =
  | { head: string } | { text: string } | { facts: [string, string][] } | { blank: number }
  | { table: PaperColumn[]; rows: PaperRow[]; empty?: string; carry?: boolean }
  | { sums: Sum[] }
  | { signatures: string[] };
export interface Paper { title: string; number?: string; /** Inhalt des Strichcodes, wenn er von der gedruckten Nummer abweicht: Beim Scannen gilt die Belegnummer ohne Fassung */ code?: string; /** Entwurf oder Zweitausdruck */ mark?: string; address?: string[]; refs: [string, string][]; blocks: PaperBlock[]; footer?: string; /** Weg zur festgeschriebenen XML, die als ZUGFeRD in das PDF gehört */ xml?: string }

export const COPY = "Zweitausdruck - maßgeblich ist der festgeschriebene Beleg";
export const DRAFT_INVOICE = "ENTWURF - KEINE RECHNUNG";
export const DRAFT = "ENTWURF";

/** Zeichen, die ein Nadeldrucker nicht kennt, in einfache wandeln */
export const plain = (text: string): string => text.normalize("NFC").replace(/[–—‑−]/g, "-").replace(/[„“”«»]/g, '"').replace(/[‚‘’]/g, "'").replace(/…/g, "...").replace(/[•■►◄▪]/g, "*").replace(/€/g, "EUR").replace(/[\u00a0\u202f\u2009]/g, " ").replace(/\t/g, "  ").replace(/[^\n\x20-\x7e\u00a1-\u00ff]/gu, "?");
export const spaced = (text: string): string => [...plain(text).toUpperCase()].join(" ");
const cut = (text: string, width: number, right = false): string => { const t = plain(text).replace(/\n/g, " ").slice(0, width); return right ? t.padStart(width) : t.padEnd(width); };
const dots = (label: string, width: number) => `${plain(label)} `.padEnd(width - 1, ".").slice(0, width - 1) + " ";
const lines = (text: string, width: number) => wrap(plain(text), width);

const LINE = "-".repeat(WIDTH), HEAVY = "=".repeat(WIDTH);
const facts = (refs: [string, string][], width: number): string[][] => { const shown = refs.filter(([, v]) => v), label = Math.max(...shown.map(([l]) => l.length + 4), 10); return shown.map(([l, v]) => lines(v, width - label).map((t, i) => (i ? " ".repeat(label) : dots(l, label)) + t)); };
/** Belegdaten über die ganze Breite, in zwei Spalten */
function wideBox(refs: [string, string][]): string[] {
  const all = facts(refs, 39), half = Math.ceil(all.flat().length / 2), one: string[] = [], two: string[] = [];
  for (const f of all) (two.length || one.length + f.length > half ? two : one).push(...f);
  return [...Array.from({ length: Math.max(one.length, two.length) }, (_, i) => `${cut(one[i] ?? "", 39)}  ${cut(two[i] ?? "", 39)}`), HEAVY];
}
/** Anschrift im Fenster, die Rücksendezeile klein darüber, daneben die Belegdaten; beginnt eine Zeile vor dem Fenster */
function letterHead(to: string[], refs: [string, string][], sender: string): string[] {
  const space = WIDTH - WINDOW.beside, data = facts(refs, space).flat(), right = data.length ? ["=".repeat(space), ...data, "=".repeat(space)] : [];
  const name = to.flatMap((l) => lines(l, WINDOW.columns)), room = WINDOW.to - WINDOW.from, left = ["", "", ...(name.length < room - 1 ? [""] : []), ...name.slice(0, room)];
  return Array.from({ length: Math.max(right.length, WINDOW.to - WINDOW.from + 3) }, (_, i) => { const line = `${cut(left[i] ?? "", WINDOW.beside)}${right[i] ?? ""}`.trimEnd(); return i === 1 ? withCode(line, { col: 0, rows: 0, value: plain(sender).slice(0, Math.floor(WINDOW.columns * 5 / 3)) }) : line; });
}

/** Setzt ein Formular auf Seiten; jede Seite hat höchstens 66 Zeilen */
export function layout(paper: Paper, house: House, printed = ""): string[][] {
  const foot = lines(paper.footer ?? "", WIDTH).slice(0, 2), pages: string[][] = [], bottom = LINES - 2 - foot.length, name = `${plain(paper.title)}${paper.number ? ` ${paper.number}` : ""}`;
  let page: string[] = [];
  const push = (...text: string[]) => { page.push(...text); };
  const open = () => {
    if (!pages.length) {
      const place = [house.street, house.city].filter(Boolean).join(", "), reach = [house.phone && `Tel. ${house.phone}`, house.email].filter(Boolean);
      // Rechts oben der Strichcode der Belegnummer, die Nummer darunter; der Briefkopf rückt dafür nach links
      const value = paper.code ?? paper.number, wide = value ? columns(value) : 0, code = wide && wide <= 44 ? { col: WIDTH - QUIET - wide, rows: 3, value: value! } : null, w = code ? code.col - QUIET - 1 : WIDTH;
      const top = BOLD + cut(house.name, w).trimEnd();
      push(code ? withCode(top, code) : top, ...lines([place, ...reach].filter(Boolean).join(", "), w).slice(0, 2));
      while (page.length < (code ? 3 : 2)) push("");
      if (code) push(" ".repeat(code.col + Math.max(0, Math.floor((wide - code.value.length) / 2))) + code.value);
      push(HEAVY, "");
      if (paper.address?.length) { while (page.length < WINDOW.from - 1) push(""); push(...letterHead(paper.address, paper.refs, [house.name, house.street, house.city].filter(Boolean).join(", "))); } else if (paper.refs.length) push(...wideBox(paper.refs), "");
      const title = spaced(paper.title), number = paper.number ? `   ${paper.number}` : "";
      push(BOLD + (title.length + number.length <= WIDTH ? title + number : name.toUpperCase()), "");
      if (paper.mark) push(BOLD + `*** ${paper.mark} ***`, "");
    } else push(`${cut(house.name, 40)}${cut(name, 40, true)}`, HEAVY, "");
    pages.push(page);
  };
  const feed = () => { page = []; open(); };
  const room = () => bottom - page.length;
  /** Hält zusammengehörige Zeilen auf einer Seite */
  const keep = (text: string[]) => { if (text.length > room() && text.length < LINES - 10) feed(); for (const t of text) { if (!room()) feed(); push(t); } };
  open();
  /** Tabelle, die gerade mit ihrer letzten Linie geendet hat: Der Summenblock schließt daran an */
  let ended: { grid: Grid; page: string[]; at: number } | null = null;
  for (const [index, b] of paper.blocks.entries()) {
    if ("blank" in b) keep(Array.from({ length: b.blank }, () => ""));
    else if ("head" in b) { if (room() < 5) feed(); push("", BOLD + cut(b.head, WIDTH).trimEnd(), LINE); }
    else if ("text" in b) for (const t of lines(b.text, WIDTH)) keep([t]);
    else if ("facts" in b) for (const [label, value] of b.facts) lines(value || "-", WIDTH - 22).forEach((t, i) => { keep([(i ? " ".repeat(22) : dots(label, 22)) + t]); });
    else if ("sums" in b) {
      const sums = b.sums.map((s) => ({ ...s, label: plain(s.label), value: plain(s.value) })), joins = ended && ended.page === page && ended.at === page.length - 1, text = sumLines(sums, WIDTH, ended?.grid.at).map((l) => (l.strong ? BOLD + l.text : l.text));
      keep(joins ? text : ["", ...text]);
      push(...(room() ? [""] : []));
    }
    else if ("signatures" in b) keep(["", "", "", ...[0, 1].map((i) => b.signatures.map((t) => (i ? cut(t, 40) : "-".repeat(36).padEnd(40))).join("").trimEnd())]);
    else {
      const next = paper.blocks[index + 1], columns_ = b.table, g = grid(columns_, b.rows.map((r) => r.cells.map((c) => plain(c))), WIDTH, b.carry && next && "sums" in next ? next.sums.map((s) => plain(s.value)) : []), blank = g.row([]);
      const head = () => { push(g.heavy, BOLD + g.row(columns_.map((c, i) => (c.right ? c.title : c.title.padEnd(g.widths[i]!)))), g.heavy); };
      let sum = "0.00", first = true;
      // Der Übertrag steht in der letzten Spalte, seine Beschriftung bei der Bezeichnung
      const carry = () => BOLD + g.row(columns_.map((_, i) => (i === g.main ? "Übertrag" : i === columns_.length - 1 ? germanNumber(sum, 2) : "")));
      const turn = () => { if (b.carry && !first) push(g.light, carry()); push(g.heavy); feed(); head(); if (b.carry && !first) push(carry(), g.light); };
      const texts = b.rows.map((r, i) => {
        const text = cellLines(g, columns_, g.cells[i]!, r.more ? plain(r.more) : ""), at = g.at[g.main]!;
        // Der Strichcode steht direkt unter dem Text, zwei Zeilen hoch und mit einer Zeile Luft danach; passt er nicht hinein, bleibt die Nummer im Text
        const value = [r.code ?? []].flat().find((c) => columns(c) && columns(c) + 2 * QUIET <= g.widths[g.main]! + 2);
        if (value) text.push(withCode(blank, { col: at + QUIET, rows: 2, value }), blank, blank);
        return text;
      });
      if (page.at(-1)?.trim()) push("");
      if (room() < 5 + Math.min(texts[0]?.length ?? 1, 30)) feed();
      head();
      if (!b.rows.length) push(cut(b.empty ?? "Keine Einträge", WIDTH).trimEnd());
      for (const [i, text] of texts.entries()) {
        const end = b.carry ? 3 : 1, line = first ? 0 : 1;
        // Eine Position bleibt zusammen; nur was höher ist als ein Blatt, läuft weiter
        if (room() < text.length + line + end && !(first && text.length > LINES - 25)) turn(); else if (line) push(g.light);
        for (const t of text) { if (room() < (parse(t).codes.length ? 4 : 2)) { push(g.heavy); feed(); head(); } push(t); }
        if (b.carry && b.rows[i]!.amount) sum = add(sum, b.rows[i]!.amount!);
        first = false;
      }
      push(g.heavy); ended = { grid: g, page, at: page.length - 1 };
      if (!(next && "sums" in next)) { if (room()) push(""); }
    }
  }
  const total = pages.length;
  return pages.map((p, i) => [...p, ...Array.from({ length: bottom - p.length }, () => ""), LINE, ...foot, `${cut(i + 1 < total ? `Fortsetzung auf Blatt ${i + 2}` : printed && `Gedruckt ${printed}`, 60)}${cut(`Blatt ${i + 1} von ${total}`, 20, true)}`]);
}
