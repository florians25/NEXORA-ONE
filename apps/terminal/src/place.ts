import { execFile } from "node:child_process";

// Die Kundenanzeige auf den zweiten Bildschirm setzen. Edge rechnet Lagen in Punkten, Windows in Pixeln; bei verschiedener Skalierung der
// Bildschirme landet ein Fenster deshalb leicht auf dem falschen. Darum rückt Windows selbst es zurecht, sobald es offen ist.

/** Fester Text ohne Eingaben von außen. Ausgabe: none (nur ein Bildschirm), ok oder missing (kein Fenster gefunden) */
export const SOURCE = `using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class NexoraPlace {
  [StructLayout(LayoutKind.Sequential)] struct R { public int L, T, Rt, B; }
  [StructLayout(LayoutKind.Sequential)] struct M { public int Size; public R All, Work; public int Flags; }
  delegate bool Win(IntPtr h, IntPtr p); delegate bool Mon(IntPtr m, IntPtr dc, IntPtr r, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Win f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, Mon f, IntPtr p);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref M i);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern void keybd_event(byte k, byte s, uint f, UIntPtr x);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  static List<R> Screens(bool primary) { var l = new List<R>(); EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, d, r, p) => { var i = new M(); i.Size = Marshal.SizeOf(i); if (GetMonitorInfo(m, ref i) && ((i.Flags & 1) != 0) == primary) l.Add(i.All); return true; }, IntPtr.Zero); return l; }
  static IntPtr Find(bool customer) {
    IntPtr hit = IntPtr.Zero;
    EnumWindows((h, p) => { if (!IsWindowVisible(h)) return true; var c = new StringBuilder(100); var t = new StringBuilder(300); GetClassName(h, c, 100); GetWindowText(h, t, 300); string s = t.ToString();
      if (c.ToString() == "Chrome_WidgetWin_1" && s.StartsWith("Nexora One") && s.Contains("Kundenanzeige") == customer) { hit = h; return false; } return true; }, IntPtr.Zero);
    return hit;
  }
  public static string Place(bool primary) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    var screens = Screens(primary); if (screens.Count == 0) return "none";
    var to = screens[0]; int still = 0; bool seen = false;
    for (int n = 0; n < 80 && still < 4; n++) {
      Thread.Sleep(250); IntPtr h = Find(true); if (h == IntPtr.Zero) continue;
      seen = true; R r; GetWindowRect(h, out r);
      if (r.L == to.L && r.T == to.T && r.Rt == to.Rt && r.B == to.B) { still++; continue; }
      still = 0; SetWindowPos(h, IntPtr.Zero, to.L, to.T, to.Rt - to.L, to.B - to.T, 0x0034);
    }
    // Die Tasten gehören weiter der Kasse. Windows gibt den Vordergrund nur nach einer Taste her; Alt allein bewirkt sonst nichts.
    IntPtr desk = Find(false);
    if (seen && desk != IntPtr.Zero && GetForegroundWindow() != desk) { keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(desk); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
    return seen ? "ok" : "missing";
  }
}`;
const powershell = (command: string, timeout: number, input?: string): Promise<string> => new Promise((resolve) => {
  if (process.platform !== "win32") { resolve(""); return; }
  const p = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { timeout, windowsHide: true }, (e, out) => { resolve(e ? "" : out); });
  p.stdin?.on("error", () => undefined); p.stdin?.end(input ?? "");
});
/** Der Bildschirm neben dem Hauptbildschirm; nur Windows nennt ihn */
export const secondScreen = (out: string) => { const m = /^False (-?\d+) (-?\d+) *$/m.exec(out.replace(/\r/g, "")); return m ? { x: Number(m[1]), y: Number(m[2]) } : null; };
/** null: Windows meldet nur einen Bildschirm. Zeigen beide dasselbe Bild, zählt das als einer. */
export const findScreen = async (): Promise<{ x: number; y: number } | null> => secondScreen(await powershell("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { \"$($_.Primary) $($_.Bounds.X) $($_.Bounds.Y)\" }", 15_000));
export const place = (primary = false): Promise<string> => powershell(`Add-Type -TypeDefinition ([Console]::In.ReadToEnd()); [NexoraPlace]::Place($${primary})`, 60_000, SOURCE).then((s) => s.trim());
