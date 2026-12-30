import { addDays, expiryStep, nextOccurrence } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { mailExpiry } from "../communication/decisions.ts";
import { systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { alertOla } from "./ola.ts";
import { holders, notify, runNotify } from "./processes.ts";
import { notifySubscribers } from "./status.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { create } from "../repair/intake.ts";
import { today } from "../supply/core.ts";
import { applySteps } from "./tickets.ts";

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
async function warnExpiry(c: Client, job: Job, context: JobContext) {
  const days: number[] = (await c.query("SELECT expiry_days FROM itsm_settings")).rows[0].expiry_days;
  const { rows } = await c.query(`${EXPIRING} SELECT * FROM expiring WHERE "daysLeft" <= $1 AND NOT renews`, [Math.max(...days)]);
  if (!rows.length) return;
  const users = await holders(c, "ci.write");
  for (const r of rows) {
    const step = expiryStep(r.daysLeft, days);
    if (step === null) continue;
    await notify(c, job.tenant_id, "itsm_expiry", `expiry:${r.id}:${r.expiresOn}:${step}`, users, { route: r.source === "license" ? "license" : "asset", id: r.id, number: r.number, title: r.name, kind: r.type, partner: r.partnerName, due: r.expiresOn, days: r.daysLeft });
  }
  await mailExpiry(c, job, context, days);
}
/** Ein Zeitpunkt, zwei Quellen; Tage zählen im Kalender des Mandanten. */
export const EXPIRING = `WITH expiring AS (
  SELECT 'item' AS source, i.id, i.number, i.name, i.type, i.partner_id AS "partnerId", coalesce(b.name, 'Eigenes Gerät') AS "partnerName", i.expires_on::text AS "expiresOn", i.expires_on - (now() AT TIME ZONE n.time_zone)::date AS "daysLeft", false AS renews
  FROM configuration_item i LEFT JOIN business_partner b ON b.id = i.partner_id JOIN tenant n ON n.id = i.tenant_id WHERE i.expires_on IS NOT NULL AND i.present
  UNION ALL SELECT 'license', l.id, l.number, l.name, 'license', l.partner_id, b.name, l.expires_on::text, l.expires_on - (now() AT TIME ZONE n.time_zone)::date, l.auto_renew
  FROM license l JOIN business_partner b ON b.id = l.partner_id JOIN tenant n ON n.id = l.tenant_id WHERE l.expires_on IS NOT NULL AND l.active)`;

/** Fragt beim Kunden nach und löst danach, wenn beides eingeschaltet ist. Schreibt das Team zwischendurch, beginnt die Wartezeit neu. Mit offener Reparatur oder offenem Auftrag wird weder gemahnt noch gelöst. */
async function followUp(c: Client, job: Job) {
  const s = (await c.query("SELECT followup_days, followup_close_days, followup_text FROM itsm_settings")).rows[0];
  if (!s?.followup_days) return;
  const { rows } = await c.query(
    `SELECT t.id, t.partner_id, coalesce(t.nudged_at >= waiting_from(t), false) AS nudged FROM task t WHERE t.waiting_since IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM repair_order r WHERE r.task_id = t.id AND r.status NOT IN ('handed_over', 'closed', 'cancelled')) AND NOT EXISTS (SELECT 1 FROM service_order o WHERE o.task_id = t.id AND o.status NOT IN ('completed', 'closed', 'cancelled'))
       AND CASE WHEN t.nudged_at >= waiting_from(t) THEN t.nudged_at < now() - make_interval(days => $2::int) ELSE waiting_from(t) < now() - make_interval(days => $1::int) END
     ORDER BY t.waiting_since LIMIT 500 FOR UPDATE OF t SKIP LOCKED`, [s.followup_days, s.followup_close_days]);
  const system = { ...systemPrincipal(job.tenant_id), permissions: new Set(["ticket.write"]) };
  for (const t of rows) {
    if (!t.nudged) {
      await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, body) VALUES ($1,$2,$3,$4)", [job.tenant_id, t.partner_id, t.id, s.followup_text]);
      await c.query("UPDATE task SET nudged_at = now() WHERE id = $1", [t.id]);
      continue;
    }
    try { await changeTicketStatus(c, system, t.id, "*", { status: "resolved", resolution: "Wir haben keine Rückmeldung erhalten. Besteht das Anliegen weiter, antworten Sie einfach." }); }
    catch (e) { if (!(e instanceof AppError)) throw e; }
  }
}

/** Legt fällige Wiederholungen an. War der Dienst länger aus, entsteht ein Ticket und nicht eines je versäumtem Termin. */
const recurring = (model: Model): JobHandler => ({ tx: async (c, job, { db }) => {
  const day = await today(c), odata = new ODataService(model, db);
  const p: Principal = { ...systemPrincipal(job.tenant_id), permissions: new Set(["ticket.read", "ticket.create", "ticket.write", "ticket.internal"]) };
  const { rows } = await c.query("SELECT *, first_on::text AS first, (SELECT b.status FROM business_partner b WHERE b.id = partner_id) AS partner_status, (SELECT a.active FROM agent a WHERE a.id = assignee_id) AS assignee_active FROM ticket_schedule WHERE active AND next_on <= $1::date AND (ends_on IS NULL OR next_on <= ends_on) ORDER BY next_on, id FOR UPDATE", [day]);
  for (const s of rows) {
    await c.query("SAVEPOINT recurring");
    try {
      if (["blocked", "archived"].includes(s.partner_status)) throw new AppError(409, "PARTNER_BLOCKED");
      const id = await create(odata, c, p, "Tickets", {
        Type: "request", PartnerID: s.partner_id, Title: s.title, Description: s.description || s.title, Impact: 3, Urgency: 3, CategoryID: s.category_id, EstimatedMinutes: s.estimated_minutes,
        ...(s.queue_id ? { QueueID: s.queue_id } : {}), // Wer ausgeschieden ist, bekommt nichts mehr zugewiesen
        ...(s.assignee_active ? { AssigneeID: s.assignee_id } : {}),
      }, "");
      await c.query("UPDATE task SET schedule_id = $2 WHERE id = $1", [id, s.id]);
      if (s.step_template_id && (await c.query("SELECT 1 FROM step_template WHERE id = $1 AND active", [s.step_template_id])).rowCount) await applySteps(c, p, { id, partner_id: s.partner_id }, s.step_template_id);
      const next = nextOccurrence({ firstDue: s.first, unit: s.unit, count: s.count }, addDays(day, 1));
      await c.query("UPDATE ticket_schedule SET last_on = $2, next_on = $3, last_error = '' WHERE id = $1", [s.id, day, next]);
    } catch (e) {
      // Eine fehlerhafte Wiederholung hält die übrigen nicht auf; der Grund steht in den Einstellungen
      await c.query("ROLLBACK TO SAVEPOINT recurring");
      if (!(e instanceof AppError)) throw e;
      await c.query("UPDATE ticket_schedule SET last_error = $2 WHERE id = $1", [s.id, e.code]);
    }
  }
} });
export const recurringJobs = (model: Model): Record<string, JobHandler> => ({ "itsm.recurring": recurring(model) });

export const itsmJobs: Record<string, JobHandler> = { "itsm.autoclose": { tx: autoClose }, "itsm.expiry": { tx: warnExpiry }, "itsm.notify": { tx: runNotify }, "itsm.followup": { tx: followUp }, "itsm.ola": { tx: alertOla }, "itsm.status": { tx: notifySubscribers } };
