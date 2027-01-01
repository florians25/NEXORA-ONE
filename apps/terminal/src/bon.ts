// Kassenbon als Zeichnung für jeden Bondrucker, der in Windows eingerichtet ist (Epson, Star und andere): Der Treiber kennt die Sprache des Druckers, das Programm nicht.
export interface BonLine { text?: string; right?: string; bold?: boolean; big?: boolean; center?: boolean; rule?: true; stars?: true; double?: boolean; space?: true; qr?: { size: number; path: string }; caption?: string; barcode?: { text: string; widths: number[] }; logo?: string; cells?: string[]; /** Papier schneiden, danach ein eigener Zettel */ cut?: true }
export interface Bon { title: string; lines: BonLine[] }
export type BonWidth = 80 | 58;
/** In Punkten von oben links, y ist die Grundlinie */
export interface BonDrawing { width: number; height: number; /** Höhen, an denen ein Treiber mit kurzem Papier trennen darf, nie mitten im Code */ breaks: number[]; rows: { x: number; y: number; text: string; bold: boolean; /** 1 ist Schrift A, größere Zeilen entsprechend mehr */ size: number }[]; bars: { x: number; y: number; width: number; height: number }[] }

/** Wie Schrift A eines Bondruckers: 48 Zeichen auf 72 mm, 32 auf 48 mm */
export const BON_COLUMN = 4.25, BIG = 1.4, HUGE = 1.8;
/** Ein Punkt des Druckkopfs bei 203 dpi: Striche auf ganzen Punkten bleiben scharf */
const DOT = 72 / 203;
const LINE = 10, count = (t: string) => [...t].length, columns = (w: BonWidth) => (w === 58 ? 32 : 48);
function wrap(text: string, width: number): string[] {
  if (count(text) <= width) return [text];
  const out: string[] = []; let row = /^ */.exec(text)![0];
  for (const word of text.trim().split(/ +/)) {
    let rest = [...word];
    if (row.trim() && count(row) + 1 + rest.length > width) { out.push(row); row = ""; }
    else if (row.trim()) row += " ";
    while (count(row) + rest.length > width) { const take = width - count(row); out.push(row + rest.slice(0, take).join("")); rest = rest.slice(take); row = ""; }
    row += rest.join("");
  }
  return [...out, row];
}
const THANKS = "Vielen Dank für Ihren Einkauf!";
/** Der Bon und jeder Coupon, den die Kasse als eigenen Zettel ausgibt: Der Treiber schneidet nach jedem Auftrag. */
export const slipsOf = (bon: Bon): Bon[] => bon.lines.reduce<Bon[]>((all, l) => { if (l.cut) all.push({ title: bon.title.replace(/^Kassenbeleg/, "Coupon"), lines: [] }); else all.at(-1)!.lines.push(l); return all; }, [{ ...bon, lines: [] }]);
/** Bon im Stil alter Kassen: Sternzeilen um den Kopf, Überschriften in Großbuchstaben, ohne Bild. Beträge und Angaben bleiben, wie der Server sie liefert. */
function classic({ title, lines: given }: Bon): BonLine[] {
  // Coupons unter dem Bon hängen hinter einer Trennzeile; der Beleg selbst endet davor
  const tear = given.findIndex((l) => l.text?.includes("hier abtrennen"));
  if (tear > 0) return [...classic({ title, lines: given.slice(0, tear) }), ...given[tear - 1]?.space ? [] : [{ space: true } as const], given[tear]!, ...classic({ title: "Coupon", lines: given.slice(tear + 1) })];
  const lines = given;
  const out: BonLine[] = [], stars: BonLine = { stars: true }, caps = (x = "") => x.toUpperCase();
  const from = lines.findIndex((l) => l.big && l.center), head = from >= 0 && lines.slice(0, from).every((l) => l.logo), end = head ? lines.findIndex((l, i) => i > from && (!l.center || l.bold)) : 0;
  const total = lines.findIndex((l) => l.text === "Summe EUR" && l.big), code = lines.findLastIndex((l) => l.barcode);
  // Der Dank steht nur auf einem gewöhnlichen Verkauf und nur, wenn die Kasse keinen eigenen Fußtext hat
  const thanks = title.startsWith("Kassenbeleg") && total > 0 && code > total && !lines.slice(end, code).some((l, i) => l.center && (i + end > total || /STORNO|RÜCKGABE|abgebrochen/.test(l.text ?? "")));
  if (head) out.push(stars, ...lines.slice(from, end), stars);
  for (const [i, l] of lines.entries()) {
    if (i < end || l.logo) continue;
    const table = l.bold && (l.cells ?? (l.right && !l.big && lines[i - 1]?.rule)), item = /^ {2}(\S.*?) x (\S+)(?: {2}(Art\. .+))?$/.exec(l.text ?? "");
    if (table && lines[i - 1]?.rule) out[out.length - 1] = { rule: true, double: true };
    if (i === code && thanks) out.push({ text: THANKS, center: true, bold: true }, { space: true });
    if (l.cells) out.push(l.bold ? { ...l, cells: l.cells.map(caps) } : l);
    // Menge und Einzelpreis links, die Artikelnummer in einer eigenen Spalte
    else if (item && !l.right) out.push({ text: `  ${item[1]} x ${item[2]}`.padEnd(24) + (item[3] ? ` ${item[3]}` : "") });
    else if (l.bold && l.big && l.center && !l.text?.startsWith("*")) out.push({ ...l, text: `*** ${caps(l.text)} ***` });
    else if (l.text === "Bar" && lines[i + 1]?.text === "Rückgeld") out.push({ ...l, text: "GEGEBEN BAR" });
    else if (l.text === "Rückgeld" && l.right) out.push({ ...l, text: "RÜCKGELD", bold: true });
    else out.push(l.bold && l.text !== undefined ? { ...l, text: caps(l.text) } : l);
    if (table) out.push({ rule: true });
  }
  return [...out, { space: true }, stars];
}
export function bonDrawing(bon: Bon, paper: BonWidth): BonDrawing {
  const n = columns(paper), width = n * BON_COLUMN, d: BonDrawing = { width, height: 0, breaks: [], rows: [], bars: [] };
  let y = 4;
  const put = (text: string, at: "left" | "center" | "right", bold = false, size = 1) => { const long = count(text) * BON_COLUMN * size; if (text.trim()) d.rows.push({ x: at === "left" ? 0 : at === "right" ? width - long : (width - long) / 2, y: y + 7.5 * (size), text, bold, size }); };
  const lines = classic(bon);
  for (const [i, l] of lines.entries()) {
    d.breaks.push(y);
    if (l.rule || l.stars) { put((l.stars ? "*" : l.double ? "=" : "-").repeat(n), "left"); y += LINE; continue; }
    if (l.space) { y += 6; continue; }
    if (l.barcode) {
      const units = l.barcode.widths.reduce((a, b) => a + b, 0), unit = Math.max(1, Math.min(4, Math.floor((width - 12) / units / DOT))) * DOT; let x = (width - units * unit) / 2;
      l.barcode.widths.forEach((w, i) => { if (i % 2 === 0) d.bars.push({ x, y: y + 2, width: w * unit, height: 38 }); x += w * unit; });
      // Steht der Code in Viererblöcken darunter, genügt diese Zeile
      y += 42; if (lines[i + 1]?.text?.replaceAll(" ", "") !== l.barcode.text) { put(l.barcode.text, "center"); y += LINE + 2; } continue;
    }
    if (l.qr) {
      const { size, path } = l.qr, side = Math.min(width, size > 45 ? 116 : 80), cell = side / size, left = (width - side) / 2, dark = new Set([...path.matchAll(/M(\d+) (\d+)/g)].map((m) => Number(m[2]) * size + Number(m[1])));
      // Nebeneinanderliegende Felder als ein Balken, sonst entstehen feine helle Fugen
      for (let row = 0; row < size; row++) for (let x = 0; x < size; x++) if (dark.has(row * size + x)) { const from = x; while (x + 1 < size && dark.has(row * size + x + 1)) x++; d.bars.push({ x: left + from * cell, y: y + 5 + row * cell, width: (x - from + 1) * cell, height: cell }); }
      y += side + 9; if (l.caption) for (const text of wrap(l.caption, n)) { put(text, "center"); y += LINE; }
      continue;
    }
    if (l.cells) { const size = Math.floor(n / l.cells.length); put(l.cells.map((c, i) => (i ? c.padStart(size) : c.padEnd(size))).join("").slice(0, n), "left", l.bold); y += LINE; continue; }
    // Große Zeilen nehmen die größte Schrift, in der sie auf eine Zeile passen
    const right = l.right ?? "", chars = count(l.text ?? "") + (right ? count(right) + 1 : 0), size = !l.big ? 1 : chars <= Math.floor(n / HUGE) ? HUGE : BIG, high = l.big ? LINE * size * 1.1 : LINE, fits = Math.floor(n / size), amount = count(right);
    if (l.big && right && chars <= fits) { put(l.text ?? "", "left", l.bold, size); put(right, "right", l.bold, size); y += high; continue; }
    // Passt beides nicht nebeneinander, steht der rechte Teil in der nächsten Zeile
    const beside = !l.big && amount < n - Math.min(12, count(l.text ?? "")), rows = wrap(l.text ?? "", right && beside ? n - amount - 1 : fits);
    rows.forEach((text, i) => { put(text, l.center ? "center" : "left", l.bold, size); if (!i && right && beside) put(right, "right", l.bold); y += high; });
    if (right && !beside) for (const text of wrap(right, fits)) { put(text, "right", l.bold, size); y += high; }
  }
  d.height = y + 12;
  return d;
}

/** Wie die Schublade am Drucker aufgeht */
export type Drawer = "epson" | "star" | "none";
export const drawerOf = (printer: string): Drawer => (/\bstar\b|\btsp\s?\d|\bmc-?print|\bsp7\d\d/i.test(printer) ? "star" : "epson");
export const pulse = (kind: Drawer): Uint8Array => Uint8Array.from(kind === "star" ? [0x07] : kind === "epson" ? [0x1b, 0x70, 0, 25, 250] : []);
