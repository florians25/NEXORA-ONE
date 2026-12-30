import { spawn } from "node:child_process";
import { asset } from "./assets.ts";
import { outlines } from "./font.ts";
import { COLUMN, drawing, pdf, startsLetter, type PdfOptions } from "./pdf.ts";

// Direkter Druck auf jedem Drucker, der am Rechner eingerichtet ist (USB, Netz oder WLAN): dasselbe Blatt wie im PDF, aber ohne Datei und ohne Anzeigeprogramm.
// Unter Windows zeichnet das Druckwesen von Windows das Blatt, PowerShell reicht den Aufruf durch. Sonst nimmt CUPS die Seiten entgegen.

/** Fester Text; alles Veränderliche kommt über die Standardeingabe. Buchstaben kommen als Umrisse mit, damit kein Treiber die Schrift austauscht. */
export const SOURCE = `using System; using System.Collections.Generic; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Printing; using System.Globalization; using System.IO; using System.Text;
public class NexoraPrint {
  readonly Dictionary<string, GraphicsPath> glyphs = new Dictionary<string, GraphicsPath>(); readonly List<List<string[]>> pages = new List<List<string[]>>(); string printer = "", title = "Nexora One", target = ""; int next = 0;
  static float N(string s) { return float.Parse(s, CultureInfo.InvariantCulture); }
  static string T(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }
  public NexoraPrint(TextReader input) {
    string line;
    while ((line = input.ReadLine()) != null) {
      string[] p = line.Split(' ');
      if (p[0] == "D") printer = T(p[1]); else if (p[0] == "J") title = T(p[1]); else if (p[0] == "O") target = T(p[1]); else if (p[0] == "P") pages.Add(new List<string[]>());
      else if (p[0] == "G") glyphs[p[1]] = Shape(p);
      else if (p.Length > 1) pages[pages.Count - 1].Add(p);
    }
  }
  // Ein Buchstabe: je Kontur Anfang und Bögen zweiten Grades, die GDI+ als Bézierkurven braucht
  static GraphicsPath Shape(string[] p) {
    var path = new GraphicsPath(FillMode.Winding);
    for (int k = 2; k < p.Length; k++) {
      string[] v = p[k].Split(','); float x = N(v[0]), y = N(v[1]); path.StartFigure();
      for (int i = 2; i + 3 < v.Length; i += 4) { float a = N(v[i]), b = N(v[i + 1]), u = N(v[i + 2]), w = N(v[i + 3]); path.AddBezier(x, y, x + (a - x) * 2 / 3, y + (b - y) * 2 / 3, u + (a - u) * 2 / 3, w + (b - w) * 2 / 3, u, w); x = u; y = w; }
      path.CloseFigure();
    }
    return path;
  }
  public int Count { get { return pages.Count; } }
  public void Draw(Graphics g, int page) {
    g.SmoothingMode = SmoothingMode.HighQuality; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
    using (var ink = new SolidBrush(Color.Black)) using (var pen = new Pen(Color.Black, 0.4f)) foreach (string[] p in pages[page]) {
      float x = N(p[1]), y = N(p[2]);
      if (p[0] == "R") g.FillRectangle(ink, x, y, N(p[3]), N(p[4]));
      else if (p[0] == "L") g.DrawLine(pen, x, y, x + N(p[3]), y);
      else if (p[0] == "T") {
        float scale = N(p[3]), wide = N(p[4]), step = N(p[5]);
        for (int i = 6; i < p.Length; i++, x += step) using (var path = (GraphicsPath)glyphs[p[i]].Clone()) using (var m = new Matrix(scale * wide, 0, 0, -scale, x, y)) { path.Transform(m); g.FillPath(ink, path); }
      }
    }
  }
  public int Print() {
    using (var d = new PrintDocument()) {
      if (printer != "") d.PrinterSettings.PrinterName = printer;
      if (!d.PrinterSettings.IsValid) return 3;
      if (target != "") { d.PrinterSettings.PrintToFile = true; d.PrinterSettings.PrintFileName = target; }
      foreach (PaperSize s in d.PrinterSettings.PaperSizes) if (s.Kind == PaperKind.A4) { d.DefaultPageSettings.PaperSize = s; break; }
      d.DefaultPageSettings.Landscape = false; d.DocumentName = title; d.PrintController = new StandardPrintController();
      d.PrintPage += (o, e) => {
        // Der Ursprung liegt an der Ecke des bedruckbaren Bereichs; gemeint ist die Ecke des Blatts
        e.Graphics.PageUnit = GraphicsUnit.Point; e.Graphics.TranslateTransform(-e.PageSettings.HardMarginX * 0.72f, -e.PageSettings.HardMarginY * 0.72f);
        Draw(e.Graphics, next++); e.HasMorePages = next < pages.Count;
      };
      d.Print(); return 0;
    }
  }
}`;
const LIST = "$ErrorActionPreference='Stop'\nAdd-Type -AssemblyName System.Drawing\n$b={param($t)[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t))}\n'*'+(& $b (New-Object System.Drawing.Printing.PrinterSettings).PrinterName)\nforeach($p in [System.Drawing.Printing.PrinterSettings]::InstalledPrinters){'-'+(& $b $p)}";
const PRINT = `$ErrorActionPreference='Stop'\nAdd-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'\n${SOURCE}\n'@\nexit (New-Object NexoraPrint ([Console]::In)).Print()`;

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64"), n = (v: number) => v.toFixed(3);
/** Der Druckauftrag als reiner ASCII-Text, eine Anweisung je Zeile */
export function job(pages: string[][], title: string, o: { printer?: string | undefined; letter?: PdfOptions["letter"]; target?: string | undefined } = {}): string {
  const faces = [outlines(asset("mono.ttf")), outlines(asset("mono-bold.ttf"))], size = COLUMN / 0.602, out = [`J ${base64(title)}`], known = new Set<string>(), shapes: string[] = [];
  if (o.printer) out.push(`D ${base64(o.printer)}`);
  if (o.target) out.push(`O ${base64(o.target)}`);
  pages.forEach((page, i) => {
    const d = drawing(page, startsLetter(o.letter, i));
    out.push("P");
    // Zeichen für Zeichen an seine Spalte, jeder Buchstabe einmal als Umriss
    const write = (r: { x: number; y: number; text: string }, face: number, em: number, wide: number) => {
      const step = (COLUMN * wide * em) / size;
      for (const m of r.text.matchAll(/\S+/g)) {
        const keys = [...m[0]].map((ch) => { const key = `${face}:${ch.codePointAt(0)!}`; if (!known.has(key)) { known.add(key); shapes.push(["G", key, ...faces[face]!.glyph(ch.codePointAt(0)!).map((c) => c.map((v) => String(Math.round(v * 100) / 100)).join(","))].join(" ")); } return key; });
        out.push(`T ${n(r.x + [...r.text.slice(0, m.index)].length * step)} ${n(r.y)} ${(em / faces[face]!.units).toFixed(8)} ${wide} ${n(step)} ${keys.join(" ")}`);
      }
    };
    for (const r of d.rows) write(r, r.bold ? 1 : 0, size, r.wide ? 2 : 1);
    for (const r of d.small) write(r, 0, size * 0.6, 1);
    for (const b of d.bars) out.push(`R ${n(b.x)} ${n(b.y)} ${n(b.width)} ${n(b.height)}`);
    for (const m of d.marks) out.push(`L ${n(m.x)} ${n(m.y)} ${n(m.width)}`);
  });
  return `${[...shapes, ...out].join("\n")}\n`;
}

const windows = process.platform === "win32";
/** Startet ein Programm ohne Befehlszeile dazwischen; die Eingabe geht über die Standardeingabe */
function run(program: string, args: string[], input: string | Uint8Array = ""): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(program, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }), out: Buffer[] = [], end = (code: number) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString("utf8") }); }, timer = setTimeout(() => p.kill(), 60_000);
    p.stdout.on("data", (d: Buffer) => out.push(d)); p.stdin.on("error", () => undefined); p.once("error", () => { end(-1); }); p.once("close", (code) => { end(code ?? -1); });
    p.stdin.end(input);
  });
}
const powershell = (script: string, input = "") => run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], input);

/** Eingerichtete Drucker, der Standarddrucker zuerst */
export async function printers(): Promise<{ names: string[]; standard: string }> {
  if (!windows) { const { out } = await run("lpstat", ["-e"]); return { names: out.split("\n").map((l) => l.trim()).filter(Boolean), standard: "" }; }
  const { out } = await powershell(LIST), lines = out.split(/\r?\n/).filter((l) => /^[*-]/.test(l)).map((l) => ({ first: l.startsWith("*"), name: Buffer.from(l.slice(1), "base64").toString("utf8") })), all = lines.filter((l) => !l.first).map((l) => l.name), standard = lines.find((l) => l.first && all.includes(l.name))?.name ?? "";
  return { standard, names: standard ? [standard, ...all.filter((x) => x !== standard)] : all };
}
/** Druckt sofort. „fehlt“: den Drucker gibt es nicht (mehr). */
export async function printDirect(pages: string[][], title: string, o: { printer?: string | undefined; letter?: PdfOptions["letter"] } = {}): Promise<"ok" | "fehlt" | "fehler"> {
  const { code } = windows ? await powershell(PRINT, job(pages, title, { ...o, target: process.env.NEXORA_PRINT_FILE })) : await run("lp", [...(o.printer ? ["-d", o.printer] : []), "-t", title, "-o", "media=A4", "-o", "print-scaling=none"], pdf(pages, title, { letter: o.letter ?? false }));
  return code === 0 ? "ok" : code === 3 ? "fehlt" : "fehler";
}
