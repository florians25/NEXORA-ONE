import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Was das Programm auf diesem Rechner behält. Passwörter, PIN und Sitzungen gehören nicht dazu. */
export interface Config { server?: string; email?: string; register?: string; /** Bondrucker im Netz (ESC/POS) */ printer?: string; /** am Rechner eingerichteter Bondrucker (USB, Epson oder Star) */ bonPrinter?: string; bonWidth?: 80 | 58; drawer?: "epson" | "star" | "none"; /** eingerichteter Drucker für Belege, leer: Standarddrucker */ paperPrinter?: string; /** Belege gehen an den Nadeldrucker im Netz statt an den eingerichteten Drucker */ useDotMatrix?: boolean; /** Nadel- oder Textdrucker im Netz */ formPrinter?: string; formMode?: "escp" | "escp9" | "text"; formLines?: number; lockAfter?: number; /** Gestaltung der Ausdrucke */ form?: "a" | "b" | "c" | "d" | "e"; /** Schrift gegenüber der zum Fenster passenden Größe */ zoom?: number; /** Kundenanzeige mit der Kasse öffnen */ displayAuto?: boolean; /** Vorschau neben Listen */ preview?: boolean; /** eigene Menüpunkte je Person */ favorites?: Record<string, string[]> }
export const configDir = () => join(process.env.NEXORA_CONFIG_DIR ?? process.env.APPDATA ?? process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "Nexora"), file = () => join(configDir(), "terminal.json");
export const loadConfig = (): Config => { try { return JSON.parse(readFileSync(file(), "utf8")) as Config; } catch { return {}; } };
export const saveConfig = (change: Config) => { try { mkdirSync(configDir(), { recursive: true }); writeFileSync(file(), JSON.stringify({ ...loadConfig(), ...change }, null, 2)); } catch { /* ohne Merkdatei fragt das Programm beim nächsten Mal wieder */ } };
/** Passwörter gehen nur verschlüsselt über das Netz; ohne https nur auf dem eigenen Rechner */
export function address(input: string): string | null {
  if (!input.trim()) return null;
  try { const u = new URL(/^https?:\/\//.test(input.trim()) ? input.trim() : `https://${input.trim()}`); return u.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ? u.origin : null; } catch { return null; }
}
