import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSea } from "node:sea";
import type { App } from "./app.ts";
import { loadConfig, saveConfig } from "./config.ts";

// Schrift und Fenster unter Windows. Die klassische Konsole lässt beides über die Windows-Schnittstelle stellen; PowerShell reicht den Aufruf durch.
// Windows Terminal lässt es nicht zu, deshalb öffnet sich das Programm von dort in einem klassischen Fenster neu.

type Env = Record<string, string | undefined>;
/** Eigenes Fenster: Windows, aber kein Editor mit eigenem Terminal und keine Fernsitzung */
export const own = (env: Env = process.env, platform: string = process.platform) => platform === "win32" && !env.TERM_PROGRAM && !env.ConEmuPID && !env.SSH_CONNECTION;
export const LIMIT = 8;
/** Der ganze C#-Teil ist fester Text. Die Maße rechnet `Cell`: Ziel sind 112 × 34 Zeichen auf rund 87 % des Bildschirms, mindestens passen immer 80 × 25. */
export const SOURCE = `using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class NexoraWindow {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Font { public uint Size; public uint Index; public short X; public short Y; public int Family; public int Weight; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Face; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct Small { public short L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct Coord { public short X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Buffer { public Coord Size; public Coord Cursor; public short Attributes; public Small Window; public Coord Largest; }
  [StructLayout(LayoutKind.Sequential)] public struct Monitor { public int Size; public Rect All; public Rect Work; public int Flags; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFile(string n, uint a, uint s, IntPtr p, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool SetCurrentConsoleFontEx(IntPtr h, bool m, ref Font f);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool GetCurrentConsoleFontEx(IntPtr h, bool m, ref Font f);
  [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfo(IntPtr h, out Buffer b);
  [DllImport("kernel32.dll")] static extern bool SetConsoleScreenBufferSize(IntPtr h, Coord c);
  [DllImport("kernel32.dll")] static extern bool SetConsoleWindowInfo(IntPtr h, bool a, ref Small r);
  [DllImport("kernel32.dll")] static extern Coord GetLargestConsoleWindowSize(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Monitor i);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w, out Rect r);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr a, int x, int y, int cx, int cy, uint f);
  public static int Cell(int width, int height, int step) {
    double fit = Math.Min(height * 0.86 / 34, width * 0.88 / (112 * 0.55)) * Math.Pow(1.1, step), most = Math.Min(height * 0.92 / 25, width * 0.96 / (80 * 0.55));
    return (int)Math.Max(10, Math.Min(fit, most));
  }
  static bool Set(IntPtr o, int y) { var f = new Font(); f.Size = (uint)Marshal.SizeOf(typeof(Font)); f.Y = (short)y; f.Family = 54; f.Weight = 400; f.Face = "Consolas"; bool ok = SetCurrentConsoleFontEx(o, false, ref f); Thread.Sleep(120); return ok; }
  static double Height(IntPtr o, IntPtr w) { Rect c; Buffer b; GetClientRect(w, out c); GetConsoleScreenBufferInfo(o, out b); return (double)(c.B - c.T) / Math.Max(1, b.Window.B - b.Window.T + 1); }
  public static int Fit(int step) {
    IntPtr w = GetConsoleWindow(); var name = new StringBuilder(64); GetClassName(w, name, 64);
    if (name.ToString() != "ConsoleWindowClass") return 3;
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    IntPtr o = CreateFile("CONOUT$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    var m = new Monitor(); m.Size = Marshal.SizeOf(typeof(Monitor)); if (!GetMonitorInfo(MonitorFromWindow(w, 2), ref m)) return 1;
    int width = m.Work.R - m.Work.L, height = m.Work.B - m.Work.T, want = Cell(width, height, step); uint dpi = 96; try { dpi = Math.Max(96, GetDpiForWindow(w)); } catch (EntryPointNotFoundException) { }
    int y = (int)Math.Round(want * 96.0 / dpi); if (!Set(o, y)) return 1;
    double tall = Height(o, w); if (Math.Abs(tall - want) > want * 0.08) { Set(o, Math.Max(6, (int)Math.Round(y * want / Math.Max(1, tall)))); tall = Height(o, w); }
    if (IsZoomed(w)) return 0;
    var f = new Font(); f.Size = (uint)Marshal.SizeOf(typeof(Font)); GetCurrentConsoleFontEx(o, false, ref f);
    double wide = tall * (f.X > 0 && f.Y > 0 ? (double)f.X / f.Y : 0.55); Coord most = GetLargestConsoleWindowSize(o);
    var size = new Coord(); size.X = (short)Math.Min(most.X, Math.Max(80, Math.Min(200, (int)(width * 0.88 / wide)))); size.Y = (short)Math.Min(most.Y, Math.Max(25, Math.Min(70, (int)(height * 0.86 / tall))));
    Buffer b; GetConsoleScreenBufferInfo(o, out b); var r = new Small(); r.R = (short)(Math.Min(size.X, b.Size.X) - 1); r.B = (short)(Math.Min(size.Y, b.Size.Y) - 1);
    SetConsoleWindowInfo(o, true, ref r); SetConsoleScreenBufferSize(o, size); r.R = (short)(size.X - 1); r.B = (short)(size.Y - 1); SetConsoleWindowInfo(o, true, ref r); Thread.Sleep(80);
    Rect p; GetWindowRect(w, out p); SetWindowPos(w, IntPtr.Zero, Math.Max(m.Work.L, m.Work.L + (width - p.R + p.L) / 2), Math.Max(m.Work.T, m.Work.T + (height - p.B + p.T) / 2), 0, 0, 0x15);
    return 0;
  }
}`;
/** Nichts als eine geprüfte ganze Zahl fließt in den Text ein */
export const script = (step: number) => { if (!Number.isInteger(step) || Math.abs(step) > LIMIT) throw new Error("Schriftgröße"); return `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\n${SOURCE}\n'@\nexit [NexoraWindow]::Fit(${step})`; };
/** „fremd“: Das Fenster gehört nicht der klassischen Konsole */
function fit(step: number): Promise<"ok" | "fremd" | "fehler"> {
  // Ohne eigenes Fenster (windowsHide) bekäme PowerShell eine andere Konsole und stellte die falsche um
  return new Promise((resolve) => { execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script(step), "utf16le").toString("base64")], { timeout: 20_000 }, (e) => { resolve(!e ? "ok" : e.code === 3 ? "fremd" : "fehler"); }); });
}
/** Vom ersten Programm an das neue im eigenen Fenster: die Datei, mit der es sich meldet, und der Aufruf. Beides verschwindet aus der Umgebung, bevor andere Programme sie erben. */
const first = process.env.NEXORA_FENSTER ?? "", passed = process.env.NEXORA_AUFRUF ?? "", MARK = /[\\/]nexora-fenster-[A-Za-z0-9]+[\\/]da$/;
for (const k of ["NEXORA_FENSTER", "NEXORA_AUFRUF", "NEXORA_PROGRAMM"]) delete process.env[k];
/** Angaben beim Aufruf. Durch die Eingabezeile von Windows gehen sie nie, dort wären Sonderzeichen Befehle. */
export function args(): string[] {
  if (passed) try { const list: unknown = JSON.parse(passed); if (Array.isArray(list) && list.every((x) => typeof x === "string")) return list; } catch { /* dann gilt der eigene Aufruf */ }
  return process.argv.slice(2);
}
/** Das neue Programm meldet sich. false: Das erste hat schon aufgegeben und läuft selbst weiter. */
export const report = (file: string): boolean => { try { writeFileSync(file, "", { flag: "wx" }); return true; } catch { return false; } };
/** Wartet auf die Meldung. Ein leerer Ordner lässt sich löschen, einer mit Meldung nicht: So läuft das Programm nie doppelt und nie gar nicht. */
export async function answered(folder: string, limit: number): Promise<boolean> {
  for (const end = Date.now() + limit; Date.now() < end && !existsSync(join(folder, "da"));) await new Promise((r) => { setTimeout(r, 50); });
  try { rmdirSync(folder); return false; } catch { rmSync(folder, { recursive: true, force: true }); return true; }
}
/** Startet das Programm in einem klassischen Konsolenfenster. Erst wenn es sich dort meldet, endet dieses; sonst geht es hier weiter, auch beim nächsten Start. */
async function reopen(): Promise<boolean> {
  process.stdout.write("Nexora One öffnet ein eigenes Fenster ...\r\n");
  let folder: string;
  try { folder = mkdtempSync(join(tmpdir(), "nexora-fenster-")); } catch { return false; }
  const env: Env = { ...process.env, NEXORA_FENSTER: join(folder, "da"), NEXORA_AUFRUF: JSON.stringify(args()), NEXORA_PROGRAMM: process.execPath };
  delete env.WT_SESSION; delete env.WT_PROFILE_ID;
  // Wie von Hand mit „start“: Ein losgelöstes conhost ohne Ein- und Ausgabe öffnet kein Fenster
  spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"), ["/d", "/s", "/c", '"start "" "%SystemRoot%\\System32\\conhost.exe" "%NEXORA_PROGRAMM%""'], { env, windowsVerbatimArguments: true, stdio: "inherit" }).once("error", () => undefined);
  if (await answered(folder, 8000)) return true;
  saveConfig({ window: "hier" });
  return false;
}
const step = () => { const z = loadConfig().zoom; return typeof z === "number" && Number.isInteger(z) ? Math.max(-LIMIT, Math.min(LIMIT, z)) : 0; };
/** Vor dem ersten Bild: Schrift und Fenster an den Bildschirm anpassen. true: Das Programm läuft jetzt in einem anderen Fenster weiter. */
export async function prepare(): Promise<boolean> {
  if (!own()) return false;
  if (MARK.test(first) && !(process.stdout.isTTY && process.stdin.isTTY && report(first))) return true;
  const config = loadConfig(), again = isSea() && !first && config.window !== "hier";
  if (config.zoom === "aus") return false;
  if (process.env.WT_SESSION) return again && reopen();
  process.stdout.write("Nexora One startet ...\r\n");
  return (await fit(step())) === "fremd" && again && reopen();
}

const FOREIGN = "Dieses Fenster stellt seine Schrift selbst: Strg und Plus vergrößert, Strg und Minus verkleinert, Strg und 0 setzt zurück. Je größer das Fenster, desto mehr zeigen die Listen.";
let running: Promise<void> | null = null, wanted: number | null = null;
/** Mehrere Tastendrucke hintereinander ergeben eine Änderung */
function change(app: App, to: number) {
  wanted = to; saveConfig({ zoom: to });
  app.say(to ? `Schrift ${to > 0 ? "+" : ""}${to}` : "Schrift wie zum Bildschirm passend.");
  running ??= (async () => { while (wanted !== null) { const now = wanted; wanted = null; const r = await fit(now); if (r !== "ok") app.say(r === "fremd" ? FOREIGN : "Windows hat die Änderung nicht angenommen.", "bad"); } running = null; app.draw(); })();
}
/** Alt und Plus oder Minus, wo es ankommt auch mit Strg */
export function zoom(app: App, by: number) {
  if (!own() || process.env.WT_SESSION) return app.say(FOREIGN);
  change(app, by ? Math.max(-LIMIT, Math.min(LIMIT, step() + by)) : 0);
}
export async function chooseFont(app: App) {
  if (own() && loadConfig().window === "hier") { if (await app.confirm(`${FOREIGN}\n\nEin eigenes Fenster ließ sich hier nicht öffnen. Beim nächsten Start noch einmal versuchen?`, "Versuchen")) { saveConfig({ window: "eigenes" }); app.say("Der nächste Start öffnet wieder ein eigenes Fenster.", "good"); } return; }
  if (!own() || process.env.WT_SESSION) { await app.message("Schriftgröße", FOREIGN); return; }
  const now = loadConfig().zoom === "aus" ? "aus" : step(), to = await app.choose<number | "aus">("Schriftgröße", [{ label: "Passend zum Bildschirm", value: 0 }, { label: "Etwas größer", value: 1 }, { label: "Größer", value: 2 }, { label: "Sehr groß", value: 4 }, { label: "Etwas kleiner", value: -1 }, { label: "Kleiner, mehr Zeilen", value: -3 }, { label: "Wie in Windows eingestellt", value: "aus" as const }].map((x) => ({ ...x, hint: x.value === now ? "gewählt" : "" })), "Fein stellen: Alt und Plus, Alt und Minus. Gilt auch beim nächsten Start.");
  if (to === undefined) return;
  if (to === "aus") { saveConfig({ zoom: "aus" }); return app.say("Ab dem nächsten Start gilt wieder die Einstellung von Windows.", "good"); }
  change(app, to);
}
