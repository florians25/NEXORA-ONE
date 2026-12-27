import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../../config.ts";
import { encrypt, decrypt, newToken, safeEqual, sha256 } from "../../crypto.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { outbound, OutboundError, parseOutboundUrl } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { findCallers } from "./calls.ts";
import { addFollowUp } from "./follow-ups.ts";

const tags = ["desk"];
/** So lange gilt ein Klingeln ohne weitere Meldung; manche Telefone melden das Ende nicht. */
const RINGING = "2 minutes";
const KEPT = "12 hours";
const EVENTS = ["ringing", "answered", "ended", "missed"] as const;
type EventName = (typeof EVENTS)[number];
interface PhoneEvent { event: EventName; call: string; number: string; extension: string }

/** Rufnummer aus dem, was Anlagen liefern: auch SIP-Adressen; unterdrückte Nummern werden leer. */
export function callNumber(value: string): string {
  const user = value.trim().replace(/^<|>$/g, "").replace(/^(sips?|tel):/i, "").split(/[@;]/)[0]!;
  return /^\+?[\d\s()/.-]{2,50}$/.test(user) ? user.replace(/[^\d+]/g, "") : "";
}

/** Platzhalter in Adresse und Rumpf; die Werte können die Vorlage nicht verändern. */
export function fillDial(template: string, values: { number: string; extension: string }, as: "url" | "json"): string {
  return template.replace(/\{(number|extension)\}/g, (_m, key: "number" | "extension") => (as === "url" ? encodeURIComponent(values[key]) : JSON.stringify(values[key]).slice(1, -1)));
}
const isJson = (body: string) => /^\s*[[{]/.test(body);
const authContext = (tenantId: string) => `telephony:${tenantId}`;
const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

export function telephonyRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  /** Hält einen verpassten Anruf fest und legt auf Wunsch einen Rückruf an. */
  async function missed(c: Client, system: Principal, source: { id: string; missed_callback: boolean }, call: { ref: string; known: boolean; number: string; extension: string; startedAt: Date }) {
    const hits = call.number ? await findCallers(c, call.number) : [], first = hits[0];
    const partnerId = first?.by === "phone" && hits.every((h) => h.partnerId === first.partnerId) ? first.partnerId as string : null;
    const contacts = partnerId ? hits.filter((h) => h.contact) : [], contact = contacts.length === 1 ? contacts[0]!.contact as { id: string; name: string } : null;
    // Meldet die Anlage eine eigene Kennung, zählt eine Wiederholung nicht doppelt
    const h = createHash("sha256").update(call.known ? `${source.id}:${call.ref}` : `${source.id}:${newToken()}`).digest("hex");
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    const added = await c.query(
      `INSERT INTO service_call (id, tenant_id, partner_id, contact_id, direction, outcome, caller_number, caller_name, started_at, ended_at) VALUES ($1,$2,$3,$4,'in','missed',$5,$6,least($7::timestamptz, now()),now()) ON CONFLICT (id) DO NOTHING`,
      [id, system.tenantId, partnerId, contact?.id ?? null, call.number, contact?.name ?? "", call.startedAt]);
    if (!added.rowCount || !source.missed_callback || !call.number) return;
    // Wer mehrfach anruft, steht nur einmal auf der Liste
    if ((await c.query("SELECT 1 FROM follow_up WHERE status = 'open' AND kind = 'callback' AND phone_key(phone) = phone_key($1) LIMIT 1", [call.number])).rowCount) return;
    const assignee = (await c.query("SELECT e.user_id FROM telephony_extension e JOIN agent a ON a.id = e.user_id AND a.active WHERE e.source_id = $1 AND e.extension = $2", [source.id, call.extension])).rows[0]?.user_id ?? null;
    await addFollowUp(c, system, { kind: "callback", subject: "Verpasster Anruf", phone: call.number, person: contact?.name ?? "", dueAt: new Date().toISOString(), assigneeId: assignee, partnerId, contactId: contact?.id ?? null });
  }

  async function handle(c: Client, system: Principal, source: { id: string; missed_callback: boolean }, e: PhoneEvent) {
    const ref = e.call ? `c:${e.call}` : `n:${e.number}`;
    // Gleichzeitige Meldungen zum selben Anruf nacheinander
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 69))", [`${source.id}:${ref}`]);
    await c.query(`DELETE FROM live_call WHERE started_at < now() - interval '${KEPT}'`);
    await c.query("UPDATE telephony_source SET last_event_at = now() WHERE id = $1", [source.id]);
    if (e.event === "ringing" || e.event === "answered") {
      // Dieselbe Rufnummer ohne Kennung: ein altes Klingeln darf das neue nicht verdecken
      if (!e.call && e.event === "ringing") await c.query(`DELETE FROM live_call WHERE source_id = $1 AND call_ref = $2 AND extension = $3 AND (answered_at IS NOT NULL OR started_at < now() - interval '${RINGING}')`, [source.id, ref, e.extension]);
      await c.query(
        `INSERT INTO live_call (tenant_id, source_id, call_ref, extension, caller_number, answered_at) VALUES ($1,$2,$3,$4,$5,CASE WHEN $6 THEN now() END)
         ON CONFLICT (tenant_id, source_id, call_ref, extension) DO UPDATE SET answered_at = coalesce(live_call.answered_at, excluded.answered_at), caller_number = CASE WHEN live_call.caller_number = '' THEN excluded.caller_number ELSE live_call.caller_number END`,
        [system.tenantId, source.id, ref, e.extension, e.number, e.event === "answered"]);
      return;
    }
    const all = (await c.query("SELECT * FROM live_call WHERE source_id = $1 AND call_ref = $2", [source.id, ref])).rows;
    const ended = all.filter((x) => e.event === "missed" || !e.extension || x.extension === e.extension), handled = all.some((x) => x.answered_at || x.taken_by);
    // Wer abgenommen hat, legt für alle auf; sonst klingelt es an den übrigen Apparaten weiter
    const closes = ended.length === all.length || ended.some((x) => x.answered_at);
    await c.query("DELETE FROM live_call WHERE id = ANY($1)", [(closes ? all : ended).map((x) => x.id)]);
    if (!closes || handled || (!all.length && e.event !== "missed")) return;
    await missed(c, system, source, {
      ref, known: !!e.call, number: e.number || all.map((x) => x.caller_number as string).find(Boolean) || "", extension: all.length > 1 ? "" : e.extension || all[0]?.extension || "",
      startedAt: all.reduce((min: Date, x) => (x.started_at < min ? x.started_at as Date : min), new Date()),
    });
  }

  /** Telefone und Anlagen können meist nur Adressen aufrufen: Schlüssel als Parameter oder Kopfzeile, Angaben als Parameter, Formular oder JSON. */
  async function receive(req: FastifyRequest) {
    const id = idOf(req), values: Record<string, unknown> = { ...(typeof req.body === "object" ? req.body : {}), ...(req.query as object) };
    const value = (name: string, max: number) => { const v = Array.isArray(values[name]) ? (values[name] as unknown[])[0] : values[name]; return typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : ""; };
    const tenantId: string | null = (await db.pool.query("SELECT telephony_source_tenant($1) AS id", [id])).rows[0].id;
    const key = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? value("key", 200);
    if (!tenantId || !key) throw new AppError(401, "EVENT_REJECTED");
    const system = systemPrincipal(tenantId), event = value("event", 20) as EventName;
    await db.asPrincipal(system, async (c) => {
      const source = (await c.query("SELECT id, key_hash, missed_callback FROM telephony_source WHERE id = $1", [id])).rows[0];
      if (!source || !safeEqual(sha256(key), source.key_hash)) throw new AppError(401, "EVENT_REJECTED");
      if (!EVENTS.includes(event)) throw validationError([{ field: "event", code: "INVALID_VALUE" }]);
      const call = value("call", 190), number = callNumber(value("number", 200)), extension = value("extension", 50);
      if (!call && !number) return; // Unterdrückte Nummer ohne Kennung: nichts, woran sich der Anruf wiedererkennen ließe
      await handle(c, system, source, { event, call, number, extension: /^[A-Za-z0-9._-]*$/.test(extension) ? extension : "" });
    });
  }
  void app.register(async (hook) => {
    hook.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16 * 1024 }, (_req, raw, done) => done(null, Object.fromEntries(new URLSearchParams(raw as string))));
    const option = {
      bodyLimit: 16 * 1024, config: { public: true, rateLimit: { max: 600, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `telephony:${(req.params as { id?: string }).id}:${req.ip}` } },
      schema: { tags, summary: "Meldung der Telefonanlage. Angaben: event (ringing, answered, ended, missed), number, extension, call (Kennung der Anlage, empfohlen), key", params: idParams, security: [] },
    };
    hook.get("/api/v1/telephony/:id/events", option, async (req, reply) => { await receive(req); return reply.code(204).header("cache-control", "no-store").send(); });
    hook.post("/api/v1/telephony/:id/events", option, async (req, reply) => { await receive(req); return reply.code(204).send(); });
  });

  // ── Telefonannahme ──
  const LINE = `SELECT s.id AS source_id, s.dial_url, s.dial_method, s.dial_body, s.dial_auth, e.extension FROM telephony_extension e JOIN telephony_source s ON s.id = e.source_id
    WHERE e.user_id = current_actor() AND s.active AND s.dial_url <> '' ORDER BY s.name, e.extension LIMIT 1`;
  app.get("/api/v1/desk/incoming", {
    config: { permission: "ticket.internal" }, schema: { tags, summary: "Klingelnde und angenommene Anrufe an der eigenen Durchwahl oder an Durchwahlen ohne Person; enabled = Anlage angebunden, dial = Wählen möglich" },
  }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const enabled = !!(await c.query("SELECT 1 FROM telephony_source WHERE active LIMIT 1")).rowCount;
      if (!enabled) return { enabled, dial: false, value: [] };
      const rows = (await c.query(
        `SELECT DISTINCT ON (x.source_id, x.call_ref) x.id, x.caller_number AS number, x.started_at AS "startedAt", x.answered_at AS "answeredAt"
         FROM live_call x JOIN telephony_source s ON s.id = x.source_id AND s.active LEFT JOIN telephony_extension e ON e.source_id = x.source_id AND e.extension = x.extension
         WHERE (e.user_id IS NULL OR e.user_id = current_actor()) AND x.taken_by IS NULL
           AND CASE WHEN x.answered_at IS NULL THEN x.started_at > now() - interval '${RINGING}' AND NOT EXISTS (SELECT 1 FROM live_call o WHERE o.source_id = x.source_id AND o.call_ref = x.call_ref AND o.answered_at IS NOT NULL)
                    ELSE e.user_id IS NOT NULL AND x.started_at > now() - interval '${KEPT}' END
         ORDER BY x.source_id, x.call_ref, x.answered_at NULLS LAST LIMIT 20`)).rows;
      const value = [];
      for (const row of rows) {
        const hits = row.number && p.permissions.has("partner.read") ? await findCallers(c, row.number) : [], first = hits[0];
        const one = first && hits.every((h) => h.partnerId === first.partnerId);
        value.push({ ...row, name: one ? first.name : "", contact: one && hits.filter((h) => h.contact).length === 1 ? hits.find((h) => h.contact)!.contact.name : "" });
      }
      return { enabled, dial: !!(await c.query(LINE)).rowCount, value: value.sort((a, b) => +a.startedAt - +b.startedAt) };
    });
  });
  app.post("/api/v1/desk/incoming/:id/take", {
    config: { permission: "ticket.create" }, schema: { tags, summary: "Anruf übernehmen: er verschwindet bei den anderen und zählt nicht als verpasst", params: idParams },
  }, async (req) => db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
    const row = (await c.query("SELECT source_id, call_ref, caller_number, started_at, answered_at FROM live_call WHERE id = $1", [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    const taken = await c.query("UPDATE live_call SET taken_by = current_actor() WHERE source_id = $1 AND call_ref = $2 AND (taken_by IS NULL OR taken_by = current_actor())", [row.source_id, row.call_ref]);
    if (!taken.rowCount) throw new AppError(409, "CALL_TAKEN");
    return { number: row.caller_number, startedAt: row.answered_at ?? new Date() };
  }));
  app.post("/api/v1/desk/dial", {
    config: { permission: "ticket.internal", rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { tags, summary: "Wählen über die Anlage: erst klingelt das eigene Telefon, dann die Gegenstelle", body: { type: "object", additionalProperties: false, required: ["number"], properties: { number: { type: "string", minLength: 1, maxLength: 60 } } } },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), number = callNumber((req.body as { number: string }).number);
    if (!/^\+?\d{3,20}$/.test(number)) throw validationError([{ field: "number", code: "INVALID_VALUE" }]);
    const line = (await db.asPrincipal(p, (c) => c.query(LINE))).rows[0];
    if (!line) throw new AppError(409, "DIAL_NOT_CONFIGURED");
    const values = { number, extension: line.extension as string }, json = isJson(line.dial_body);
    let status: number;
    try {
      status = (await outbound(config, fillDial(line.dial_url, values, "url"), {
        method: line.dial_method, timeoutMs: 8000,
        headers: { ...(line.dial_auth ? { authorization: decrypt(line.dial_auth, config.encryptionKey, authContext(p.tenantId)) } : {}), ...(line.dial_method === "POST" ? { "content-type": json ? "application/json" : "application/x-www-form-urlencoded" } : {}) },
        ...(line.dial_method === "POST" ? { body: fillDial(line.dial_body, values, json ? "json" : "url") } : {}),
      })).status;
    } catch (e) {
      if (!(e instanceof OutboundError)) throw e;
      req.log.warn({ source: line.source_id, reason: e.message }, "Wählen fehlgeschlagen");
      throw new AppError(502, "DIAL_FAILED");
    }
    if (status < 200 || status >= 300) { req.log.warn({ source: line.source_id, status }, "Wählen abgelehnt"); throw new AppError(502, "DIAL_FAILED"); }
    return { extension: line.extension };
  });

  // ── Einrichtung ──
  const manage = { permission: "tenant.write" }, short = (max: number) => ({ type: "string", maxLength: max }) as const;
  interface SourceBody { name: string; missedCallback?: boolean; active?: boolean; dialUrl?: string; dialMethod?: string; dialBody?: string; dialAuth?: string | null }
  const body = { type: "object", additionalProperties: false, required: ["name"], properties: {
    name: { ...short(100), minLength: 1 }, missedCallback: { type: "boolean" }, active: { type: "boolean" }, dialUrl: short(1000), dialMethod: { type: "string", enum: ["GET", "POST"] }, dialBody: short(2000),
    dialAuth: { type: ["string", "null"], maxLength: 2000, description: "Wert der Kopfzeile Authorization; wird verschlüsselt gespeichert und nie ausgegeben. Fehlt er, bleibt der gespeicherte; null entfernt ihn" },
  } } as const;
  const check = (b: SourceBody) => {
    const issues: { field: string; code: string }[] = [], url = b.dialUrl?.trim() ?? "", sample = { number: "+4930123456", extension: "10" };
    if (!b.name.trim()) issues.push({ field: "name", code: "REQUIRED" });
    if (url) {
      const origin = (text: string) => parseOutboundUrl(text, config)?.origin;
      // Platzhalter dürfen den Rechner nicht bestimmen, an den die Zugangsdaten gehen
      if (!origin(fillDial(url, sample, "url")) || origin(fillDial(url, sample, "url")) !== origin(fillDial(url, { number: "1", extension: "2" }, "url"))) issues.push({ field: "dialUrl", code: "OUTBOUND_URL" });
      if (!url.includes("{number}") && !(b.dialMethod !== "GET" && b.dialBody?.includes("{number}"))) issues.push({ field: "dialUrl", code: "DIAL_NUMBER_MISSING" });
      if (b.dialMethod !== "GET" && b.dialBody && isJson(b.dialBody)) try { JSON.parse(fillDial(b.dialBody, sample, "json")); } catch { issues.push({ field: "dialBody", code: "INVALID_JSON" }); }
    }
    if (b.dialAuth && /[^\x20-\x7e]/.test(b.dialAuth)) issues.push({ field: "dialAuth", code: "INVALID_VALUE" });
    if (issues.length) throw validationError(issues);
    return url;
  };
  const issue = () => { const key = `nxt_${newToken()}`; return { key, hash: sha256(key) }; };
  const seal = (p: Principal, value: string | null | undefined) => (value?.trim() ? encrypt(value.trim(), config.encryptionKey, authContext(p.tenantId)) : null);
  const lock = async (c: Client, req: FastifyRequest) => {
    const row = (await c.query("SELECT * FROM telephony_source WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(req.headers["if-match"], row.version);
    return row;
  };
  app.post("/api/v1/telephony/sources", { config: manage, schema: { tags, summary: "Telefonanlage anlegen; der Schlüssel wird nur in dieser Antwort genannt", body } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as SourceBody, url = check(b), { key, hash } = issue();
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      "INSERT INTO telephony_source (tenant_id, name, key_hash, missed_callback, active, dial_url, dial_method, dial_body, dial_auth) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, version",
      [p.tenantId, b.name.trim(), hash, b.missedCallback ?? true, b.active ?? true, url, b.dialMethod ?? "POST", b.dialBody ?? "", seal(p, b.dialAuth)]));
    return reply.code(201).send({ ...rows[0], key });
  });
  app.put("/api/v1/telephony/sources/:id", { config: manage, schema: { tags, summary: "Telefonanlage ändern; verlangt If-Match", params: idParams, body } }, async (req) => {
    const p = internal(requirePrincipal(req)), b = req.body as SourceBody, url = check(b);
    return db.asPrincipal(p, async (c) => {
      const row = await lock(c, req), origin = (text: string) => { try { return new URL(fillDial(text, { number: "1", extension: "1" }, "url")).origin; } catch { return ""; } };
      // Zugangsdaten gelten für den Rechner, für den sie eingegeben wurden
      if (row.dial_auth && b.dialAuth === undefined && url && row.dial_url && origin(url) !== origin(row.dial_url)) throw validationError([{ field: "dialAuth", code: "REQUIRED" }]);
      return (await c.query("UPDATE telephony_source SET name = $2, missed_callback = $3, active = $4, dial_url = $5, dial_method = $6, dial_body = $7, dial_auth = $8 WHERE id = $1 RETURNING id, version",
        [row.id, b.name.trim(), b.missedCallback ?? row.missed_callback, b.active ?? row.active, url, b.dialMethod ?? row.dial_method, b.dialBody ?? row.dial_body, b.dialAuth === undefined ? (url ? row.dial_auth : null) : seal(p, b.dialAuth)])).rows[0];
    });
  });
  app.post("/api/v1/telephony/sources/:id/key", { config: manage, schema: { tags, summary: "Neuen Schlüssel ausstellen; der alte gilt sofort nicht mehr. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = internal(requirePrincipal(req)), { key, hash } = issue();
    return db.asPrincipal(p, async (c) => { const row = await lock(c, req); await c.query("UPDATE telephony_source SET key_hash = $2 WHERE id = $1", [row.id, hash]); return { id: row.id, key }; });
  });
}
