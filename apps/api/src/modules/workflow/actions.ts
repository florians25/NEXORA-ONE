import { NOTIFICATION_EVENTS, permissionFor, placeholders, renderWorkflowText, startOfDay, WF_CATALOG, type WfField, type WfObject, type WfStep } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Principal } from "../../db.ts";
import type { ODataService } from "../../odata/service.ts";
import { customers, loadTicket } from "../communication/notify.ts";
import { effectiveMode, loadSettings, queueMail, type Recipient } from "../communication/mail.ts";
import { enqueue } from "../communication/jobs.ts";
import { notify } from "../itsm/processes.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { entitled, type LoadedRecord } from "./records.ts";

export interface StepContext {
  c: Client; config: Config; service: ODataService; tenantId: string;
  /** Rechte der veröffentlichenden Person, bei Start von Hand begrenzt auf die startende */
  permissions: ReadonlySet<string>;
  object: WfObject; record: LoadedRecord; fields: WfField[]; workflowName: string;
  /** leer im Testlauf */
  runId: string; seq: number; requesterId: string | null; previewOnly: boolean;
}
export type StepOutcome = { state: "done" | "wait"; wait?: "time" | "approval" | "webhook"; until?: Date; detail: Record<string, unknown> };
export class StepError extends Error {}

const str = (step: WfStep, key: string) => String(step.config[key] ?? "").trim();
const optional = (step: WfStep, key: string) => str(step, key) || null;
/** Handelt im Namen des Systems, aber nur mit den übergebenen Rechten. */
const principalOf = (x: StepContext): Principal => ({ tenantId: x.tenantId, userId: "", membershipId: "", partnerId: null, permissions: x.permissions });
/** Felder, deren Kenntnis ein Zusatzrecht verlangt */
const guarded = (x: StepContext, ...texts: string[]) => texts.flatMap(placeholders).flatMap((key) => x.fields.find((f) => f.key === key)?.permission ?? []);
const names = async (c: Client, ids: string[]) => (await c.query("SELECT display_name FROM app_user WHERE id = ANY($1) ORDER BY display_name", [ids])).rows.map((r) => r.display_name as string);

/** Interne Empfänger. Wer den Datensatz selbst nicht sehen darf, wird ausgelassen. */
export async function resolveRecipients(x: StepContext, step: WfStep): Promise<{ ids: string[]; names: string[]; skipped: number }> {
  const { c } = x, found = new Set<string>();
  const add = (rows: { user_id: string | null }[]) => { for (const r of rows) if (r.user_id) found.add(r.user_id); };
  const creator = async () => (await c.query("SELECT creator AS user_id FROM wf_record($1, $2)", [x.object, x.record.id])).rows;
  for (const r of (step.config.recipients ?? []) as { type: string; id?: string }[]) {
    if (r.type === "user") found.add(r.id!);
    else if (r.type === "role") add((await c.query("SELECT m.user_id FROM membership_role y JOIN membership m ON m.id = y.membership_id WHERE y.role_id = $1", [r.id])).rows);
    else if (r.type === "assignee") add([{ user_id: x.record.values.assignee as string | null }]);
    else if (r.type === "creator") add(await creator());
    else if (r.type === "manager") {
      const base = (x.record.values.assignee as string | null) ?? x.requesterId ?? (await creator())[0]?.user_id;
      if (base) add((await c.query("SELECT manager_id AS user_id FROM staff_manager WHERE user_id = $1", [base])).rows);
    } else if (r.type === "queue") add((await c.query("SELECT user_id FROM ticket_queue_member WHERE queue_id = $1", [x.record.values.queue])).rows);
  }
  const ids = await entitled(c, [...found], [WF_CATALOG[x.object].read, ...guarded(x, str(step, "text"), str(step, "subject"))]);
  return { ids, names: await names(c, ids), skipped: found.size - ids.length };
}

/** Führt eine Aktion über die vorhandenen Dienste aus: deren Prüfungen, Nummern, Fristen und Protokolle gelten unverändert. */
async function odata(x: StepContext, method: string, url: string, body: object): Promise<Record<string, unknown>> {
  const res = await x.service.handle({ method, url, headers: { "if-match": "*" }, body }, principalOf(x), "de", x.c);
  if (res.status >= 400) {
    const error = JSON.parse(res.body ?? "{}").error;
    throw new StepError([error?.message, ...(error?.details ?? []).map((d: { target?: string; message: string }) => `${d.target ?? ""}: ${d.message}`)].filter(Boolean).join(" · ").slice(0, 500) || `Fehler ${res.status}`);
  }
  return res.body ? JSON.parse(res.body) : {};
}
const dueAt = (step: WfStep) => (step.config.dueMinutes === undefined || step.config.dueMinutes === null ? null : new Date(Date.now() + Number(step.config.dueMinutes) * 60_000));

export async function runAction(x: StepContext, step: WfStep): Promise<StepOutcome> {
  const { c, record: r } = x, text = (key: string, max = 5000) => renderWorkflowText(str(step, key), r.labels).slice(0, max).trim();
  const need = permissionFor(step.kind, x.object);
  if (need && !x.permissions.has(need)) throw new StepError(`Recht ${need} fehlt der veröffentlichenden oder startenden Person`);
  const done = (detail: Record<string, unknown>): StepOutcome => ({ state: "done", detail });
  switch (step.kind) {
    case "wait": {
      if (step.config.mode === "duration") return { state: "wait", wait: "time", until: new Date(Date.now() + Number(step.config.minutes) * 60_000), detail: {} };
      const key = str(step, "field"), raw = r.values[key];
      if (!raw) return done({ info: "field_empty", field: key });
      const zone = (await c.query("SELECT time_zone FROM tenant WHERE id = current_tenant()")).rows[0].time_zone;
      const base = x.fields.find((f) => f.key === key)!.type === "date" ? startOfDay(String(raw), zone) : Date.parse(String(raw));
      return { state: "wait", wait: "time", until: new Date(base + Number(step.config.offset ?? 0) * 60_000), detail: { field: key } };
    }
    case "approval": {
      const title = text("title", 300);
      if (x.previewOnly) return { state: "wait", wait: "approval", detail: { title, policy: (await c.query("SELECT name FROM approval_policy WHERE id = $1", [str(step, "policyId")])).rows[0]?.name ?? "" } };
      const { rows } = await c.query("SELECT open_approval($1,$2,$3,$4,$5,$6,$7,$8) AS id", [str(step, "policyId"), x.object, r.id, title, x.requesterId, x.runId, step.id, x.seq]);
      return { state: "wait", wait: "approval", detail: { request: rows[0].id } };
    }
    case "task": {
      const assignee = step.config.assign === "user" ? str(step, "userId") : step.config.assign === "assignee" ? (r.values.assignee as string | null) : null;
      const due = dueAt(step), title = text("title", 200), detail = { title: str(step, "title"), assignee: assignee ? (await names(c, [assignee]))[0] : "", due: due?.toISOString() ?? null };
      if (x.previewOnly) return done({ ...detail, title });
      if (x.object === "ticket") {
        const { rows } = await c.query(
          `INSERT INTO task_step (tenant_id, partner_id, task_id, position, title, assignee_id, due_on)
           SELECT $1, $2, $3, coalesce(max(position), 0) + 1, $4, $5, ($6::timestamptz AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = $1))::date FROM task_step WHERE task_id = $3 RETURNING id`, [x.tenantId, r.partnerId, r.id, title, assignee, due]);
        return done({ ...detail, created: rows[0].id });
      }
      if (!r.partnerId) throw new StepError("Interner Vorgang ohne Kunden: eine Aufgabe braucht einen Kunden");
      const created = await odata(x, "POST", "Activities", { Kind: "task", Subject: title, Body: `${r.number} ${r.title}`.slice(0, 1000), PartnerID: r.partnerId, OwnerID: assignee, DueAt: due?.toISOString() ?? null });
      return done({ ...detail, created: created.ID });
    }
    case "ticket": {
      if (!r.partnerId) throw new StepError("Interner Vorgang ohne Kunden: ein Ticket braucht einen Kunden");
      const body = {
        Type: str(step, "type"), PartnerID: r.partnerId, Title: text("title", 200), Description: text("description"), Impact: Number(step.config.impact), Urgency: Number(step.config.urgency),
        ...(optional(step, "categoryId") ? { CategoryID: str(step, "categoryId") } : {}), ...(optional(step, "queueId") ? { QueueID: str(step, "queueId") } : {}), ...(optional(step, "userId") ? { AssigneeID: str(step, "userId") } : {}),
      };
      if (x.previewOnly) return done({ title: body.Title });
      const t = await odata(x, "POST", "Tickets", body);
      return done({ created: t.ID, number: t.Number });
    }
    case "update": {
      const status = optional(step, "status"), tag = optional(step, "tagId");
      const patch = {
        ...(optional(step, "queueId") ? { QueueID: str(step, "queueId") } : {}), ...(optional(step, "userId") ? { AssigneeID: str(step, "userId") } : {}),
        ...(optional(step, "impact") ? { Impact: Number(step.config.impact) } : {}), ...(optional(step, "urgency") ? { Urgency: Number(step.config.urgency) } : {}),
      };
      const detail = { changed: [...Object.keys(patch), ...(tag ? ["Tags"] : []), ...(status ? ["Status"] : [])] };
      if (x.previewOnly) return done(detail);
      if (Object.keys(patch).length) await odata(x, "PATCH", `Tickets(${r.id})`, patch);
      if (tag) await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [x.tenantId, r.partnerId, r.id, tag]);
      if (status && status !== r.values.status) await changeTicketStatus(c, principalOf(x), r.id, "*", { status: status as "in_progress" | "waiting", ...(status === "waiting" ? { waitReason: str(step, "waitReason") } : {}) });
      return done(detail);
    }
    case "note": {
      const customer = step.config.audience === "customer";
      if (x.previewOnly) return done({ audience: customer ? "customer" : "staff", text: text("text") });
      const m = await odata(x, "POST", "TicketMessages", { TicketID: r.id, Visibility: customer ? "public" : "internal", Body: text("text", 10_000) });
      return done({ audience: customer ? "customer" : "staff", created: m.ID });
    }
    case "notify": {
      const to = await resolveRecipients(x, step), detail = { recipients: to.names, skipped: to.skipped };
      if (x.previewOnly) return done({ ...detail, text: text("text", 200) });
      if (!to.ids.length) throw new StepError("Kein Empfänger mit Zugriff auf den Datensatz");
      await notify(c, x.tenantId, "workflow_notice", `workflow:${x.runId}:${x.seq}:${step.id}`, to.ids, { route: WF_CATALOG[x.object].route, id: r.id, number: r.number, title: text("text", 200), workflow: x.workflowName });
      return done(detail);
    }
    case "email": {
      const customer = step.config.audience === "customer", settings = await loadSettings(c), mode = effectiveMode(settings, x.config);
      let people: Recipient[], skipped = 0;
      if (customer) people = (await customers(c, await loadTicket(c, r.id))).map((p) => ({ address: p.email, name: p.name, language: p.language }));
      else {
        const to = await resolveRecipients(x, step);
        skipped = to.skipped;
        // Abbestellte E-Mails bleiben abbestellt
        const event = NOTIFICATION_EVENTS.find((e) => e.key === "workflow_notice")!;
        people = (await c.query(
          "SELECT u.email AS address, u.display_name AS name, u.language FROM app_user u LEFT JOIN notification_preference o ON o.user_id = u.id AND o.event = $2 WHERE u.id = ANY($1) AND (coalesce(o.email, $3) OR o.user_id IS NULL)", [to.ids, event.key, event.email])).rows;
      }
      const detail = { audience: customer ? "customer" : "staff", recipients: people.map((p) => p.name), skipped, mode };
      if (x.previewOnly) return done({ ...detail, subject: text("subject", 200), text: text("text") });
      if (!people.length) throw new StepError("Kein Empfänger für die E-Mail");
      let queued = 0;
      for (const recipient of people)
        if (await queueMail(c, settings, x.config, {
          template: customer ? "customer_workflow" : "staff_workflow", eventKey: `workflow:${x.runId}:${x.seq}:${step.id}`, recipient, ...(x.object === "ticket" ? { task: { id: r.id, partnerId: r.partnerId! } } : {}),
          values: { "message.subject": text("subject", 200), "message.text": text("text"), "record.number": r.number, "record.url": customer ? "" : new URL(`/#/${ROUTES[x.object]}/${r.id}`, x.config.publicUrl).href, "company.name": (await c.query("SELECT name FROM tenant")).rows[0].name },
        })) queued++;
      return done({ ...detail, queued });
    }
    case "webhook": {
      const keys = step.config.fields as string[], hidden = keys.filter((k) => !(k in r.values));
      if (hidden.length) throw new StepError(`Felder nicht freigegeben: ${hidden.join(", ")}`);
      const endpoint = (await c.query("SELECT id, name, active FROM workflow_endpoint WHERE id = $1", [str(step, "endpointId")])).rows[0];
      if (!endpoint?.active) throw new StepError("Webhook-Ziel ist nicht aktiv");
      const body = { workflow: x.workflowName, object: x.object, id: r.id, fields: Object.fromEntries(keys.map((k) => [k, r.values[k]])) };
      if (x.previewOnly) return { state: "wait", wait: "webhook", detail: { endpoint: endpoint.name, body } };
      const { rows } = await c.query("INSERT INTO workflow_delivery (tenant_id, endpoint_id, run_id, step_id, run_seq, body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [x.tenantId, endpoint.id, x.runId, step.id, x.seq, JSON.stringify(body)]);
      await enqueue(c, x.tenantId, "workflow.webhook", `workflow.webhook:${rows[0].id}`, rows[0].id, {}, 6);
      return { state: "wait", wait: "webhook", detail: { endpoint: endpoint.name, delivery: rows[0].id } };
    }
  }
  throw new StepError(`Unbekannter Schritt ${step.kind}`);
}
/** Adressen der Oberfläche; Schlüssel wie im Manifest */
export const ROUTES: Record<WfObject, string> = { ticket: "tickets", order: "orders", contract: "contracts", quote: "quotes", purchase_order: "purchase/orders", supplier_invoice: "purchase/invoices", asset: "assets", partner: "partners", project: "projects" };
