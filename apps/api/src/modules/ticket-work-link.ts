import { TICKET_TYPES, ticketAfterWork, type TicketType, workOpen, workStage } from "@nexora/domain";
import type { Client, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { changeTicketStatus } from "./service-desk.ts";
import { syncClocks } from "./sla.ts";

// Verbindet das Ticket mit seinen Reparaturen und Serviceaufträgen. Die Regeln stehen in @nexora/domain, hier werden sie ausgeführt.

type Kind = "repair" | "service_order";
interface Work { kind: Kind; id: string; number: string; name: string; status: string; outcome: string | null; summary: string }
const WORK = `SELECT 'repair' AS kind, id, number, device_name AS name, status, outcome, work_summary AS summary, created_at FROM repair_order WHERE task_id = $1
  UNION ALL SELECT 'service_order', id, number, title, status, NULL, work_summary, created_at FROM service_order WHERE task_id = $1 ORDER BY created_at, id`;
const LABEL: Record<Kind, string> = { repair: "Reparatur", service_order: "Serviceauftrag" };
const label = (w: Work) => `${LABEL[w.kind]} ${w.number} (${w.name})`;
const RESULT: Record<string, string> = { no_fault: "kein Fehler gefunden", not_repairable: "nicht reparierbar", declined: "vom Kunden abgelehnt" };

export type OpenWork = Pick<Work, "kind" | "id" | "number" | "name" | "status">;
/** Noch offene Arbeit je Ticket, für den Hinweis vor dem Lösen. Abgeschaltet ist die Antwort leer. */
export async function openWork(c: Client, p: Principal, taskIds: string[]): Promise<Map<string, OpenWork[]>> {
  const result = new Map<string, OpenWork[]>(), may = { repair: p.permissions.has("repair.read"), service_order: p.permissions.has("order.read") };
  if (p.partnerId || !taskIds.length || !(await c.query("SELECT work_warn AS on FROM itsm_settings")).rows[0]?.on) return result;
  for (const { task_id, ...w } of (await c.query(
    `SELECT task_id, 'repair' AS kind, id, number, device_name AS name, status, created_at FROM repair_order WHERE task_id = ANY($1)
     UNION ALL SELECT task_id, 'service_order', id, number, title, status, created_at FROM service_order WHERE task_id = ANY($1) ORDER BY created_at, id`, [taskIds])).rows as (OpenWork & { task_id: string })[])
    if (may[w.kind] && workOpen(workStage(w.kind, w.status))) result.set(task_id, [...(result.get(task_id) ?? []), { kind: w.kind, id: w.id, number: w.number, name: w.name, status: w.status }]);
  return result;
}

/** Zieht das Ticket nach, nachdem sich eine Arbeit geändert hat. Ein Hindernis am Ticket hält die Arbeit nie auf, sondern steht als interne Notiz im Ticket. */
export async function followWork(c: Client, p: Principal, taskId: string | null, work: { kind: Kind; id: string }, from: string | null, note = "") {
  if (!taskId || p.partnerId) return;
  const s = (await c.query("SELECT work_progress AS progress, work_waiting AS waiting, work_resolve AS resolve FROM itsm_settings")).rows[0];
  if (!s || !(s.progress || s.waiting || s.resolve)) return;
  const task = (await c.query("SELECT id, partner_id, type, status, wait_reason FROM task WHERE id = $1 FOR UPDATE", [taskId])).rows[0];
  if (!task || !TICKET_TYPES.includes(task.type as TicketType)) return;
  const all = (await c.query(WORK, [taskId])).rows as Work[], now = all.find((w) => w.id === work.id);
  if (!now) return;
  const success = (w: Work) => w.kind === "service_order" || w.outcome === "repaired", to = workStage(now.kind, now.status), before = from === null ? null : workStage(now.kind, from);
  const tell = (body: string) => c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [p.tenantId, task.partner_id, taskId, body]);
  // Was nicht zum Ziel führte, erfährt der Service Desk und entscheidet selbst
  if (before !== to && ["new", "in_progress", "waiting"].includes(task.status) && (to === "dropped" || (to === "done" && !success(now))))
    await tell(`${label(now)} ${to === "dropped" ? "wurde storniert" : `ist beendet: ${RESULT[now.outcome ?? ""] ?? "ohne Reparatur"}`}.${note.trim() ? ` ${note.trim()}` : ""}`);
  const step = ticketAfterWork({ ticket: { status: task.status, waitReason: task.wait_reason }, from: before, to, work: all.map((w) => ({ stage: workStage(w.kind, w.status), success: success(w) })) }, s);
  if (!step) return;
  // Die Technik braucht dafür kein eigenes Recht am Ticket: Es folgt ihrer Arbeit
  const actor: Principal = { ...p, permissions: new Set(["ticket.write"]) }, change = (x: Parameters<typeof changeTicketStatus>[4]) => changeTicketStatus(c, actor, taskId, "*", x);
  await c.query("SAVEPOINT follow_work");
  try {
    if (step.status === "reopen") await change({ status: "in_progress", note: `Die Arbeit wird fortgesetzt: ${LABEL[now.kind]} ${now.number}.` });
    else if (step.status === "resolved") {
      const done = all.filter((w) => workStage(w.kind, w.status) === "done"), text = (w: Work) => w.summary.trim() || `${LABEL[w.kind]} ${w.number} ist abgeschlossen.`;
      if (task.status === "new") await change({ status: "in_progress" });
      await change({ status: "resolved", outcome: "fixed", resolution: (done.length === 1 ? text(done[0]!) : done.map((w) => `${w.name}: ${text(w)}`).join("\n")).slice(0, 10_000) });
    } else if (step.status === "waiting" && task.status === "waiting") {
      await c.query("UPDATE task SET wait_reason = $2, state_id = NULL WHERE id = $1", [taskId, step.waitReason]);
      await syncClocks(c, taskId, false);
    } else await change(step);
    await c.query("RELEASE SAVEPOINT follow_work");
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    await c.query("ROLLBACK TO SAVEPOINT follow_work");
    if (step.status === "resolved") await tell(e.code === "CHILDREN_OPEN" ? "Alle Arbeiten sind abgeschlossen. Das Ticket bleibt offen, weil es noch offene Unter-Tickets gibt." : "Alle Arbeiten sind abgeschlossen. Das Ticket konnte nicht von selbst gelöst werden.");
  }
}
