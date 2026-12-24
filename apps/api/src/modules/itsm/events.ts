import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { FINAL_STATUSES, parseAlert, type AlertInput } from "@nexora/domain";
import { newToken, safeEqual, sha256 } from "../../crypto.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { holders, notify } from "./processes.ts";

const tags = ["itsm"];
const MAX_AGE_SECONDS = 300;
/** Kommt dieselbe Meldung so bald zurück, gilt sie als Rückfall des alten Tickets. */
const FLAP_MINUTES = 60;

/** Unterschrieben wird "<Zeitstempel>.<Rumpf>" mit dem Schlüssel selbst. */
export const signEvent = (key: string, timestamp: string, raw: Buffer | string) => createHmac("sha256", key).update(`${timestamp}.`).update(raw).digest("hex");

interface Source { id: string; name: string; key_hash: string; partner_id: string | null; queue_id: string | null; ticket_severity: number; auto_resolve: boolean }
interface Outcome { result: "created" | "bundled" | "repeated" | "resolved" | "ignored" | "unassigned"; alertId: string | null; ticketNumber: string | null; reason: string }

export function eventRoutes(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);

  /** Kunde und Gerät: die Quelle grenzt ein, dann Kundennummer, dann ein eindeutiges Gerät nach Name, Serien- oder Inventarnummer. */
  async function assign(c: Client, source: Source, a: AlertInput) {
    const customer = source.partner_id ?? (a.customer ? (await c.query("SELECT id FROM business_partner WHERE $1 IN (number, customer_number) AND status <> 'archived'", [a.customer])).rows[0]?.id : null) ?? null;
    const items = a.device ? (await c.query(
      `SELECT id, partner_id FROM configuration_item WHERE status <> 'retired' AND ($2::uuid IS NULL OR partner_id = $2) AND lower($1) IN (lower(name), lower(serial_number), lower(inventory_number), lower(number)) LIMIT 2`, [a.device, customer])).rows : [];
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
    hook.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: 64 * 1024 }, (_req, raw, done) => done(null, raw));
    hook.post("/api/v1/events/:id", {
      bodyLimit: 64 * 1024,
      config: { public: true, rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: (req) => `events:${(req.params as { id?: string }).id}:${req.ip}` } },
      schema: { tags, summary: "Meldung eines Überwachungssystems. Kopfzeilen: Authorization: Bearer <Schlüssel>, X-Nexora-Timestamp (Unix-Sekunden), X-Nexora-Signature: sha256=<HMAC-SHA-256 über „Zeitstempel.Rumpf“>", params: idParams, security: [] },
    }, async (req, reply) => {
      const id = idOf(req), raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const header = (name: string) => { const v = req.headers[name]; return typeof v === "string" ? v : ""; };
      const tenantId: string | null = (await db.pool.query("SELECT event_source_tenant($1) AS id", [id])).rows[0].id;
      // Nach außen immer dieselbe Antwort; der Grund steht nur im Protokoll
      if (!tenantId) throw new AppError(401, "EVENT_REJECTED");
      const system = systemPrincipal(tenantId);
      const source: Source = (await db.asPrincipal(system, (c) => c.query("SELECT * FROM event_source WHERE id = $1", [id]))).rows[0];
      const log = (c: Client, result: string, reason: string, signature: string | null, alertId: string | null) => c.query(
        "INSERT INTO event_delivery (tenant_id, source_id, signature, result, reason, alert_id, size_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, source_id, signature) DO NOTHING", [tenantId, id, signature, result, reason, alertId, raw.length]);
      const reject = async (status: number, reason: string) => { await db.asPrincipal(system, (c) => log(c, "rejected", reason, null, null)); return new AppError(status, "EVENT_REJECTED"); };

      const key = /^Bearer (\S+)$/i.exec(header("authorization"))?.[1] ?? "", timestamp = header("x-nexora-timestamp"), signature = header("x-nexora-signature").replace(/^sha256=/, "").toLowerCase();
      if (!key || !safeEqual(sha256(key), source.key_hash)) throw await reject(401, "key");
      if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) throw await reject(401, "timestamp");
      if (!/^[0-9a-f]{64}$/.test(signature) || !timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signEvent(key, timestamp, raw), "hex"))) throw await reject(401, "signature");
      let parsed: unknown;
      try { parsed = JSON.parse(raw.toString("utf8")); } catch { throw await reject(400, "json"); }
      const { alert, issues } = parseAlert(parsed);
      if (!alert) { await reject(422, "content"); throw new AppError(422, "VALIDATION", { issues }); }

      const outcome = await db.asPrincipal(system, async (c) => {
        // Der Platz im Protokoll wird vor der Arbeit belegt; dieselbe Unterschrift zählt nur einmal
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 15))", [signature]);
        if ((await c.query("SELECT 1 FROM event_delivery WHERE source_id = $1 AND signature = $2", [id, signature])).rowCount) return null;
        const done = await process(c, tenantId, source, alert);
        await log(c, done.result, done.reason, signature, done.alertId);
        return done;
      });
      if (!outcome) throw new AppError(409, "EVENT_REPLAYED");
      return reply.code(202).send({ result: outcome.result, ticket: outcome.ticketNumber });
    });
  });

  // ── Verwaltung der Quellen ──
  const manage = { permission: "tenant.write" };
  const issueKey = () => { const key = `nxe_${newToken()}`; return { key, hash: sha256(key) }; };
  app.post("/api/v1/itsm/event-sources", {
    config: manage, schema: {
      tags, summary: "Quelle anlegen; der Schlüssel wird nur in dieser Antwort genannt",
      body: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 100 }, partnerId: { type: ["string", "null"], format: "uuid" }, queueId: { type: ["string", "null"], format: "uuid" }, ticketSeverity: { type: "integer", minimum: 1, maximum: 4 }, autoResolve: { type: "boolean" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { name: string; partnerId?: string | null; queueId?: string | null; ticketSeverity?: number; autoResolve?: boolean };
    if (!b.name.trim()) assertValid([{ field: "name", code: "REQUIRED" }]);
    const { key, hash } = issueKey();
    const { rows } = await db.asPrincipal(p, (c) => c.query("INSERT INTO event_source (tenant_id, name, key_hash, partner_id, queue_id, ticket_severity, auto_resolve) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [p.tenantId, b.name.trim(), hash, b.partnerId ?? null, b.queueId ?? null, b.ticketSeverity ?? 3, b.autoResolve ?? true]));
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
