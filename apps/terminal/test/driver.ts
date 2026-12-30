import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { startTestSystem, type TestSystem } from "../../api/test/harness.ts";
import { Api } from "../src/api.ts";
import { App } from "../src/app.ts";
import { saveConfig } from "../src/config.ts";
import { parseKeys } from "../src/keys.ts";
import { Desk } from "../src/start.ts";
import { step } from "../src/tty.ts";

export const PASSWORD = "Demo-Zugang-2026!";
const F: Record<string, string> = { F1: "\x1bOP", F2: "\x1bOQ", F3: "\x1bOR", F4: "\x1bOS", F5: "\x1b[15~", F6: "\x1b[17~", F7: "\x1b[18~", F8: "\x1b[19~", F9: "\x1b[20~", F10: "\x1b[21~", F11: "\x1b[23~", F12: "\x1b[24~", ENTER: "\r", ESC: "\x1b", DOWN: "\x1b[B", UP: "\x1b[A", RIGHT: "\x1b[C", LEFT: "\x1b[D", DEL: "\x1b[3~", END: "\x1b[F", "S-F1": "\x1b[1;2P", "S-F2": "\x1b[1;2Q", "S-F3": "\x1b[1;2R", "S-F5": "\x1b[15;2~", "S-F8": "\x1b[19;2~" };

/** Echte Schnittstelle auf eigenem Port, eigene Datenbank, eigener Merkordner */
export async function startSystem() {
  const dir = mkdtempSync(join(tmpdir(), "nexora-terminal-"));
  Object.assign(process.env, { NEXORA_CONFIG_DIR: dir, NEXORA_DOCUMENTS_DIR: dir, NEXORA_NO_VIEWER: "1" });
  const sys = await startTestSystem();
  await sys.app.listen({ host: "127.0.0.1", port: 0 });
  const url = `http://127.0.0.1:${(sys.app.server.address() as AddressInfo).port}`;
  return { sys, url, dir, stop: async () => { await sys.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
export type { TestSystem };

/** Laufende Anfragen. Manche lädt das Programm nach, ohne die Tastatur zu sperren; feste Wartezeiten reichen dafür auf langsamen Rechnern nicht. */
let open = 0;
const send = globalThis.fetch;
globalThis.fetch = async (...a: Parameters<typeof send>) => { open++; try { return await send(...a); } finally { open--; } };

/** Bedient das Programm wie ein Mensch: Tasten hinein, Bildschirm heraus */
export class Person {
  app: App; desk: Desk;
  constructor(url: string, width = 100, height = 32) { saveConfig({ email: "" }); this.app = new App(new Api(url), width, height); this.desk = new Desk(this.app); void this.desk.run(); }
  /** `F2`, `ENTER` … sind Tasten, alles andere wird getippt */
  async press(...keys: string[]) { for (const k of keys) { for (const key of parseKeys(F[k] ?? k)) await step(this.app, key); await this.rest(); } return this.text; }
  /** Wartet, bis nichts mehr lädt */
  async rest() { for (let calm = 0; calm < 3; calm = this.app.busy || open ? 0 : calm + 1) await new Promise((r) => { setTimeout(r, 4); }); }
  async signIn(email: string, password = PASSWORD) { await this.rest(); await this.press(email, "ENTER", password, "ENTER"); return this.until("Hauptmenü"); }
  /** Was nachlädt, ohne die Tastatur zu sperren */
  async until(text: string) { for (const end = Date.now() + 60_000; Date.now() < end && !this.text.includes(text);) await new Promise((r) => { setTimeout(r, 20); }); return this.see(text); }
  get text() { return this.app.screen.text(); }
  /** Wählt in einem Auswahlfenster den Punkt mit diesem Anfang */
  async choose(text: string) {
    for (let i = 0; i < 40; i++) {
      const m = this.text.split("\n").map((l) => /║ ([0-9A-Z]) {2}(.*)/.exec(l)).find((x) => x?.[2]!.startsWith(text));
      if (m) return this.press(m[1]!.toLowerCase());
      await this.press("DOWN");
    }
    throw new Error(`Nicht zur Wahl: ${text}\n${this.text}`);
  }
  /** Zeile mit der Schreibmarke */
  get focus() { const c = this.app.screen.cursor; return c ? this.text.split("\n")[c.y] ?? "" : ""; }
  get status() { return this.app.status.text; }
  see(...parts: (string | RegExp)[]) { for (const p of parts) if (typeof p === "string" ? !this.text.includes(p) : !p.test(this.text)) throw new Error(`Nicht zu sehen: ${p}\n${this.text}`); return this.text; }
  /** Zurück ins Hauptmenü, offene Fenster verwerfen */
  async home() { for (let i = 0; i < 12 && this.app.stack.length > 1; i++) { await this.press("ESC"); if (this.text.includes("J = ")) await this.press("j"); } return this; }
}
