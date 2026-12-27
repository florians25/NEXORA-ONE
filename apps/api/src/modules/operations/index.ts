import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { requirePrincipal } from "../auth.ts";
import { effectiveMode, loadSettings } from "../communication/mail.ts";
import { buildInfo } from "../../version.ts";
import { WORKER_SILENT_MINUTES } from "./health.ts";
import { maintenancePlugin } from "./maintenance.ts";
import { watchState } from "./monitor.ts";
import { retentionSettings } from "./retention.ts";

/** Systemzustand und Löschfristen. Der Zustand von Sicherung und Speicher stammt aus der Betriebsüberwachung, nicht aus eigenen Annahmen. */
export async function operationsPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  retentionSettings(app, { db });
  maintenancePlugin(app, config);
  app.get("/api/v1/system", {
    config: { permission: "system.read" }, schema: { tags: ["system"], summary: "Systemzustand: Sicherung, zweiter Ort, Speicher, Aufgaben, Version und Störungen" },
  }, async (req) => {
    const watch = await watchState(config);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const pulse = (await c.query("SELECT at FROM worker_pulse")).rows[0].at as Date, s = watch?.state;
      return {
        ...buildInfo, at: new Date(),
        // null = keine Betriebsüberwachung eingerichtet; dann gibt es auch keine Angaben zu Sicherung und Speicher
        watch: watch && { at: s?.at ?? null, ok: watch.fresh },
        backup: s?.backup ?? null, offsite: s ? { type: s.offsite.type, last: s.offsite.last, success: s.offsite.success } : null, disk: s?.disk ?? null, webhook: s?.webhook ?? null, ping: s?.ping ?? null,
        worker: { at: pulse, ok: Date.now() - pulse.getTime() < WORKER_SILENT_MINUTES * 60_000 },
        mail: { mode: effectiveMode(await loadSettings(c), config), lastSentAt: (await c.query("SELECT max(sent_at) AS at FROM mail_outbound")).rows[0].at },
        jobs: (await c.query(
          `SELECT kind, count(*) FILTER (WHERE status IN ('queued', 'running'))::int AS waiting, count(*) FILTER (WHERE status = 'failed')::int AS failed, max(finished_at) FILTER (WHERE status = 'done') AS "lastDone",
                  min(run_at) FILTER (WHERE status = 'queued' AND run_at < now()) AS "waitingSince" FROM job GROUP BY kind ORDER BY 3 DESC, 2 DESC, kind`)).rows,
        alerts: (await c.query(
          `SELECT id, kind, subject, detail, since, resolved_at AS "resolvedAt" FROM system_alert WHERE notified_at IS NOT NULL ORDER BY (resolved_at IS NULL) DESC, since DESC, id LIMIT 100`)).rows,
      };
    });
  });
}
