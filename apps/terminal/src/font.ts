// Verkleinert eine TrueType-Schrift auf die Zeichen, die ein Formular braucht. Glyphen behalten ihre Nummern; die übrigen werden leer.

const TABLES = ["cmap", "cvt ", "fpgm", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "prep"];
export interface Font { data: Buffer; /** Breite je Zeichen in Tausendsteln der Schriftgröße */ width: number; ascent: number; descent: number; box: number[] }

function tablesOf(file: Buffer): Map<string, Buffer> {
  const tables = new Map<string, Buffer>(), count = file.readUInt16BE(4);
  for (let i = 0; i < count; i++) { const at = 12 + i * 16; tables.set(file.toString("latin1", at, at + 4), file.subarray(file.readUInt32BE(at + 8), file.readUInt32BE(at + 8) + file.readUInt32BE(at + 12))); }
  return tables;
}
/** Umrisse eines Zeichens in Einheiten der Schrift, y nach oben: je Kontur ein Anfang, dann Bögen mit Stützpunkt und Ende */
export function outlines(file: Buffer): { units: number; glyph: (code: number) => number[][] } {
  const tables = tablesOf(file), t = (name: string) => tables.get(name)!, glyf = t("glyf"), loca = t("loca"), wide = t("head").readInt16BE(50) === 1, find = lookup(t("cmap"));
  const offset = (g: number) => (wide ? loca.readUInt32BE(g * 4) : loca.readUInt16BE(g * 2) * 2);
  type Point = { x: number; y: number; on: boolean };
  const points = (g: number): Point[][] => {
    let at = offset(g);
    if (offset(g + 1) === at) return [];
    const count = glyf.readInt16BE(at); at += 10;
    if (count < 0) {
      const all: Point[][] = [];
      for (let more = true; more;) {
        const flags = glyf.readUInt16BE(at), part = glyf.readUInt16BE(at + 2), words = (flags & 1) !== 0; at += 4;
        const dx = words ? glyf.readInt16BE(at) : glyf.readInt8(at), dy = words ? glyf.readInt16BE(at + 2) : glyf.readInt8(at + 1); at += words ? 4 : 2;
        const f = () => { const v = glyf.readInt16BE(at) / 16384; at += 2; return v; };
        let m = [1, 0, 0, 1];
        if (flags & 8) { const v = f(); m = [v, 0, 0, v]; } else if (flags & 0x40) m = [f(), 0, 0, f()]; else if (flags & 0x80) m = [f(), f(), f(), f()];
        all.push(...points(part).map((c) => c.map((q) => ({ x: q.x * m[0]! + q.y * m[2]! + dx, y: q.x * m[1]! + q.y * m[3]! + dy, on: q.on }))));
        more = (flags & 0x20) !== 0;
      }
      return all;
    }
    const ends = Array.from({ length: count }, (_, i) => glyf.readUInt16BE(at + i * 2)), total = (ends.at(-1) ?? -1) + 1, flags: number[] = [];
    at += count * 2; at += 2 + glyf.readUInt16BE(at);
    while (flags.length < total) { const v = glyf[at++]!; flags.push(v); if (v & 8) for (let n = glyf[at++]!; n > 0; n--) flags.push(v); }
    const axis = (short: number, same: number) => { let v = 0; return flags.map((k) => { if (k & short) { const d = glyf[at++]!; v += k & same ? d : -d; } else if (!(k & same)) { v += glyf.readInt16BE(at); at += 2; } return v; }); };
    const xs = axis(2, 16), ys = axis(4, 32);
    return ends.map((end, i) => { const from = i ? ends[i - 1]! + 1 : 0; return Array.from({ length: end - from + 1 }, (_, k) => ({ x: xs[from + k]!, y: ys[from + k]!, on: (flags[from + k]! & 1) === 1 })); });
  };
  const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  return { units: t("head").readUInt16BE(18), glyph: (code) => points(find(code)).filter((c) => c.length > 1).map((c) => {
    // Beginn auf einem Punkt der Linie; zwischen zwei Stützpunkten liegt einer genau in der Mitte
    const start = c.findIndex((q) => q.on), ring = start < 0 ? [middle(c[0]!, c.at(-1)!), ...c] : [...c.slice(start), ...c.slice(0, start)], out = [ring[0]!.x, ring[0]!.y];
    for (let i = 1; i <= ring.length; i++) {
      const q = ring[i % ring.length]!;
      if (q.on) out.push((out.at(-2)! + q.x) / 2, (out.at(-1)! + q.y) / 2, q.x, q.y);
      else { const next = ring[(i + 1) % ring.length]!, end = next.on ? next : middle(q, next); out.push(q.x, q.y, end.x, end.y); if (next.on) i++; }
    }
    return out;
  }) };
}
export function subset(file: Buffer, chars: number[]): Font {
  const tables = tablesOf(file);
  const table = (name: string): Buffer => { const t = tables.get(name); if (!t) throw new Error(`Schrift ohne Tabelle ${name}`); return t; };
  const head = Buffer.from(table("head")), glyf = table("glyf"), loca = table("loca"), hhea = table("hhea"), hmtx = table("hmtx"), glyphs = table("maxp").readUInt16BE(4), units = head.readUInt16BE(18), wide = head.readInt16BE(50) === 1;
  const offset = (g: number) => (wide ? loca.readUInt32BE(g * 4) : loca.readUInt16BE(g * 2) * 2), find = lookup(table("cmap"));
  const keep = new Set<number>([0]), visit = (g: number): void => {
    if (keep.has(g) && g) return;
    keep.add(g);
    const from = offset(g);
    if (offset(g + 1) === from || glyf.readInt16BE(from) >= 0) return;
    // Zusammengesetzte Glyphe: die Teile gehören dazu
    for (let at = from + 10, more = true; more;) { const flags = glyf.readUInt16BE(at); visit(glyf.readUInt16BE(at + 2)); at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0); more = (flags & 0x20) !== 0; }
  };
  for (const c of chars) visit(find(c));
  const parts: Buffer[] = [], places = Buffer.alloc((glyphs + 1) * 4);
  let size = 0;
  for (let g = 0; g < glyphs; g++) { places.writeUInt32BE(size, g * 4); if (keep.has(g)) { const part = glyf.subarray(offset(g), offset(g + 1)), padded = Buffer.concat([part, Buffer.alloc(-part.length & 3)]); parts.push(padded); size += padded.length; } }
  places.writeUInt32BE(size, glyphs * 4);
  head.writeInt16BE(1, 50); head.writeUInt32BE(0, 8);
  tables.set("glyf", Buffer.concat(parts)); tables.set("loca", places); tables.set("head", head);
  const names = TABLES.filter((n) => tables.has(n)), directory = Buffer.alloc(12 + names.length * 16), power = Math.floor(Math.log2(names.length)), bodies: Buffer[] = [];
  directory.writeUInt32BE(0x00010000, 0); directory.writeUInt16BE(names.length, 4); directory.writeUInt16BE(16 << power, 6); directory.writeUInt16BE(power, 8); directory.writeUInt16BE((names.length << 4) - (16 << power), 10);
  let at = directory.length;
  names.forEach((n, i) => { const body = tables.get(n)!, padded = Buffer.concat([body, Buffer.alloc(-body.length & 3)]); directory.write(n, 12 + i * 16, "latin1"); directory.writeUInt32BE(sum(padded), 16 + i * 16); directory.writeUInt32BE(at, 20 + i * 16); directory.writeUInt32BE(body.length, 24 + i * 16); bodies.push(padded); at += padded.length; });
  const data = Buffer.concat([directory, ...bodies]), scale = (n: number) => Math.round((n * 1000) / units);
  // Prüfsumme über die ganze Datei, wie das Format sie verlangt
  data.writeUInt32BE((0xb1b0afba - sum(data)) >>> 0, directory.readUInt32BE(20 + names.indexOf("head") * 16) + 8);
  return { data, width: (hmtx.readUInt16BE(Math.min(find(77), hhea.readUInt16BE(34) - 1) * 4) * 1000) / units, ascent: scale(hhea.readInt16BE(4)), descent: scale(hhea.readInt16BE(6)), box: [36, 38, 40, 42].map((o) => scale(head.readInt16BE(o))) };
}
function sum(b: Buffer): number { let n = 0; for (let i = 0; i < b.length; i += 4) n = (n + b.readUInt32BE(i)) >>> 0; return n; }
/** Zeichentabelle im Format 4 für Windows, Unicode */
function lookup(cmap: Buffer): (code: number) => number {
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const at = 4 + i * 8, t = cmap.subarray(cmap.readUInt32BE(at + 4));
    if (cmap.readUInt16BE(at) !== 3 || cmap.readUInt16BE(at + 2) !== 1 || t.readUInt16BE(0) !== 4) continue;
    const n = t.readUInt16BE(6) / 2;
    return (code) => { for (let s = 0; s < n; s++) if (code <= t.readUInt16BE(14 + s * 2)) { const start = t.readUInt16BE(16 + (n + s) * 2); if (code < start) return 0; const delta = t.readUInt16BE(16 + (2 * n + s) * 2), p = 16 + (3 * n + s) * 2, range = t.readUInt16BE(p); if (!range) return (code + delta) & 0xffff; const g = t.readUInt16BE(p + range + (code - start) * 2); return g ? (g + delta) & 0xffff : 0; } return 0; };
  }
  throw new Error("Schrift ohne Zeichentabelle");
}
