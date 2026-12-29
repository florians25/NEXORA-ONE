import { createHash, createHmac, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError, pickLang } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { loadSettings } from "../communication/mail.ts";
import { pick } from "../communication/notify.ts";
import { assertVersion } from "../rest.ts";
import { askSubscriber, canSubscribe } from "./status-mail.ts";
import { OVERVIEW, overview, PUBLIC_AUDIENCE, PUBLIC_EVENT, statusViews } from "./status-view.ts";
import { STATE_TEXT } from "./status.ts";

// Statusseite ohne Anmeldung, ab Werk aus. Wer die Adresse kennt, sieht nur ausdrücklich öffentliche Dienste und Meldungen.
// Das Geheimnis leitet der Server aus Kennung und Schlüssel ab, damit die Adresse jederzeit wieder angezeigt werden kann; gespeichert ist nur seine Prüfsumme.

const secretOf = (config: Config, link: string) => createHmac("sha256", config.encryptionKey).update(`status-page:${link}`).digest("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const SETTINGS = "SELECT version, status_page_enabled AS enabled, status_page_link AS link FROM itsm_settings";

const PUBLIC = {
  type: "object", properties: {
    company: { type: "string" }, checkedAt: { type: "string", format: "date-time" }, subscribe: { type: "boolean", description: "Meldungen lassen sich per E-Mail abonnieren" }, ...OVERVIEW,
  },
} as const;
const nameOf = async (c: Client) => (await c.query("SELECT name FROM tenant WHERE id = current_tenant()")).rows[0].name as string;

const xml = (text: string) => text.replace(/[^\t\n\r -\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** Atom nach RFC 4287: je Stand ein Eintrag, damit Leseprogramme auch Fortschreibungen melden */
async function feed(c: Client, page: string, self: string, lang: MailLanguage): Promise<string> {
  const { rows } = await c.query(
    `SELECT u.id, u.state, u.body, u.created_at AS at, e.title FROM status_event_update u JOIN status_event e ON e.id = u.event_id WHERE ${PUBLIC_EVENT} ORDER BY u.seq DESC LIMIT 50`);
  const company = await nameOf(c), title = `${lang === "en" ? "Service status" : "Status der Dienste"} · ${company}`;
  const newest = (rows[0]?.at as Date | undefined ?? new Date()).toISOString();
  return [
    '<?xml version="1.0" encoding="utf-8"?>', `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${lang}">`, `<id>${xml(self)}</id>`, `<title>${xml(title)}</title>`, `<updated>${newest}</updated>`, `<author><name>${xml(company)}</name></author>`,
    `<link rel="self" type="application/atom+xml" href="${xml(self)}"/>`, `<link rel="alternate" type="text/html" href="${xml(page)}"/>`,
    ...rows.map((r) => `<entry><id>urn:uuid:${r.id as string}</id><title>${xml(`${pick(STATE_TEXT[r.state as string], lang, r.state as string)}: ${r.title as string}`)}</title><updated>${(r.at as Date).toISOString()}</updated><link rel="alternate" type="text/html" href="${xml(page)}"/><content type="text">${xml(r.body as string)}</content></entry>`),
    "</feed>", "",
  ].join("\n");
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
  const P = "/api/v1/public/status/:token", params = { type: "object", required: ["token"], properties: { token: { type: "string", maxLength: 100 } } } as const;
  const open = { config: { public: true, rateLimit: { max: 120, timeWindow: "1 minute" } }, logLevel: "warn" as const, schema: { tags, security: [], params } };
  const tokenOf = (req: { params: unknown }) => (req.params as { token: string }).token;
  async function viaPage<T>(req: { params: unknown }, fn: (c: Client, tenantId: string) => Promise<T>): Promise<T> {
    const tenantId: string | null = (await db.pool.query("SELECT status_page_tenant($1) AS id", [hashOf(tokenOf(req))])).rows[0].id;
    if (!tenantId) throw new AppError(404, "LINK_INVALID");
    return db.asPrincipal(systemPrincipal(tenantId), (c) => fn(c, tenantId));
  }
  void app.register(async (pages) => {
    pages.addHook("onRequest", async (_req, reply) => { void reply.header("x-robots-tag", "noindex, nofollow"); });
    pages.get(P, { ...open, schema: { ...open.schema, summary: "Öffentliche Statusseite als JSON, ohne Anmeldung", response: { 200: PUBLIC } } }, (req) => viaPage(req, async (c) => ({
      company: await nameOf(c), checkedAt: new Date().toISOString(), subscribe: canSubscribe(await loadSettings(c), config), ...await overview(c, PUBLIC_AUDIENCE),
    })));
    statusViews(pages, P, "Öffentliche Statusseite", open, (req, fn) => viaPage(req, (c) => fn(c, PUBLIC_AUDIENCE)));
    pages.get(`${P}/feed`, { ...open, schema: { ...open.schema, summary: "Öffentliche Statusseite: Meldungen als Atom-Feed" } }, async (req, reply) => {
      const origin = config.portalAddress ?? config.publicUrl, self = new URL(`/api/v1/public/status/${tokenOf(req)}/feed`, origin).href;
      const text = await viaPage(req, (c) => feed(c, portalUrl(config, `status-page/${tokenOf(req)}`), self, pickLang(req.headers["accept-language"])));
      return reply.type("application/atom+xml; charset=utf-8").send(text);
    });
    // Immer dieselbe Antwort: Ob eine Adresse schon angemeldet ist, bleibt offen
    pages.post(`${P}/subscription`, {
      ...open, config: { public: true, rateLimit: { max: 5, timeWindow: "10 minutes" } },
      schema: { ...open.schema, summary: "Meldungen per E-Mail bestellen; wirksam erst nach Bestätigung aus der E-Mail", body: { type: "object", additionalProperties: false, required: ["email", "language"], properties: { email: { type: "string", minLength: 1, maxLength: 254 }, language: { type: "string", enum: ["de", "en"] } } } },
    }, async (req, reply) => {
      const { email, language } = req.body as { email: string; language: MailLanguage };
      await viaPage(req, (c, tenantId) => askSubscriber(c, config, tenantId, email, language));
      return reply.code(202).send({ accepted: true });
    });
  });
}
