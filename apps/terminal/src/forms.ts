import { add, germanNumber } from "@nexora/domain";
import { code128 } from "../../api/src/modules/code128.ts";
import { calm, cellLines, grid, sumLines, type FrameKind, type Grid, type PaperColumn, type PaperRow, type Sum } from "./frame.ts";
import { wrap } from "./screen.ts";

// Formulare wie vom Nadeldrucker: 79 Zeichen breit, 62 Zeilen hoch, Rahmen aus frame.ts. Diese Datei setzt nur Text; gedruckt wird in output.ts.
// Mit 25 mm linkem Rand liegt die Anschrift im Fenster nach DIN 5008 Form B (20 bis 105 mm von links, 45 bis 90 mm von oben).
// Beträge und Steuern kommen fertig vom Server. Selbst gerechnet wird allein der Übertrag am Seitenende.

export const WIDTH = 79, LINES = 62;
/** Kennzeichnet eine Zeile, die der Drucker fett schreibt */
export const BOLD = "\x02";
/** Zeile in Breitschrift: jedes Zeichen doppelt breit, gleiche Höhe */
export const WIDE = "\x04";
/** Fast doppelt so große Titelschrift, fett und unverzerrt; führende Leerzeichen zählen einfach. Der Nadeldrucker setzt sie in Breitschrift. */
export const BIG = "\x05", BIGGER = 1.8;
/** Titel und Nummer des Belegs: dieselbe Schrift eine Stufe kleiner, auf dem Nadeldrucker fett in normaler Breite */
export const TITLE = "\x06", TITLED = 1.4;

/** Strichcode in einer Zeile: hinter dem Text stehen Spalte, Höhe in Zeilen und Inhalt. Höhe 0 ist klein gedruckter Text. So bleibt eine Seite eine Liste von Zeilen. */
const CODE = "\x03";
export interface Barcode { col: number; rows: number; value: string }
export interface PageLine { text: string; bold: boolean; wide: boolean; /** Vergrößerung der Titelschrift, 0 = gewöhnliche Zeile */ big: number; codes: Barcode[] }
export const parse = (line: string): PageLine => { const [text = "", ...codes] = line.split(CODE), bold = text.startsWith(BOLD), wide = text.startsWith(WIDE), big = text.startsWith(BIG) ? BIGGER : text.startsWith(TITLE) ? TITLED : 0; return { text: bold || wide || big ? text.slice(1) : text, bold, wide, big, codes: codes.map((c) => { const [col, rows, ...value] = c.split(":"); return { col: Number(col), rows: Number(rows), value: value.join(":") }; }) }; };
const withCode = (line: string, c: Barcode) => `${line}${CODE}${c.col}:${c.rows}:${c.value}`;
/** Modulbreite 1/60 Zoll = 0,42 mm: auf 24 und auf 9 Nadeln eine ganze Zahl von Punkten, fünf Module je Zeichenspalte */
export const MODULES = 5;
/** Zeilen und Spalten des Anschriftfensters. Davor und danach bleibt je eine Zeile frei, rechts beginnen die Belegdaten erst hinter dem Fenster. */
export const WINDOW = { from: 9, to: 17, columns: 36, beside: 42 };
/** In Fassung E eine Spalte weiter links, damit „Auftragsbestätigung“ in großer Schrift passt */
const BESIDE = 40;
const QUIET = 2;
export const barcode = (value: string): number[] | undefined => code128(value);
/** Breite in Spalten ohne Ruhezone */
const columns = (value: string): number => { const bars = barcode(value); return bars ? Math.ceil(bars.reduce((a, b) => a + b, 0) / MODULES) : 0; };

export interface House { name: string; street: string; city: string; phone: string; email: string }
export type { PaperColumn, PaperRow } from "./frame.ts";
export type PaperBlock =
  /** Beträge mit Punktführung untereinander, je Bedingung eine Zeile */
  | { due: [label: string, amount: string][] }
  | { head: string } | { text: string } | { facts: [string, string][] } | { blank: number }
  | { table: PaperColumn[]; rows: PaperRow[]; empty?: string; carry?: boolean }
  | { sums: Sum[] }
  | { signatures: string[] }
  /** Mittig gesetzt; `big` in Breitschrift */
  | { center: string; big?: boolean }
  /** Durchgehende Linie aus einem Zeichen */
  | { rule: string }
  /** Angaben in zwei Spalten, erst links, dann rechts; `lines` lässt zum Ausfüllen Platz zwischen den Zeilen */
  | { pairs: [string, string][]; lines?: boolean }
  /** Auswahl zum Ankreuzen; was feststeht, ist schon angekreuzt */
  | { checks: string; options: [label: string, on?: boolean][] }
  /** Leere Tabelle zum Ausfüllen von Hand */
  | { form: [title: string, width: number][]; rows: number }
  /** Leere Zeilen zum Ausfüllen von Hand */
  | { write: number }
  /** Abschnitt zum Abtrennen am Fuß des letzten Blatts; ohne Platz stehen dieselben Angaben im Text */
  | { tear: string; facts: [string, string][] }
  /** Vermerk am rechten Rand */
  | { note: string };
export interface Paper { title: string; number?: string; /** Inhalt des Strichcodes, wenn er von der gedruckten Nummer abweicht: Beim Scannen gilt die Belegnummer ohne Fassung */ code?: string; /** Entwurf oder Zweitausdruck */ mark?: string; address?: string[]; refs: [string, string][]; blocks: PaperBlock[]; footer?: string; /** Fußzeile in drei Spalten: Firma, Bank, Steuer; darunter steht `legal` */ imprint?: { columns: string[][]; legal: string }; /** Weg zur festgeschriebenen XML, die als ZUGFeRD in das PDF gehört */ xml?: string }

export const COPY = "Zweitausdruck - maßgeblich ist der festgeschriebene Beleg";
export const DRAFT_INVOICE = "ENTWURF - KEINE RECHNUNG";
export const DRAFT = "ENTWURF";

/** Zeichen, die ein Nadeldrucker nicht kennt, in einfache wandeln */
export const plain = (text: string): string => text.normalize("NFC").replace(/[–—‑−]/g, "-").replace(/[„“”«»]/g, '"').replace(/[‚‘’]/g, "'").replace(/…/g, "...").replace(/[•■►◄▪]/g, "*").replace(/€/g, "EUR").replace(/[\u00a0\u202f\u2009]/g, " ").replace(/\t/g, "  ").replace(/[^\n\x20-\x7e\u00a1-\u00ff]/gu, "?");
export const spaced = (text: string): string => [...plain(text).toUpperCase()].join(" ");
const cut = (text: string, width: number, right = false): string => { const t = plain(text).replace(/\n/g, " ").slice(0, width); return right ? t.padStart(width) : t.padEnd(width); };
const dots = (label: string, width: number) => `${plain(label)} `.padEnd(width - 1, ".").slice(0, width - 1) + " ";
const lines = (text: string, width: number) => wrap(plain(text), width);

const HALF = Math.floor((WIDTH - 2) / 2), LINE = "-".repeat(WIDTH), HEAVY = "=".repeat(WIDTH);
const facts = (refs: [string, string][], width: number): string[][] => { const shown = refs.filter(([, v]) => v), label = Math.max(...shown.map(([l]) => l.length + 4), 10); return shown.map(([l, v]) => lines(v, width - label).map((t, i) => (i ? " ".repeat(label) : dots(l, label)) + t)); };
/** Belegdaten über die ganze Breite, in zwei Spalten; die linke so breit, wie ihr Inhalt es braucht */
function wideBox(refs: [string, string][], rule: string, left = HALF): string[] {
  const shown = refs.filter(([, v]) => v), at = (width: number) => facts(shown, width), right = WIDTH - left - 2, all = at(left), half = Math.ceil(all.flat().length / 2), one: string[] = [];
  let n = 0;
  while (n < all.length && (!one.length || one.length + all[n]!.length <= half)) one.push(...all[n++]!);
  const two = facts(shown.slice(n), right).flat();
  return [...Array.from({ length: Math.max(one.length, two.length) }, (_, i) => `${cut(one[i] ?? "", left)}  ${cut(two[i] ?? "", right)}`.trimEnd()), rule];
}
/** Anschrift im Fenster, die Rücksendezeile klein darüber, daneben die Belegdaten; beginnt eine Zeile vor dem Fenster */
function letterHead(to: string[], refs: [string, string][], sender: string, rule: string): string[] {
  const space = WIDTH - WINDOW.beside, data = facts(refs, space).flat(), right = data.length ? [rule.repeat(space), ...data, rule.repeat(space)] : [];
  const name = to.flatMap((l) => lines(l, WINDOW.columns)), room = WINDOW.to - WINDOW.from, left = ["", "", ...(name.length < room - 1 ? [""] : []), ...name.slice(0, room)];
  return Array.from({ length: Math.max(right.length, WINDOW.to - WINDOW.from + 3) }, (_, i) => { const line = `${cut(left[i] ?? "", WINDOW.beside)}${right[i] ?? ""}`.trimEnd(); return i === 1 ? withCode(line, { col: 0, rows: 0, value: plain(sender).slice(0, Math.floor(WINDOW.columns * 5 / 3)) }) : line; });
}

/** Titel in Titelschrift; zu lange Titel stehen fett und notfalls in zwei Zeilen */
function titleLines(title: string, width: number, col: number): string[] {
  const t = plain(title).toUpperCase();
  return TITLED * t.length <= width ? [TITLE + " ".repeat(col) + t] : lines(t, width).map((l) => BOLD + " ".repeat(col) + l);
}
/** Angaben untereinander, dicht gepunktet bis zum Doppelpunkt; die Doppelpunkte stehen in einer Spalte */
function colons(refs: [string, string][], width: number): string[] {
  const shown = refs.filter(([, v]) => v), label = Math.min(Math.max(...shown.map(([l]) => plain(l).length), 8), 24);
  return shown.flatMap(([l, v]) => lines(v, width - label - 3).map((t, i) => `${i ? " ".repeat(label + 2) : `${`${cut(l, label).trimEnd()} `.padEnd(label + 1, ".")}:`} ${t}`.trimEnd()));
}
/** Dieselben Angaben in zwei Spalten, die linke `left` breit */
function pairs(all: [string, string][], left: number): string[] {
  const refs = all.filter(([, v]) => v), half = Math.ceil(refs.length / 2), one = colons(refs.slice(0, half), left - 2), two = colons(refs.slice(half), WIDTH - left);
  return Array.from({ length: Math.max(one.length, two.length) }, (_, i) => `${cut(one[i] ?? "", left)}${two[i] ?? ""}`.trimEnd());
}
/** Angaben des Briefkopfs: neue Zeile nur zwischen ihnen, nie mitten in einer Telefonnummer */
function commas(parts: (string | undefined)[], width: number): string[] {
  const out: string[] = [];
  for (const p of parts) { if (!p) continue; const last = out.at(-1), text = plain(p); if (last !== undefined && last.length + 2 + text.length <= width) out[out.length - 1] = `${last}, ${text}`; else out.push(cut(text, width).trimEnd()); }
  return out;
}

/** Drei Spalten; die mittlere ist so breit wie eine IBAN */
function imprint(p: NonNullable<Paper["imprint"]>): string[] {
  const size = [27, 29, 23], parts = p.columns.map((c, i) => c.filter(Boolean).flatMap((x) => lines(x, size[i]! - (i < 2 ? 2 : 0))));
  return [...Array.from({ length: Math.min(5, Math.max(...parts.map((x) => x.length))) }, (_, n) => parts.map((x, i) => cut(x[n] ?? "", size[i]!)).join("").trimEnd()), ...(p.legal ? lines(p.legal, WIDTH).slice(0, 3) : [])];
}
/** Setzt ein Formular auf Seiten; jede Seite hat höchstens 62 Zeilen */
export function layout(paper: Paper, house: House, printed = "", kind: FrameKind = "e"): string[][] {
  const foot = kind === "e" && paper.imprint ? imprint(paper.imprint) : lines(paper.footer ?? "", WIDTH).slice(0, 4), pages: string[][] = [], bottom = LINES - 2 - foot.length, name = `${plain(paper.title)}${paper.number ? ` ${paper.number}` : ""}`;
  // Firmenname in Breitschrift; Fassung D setzt im Beleg Strichlinien statt doppelter, Fassung E Titel und Kopfleiste
  const form = kind === "e", dashed = kind === "d", old = form || dashed, rule = old ? LINE : HEAVY;
  let page: string[] = [];
  const push = (...text: string[]) => { page.push(...text); };
  const open = () => {
    if (!pages.length) {
      const reach = [house.phone && `Tel. ${house.phone}`, house.email].filter(Boolean);
      // Rechts oben der Strichcode der Belegnummer, die Nummer darunter; der Briefkopf rückt dafür nach links
      const value = paper.code ?? paper.number, wide = value ? columns(value) : 0, code = wide && wide <= 44 ? { col: WIDTH - QUIET - wide, rows: 3, value: value! } : null, w = code ? code.col - QUIET - 1 : WIDTH;
      const top = BOLD + cut(house.name, w).trimEnd();
      const broad = (text: string) => { const t = plain(text); return 2 * t.length <= w ? (form ? BIG : WIDE) + t : BOLD + cut(t, w).trimEnd(); };
      // Briefkopf: Firma groß, darunter Anschrift und Erreichbarkeit, eine Linie über die ganze Breite schließt ihn ab
      const first = old ? broad(house.name) : top;
      push(code ? withCode(first, code) : first, ...commas([house.street, house.city], w), ...commas(reach, w));
      while (page.length < (code ? 3 : 2)) push("");
      if (code && page[3] !== undefined) page[3] = `${cut(page[3], code.col)}${" ".repeat(Math.max(0, Math.floor((wide - code.value.length) / 2)))}${code.value}`; else if (code) push(" ".repeat(code.col + Math.max(0, Math.floor((wide - code.value.length) / 2))) + code.value);
      push(HEAVY, "");
      if (form) {
        // Titel und Nummer groß, alle Angaben rechts in einem Block; die Anschrift steht links im Fenster
        const shown = paper.refs.filter(([, v]) => v && plain(v) !== plain(paper.number ?? "")), space = WIDTH - BESIDE, right = (l: string) => " ".repeat(BESIDE) + l, block = shown.length ? ["-".repeat(space), ...colons(shown, space), "-".repeat(space)].map(right) : [];
        const head = (at: number) => [...titleLines(paper.title, WIDTH - BESIDE, at), ...(paper.number ? ["", ...titleLines(paper.number, space, at)] : [])];
        if (paper.address?.length) {
          const side = [...head(BESIDE), ...block], left = letterHead(paper.address, [], [house.name, house.street, house.city].filter(Boolean).join(", "), "-"), from = WINDOW.from - 1 - page.length;
          const rows = Array.from({ length: Math.max(from + left.length, side.length) }, (_, i) => { const l = left[i - from] ?? "", s = side[i] ?? "", [text, ...codes] = l.split(CODE); return codes.length ? [s.trim() ? cut(text!, BESIDE) + s.slice(BESIDE) : text!, ...codes].join(CODE) : l.trim() ? cut(l, BESIDE) + s.slice(BESIDE) : s; });
          push(...rows.map((l) => (l.includes(CODE) ? l : l.trimEnd())));
        } else push(...head(0), ...(shown.length ? [LINE, ...pairs(shown, BESIDE), LINE] : []));
        if (page.at(-1)?.trim()) push("");
        if (paper.mark) push(`${BOLD}*** ${plain(paper.mark)} ***`, "");
        pages.push(page); return;
      }
      if (paper.address?.length) { while (page.length < WINDOW.from - 1) push(""); push(...letterHead(paper.address, paper.refs, [house.name, house.street, house.city].filter(Boolean).join(", "), old ? "-" : "=")); } else if (paper.refs.length) push(...wideBox(paper.refs, rule), "");
      const title = spaced(paper.title), number = paper.number ? `   ${paper.number}` : "";
      if (old) push(BOLD + cut(`**** ${plain(paper.title)} ****${paper.number ? `  ${paper.number}` : ""}`, WIDTH).trimEnd(), "");
      else push(BOLD + (title.length + number.length <= WIDTH ? title + number : name.toUpperCase()), "");
      if (paper.mark) push(old ? `** ${plain(paper.mark)} **` : BOLD + `*** ${paper.mark} ***`, "");
    } else push(...(form ? [`${cut(house.name, HALF)}${cut(name, WIDTH - HALF, true)}`, HEAVY, ""] : [`${cut(house.name, HALF)}${cut(name, WIDTH - HALF, true)}`, rule, ""]));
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
    else if ("head" in b) { const next = paper.blocks[index + 1]; if (room() < (next && "table" in next ? 9 : 5)) feed(); push(...(page.at(-1)?.trim() ? [""] : []), ...(form && !(next && "table" in next) ? [BOLD + `--- ${cut(b.head, WIDTH - 9).trimEnd()} `.padEnd(WIDTH, "-")] : [BOLD + cut(b.head, WIDTH).trimEnd(), ...(next && "table" in next ? [] : [LINE])])); }
    else if ("center" in b) { const t = plain(b.center), wide = b.big && 2 * t.length <= WIDTH, full = wide ? Math.floor(WIDTH / 2) : WIDTH; keep((wide ? [t] : lines(t, WIDTH)).map((x) => `${wide ? WIDE : ""}${" ".repeat(Math.max(0, Math.floor((full - x.length) / 2)))}${x}`)); }
    else if ("rule" in b) keep([b.rule.repeat(WIDTH).slice(0, WIDTH)]);
    else if ("pairs" in b) { const text = pairs(b.pairs, 40); keep(b.lines ? text.flatMap((t) => ["", t]) : text); }
    else if ("checks" in b) {
      const out: string[] = [], lead = b.checks ? cut(b.checks, 16) : "";
      for (const [l, on] of b.options) { const t = `[${on ? "X" : " "}] ${plain(l)}`, last = out.at(-1); if (last !== undefined && last.length + 3 + t.length <= WIDTH - lead.length) out[out.length - 1] = `${last}   ${t}`; else out.push(t); }
      keep(out.map((t, i) => (i ? " ".repeat(lead.length) : lead) + t));
    }
    else if ("form" in b) {
      const sum = b.form.reduce((n, [, w]) => n + w, 0), free = WIDTH - 1 - 3 * b.form.length; let rest = free;
      const size = b.form.map(([, w], i) => { const x = i === b.form.length - 1 ? rest : Math.floor((free * w) / sum); rest -= x; return x; }), line = (ch: string) => `+${size.map((w) => ch.repeat(w + 2)).join("+")}+`, row = (c: string[]) => `|${size.map((w, i) => ` ${cut(c[i] ?? "", w)} `).join("|")}|`;
      keep([line("-"), BOLD + row(b.form.map(([t]) => t)), line("="), ...Array.from({ length: b.rows }, () => [row([]), line("-")]).flat()]);
    }
    else if ("write" in b) keep(Array.from({ length: b.write }, () => ["", "_".repeat(WIDTH)]).flat());
    else if ("tear" in b) {
      const shown = b.facts.filter(([, v]) => v), slip = [`${"- ".repeat(16)} Hier abtrennen ${"- ".repeat(16)}`.slice(0, WIDTH).trimEnd(), "", BOLD + cut(b.tear, WIDTH).trimEnd(), ...(form ? pairs(shown, 47) : wideBox(shown, "", 46).slice(0, -1))];
      if (index === paper.blocks.length - 1 && room() > slip.length) { while (room() > slip.length) push(""); push(...slip); }
      else { keep([""]); for (const [label, value] of shown) lines(value, WIDTH - 22).forEach((t, i) => { keep([(i ? " ".repeat(22) : dots(label, 22)) + t]); }); }
    }
    else if ("text" in b) for (const t of lines(b.text, WIDTH)) keep([t]);
    else if ("due" in b) {
      const value = Math.max(...b.due.map(([, v]) => plain(v).length)), label = Math.min(Math.max(...b.due.map(([l]) => plain(l).length)) + 5, WIDTH - value - 4);
      if (form) keep(b.due.map(([l, v]) => `${cut(l, label)}${plain(v).padStart(value + 2)} EUR`)); else keep(b.due.map(([l, v]) => `${dots(cut(l, label).trimEnd(), label + 1)}${plain(v).padStart(value)} EUR`));
    }
    else if ("facts" in b && form) { for (const l of colons(b.facts, WIDTH)) keep([l]); }
    else if ("facts" in b) { for (const [label, value] of b.facts) if (value) lines(value, WIDTH - 22).forEach((t, i) => { keep([(i ? " ".repeat(22) : dots(label, 22)) + t]); }); }
    else if ("sums" in b) {
      const sums = b.sums.map((s) => ({ ...s, label: plain(s.label), value: plain(s.value) })), joins = ended && ended.page === page && ended.at === page.length - 1, text = sumLines(sums, WIDTH, joins ? ended!.grid.at : undefined, kind).map((l) => (l.strong ? BOLD + l.text : l.text));
      keep(joins ? text : ["", ...text]);
      push(...(room() ? [""] : []));
    }
    else if ("note" in b) keep([cut(b.note, WIDTH).trimEnd().padStart(WIDTH)]);
    else if ("signatures" in b) keep(["", "", "", ...[0, 1].map((i) => b.signatures.map((t) => (i ? cut(t, HALF + 1) : "-".repeat(35).padEnd(HALF + 1))).join("").trimEnd())]);
    else {
      const cells = b.rows.map((r) => r.cells.map((c) => plain(c))), next = paper.blocks[index + 1], columns_ = old && b.carry ? b.table.map((c, i) => (i === b.table.length - 1 && c.title === "Betrag" ? { ...c, title: "Ges.Preis" } : c)) : b.table, g = grid(columns_, cells, WIDTH, b.carry && next && "sums" in next ? next.sums.map((s) => plain(s.value)) : [], kind), blank = g.blank;
      const head = () => { push(g.top, BOLD + g.head, g.under, ...(dashed ? [""] : [])); }, items = columns_.some((c) => c.unit) || b.rows.some((r) => r.more || r.code);
      let sum = "0.00", first = true;
      // Die letzte Position bleibt bei den Summen, damit nie ein Blatt nur aus Summen besteht
      const closing = next && "sums" in next ? sumLines(next.sums, WIDTH, g.at, kind).length : 0;
      // Der Übertrag steht in der letzten Spalte, seine Beschriftung bei der Bezeichnung
      const carry = () => BOLD + g.row(columns_.map((_, i) => (i === g.main ? "Übertrag" : i === columns_.length - 1 ? germanNumber(sum, 2) : "")));
      const turn = () => { if (b.carry && !first) push(g.carry, carry()); push(g.end); feed(); head(); if (b.carry && !first) push(carry(), g.carry); };
      const anyMore = b.rows.some((r) => r.more);
      const texts = b.rows.map((r, i) => {
        const text = cellLines(g, columns_, cells[i]!, r.more ? plain(r.more) : ""), at = g.at[g.main]!;
        // Der Strichcode steht direkt unter dem Text, zwei Zeilen hoch und mit einer Zeile Luft danach; passt er nicht hinein, bleibt die Nummer im Text
        const value = [r.code ?? []].flat().find((c) => columns(c) && columns(c) + 2 * QUIET <= g.widths[g.main]! + 2);
        if (value) text.push(withCode(blank, { col: at + QUIET, rows: 2, value }), blank, blank);
        // Bezeichnung fett, der Zusatz darunter normal: So ist jede Position ohne Linien zu erkennen
        if (form && anyMore) for (let n = 0; n < calm(cells[i]![g.main]!, g.widths[g.main]!).length; n++) text[n] = BOLD + text[n]!;
        return text;
      });
      const before = paper.blocks[index - 1];
      if (page.at(-1)?.trim() && !(before && "head" in before)) push("");
      if (room() < 5 + Math.min(texts[0]?.length ?? 1, 30)) feed();
      head();
      if (!b.rows.length) push(g.row(columns_.map((_, i) => (i === g.main ? b.empty ?? "Keine Einträge" : ""))));
      for (const [i, text] of texts.entries()) {
        const end = (b.carry ? 3 : 2) + (i === texts.length - 1 ? closing : 0), line = first || !items ? 0 : 1;
        // Eine Position bleibt zusammen; nur was höher ist als ein Blatt, läuft weiter
        if (room() < text.length + line + end && !(first && text.length > LINES - 25)) turn(); else if (line) push(g.between);
        for (const t of text) { if (room() < (parse(t).codes.length ? 4 : 2)) { push(g.end); feed(); head(); } push(t); }
        if (b.carry && b.rows[i]!.amount) sum = add(sum, b.rows[i]!.amount!);
        first = false;
      }
      const joins = next && "sums" in next && room() > closing; push(joins ? g.into : g.end); ended = joins ? { grid: g, page, at: page.length - 1 } : null;
      if (!(next && "sums" in next)) { if (room()) push(""); }
    }
  }
  const total = pages.length;
  return pages.map((p, i) => [...p, ...Array.from({ length: bottom - p.length }, () => ""), LINE, ...foot, `${cut(i + 1 < total ? `Fortsetzung auf Blatt ${i + 2}` : printed && `Gedruckt ${printed}`, WIDTH - 20)}${cut(`Blatt ${i + 1} von ${total}`, 20, true)}`]);
}
