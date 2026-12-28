import {
  add, countsInTotal, divide, isZero, localDay, multiply, planProject, projectNoteRequired, projectTransitions, publicHolidays, rollupProgress, shiftDay,
  type BaselineItem, type DependencyType, type ProjectItemStatus, type ProjectStatus, type WeeklyHours,
} from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { signatureImage } from "../png.ts";
import { AppError, validationError } from "../../errors.ts";
import { userName } from "../contracts/store.ts";
import { linkDocuments } from "../erp.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion } from "../rest.ts";
import { loadItems as loadSalesItems, toLine } from "../sales/documents.ts";
import { loadTenant } from "../scheduling.ts";

// Laden, Sperren, Anlegen und Terminieren von Projekten. Datumswerte kommen als Text, Beträge als Zeichenkette.

export interface ProjectRow {
  id: string; number: string; title: string; description: string; template: boolean; partner_id: string | null; site_id: string | null; contact_id: string | null; lead_id: string | null; status: ProjectStatus; status_note: string;
  billing_type: "fixed" | "time_material" | "internal"; start_date: string; due_date: string | null; planned_end: string | null; health: string; health_reason: string; health_at: Date | null; progress: number;
  source_document_id: string | null; time_item_id: string | null; cost_center_id: string | null; warn_percent: number; acceptance_required: boolean; portal_visible: boolean; portal_note: string; completed_at: Date | null; version: number;
}
export interface ItemRow {
  id: string; project_id: string; parent_id: string | null; kind: "phase" | "package" | "task" | "milestone"; position: number; name: string; description: string; status: ProjectItemStatus; status_note: string; progress: number; priority: number;
  assignee_id: string | null; effort_minutes: number; duration_days: number; not_before: string | null; start_date: string | null; end_date: string | null; slack_days: number | null; critical: boolean; acceptance_required: boolean; portal_visible: boolean;
  done_at: Date | null; version: number;
}
export const PROJECT = "j.*, j.start_date::text AS start_date, j.due_date::text AS due_date, j.planned_end::text AS planned_end";
export const ITEM = "i.*, i.not_before::text AS not_before, i.start_date::text AS start_date, i.end_date::text AS end_date";
export const CLOSED: readonly string[] = ["completed", "cancelled"];

/** Sperrt das Projekt; Änderungen an Plan und Status laufen nacheinander. Mit drittem Argument wird die Version geprüft, auch wenn der Kopf fehlt (428). */
export async function lockProject(c: Client, id: string, ...ifMatch: [string | undefined] | []): Promise<ProjectRow> {
  const row = (await c.query(`SELECT ${PROJECT} FROM project j WHERE j.id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (ifMatch.length) assertVersion(ifMatch[0], row.version);
  return row;
}
export async function lockItem(c: Client, id: string, ...ifMatch: [string | undefined] | []): Promise<{ project: ProjectRow; item: ItemRow }> {
  const known = (await c.query("SELECT project_id FROM project_item WHERE id = $1", [id])).rows[0];
  if (!known) throw new AppError(404, "NOT_FOUND");
  const project = await lockProject(c, known.project_id);
  const item = (await c.query(`SELECT ${ITEM} FROM project_item i WHERE i.id = $1`, [id])).rows[0];
  if (!item) throw new AppError(404, "NOT_FOUND");
  if (ifMatch.length) assertVersion(ifMatch[0], item.version);
  return { project, item };
}
export const loadItems = async (c: Client, projectId: string): Promise<ItemRow[]> => (await c.query(`SELECT ${ITEM} FROM project_item i WHERE i.project_id = $1 ORDER BY i.position, i.created_at, i.id`, [projectId])).rows;

/** Arbeitstag nach der Standardarbeitszeit und den gesetzlichen Feiertagen des Mandanten. */
export async function workdays(c: Client, p: Principal): Promise<(day: string) => boolean> {
  const tenant = await loadTenant(c, p);
  const hours = (await c.query("SELECT hours FROM work_schedule WHERE user_id IS NULL")).rows[0]?.hours as WeeklyHours | undefined;
  return (day) => {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
    return !!hours?.[String(weekday)]?.length && !publicHolidays(Number(day.slice(0, 4)), tenant.federal_state).has(day);
  };
}
export const todayOf = async (c: Client, p: Principal) => localDay(Date.now(), (await loadTenant(c, p)).time_zone);

/** Rechnet Termine, Puffer, Fortschritt und Status der Sammelvorgänge neu; schreibt nur, was sich ändert. */
export async function reschedule(c: Client, p: Principal, projectId: string) {
  const project = await lockProject(c, projectId);
  if (CLOSED.includes(project.status)) return;
  const items = await loadItems(c, projectId);
  const dependencies = (await c.query(`SELECT from_id AS "from", to_id AS "to", type, lag_days AS lag FROM project_dependency WHERE project_id = $1`, [projectId])).rows as { from: string; to: string; type: DependencyType; lag: number }[];
  const leaves = items.filter((i) => (i.kind === "task" || i.kind === "milestone") && i.status !== "cancelled");
  const plan = planProject(leaves.map((i) => ({
    id: i.id, duration: i.duration_days, notBefore: i.not_before, fixed: i.status === "done" && i.start_date && i.end_date ? { start: i.start_date, end: i.end_date } : null,
  })), dependencies, project.start_date, await workdays(c, p));
  if (plan.cycle.length) throw new AppError(409, "PROJECT_CYCLE");
  const children = Map.groupBy(items, (i) => i.parent_id);
  const leavesOf = (id: string): ItemRow[] => (children.get(id) ?? []).flatMap((i) => (i.kind === "package" ? leavesOf(i.id) : [i]));
  for (const i of items) {
    const next = { start: i.start_date, end: i.end_date, slack: i.slack_days, critical: false, progress: i.progress, status: i.status, doneAt: i.done_at };
    if (i.kind === "task" || i.kind === "milestone") {
      const t = plan.tasks.get(i.id);
      Object.assign(next, t ? { start: t.start, end: t.end, slack: t.slack, critical: t.critical } : { slack: null });
    } else {
      const own = leavesOf(i.id).filter((x) => x.status !== "cancelled"), planned = own.map((x) => plan.tasks.get(x.id)!);
      next.start = planned.reduce<string | null>((m, t) => (!m || t.start < m ? t.start : m), null);
      next.end = planned.reduce<string | null>((m, t) => (!m || t.end > m ? t.end : m), null);
      next.slack = planned.length ? Math.min(...planned.map((t) => t.slack)) : null;
      next.critical = planned.some((t) => t.critical);
      next.progress = rollupProgress(own.map((x) => ({ progress: x.progress, effort: x.effort_minutes, status: x.status })));
      next.status = own.length && own.every((x) => x.status === "done") ? "done" : own.some((x) => x.status !== "open") ? "in_progress" : "open";
      next.doneAt = next.status === "done" ? i.done_at ?? new Date() : null;
    }
    if (next.start !== i.start_date || next.end !== i.end_date || next.slack !== i.slack_days || next.critical !== i.critical || next.progress !== i.progress || next.status !== i.status)
      await c.query("UPDATE project_item SET start_date = $2, end_date = $3, slack_days = $4, critical = $5, progress = $6, status = $7, done_at = $8 WHERE id = $1",
        [i.id, next.start, next.end, next.slack, next.critical, next.progress, next.status, next.doneAt]);
  }
  const progress = rollupProgress(leaves.map((x) => ({ progress: x.progress, effort: x.effort_minutes, status: x.status })));
  if (plan.end !== project.planned_end || progress !== project.progress) await c.query("UPDATE project SET planned_end = $2, progress = $3 WHERE id = $1", [projectId, plan.end, progress]);
}

export interface ProjectInput {
  title?: string; description?: string; partnerId?: string | null; siteId?: string | null; contactId?: string | null; leadId?: string | null; billingType?: ProjectRow["billing_type"]; startDate?: string; dueDate?: string | null; costCenterId?: string | null;
  /** Angebot oder Kundenauftrag */
  documentId?: string | null;
  timeItemId?: string | null;
  /** Projekt oder Vorlage, deren Strukturplan übernommen wird */
  copyFrom?: string | null;
  template?: boolean; acceptanceRequired?: boolean;
}

/** Legt ein Projekt an: leer, aus Angebot oder Auftrag, mit oder ohne kopierten Strukturplan. */
export async function createProject(c: Client, p: Principal, x: ProjectInput): Promise<{ id: string; number: string }> {
  const source = x.copyFrom ? (await c.query(`SELECT ${PROJECT} FROM project j WHERE j.id = $1`, [x.copyFrom])).rows[0] as ProjectRow | undefined : undefined;
  if (x.copyFrom && !source) throw new AppError(409, "REFERENCE_INVALID");
  const document = x.documentId ? (await c.query("SELECT id, kind, status, title, partner_id, site_id, contact_id, delivery_date::text AS delivery_date FROM sales_document WHERE id = $1 FOR SHARE", [x.documentId])).rows[0] : undefined;
  if (x.documentId && (!document || !(document.kind === "order" ? document.status === "open" : ["sent", "accepted"].includes(document.status)))) throw new AppError(409, "REFERENCE_INVALID");
  if (x.template && (x.documentId || x.partnerId)) throw validationError([{ field: x.documentId ? "documentId" : "partnerId", code: "INVALID_VALUE" }]);
  if (document && x.partnerId && x.partnerId !== document.partner_id) throw validationError([{ field: "partnerId", code: "INVALID_VALUE" }]);
  const partnerId: string | null = document?.partner_id ?? x.partnerId ?? null;
  const title = (x.title ?? document?.title ?? source?.title ?? "").trim();
  const billing = x.billingType ?? (partnerId && source?.billing_type !== "internal" ? source?.billing_type : null) ?? (partnerId ? "fixed" : x.template ? source?.billing_type ?? "fixed" : "internal");
  const start = x.startDate ?? await todayOf(c, p);
  if (!title) throw validationError([{ field: "title", code: "REQUIRED" }]);
  if (!x.template && (billing === "internal") !== (partnerId === null)) throw validationError([{ field: "partnerId", code: partnerId ? "INVALID_VALUE" : "REQUIRED" }]);
  if (x.dueDate && x.dueDate < start) throw validationError([{ field: "dueDate", code: "INVALID_VALUE" }]);
  if (partnerId && !(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_customer", [partnerId])).rowCount) throw validationError([{ field: "partnerId", code: "NOT_A_CUSTOMER" }]);
  const number = await nextNumber(c, "project");
  const { rows } = await c.query(
    `INSERT INTO project (tenant_id, number, title, description, template, partner_id, site_id, contact_id, lead_id, billing_type, start_date, due_date, source_document_id, cost_center_id, acceptance_required, warn_percent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [p.tenantId, number, title, x.description?.trim() ?? source?.description ?? "", x.template ?? false, partnerId, x.siteId ?? document?.site_id ?? null, x.contactId ?? document?.contact_id ?? null, x.leadId ?? null, billing, start,
      x.dueDate ?? shiftDay(source?.due_date ?? null, source?.start_date ?? start, start), document?.id ?? null, x.costCenterId ?? (partnerId ? null : source?.cost_center_id ?? null),
      x.acceptanceRequired ?? (partnerId ? source?.acceptance_required ?? true : false), source?.warn_percent ?? 80]);
  const id = rows[0].id as string;
  if (x.leadId) await c.query("INSERT INTO project_member (tenant_id, project_id, user_id, role) VALUES ($1,$2,$3,'Projektleitung')", [p.tenantId, id, x.leadId]);
  if (source) await copyPlan(c, p, source, id, start, p.permissions.has("project.internal"));
  if (document) {
    await linkDocuments(c, p, { type: document.kind, id: document.id }, { type: "project", id });
    if (!source) await budgetFromDocument(c, p, document.id, id);
  }
  if (x.timeItemId) await setTimeItem(c, await lockProject(c, id), x.timeItemId);
  await reschedule(c, p, id);
  return { id, number };
}

async function copyPlan(c: Client, p: Principal, source: ProjectRow, id: string, start: string, budget: boolean) {
  const map = new Map<string, string>(), items = await loadItems(c, source.id);
  // Eltern zuerst: Phase, Arbeitspaket, dann Aufgaben und Meilensteine
  const rank = { phase: 0, package: 1, task: 2, milestone: 2 };
  for (const i of items.filter((x) => x.status !== "cancelled").sort((a, b) => rank[a.kind] - rank[b.kind])) {
    const { rows } = await c.query(
      `INSERT INTO project_item (tenant_id, project_id, parent_id, kind, position, name, description, priority, effort_minutes, duration_days, not_before, acceptance_required, portal_visible)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [p.tenantId, id, i.parent_id ? map.get(i.parent_id) ?? null : null, i.kind, i.position, i.name, i.description, i.priority, i.effort_minutes, i.duration_days, shiftDay(i.not_before, source.start_date, start), i.acceptance_required, i.portal_visible]);
    map.set(i.id, rows[0].id);
  }
  for (const d of (await c.query("SELECT from_id, to_id, type, lag_days FROM project_dependency WHERE project_id = $1", [source.id])).rows)
    if (map.has(d.from_id) && map.has(d.to_id))
      await c.query("INSERT INTO project_dependency (tenant_id, project_id, from_id, to_id, type, lag_days) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, id, map.get(d.from_id), map.get(d.to_id), d.type, d.lag_days]);
  await c.query(`INSERT INTO project_risk (tenant_id, project_id, kind, title, description, probability, impact, measure)
    SELECT tenant_id, $2, kind, title, description, probability, impact, measure FROM project_risk WHERE project_id = $1 AND status <> 'closed'`, [source.id, id]);
  // Budget nur übernehmen, wenn die Person es auch sehen darf
  if (budget)
    for (const b of (await c.query("SELECT item_id, minutes, labour, material, external, revenue FROM project_budget WHERE project_id = $1", [source.id])).rows)
      if (!b.item_id || map.has(b.item_id))
        await c.query("INSERT INTO project_budget (tenant_id, project_id, item_id, minutes, labour, material, external, revenue) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [p.tenantId, id, b.item_id ? map.get(b.item_id) : null, b.minutes, b.labour, b.material, b.external, b.revenue]);
}

/** Startbudget aus dem Beleg: Erlös, Stunden der Zeitpositionen zum internen Satz, Einkaufswert der Lagerartikel, übrige Kosten als Fremdleistung. */
async function budgetFromDocument(c: Client, p: Principal, documentId: string, projectId: string) {
  const items = (await loadSalesItems(c, documentId)).filter((i) => i.kind === "item" && countsInTotal(toLine(i)));
  const rate = (await c.query("SELECT rate FROM internal_rate WHERE user_id IS NULL AND qualification_id IS NULL AND valid_from <= (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY valid_from DESC LIMIT 1")).rows[0]?.rate ?? "0";
  let hours = "0", material = "0", external = "0";
  for (const i of items) {
    if (i.unit_code === "HUR") hours = add(hours, i.quantity);
    else if (i.unit_cost && i.stocked) material = add(material, multiply([i.quantity, i.unit_cost]));
    else if (i.unit_cost) external = add(external, multiply([i.quantity, i.unit_cost]));
  }
  await c.query(`INSERT INTO project_budget (tenant_id, project_id, minutes, labour, material, external, revenue) SELECT $1,$2,$3,$4,$5,$6, net_total FROM sales_document WHERE id = $7`,
    [p.tenantId, projectId, Number(divide(multiply([hours, "60"], 4), "1", 0)), multiply([hours, rate]), add(material), add(external), documentId]);
}

/** Aufwandsposition: Stunden, nicht lagergeführt, Teil des Auftrags. */
export async function setTimeItem(c: Client, project: ProjectRow, itemId: string | null) {
  if (itemId) {
    const item = project.source_document_id ? (await loadSalesItems(c, project.source_document_id)).find((i) => i.id === itemId) : undefined;
    if (project.billing_type !== "time_material" || !item || item.stocked || item.unit_code !== "HUR" || !countsInTotal(toLine(item)) || !isZero(item.billed_percent)) throw new AppError(409, "PROJECT_TIME_ITEM");
  }
  await c.query("UPDATE project SET time_item_id = $2 WHERE id = $1", [project.id, itemId]);
}

/** Aus dem Angebot wird beim Start der daraus entstandene Kundenauftrag. */
async function sourceOrder(c: Client, project: ProjectRow): Promise<string | null> {
  if (!project.source_document_id) return null;
  const d = (await c.query("SELECT id, kind, status FROM sales_document WHERE id = $1", [project.source_document_id])).rows[0];
  if (d.kind === "order") return d.id;
  const order = (await c.query(
    `SELECT d.id FROM document_flow f JOIN sales_document d ON d.id = f.to_id WHERE f.from_type = 'quote' AND f.from_id = $1 AND f.to_type = 'order' AND d.status = 'open' ORDER BY d.created_at LIMIT 1`, [d.id])).rows[0];
  if (!order) throw new AppError(409, "PROJECT_ORDER_MISSING");
  return order.id;
}

export const snapshot = (i: ItemRow): BaselineItem => ({ id: i.id, kind: i.kind, name: i.name, start: i.start_date, end: i.end_date, effort: i.effort_minutes });
/** Hält den errechneten Plan fest; ohne Vorgänge gibt es nichts festzuhalten. */
export async function saveBaseline(c: Client, p: Principal, j: ProjectRow, name: string): Promise<string | null> {
  const items = (await loadItems(c, j.id)).filter((i) => i.status !== "cancelled");
  if (!items.length) return null;
  return (await c.query(
    `INSERT INTO project_baseline (tenant_id, project_id, number, name, planned_end, due_date, items)
     VALUES ($1, $2, (SELECT coalesce(max(number), 0) + 1 FROM project_baseline WHERE project_id = $2), $3, $4, $5, $6) RETURNING id`, [p.tenantId, j.id, name, j.planned_end, j.due_date, JSON.stringify(items.map(snapshot))])).rows[0].id;
}

export async function changeStatus(c: Client, p: Principal, project: ProjectRow, status: ProjectStatus, note: string) {
  if (project.template || !projectTransitions(project.status).includes(status)) throw new AppError(409, "TRANSITION_INVALID");
  if (projectNoteRequired(project.status, status) && !note.trim()) throw validationError([{ field: "note", code: "REQUIRED" }]);
  let documentId = project.source_document_id;
  if (status === "active" && project.status === "draft") {
    documentId = await sourceOrder(c, project);
    if (documentId !== project.source_document_id) await linkDocuments(c, p, { type: "order", id: documentId! }, { type: "project", id: project.id });
    // Ohne Position würde der Aufwand neben dem Auftrag ein zweites Mal berechnet
    if (documentId && project.billing_type === "time_material" && (!project.time_item_id || documentId !== project.source_document_id)) {
      const hourly = (await loadSalesItems(c, documentId)).filter((i) => i.unit_code === "HUR" && !i.stocked && countsInTotal(toLine(i)));
      if (hourly.length !== 1) throw new AppError(409, "PROJECT_TIME_ITEM");
      await c.query("UPDATE project SET source_document_id = $2 WHERE id = $1", [project.id, documentId]);
      await setTimeItem(c, { ...project, source_document_id: documentId }, hourly[0]!.id);
    }
  }
  if (status === "completed") {
    const open = await c.query(
      `SELECT 1 FROM project_item WHERE project_id = $1 AND kind IN ('task', 'milestone') AND status NOT IN ('done', 'cancelled') UNION ALL SELECT 1 FROM time_entry WHERE project_id = $1 AND status IN ('running', 'paused') LIMIT 1`, [project.id]);
    if (open.rowCount) throw new AppError(409, "PROJECT_OPEN_WORK");
    if (project.acceptance_required && !(await accepted(c, project.id, null))) throw new AppError(409, "PROJECT_NOT_ACCEPTED");
  }
  if (status === "cancelled" && (await c.query("SELECT 1 FROM time_entry WHERE project_id = $1 AND status IN ('running', 'paused')", [project.id])).rowCount) throw new AppError(409, "PROJECT_OPEN_WORK");
  await c.query("UPDATE project SET status = $2, status_note = $3, source_document_id = $4, completed_at = CASE WHEN $2 = 'completed' THEN now() END WHERE id = $1", [project.id, status, note.trim(), documentId]);
  if (status === "active") await reschedule(c, p, project.id);
  // Der Plan zum Start ist der erste Vergleichsstand
  if (status === "active" && project.status === "draft") await saveBaseline(c, p, await lockProject(c, project.id), "Projektstart");
}

/** Die jüngste Abnahme gilt; Mängel hindern sie nicht, eine Ablehnung schon. */
export async function accepted(c: Client, projectId: string, itemId: string | null): Promise<boolean> {
  const { rows } = await c.query("SELECT result FROM project_acceptance WHERE project_id = $1 AND item_id IS NOT DISTINCT FROM $2 ORDER BY seq DESC LIMIT 1", [projectId, itemId]);
  return !!rows[0] && rows[0].result !== "rejected";
}
export interface AcceptanceInput { itemId?: string | null; result: "accepted" | "accepted_with_defects" | "rejected"; name: string; note?: string; signature?: string; channel: "onsite" | "portal" | "document" }
/** Hält eine Abnahme fest. Sie ist unveränderlich; eine Berichtigung ist eine weitere Abnahme. */
export async function recordAcceptance(c: Client, p: Principal, project: ProjectRow, x: AcceptanceInput): Promise<string> {
  if (project.template || !project.partner_id || !["active", "on_hold"].includes(project.status)) throw new AppError(409, "STATE_INVALID");
  if (!x.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
  if (x.result !== "accepted" && !x.note?.trim()) throw validationError([{ field: "note", code: "REQUIRED" }]);
  const signature = signatureImage(x.signature, 200_000);
  let subject = `${project.number} ${project.title}`;
  if (x.itemId) {
    const item = (await c.query("SELECT name, kind, status FROM project_item WHERE id = $1 AND project_id = $2", [x.itemId, project.id])).rows[0];
    if (item?.kind !== "milestone") throw new AppError(409, "REFERENCE_INVALID");
    if (item.status !== "done") throw new AppError(409, "PROJECT_MILESTONE_OPEN");
    subject = item.name;
  } else if ((await c.query("SELECT 1 FROM project_item WHERE project_id = $1 AND kind = 'milestone' AND status NOT IN ('done', 'cancelled')", [project.id])).rowCount) throw new AppError(409, "PROJECT_MILESTONE_OPEN");
  const { rows } = await c.query(
    `INSERT INTO project_acceptance (tenant_id, project_id, item_id, subject, result, note, name, signature, channel, decided_by, recorded_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.tenantId, project.id, x.itemId ?? null, subject.slice(0, 300), x.result, x.note?.trim() ?? "", x.name.trim(), signature, x.channel, p.userId, await userName(c, p)]);
  return rows[0].id;
}
