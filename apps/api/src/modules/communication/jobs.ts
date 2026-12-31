import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { jobDuration, jobRuns } from "../../metrics.ts";
import { runInTrace, startTrace, traceFields } from "../../trace.ts";
import { requirePrincipal } from "../auth.ts";
import type { Stores } from "./storage.ts";

export interface Job {
  id: string; tenant_id: string; kind: string; key: string; ref_id: string | null; payload: Record<string, unknown>;
  attempts: number; max_attempts: number; lock_token: string; created_at: Date;
  /** Vorgang, der die Aufgabe ausgelöst hat */
  trace: string | null;
}
export interface JobContext { db: Database; config: Config; stores: Stores }
/**
 * `tx`: Arbeit und Abschluss in einer Transaktion, also genau einmal.
 * `run`: Zugriff nach außen (E-Mail, Virenscanner). Nach einem Absturz kann der Schritt ein zweites Mal laufen.
 * `aside`: wartet lange auf fremde Systeme und darf deshalb die übrigen Aufgaben nicht aufhalten.
 */
export type JobHandler =
  | { tx: (c: Client, job: Job, context: JobContext) => Promise<void> }
  | { run: (job: Job, context: JobContext) => Promise<void>; aside?: true };

/** Wiederholen hilft nicht, z. B. bei abgelehntem Empfänger. */
export class PermanentError extends Error {}

/** Hintergrunddienst: Mandant ohne Benutzer; im Protokoll erscheint er als „System“. */
export const systemPrincipal = (tenantId: string): Principal => ({ tenantId, userId: "", membershipId: "", partnerId: null, permissions: new Set() });

const LEASE = "5 minutes";
const BATCH = 4;
/** 30 s, 1 min, 2 min … höchstens 6 h, leicht gestreut */
const backoff = (attempts: number) => Math.round(Math.min(30 * 2 ** (attempts - 1), 21_600) * (0.9 + Math.random() * 0.2));

/** Kurzer Fehlertext für die Aufgabenübersicht; keine Adressen mit Zugangsdaten. */
export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string };
  return [e.code, e.message].filter(Boolean).join(": ").replace(/\/\/[^/@\s]+@/g, "//***@").replace(/\s+/g, " ").slice(0, 500) || "Unbekannter Fehler";
}

export async function enqueue(c: Client, tenantId: string, kind: string, key: string, refId: string | null, payload: object = {}, maxAttempts = 8) {
  await c.query("INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, key) DO NOTHING",
    [tenantId, kind, key, refId, JSON.stringify(payload), maxAttempts]);
}

/** Lebenszeichen für die Überwachung: der Hintergrunddienst arbeitet. */
export const pulse = (db: Database) => db.pool.query("UPDATE worker_pulse SET at = now()");

/** Verteilt Aufgaben aus PostgreSQL. Mehrere Prozesse dürfen gleichzeitig laufen (SKIP LOCKED). */
export class Worker {
  private context: JobContext;
  private handlers: Record<string, JobHandler>;
  private log: Pick<FastifyBaseLogger, "error" | "warn" | "info">;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<unknown> = Promise.resolve();
  private stopped = true;
  private aside = new Set<Promise<void>>();
  constructor(context: JobContext, handlers: Record<string, JobHandler>, log: Pick<FastifyBaseLogger, "error" | "warn" | "info">) {
    this.context = context;
    this.handlers = handlers;
    this.log = log;
  }

  private execute(job: Job) { return runInTrace(startTrace(job.trace), () => this.perform(job)); }
  private async perform(job: Job) {
    const { db } = this.context, start = performance.now();
    const ended = (result: "done" | "retry" | "failed") => {
      const ms = performance.now() - start;
      // Unbekannte Arten stammen nicht aus dem Code und erhalten keine eigene Reihe
      const kind = this.handlers[job.kind] ? job.kind : "(unbekannt)";
      jobDuration.observe({ kind }, ms); jobRuns.add({ kind, result });
      return Math.round(ms);
    };
    const system = systemPrincipal(job.tenant_id);
    // Nur wer die Sperre noch hält, darf das Ergebnis eintragen
    const finish = async (c: Client) => {
      const done = await c.query(
        "UPDATE job SET status = 'done', last_error = '', finished_at = now(), locked_until = NULL, lock_token = NULL WHERE id = $1 AND lock_token = $2", [job.id, job.lock_token]);
      if (!done.rowCount) throw new Error("Sperre verloren");
    };
    try {
      const handler = this.handlers[job.kind];
      if (!handler) throw new PermanentError(`Unbekannte Aufgabe ${job.kind}`);
      if ("tx" in handler) await db.asPrincipal(system, async (c) => { await handler.tx(c, job, this.context); await finish(c); });
      else { await handler.run(job, this.context); await db.asPrincipal(system, finish); }
      this.log.info({ ...traceFields(), job: job.id, kind: job.kind, attempt: job.attempts, ms: ended("done") }, "Aufgabe erledigt");
    } catch (error) {
      const final = error instanceof PermanentError || job.attempts >= job.max_attempts;
      this.log.warn({ ...traceFields(), job: job.id, kind: job.kind, attempt: job.attempts, ms: ended(final ? "failed" : "retry"), final, reason: describe(error) }, "Aufgabe fehlgeschlagen");
      await db.asPrincipal(system, (c) => c.query(
        `UPDATE job SET status = $3, last_error = $4, run_at = now() + make_interval(secs => $5), finished_at = CASE WHEN $3 = 'failed' THEN now() END, locked_until = NULL, lock_token = NULL
         WHERE id = $1 AND lock_token = $2`, [job.id, job.lock_token, final ? "failed" : "queued", describe(error), backoff(job.attempts)]));
    }
  }

  /** Ein Durchlauf; liefert die Zahl bearbeiteter Aufgaben. */
  async tick(): Promise<number> {
    const { rows } = await this.context.db.pool.query<Job>("SELECT * FROM claim_jobs($1, $2::interval)", [BATCH, LEASE]);
    await Promise.all(rows.map((job) => {
      const handler = this.handlers[job.kind], work = this.execute(job);
      if (!handler || !("aside" in handler)) return work;
      const tracked: Promise<void> = work.catch((error: unknown) => { this.log.error({ reason: describe(error) }, "Aufgabenverteilung gestört"); }).finally(() => { this.aside.delete(tracked); });
      this.aside.add(tracked);
      return undefined;
    }));
    return rows.length;
  }
  private async plan() {
    await this.context.db.pool.query("SELECT schedule_jobs(), schedule_time_sheet_jobs(), schedule_time_billing_jobs(), schedule_repair_parts_jobs(), schedule_contract_jobs(), schedule_sales_jobs(), schedule_itsm_jobs(), schedule_document_jobs(), schedule_repair_jobs(), schedule_controlling_jobs(), schedule_workflow_jobs(), schedule_notice_jobs(), schedule_operations_jobs(), schedule_desk_jobs(), schedule_knowledge_jobs(), schedule_device_jobs(), schedule_worktime_jobs(), schedule_monitor_jobs(), forget_status_subscribers()");
    await pulse(this.context.db);
  }
  /** Plant fällige Daueraufgaben und arbeitet, bis nichts mehr ansteht. */
  async drain() {
    await this.plan();
    do { await Promise.all(this.aside); } while (await this.tick() || this.aside.size);
  }

  start(intervalMs = 2000) {
    if (!this.stopped) return;
    this.stopped = false;
    let planned = 0;
    const loop = async () => {
      let busy = 0;
      try {
        if (Date.now() - planned > 30_000) { planned = Date.now(); await this.plan(); }
        busy = await this.tick();
      } catch (error) { this.log.error({ reason: describe(error) }, "Aufgabenverteilung gestört"); }
      if (!this.stopped) this.timer = setTimeout(() => { this.active = loop(); }, busy === BATCH ? 0 : intervalMs);
    };
    this.active = loop();
  }
  /** Beendet laufende Aufgaben geordnet; nicht begonnene bleiben in der Datenbank. */
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
    await Promise.all(this.aside);
  }
}

const COLUMNS = `id, kind, status, attempts, max_attempts AS "maxAttempts", run_at AS "runAt", last_error AS "lastError", finished_at AS "finishedAt", created_at AS "createdAt", version`;

/** Aufgabenübersicht für Administratoren. Nutzdaten werden nicht ausgeliefert. */
export function jobRoutes(app: FastifyInstance, db: Database) {
  const config = { permission: "tenant.write" };
  app.get("/api/v1/jobs", {
    config, schema: {
      tags: ["communication"], summary: "Hintergrundaufgaben, neueste zuerst; mit Anzahl je Status",
      querystring: { type: "object", additionalProperties: false, properties: { status: { type: "string", enum: ["queued", "running", "done", "failed", "discarded"] } } },
    },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const { status } = req.query as { status?: string };
    const counts = (await c.query("SELECT status, count(*)::int AS n FROM job GROUP BY status")).rows;
    const { rows } = await c.query(
      `SELECT ${COLUMNS}, (SELECT number FROM task t WHERE t.id = job.ref_id) AS "ticketNumber" FROM job WHERE $1::text IS NULL OR status = $1 ORDER BY updated_at DESC, id LIMIT 200`, [status ?? null]);
    return { counts: Object.fromEntries(counts.map((r) => [r.status, r.n])), value: rows };
  }));

  for (const [action, summary] of [["retry", "Fehlgeschlagene Aufgabe erneut versuchen"], ["discard", "Fehlgeschlagene Aufgabe verwerfen"]] as const)
    app.post(`/api/v1/jobs/:id/${action}`, {
      config, schema: { tags: ["communication"], summary, params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } },
    }, async (req, reply) => {
      await db.asPrincipal(requirePrincipal(req), async (c) => {
        const { id } = req.params as { id: string };
        // Mehrfaches Auslösen schadet nicht: nur fehlgeschlagene Aufgaben ändern sich
        const { rows } = await c.query(
          `UPDATE job SET status = $2, attempts = CASE WHEN $2 = 'queued' THEN 0 ELSE attempts END, run_at = now(), finished_at = CASE WHEN $2 = 'discarded' THEN now() END
           WHERE id = $1 AND status = 'failed' RETURNING kind, ref_id`, [id, action === "retry" ? "queued" : "discarded"]);
        if (!rows[0]) throw new AppError(404, "NOT_FOUND");
        if (rows[0].kind === "mail.send") await c.query("UPDATE mail_outbound SET status = $2 WHERE id = $1 AND status = 'failed'", [rows[0].ref_id, action === "retry" ? "queued" : "suppressed"]);
      });
      return reply.code(204).send();
    });
}
