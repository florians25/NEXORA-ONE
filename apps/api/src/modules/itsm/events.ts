import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { EVENT_FORMATS, FINAL_STATUSES, isMeasurement, parseAlert, parseForeignAlerts, type AlertInput, type EventFormat, type ForeignAlert } from "@nexora/domain";
import { newToken, safeEqual, sha256 } from "../../crypto.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, toAppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { recordMeter } from "../repair/maintenance.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { holders, notify } from "./processes.ts";

const tags = ["itsm"];
const MAX_AGE_SECONDS = 300;
/** Kommt dieselbe Meldung so bald zurück, gilt sie als Rückfall des alten Tickets. */
const FLAP_MINUTES = 60;

/** Unterschrieben wird "<Zeitstempel>.<Rumpf>" mit dem Schlüssel selbst. */
export const signEvent = (key: string, timestamp: string, raw: Buffer | string) => createHmac("sha256", key).update(`${timestamp}.`).update(raw).digest("hex");

interface Source { id: string; name: string; format: EventFormat; key_hash: string; partner_id: string | null; queue_id: string | null; ticket_severity: number; auto_resolve: boolean }
interface Outcome { result: "created" | "bundled" | "repeated" | "resolved" | "ignored" | "unassigned"; alertId: string | null; ticketNumber: string | null; reason: string }

export function eventRoutes(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);

  /** Kunde und Gerät: die Quelle grenzt ein, dann Kundennummer, dann ein eindeutiges Gerät nach Name, Serien- oder Inventarnummer. */
  async function assign(c: Client, source: Source, a: Pick<AlertInput, "device" | "customer">) {
    const customer = source.partner_id ?? (a.customer ? (await c.query("SELECT id FROM business_partner WHERE $1 IN (number, customer_number) AND status <> 'archived'", [a.customer])).rows[0]?.id : null) ?? null;
    const items = a.device ? (await c.query(
      `SELECT id, partner_id FROM configuration_item WHERE present AND ($2::uuid IS NULL OR partner_id = $2) AND lower($1) IN (lower(name), lower(serial_number), lower(inventory_number), lower(number)) LIMIT 2`, [a.device, customer])).rows : [];
    const item = items.length === 1 ? items[0] : null;
    return { partnerId: customer ?? item?.partner_id ?? null, ciId: item?.id ?? null, reason: a.device && !item ? (items.length ? "device_ambiguous" : "device_unknown") : "" };
  }

  async function openTicket(c: Client, tenantId: string, source: Source, alert: { id: string; title: string; description: string; severity: number; device: string; partner_id: string; ci_id: string | null }) {
    const p: Principal = { ...systemPrincipal(tenantId), permissions: new Set(["ticket.read", "ticket.create", "ticket.write", "ticket.internal", "ci.read", "ci.write"]) };
    await c.query("SELECT set_config('app.event_source', $1, true)", [source.name]);
    const post = async (url: string, data: object) => {
      const res = await service.handle({ method: "POST", url, headers: {}, body: data }, p, "de", c);
      const parsed = JSON.parse(res.body!) as { ID: string; Number: string; error?: { code: string } };
      if (res.status !== 201) throw new AppError(res.status, parsed.error?.code ?? "BAD_REQUEST");
      return parsed;
    };
    const [Impact, Urgency] = [[1, 1], [2, 1], [2, 2], [3, 3]][alert.severity - 1]!;
    const ticket = await post("Tickets", { Type: "incident", PartnerID: alert.partner_id, Title: alert.title, Description: [alert.description || alert.title, ...(alert.device ? [`Gerät: ${alert.device}`] : [])].join("\n\n"), Impact, Urgency, ...(source.queue_id ? { QueueID: source.queue_id } : {}) });
    if (alert.ci_id) await post("TicketItems", { TicketID: ticket.ID, CiID: alert.ci_id });
    await c.query("UPDATE event_alert SET task_id = $2 WHERE id = $1", [alert.id, ticket.ID]);
    await c.query("SELECT set_config('app.event_source', '', true)");
    return ticket;
  }
  const internalNote = (c: Client, tenantId: string, t: { id: string; partner_id: string }, text: string) =>
    c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [tenantId, t.partner_id, t.id, text]);

  async function process(c: Client, tenantId: string, source: Source, a: AlertInput): Promise<Outcome> {
    const system: Principal = { ...systemPrincipal(tenantId), permissions: new Set(["ticket.write"]) };
    // Gleiche Meldungen nacheinander, auch wenn sie gleichzeitig eintreffen
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 14))", [`${source.id}:${a.key}`]);
    const open = (await c.query("SELECT * FROM event_alert WHERE source_id = $1 AND dedup_key = $2 AND status = 'open' FOR UPDATE", [source.id, a.key])).rows[0];
    const ticketOf = async (id: string | null) => (id ? (await c.query("SELECT id, number, partner_id, status, assignee_id FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0] : null);

    if (a.status === "resolved") {
      if (!open) return { result: "ignored", alertId: null, ticketNumber: null, reason: "no_open_alert" };
      await c.query("UPDATE event_alert SET status = 'resolved', resolved_at = now(), last_at = now() WHERE id = $1", [open.id]);
      const ticket = await ticketOf(open.task_id);
      if (!ticket || FINAL_STATUSES.includes(ticket.status) || ticket.status === "resolved") return { result: "resolved", alertId: open.id, ticketNumber: ticket?.number ?? null, reason: "" };
      // Erst wenn alle Meldungen des Tickets entwarnt sind und noch niemand daran arbeitet, löst es sich selbst
      const others = (await c.query("SELECT 1 FROM event_alert WHERE task_id = $1 AND status = 'open' LIMIT 1", [ticket.id])).rowCount;
      if (source.auto_resolve && !ticket.assignee_id && !others) {
        if (ticket.status === "new") await changeTicketStatus(c, system, ticket.id, "*", { status: "in_progress" });
        await changeTicketStatus(c, system, ticket.id, "*", { status: "resolved", resolution: `${source.name} meldet Entwarnung: ${a.title || open.title}` });
        return { result: "resolved", alertId: open.id, ticketNumber: ticket.number, reason: "ticket_resolved" };
      }
      await internalNote(c, tenantId, ticket, `${source.name} meldet Entwarnung: ${a.title || open.title}`);
      return { result: "resolved", alertId: open.id, ticketNumber: ticket.number, reason: "ticket_kept" };
    }

    if (open) {
      const { rows } = await c.query("UPDATE event_alert SET occurrences = occurrences + 1, last_at = now(), severity = least(severity, $2), title = $3, description = $4 WHERE id = $1 RETURNING *", [open.id, a.severity, a.title, a.description]);
      const ticket = await ticketOf(open.task_id);
      // Geschlossenes Ticket oder erst jetzt schwer genug: neues Ticket zur selben Meldung
      if (rows[0].partner_id && rows[0].severity <= source.ticket_severity && (!ticket || FINAL_STATUSES.includes(ticket.status))) return { result: "created", alertId: open.id, ticketNumber: (await openTicket(c, tenantId, source, rows[0])).Number, reason: "" };
      return { result: "bundled", alertId: open.id, ticketNumber: ticket?.number ?? null, reason: "" };
    }

    const last = (await c.query("SELECT * FROM event_alert WHERE source_id = $1 AND dedup_key = $2 AND resolved_at > now() - make_interval(mins => $3) ORDER BY resolved_at DESC LIMIT 1 FOR UPDATE", [source.id, a.key, FLAP_MINUTES])).rows[0];
    const previous = last && await ticketOf(last.task_id);
    if (previous && !FINAL_STATUSES.includes(previous.status)) {
      await c.query("UPDATE event_alert SET status = 'open', resolved_at = NULL, occurrences = occurrences + 1, last_at = now(), severity = least(severity, $2), title = $3, description = $4 WHERE id = $1", [last.id, a.severity, a.title, a.description]);
      if (previous.status === "resolved") await changeTicketStatus(c, system, previous.id, "*", { status: "in_progress", note: `${source.name} meldet die Störung erneut: ${a.title}` });
      else await internalNote(c, tenantId, previous, `${source.name} meldet die Störung erneut: ${a.title}`);
      return { result: "repeated", alertId: last.id, ticketNumber: previous.number, reason: "" };
    }

    const match = await assign(c, source, a);
    const alert = (await c.query(
      "INSERT INTO event_alert (tenant_id, source_id, dedup_key, severity, title, description, device, partner_id, ci_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
      [tenantId, source.id, a.key, a.severity, a.title, a.description, a.device, match.partnerId, match.ciId])).rows[0];
    if (!match.partnerId) {
      await notify(c, tenantId, "itsm_alert", `alert:${alert.id}`, await holders(c, "ticket.write"), { route: "events", id: alert.id, title: a.title, actor: source.name });
      return { result: "unassigned", alertId: alert.id, ticketNumber: null, reason: match.reason || "customer_unknown" };
    }
    if (a.severity > source.ticket_severity) return { result: "ignored", alertId: alert.id, ticketNumber: null, reason: "below_severity" };
    return { result: "created", alertId: alert.id, ticketNumber: (await openTicket(c, tenantId, source, alert)).Number, reason: match.reason };
  }

  // Eigener Bereich: nur hier wird der Rumpf unverändert gelesen, denn unterschrieben sind seine Bytes
  void app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser("*", { parseAs: "buffer" }, (_req, raw, done) => done(null, raw));
    const options = (summary: string, bodyLimit = 64 * 1024) => ({
      bodyLimit, config: { public: true, rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `events:${(req.params as { id?: string }).id}:${req.ip}` } },
      schema: { tags, summary, params: idParams, security: [] },
    });
    const header = (req: FastifyRequest, name: string) => { const v = req.headers[name]; return typeof v === "string" ? v : ""; };
    /** Quelle und Schlüssel; ob zusätzlich eine Unterschrift nötig ist, entscheidet die Art der Quelle. */
    const receive = async (req: FastifyRequest) => {
      const id = idOf(req), raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const tenantId: string | null = (await db.pool.query("SELECT event_source_tenant($1) AS id", [id])).rows[0].id;
      // Nach außen immer dieselbe Antwort; der Grund steht nur im Protokoll
      if (!tenantId) throw new AppError(401, "EVENT_REJECTED");
      const system = systemPrincipal(tenantId);
      const source: Source = (await db.asPrincipal(system, (c) => c.query("SELECT * FROM event_source WHERE id = $1", [id]))).rows[0];
      const log = (c: Client, result: string, reason: string, signature: string | null, alertId: string | null) => c.query(
        "INSERT INTO event_delivery (tenant_id, source_id, signature, result, reason, alert_id, size_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, source_id, signature) DO NOTHING", [tenantId, id, signature, result, reason, alertId, raw.length]);
      const reject = async (status: number, reason: string) => { await db.asPrincipal(system, (c) => log(c, "rejected", reason, null, null)); return new AppError(status, "EVENT_REJECTED"); };
      const key = /^Bearer (\S+)$/i.exec(header(req, "authorization"))?.[1] ?? "";
      if (!key || !safeEqual(sha256(key), source.key_hash)) throw await reject(401, "key");
      const json = async (): Promise<unknown> => { try { return JSON.parse(raw.toString("utf8")); } catch { throw await reject(400, "json"); } };
      return { id, raw, key, tenantId, system, source, log, reject, json };
    };
    type Received = Awaited<ReturnType<typeof receive>>;
    const verify = async (req: FastifyRequest, { key, raw, reject }: Received) => {
      const timestamp = header(req, "x-nexora-timestamp"), signature = header(req, "x-nexora-signature").replace(/^sha256=/, "").toLowerCase();
      if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) throw await reject(401, "timestamp");
      if (!/^[0-9a-f]{64}$/.test(signature) || !timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signEvent(key, timestamp, raw), "hex"))) throw await reject(401, "signature");
      return signature;
    };
    /** Der Platz im Protokoll wird vor der Arbeit belegt; dieselbe Unterschrift zählt nur einmal */
    const replayed = async (c: Client, id: string, signature: string) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 15))", [signature]);
      return !!(await c.query("SELECT 1 FROM event_delivery WHERE source_id = $1 AND signature = $2", [id, signature])).rowCount;
    };

    hook.post("/api/v1/events/:id", options("Meldung eines Überwachungssystems. Kopfzeilen: Authorization: Bearer <Schlüssel>, X-Nexora-Timestamp (Unix-Sekunden), X-Nexora-Signature: sha256=<HMAC-SHA-256 über „Zeitstempel.Rumpf“>"), async (req, reply) => {
      const got = await receive(req), { id, tenantId, system, source, log, reject } = got;
      if (source.format !== "nexora") throw await reject(401, "format");
      const signature = await verify(req, got), { alert, issues } = parseAlert(await got.json());
      if (!alert) { await reject(422, "content"); throw new AppError(422, "VALIDATION", { issues }); }
      const outcome = await db.asPrincipal(system, async (c) => {
        if (await replayed(c, id, signature)) return null;
        const done = await process(c, tenantId, source, alert);
        await log(c, done.result, done.reason, signature, done.alertId);
        return done;
      });
      if (!outcome) throw new AppError(409, "EVENT_REPLAYED");
      return reply.code(202).send({ result: outcome.result, ticket: outcome.ticketNumber });
    });

    /** Eine Entwarnung merkt sich Alarm und Beginn: trifft der Alarm dazu später noch einmal ein, öffnet er nichts mehr. */
    async function processForeign(c: Client, { id, tenantId, source, log }: Received, a: ForeignAlert): Promise<Outcome> {
      const mark = a.since ? sha256(`resolved|${a.key}|${a.since}`) : null;
      if (mark && a.status === "firing" && await replayed(c, id, mark)) {
        await log(c, "ignored", "already_resolved", null, null);
        return { result: "ignored", alertId: null, ticketNumber: null, reason: "already_resolved" };
      }
      const done = await process(c, tenantId, source, a);
      await log(c, done.result, done.reason, a.status === "resolved" ? mark : null, done.alertId);
      return done;
    }
    hook.post("/api/v1/events/:id/alerts", options("Webhook von Alertmanager, Grafana oder Uptime Kuma, je nach Art der Quelle. Kopfzeile: Authorization: Bearer <Schlüssel>. Ohne Signatur", 512 * 1024), async (req, reply) => {
      const got = await receive(req), { system, source, log, reject } = got;
      if (source.format === "nexora") throw await reject(401, "format");
      const message = parseForeignAlerts(source.format, await got.json());
      if (!message || (message.invalid && !message.alerts.length)) throw await reject(422, "content");
      const results: { key: string; result: string; ticket: string | null }[] = [];
      // Je Alarm eine Transaktion: fällt einer aus, bleiben die übrigen, und eine Wiederholung ändert an ihnen nichts
      for (const a of message.alerts) {
        try {
          const done = await db.asPrincipal(system, (c) => processForeign(c, got, a));
          results.push({ key: a.key, result: done.result, ticket: done.ticketNumber });
        } catch (e) {
          if (toAppError(e).status >= 500) throw e;
          await db.asPrincipal(system, (c) => log(c, "rejected", "failed", null, null));
          results.push({ key: a.key, result: "rejected", ticket: null });
        }
      }
      const note = (result: string, reason: string) => db.asPrincipal(system, (c) => log(c, result, reason, null, null));
      if (message.invalid) await note("rejected", "content");
      if (message.truncated) await note("rejected", "truncated");
      if (!message.alerts.length && !message.invalid && !message.truncated) await note("ignored", "no_alert");
      return reply.code(202).send({ results, invalid: message.invalid, truncated: message.truncated });
    });

    // ── Zählerstände und Messwerte ──
    interface Reading { device?: unknown; customer?: unknown; unit?: unknown; value?: unknown; kind?: unknown; readAt?: unknown }
    hook.post("/api/v1/events/:id/readings", options("Zählerstände und Messwerte zu Geräten melden, bis zu 100 je Anfrage. Kopfzeile: Authorization: Bearer <Schlüssel>; Quellen im eigenen Format unterschreiben wie bei Meldungen"), async (req, reply) => {
      const got = await receive(req), { id, system, source, log, reject } = got, signature = source.format === "nexora" ? await verify(req, got) : null;
      const body = await got.json(), list = (typeof body === "object" && body !== null ? (body as { readings?: unknown }).readings : null) as Reading[] | null;
      const text = (v: unknown, max: number) => ((typeof v === "string" || typeof v === "number") && String(v).trim().length <= max && ![...String(v)].some((ch) => ch < " " || ch === "\x7f") ? String(v).trim() : "");
      const issues: { field: string; code: string }[] = [];
      if (!Array.isArray(list) || !list.length || list.length > 100) issues.push({ field: "readings", code: "INVALID_VALUE" });
      const readings = issues.length ? [] : list!.map((entry, i) => {
        const r: Reading = typeof entry === "object" && entry !== null ? entry : {}, bad = (field: string) => { issues.push({ field: `readings/${i}/${field}`, code: "INVALID_VALUE" }); };
        const x = { device: text(r.device, 200), customer: text(r.customer, 50), unit: text(r.unit, 20), value: text(r.value, 20), gauge: r.kind === undefined ? undefined : r.kind === "gauge", readAt: r.readAt === undefined ? undefined : new Date(typeof r.readAt === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(r.readAt) ? r.readAt : NaN) };
        if (!x.device) bad("device");
        if (!x.unit) bad("unit");
        if (!isMeasurement(x.value) || x.value.startsWith("-")) bad("value");
        if (r.kind !== undefined && r.kind !== "gauge" && r.kind !== "counter") bad("kind");
        // Ein Zeitpunkt in der Zukunft würde alle folgenden Werte aussperren
        if (x.readAt && !(x.readAt.getTime() <= Date.now() + 300_000)) bad("readAt");
        return x;
      });
      if (issues.length) { await reject(422, "content"); throw new AppError(422, "VALIDATION", { issues }); }
      try {
        const stored = await db.asPrincipal(system, async (c) => {
          if (signature && await replayed(c, id, signature)) return null;
          let count = 0;
          for (const [i, r] of readings.entries()) {
            const match = await assign(c, source, r);
            if (!match.ciId || !match.partnerId) throw Object.assign(new AppError(422, "VALIDATION", { issues: [{ field: `readings/${i}/device`, code: "REFERENCE_INVALID" }] }), { reason: match.reason || "device_unknown" });
            if (await recordMeter(c, system, { partnerId: match.partnerId, ciId: match.ciId, unit: r.unit, value: r.value, ...(r.gauge === undefined ? {} : { gauge: r.gauge }), ...(r.readAt ? { readAt: r.readAt } : {}), note: `Gemeldet von ${source.name}` })) count++;
          }
          await log(c, "reading", "", signature, null);
          return count;
        });
        if (stored === null) throw new AppError(409, "EVENT_REPLAYED");
        return await reply.code(202).send({ stored });
      } catch (e) {
        const error = toAppError(e);
        if (error.status < 500 && error.code !== "EVENT_REPLAYED") await reject(error.status, (e as { reason?: string }).reason ?? (error.code === "METER_BACKWARDS" ? "backwards" : "failed"));
        throw e;
      }
    });
  });

  // ── Verwaltung der Quellen ──
  const manage = { permission: "tenant.write" };
  const issueKey = () => { const key = `nxe_${newToken()}`; return { key, hash: sha256(key) }; };
  app.post("/api/v1/itsm/event-sources", {
    config: manage, schema: {
      tags, summary: "Quelle anlegen; der Schlüssel wird nur in dieser Antwort genannt",
      body: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 100 }, format: { type: "string", enum: EVENT_FORMATS, description: "Aufbau der Meldungen; steht nach dem Anlegen fest. Nur nexora ist signiert" }, partnerId: { type: ["string", "null"], format: "uuid" }, queueId: { type: ["string", "null"], format: "uuid" }, ticketSeverity: { type: "integer", minimum: 1, maximum: 4 }, autoResolve: { type: "boolean" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { name: string; format?: EventFormat; partnerId?: string | null; queueId?: string | null; ticketSeverity?: number; autoResolve?: boolean };
    if (!b.name.trim()) assertValid([{ field: "name", code: "REQUIRED" }]);
    const { key, hash } = issueKey();
    const { rows } = await db.asPrincipal(p, (c) => c.query("INSERT INTO event_source (tenant_id, name, key_hash, partner_id, queue_id, ticket_severity, auto_resolve, format) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [p.tenantId, b.name.trim(), hash, b.partnerId ?? null, b.queueId ?? null, b.ticketSeverity ?? 3, b.autoResolve ?? true, b.format ?? "nexora"]));
    return reply.code(201).send({ id: rows[0].id, key });
  });
  app.post("/api/v1/itsm/event-sources/:id/key", { config: manage, schema: { tags, summary: "Neuen Schlüssel ausstellen; der alte gilt sofort nicht mehr. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), { key, hash } = issueKey();
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version FROM event_source WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("UPDATE event_source SET key_hash = $2 WHERE id = $1", [id, hash]);
    });
    return { id, key };
  });

  app.post("/api/v1/itsm/alerts/:id/assign", {
    config: { permission: "ticket.write" }, schema: { tags, summary: "Nicht zugeordnete Meldung einem Kunden zuordnen und als Ticket übernehmen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["partnerId"], properties: { partnerId: uuid, itemId: { type: ["string", "null"], format: "uuid" } } } },
  }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { partnerId: string; itemId?: string | null };
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM event_alert WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (row.task_id) throw new AppError(409, "TRANSITION_INVALID");
      const source = (await c.query("SELECT * FROM event_source WHERE id = $1", [row.source_id])).rows[0];
      const updated = (await c.query("UPDATE event_alert SET partner_id = $2, ci_id = $3 WHERE id = $1 RETURNING *", [id, b.partnerId, b.itemId ?? null])).rows[0];
      const ticket = await openTicket(c, p.tenantId, source, updated);
      return { id: ticket.ID, number: ticket.Number };
    });
  });
}
