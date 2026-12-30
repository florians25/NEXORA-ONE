import type { Client } from "../db.ts";
import { systemPrincipal, type Job, type JobHandler } from "./communication/jobs.ts";
import { createDraft } from "./finance/invoices.ts";
import { releaseEntry } from "./time.ts";

// Abrechnung im Hintergrund: Zeiten nach einer Frist freigeben, abgeschlossene Vorgänge als Rechnungsentwurf vorbereiten.
// Welche Vorgänge fällig sind, bestimmt schedule_time_billing_jobs(); hier wird der Stand unter Sperre noch einmal geprüft.

async function release(c: Client, job: Job) {
  const e = (await c.query("SELECT id, status, decided_at, billable, work_seconds, travel_seconds FROM time_entry WHERE id = $1 FOR UPDATE", [job.ref_id])).rows[0];
  const on = (await c.query("SELECT auto_release FROM time_settings")).rows[0]?.auto_release;
  if (!on || e?.status !== "recorded" || e.decided_at || job.key !== `time.release:${e.id}:${(await c.query("SELECT version FROM time_entry WHERE id = $1", [e.id])).rows[0].version}`) return;
  await releaseEntry(c, systemPrincipal(job.tenant_id), e, "");
}
async function draft(c: Client, job: Job) {
  if (!(await c.query("SELECT auto_draft FROM time_settings")).rows[0]?.auto_draft) return;
  const { rows } = await c.query("SELECT id, partner_id, reference_label, status FROM billable_item WHERE reference_type = $1 AND reference_id = $2 AND status IN ('open', 'blocked') ORDER BY id FOR UPDATE", [job.payload.type, job.ref_id]);
  if (!rows.length || rows.some((r) => r.status !== "open")) return;
  await createDraft(c, systemPrincipal(job.tenant_id), { partnerId: rows[0].partner_id, billableItemIds: rows.map((r) => r.id) });
}
export const timeBillingJobs: Record<string, JobHandler> = { "time.release": { tx: release }, "billing.draft": { tx: draft } };
