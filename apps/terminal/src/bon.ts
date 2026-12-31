// Kassenbon als Zeichnung für jeden Bondrucker, der in Windows eingerichtet ist (Epson, Star und andere): Der Treiber kennt die Sprache des Druckers, das Programm nicht.
export interface BonLine { text?: string; right?: string; bold?: boolean; big?: boolean; center?: boolean; rule?: true; double?: boolean; space?: true; qr?: { size: number; path: string }; caption?: string; barcode?: { text: string; widths: number[] }; logo?: string; cells?: string[] }
export interface Bon { title: string; lines: BonLine[] }
export type BonWidth = 80 | 58;
/** In Punkten von oben links, y ist die Grundlinie */
export interface BonDrawing { width: number; height: number; /** Höhen, an denen ein Treiber mit kurzem Papier trennen darf, nie mitten im Code */ breaks: number[]; rows: { x: number; y: number; text: string; bold: boolean; big: boolean }[]; bars: { x: number; y: number; width: number; height: number }[]; images: { x: number; y: number; width: number; height: number; data: string }[] }

/** Wie Schrift A eines Bondruckers: 48 Zeichen auf 72 mm, 32 auf 48 mm */
export const BON_COLUMN = 4.25, BIG = 1.4;
const LINE = 10, count = (t: string) => [...t].length, columns = (w: BonWidth) => (w === 58 ? 32 : 48);
function wrap(text: string, width: number): string[] {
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
export function bonDrawing(bon: Bon, paper: BonWidth): BonDrawing {
  const n = columns(paper), width = n * BON_COLUMN, d: BonDrawing = { width, height: 0, breaks: [], rows: [], bars: [], images: [] };
  let y = 4;
  const put = (text: string, at: "left" | "center" | "right", bold = false, big = false) => { const step = BON_COLUMN * (big ? BIG : 1), size = count(text) * step; if (text.trim()) d.rows.push({ x: at === "left" ? 0 : at === "right" ? width - size : (width - size) / 2, y: y + (big ? 11 : 7.5), text, bold, big }); };
  for (const l of bon.lines) {
    d.breaks.push(y);
    if (l.rule) { for (const at of l.double ? [2, 4.2] : [3]) d.bars.push({ x: 0, y: y + at, width, height: 0.7 }); y += 7; continue; }
    if (l.space) { y += 6; continue; }
    if (l.logo) { d.images.push({ x: width * 0.15, y, width: width * 0.7, height: 50, data: l.logo.slice(l.logo.indexOf(",") + 1) }); y += 56; continue; }
    if (l.barcode) {
      const units = l.barcode.widths.reduce((a, b) => a + b, 0), unit = Math.min(1.06, (width - 12) / units); let x = (width - units * unit) / 2;
      l.barcode.widths.forEach((w, i) => { if (i % 2 === 0) d.bars.push({ x, y: y + 2, width: w * unit, height: 30 }); x += w * unit; });
      y += 34; put(l.barcode.text, "center"); y += LINE + 2; continue;
    }
    if (l.qr) {
      const { size, path } = l.qr, side = Math.min(width, size > 45 ? 116 : 80), cell = side / size, left = (width - side) / 2, dark = new Set([...path.matchAll(/M(\d+) (\d+)/g)].map((m) => Number(m[2]) * size + Number(m[1])));
      // Nebeneinanderliegende Felder als ein Balken, sonst entstehen feine helle Fugen
      for (let row = 0; row < size; row++) for (let x = 0; x < size; x++) if (dark.has(row * size + x)) { const from = x; while (x + 1 < size && dark.has(row * size + x + 1)) x++; d.bars.push({ x: left + from * cell, y: y + 5 + row * cell, width: (x - from + 1) * cell, height: cell }); }
      y += side + 9; if (l.caption) for (const text of wrap(l.caption, n)) { put(text, "center"); y += LINE; }
      continue;
    }
    if (l.cells) { const size = Math.floor(n / l.cells.length); put(l.cells.map((c, i) => (i ? c.padStart(size) : c.padEnd(size))).join("").slice(0, n), "left", l.bold); y += LINE; continue; }
    const fits = l.big && !l.right ? Math.floor(n / BIG) : n, right = l.right ?? "", amount = l.big ? Math.ceil(count(right) * BIG) : count(right);
    if (l.big && right) { put(l.text ?? "", "left", l.bold, true); put(right, "right", l.bold, true); y += 15; continue; }
    // Passt beides nicht nebeneinander, steht der rechte Teil in der nächsten Zeile
    const beside = amount < n - Math.min(12, count(l.text ?? "")), rows = wrap(l.text ?? "", right && beside ? n - amount - 1 : fits);
    rows.forEach((text, i) => { put(text, l.center ? "center" : "left", l.bold, l.big); if (!i && right && beside) put(right, "right", l.bold); y += l.big ? 15 : LINE; });
    if (right && !beside) for (const text of wrap(right, n)) { put(text, "right", l.bold); y += LINE; }
  }
  d.height = y + 12;
  return d;
}

/** Wie die Schublade am Drucker aufgeht */
export type Drawer = "epson" | "star" | "none";
export const drawerOf = (printer: string): Drawer => (/\bstar\b|\btsp\s?\d|\bmc-?print|\bsp7\d\d/i.test(printer) ? "star" : "epson");
export const pulse = (kind: Drawer): Uint8Array => Uint8Array.from(kind === "star" ? [0x07] : kind === "epson" ? [0x1b, 0x70, 0, 25, 250] : []);
