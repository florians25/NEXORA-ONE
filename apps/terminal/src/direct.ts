import { spawn } from "node:child_process";
import { asset } from "./assets.ts";
import { BIG, BON_COLUMN, type BonDrawing } from "./bon.ts";
import { outlines } from "./font.ts";
import { COLUMN, drawing, pdf, startsLetter, type PdfOptions } from "./pdf.ts";

// Direkter Druck auf jedem Drucker, der am Rechner eingerichtet ist (USB, Netz oder WLAN): dasselbe Blatt wie im PDF, aber ohne Datei und ohne Anzeigeprogramm.
// Unter Windows zeichnet das Druckwesen von Windows das Blatt, PowerShell reicht den Aufruf durch. Sonst nimmt CUPS die Seiten entgegen.

/** Fester Text; alles Veränderliche kommt über die Standardeingabe. Buchstaben kommen als Umrisse mit, damit kein Treiber die Schrift austauscht. */
export const SOURCE = `using System; using System.Collections.Generic; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Printing; using System.Globalization; using System.IO; using System.Text;
public class NexoraPrint {
  readonly Dictionary<string, GraphicsPath> glyphs = new Dictionary<string, GraphicsPath>(); readonly List<List<string[]>> pages = new List<List<string[]>>(); string printer = "", title = "Nexora One", target = ""; int next = 0; float width = 0, height = 0, done = 0; float[] breaks = new float[0];
  static float N(string s) { return float.Parse(s, CultureInfo.InvariantCulture); }
  static string T(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }
  public NexoraPrint(TextReader input) {
    string line;
    while ((line = input.ReadLine()) != null) {
      string[] p = line.Split(' ');
      if (p[0] == "D") printer = T(p[1]); else if (p[0] == "J") title = T(p[1]); else if (p[0] == "O") target = T(p[1]); else if (p[0] == "K") breaks = Array.ConvertAll(p[1].Split(','), N); else if (p[0] == "S") { width = N(p[1]); height = N(p[2]); } else if (p[0] == "P") pages.Add(new List<string[]>());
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
      else if (p[0] == "I") using (var picture = Image.FromStream(new MemoryStream(Convert.FromBase64String(p[5])))) { float f = Math.Min(N(p[3]) / picture.Width, N(p[4]) / picture.Height), w = picture.Width * f, h = picture.Height * f; g.DrawImage(picture, x + (N(p[3]) - w) / 2, y + (N(p[4]) - h) / 2, w, h); }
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
      if (width > 0) d.DefaultPageSettings.PaperSize = new PaperSize("Bon", (int)Math.Ceiling(width / 0.72f), (int)Math.Ceiling(height / 0.72f));
      else foreach (PaperSize s in d.PrinterSettings.PaperSizes) if (s.Kind == PaperKind.A4) { d.DefaultPageSettings.PaperSize = s; break; }
      d.DefaultPageSettings.Landscape = false; d.DocumentName = title; d.PrintController = new StandardPrintController();
      d.PrintPage += (o, e) => {
        if (width > 0) {
          // Bon: so breit, wie der Drucker druckt, höchstens in Originalgröße. Schneidet der Treiber kürzer ab, geht es auf dem nächsten Stück weiter.
          var area = e.PageSettings.PrintableArea; float f = Math.Max(0.3f, Math.Min(1, area.Width * 0.72f / width)), room = Math.Max(72, area.Height * 0.72f / f), end = done + room; if (end < height) foreach (float b in breaks) if (b > done + 1 && b <= done + room) end = b;
          e.Graphics.PageUnit = GraphicsUnit.Point; e.Graphics.ScaleTransform(f, f); e.Graphics.TranslateTransform(Math.Max(0, (area.Width * 0.72f / f - width) / 2), -done);
          e.Graphics.SetClip(new RectangleF(-1, done, width + 2, end - done)); Draw(e.Graphics, 0); done = end; e.HasMorePages = done < height - 12; return;
        }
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

/** Rohe Bytes am Treiber vorbei, etwa der Impuls für die Schublade */
const RAW = `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class NexoraRaw {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] class Doc { public string Name; public string Output; public string Type; }
  const string L = "winspool.drv";
  [DllImport(L, EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Open(string name, out IntPtr h, IntPtr d);
  [DllImport(L, EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true)] static extern int Start(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] Doc d);
  [DllImport(L, EntryPoint = "StartPagePrinter")] static extern bool Page(IntPtr h);
  [DllImport(L, EntryPoint = "WritePrinter", SetLastError = true)] static extern bool Write(IntPtr h, byte[] b, int n, out int done);
  [DllImport(L, EntryPoint = "EndPagePrinter")] static extern bool EndPage(IntPtr h);
  [DllImport(L, EntryPoint = "EndDocPrinter")] static extern bool End(IntPtr h);
  [DllImport(L, EntryPoint = "ClosePrinter")] static extern bool Close(IntPtr h);
  public static int Send(string printer, byte[] b) {
    IntPtr h; int n = 0; if (!Open(printer, out h, IntPtr.Zero)) return 3;
    try { if (Start(h, 1, new Doc { Name = "Nexora One", Type = "RAW" }) == 0) return 1; Page(h); bool ok = Write(h, b, b.Length, out n); EndPage(h); End(h); return ok && n == b.Length ? 0 : 1; } finally { Close(h); }
  }
}
'@
$n=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))
exit [NexoraRaw]::Send($n,[Convert]::FromBase64String([Console]::In.ReadLine()))`;

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64"), n = (v: number) => v.toFixed(3);
/** Schreibt Text als Umrisse: Zeichen für Zeichen an seine Spalte, jeder Buchstabe einmal beschrieben */
function pen(out: string[]) {
  const faces = [outlines(asset("mono.ttf")), outlines(asset("mono-bold.ttf"))], known = new Set<string>(), shapes: string[] = [];
  const write = (r: { x: number; y: number; text: string }, face: number, em: number, wide: number, step: number) => {
    for (const m of r.text.matchAll(/\S+/g)) {
      const keys = [...m[0]].map((ch) => { const key = `${face}:${ch.codePointAt(0)!}`; if (!known.has(key)) { known.add(key); shapes.push(["G", key, ...faces[face]!.glyph(ch.codePointAt(0)!).map((c) => c.map((v) => String(Math.round(v * 100) / 100)).join(","))].join(" ")); } return key; });
      out.push(`T ${n(r.x + [...r.text.slice(0, m.index)].length * step)} ${n(r.y)} ${(em / faces[face]!.units).toFixed(8)} ${wide} ${n(step)} ${keys.join(" ")}`);
    }
  };
  return { write, done: () => `${[...shapes, ...out].join("\n")}\n` };
}
const rect = (b: { x: number; y: number; width: number; height: number }) => `R ${n(b.x)} ${n(b.y)} ${n(b.width)} ${n(b.height)}`;
interface To { printer?: string | undefined; target?: string | undefined }
const start = (title: string, o: To) => [`J ${base64(title)}`, ...(o.printer ? [`D ${base64(o.printer)}`] : []), ...(o.target ? [`O ${base64(o.target)}`] : [])];
/** Der Druckauftrag als reiner ASCII-Text, eine Anweisung je Zeile */
export function job(pages: string[][], title: string, o: To & { letter?: PdfOptions["letter"] } = {}): string {
  const size = COLUMN / 0.602, out = start(title, o), { write, done } = pen(out);
  pages.forEach((page, i) => {
    const d = drawing(page, startsLetter(o.letter, i));
    out.push("P");
    for (const r of d.rows) write(r, r.bold ? 1 : 0, size, r.wide ? 2 : 1, COLUMN * (r.wide ? 2 : 1));
    for (const r of d.small) write(r, 0, size * 0.6, 1, COLUMN * 0.6);
    for (const b of d.bars) out.push(rect(b));
    for (const m of d.marks) out.push(`L ${n(m.x)} ${n(m.y)} ${n(m.width)}`);
  });
  return done();
}
/** Dasselbe für einen Bon: ein Blatt, so breit und lang wie sein Inhalt */
export function bonJob(d: BonDrawing, title: string, o: To = {}): string {
  const out = [...start(title, o), `S ${n(d.width)} ${n(d.height)}`, `K ${d.breaks.map(n).join(",")}`, "P"], { write, done } = pen(out);
  for (const i of d.images) out.push(`I ${n(i.x)} ${n(i.y)} ${n(i.width)} ${n(i.height)} ${i.data}`);
  for (const r of d.rows) { const f = r.big ? BIG : 1; write(r, r.bold ? 1 : 0, (BON_COLUMN * f) / 0.602, 1, BON_COLUMN * f); }
  for (const b of d.bars) out.push(rect(b));
  return done();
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
export async function printDirect(pages: string[][], title: string, o: { printer?: string | undefined; letter?: PdfOptions["letter"] } = {}): Promise<Printed> {
  const { code } = windows ? await powershell(PRINT, job(pages, title, { ...o, target: process.env.NEXORA_PRINT_FILE })) : await run("lp", [...(o.printer ? ["-d", o.printer] : []), "-t", title, "-o", "media=A4", "-o", "print-scaling=none"], pdf(pages, title, { letter: o.letter ?? false }));
  return result(code);
}
export type Printed = "ok" | "fehlt" | "fehler";
const result = (code: number): Printed => (code === 0 ? "ok" : code === 3 ? "fehlt" : "fehler");
/** Nur Windows zeichnet über den Treiber; sonst gehen die fertigen Druckdaten (ESC/POS) roh an den Drucker */
export const drawsBon = windows;
export const printBon = async (d: BonDrawing, title: string, printer: string): Promise<Printed> => result((await powershell(PRINT, bonJob(d, title, { printer, target: process.env.NEXORA_PRINT_FILE }))).code);
export async function printRaw(printer: string, data: Uint8Array): Promise<Printed> {
  return result((windows ? await powershell(RAW, `${base64(printer)}\n${Buffer.from(data).toString("base64")}\n`) : await run("lp", ["-d", printer, "-o", "raw"], data)).code);
}
