// Textbildschirm wie unter DOS: ein Feld aus Zeichen mit Vorder- und Hintergrundfarbe. Ausgegeben wird es an einem Terminal (tty.ts) oder als Bild (Tests).

/** Die 16 Farben der Textkarten */
export const COLORS = ["black", "blue", "green", "cyan", "red", "magenta", "brown", "light", "gray", "lightblue", "lightgreen", "lightcyan", "lightred", "pink", "yellow", "white", "amber", "bright"] as const;
export type Color = (typeof COLORS)[number];
export interface Style { fg: Color; bg: Color }
export interface Cell extends Style { ch: string }

/** Farben nach Bedeutung; nur hier ändern */
export const S = {
  desk: { fg: "light", bg: "blue" }, text: { fg: "white", bg: "blue" }, label: { fg: "light", bg: "blue" }, strong: { fg: "yellow", bg: "blue" }, frame: { fg: "light", bg: "blue" }, dim: { fg: "light", bg: "blue" },
  good: { fg: "lightgreen", bg: "blue" }, bad: { fg: "lightred", bg: "blue" }, bar: { fg: "white", bg: "cyan" }, barKey: { fg: "yellow", bg: "cyan" }, select: { fg: "white", bg: "cyan" }, head: { fg: "yellow", bg: "blue" },
  field: { fg: "white", bg: "cyan" }, focus: { fg: "black", bg: "light" }, dialog: { fg: "white", bg: "cyan" }, dialogFrame: { fg: "white", bg: "cyan" }, dialogStrong: { fg: "yellow", bg: "cyan" }, dialogSelect: { fg: "white", bg: "blue" }, dialogOff: { fg: "light", bg: "cyan" }, button: { fg: "white", bg: "blue" }, error: { fg: "white", bg: "red" },
} as const satisfies Record<string, Style>;

const narrow = (text: string) => text.normalize("NFC").replace(/[\t\r\n]+/g, " ").replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "").replace(/[\u00a0\u202f]/g, " ");
/** Zeichen, die im Terminal zwei Spalten breit wären, würden jede Spalte dahinter verschieben */
const single = (ch: string) => { const c = ch.codePointAt(0)!; return c < 0x20 || (c >= 0x7f && c < 0xa0) || (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe00 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || c >= 0x1f000 ? "?" : ch; };
export const chars = (text: string): string[] => [...narrow(text)].map(single);
export const fit = (text: string, width: number, align: "left" | "right" = "left"): string => {
  const c = chars(text);
  if (c.length > width) return width > 1 ? c.slice(0, width - 1).join("") + "»" : c.slice(0, width).join("");
  const gap = " ".repeat(width - c.length);
  return align === "right" ? gap + c.join("") : c.join("") + gap;
};
/** Umbruch an Wörtern; Absätze bleiben */
export function wrap(text: string, width: number): string[] {
  return text.replace(/\r/g, "").split("\n").flatMap((paragraph) => {
    const out = [""];
    for (const word of chars(paragraph).join("").split(" ")) {
      const last = out[out.length - 1]!;
      if (last.length + (last ? 1 : 0) + word.length <= width) { out[out.length - 1] = last ? `${last} ${word}` : word; continue; }
      let rest = word;
      if (!last) out.pop();
      while (rest.length > width) { out.push(rest.slice(0, width)); rest = rest.slice(width); }
      out.push(rest);
    }
    return out;
  });
}

export class Screen {
  width: number;
  height: number;
  cells: Cell[];
  cursor: { x: number; y: number } | null = null;
  constructor(width: number, height: number) { this.width = width; this.height = height; this.cells = Array.from({ length: width * height }, () => ({ ch: " ", ...S.desk })); }

  put(x: number, y: number, text: string, style: Style) {
    if (y < 0 || y >= this.height) return;
    chars(text).forEach((ch, i) => { const at = x + i; if (at >= 0 && at < this.width) this.cells[y * this.width + at] = { ch, fg: style.fg, bg: style.bg }; });
  }
  fill(x: number, y: number, width: number, height: number, style: Style, ch = " ") { for (let row = y; row < y + height; row++) this.put(x, row, ch.repeat(Math.max(0, width)), style); }
  /** Doppelter Rahmen für Fenster, einfacher für Gruppen */
  box(x: number, y: number, width: number, height: number, style: Style, title = "", double = true) {
    const [h, v, a, b, c, d] = double ? ["═", "║", "╔", "╗", "╚", "╝"] : ["─", "│", "┌", "┐", "└", "┘"];
    this.put(x, y, a + h!.repeat(width - 2) + b, style);
    for (let row = y + 1; row < y + height - 1; row++) { this.put(x, row, v!, style); this.put(x + width - 1, row, v!, style); }
    this.put(x, y + height - 1, c + h!.repeat(width - 2) + d, style);
    if (title) this.put(x + 2, y, ` ${chars(title).slice(0, width - 6).join("")} `, { fg: "yellow", bg: style.bg });
  }
  /** Waagerechte Trennlinie, an beiden Seiten mit dem doppelten Rahmen verbunden */
  rule(x: number, y: number, width: number, style: Style) { this.put(x, y, `╟${"─".repeat(width - 2)}╢`, style); }
  /** Senkrechte Linie zwischen zwei waagerechten, mit Anschluss oben und unten */
  column(x: number, y: number, height: number, style: Style, top = "┬", bottom = "╧") { this.put(x, y, top, style); for (let row = y + 1; row < y + height - 1; row++) this.put(x, row, "│", style); this.put(x, y + height - 1, bottom, style); }
  shadow(x: number, y: number, width: number, height: number) {
    const dark = (cx: number, cy: number) => { if (cx < this.width && cy < this.height) { const cell = this.cells[cy * this.width + cx]!; cell.fg = "gray"; cell.bg = "black"; } };
    for (let row = y + 1; row <= y + height; row++) for (const cx of [x + width, x + width + 1]) dark(cx, row);
    for (let cx = x + 2; cx < x + width; cx++) dark(cx, y + height);
  }
  /** Reiner Text, für Tests und zum Kopieren */
  text(): string { return Array.from({ length: this.height }, (_, y) => this.cells.slice(y * this.width, (y + 1) * this.width).map((c) => c.ch).join("").trimEnd()).join("\n"); }
}
