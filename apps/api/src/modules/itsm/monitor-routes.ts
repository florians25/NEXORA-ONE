import type { FastifyInstance } from "fastify";
import { toCsv, type Issue } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { newToken, sha256 } from "../../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, assertValid, pickLang, validationError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { DNS_RECORDS, isDnsName, parseOutboundUrl, parseTcpTarget, probeDns, type DnsRecord } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { abandon, beat, measureNow, MONITOR_KINDS, probe, record, SYSTEM_PARTS, type Monitor, type MonitorKind } from "./monitor.ts";
import { PERCENT, TODAY, UPTIME_DAYS } from "./uptime.ts";

const MAX_ACTIVE = 200, BUCKET = 900;
const nullableId = { type: ["string", "null"], format: "uuid" } as const, text = (maxLength: number) => ({ type: "string", maxLength }) as const, int = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum }) as const, flag = { type: "boolean" } as const;
const target = {
  target: { ...text(1000), description: "http: Adresse; tcp, tls und mail: name:port; dns: Name; system: application, mail oder backup; heartbeat: leer" }, method: { type: "string", enum: ["GET", "HEAD"] }, expectStatus: { ...text(100), description: "Codes und Bereiche, z. B. 200-299,401" },
  mustContain: { ...text(200), description: "http: muss in den ersten 512 KB der Antwort vorkommen; dns: erwarteter Eintrag" }, mustNotContain: text(200),
  recordType: { type: "string", enum: [...DNS_RECORDS], description: "nur dns" }, jsonPath: { ...text(200), description: "nur http: Stelle in der JSON-Antwort, z. B. checks.0.status" }, jsonValue: { ...text(200), description: "erwarteter Wert an dieser Stelle; leer: muss nur vorhanden sein" }, timeoutSeconds: int(1, 30),
} as const;
const settings = {
  name: { ...text(100), minLength: 1 }, ...target, intervalSeconds: { ...int(60, 2_678_400), description: "http und tcp höchstens 3600; heartbeat bis 31 Tage" }, graceSeconds: { ...int(60, 86_400), description: "nur heartbeat: erlaubte Verspätung" }, attempts: int(1, 10),
  slowMs: { type: ["integer", "null"], minimum: 50, maximum: 30_000 }, certDays: int(0, 90), partnerId: nullableId, componentId: { ...nullableId, description: "Dienst der Statusseite" }, openTicket: { ...flag, description: "nur mit Kunde" }, queueId: nullableId,
  publish: { ...flag, description: "Statusmeldung zum Dienst selbst veröffentlichen" }, showResponse: { ...flag, description: "Antwortzeiten des Dienstes auf der Statusseite zeigen; nicht für heartbeat" }, active: flag,
} as const;
const kind = { type: "string", enum: [...MONITOR_KINDS] } as const;
const body = (properties: object, required: string[]) => ({ type: "object", additionalProperties: false, required, properties });

interface Input {
  kind: MonitorKind; name: string; target?: string; method?: "GET" | "HEAD"; expectStatus?: string; mustContain?: string; mustNotContain?: string; recordType?: DnsRecord; jsonPath?: string; jsonValue?: string; timeoutSeconds?: number; intervalSeconds?: number; graceSeconds?: number; attempts?: number;
  slowMs?: number | null; certDays?: number; partnerId?: string | null; componentId?: string | null; openTicket?: boolean; queueId?: string | null; publish?: boolean; showResponse?: boolean; active?: boolean;
}
type Row = Omit<Monitor, "id" | "version">;

/** Prüft die Angaben und ergänzt Vorgaben. Was zur Art nicht passt, wird nicht gespeichert. */
function clean(b: Input, config: Config): Row {
  const named = b.kind === "dns", issues: Issue[] = [], bad = (field: string, code = "INVALID_VALUE") => { issues.push({ field, code }); };
  const web = b.kind === "http", beats = b.kind === "heartbeat", address = beats ? "" : (b.target ?? "").trim();
  if (!b.name.trim()) bad("name", "REQUIRED");
  if (!beats && !address) bad("target", "REQUIRED");
  else if (web && !parseOutboundUrl(address, config, true) || ["tcp", "tls", "mail"].includes(b.kind) && !parseTcpTarget(address, config) || named && !isDnsName(address) || b.kind === "system" && !Object.hasOwn(SYSTEM_PARTS, address)) bad("target", "MONITOR_TARGET");
  const path = web ? (b.jsonPath ?? "").trim() : "", value = path ? (b.jsonValue ?? "").trim() : "";
  const codes = web ? (b.expectStatus ?? "").replace(/\s+/g, "") || "200-399" : "200-399";
  if (!/^[1-5]\d\d(-[1-5]\d\d)?(,[1-5]\d\d(-[1-5]\d\d)?){0,9}$/.test(codes) || codes.split(",").some((r) => { const [from, to] = r.split("-"); return !!to && to < from!; })) bad("expectStatus", "MONITOR_STATUS_CODES");
  const must = web || named ? (b.mustContain ?? "").trim() : "", not = web ? (b.mustNotContain ?? "").trim() : "", method = web ? b.method ?? "GET" : "GET", interval = b.intervalSeconds ?? (beats ? 86_400 : 60);
  if (method === "HEAD" && (must || not || path)) bad("method", "MONITOR_HEAD_TEXT");
  if (!beats && interval > 3600) bad("intervalSeconds");
  if (b.openTicket && !b.partnerId) bad("partnerId", "REQUIRED");
  if ((b.publish || b.showResponse && !beats) && !b.componentId) bad("componentId", "REQUIRED");
  assertValid(issues);
  return {
    name: b.name.trim(), kind: b.kind, target: address, method, expect_status: codes, must_contain: must, must_not_contain: not, record_type: named ? b.recordType ?? "A" : "A", json_path: path, json_value: value, timeout_seconds: b.timeoutSeconds ?? 10, interval_seconds: interval, grace_seconds: b.graceSeconds ?? 300, attempts: beats ? 1 : b.attempts ?? 2,
    slow_ms: beats ? null : b.slowMs ?? null, cert_days: b.certDays ?? 14, partner_id: b.partnerId ?? null, component_id: b.componentId ?? null, open_ticket: b.openTicket ?? false, queue_id: b.openTicket ? b.queueId ?? null : null, publish: b.publish ?? false, show_response: !beats && (b.showResponse ?? false), active: b.active ?? true,
  };
}

const sums = (from: string) => `(SELECT ${PERCENT("sum(d.measured_seconds)", "sum(d.down_seconds)")} FROM monitor_day d WHERE d.monitor_id = m.id AND d.day > ${TODAY} - ${from})`;
const VIEW = `SELECT m.id, m.version, m.name, m.kind, m.target, m.method, m.expect_status AS "expectStatus", m.must_contain AS "mustContain", m.must_not_contain AS "mustNotContain", m.record_type AS "recordType", m.json_path AS "jsonPath", m.json_value AS "jsonValue", m.interval_seconds AS "intervalSeconds", m.timeout_seconds AS "timeoutSeconds",
  m.grace_seconds AS "graceSeconds", m.attempts, m.slow_ms AS "slowMs", m.cert_days AS "certDays", m.partner_id AS "partnerId", m.component_id AS "componentId", m.open_ticket AS "openTicket", m.queue_id AS "queueId", m.publish, m.show_response AS "showResponse", m.active,
  b.name AS "partnerName", k.name AS "componentName", q.name AS "queueName",
  CASE WHEN m.active THEN s.state ELSE 'paused' END AS state, CASE WHEN m.active THEN s.since ELSE m.updated_at END AS since, s.failures, s.checked_at AS "checkedAt", s.response_ms AS "responseMs", s.error AS failure, s.detail, s.cert_expires_at AS "certExpiresAt", s.beat_at AS "beatAt",
  (SELECT ${PERCENT("sum(x.seconds)", "coalesce(sum(x.seconds) FILTER (WHERE x.down), 0)")} FROM monitor_sample x WHERE x.monitor_id = m.id AND x.at > now() - interval '24 hours') AS "uptimeDay", ${sums("30")} AS "uptimeMonth", ${sums("90")} AS "uptimeQuarter",
  o.started_at AS "downSince", o.problem AS "ticketProblem", t.id AS "ticketId", t.number AS "ticketNumber", e.id AS "eventId", e.title AS "eventTitle"
  FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id LEFT JOIN business_partner b ON b.id = m.partner_id LEFT JOIN status_component k ON k.id = m.component_id LEFT JOIN ticket_queue q ON q.id = m.queue_id
  LEFT JOIN monitor_outage o ON o.monitor_id = m.id AND o.ended_at IS NULL LEFT JOIN task t ON t.id = o.task_id LEFT JOIN status_event e ON e.id = o.event_id`;
const FIELDS = ["name", "kind", "target", "method", "expect_status", "must_contain", "must_not_contain", "record_type", "json_path", "json_value", "timeout_seconds", "interval_seconds", "grace_seconds", "attempts", "slow_ms", "cert_days", "partner_id", "component_id", "open_ticket", "queue_id", "publish", "show_response", "active"] as const;

export function monitorRoutes(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const tags = ["itsm"], read = { permission: "ticket.internal" }, manage = { permission: "tenant.write" }, x = { db, config, odata: new ODataService(model, db) }, M = "/api/v1/itsm/monitors";
  // Jede Prüfung ruft ein fremdes Ziel auf; von Hand nicht beliebig oft
  const byHand = { rateLimit: { max: 20, timeWindow: "1 minute" } };
  const one = async (c: Client, id: string) => {
    const row = (await c.query(`${VIEW} WHERE m.id = $1`, [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return row;
  };
  const lock = async (c: Client, id: string, ifMatch: string | undefined) => {
    const row = (await c.query("SELECT * FROM monitor WHERE id = $1 FOR UPDATE", [id])).rows[0] as Monitor | undefined;
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
    return row;
  };
  async function references(c: Client, p: Principal, m: Row, id: string | null) {
    if (m.component_id && m.partner_id) {
      const owner = (await c.query("SELECT partner_id FROM status_component WHERE id = $1", [m.component_id])).rows[0]?.partner_id;
      // Der Ausfall eines Kunden darf nicht auf der Statusseite eines anderen stehen
      if (owner && owner !== m.partner_id) assertValid([{ field: "componentId", code: "REFERENCE_INVALID" }]);
    }
    if (!m.active) return;
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 22))", [p.tenantId]);
    if ((await c.query("SELECT count(*)::int AS n FROM monitor WHERE active AND id IS DISTINCT FROM $1", [id])).rows[0].n >= MAX_ACTIVE) throw new AppError(409, "MONITOR_LIMIT");
  }
  const beatUrl = (token: string) => new URL(`/api/v1/public/heartbeat/${token}`, config.portalAddress ?? config.publicUrl).href;

  app.get(M, { config: read, schema: { tags, summary: "Überwachte Anwendungen mit Zustand und Verfügbarkeit" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${VIEW} ORDER BY NOT m.active, s.state <> 'down', lower(m.name) LIMIT 500`))).rows,
  }));

  app.get("/api/v1/itsm/uptime-report.csv", {
    config: read, schema: {
      tags, summary: "Verfügbarkeit eines Monats je Kunde und Prüfung als CSV. Mit partnerId nur dieser Kunde und was für alle gilt",
      querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" }, partnerId: { type: "string", format: "uuid" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), q = req.query as { month: string; partnerId?: string }, en = pickLang(req.headers["accept-language"]) === "en";
    const rows = await db.asPrincipal(p, async (c) => {
      const found = (await c.query(
        `WITH span AS (SELECT $1::date AS first, ($1::date + interval '1 month')::date AS next, time_zone AS zone FROM tenant WHERE id = current_tenant()),
           d AS (SELECT x.monitor_id, sum(x.measured_seconds) AS measured, sum(x.down_seconds) AS down FROM monitor_day x, span WHERE x.day >= span.first AND x.day < span.next GROUP BY 1)
         SELECT coalesce(b.name, '') AS partner, coalesce(k.name, '') AS service, m.name, round(d.measured / 3600, 1)::text AS hours, round(d.down / 60, 1)::text AS minutes, to_char(${PERCENT("d.measured", "d.down")}::numeric, 'FM990.00') AS percent,
           (SELECT count(*)::int FROM monitor_outage o, span WHERE o.monitor_id = m.id AND o.started_at < span.next::timestamp AT TIME ZONE span.zone AND coalesce(o.ended_at, 'infinity') >= span.first::timestamp AT TIME ZONE span.zone) AS outages
         FROM d JOIN monitor m ON m.id = d.monitor_id LEFT JOIN status_component k ON k.id = m.component_id LEFT JOIN business_partner b ON b.id = coalesce(m.partner_id, k.partner_id)
         WHERE d.measured > 0 AND ($2::uuid IS NULL OR b.id IS NULL OR b.id = $2) ORDER BY b.name IS NULL, lower(b.name), lower(k.name), lower(m.name)`, [`${q.month}-01`, q.partnerId ?? null])).rows;
      await audit(c, p.tenantId, p.userId, "export", "monitor", null, { report: "uptime", month: q.month, rows: found.length });
      return found;
    });
    const number = (v: string) => (en ? v : v.replace(".", ","));
    const head = en ? ["Customer", "Service", "Check", "Measured (hours)", "Outages", "Downtime (minutes)", "Uptime %"] : ["Kunde", "Dienst", "Prüfung", "Gemessen (Stunden)", "Ausfälle", "Ausfallzeit (Minuten)", "Verfügbarkeit %"];
    const csv = toCsv([head, ...rows.map((r) => [r.partner || (en ? "All customers" : "Alle Kunden"), r.service, r.name, number(r.hours), String(r.outages), number(r.minutes), number(r.percent)])]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="verfuegbarkeit-${q.month}.csv"`).send(`\uFEFF${csv}`);
  });

  app.get(`${M}/:id`, { config: read, schema: { tags, summary: "Eine Prüfung mit Antwortzeiten der letzten 24 Stunden (je Viertelstunde), Tageswerten und Ausfällen", params: idParams } }, async (req) => {
    const id = idOf(req);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const row = await one(c, id);
      const found = (await c.query(
        `SELECT floor(extract(epoch FROM at) / ${BUCKET})::int AS slot, round(avg(response_ms) FILTER (WHERE ok))::int AS ms, max(response_ms) FILTER (WHERE ok) AS highest, bool_or(NOT ok) AS failed FROM monitor_sample WHERE monitor_id = $1 AND at > now() - interval '24 hours' GROUP BY 1`, [id])).rows as { slot: number; ms: number | null; highest: number | null; failed: boolean }[];
      const slots = new Map(found.map((f) => [f.slot, f])), last = Math.floor(Date.now() / 1000 / BUCKET);
      const response = Array.from({ length: 96 }, (_, i) => { const slot = last - 95 + i, f = slots.get(slot); return { at: new Date(slot * BUCKET * 1000).toISOString(), ms: f?.ms ?? null, highest: f?.highest ?? null, failed: f?.failed ?? false }; });
      const days = (await c.query(`SELECT to_char(g, 'YYYY-MM-DD') AS day, ${PERCENT("d.measured_seconds", "d.down_seconds")} AS percent FROM generate_series((${TODAY} - ${UPTIME_DAYS - 1})::timestamp, ${TODAY}::timestamp, interval '1 day') g LEFT JOIN monitor_day d ON d.monitor_id = $1 AND d.day = g::date ORDER BY g`, [id])).rows;
      const outages = (await c.query(
        `SELECT o.id, o.started_at AS "startedAt", o.ended_at AS "endedAt", o.error AS failure, o.detail, o.problem AS "ticketProblem", t.id AS "ticketId", t.number AS "ticketNumber", e.id AS "eventId", e.title AS "eventTitle"
         FROM monitor_outage o LEFT JOIN task t ON t.id = o.task_id LEFT JOIN status_event e ON e.id = o.event_id WHERE o.monitor_id = $1 ORDER BY o.started_at DESC LIMIT 100`, [id])).rows;
      return { ...row, response, days, outages };
    });
  });

  app.post(M, { config: manage, schema: { tags, summary: "Prüfung anlegen. Bei heartbeat enthält nur diese Antwort die Adresse für das Lebenszeichen", body: body({ kind, ...settings }, ["kind", "name"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Input;
    return reply.code(201).send(await db.asPrincipal(p, (c) => insert(c, p, b)));
  });
  async function insert(c: Client, p: Principal, b: Input) {
    // Der Zustand der Installation gehört denen, die auch das Betriebsbild sehen
    if (b.kind === "system" && !p.permissions.has("system.read")) throw new AppError(403, "FORBIDDEN");
    const m = clean(b, config), token = m.kind === "heartbeat" ? newToken() : null;
    await references(c, p, m, null);
    const id: string = (await c.query(`INSERT INTO monitor (tenant_id, token_hash, ${FIELDS.join(", ")}) VALUES ($1, $2, ${FIELDS.map((_, i) => `$${i + 3}`).join(", ")}) RETURNING id`, [p.tenantId, token && sha256(token), ...FIELDS.map((f) => m[f])])).rows[0].id;
    await c.query("INSERT INTO monitor_state (tenant_id, monitor_id) VALUES ($1, $2)", [p.tenantId, id]);
    return { ...await one(c, id), ...(token ? { url: beatUrl(token) } : {}) };
  }

  app.post(`${M}/suggest`, { config: { ...manage, ...byHand }, schema: { tags, summary: "Schlägt zu einer Adresse passende Prüfungen vor und führt jede einmal aus: Webseite, Zertifikat, Namensauflösung, Mailempfang. Speichert nichts und sucht nicht nach weiteren Ports", body: body({ host: text(1000) }, ["host"]) } }, async (req) => {
    const typed = (req.body as { host: string }).host.trim(), url = parseOutboundUrl(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`, config, true);
    if (!url || !(isDnsName(url.hostname) || config.outboundPrivateHosts?.has(url.host))) throw validationError([{ field: "host", code: "MONITOR_TARGET" }]);
    const host = url.hostname, checks: Input[] = [{ kind: "http", name: `${host}: Webseite`, target: url.href }];
    if (url.protocol === "https:") checks.push({ kind: "tls", name: `${host}: Zertifikat`, target: `${host}:${url.port || 443}`, intervalSeconds: 3600 });
    if (isDnsName(host)) {
      checks.push({ kind: "dns", name: `${host}: Namensauflösung`, target: host, recordType: "A", intervalSeconds: 300 });
      const mail = host.replace(/^www\./i, ""), servers = await probeDns(mail, "MX", 5000, config.dnsServers).catch(() => []);
      if (servers[0]) checks.push({ kind: "dns", name: `${mail}: Mail-Eintrag (MX)`, target: mail, recordType: "MX", mustContain: servers[0], intervalSeconds: 900 }, { kind: "mail", name: `${mail}: Mailempfang`, target: `${servers[0]}:25`, intervalSeconds: 300 });
    }
    return { host, value: await Promise.all(checks.map(async (k) => { const r = await probe(config, clean({ ...k, timeoutSeconds: 8 }, config)); return { ...k, ok: r.ok, responseMs: r.ms, failure: r.error, detail: r.detail, certExpiresAt: r.certExpiresAt }; })) };
  });

  app.post(`${M}/bundle`, {
    config: manage, schema: {
      tags, summary: "Anwendung mit mehreren Prüfungen auf einmal aufnehmen, auf Wunsch mit neuem Dienst der Statusseite. Alles oder nichts",
      body: body({
        componentId: nullableId, service: body({ name: { ...text(100), minLength: 1 }, groupId: nullableId, public: flag }, ["name"]), partnerId: nullableId, openTicket: flag, publish: flag,
        checks: { type: "array", minItems: 1, maxItems: 10, items: body({ kind, ...settings }, ["kind", "name"]) },
      }, ["checks"]),
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { componentId?: string | null; service?: { name: string; groupId?: string | null; public?: boolean }; partnerId?: string | null; openTicket?: boolean; publish?: boolean; checks: Input[] };
    const made = await db.asPrincipal(p, async (c) => {
      let componentId = b.componentId ?? null;
      if (b.service) {
        if (!b.service.name.trim()) assertValid([{ field: "service.name", code: "REQUIRED" }]);
        componentId = (await c.query("INSERT INTO status_component (tenant_id, name, group_id, partner_id, public) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, b.service.name.trim(), b.service.groupId ?? null, b.partnerId ?? null, !!b.service.public && !b.partnerId])).rows[0].id as string;
      }
      const value = [];
      for (const k of b.checks) value.push(await insert(c, p, { ...k, componentId, partnerId: b.partnerId ?? null, openTicket: !!b.openTicket && !!b.partnerId, publish: !!b.publish && !!componentId, showResponse: !!componentId && k.kind === "http" }));
      return { componentId, value };
    });
    return reply.code(201).send(made);
  });

  app.post(`${M}/check`, { config: { permission: "ticket.write", rateLimit: { max: 3, timeWindow: "1 minute" } }, schema: { tags, summary: "Alle aktiven Prüfungen sofort anstoßen; die Ergebnisse folgen innerhalb einer Minute" } }, async (req, reply) => {
    const count = await db.asPrincipal(requirePrincipal(req), async (c) => {
      const { rowCount } = await c.query("UPDATE monitor_state s SET due_at = now() FROM monitor m WHERE m.id = s.monitor_id AND m.active");
      await c.query("SELECT schedule_monitor_jobs()");
      return rowCount ?? 0;
    });
    return reply.code(202).send({ count });
  });

  app.put(`${M}/:id`, { config: manage, schema: { tags, summary: "Prüfung ändern, pausieren oder fortsetzen; verlangt If-Match. Die Art steht fest", params: idParams, body: body(settings, ["name"]) } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const before = await lock(c, id, req.headers["if-match"]), m = clean({ ...req.body as Input, kind: before.kind }, config);
      await references(c, p, m, id);
      await c.query(`UPDATE monitor SET ${FIELDS.map((f, i) => `${f} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...FIELDS.map((f) => m[f])]);
      if (before.active && !m.active) await abandon(c, p.tenantId, id);
      // Anderes Ziel oder wieder aufgenommen: Der alte Zustand sagt nichts mehr aus
      const fresh = before.active !== m.active || (["target", "method", "expect_status", "must_contain", "must_not_contain", "record_type", "json_path", "json_value"] as const).some((f) => before[f] !== m[f]);
      if (fresh) await c.query("UPDATE monitor_state SET state = 'pending', since = now(), failures = 0, failing_since = NULL, checked_at = NULL, response_ms = NULL, error = '', detail = '', cert_expires_at = NULL, beat_at = NULL, due_at = now() WHERE monitor_id = $1", [id]);
      else await c.query("UPDATE monitor_state SET due_at = least(due_at, now() + make_interval(secs => $2)) WHERE monitor_id = $1", [id, m.kind === "heartbeat" ? 60 : m.interval_seconds]);
      return one(c, id);
    });
  });

  app.delete(`${M}/:id`, { config: manage, schema: { tags, summary: "Prüfung samt Messwerten löschen; verlangt If-Match. Tickets und Statusmeldungen bleiben", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      await lock(c, id, req.headers["if-match"]);
      await abandon(c, p.tenantId, id);
      await c.query("DELETE FROM monitor WHERE id = $1", [id]);
    });
    return reply.code(204).send();
  });

  app.post(`${M}/:id/token`, { config: manage, schema: { tags, summary: "Neue Adresse für das Lebenszeichen; die alte gilt sofort nicht mehr. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), token = newToken();
    return db.asPrincipal(p, async (c) => {
      if ((await lock(c, id, req.headers["if-match"])).kind !== "heartbeat") throw new AppError(404, "NOT_FOUND");
      await c.query("UPDATE monitor SET token_hash = $2 WHERE id = $1", [id, sha256(token)]);
      return { ...await one(c, id), url: beatUrl(token) };
    });
  });

  app.post(`${M}/:id/check`, { config: { ...manage, ...byHand }, schema: { tags, summary: "Jetzt prüfen; zählt wie jeder andere Versuch", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    const m = await db.asPrincipal(p, async (c) => (await c.query("SELECT * FROM monitor WHERE id = $1", [id])).rows[0]) as Monitor | undefined;
    if (!m) throw new AppError(404, "NOT_FOUND");
    if (!m.active) throw new AppError(409, "MONITOR_PAUSED");
    const result = await measureNow(x, p.tenantId, m);
    await db.asPrincipal(systemPrincipal(p.tenantId), (c) => record(c, x, p.tenantId, id, m.version, result));
    return db.asPrincipal(p, (c) => one(c, id));
  });

  app.post(`${M}/test`, { config: { ...manage, ...byHand }, schema: { tags, summary: "Ziel einmal prüfen, ohne etwas zu speichern", body: body({ kind: { type: "string", enum: ["http", "tcp", "tls", "dns", "mail"] }, ...target }, ["kind", "target"]) } }, async (req) => {
    const m = clean({ ...req.body as Input, name: "Test" }, config), r = await probe(config, m);
    return { ok: r.ok, responseMs: r.ms, failure: r.error, detail: r.detail, certExpiresAt: r.certExpiresAt };
  });

  // Öffentlich: Die fremde Anwendung kennt nur diese Adresse. Mit dem Geheimnis lässt sich allein „ich lebe“ melden, nichts lesen; das Zugriffsprotokoll lässt sie aus
  void app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser("*", { parseAs: "buffer" }, (_req, _raw, done) => { done(null, undefined); });
    for (const method of ["GET", "POST"] as const) hook.route({
      method, url: "/api/v1/public/heartbeat/:token", bodyLimit: 64 * 1024, config: { public: true, rateLimit: { max: 120, timeWindow: "1 minute" } }, logLevel: "warn", exposeHeadRoute: false,
      schema: { tags, security: [], summary: "Lebenszeichen einer überwachten Anwendung; ein mitgesendeter Inhalt wird verworfen", params: { type: "object", required: ["token"], properties: { token: { type: "string", maxLength: 100 } } }, response: { 200: { type: "object", properties: { ok: { type: "boolean" } } } } },
      handler: async (req) => {
        if (!(await beat(x, sha256((req.params as { token: string }).token)))) throw new AppError(404, "LINK_INVALID");
        return { ok: true };
      },
    });
  });
}
