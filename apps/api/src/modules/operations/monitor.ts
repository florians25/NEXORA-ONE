import type { FastifyBaseLogger } from "fastify";
import { NOTIFICATION_EVENTS } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { describe, systemPrincipal } from "../communication/jobs.ts";
import { loadSettings, queueMail } from "../communication/mail.ts";
import { databaseProblems, describeAlert, hostProblems, readState, reconcile, sameAlert, WATCH_SILENT_MINUTES, type Detail, type OpenAlert, type ProblemKind, type WatchState } from "./health.ts";

type Row = OpenAlert & { id: string };
/** Über einen stehenden Hintergrunddienst oder Mailserver lässt sich nicht per E-Mail berichten; dafür gibt es Glocke und Webhook. */
const NO_MAIL: ProblemKind[] = ["worker", "mail"];

/** Stand der Betriebsüberwachung; `fresh` ist false, wenn sie schweigt. Ohne STATE_DIR (Entwicklung) gibt es sie nicht. */
export async function watchState(config: Config): Promise<{ state: WatchState | null; fresh: boolean } | null> {
  if (!config.stateDir) return null;
  const state = await readState<WatchState>(config.stateDir, "watch");
  return { state, fresh: state !== null && Date.now() - Date.parse(state.at) < WATCH_SILENT_MINUTES * 60_000 };
}

async function tell(c: Client, config: Config, tenantId: string, a: Row, resolved: boolean) {
  const people = (await c.query(
    `SELECT u.id, u.email, u.display_name AS name, u.language, n.in_app, n.email AS by_mail FROM membership m JOIN app_user u ON u.id = m.user_id LEFT JOIN notification_preference n ON n.user_id = m.user_id AND n.event = 'system_alert'
     WHERE m.tenant_id = current_tenant() AND m.active AND m.partner_id IS NULL AND EXISTS (SELECT 1 FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id AND 'system.read' = ANY(r.permissions))`)).rows;
  const event = NOTIFICATION_EVENTS.find((e) => e.key === "system_alert")!, key = `system:${a.id}:${resolved ? "end" : "start"}`;
  const settings = await loadSettings(c), company = (await c.query("SELECT name FROM tenant")).rows[0].name as string;
  for (const p of people) {
    if (p.in_app ?? event.app)
      await c.query("INSERT INTO notification (tenant_id, user_id, event, event_key, data) VALUES ($1,$2,'system_alert',$3,$4) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING",
        [tenantId, p.id, key, JSON.stringify({ number: "", title: "", route: "system", reason: a.kind, subject: a.subject, resolved })]);
    if (NO_MAIL.includes(a.kind) || !(p.by_mail ?? event.email)) continue;
    const { title, text } = describeAlert(a, resolved, p.language ?? settings.language);
    await queueMail(c, settings, config, { template: "staff_system", eventKey: key, recipient: { address: p.email, name: p.name, language: p.language },
      values: { "company.name": company, "alert.title": title, "alert.text": text, "system.url": new URL("/#/system", config.publicUrl).href } });
  }
}

/** Ein Prüflauf für alle Mandanten. Läuft unabhängig vom Hintergrunddienst, damit auch dessen Stillstand auffällt. */
export async function checkSystem(db: Database, config: Config, now = Date.now()) {
  const watch = await watchState(config);
  const { at } = (await db.pool.query<{ at: Date }>("SELECT at FROM worker_pulse")).rows[0]!;
  for (const tenantId of (await db.pool.query<{ id: string }>("SELECT system_tenants() AS id")).rows.map((r) => r.id))
    await db.asPrincipal(systemPrincipal(tenantId), async (c) => {
      // Mehrere Prozesse prüfen nicht gleichzeitig: sonst gäbe es eine Störung doppelt
      if (!(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('system_alert:' || current_tenant(), 0)) AS mine")).rows[0].mine) return;
      const open: Row[] = (await c.query("SELECT id, kind, subject, detail, since, notified_at IS NOT NULL AS notified FROM system_alert WHERE resolved_at IS NULL")).rows.map((r) => ({ ...r, since: r.since.toISOString() }));
      const { problems, pending } = databaseProblems(at, (await c.query("SELECT * FROM system_problems()")).rows, now), unknown: ProblemKind[] = [];
      if (watch?.fresh) problems.push(...hostProblems(watch.state!, now, open));
      else { unknown.push("backup", "offsite", "disk"); if (watch) problems.push({ kind: "watch", subject: "", detail: (watch.state ? { at: watch.state.at } : {}) as Detail, graceMinutes: 10 }); }
      const change = reconcile(open, problems, now, (a) => unknown.includes(a.kind) || pending.some((p) => sameAlert(p, a))), ids = new Map(open.map((a) => [`${a.kind}:${a.subject}`, a.id]));
      const row = (a: OpenAlert): Row => ({ ...a, id: ids.get(`${a.kind}:${a.subject}`)! });
      for (const a of change.start)
        ids.set(`${a.kind}:${a.subject}`, (await c.query("INSERT INTO system_alert (tenant_id, kind, subject, detail, since) VALUES ($1,$2,$3,$4,$5) RETURNING id", [tenantId, a.kind, a.subject, JSON.stringify(a.detail), a.since])).rows[0].id);
      for (const a of change.update.map(row)) await c.query("UPDATE system_alert SET detail = $2 WHERE id = $1 AND detail <> $2::jsonb", [a.id, JSON.stringify(a.detail)]);
      for (const a of change.notify.map(row)) { await c.query("UPDATE system_alert SET notified_at = now() WHERE id = $1", [a.id]); await tell(c, config, tenantId, a, false); }
      for (const a of change.resolve.map(row)) { await c.query("UPDATE system_alert SET resolved_at = now() WHERE id = $1", [a.id]); await tell(c, config, tenantId, a, true); }
      // Vergangen, bevor jemand davon erfuhr
      for (const a of change.drop.map(row)) await c.query("DELETE FROM system_alert WHERE id = $1", [a.id]);
    });
}

export function startMonitor(db: Database, config: Config, log: Pick<FastifyBaseLogger, "error">, intervalMs = 60_000) {
  let active: Promise<void> = Promise.resolve(), busy = false;
  const run = () => {
    if (busy) return;
    busy = true;
    active = checkSystem(db, config).catch((error) => log.error({ reason: describe(error) }, "Prüfung des Systemzustands gescheitert")).finally(() => { busy = false; });
  };
  // Der Hintergrunddienst meldet sich kurz nach dem Start; vorher wäre sein Lebenszeichen vom letzten Mal
  const timer = setInterval(run, intervalMs);
  return { async stop() { clearInterval(timer); await active; } };
}
