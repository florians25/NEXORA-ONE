import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";

/** Was ./nexora in infra/wartung/status.json hinterlegt */
interface StatusFile { state?: string; at?: string; since?: string; text?: string }
export interface MaintenanceNotice { state: "none" | "planned"; at: string | null; text: string }
/** So lange gilt eine Ankündigung ohne Lebenszeichen, z. B. nach abgebrochenem Update */
const STALE = 60 * 60_000;
/** Danach meldet die Betriebsüberwachung den Ausfall trotz Wartung: Sie wurde wohl vergessen */
const FORGOTTEN = 2 * 60 * 60_000;
const NONE: MaintenanceNotice = { state: "none", at: null, text: "" };

/** Angekündigte Wartung. Läuft sie schon, antwortet der Proxy anstelle der Anwendung. */
export async function maintenanceNotice(dir: string | undefined, now = Date.now()): Promise<MaintenanceNotice> {
  if (!dir) return NONE;
  let s: StatusFile | null;
  try { s = JSON.parse(await readFile(join(dir, "status.json"), "utf8")) as StatusFile | null; } catch { return NONE; }
  if (s?.state !== "planned") return NONE;
  const at = Date.parse(s.at ?? ""), text = typeof s.text === "string" ? s.text.slice(0, 300) : "";
  if (at > now) return { state: "planned", at: new Date(at).toISOString(), text };
  return now - (at || Date.parse(s.since ?? "") || 0) < STALE ? { state: "planned", at: null, text } : NONE;
}

/** Läuft gerade eine Wartung? Dann ist der Stillstand gewollt und keine Störung. */
export const maintenanceActive = (dir: string | undefined, now = Date.now()): Promise<boolean> =>
  dir ? stat(join(dir, "aktiv")).then((s) => now - s.mtimeMs < FORGOTTEN, () => false) : Promise.resolve(false);

export function maintenancePlugin(app: FastifyInstance, config: Config) {
  // Ohne Anmeldung: Der Hinweis gehört auch auf die Anmeldeseite
  app.get("/api/v1/maintenance", {
    config: { public: true, rateLimit: false }, logLevel: "warn", schema: { tags: ["system"], summary: "Angekündigte Wartung; während der Wartung antwortet der Proxy mit 503 MAINTENANCE" },
  }, () => maintenanceNotice(config.maintenanceDir));
}
