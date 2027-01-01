import { FINAL_STATUSES, localDay, type TicketStatus } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { ProbeError, probeDns, probeHttp, probeMail, probeTcp, probeTls, type DnsRecord } from "../../outbound.ts";
import { systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";
import { create } from "../repair/intake.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { holders, notify } from "./processes.ts";
import { openIncident, resolveIncident } from "./status.ts";

// Überwachung externer Anwendungen. Der Netzaufruf läuft immer außerhalb einer Transaktion; das Ergebnis trägt `record` je Prüfung für sich ein.

export const MONITOR_KINDS = ["http", "tcp", "heartbeat", "tls", "dns", "mail", "system"] as const;
export type MonitorKind = (typeof MONITOR_KINDS)[number];
/** Was „Nexora selbst“ umfasst: Arten aus der Betriebsüberwachung */
export const SYSTEM_PARTS: Record<string, string[]> = { application: ["database", "worker", "jobs"], mail: ["mail"], backup: ["backup", "offsite", "disk", "watch"] };
export interface Monitor {
  id: string; version: number; name: string; kind: MonitorKind; target: string; method: "GET" | "HEAD"; expect_status: string; must_contain: string; must_not_contain: string;
  interval_seconds: number; timeout_seconds: number; grace_seconds: number; attempts: number; slow_ms: number | null; cert_days: number;
  record_type: DnsRecord; json_path: string; json_value: string;
  partner_id: string | null; component_id: string | null; open_ticket: boolean; queue_id: string | null; publish: boolean; show_response: boolean; active: boolean;
}
type Target = Pick<Monitor, "kind" | "target" | "method" | "expect_status" | "must_contain" | "must_not_contain" | "timeout_seconds" | "record_type" | "json_path" | "json_value">;
export interface Result { ok: boolean; ms: number | null; error: string; detail: string; certExpiresAt: Date | null }
export interface MonitorContext { db: Database; config: Config; odata: ODataService }

/** Gesucht wird in den ersten 512 KB der Antwort; gespeichert wird davon nichts. */
const READ_BYTES = 512 * 1024;
/** Lebenszeichen werden so oft nachgesehen, unabhängig von ihrem Rhythmus */
const HEARTBEAT_STEP = 60;
/** Kommt der Ausfall so bald wieder, gehört er zum alten Ticket */
const FLAP_MINUTES = 60;
const LANES = 6, BUDGET_MS = 50_000;
const STEP = `CASE m.kind WHEN 'heartbeat' THEN ${HEARTBEAT_STEP} ELSE m.interval_seconds END`;

const ranges = (text: string) => text.split(",").map((part) => part.split("-").map(Number)).map(([from, to]) => ({ from: from!, to: to ?? from! }));

/** Wert unter `status` oder `checks.0.state`; undefined, wenn es ihn nicht gibt */
function valueAt(text: string, path: string): unknown {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  for (const key of path.split(".")) { if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined; value = (value as Record<string, unknown>)[key]; }
  return value;
}
const short = (text: string) => (text.length > 120 ? `${text.slice(0, 119)}…` : text);
/** Nexora selbst: gestört ist, was die Betriebsüberwachung gerade als Störung führt */
async function measure(x: Pick<MonitorContext, "db" | "config">, tenantId: string, m: Monitor): Promise<Result | null> {
  if (m.kind === "heartbeat") return null;
  if (m.kind !== "system") return probe(x.config, m);
  const start = performance.now();
  const { rows } = await x.db.asPrincipal(systemPrincipal(tenantId), (c) => c.query("SELECT DISTINCT kind FROM system_alert WHERE resolved_at IS NULL AND notified_at IS NOT NULL AND kind = ANY($1) ORDER BY kind", [SYSTEM_PARTS[m.target] ?? []]));
  return { ok: !rows.length, ms: rows.length ? null : Math.max(1, Math.round(performance.now() - start)), error: rows.length ? "system" : "", detail: rows.map((r) => r.kind as string).join(", "), certExpiresAt: null };
}
export const measureNow = measure;

/** Führt eine Prüfung aus und wirft nie: Jeder Fehlschlag ist ein Ergebnis. */
export async function probe(config: Config, m: Target): Promise<Result> {
  const start = performance.now(), timeoutMs = m.timeout_seconds * 1000;
  const done = (error = "", detail = "", certExpiresAt: Date | null = null): Result => ({ ok: !error, ms: error ? null : Math.max(1, Math.round(performance.now() - start)), error, detail, certExpiresAt });
  try {
    if (m.kind === "tcp") { await probeTcp(config, m.target, timeoutMs); return done(); }
    if (m.kind === "tls") return done("", "", await probeTls(config, m.target, timeoutMs));
    if (m.kind === "mail") return done("", "", await probeMail(config, m.target, timeoutMs));
    if (m.kind === "dns") {
      const found = await probeDns(m.target, m.record_type, timeoutMs, config.dnsServers), plain = (v: string) => v.toLowerCase().replace(/\.$/, "");
      // TXT-Einträge sind lang, dort genügt ein Ausschnitt
      if (m.must_contain && !found.some((v) => (m.record_type === "TXT" ? v.includes(m.must_contain) : plain(v) === plain(m.must_contain)))) return done("record", short(found.join(", ")));
      return done();
    }
    const expected = ranges(m.expect_status), search = !!(m.must_contain || m.must_not_contain || m.json_path);
    const res = await probeHttp(config, m.target, {
      method: m.method, timeoutMs, readBytes: search ? READ_BYTES : 0,
      // Nur ein einzeln genannter Code meint die Weiterleitung selbst; „200-399“ folgt ihr
      expects: (status) => expected.some((r) => r.from === status && r.to === status),
    });
    if (!expected.some((r) => res.status >= r.from && res.status <= r.to)) return done("status", String(res.status), res.certExpiresAt);
    if (m.must_contain && !res.text.includes(m.must_contain)) return done("text_missing", "", res.certExpiresAt);
    if (m.must_not_contain && res.text.includes(m.must_not_contain)) return done("text_found", "", res.certExpiresAt);
    if (m.json_path) {
      const value = valueAt(res.text, m.json_path), found = typeof value === "object" ? JSON.stringify(value) : String(value);
      if (value === undefined) return done("json_missing", m.json_path, res.certExpiresAt);
      if (m.json_value && found !== m.json_value) return done("json_value", short(`${m.json_path} = ${found}`), res.certExpiresAt);
    }
    return done("", "", res.certExpiresAt);
  } catch (e) {
    if (e instanceof ProbeError) return done(e.code, e.detail);
    return done("connect", (e as { code?: string }).code ?? "");
  }
}

interface Open { id: string; task_id: string | null; event_id: string | null }
const SYSTEM = ["ticket.read", "ticket.create", "ticket.write", "ticket.internal"];
const systemOf = (tenantId: string): Principal => ({ ...systemPrincipal(tenantId), permissions: new Set(SYSTEM) });
const internalNote = (c: Client, p: Principal, t: { id: string; partner_id: string }, text: string) =>
  c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [p.tenantId, t.partner_id, t.id, text]);
const lockTicket = async (c: Client, id: string | null) => (id ? (await c.query("SELECT id, partner_id, status, assignee_id FROM task WHERE id = $1 FOR UPDATE", [id])).rows[0] : undefined) as { id: string; partner_id: string; status: TicketStatus; assignee_id: string | null } | undefined;

const REASONS: Record<string, string> = {
  blocked: "Adresse liegt in einem gesperrten Netz", dns: "Name konnte nicht aufgelöst werden", refused: "Verbindung abgelehnt", connect: "Verbindung fehlgeschlagen", timeout: "Zeitüberschreitung", redirects: "zu viele oder fehlerhafte Weiterleitungen",
  status: "unerwarteter Statuscode", text_missing: "erwarteter Text fehlt", text_found: "unerwünschter Text gefunden", cert_expired: "Zertifikat abgelaufen", cert_name: "Zertifikat passt nicht zum Namen", cert_untrusted: "Zertifikat ist nicht vertrauenswürdig", missed: "Lebenszeichen ist ausgeblieben",
  greeting: "Server meldet sich nicht als Mailserver", record: "DNS-Eintrag weicht ab", json_missing: "Wert fehlt in der Antwort", json_value: "Wert in der Antwort weicht ab", system: "Nexora meldet selbst eine Störung",
};
const reasonOf = (error: string, detail: string) => `${REASONS[error] ?? error}${detail ? ` (${detail})` : ""}`;

/** Ticket zum Ausfall: das offene von eben, sonst ein neues. Der Grund steht intern, weil Kunden das Ticket sehen. */
async function ticketFor(c: Client, { odata }: MonitorContext, p: Principal, m: Monitor, outageId: string, since: Date, reason: string): Promise<string> {
  const last = (await c.query("SELECT task_id FROM monitor_outage WHERE monitor_id = $1 AND id <> $2 AND task_id IS NOT NULL AND ended_at > now() - make_interval(mins => $3) ORDER BY ended_at DESC LIMIT 1", [m.id, outageId, FLAP_MINUTES])).rows[0];
  const previous = last && await lockTicket(c, last.task_id);
  if (previous && previous.partner_id === m.partner_id && !FINAL_STATUSES.includes(previous.status)) {
    const text = `Überwachung meldet erneut einen Ausfall: ${reason}`;
    if (previous.status === "resolved") await changeTicketStatus(c, p, previous.id, "*", { status: "in_progress", note: text }); else await internalNote(c, p, previous, text);
    return previous.id;
  }
  if (["blocked", "archived"].includes((await c.query("SELECT status FROM business_partner WHERE id = $1", [m.partner_id])).rows[0].status)) throw new AppError(409, "PARTNER_BLOCKED");
  const at = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(since);
  const id = await create(odata, c, p, "Tickets", { Type: "incident", PartnerID: m.partner_id, Title: `Ausfall: ${m.name}`, Description: `Unsere Überwachung erreicht „${m.name}“ seit ${at} Uhr nicht wie erwartet.`, Impact: 2, Urgency: 1, ...(m.queue_id ? { QueueID: m.queue_id } : {}) }, "");
  await internalNote(c, p, { id, partner_id: m.partner_id! }, `Grund: ${reason}${m.target ? `\nZiel: ${m.target}` : ""}`);
  return id;
}

async function begin(c: Client, x: MonitorContext, p: Principal, m: Monitor, since: Date, error: string, detail: string) {
  const id: string = (await c.query("INSERT INTO monitor_outage (tenant_id, monitor_id, started_at, error, detail) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, m.id, since, error, detail])).rows[0].id;
  await notify(c, p.tenantId, "itsm_monitor", `monitor:${id}:down`, await holders(c, "ticket.write"), { route: "monitor", id: m.id, title: m.name, state: "down", error });
  if (m.publish && m.component_id) {
    // Mehrere Prüfungen desselben Dienstes teilen sich eine Meldung
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 21))", [m.component_id]);
    const service = (await c.query("SELECT id, name, partner_id, public FROM status_component WHERE id = $1", [m.component_id])).rows[0];
    const shared = (await c.query("SELECT e.id FROM monitor_outage o JOIN monitor k ON k.id = o.monitor_id JOIN status_event e ON e.id = o.event_id WHERE k.component_id = $1 AND o.ended_at IS NULL AND e.state <> 'resolved' LIMIT 1", [m.component_id])).rows[0];
    // Name der Prüfung, Ziel und Grund bleiben intern
    const event = shared?.id ?? await openIncident(c, p, { id: service.id, partnerId: service.partner_id, public: service.public }, since, `Störung: ${service.name}`.slice(0, 200), "Unsere Überwachung meldet eine Störung. Wir prüfen die Ursache. / Our monitoring reports a disruption. We are investigating.");
    await c.query("UPDATE monitor_outage SET event_id = $2 WHERE id = $1", [id, event]);
  }
  if (!m.open_ticket || !m.partner_id) return;
  await c.query("SAVEPOINT ticket");
  try {
    const task = await ticketFor(c, x, p, m, id, since, reasonOf(error, detail));
    await c.query("UPDATE monitor_outage SET task_id = $2 WHERE id = $1", [id, task]);
  } catch (e) {
    // Ohne Ticket bleibt der Ausfall trotzdem festgehalten; der Grund steht an der Prüfung
    await c.query("ROLLBACK TO SAVEPOINT ticket");
    if (!(e instanceof AppError)) throw e;
    await c.query("UPDATE monitor_outage SET problem = $2 WHERE id = $1", [id, e.code]);
  }
}

async function recover(c: Client, p: Principal, m: Monitor, open: Open, now: Date) {
  await c.query("UPDATE monitor_outage SET ended_at = greatest($2, started_at) WHERE id = $1", [open.id, now]);
  if (open.event_id) {
    if (m.component_id) await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 21))", [m.component_id]);
    if (!(await c.query("SELECT 1 FROM monitor_outage WHERE event_id = $1 AND ended_at IS NULL", [open.event_id])).rowCount)
      await resolveIncident(c, p, open.event_id, "Der Dienst ist wieder erreichbar. / The service is available again.");
  }
  const ticket = await lockTicket(c, open.task_id);
  if (ticket && ticket.status !== "resolved" && !FINAL_STATUSES.includes(ticket.status)) {
    const text = `Überwachung meldet: „${m.name}“ ist wieder erreichbar.`;
    // Arbeitet schon jemand daran, entscheidet diese Person
    if (ticket.assignee_id || (await c.query("SELECT 1 FROM monitor_outage WHERE task_id = $1 AND ended_at IS NULL", [ticket.id])).rowCount) await internalNote(c, p, ticket, text);
    else {
      if (ticket.status === "new") await changeTicketStatus(c, p, ticket.id, "*", { status: "in_progress" });
      await changeTicketStatus(c, p, ticket.id, "*", { status: "resolved", resolution: text });
    }
  }
  await notify(c, p.tenantId, "itsm_monitor", `monitor:${open.id}:up`, await holders(c, "ticket.write"), { route: "monitor", id: m.id, title: m.name, state: "up" });
}

/** Pausieren oder Löschen beendet nur die Messung. Ob die Störung vorbei ist, weiß Nexora dann nicht: Ticket und Statusmeldung bleiben offen. */
export async function abandon(c: Client, tenantId: string, monitorId: string) {
  const { rows } = await c.query("UPDATE monitor_outage SET ended_at = greatest(now(), started_at) WHERE monitor_id = $1 AND ended_at IS NULL RETURNING task_id", [monitorId]);
  const ticket = await lockTicket(c, rows[0]?.task_id ?? null);
  if (ticket && !FINAL_STATUSES.includes(ticket.status)) await internalNote(c, systemOf(tenantId), ticket, "Die Überwachung wurde während des Ausfalls beendet. Ob die Störung vorbei ist, bitte selbst prüfen.");
}

/**
 * Trägt ein Ergebnis ein: Zustand, Messwert, Verfügbarkeit, Beginn oder Ende eines Ausfalls. Lebenszeichen haben kein Ergebnis von außen, hier entscheidet die Uhr.
 * Hat sich die Einrichtung seit dem Aufruf geändert, verfällt das Ergebnis.
 */
export async function record(c: Client, x: MonitorContext, tenantId: string, id: string, version: number, outcome: Result | null): Promise<void> {
  const m = (await c.query("SELECT * FROM monitor WHERE id = $1 FOR SHARE", [id])).rows[0] as Monitor | undefined;
  if (!m?.active || m.version !== version) return;
  const s = (await c.query("SELECT * FROM monitor_state WHERE monitor_id = $1 FOR UPDATE", [id])).rows[0];
  const now: Date = (await c.query("SELECT clock_timestamp() AS now")).rows[0].now, p = systemOf(tenantId);
  const step = m.kind === "heartbeat" ? HEARTBEAT_STEP : m.interval_seconds, seconds = s.checked_at ? Math.max(0, (now.getTime() - s.checked_at.getTime()) / 1000) : 0;
  // War Nexora selbst aus, zählt die Lücke weder als Ausfall noch als Verfügbarkeit, und alte Fehlversuche verfallen
  const gap = !s.checked_at || seconds > 2 * step + 120, listening: Date = gap ? now : s.listening_since;
  const open = (await c.query("SELECT id, task_id, event_id FROM monitor_outage WHERE monitor_id = $1 AND ended_at IS NULL FOR UPDATE", [id])).rows[0] as Open | undefined;
  const calm = !!m.component_id && !!(await c.query(
    `SELECT 1 FROM status_event e JOIN status_event_scope k ON k.event_id = e.id WHERE k.component_id = $1 AND e.kind = 'maintenance'
       AND (e.state = 'in_progress' OR (e.state = 'scheduled' AND e.starts_at <= $2 AND e.ends_at > $2)) LIMIT 1`, [m.component_id, now])).rowCount;

  let result = outcome, late = now;
  if (m.kind === "heartbeat") {
    if (!s.beat_at) { await c.query("UPDATE monitor_state SET checked_at = $2, listening_since = $3 WHERE monitor_id = $1", [id, now, listening]); return; }
    const from = open ? s.beat_at.getTime() : Math.max(s.beat_at.getTime(), listening.getTime());
    late = new Date(from + (m.interval_seconds + m.grace_seconds) * 1000);
    result = { ok: now <= late, ms: null, error: now <= late ? "" : "missed", detail: "", certExpiresAt: null };
  }
  if (!result) return;

  const need = m.kind === "heartbeat" ? 1 : m.attempts;
  const failures = result.ok || calm ? 0 : (gap ? 0 : s.failures) + 1;
  const failingSince: Date | null = failures ? (failures > 1 ? s.failing_since : late < now ? late : now) : null;
  const starts = !!failures && !open && failures >= need;
  const state = calm ? "maintenance" : result.ok ? (m.slow_ms && result.ms! > m.slow_ms ? "slow" : "up") : open || starts ? "down" : ["up", "slow"].includes(s.state) ? s.state : "pending";
  const counts = !gap && !calm && s.state !== "maintenance" && !(m.kind === "heartbeat" && s.state === "pending") && seconds > 0;
  const down = !!open || (starts && failingSince! < now);
  if (counts) await c.query("SELECT monitor_count($1, $2, $3, true, $4)", [id, s.checked_at, now, !!open]);
  await c.query("INSERT INTO monitor_sample (tenant_id, monitor_id, at, seconds, down, ok, response_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)", [tenantId, id, now, counts ? seconds.toFixed(3) : "0", counts && down, result.ok, result.ms]);
  if (starts) {
    // Ab dem ersten Fehlversuch rückwirkend: Ausfallliste und Prozentwert zählen dieselbe Zeit
    await c.query("SELECT monitor_count($1, $2, $3, false, true)", [id, failingSince, now]);
    await c.query("UPDATE monitor_sample SET down = true WHERE monitor_id = $1 AND at > $2 AND seconds > 0", [id, failingSince]);
  }
  await c.query(
    `UPDATE monitor_state SET state = $2, since = CASE WHEN state = $2 THEN since ELSE $3 END, failures = $4, failing_since = $5, checked_at = $6, response_ms = $7, error = $8, detail = $9, listening_since = $10,
       cert_expires_at = CASE WHEN $11::timestamptz IS NULL AND $12 THEN cert_expires_at ELSE $11 END WHERE monitor_id = $1`,
    [id, state, starts ? failingSince : now, failures, failingSince, now, result.ms, result.error, result.detail, listening, result.certExpiresAt, !result.ok]);
  if (result.ok && open) await recover(c, p, m, open, now);
  if (starts) await begin(c, x, p, m, failingSince!, result.error, result.detail);
  const until = result.certExpiresAt;
  if (until && m.cert_days && until.getTime() < now.getTime() + m.cert_days * 86_400_000)
    // Je Zertifikat eine Meldung: Der Schlüssel enthält sein Ablaufdatum
    await notify(c, tenantId, "itsm_monitor", `monitor-cert:${id}:${until.toISOString()}`, await holders(c, "ticket.write"), { route: "monitor", id, title: m.name, state: "cert", due: localDay(until.getTime(), "Europe/Berlin") });
}

/** Meldung einer fremden Anwendung. Liefert false, wenn die Adresse nicht (mehr) gilt. */
export async function beat(x: MonitorContext, hash: string): Promise<boolean> {
  const found = (await x.db.pool.query("SELECT * FROM monitor_by_token($1)", [hash])).rows[0] as { tenant_id: string; monitor_id: string } | undefined;
  if (!found) return false;
  await x.db.asPrincipal(systemPrincipal(found.tenant_id), async (c) => {
    const m = (await c.query("SELECT version FROM monitor WHERE id = $1 FOR SHARE", [found.monitor_id])).rows[0];
    if (!m) return;
    await c.query("UPDATE monitor_state SET beat_at = now() WHERE monitor_id = $1", [found.monitor_id]);
    await record(c, x, found.tenant_id, found.monitor_id, m.version, null);
  });
  return true;
}

/** Arbeitet ab, was fällig ist. Belegt wird einzeln: Mehrere Prozesse teilen sich die Prüfungen, keine läuft doppelt. */
async function run(job: Job, { db, config }: JobContext, model: Model) {
  const x: MonitorContext = { db, config, odata: new ODataService(model, db) }, system = systemPrincipal(job.tenant_id), until = Date.now() + BUDGET_MS, errors: unknown[] = [];
  const claim = () => db.asPrincipal(system, async (c) => (await c.query(
    `UPDATE monitor_state s SET due_at = greatest(s.due_at + make_interval(secs => ${STEP}), now() + make_interval(secs => ${STEP} / 2)) FROM monitor m
     WHERE m.id = s.monitor_id AND s.monitor_id = (SELECT q.monitor_id FROM monitor_state q JOIN monitor k ON k.id = q.monitor_id WHERE k.active AND q.due_at <= now() ORDER BY q.due_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED) RETURNING m.*`)).rows[0] as Monitor | undefined);
  const lane = async () => {
    while (Date.now() < until) {
      const m = await claim();
      if (!m) return;
      try {
        const result = await measure(x, job.tenant_id, m);
        await db.asPrincipal(system, (c) => record(c, x, job.tenant_id, m.id, m.version, result));
      } catch (e) { errors.push(e); } // eine gestörte Prüfung hält die übrigen nicht auf
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  if (errors.length) throw errors[0];
}
export const monitorJobs = (model: Model): Record<string, JobHandler> => ({ "monitor.run": { run: (job, context) => run(job, context, model), aside: true } });
