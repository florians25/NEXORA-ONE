import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import type { Config } from "./config.ts";
import type { Database } from "./db.ts";
import { httpDuration, httpRequests, metric, recorded, type Sample } from "./metrics.ts";
import { readState, type RunState } from "./modules/operations/health.ts";
import { watchState } from "./modules/operations/monitor.ts";
import { runInTrace, startTrace, traceFields, type Trace } from "./trace.ts";
import { buildInfo } from "./version.ts";

const traces = new WeakMap<http.IncomingMessage, Trace>();
/** Fastify-Einstellungen: jede Logzeile einer Anfrage trägt die Vorgangskennung statt einer laufenden Nummer. */
export const traceOptions = {
  genReqId: (raw) => {
    const trace = startTrace(raw.headers.traceparent);
    traces.set(raw as http.IncomingMessage, trace);
    return trace.traceId;
  },
  childLoggerFactory: (logger, _bindings, options, raw) => logger.child(traceFields(traces.get(raw as http.IncomingMessage)), options),
} satisfies Pick<FastifyServerOptions, "genReqId" | "childLoggerFactory">;

/** Vorgangskennung, Dauer und langsame Vorgänge. Muss vor allen anderen Hooks angemeldet sein. */
export function observe(app: FastifyInstance, db: Database, config: Config) {
  const slowRequest = config.slowRequestMs ?? 0;
  app.addHook("onRequest", (req, reply, done) => {
    reply.header("x-trace-id", req.id);
    runInTrace(traces.get(req.raw)!, done);
  });
  // Nach dem Einlesen des Inhalts liefe der Rest sonst außerhalb des Vorgangs
  app.addHook("preValidation", (req, _reply, done) => { runInTrace(traces.get(req.raw)!, done); });
  app.addHook("onResponse", (req, reply, done) => {
    const route = req.is404 ? "(keine)" : req.routeOptions.url ?? "(keine)", ms = reply.elapsedTime;
    httpRequests.add({ method: req.method, route, status: reply.statusCode });
    httpDuration.observe({ method: req.method, route }, ms);
    if (slowRequest && ms >= slowRequest) {
      const t = traces.get(req.raw)!;
      app.log.warn({ ...traceFields(t), method: req.method, route, status: reply.statusCode, ms: Math.round(ms), queries: t.queries, queryMs: Math.round(t.queryMs) }, "langsame Anfrage");
    }
    done();
  });
  db.slowQueryMs = config.slowQueryMs ?? 0;
  // Nur der Abfragetext mit Platzhaltern, nie die Werte
  db.onSlowQuery = (sql, ms, trace) => app.log.warn({ ...traceFields(trace), ms: Math.round(ms), sql: sql.replace(/\s+/g, " ").trim().slice(0, 600) }, "langsame Datenbankabfrage");
}

// ── Abruf ──
interface QueueRow { kind: string; waiting: number; running: number; retrying: number; failed: number; oldest_due: Date | null }
const seconds = (at: string | Date | null | undefined): Sample[] => (at ? [[{}, Math.floor(new Date(at).getTime() / 1000)]] : []);

export function metricsReader(db: Database, config: Config) {
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  const read = async () => ({
    queue: (await db.pool.query<QueueRow>("SELECT * FROM job_metrics()")).rows,
    pulse: (await db.pool.query<{ at: Date }>("SELECT at FROM worker_pulse")).rows[0]?.at,
  });
  let pending: ReturnType<typeof read> | undefined;
  /** Ist der Pool erschöpft, sollen gerade dann die übrigen Kennzahlen ankommen: höchstens zwei Sekunden warten, nie mehrfach anstehen. */
  const fromDatabase = async () => {
    pending ??= read().finally(() => { pending = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), 2000); });
    return Promise.race([pending.catch(() => null), late]).finally(() => clearTimeout(timer));
  };
  return async (): Promise<string> => {
    const state = config.stateDir, memory = process.memoryUsage(), cpu = process.cpuUsage(), { pool } = db;
    const [data, watch, backup, offsite] = await Promise.all([
      fromDatabase(), watchState(config), state ? readState<RunState>(state, "backup-success") : null, state ? readState<RunState>(state, "offsite-success") : null,
    ]);
    const queue = data?.queue ?? [], due = queue.flatMap((r) => (r.oldest_due ? [r.oldest_due.getTime()] : [])), last = watch?.fresh ? watch.state : null;
    const jobs: Sample[] = queue.flatMap((r) => (["waiting", "running", "retrying", "failed"] as const).map((s): Sample => [{ kind: r.kind, state: s }, r[s]]));
    const result = (r: RunState | null | undefined): Sample[] => (r ? [[{}, r.result === "ok" ? 1 : 0]] : []);
    const lines = [
      ...metric("nexora_build_info", "gauge", "Laufende Version", [[{ version: buildInfo.version }, 1]]),
      ...recorded.flatMap((m) => m.lines()),
      ...metric("nexora_db_up", "gauge", "Datenbank hat den Abruf innerhalb von zwei Sekunden beantwortet", [[{}, data ? 1 : 0]]),
      ...metric("nexora_db_pool_connections", "gauge", "Verbindungen im Datenbankpool", [[{ state: "idle" }, pool.idleCount], [{ state: "busy" }, pool.totalCount - pool.idleCount]]),
      ...metric("nexora_db_pool_max", "gauge", "Größe des Datenbankpools", [[{}, pool.options.max]]),
      ...metric("nexora_db_pool_waiting", "gauge", "Zugriffe, die auf eine freie Verbindung warten", [[{}, pool.waitingCount]]),
      ...metric("nexora_jobs", "gauge", "Hintergrundaufgaben je Art und Zustand; retrying ist Teil von waiting", jobs),
      ...(data ? metric("nexora_job_oldest_due_age_seconds", "gauge", "Alter der ältesten fälligen, noch nicht begonnenen Aufgabe", [[{}, due.length ? Math.max(0, Math.round((Date.now() - Math.min(...due)) / 1000)) : 0]]) : []),
      ...metric("nexora_worker_last_seen_timestamp_seconds", "gauge", "Letztes Lebenszeichen des Hintergrunddienstes", seconds(data?.pulse)),
      ...metric("nexora_backup_last_success_timestamp_seconds", "gauge", "Letzte erfolgreiche Sicherung; fehlt, wenn nichts bekannt ist", seconds((backup ?? last?.backup.success)?.at)),
      ...metric("nexora_backup_last_run_ok", "gauge", "Letzter Sicherungslauf erfolgreich", result(last?.backup.last)),
      ...metric("nexora_offsite_last_success_timestamp_seconds", "gauge", "Letzte erfolgreiche Übertragung an den zweiten Ort", seconds(offsite?.at)),
      ...metric("nexora_offsite_last_run_ok", "gauge", "Letzte Übertragung an den zweiten Ort erfolgreich", result(last?.offsite.last)),
      ...metric("nexora_disk_free_bytes", "gauge", "Freier Speicherplatz laut Betriebsüberwachung", last?.disk ? [[{}, last.disk.freeBytes]] : []),
      ...metric("process_resident_memory_bytes", "gauge", "Arbeitsspeicher des Prozesses", [[{}, memory.rss]]),
      ...metric("nodejs_heap_size_used_bytes", "gauge", "Belegter Heap", [[{}, memory.heapUsed]]),
      ...metric("process_cpu_seconds_total", "counter", "Verbrauchte Rechenzeit", [[{}, (cpu.user + cpu.system) / 1e6]]),
      ...metric("process_start_time_seconds", "gauge", "Start des Prozesses", [[{}, Math.floor(performance.timeOrigin / 1000)]]),
      ...metric("nodejs_eventloop_lag_p99_seconds", "gauge", "Verzögerung der Ereignisschleife seit dem letzten Abruf, 99. Perzentil", [[{}, Number.isNaN(lag.percentile(99)) ? 0 : lag.percentile(99) / 1e9]]),
    ];
    lag.reset();
    return `${lines.join("\n")}\n`;
  };
}

/** Eigener Anschluss nur für die Kennzahlen: Der öffentliche Proxy leitet an die Anwendung und erreicht ihn dadurch nie. */
export async function startMetrics(db: Database, config: Config) {
  const { metrics } = config;
  if (!metrics) return null;
  const read = metricsReader(db, config), digest = (v: string) => createHash("sha256").update(v).digest(), expected = digest(`Bearer ${metrics.token}`);
  const server = http.createServer((req, res) => {
    const answer = (status: number, text: string, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers }); res.end(text); };
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) return answer(401, "Zugangsschlüssel fehlt oder ist falsch\n", { "www-authenticate": "Bearer" });
    if (req.method !== "GET" || req.url !== "/metrics") return answer(404, "Nicht gefunden\n");
    read().then((text) => answer(200, text, { "content-type": "text/plain; version=0.0.4; charset=utf-8" }), () => answer(500, "Kennzahlen nicht lesbar\n"));
  });
  await new Promise<void>((done, fail) => { server.once("error", fail).listen(metrics.port, metrics.host, done); });
  return server;
}
