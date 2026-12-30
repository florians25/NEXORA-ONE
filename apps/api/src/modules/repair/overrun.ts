import {
  add, billableMinutes, compare, countsInTotal, decideCoverage, discountedUnitPrice, divide, estimateOverrun, isZero, lineAmount, netAfterDiscount, percentOf, pickRate, priceMinutes, type BillingRule, type EstimateOverrun,
} from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Job } from "../communication/jobs.ts";
import { coverageRules, devicesOf, loadRates } from "../contracts/settle.ts";
import { projectOf } from "../projects/settle.ts";
import { salesTime } from "../sales/agreed.ts";
import { loadItems, toLine } from "../sales/documents.ts";
import { actorName } from "../supply/core.ts";
import { agreedWork, costLines, isService, loadRepair, netOf, type RepairRow } from "./core.ts";
import { notifyStaff } from "./maintenance.ts";

// Angenommener Kostenvoranschlag gegen bisherigen Aufwand, in der Werkstatt und im Vertrieb. Alle Beträge netto und nur intern;
// an Kunden geht von hier nichts. Die Schwelle ist eine Voreinstellung des Betriebs, keine Aussage zu § 649 BGB.

type Column = "repair_estimate_id" | "quote_id";
interface Accepted { column: Column; id: string; net: string }
export interface OverrunState extends EstimateOverrun {
  accepted: string; current: string; threshold: number;
  /** letzte Information des Kunden zu diesem Voranschlag */
  informed: { at: Date; by: string; net: string; note: string } | null;
}

async function stateOf(c: Client, a: Accepted, current: string): Promise<OverrunState> {
  const threshold = (await c.query("SELECT estimate_overrun_percent AS n FROM tenant WHERE id = current_tenant()")).rows[0].n as number;
  const informed = (await c.query(`SELECT informed_at AS at, informed_by_name AS by, informed_net::text AS net, note FROM estimate_overrun WHERE ${a.column} = $1 AND informed_at IS NOT NULL ORDER BY informed_at DESC LIMIT 1`, [a.id])).rows[0] ?? null;
  return { accepted: a.net, current, threshold, informed, ...estimateOverrun({ accepted: a.net, current, threshold, informed: informed?.net ?? null }) };
}
/** Hält fest, dass der Kunde Bescheid weiß; ab dem jetzigen Betrag beginnt die Schwelle neu. */
async function inform(c: Client, p: Principal, a: Accepted, s: OverrunState, note: string) {
  if (isZero(s.excess)) throw new AppError(409, "ESTIMATE_NOT_OVER");
  const values = [a.id, s.current, await actorName(c, p), note.trim()];
  const open = await c.query(`UPDATE estimate_overrun SET informed_at = now(), informed_net = $2, informed_by_name = $3, note = $4 WHERE ${a.column} = $1 AND informed_at IS NULL`, values);
  if (!open.rowCount) await c.query(
    `INSERT INTO estimate_overrun (tenant_id, ${a.column}, informed_at, current_net, informed_net, informed_by_name, note, accepted_net, threshold_percent) VALUES ($5, $1, now(), $2, $2, $3, $4, $6, $7)`, [...values, p.tenantId, a.net, s.threshold]);
}
/** Eröffnet die Überschreitung, sofern sie noch nicht offen ist; liefert dann ihre Kennung für den einmaligen Hinweis. */
async function raise(c: Client, tenantId: string, a: Accepted, s: OverrunState): Promise<string | null> {
  if (!s.warn) return null;
  return (await c.query(
    `INSERT INTO estimate_overrun (tenant_id, ${a.column}, accepted_net, current_net, threshold_percent) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`, [tenantId, a.id, a.net, s.current, s.threshold])).rows[0]?.id ?? null;
}

// ── Erfasste Zeiten ──
interface OpenTime { id: string; user_id: string; partner_id: string; order_id: string | null; task_id: string | null; project_id: string | null; activity_type_id: string; day: string; seconds: number }
/** Voraussichtlicher Betrag erfasster, noch nicht freigegebener Zeiten: gleiche Rundung, Deckung und Sätze wie bei der Freigabe, ohne Zuschläge. */
async function valueOpenTimes(c: Client, where: string, value: unknown): Promise<string> {
  const { rows } = await c.query(
    `SELECT e.id, e.user_id, e.partner_id, e.order_id, e.task_id, e.project_id, e.activity_type_id, e.day::text AS day, e.work_seconds + e.travel_seconds AS seconds FROM time_entry e
     WHERE e.status = 'recorded' AND e.billable AND e.partner_id IS NOT NULL AND ${where}`, [value]);
  if (!rows.length) return "0.00";
  const s = (await c.query("SELECT rounding_minutes, rounding_mode, minimum_minutes FROM time_settings")).rows[0] as { rounding_minutes: number; rounding_mode: BillingRule["roundingMode"]; minimum_minutes: number };
  let sum = "0.00";
  for (const e of rows as OpenTime[]) {
    const minutes = billableMinutes(e.seconds, { roundingMinutes: s.rounding_minutes, roundingMode: s.rounding_mode, minimumMinutes: s.minimum_minutes }), project = await projectOf(c, e);
    if (project?.billing_type === "fixed") continue;
    if (project?.time_item_id) {
      const i = (await c.query("SELECT i.unit_price::text AS price, i.discount_percent::text AS discount, d.discount_percent::text AS document FROM sales_item i JOIN sales_document d ON d.id = i.document_id WHERE i.id = $1", [project.time_item_id])).rows[0];
      sum = add(sum, lineAmount(divide(String(minutes), "60", 3), discountedUnitPrice(i.price, i.document), i.discount));
      continue;
    }
    const match = decideCoverage(await coverageRules(c, e.partner_id, e.day), e.activity_type_id, await devicesOf(c, { orderId: e.order_id, taskId: e.task_id }));
    if (match.state !== "uncovered") continue; // Vertrag oder Kontingent; ein nicht gedeckter Teil zählt mit der Freigabe
    const qualificationIds = (await c.query("SELECT qualification_id FROM user_qualification WHERE user_id = $1 AND (valid_until IS NULL OR valid_until >= $2)", [e.user_id, e.day])).rows.map((r) => r.qualification_id);
    const rate = pickRate(await loadRates(c, e.partner_id), { day: e.day, contractId: null, partnerId: e.partner_id, qualificationIds, activityTypeId: e.activity_type_id });
    if (rate) sum = add(sum, priceMinutes(minutes, rate.price).amount);
  }
  return sum;
}
const sumBillables = async (c: Client, where: string, values: unknown[]): Promise<string> => (await c.query(`SELECT coalesce(sum(b.net_amount), 0)::numeric(14,2)::text AS net FROM billable_item b WHERE b.status <> 'cancelled' AND (${where})`, values)).rows[0].net;

// ── Werkstatt ──
const WATCHED = ["diagnosis", "waiting_approval", "parts", "in_repair", "external", "quality", "ready", "handed_over"];
async function acceptedRepair(c: Client, o: RepairRow): Promise<Accepted | null> {
  if (!WATCHED.includes(o.status)) return null;
  const e = (await c.query("SELECT id, net_total::text AS net FROM repair_estimate WHERE order_id = $1 AND status = 'accepted'", [o.id])).rows[0];
  return e ? { column: "repair_estimate_id", ...e } : null;
}
/** Kosten der Reparatur wie in der Abrechnung, dazu Zeiten aus der Zeiterfassung, die dort gesondert berechnet werden. */
async function repairSum(c: Client, o: RepairRow): Promise<string> {
  const linked = "IN (SELECT time_entry_id FROM repair_labor WHERE order_id = $1)";
  const net = netOf(await costLines(c, o, o.outcome)), work = await agreedWork(c, o);
  if (work && work.mode !== "effort") return net; // die Zeit steckt im Voranschlag
  return add(net, await sumBillables(c, `b.source_type = 'time_entry' AND b.source_id ${linked}`, [o.id]), await valueOpenTimes(c, `e.id ${linked}`, o.id));
}
export async function repairOverrun(c: Client, o: RepairRow): Promise<OverrunState | null> {
  const a = await acceptedRepair(c, o);
  return a && stateOf(c, a, await repairSum(c, o));
}
/** Angenommen gegen Stand je Kostenart, dazu die Stunden; Grundlage der Anzeige in Web und DOS */
export async function estimateState(c: Client, o: RepairRow) {
  const work = await agreedWork(c, o);
  if (!work) return null;
  const lines = await costLines(c, o, o.outcome), goods = new Set(work.items.filter((x) => x.kind === "part").map((x) => x.id));
  const agreed = (test: (x: { kind: string }) => boolean) => add("0.00", ...work.items.filter(test).map((x) => x.net));
  const part = (l: (typeof lines)[number]) => l.kind === "part" || goods.has(l.source.id), labor = (l: (typeof lines)[number]) => !part(l) && (l.kind === "labor" || l.kind === "agreed");
  return {
    id: work.id, revision: work.revision, mode: work.mode, plannedMinutes: work.planned, bookedMinutes: work.booked, excessMinutes: work.excess, agreed: work.net, current: add("0.00", netOf(lines)),
    rows: [
      { kind: "work", agreed: agreed(isService), current: add("0.00", netOf(lines.filter(labor))) },
      { kind: "parts", agreed: agreed((x) => x.kind === "part"), current: add("0.00", netOf(lines.filter(part))) },
      { kind: "other", agreed: agreed((x) => x.kind === "charge"), current: add("0.00", netOf(lines.filter((l) => !part(l) && !labor(l)))) },
    ].filter((x) => !isZero(x.agreed) || !isZero(x.current)).map((x) => ({ ...x, over: compare(x.current, x.agreed) > 0 })),
  };
}
export async function informRepair(c: Client, p: Principal, o: RepairRow, note: string) {
  const a = await acceptedRepair(c, o);
  if (!a) throw new AppError(409, "ESTIMATE_NOT_OVER");
  await inform(c, p, a, await stateOf(c, a, await repairSum(c, o)), note);
}

// ── Vertrieb ──
/** Angenommener Kostenvoranschlag zu einem Beleg: er selbst oder der, aus dem der Auftrag entstand. */
async function acceptedQuote(c: Client, documentId: string): Promise<Accepted | null> {
  const q = (await c.query(
    `SELECT id, net_total::text AS net FROM sales_document WHERE estimate AND status = 'accepted'
       AND (id = $1 OR id IN (SELECT from_id FROM document_flow WHERE from_type = 'quote' AND to_type = 'order' AND to_id = $1)) LIMIT 1`, [documentId])).rows[0];
  return q ? { column: "quote_id", ...q } : null;
}
/** Vom Wert noch nicht freigegebener Zeiten der Teil, der über den vereinbarten Stunden liegt */
async function openShare(c: Client, orderId: string, fixed: boolean, value: string): Promise<string> {
  if (!fixed || isZero(value)) return value;
  const time = await salesTime(c, orderId);
  return time?.open ? percentOf(value, divide(String(time.openExcess * 100), String(time.open), 4)) : "0.00";
}
/**
 * Bisheriger Aufwand aller Aufträge aus dem Voranschlag. Vereinbarte Positionen zählen voll; wo dazu gearbeitet wird (Serviceauftrag, Projektzeit),
 * gilt der höhere Betrag aus Vereinbarung und dem, was dafür berechnet wird: Übergaben, Zeiten, Fahrt, Spesen und Material.
 */
async function salesSum(c: Client, quoteId: string): Promise<string> {
  let sum = "0.00";
  const orders = (await c.query(
    `SELECT d.id, d.agreed, d.discount_percent::text AS discount FROM sales_document d WHERE d.kind = 'order' AND d.status <> 'cancelled' AND d.id IN (SELECT to_id FROM document_flow WHERE from_type = 'quote' AND from_id = $1 AND to_type = 'order')`, [quoteId])).rows as { id: string; agreed: boolean; discount: string }[];
  for (const o of orders) {
    const project = (await c.query("SELECT id, time_item_id FROM project WHERE source_document_id = $1", [o.id])).rows as { id: string; time_item_id: string | null }[];
    let planned = "0.00", effort = "0.00";
    for (const i of await loadItems(c, o.id)) {
      if (!countsInTotal(toLine(i))) continue;
      const net = netAfterDiscount(toLine(i), o.discount);
      if (isZero(i.scheduled) && !project.some((x) => x.time_item_id === i.id)) { sum = add(sum, net); continue; }
      planned = add(planned, net);
      effort = add(effort, i.billed_amount);
    }
    const services = "SELECT to_id FROM document_flow WHERE from_type = 'order' AND from_id = $1 AND to_type = 'service_order' UNION SELECT l.order_id FROM project_link l JOIN project j ON j.id = l.project_id WHERE j.source_document_id = $1 AND l.order_id IS NOT NULL";
    const times = `(e.order_id IN (${services}) OR e.project_id IN (SELECT id FROM project WHERE source_document_id = $1) OR e.task_id IN (SELECT l.task_id FROM project_link l JOIN project j ON j.id = l.project_id WHERE j.source_document_id = $1))`;
    // Aus einem Kostenvoranschlag: die Vereinbarung gilt, darüber hinaus kommt nur die Mehrzeit hinzu
    const fixed = o.agreed && !project.length;
    const extra = add(await sumBillables(c, `b.source_type = 'time_entry' AND b.source_id IN (SELECT e.id FROM time_entry e WHERE ${times}) OR b.source_type <> 'time_entry' AND b.reference_type = 'service_order' AND b.reference_id IN (${services})`, [o.id]), await openShare(c, o.id, fixed, await valueOpenTimes(c, times, o.id)));
    if (fixed) { sum = add(sum, planned, extra); continue; }
    effort = add(effort, extra);
    sum = add(sum, compare(effort, planned) > 0 ? effort : planned);
  }
  return sum;
}
export async function salesOverrun(c: Client, documentId: string): Promise<OverrunState | null> {
  const a = await acceptedQuote(c, documentId);
  return a && stateOf(c, a, await salesSum(c, a.id));
}
export async function informSales(c: Client, p: Principal, documentId: string, note: string) {
  const a = await acceptedQuote(c, documentId);
  if (!a) throw new AppError(409, "ESTIMATE_NOT_OVER");
  await c.query("SELECT 1 FROM sales_document WHERE id = $1 FOR UPDATE", [a.id]);
  await inform(c, p, a, await stateOf(c, a, await salesSum(c, a.id)), note);
}

// ── Hinweis ──
async function checkRepair(c: Client, tenantId: string, id: string) {
  const o = await loadRepair(c, id), a = await acceptedRepair(c, o);
  if (!a) return;
  const s = await stateOf(c, a, await repairSum(c, o)), raised = await raise(c, tenantId, a, s);
  const work = await agreedWork(c, o), about = { number: o.number, title: o.device_name, route: `workshop/repairs/${o.id}` };
  // Wer schon die Warnung zum Betrag hat, braucht keine zweite zur Zeit
  if (work?.excess && !s.warn && !s.informed) await notifyStaff(c, tenantId, o.assignee_id, "repair.release", "estimate_overrun", `estimate-time:${work.id}`, { ...about, minutes: work.excess });
  if (raised) await notifyStaff(c, tenantId, o.assignee_id, "repair.release", "estimate_overrun", `estimate-overrun:${raised}`, { number: o.number, title: o.device_name, percent: s.percent, route: `workshop/repairs/${o.id}` });
}
async function checkQuote(c: Client, tenantId: string, q: { id: string; net: string; order_id: string; number: string; title: string; owner_id: string | null }) {
  const a: Accepted = { column: "quote_id", id: q.id, net: q.net }, s = await stateOf(c, a, await salesSum(c, q.id)), raised = await raise(c, tenantId, a, s), time = await salesTime(c, q.order_id);
  if (time?.excess && !s.warn && !s.informed) await notifyStaff(c, tenantId, q.owner_id, "sales.write", "estimate_overrun", `estimate-time:${q.id}`, { number: q.number, title: q.title, minutes: time.excess, route: `sales-orders/${q.order_id}` });
  if (raised) await notifyStaff(c, tenantId, q.owner_id, "sales.write", "estimate_overrun", `estimate-overrun:${raised}`, { number: q.number, title: q.title, percent: s.percent, route: `sales-orders/${q.order_id}` });
}
/** Mit Bezug: eine Reparatur nach einer Änderung. Ohne: alle laufenden Vorgänge des Mandanten, weil Zeiten und Material zu Aufträgen an vielen Stellen entstehen. */
export async function onEstimateCheck(c: Client, job: Job) {
  const tenantId = job.tenant_id;
  if (job.ref_id) return checkRepair(c, tenantId, job.ref_id);
  for (const { id } of (await c.query("SELECT o.id FROM repair_order o WHERE o.status = ANY ($1) AND EXISTS (SELECT 1 FROM repair_estimate e WHERE e.order_id = o.id AND e.status = 'accepted') AND (o.status <> 'handed_over' OR o.updated_at > now() - interval '30 days') ORDER BY o.id", [WATCHED])).rows)
    await checkRepair(c, tenantId, id);
  const { rows } = await c.query(
    `SELECT DISTINCT ON (q.id) q.id, q.net_total::text AS net, d.id AS order_id, d.number, d.title, d.owner_id FROM sales_document q JOIN document_flow f ON f.from_type = 'quote' AND f.from_id = q.id AND f.to_type = 'order' JOIN sales_document d ON d.id = f.to_id
     WHERE q.estimate AND q.status = 'accepted' AND (d.status = 'open' OR d.status = 'completed' AND d.updated_at > now() - interval '30 days') ORDER BY q.id, d.status DESC, d.created_at DESC`);
  for (const q of rows) await checkQuote(c, tenantId, q);
}
