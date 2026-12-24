import Anthropic from "@anthropic-ai/sdk";
import type { FastifyInstance } from "fastify";
import { AI_KINDS, buildPrompt, parseAiResult, type AiInput, type AiKind, type AiPrompt } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { decrypt, encrypt, sha256 } from "../../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, pickLang, validationError } from "../../errors.ts";
import { outbound, OutboundError, parseOutboundUrl } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { searchArticles } from "../knowledge.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";

// KI-Hilfe am Ticket. Jeder Aufruf: Vorschau der Daten, ausdrückliches Senden, Protokoll, Entwurf. Das Modell erhält keine Werkzeuge und löst nichts aus.
const CLAUDE = "https://api.anthropic.com", TIMEOUT = 120_000, MAX_BYTES = 1024 * 1024, MAX_TOKENS = 16_000;
interface Answer { text: string; inputTokens: number | null; outputTokens: number | null }
interface Target { model: string; key: string; baseUrl: string }
type Provider = (config: Config, target: Target, prompt: AiPrompt) => Promise<Answer>;
/** Kurzer Grund für das Protokoll; nie Inhalte oder Schlüssel */
class ProviderError extends Error {}

/** Claude-API über das offizielle SDK; der Netzzugriff läuft durch denselben Schutz wie Webhooks. */
const claude: Provider = async (config, target, prompt) => {
  const client = new Anthropic({
    apiKey: target.key, authToken: null, baseURL: target.baseUrl, maxRetries: 0, timeout: TIMEOUT,
    fetch: async (input, init) => {
      const res = await outbound(config, String(input), { method: init?.method ?? "POST", headers: Object.fromEntries(new Headers(init?.headers)), body: String(init?.body ?? ""), timeoutMs: TIMEOUT, maxBytes: MAX_BYTES });
      return new Response(res.body, { status: res.status, headers: { "content-type": res.headers["content-type"] ?? "application/json", ...(res.headers["request-id"] ? { "request-id": res.headers["request-id"] } : {}) } });
    },
  });
  let message;
  try {
    message = await client.messages.create({
      model: target.model, max_tokens: MAX_TOKENS, system: prompt.system, messages: [{ role: "user", content: prompt.user }], ...(prompt.schema ? { output_config: { format: { type: "json_schema" as const, schema: prompt.schema } } } : {}),
    });
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionError) throw new ProviderError(e.cause instanceof OutboundError ? e.cause.message : "Verbindung fehlgeschlagen");
    if (e instanceof Anthropic.APIError) throw new ProviderError(`HTTP ${e.status ?? "?"}`);
    throw e;
  }
  // Abgelehnte, abgeschnittene oder nicht schemagerechte Antworten sind kein Entwurf
  if (message.stop_reason !== "end_turn") throw new ProviderError(`Antwort unvollständig (${message.stop_reason ?? "unbekannt"})`);
  return { text: message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""), inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
};
/** Selbst betriebene Adresse mit OpenAI-kompatibler Schnittstelle */
const compatible: Provider = async (config, target, prompt) => {
  const res = await outbound(config, `${target.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    headers: { "content-type": "application/json", ...(target.key ? { authorization: `Bearer ${target.key}` } : {}) }, timeoutMs: TIMEOUT, maxBytes: MAX_BYTES,
    // Ein Schema versteht nicht jeder Server; die Form steht deshalb im Auftrag und wird hier geprüft
    body: JSON.stringify({ model: target.model, stream: false, messages: [{ role: "system", content: prompt.schema ? `${prompt.system}\nAntworte ausschließlich mit einem JSON-Objekt nach diesem Schema: ${JSON.stringify(prompt.schema)}` : prompt.system }, { role: "user", content: prompt.user }] }),
  });
  if (res.status !== 200) throw new ProviderError(`HTTP ${res.status}`);
  let data: { choices?: { message?: { content?: unknown }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  try { data = JSON.parse(res.body); } catch { throw new ProviderError("Antwort ist kein JSON"); }
  const choice = data.choices?.[0];
  if (typeof choice?.message?.content !== "string" || (choice.finish_reason && choice.finish_reason !== "stop")) throw new ProviderError("Antwort unvollständig");
  const count = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
  return { text: choice.message.content, inputTokens: count(data.usage?.prompt_tokens), outputTokens: count(data.usage?.completion_tokens) };
};
const PROVIDERS: Record<string, Provider> = { claude, compatible };

const keyContext = (tenantId: string) => `${tenantId}:ai:key`;
const addressOf = (s: { provider: string; base_url: string }, config: Config) => (s.provider === "claude" ? config.claudeUrl ?? CLAUDE : s.base_url);
const usage = async (c: Client): Promise<number> => (await c.query("SELECT count(*)::int AS n FROM ai_request WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin'")).rows[0].n;
const active = async (c: Client) => { const s = (await c.query("SELECT * FROM ai_settings")).rows[0]; if (!s?.enabled) throw new AppError(409, "AI_OFF"); return s; };

async function collect(c: Client, p: Principal, id: string, kind: AiKind, language: "de" | "en", internalNotes: boolean): Promise<{ input: AiInput; partnerId: string; articles: { id: string; title: string }[] }> {
  // Rechte der fragenden Person: Zeilenrechte des Mandanten, interne Notizen nur mit Freigabe
  const t = (await c.query("SELECT id, partner_id, number, type, title, description, status, priority FROM task WHERE id = $1", [id])).rows[0];
  if (!t) throw new AppError(404, "NOT_FOUND");
  const messages = (await c.query("SELECT visibility, from_customer, body, created_at FROM task_message WHERE task_id = $1 AND ($2 OR visibility = 'public') ORDER BY seq DESC LIMIT 20", [id, internalNotes && kind !== "reply"])).rows.reverse();
  const input: AiInput = {
    kind, language, ticket: { number: t.number, type: t.type, title: t.title, description: t.description, status: t.status, priority: t.priority, messages: messages.map((m) => ({ from: m.visibility === "internal" ? "internal" : m.from_customer ? "customer" : "staff", at: m.created_at.toISOString(), text: m.body })) },
  };
  let articles: { id: string; title: string }[] = [];
  if (kind === "classify") input.categories = (await c.query("SELECT id, name FROM ticket_category WHERE active ORDER BY name LIMIT 200")).rows;
  if (kind === "knowledge") {
    if (!p.permissions.has("knowledge.read")) throw new AppError(403, "FORBIDDEN");
    articles = (await searchArticles(c, `${t.title} ${t.description}`.slice(0, 500), {}, true, 5)).map((a: { id: string; title: string }) => ({ id: a.id, title: a.title }));
    if (!articles.length) throw new AppError(409, "AI_NO_ARTICLES");
    const texts = new Map((await c.query("SELECT a.id, v.body FROM kb_article a JOIN kb_version v ON v.article_id = a.id AND v.no = a.published_no WHERE a.id = ANY($1)", [articles.map((a) => a.id)])).rows.map((r) => [r.id, r.body]));
    input.articles = articles.map((a) => ({ ...a, text: texts.get(a.id) ?? "" }));
  }
  return { input, partnerId: t.partner_id, articles };
}
/** Prüfsumme über Ziel und Inhalt: gesendet wird nur, was in der Vorschau stand. */
const digest = (s: { provider: string; model: string }, host: string, prompt: AiPrompt) => sha256(JSON.stringify([s.provider, s.model, host, prompt.system, prompt.user]));

export function assistantRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const tags = ["assistant"], use = { permission: "ai.use" }, manage = { permission: "tenant.write" };
  const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
  const build = async (c: Client, p: Principal, id: string, kind: AiKind, language: "de" | "en") => {
    const s = await active(c), { input, partnerId, articles } = await collect(c, p, id, kind, language, s.include_internal && p.permissions.has("ticket.internal"));
    const prompt = buildPrompt(input, { email: s.redact_email, phone: s.redact_phone, iban: s.redact_iban }), host = new URL(addressOf(s, config)).host;
    return { s, input, partnerId, articles, prompt, host, digest: digest(s, host, prompt) };
  };
  const kindBody = { kind: { type: "string", enum: AI_KINDS }, language: { type: "string", enum: ["de", "en"] } } as const;

  app.get("/api/v1/ai/status", { config: use, schema: { tags, summary: "Ist die KI-Hilfe eingeschaltet, und wohin gehen Daten?" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const s = (await c.query("SELECT * FROM ai_settings")).rows[0];
    return s?.enabled ? { enabled: true, provider: s.provider, host: new URL(addressOf(s, config)).host, used: await usage(c), limit: s.monthly_requests } : { enabled: false };
  }));
  app.post("/api/v1/ai/tickets/:id/preview", { config: use, schema: { tags, summary: "Zeigt genau, was gesendet würde. Sendet nichts", params: idParams, body: body(kindBody, ["kind"]) } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { kind: AiKind; language?: "de" | "en" }, language = b.language ?? pickLang(req.headers["accept-language"]);
    return db.asPrincipal(p, async (c) => {
      const x = await build(c, p, idOf(req), b.kind, language);
      return { kind: b.kind, language, provider: x.s.provider, host: x.host, model: x.s.model, system: x.prompt.system, user: x.prompt.user, redactions: x.prompt.redactions, internal: x.input.ticket.messages.filter((m) => m.from === "internal").length, digest: x.digest, used: await usage(c), limit: x.s.monthly_requests };
    });
  });
  app.post("/api/v1/ai/tickets/:id/run", { config: { ...use, rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { tags, summary: "Sendet die geprüfte Vorschau. Das Ergebnis ist ein Entwurf und ändert nichts", params: idParams, body: body({ ...kindBody, digest: { type: "string", maxLength: 64 } }, ["kind", "language", "digest"]) } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { kind: AiKind; language: "de" | "en"; digest: string };
    const x = await db.asPrincipal(p, async (c) => {
      // Sperre der Einstellungen reiht gleichzeitige Anfragen, damit das Kontingent hält
      await c.query("SELECT 1 FROM ai_settings FOR UPDATE");
      const y = await build(c, p, idOf(req), b.kind, b.language);
      if (y.digest !== b.digest) throw new AppError(409, "AI_PREVIEW_CHANGED");
      if ((await usage(c)) >= y.s.monthly_requests) throw new AppError(409, "AI_QUOTA");
      const { rows } = await c.query("INSERT INTO ai_request (tenant_id, partner_id, task_id, kind, provider, host, model, sent, redactions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
        [p.tenantId, y.partnerId, idOf(req), b.kind, y.s.provider, y.host, y.s.model, `${y.prompt.system}\n\n${y.prompt.user}`, y.prompt.redactions]);
      return { ...y, requestId: rows[0].id as string };
    });
    // Der Aufruf läuft außerhalb der Datenbanktransaktion
    let answer: Answer | null = null, error = "";
    try {
      const key = x.s.api_key ? decrypt(x.s.api_key, config.encryptionKey, keyContext(p.tenantId)) : "";
      answer = await PROVIDERS[x.s.provider]!(config, { model: x.s.model, key, baseUrl: addressOf(x.s, config) }, x.prompt);
    } catch (e) {
      if (!(e instanceof ProviderError || e instanceof OutboundError)) req.log.error({ reason: (e as Error).name }, "KI-Aufruf gestört");
      error = e instanceof ProviderError || e instanceof OutboundError ? e.message : "Interner Fehler";
    }
    const result = answer && parseAiResult(x.input, answer.text);
    if (answer && !result) error = "Antwort nicht verwertbar";
    await db.asPrincipal(p, (c) => c.query("UPDATE ai_request SET status = $2, error = $3, result = $4, input_tokens = $5, output_tokens = $6 WHERE id = $1", [x.requestId, result ? "done" : "failed", error, result ? JSON.stringify(result) : null, answer?.inputTokens ?? null, answer?.outputTokens ?? null]));
    if (!result) throw new AppError(502, "AI_FAILED", { hint: error });
    return {
      id: x.requestId, ...result, ...(result.kind === "knowledge" ? { sources: x.articles.filter((a) => result.sources.includes(a.id)) } : {}),
      ...(result.kind === "classify" ? { categoryName: x.input.categories?.find((k) => k.id === result.categoryId)?.name ?? "" } : {}),
    };
  });
  app.post("/api/v1/ai/requests/:id/used", { config: use, schema: { tags, summary: "Hält fest, ob ein Mensch den eigenen Entwurf übernommen hat", params: idParams, body: body({ used: { type: "boolean" } }, ["used"]) } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => { if (!(await c.query("UPDATE ai_request SET used = $2 WHERE id = $1 AND user_id = $3 AND status = 'done'", [idOf(req), (req.body as { used: boolean }).used, p.userId])).rowCount) throw new AppError(404, "NOT_FOUND"); });
    return reply.code(204).send();
  });

  const VIEW = `SELECT version, enabled, provider, base_url AS "baseUrl", model, api_key IS NOT NULL AS "hasKey", redact_email AS "redactEmail", redact_phone AS "redactPhone", redact_iban AS "redactIban", include_internal AS "includeInternal", monthly_requests AS "monthlyRequests", accepted_by_name AS "acceptedByName", accepted_at AS "acceptedAt" FROM ai_settings`;
  app.get("/api/v1/ai/settings", { config: manage, schema: { tags, summary: "Einstellungen der KI-Hilfe; der Schlüssel wird nie ausgeliefert" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      ...(await c.query(VIEW)).rows[0], used: await usage(c), claudeHost: new URL(config.claudeUrl ?? CLAUDE).host,
      owner: Boolean((await c.query("SELECT 1 FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = $1 AND r.key = 'owner'", [p.membershipId])).rowCount),
    }));
  });
  app.put("/api/v1/ai/settings", {
    config: manage, schema: { tags, summary: "KI-Hilfe einrichten; nur Inhaber. Verlangt If-Match", body: body({
      enabled: { type: "boolean" }, provider: { type: "string", enum: ["claude", "compatible"] }, baseUrl: { type: "string", maxLength: 500 }, model: { type: "string", maxLength: 200 }, apiKey: { type: ["string", "null"], maxLength: 500 }, accept: { type: "boolean" },
      redactEmail: { type: "boolean" }, redactPhone: { type: "boolean" }, redactIban: { type: "boolean" }, includeInternal: { type: "boolean" }, monthlyRequests: { type: "integer", minimum: 0, maximum: 100_000 },
    }, ["enabled", "provider", "baseUrl", "model", "redactEmail", "redactPhone", "redactIban", "includeInternal", "monthlyRequests"]) },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { enabled: boolean; provider: string; baseUrl: string; model: string; apiKey?: string | null; accept?: boolean; redactEmail: boolean; redactPhone: boolean; redactIban: boolean; includeInternal: boolean; monthlyRequests: number };
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT * FROM ai_settings FOR UPDATE")).rows[0];
      assertVersion(req.headers["if-match"], s.version);
      const url = b.provider === "compatible" && b.baseUrl.trim() ? parseOutboundUrl(b.baseUrl, config) : null, address = b.provider === "compatible" ? url?.href.replace(/\/+$/, "") ?? "" : "";
      const issues = [];
      if (b.provider === "compatible" && (b.baseUrl.trim() || b.enabled) && !url) issues.push({ field: "baseUrl", code: "OUTBOUND_URL" });
      if (b.enabled && !b.model.trim()) issues.push({ field: "model", code: "REQUIRED" });
      // Ein Schlüssel gilt nur für das Ziel, für das er eingetragen wurde
      const moved = b.provider !== s.provider || address !== s.base_url, fresh = b.apiKey?.trim();
      const key = fresh ? encrypt(fresh, config.encryptionKey, keyContext(p.tenantId)) : b.apiKey === null || moved ? null : s.api_key;
      if (b.enabled && b.provider === "claude" && !key) issues.push({ field: "apiKey", code: "AI_KEY_MISSING" });
      // Neues Ziel oder mehr Daten verlangt eine neue Einwilligung
      const wider = moved || (b.includeInternal && !s.include_internal) || (!b.redactEmail && s.redact_email) || (!b.redactPhone && s.redact_phone) || (!b.redactIban && s.redact_iban);
      const accepted = b.accept ? "now" : wider ? "reset" : "keep";
      if (b.enabled && (accepted === "reset" || (accepted === "keep" && !s.accepted_at) || (!s.enabled && !b.accept))) issues.push({ field: "accept", code: "AI_CONSENT" });
      if (issues.length) throw validationError(issues);
      await c.query(
        `UPDATE ai_settings SET enabled = $1, provider = $2, base_url = $3, model = $4, api_key = $5, redact_email = $6, redact_phone = $7, redact_iban = $8, include_internal = $9, monthly_requests = $10,
           accepted_at = CASE $11 WHEN 'now' THEN now() WHEN 'reset' THEN NULL ELSE accepted_at END, accepted_by_name = CASE $11 WHEN 'now' THEN (SELECT display_name FROM app_user WHERE id = $12) WHEN 'reset' THEN '' ELSE accepted_by_name END WHERE tenant_id = $13`,
        [b.enabled, b.provider, address, b.model.trim(), key, b.redactEmail, b.redactPhone, b.redactIban, b.includeInternal, b.monthlyRequests, accepted, p.userId, p.tenantId]);
      if (key !== s.api_key) await audit(c, p.tenantId, p.userId, "secret_changed", "ai_settings", s.id);
      return (await c.query(VIEW)).rows[0];
    });
  });
  app.get("/api/v1/ai/requests", { config: manage, schema: { tags, summary: "Protokoll: was wann von wem wohin ging, höchstens 90 Tage" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT r.id, r.task_id AS "ticketId", t.number, r.user_name AS "userName", r.kind, r.provider, r.host, r.model, r.sent, r.redactions, r.status, r.error, r.input_tokens AS "inputTokens", r.output_tokens AS "outputTokens", r.used, r.created_at AS "createdAt" FROM ai_request r JOIN task t ON t.id = r.task_id ORDER BY r.created_at DESC LIMIT 200`)).rows,
  })));
}
