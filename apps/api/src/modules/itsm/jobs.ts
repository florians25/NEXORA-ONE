import { expiryStep } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { systemPrincipal, type Job, type JobHandler } from "../communication/jobs.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { alertOla } from "./ola.ts";
import { holders, notify, runNotify } from "./processes.ts";
import { notifySubscribers } from "./status.ts";

/** Schließt gelöste Tickets nach der eingestellten Frist, höchstens 500 je Durchlauf. */
async function autoClose(c: Client, job: Job) {
  const { rows } = await c.query(
    `SELECT t.id FROM task t JOIN itsm_settings s ON s.tenant_id = t.tenant_id WHERE t.status = 'resolved' AND t.resolved_at < now() - make_interval(days => s.auto_close_days)
     ORDER BY t.resolved_at LIMIT 500 FOR UPDATE OF t SKIP LOCKED`);
  const system = { ...systemPrincipal(job.tenant_id), permissions: new Set(["ticket.write"]) };
  for (const t of rows)
    try { await changeTicketStatus(c, system, t.id, "*", { status: "closed" }); }
    catch (e) { if (!(e instanceof AppError)) throw e; }
}

/** Zertifikate, Domains, Verträge am Gerät und Lizenzen: je erreichter Stufe genau eine Meldung. */
async function warnExpiry(c: Client, job: Job) {
  const days: number[] = (await c.query("SELECT expiry_days FROM itsm_settings")).rows[0].expiry_days;
  const { rows } = await c.query(`${EXPIRING} SELECT * FROM expiring WHERE "daysLeft" <= $1 AND NOT renews`, [Math.max(...days)]);
  if (!rows.length) return;
  const users = await holders(c, "ci.write");
  for (const r of rows) {
    const step = expiryStep(r.daysLeft, days);
    if (step === null) continue;
    await notify(c, job.tenant_id, "itsm_expiry", `expiry:${r.id}:${r.expiresOn}:${step}`, users, { route: r.source === "license" ? "license" : "asset", id: r.id, number: r.number, title: r.name, kind: r.type, partner: r.partnerName, due: r.expiresOn, days: r.daysLeft });
  }
}
/** Ein Zeitpunkt, zwei Quellen; Tage zählen im Kalender des Mandanten. */
export const EXPIRING = `WITH expiring AS (
  SELECT 'item' AS source, i.id, i.number, i.name, i.type, i.partner_id AS "partnerId", coalesce(b.name, 'Eigenes Gerät') AS "partnerName", i.expires_on::text AS "expiresOn", i.expires_on - (now() AT TIME ZONE n.time_zone)::date AS "daysLeft", false AS renews
  FROM configuration_item i LEFT JOIN business_partner b ON b.id = i.partner_id JOIN tenant n ON n.id = i.tenant_id WHERE i.expires_on IS NOT NULL AND i.present
  UNION ALL SELECT 'license', l.id, l.number, l.name, 'license', l.partner_id, b.name, l.expires_on::text, l.expires_on - (now() AT TIME ZONE n.time_zone)::date, l.auto_renew
  FROM license l JOIN business_partner b ON b.id = l.partner_id JOIN tenant n ON n.id = l.tenant_id WHERE l.expires_on IS NOT NULL AND l.active)`;

export const itsmJobs: Record<string, JobHandler> = { "itsm.autoclose": { tx: autoClose }, "itsm.expiry": { tx: warnExpiry }, "itsm.notify": { tx: runNotify }, "itsm.ola": { tx: alertOla }, "itsm.status": { tx: notifySubscribers } };
