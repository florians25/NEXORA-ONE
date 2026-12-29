import { createHash, createHmac, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { componentState, FINAL_STATUS_STATES } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { assertVersion } from "../rest.ts";
import { uptimeOf } from "./uptime.ts";

// Statusseite ohne Anmeldung, ab Werk aus. Wer die Adresse kennt, sieht nur ausdrücklich öffentliche Dienste und Meldungen.
// Das Geheimnis leitet der Server aus Kennung und Schlüssel ab, damit die Adresse jederzeit wieder angezeigt werden kann; gespeichert ist nur seine Prüfsumme.

const secretOf = (config: Config, link: string) => createHmac("sha256", config.encryptionKey).update(`status-page:${link}`).digest("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const SETTINGS = "SELECT version, status_page_enabled AS enabled, status_page_link AS link FROM itsm_settings";

const str = { type: "string" } as const, time = { type: "string", format: "date-time" } as const, list = (properties: object) => ({ type: "array", items: { type: "object", properties } }) as const;
const percent = (description: string) => ({ type: ["number", "null"], description }) as const;
/** Zugleich Filter: Was hier nicht steht, verlässt den Server nicht. */
const PUBLIC = {
  type: "object", properties: {
    company: str, overall: { ...str, description: "operational, maintenance, degraded, partial oder major" }, checkedAt: time,
    components: list({
      name: str, description: str, state: { ...str, description: "wie overall" },
      uptime: { type: ["object", "null"], description: "nur bei Diensten, die Nexora selbst überwacht", properties: { percent: percent("Verfügbarkeit der letzten 90 Tage in Prozent"), days: list({ day: { type: "string", format: "date" }, percent: percent("null: an diesem Tag nicht gemessen") }) } },
    }),
    events: list({
      kind: { ...str, description: "incident oder maintenance" }, title: str, state: { ...str, description: "investigating, identified, monitoring, resolved, scheduled, in_progress, completed oder cancelled" }, severity: str, startsAt: time, endsAt: { type: ["string", "null"], format: "date-time" }, final: { type: "boolean" },
      components: { type: "array", items: str }, updates: list({ state: str, body: str, at: time }),
    }),
  },
} as const;

async function publicView(c: Client) {
  const components = (await c.query("SELECT id, name, description FROM status_component WHERE active AND public AND partner_id IS NULL ORDER BY position, lower(name)")).rows;
  const uptime = await uptimeOf(c, components.map((k) => k.id as string));
  const events = (await c.query(
    `SELECT e.kind, e.title, e.state, e.severity, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.state = ANY($1) AS final,
       ARRAY(SELECT k.id FROM status_event_scope s JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND k.active AND k.public AND k.partner_id IS NULL ORDER BY k.position, lower(k.name)) AS ids,
       coalesce((SELECT json_agg(json_build_object('state', u.state, 'body', u.body, 'at', u.created_at) ORDER BY u.seq DESC) FROM status_event_update u WHERE u.event_id = e.id), '[]') AS updates
     FROM status_event e
     WHERE e.public AND e.published AND e.general AND (NOT e.state = ANY($1) OR coalesce(e.ends_at, e.updated_at) > now() - interval '30 days')
       -- Doppelt gesichert: Sobald die Meldung einen einzelnen Kunden betrifft, verschwindet sie
       AND NOT EXISTS (SELECT 1 FROM status_event_scope s LEFT JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND coalesce(s.partner_id, k.partner_id) IS NOT NULL)
     ORDER BY e.state = ANY($1), e.starts_at DESC LIMIT 50`, [FINAL_STATUS_STATES])).rows as { ids: string[]; kind: string; state: string; severity: string; endsAt: Date | null }[];
  return {
    company: (await c.query("SELECT name FROM tenant WHERE id = current_tenant()")).rows[0].name as string, checkedAt: new Date().toISOString(), overall: componentState(events),
    components: components.map((k) => ({ name: k.name, description: k.description, state: componentState(events.filter((e) => e.ids.includes(k.id))), uptime: uptime.get(k.id) ?? null })),
    events: events.map(({ ids, ...e }) => ({ ...e, endsAt: e.endsAt?.toISOString() ?? null, components: components.filter((k) => ids.includes(k.id)).map((k) => k.name as string) })),
  };
}

export function publicStatusRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const tags = ["itsm"], manage = { permission: "tenant.write" };
  const view = async (c: Client) => {
    const s = (await c.query(SETTINGS)).rows[0] as { version: number; enabled: boolean; link: string | null };
    return { version: s.version, enabled: s.enabled, url: s.enabled ? portalUrl(config, `status-page/${secretOf(config, s.link!)}`) : null };
  };
  app.get("/api/v1/itsm/status-page", { config: { permission: "ticket.internal" }, schema: { tags, summary: "Öffentliche Statusseite: eingeschaltet oder nicht, und ihre Adresse" } }, async (req) => db.asPrincipal(requirePrincipal(req), view));
  app.put("/api/v1/itsm/status-page", {
    config: manage, schema: { tags, summary: "Öffentliche Statusseite ein- oder ausschalten; mit renew entsteht eine neue Adresse und die alte gilt nicht mehr. Verlangt If-Match", body: { type: "object", additionalProperties: false, required: ["enabled"], properties: { enabled: { type: "boolean" }, renew: { type: "boolean" } } } },
  }, async (req) => {
    const b = req.body as { enabled: boolean; renew?: boolean };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const s = (await c.query(`${SETTINGS} FOR UPDATE`)).rows[0];
      assertVersion(req.headers["if-match"], s.version);
      const link: string | null = b.renew || (b.enabled && !s.link) ? randomUUID() : s.link;
      await c.query("UPDATE itsm_settings SET status_page_enabled = $1, status_page_link = $2, status_page_hash = $3", [b.enabled, link, link && hashOf(secretOf(config, link))]);
      return view(c);
    });
  });

  // Öffentlich, weil genau das der Zweck ist. Das Geheimnis steht hier in der Adresse, damit Überwachungen sie einfach abrufen können; das Zugriffsprotokoll lässt sie aus.
  app.get("/api/v1/public/status/:token", {
    config: { public: true, rateLimit: { max: 120, timeWindow: "1 minute" } }, logLevel: "warn",
    schema: { tags, security: [], summary: "Öffentliche Statusseite als JSON, ohne Anmeldung", params: { type: "object", required: ["token"], properties: { token: { type: "string", maxLength: 100 } } }, response: { 200: PUBLIC } },
  }, async (req, reply) => {
    void reply.header("x-robots-tag", "noindex, nofollow");
    const tenantId: string | null = (await db.pool.query("SELECT status_page_tenant($1) AS id", [hashOf((req.params as { token: string }).token)])).rows[0].id;
    if (!tenantId) throw new AppError(404, "LINK_INVALID");
    return db.asPrincipal(systemPrincipal(tenantId), publicView);
  });
}
