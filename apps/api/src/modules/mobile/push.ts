import type { FastifyInstance } from "fastify";
import type { ApnsConfig } from "./apns.ts";
import { ApnsClient } from "./apns.ts";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { PermanentError, systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";

/** Ereignisse mit eigenem Text in der App (`push.<ereignis>`); alles andere erscheint als allgemeiner Hinweis. */
const KNOWN = new Set(["ticket_created", "ticket_reply", "ticket_status", "ticket_assigned", "ticket_note", "ticket_file", "sla_escalation"]);
const VALID_HOURS = 12;

/**
 * Die Mitteilung läuft über fremde Server und steht auf dem Sperrbildschirm. Sie nennt deshalb nur die Art des Ereignisses:
 * keine Namen, Nummern, Titel oder Texte. Einzelheiten lädt die App nach dem Öffnen mit eigener Anmeldung.
 */
export function pushPayload(event: string, taskId: string | null, unread: number) {
  const key = KNOWN.has(event) ? event : "general";
  return { aps: { alert: { "loc-key": `push.${key}` }, sound: "default", badge: unread, "thread-id": key }, nexora: { event: key, ...(taskId ? { ticketId: taskId } : {}) } };
}

const clients = new WeakMap<ApnsConfig, ApnsClient>();
const clientOf = (config: ApnsConfig) => clients.get(config) ?? clients.set(config, new ApnsClient(config)).get(config)!;
export const closePush = (config: Config) => { if (config.apns) clients.get(config.apns)?.close(); };

async function sendPush(job: Job, { db, config }: JobContext) {
  if (!config.apns) throw new PermanentError("Push ist nicht eingerichtet (APNS_*)");
  const system = systemPrincipal(job.tenant_id), { notification, device } = job.payload as { notification: string; device: string };
  const row = (await db.asPrincipal(system, (c) => c.query(
    `SELECT d.token, d.environment, n.event, n.task_id, n.created_at, n.read_at IS NOT NULL AS read,
            (SELECT count(*)::int FROM notification u WHERE u.user_id = n.user_id AND u.read_at IS NULL) AS unread
     FROM notification n JOIN push_device d ON d.id = $2 AND d.user_id = n.user_id WHERE n.id = $1`, [notification, device]))).rows[0];
  // Abgemeldetes Gerät, bereits gelesen oder veraltet: nichts mehr zu melden
  if (!row || row.read || Date.now() - row.created_at.getTime() > VALID_HOURS * 3_600_000) return;
  const outcome = await clientOf(config.apns).send({ token: row.token, environment: row.environment, id: job.id, payload: pushPayload(row.event, row.task_id, row.unread), expiresAt: new Date(row.created_at.getTime() + VALID_HOURS * 3_600_000) });
  if (outcome.status === "failed") throw outcome.permanent ? new PermanentError(`APNs: ${outcome.reason}`) : new Error(`APNs: ${outcome.reason}`);
  await db.asPrincipal(system, (c) => (outcome.status === "gone"
    ? c.query("DELETE FROM push_device WHERE id = $1 AND token = $2", [device, row.token])
    : c.query("UPDATE push_device SET last_sent_at = now() WHERE id = $1", [device])));
}
export const mobileJobs: Record<string, JobHandler> = { "push.send": { run: sendPush } };

export function pushRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const own = { permission: "order.internal", feature: "mobile_app" as const };
  /** Ein Ziel gehört zu einem verbundenen Gerät; eine Browsersitzung hat keines. */
  const grantOf = (grantId: string | null) => { if (!grantId) throw new AppError(403, "FORBIDDEN"); return grantId; };

  app.put("/api/v1/mobile/push-device", {
    config: own,
    schema: {
      tags: ["mobile"], summary: "Dieses Gerät für Mitteilungen anmelden; enabled=false, wenn der Betreiber keinen Versand eingerichtet hat",
      body: { type: "object", additionalProperties: false, required: ["token", "environment"], properties: { token: { type: "string", pattern: "^[0-9a-f]{64,200}$" }, environment: { type: "string", enum: ["sandbox", "production"] } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), grant = grantOf(req.auth!.grantId), b = req.body as { token: string; environment: string };
    // Ohne Versand auch keine Adresse speichern
    if (!config.apns) return { enabled: false };
    await db.asPrincipal(p, async (c) => {
      await c.query("SELECT release_push_token($1, $2)", [b.token, grant]);
      await c.query(
        `INSERT INTO push_device (tenant_id, user_id, grant_id, token, environment) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (grant_id) DO UPDATE SET token = excluded.token, environment = excluded.environment WHERE (push_device.token, push_device.environment) <> (excluded.token, excluded.environment)`,
        [p.tenantId, p.userId, grant, b.token, b.environment]);
    });
    return { enabled: true };
  });
  app.delete("/api/v1/mobile/push-device", { config: own, schema: { tags: ["mobile"], summary: "Mitteilungen auf diesem Gerät abschalten" } }, async (req, reply) => {
    const p = requirePrincipal(req), grant = grantOf(req.auth!.grantId);
    await db.asPrincipal(p, (c) => c.query("DELETE FROM push_device WHERE grant_id = $1", [grant]));
    return reply.code(204).send();
  });
}
