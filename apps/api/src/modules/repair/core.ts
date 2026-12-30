import { changeTicketStatus } from "../service-desk.ts";
import {
  add, checkRepairChange, compare, FREE_BILLING, isZero, pickRate, priceMinutes, repairTransitions, lineAmount,
  type RepairBilling, type RepairChange, type RepairFacts, type RepairOutcome, type RepairStatus, type TaxClass,
} from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { withCiReason } from "../cmdb.ts";
import { loadRates } from "../contracts/settle.ts";
import { cancelBillables } from "../contracts/billing.ts";
import { addBillable, type DocumentRef } from "../erp.ts";
import { assertVersion } from "../rest.ts";
import { actorName, openReservations, releaseReservation, today } from "../supply/core.ts";

// Gemeinsame Bausteine der Werkstatt: Auftrag sperren, Lage ermitteln, Status führen, Kosten und Abrechnung aus einer Quelle.

export const ESTIMATE_BILLING = ["agreed", "agreed_plus", "effort"] as const;
export type EstimateBilling = (typeof ESTIMATE_BILLING)[number];

export interface RepairRow {
  id: string; version: number; number: string; partner_id: string; site_id: string | null; contact_id: string | null; task_id: string | null; ci_id: string | null; contract_id: string | null; service_order_id: string | null;
  device_name: string; manufacturer: string; model: string; serial_number: string; serial_missing_reason: string; owner_name: string; symptom: string; accessories: string; condition: string;
  backup_duty: string | null; access_duty: string | null; vault_reference: string; internal_note: string; priority: number; assignee_id: string | null; storage_place: string; customer_order_no: string; customer_user: string; customer_cost_center: string; received_at: Date | null; desired_on: string | null; promised_on: string | null;
  status: RepairStatus; outcome: RepairOutcome | null; fault_code_id: string | null; diagnosis: string; work_summary: string; billing: RepairBilling; billing_reason: string; flat_price: string | null; diagnosis_fee: string; fee_credited: boolean; rework_of_id: string | null; pickup_reminded_at: Date | null; pickup_reminders: number;
  estimate_billing: EstimateBilling | null; budget_limit: string | null; billing_generation: number; released_by_name: string; released_at: Date | null; finished_at: Date | null; closed_at: Date | null; ci_status_before: string; created_by_name: string; created_at: Date;
}
const ORDER = "SELECT *, desired_on::text AS desired_on, promised_on::text AS promised_on, flat_price::text AS flat_price, diagnosis_fee::text AS diagnosis_fee, budget_limit::text AS budget_limit FROM repair_order";
export async function loadRepair(c: Client, id: string): Promise<RepairRow> {
  const { rows } = await c.query(`${ORDER} WHERE id = $1`, [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0];
}
/** Sperrt den Auftrag; alle Befehle an einer Reparatur laufen nacheinander. */
export async function lockRepair(c: Client, id: string, ifMatch?: string | null): Promise<RepairRow> {
  const { rows } = await c.query(`${ORDER} WHERE id = $1 FOR UPDATE`, [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  if (ifMatch !== null) assertVersion(ifMatch, rows[0].version);
  return rows[0];
}
export const settled = (o: RepairRow) => ["ready", "handed_over", "closed", "cancelled"].includes(o.status);
export const requireOpen = (o: RepairRow) => { if (settled(o)) throw new AppError(409, "REPAIR_SETTLED"); };
export const documentOf = (o: Pick<RepairRow, "id">, itemId?: string): DocumentRef => ({ type: "repair", id: o.id, ...(itemId ? { itemId } : {}) });

type EventKind = "status" | "estimate" | "decision" | "part" | "exchange" | "rma" | "loan" | "erasure" | "handover" | "template" | "rework" | "reminder";
export const logEvent = (c: Client, p: Principal, orderId: string, kind: EventKind, note = "", from: string | null = null, to: string | null = null) =>
  c.query("INSERT INTO repair_event (tenant_id, order_id, kind, from_status, to_status, note) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, orderId, kind, from, to, note.trim()]);
/** Kindbefehle erhöhen die Fassung des Auftrags, damit offene Ansichten den neuen Stand bemerken. */
export const touch = async (c: Client, orderId: string): Promise<number> => (await c.query("UPDATE repair_order SET updated_at = now() WHERE id = $1 RETURNING version", [orderId])).rows[0].version;

// ── Kosten für den Kunden ──
export interface CostLine {
  kind: "labor" | "part" | "flat" | "charge" | "diagnosis" | "agreed"; source: { type: string; id: string }; productId: string | null; name: string; quantity: string; unit: string; unitCode: string; unitPrice: string; net: string; taxClass: TaxClass;
  /** eigene Kosten, null = unbekannt */
  cost: string | null; day: string; blocked?: string;
}
export async function ownCosts(c: Client, orderId: string): Promise<{ labor: string | null; parts: string | null; charges: string; total: string | null }> {
  const r = (await c.query(
    `SELECT (SELECT CASE WHEN count(*) = count(cost_rate) THEN coalesce(sum(round(cost_rate * minutes / 60, 2)), 0) END FROM repair_labor WHERE order_id = $1)::text AS labor,
            (SELECT CASE WHEN count(*) = count(unit_cost) THEN coalesce(sum(round(CASE WHEN kind = 'issue_return' THEN -quantity ELSE quantity END * unit_cost, 2)), 0) END FROM stock_movement
               WHERE document_type = 'repair' AND document_id = $1 AND kind IN ('issue_service', 'issue_warranty', 'issue_return'))::text AS parts,
            ((SELECT coalesce(sum(cost_amount), 0) FROM repair_charge WHERE order_id = $1) + (SELECT coalesce(sum(cost_amount), 0) FROM repair_rma WHERE order_id = $1 AND cost_bearer = 'own'))::text AS charges`, [orderId])).rows[0];
  return { ...r, total: r.labor === null || r.parts === null ? null : add(r.labor, r.parts, r.charges) };
}
/**
 * Einzige Quelle für die Kosten des Kunden: Vorschau, Vergleich mit der Freigabe und Abrechnung lesen dieselben Zeilen.
 * Bis zum Abschluss zählt die geplante Teilemenge, danach die entnommene. Zeiten aus der Zeiterfassung sind dort abgerechnet und fehlen hier.
 */
export async function costLines(c: Client, o: RepairRow, outcome: RepairOutcome | null = null): Promise<CostLine[]> {
  if (FREE_BILLING.includes(o.billing)) return [];
  const day = await today(c), lines: CostLine[] = [];
  let included: Date | null = null;
  const flat = (kind: CostLine["kind"], type: string, name: string, amount: string, cost: string | null = null): CostLine =>
    ({ kind, source: { type, id: o.id }, productId: null, name, quantity: "1", unit: "Pauschale", unitCode: "C62", unitPrice: amount, net: lineAmount("1", amount), taxClass: "standard", cost, day });
  const fee = () => { if (!isZero(o.diagnosis_fee)) lines.push(flat("diagnosis", "repair_diagnosis", "Diagnosepauschale", o.diagnosis_fee)); };
  if (outcome && outcome !== "repaired") { fee(); return lines; }
  if (o.billing === "flat") lines.push(flat("flat", "repair_flat", "Reparaturpauschale", o.flat_price!));
  else {
    if (!o.fee_credited) fee();
    const work = await agreedWork(c, o), fixed = work && work.mode !== "effort", known = (await ownCosts(c, o.id)).labor;
    const agreed = (x: AgreedWork["items"][number], cost: string | null = null) => lines.push({ kind: "agreed", source: { type: "repair_estimate_item", id: x.id }, productId: x.product_id, name: x.name, quantity: x.quantity, unit: x.unit, unitCode: x.unit_code, unitPrice: x.unit_price, net: x.net, taxClass: x.tax_class, cost, day });
    // Wie angenommen: Die Leistungen stehen fest, gebuchte Zeit zählt nur dagegen. Ihre eigenen Kosten trägt die erste Leistung
    if (fixed) work.items.filter(isService).forEach((x, i) => agreed(x, i ? "0.00" : work.booked ? known : null));
    included = fixed ? work.at : null;
    let covered = fixed ? work.planned ?? Infinity : 0;
    for (const l of (await c.query(`SELECT id, minutes, hourly_rate::text, cost_rate::text, round(cost_rate * minutes / 60, 2)::text AS cost, work_on::text AS day FROM repair_labor WHERE order_id = $1 ${fixed ? "" : "AND time_entry_id IS NULL"} ORDER BY work_on, created_at, id`, [o.id])).rows) {
      const inside = Math.min(covered, l.minutes);
      covered -= inside; l.minutes -= inside;
      if (!l.minutes || (fixed && work.mode === "agreed")) continue;
      if (fixed) l.cost = "0.00";
      const price = priceMinutes(l.minutes, l.hourly_rate ?? "0");
      lines.push({
        kind: "labor", source: { type: "repair_labor", id: l.id }, productId: null, name: fixed ? "Werkstattarbeit über dem Voranschlag" : "Werkstattarbeit", quantity: price.quantity, unit: price.unit === "h" ? "Std." : "Pauschale", unitCode: price.unit === "h" ? "HUR" : "C62", unitPrice: price.unitPrice,
        net: price.amount, taxClass: "standard", cost: l.cost, day: l.day, ...(l.hourly_rate === null ? { blocked: "Stundensatz der Werkstatt fehlt" } : {}),
      });
    }
    // Ohne erfasste Arbeitszeit und Fremdleistung gelten die Dienstleistungen des angenommenen Voranschlags; sonst fehlte die Arbeit auf der Rechnung. Versand kommt hinzu, alles andere ersetzt sie
    if (work && !fixed && !(await c.query("SELECT 1 FROM repair_labor WHERE order_id = $1 UNION ALL SELECT 1 FROM repair_charge WHERE order_id = $1 AND kind <> 'shipping' LIMIT 1", [o.id])).rowCount) for (const x of work.items.filter(isService)) agreed(x);
    // Ware ohne Bestandsführung wird nicht zum Teil der Reparatur; vereinbart ist sie trotzdem
    const loose = work?.items.filter((x) => x.kind === "part" && !x.stocked) ?? [];
    if (loose.length) {
      const planned = new Set((await c.query("SELECT product_id FROM repair_part WHERE order_id = $1", [o.id])).rows.map((x) => x.product_id as string));
      for (const x of loose) if (!planned.has(x.product_id ?? "")) agreed(x);
    }
    for (const x of (await c.query(
      `SELECT s.id, s.product_id, s.name, s.unit, s.unit_price::text, (CASE WHEN $2 THEN s.issued ELSE greatest(s.quantity, s.issued) END)::text AS quantity, p.unit_code, p.tax_class,
              (SELECT CASE WHEN count(*) = count(m.unit_cost) THEN coalesce(sum(round(CASE WHEN m.kind = 'issue_return' THEN -m.quantity ELSE m.quantity END * m.unit_cost, 2)), 0) END FROM stock_movement m
                 WHERE m.document_type = 'repair' AND m.document_id = s.order_id AND m.document_item_id = s.id AND m.kind IN ('issue_service', 'issue_warranty', 'issue_return'))::text AS cost
       FROM repair_part_state s JOIN product p ON p.id = s.product_id WHERE s.order_id = $1 ORDER BY s.name, s.id`, [o.id, outcome !== null])).rows)
      if (!isZero(x.quantity)) lines.push({
        kind: "part", source: { type: "repair_part", id: x.id }, productId: x.product_id, name: x.name, quantity: x.quantity, unit: x.unit, unitCode: x.unit_code, unitPrice: x.unit_price, net: lineAmount(x.quantity, x.unit_price), taxClass: x.tax_class, cost: x.cost, day,
      });
  }
  // Was vor dem Voranschlag erfasst war, floss in ihn ein; später kommt es hinzu
  for (const x of (await c.query("SELECT id, name, amount::text, cost_amount::text, charge_on::text AS day FROM repair_charge WHERE order_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2) ORDER BY charge_on, created_at, id", [o.id, included])).rows)
    if (!isZero(x.amount)) lines.push({ ...flat("charge", "repair_charge", x.name, x.amount, x.cost_amount), source: { type: "repair_charge", id: x.id }, day: x.day });
  return lines;
}
/** Der angenommene Voranschlag und die Zeit dagegen. `services`: vereinbarte Leistungen; `planned`: Minuten daraus, null ohne Stundenposition. */
export interface AgreedWork {
  id: string; revision: number; at: Date; net: string; mode: EstimateBilling; planned: number | null; booked: number; excess: number;
  items: { id: string; kind: string; product_id: string | null; name: string; unit: string; quantity: string; unit_price: string; net: string; tax_class: TaxClass; unit_code: string; stocked: boolean }[];
}
export const isService = (x: { kind: string }) => x.kind === "labor" || x.kind === "flat";
export async function agreedWork(c: Client, o: RepairRow): Promise<AgreedWork | null> {
  if (o.billing !== "effort") return null;
  const e = (await c.query(`SELECT e.id, e.revision, e.created_at AS at, e.net_total::text AS net, (SELECT estimate_billing FROM repair_settings) AS preset, (SELECT coalesce(sum(minutes), 0)::int FROM repair_labor WHERE order_id = $1) AS booked
    FROM repair_estimate e WHERE e.order_id = $1 AND e.status = 'accepted' ORDER BY e.revision DESC LIMIT 1`, [o.id])).rows[0];
  if (!e) return null;
  const items = (await c.query(
    `SELECT i.id, i.kind, i.product_id, i.name, i.unit, i.quantity::text, i.unit_price::text, i.net_amount::text AS net, i.tax_class, coalesce(p.unit_code, 'C62') AS unit_code, coalesce(p.stocked, false) AS stocked
     FROM repair_estimate_item i LEFT JOIN product p ON p.id = i.product_id WHERE i.estimate_id = $1 ORDER BY i.position`, [e.id])).rows as AgreedWork["items"];
  const services = items.filter(isService), hours = services.filter((x) => x.unit_code === "HUR");
  const planned = hours.length ? Math.round(hours.reduce((n, x) => n + Number(x.quantity) * 60, 0)) : null;
  return { id: e.id, revision: e.revision, at: e.at, net: e.net, items, planned, booked: e.booked, excess: planned === null ? 0 : Math.max(0, e.booked - planned), mode: services.length ? o.estimate_billing ?? e.preset : "effort" };
}
export const netOf = (lines: Pick<CostLine, "net">[]) => add("0", ...lines.map((l) => l.net));

export interface Approval { limit: string | null; source: "free" | "estimate" | "budget" | "order" | null; authorised: boolean; overBudget: boolean; total: string }
/**
 * Was der Kunde freigegeben hat: der zuletzt angenommene Voranschlag oder das Limit aus der Annahme, der höhere Betrag zählt.
 * Ein Voranschlag ist freiwillig: Gibt es weder ihn noch ein Limit, genügt der Reparaturauftrag selbst (Quelle „order“, ohne Obergrenze).
 * Ein verschickter oder abgelehnter Voranschlag hält dagegen auf, bis der Kunde zustimmt.
 */
export async function approval(c: Client, o: RepairRow): Promise<Approval> {
  const total = netOf(await costLines(c, o));
  if (FREE_BILLING.includes(o.billing)) return { limit: null, source: "free", authorised: true, overBudget: false, total };
  const accepted = (await c.query("SELECT net_total::text AS net FROM repair_estimate WHERE order_id = $1 AND status = 'accepted' ORDER BY revision DESC LIMIT 1", [o.id])).rows[0]?.net as string | undefined;
  const budget = o.budget_limit;
  const source = accepted !== undefined && (budget === null || compare(accepted, budget) >= 0) ? "estimate" : budget !== null ? "budget" : null;
  const limit = source === "estimate" ? accepted! : source === "budget" ? budget : null;
  if (limit === null && !(await c.query("SELECT 1 FROM repair_estimate WHERE order_id = $1 AND status <> 'superseded'", [o.id])).rowCount) return { limit: null, source: "order", authorised: true, overBudget: false, total };
  const overBudget = limit !== null && compare(total, limit) > 0;
  return { limit, source, authorised: limit !== null && !overBudget, overBudget, total };
}

export async function facts(c: Client, o: RepairRow): Promise<RepairFacts & { approval: Approval }> {
  const a = await approval(c, o);
  const r = (await c.query(
    `SELECT (SELECT count(*)::int FROM repair_part_state WHERE order_id = $1 AND issued < quantity) AS "openMaterial",
            (SELECT count(*)::int FROM repair_part_state WHERE order_id = $1 AND issued > 0) AS "issuedMaterial",
            (SELECT count(*)::int FROM repair_check WHERE order_id = $1 AND required AND result = 'open' AND phase = 'diagnosis') AS diagnosis,
            (SELECT count(*)::int FROM repair_check WHERE order_id = $1 AND required AND result = 'open' AND phase = 'quality') AS quality,
            (SELECT count(*)::int FROM repair_check WHERE order_id = $1 AND required AND result = 'failed' AND phase = 'quality') AS "failedChecks",
            (SELECT count(*)::int FROM repair_rma WHERE order_id = $1 AND status NOT IN ('closed', 'rejected', 'cancelled')) AS "openRma",
            (SELECT count(*)::int FROM repair_loan WHERE order_id = $1 AND returned_on IS NULL) AS "openLoans",
            (SELECT count(*)::int FROM repair_old_part WHERE order_id = $1 AND settled_at IS NULL) AS "openOldParts",
            (SELECT count(*)::int FROM repair_erasure WHERE order_id = $1 AND status IN ('requested', 'approved')) AS "openErasures",
            EXISTS (SELECT 1 FROM repair_estimate WHERE order_id = $1 AND status = 'sent') AS "estimateOpen"`, [o.id])).rows[0];
  const { diagnosis, quality, ...rest } = r;
  return {
    status: o.status, billing: o.billing, condition: o.condition, accessories: o.accessories, symptom: o.symptom, diagnosis: o.diagnosis, workSummary: o.work_summary, serialNumber: o.serial_number, serialMissingReason: o.serial_missing_reason,
    backupDuty: o.backup_duty, accessDuty: o.access_duty, authorised: a.authorised, overBudget: a.overBudget, openChecks: { diagnosis, quality }, ...rest, approval: a,
  };
}

/** Gibt Reservierungen frei und zieht offene Bedarfe zurück, die niemand mehr braucht. */
export async function releaseMaterial(c: Client, p: Principal, orderId: string, productId?: string) {
  for (const r of await openReservations(c, { repairOrderId: orderId }, productId)) await releaseReservation(c, p, r);
  await c.query("UPDATE purchase_request SET status = 'cancelled' WHERE repair_order_id = $1 AND status = 'open' AND ($2::uuid IS NULL OR product_id = $2)", [orderId, productId ?? null]);
}

async function settle(c: Client, p: Principal, o: RepairRow, outcome: RepairOutcome): Promise<void> {
  // Zeiten, die gesondert berechnet werden, dürfen einer kostenlosen oder pauschalen Reparatur nicht unbemerkt angehängt sein
  if (o.billing !== "effort" && (await c.query(
    `SELECT 1 FROM repair_labor l JOIN billable_item b ON b.source_type = 'time_entry' AND b.source_id = l.time_entry_id WHERE l.order_id = $1 AND b.status <> 'cancelled' AND b.net_amount > 0 LIMIT 1`, [o.id])).rowCount) throw new AppError(409, "REPAIR_TIME_BILLED");
  // Im angenommenen Voranschlag enthaltene Zeit wird nicht ein zweites Mal über die Zeiterfassung berechnet
  const work = outcome === "repaired" ? await agreedWork(c, o) : null;
  if (work && work.mode !== "effort") {
    const { rows } = await c.query("SELECT b.id, b.status FROM repair_labor l JOIN billable_item b ON b.source_type = 'time_entry' AND b.source_id = l.time_entry_id WHERE l.order_id = $1 AND b.status <> 'cancelled' AND b.net_amount > 0", [o.id]);
    if (rows.some((b) => ["drafted", "invoiced"].includes(b.status))) throw new AppError(409, "REPAIR_TIME_BILLED");
    if (rows.length) { await cancelBillables(c, rows.map((b) => b.id)); await logEvent(c, p, o.id, "estimate", "Zeiten aus der Zeiterfassung sind im Voranschlag enthalten und werden nicht zusätzlich berechnet"); }
  }
  for (const l of await costLines(c, o, outcome))
    await addBillable(c, p, {
      partnerId: o.partner_id, source: { ...l.source, key: `g${o.billing_generation}` }, reference: { type: "repair", id: o.id, label: o.number }, productId: l.productId, name: l.name, description: `Reparatur ${o.number}, ${o.device_name}${o.serial_number ? `, Seriennummer ${o.serial_number}` : ""}`.slice(0, 500),
      serviceFrom: l.day, serviceTo: l.day, quantity: l.quantity, unit: l.unit, unitCode: l.unitCode, unitPrice: l.unitPrice, taxClass: l.taxClass, costAmount: l.cost, ...(l.blocked ? { blockReason: l.blocked } : {}),
    });
}
export async function deviceStatus(c: Client, o: RepairRow, to: string) {
  if (o.ci_id) await withCiReason(c, { reason: `Reparatur ${o.number}` }, () => c.query("UPDATE configuration_item SET status = $2 WHERE id = $1 AND status NOT IN ('lost', 'retired', 'disposed') AND status <> $2", [o.ci_id, to]));
}

/** Führt einen Statuswechsel aus. Prüfung, Folgen und Verlauf stehen nur hier; `internal` überspringt allein die Liste der erlaubten Ziele für die Übergabe. */
export async function changeStatus(c: Client, p: Principal, o: RepairRow, change: RepairChange, options: { handover?: boolean } = {}): Promise<number> {
  if (change.status === "handed_over" ? !options.handover || o.status !== "ready" : !repairTransitions(o.status, p.permissions).includes(change.status)) throw new AppError(409, "TRANSITION_INVALID");
  const lage = await facts(c, o), issues = checkRepairChange(lage, change);
  if (issues.length) {
    // Freigabe und offene Punkte sind Konflikte mit dem Stand, fehlende Angaben sind Eingabefehler
    const [first] = issues.filter((i) => i.code.startsWith("REPAIR_"));
    throw first ? new AppError(409, first.code, { issues }) : validationError(issues);
  }
  const note = change.note?.trim() ?? "", outcome = change.status === "ready" ? change.outcome ?? "repaired" : null;
  if (change.status === "cancelled" || outcome) await releaseMaterial(c, p, o.id);
  if (change.status === "cancelled" || (outcome && outcome !== "repaired")) await c.query("UPDATE repair_estimate SET status = 'superseded' WHERE order_id = $1 AND status = 'sent'", [o.id]);
  if (outcome) await settle(c, p, o, outcome);
  if (o.status === "ready" && change.status === "in_repair")
    await cancelBillables(c, (await c.query("SELECT id FROM billable_item WHERE reference_type = 'repair' AND reference_id = $1 AND source_key = $2 AND status <> 'cancelled'", [o.id, `g${o.billing_generation}`])).rows.map((r) => r.id));

  if (change.status === "received") {
    await c.query("UPDATE repair_order SET ci_status_before = coalesce((SELECT status FROM configuration_item WHERE id = ci_id), '') WHERE id = $1", [o.id]);
    await deviceStatus(c, o, "in_repair");
  } else if ((change.status === "handed_over" || change.status === "cancelled") && o.ci_status_before) await deviceStatus(c, o, o.ci_status_before === "in_repair" ? "active" : o.ci_status_before);
  const released = change.status === "ready" && outcome === "repaired" ? await actorName(c, p) : null;
  const { rows } = await c.query(
    `UPDATE repair_order SET status = $2, outcome = CASE WHEN $2 IN ('handed_over', 'closed') THEN outcome ELSE $3 END, received_at = CASE WHEN $2 = 'received' THEN now() ELSE received_at END,
            assignee_id = CASE WHEN $2 = 'diagnosis' THEN coalesce(assignee_id, $4) ELSE assignee_id END, finished_at = CASE WHEN $2 = 'ready' THEN now() WHEN $2 IN ('handed_over', 'closed') THEN finished_at END,
            released_by_name = CASE WHEN $2 = 'ready' THEN coalesce($5, '') WHEN $2 IN ('handed_over', 'closed') THEN released_by_name ELSE '' END, released_at = CASE WHEN $2 = 'ready' AND $5::text IS NOT NULL THEN now() WHEN $2 IN ('handed_over', 'closed') THEN released_at END,
            closed_at = CASE WHEN $2 IN ('closed', 'cancelled') THEN now() END, billing_generation = billing_generation + CASE WHEN status = 'ready' AND $2 = 'in_repair' THEN 1 ELSE 0 END
     WHERE id = $1 RETURNING version`, [o.id, change.status, outcome, p.partnerId ? null : p.userId || null, released]);
  await logEvent(c, p, o.id, "status", note, o.status, change.status);
  // Mit der Arbeit am Gerät beginnt auch die Arbeit am Ticket; danach entscheidet der Service Desk
  if (["diagnosis", "in_repair"].includes(change.status) && o.task_id && !p.partnerId && p.permissions.has("ticket.write")
    && (await c.query("SELECT 1 FROM task WHERE id = $1 AND status = 'new'", [o.task_id])).rowCount) await changeTicketStatus(c, p, o.task_id, "*", { status: "in_progress" });
  return rows[0].version;
}

/** Stundensatz am Tag: Preisregel des Kunden oder Vertrags, sonst der Werkstattsatz. */
export async function laborRate(c: Client, o: RepairRow, userId: string, day: string): Promise<{ rate: string | null; cost: string | null }> {
  const s = (await c.query("SELECT labor_rate::text AS rate, labor_cost_rate::text AS cost FROM repair_settings")).rows[0];
  const qualificationIds = (await c.query("SELECT qualification_id FROM user_qualification WHERE user_id = $1 AND (valid_until IS NULL OR valid_until >= $2)", [userId, day])).rows.map((r) => r.qualification_id);
  const rule = pickRate(await loadRates(c, o.partner_id), { day, contractId: o.contract_id, partnerId: o.partner_id, qualificationIds, activityTypeId: "" });
  return { rate: rule?.price ?? s.rate, cost: s.cost };
}
