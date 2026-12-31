import type { FastifyInstance } from "fastify";
import {
  ACCESS_DUTIES, BACKUP_DUTIES, isMeasurement, isPrice, REPAIR_BILLING, REPAIR_CHARGE_KINDS, REPAIR_OUTCOMES, REPAIR_STATUSES, repairProgress, rmaTransitions, repairSteps, withinLimits,
  type CheckResult, type RepairChange,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, amountSchema, invalid, noteSchema, nullableDay, nullableUuid, today } from "../supply/core.ts";
import { agreedWork, ESTIMATE_BILLING, changeStatus, costLines, deviceStatus, facts, laborRate, loadRepair, lockRepair, logEvent, netOf, ownCosts, requireOpen, touch, type RepairRow } from "./core.ts";
import { createWalkIn, CUSTOMER_BODY, DEVICE_BODY, OPEN_TICKET, openTicket, registerDevice, wantsTicket, type OpenTicket, type NewCustomer, type NewDevice } from "./intake.ts";
import type { ODataService } from "../../odata/service.ts";
import { refreshSla } from "../sla.ts";
import { reworkState } from "./extras.ts";
import { signatureState } from "../signature-state.ts";
import { followWork } from "../ticket-work-link.ts";
import { isConsumer } from "../consumer.ts";
import { acceptOpenEstimate } from "./estimates.ts";
import { estimateState, repairOverrun } from "./overrun.ts";
import { intakePaper, readPaper, reportPaper, savePaper, sendPdf } from "./papers.ts";
import { renderPaper } from "../supply/pdf.ts";

const line = (max: number) => ({ type: "string", maxLength: max }) as const;
const nullableAmount = { type: ["string", "null"], pattern: "^\\d{1,12}(\\.\\d{1,2})?$" } as const;
/** Felder von Annahme und Bearbeitung mit ihrer Spalte */
const FIELDS = {
  siteId: ["site_id", nullableUuid], contactId: ["contact_id", nullableUuid], taskId: ["task_id", nullableUuid], ciId: ["ci_id", nullableUuid], contractId: ["contract_id", nullableUuid],
  deviceName: ["device_name", line(200)], manufacturer: ["manufacturer", line(100)], model: ["model", line(100)], serialNumber: ["serial_number", line(100)], serialMissingReason: ["serial_missing_reason", line(300)], ownerName: ["owner_name", line(200)],
  symptom: ["symptom", line(5000)], accessories: ["accessories", line(2000)], condition: ["condition", line(5000)], backupDuty: ["backup_duty", { enum: [...BACKUP_DUTIES, null] }], accessDuty: ["access_duty", { enum: [...ACCESS_DUTIES, null] }],
  vaultReference: ["vault_reference", line(300)], internalNote: ["internal_note", line(5000)], priority: ["priority", { type: "integer", minimum: 1, maximum: 4 }], assigneeId: ["assignee_id", nullableUuid], storagePlace: ["storage_place", line(100)],
  customerOrderNo: ["customer_order_no", line(100)], customerUser: ["customer_user", line(100)], customerCostCenter: ["customer_cost_center", line(100)],
  desiredOn: ["desired_on", nullableDay], promisedOn: ["promised_on", nullableDay], faultCodeId: ["fault_code_id", nullableUuid], diagnosis: ["diagnosis", line(10_000)], workSummary: ["work_summary", line(10_000)],
  estimateBilling: ["estimate_billing", { type: ["string", "null"], enum: [...ESTIMATE_BILLING, null] }],
  billing: ["billing", { type: "string", enum: REPAIR_BILLING }], billingReason: ["billing_reason", line(1000)], flatPrice: ["flat_price", nullableAmount], diagnosisFee: ["diagnosis_fee", amountSchema], feeCredited: ["fee_credited", { type: "boolean" }], budgetLimit: ["budget_limit", nullableAmount],
} as const satisfies Record<string, readonly [string, object]>;
type Field = keyof typeof FIELDS;
export type RepairInput = Partial<Record<Field, string | number | boolean | null>>;
const properties = Object.fromEntries(Object.entries(FIELDS).map(([k, [, schema]]) => [k, schema]));
const checkTerms = (o: RepairInput) => {
  if (o.billing === "flat" && !o.flatPrice) throw invalid("flatPrice", "REQUIRED");
  if (o.billing === "contract" && !o.contractId) throw invalid("contractId", "REQUIRED");
  if (o.billing === "goodwill" && !String(o.billingReason ?? "").trim()) throw invalid("billingReason", "REASON_REQUIRED");
};
async function checkDevice(c: Client, ciId: string | null | undefined, except: string | null) {
  if (!ciId) return;
  if ((await c.query("SELECT 1 FROM configuration_item WHERE id = $1 AND status IN ('lost', 'retired', 'disposed')", [ciId])).rowCount) throw new AppError(409, "STATE_INVALID");
  if ((await c.query("SELECT 1 FROM repair_order WHERE ci_id = $1 AND status NOT IN ('handed_over', 'closed', 'cancelled') AND id IS DISTINCT FROM $2", [ciId, except])).rowCount) throw new AppError(409, "REPAIR_ACTIVE");
}
/** Zugewiesen werden nur interne, aktive Personen des Mandanten. */
async function checkAssignee(c: Client, userId: string | null | undefined) {
  if (userId && !(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", [userId])).rowCount) throw invalid("assigneeId", "REFERENCE_INVALID");
}

export async function createRepair(c: Client, p: Principal, input: RepairInput & { partnerId: string; serviceOrderId?: string | null }): Promise<{ id: string; number: string; version: number }> {
  const { partnerId, serviceOrderId, ...b } = input, row: RepairInput = { ...b };
  if (row.ciId) {
    const ci = (await c.query("SELECT name, manufacturer, model, serial_number, site_id, contact_id FROM configuration_item WHERE id = $1 AND partner_id = $2", [row.ciId, partnerId])).rows[0];
    if (!ci) throw invalid("ciId", "REFERENCE_INVALID");
    row.deviceName ||= ci.name; row.manufacturer ||= ci.manufacturer; row.model ||= ci.model; row.serialNumber ||= ci.serial_number; row.siteId ??= ci.site_id; row.contactId ??= ci.contact_id;
  }
  if (!String(row.deviceName ?? "").trim()) throw invalid("deviceName", "REQUIRED");
  row.diagnosisFee ??= (await c.query("SELECT diagnosis_fee::text AS fee FROM repair_settings")).rows[0].fee;
  checkTerms(row); await checkDevice(c, row.ciId as string | null, null); await checkAssignee(c, row.assigneeId as string | null);
  const number = await nextNumber(c, "repair"), used = (Object.keys(FIELDS) as Field[]).filter((k) => row[k] !== undefined);
  const { rows } = await c.query(
    `INSERT INTO repair_order (tenant_id, number, partner_id, service_order_id, ${used.map((k) => FIELDS[k][0]).join(", ")}) VALUES ($1,$2,$3,$4${used.map((_, i) => `,$${i + 5}`).join("")}) RETURNING id, version`,
    [p.tenantId, number, partnerId, serviceOrderId ?? null, ...used.map((k) => row[k])]);
  const id = rows[0].id as string;
  await logEvent(c, p, id, "status", "", null, "registered");
  if (row.taskId) await linkDocuments(c, p, { type: "ticket", id: row.taskId as string }, { type: "repair", id });
  await linkDevice(c, p, id);
  if (serviceOrderId) await linkDocuments(c, p, { type: "service_order", id: serviceOrderId }, { type: "repair", id });
  return { id, number, version: rows[0].version };
}
/** Das Ticket zur Reparatur nennt auch das Gerät: So steht es in der Historie des Geräts, und Fristen eines Gerätevertrags gelten. */
async function linkDevice(c: Client, p: Principal, id: string) {
  const { rows } = await c.query(
    `INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id) SELECT tenant_id, partner_id, task_id, ci_id FROM repair_order WHERE id = $1 AND task_id IS NOT NULL AND ci_id IS NOT NULL ON CONFLICT (tenant_id, task_id, ci_id) DO NOTHING RETURNING task_id`, [id]);
  if (rows[0]) await refreshSla(c, p, rows[0].task_id);
}
export async function receiveRepair(c: Client, p: Principal, id: string): Promise<number> {
  const version = await changeStatus(c, p, await lockRepair(c, id, null), { status: "received" });
  await savePaper(c, p, "intake", id, { orderId: id }, await intakePaper(c, p, id));
  return version;
}

/** Fortschritt, offene Punkte und mögliche Schritte samt dem, was je Ziel noch fehlt, damit die Oberfläche es vor dem Klick zeigen kann. */
export function transitionsOf(o: RepairRow, f: Awaited<ReturnType<typeof facts>>, p: Principal) {
  const open = { material: f.openMaterial, checks: f.openChecks.diagnosis + f.openChecks.quality, rma: f.openRma, loans: f.openLoans, oldParts: f.openOldParts, erasures: f.openErasures, estimate: f.estimateOpen };
  return { progress: repairProgress(o.status), transitions: repairSteps(f, p.permissions), open };
}
/** Alles für die Objektseite in einem Abruf; Kosten und Ergebnis nur mit dem Recht auf interne Verkaufswerte. */
async function detail(c: Client, p: Principal, o: RepairRow) {
  const q = async (sql: string) => (await c.query(sql, [o.id])).rows, may = (x: string) => p.permissions.has(x);
  const f = await facts(c, o), lines = await costLines(c, o, o.outcome);
  const [names] = await q(
    `SELECT b.name AS "partnerName", b.number AS "partnerNumber", s.name AS "siteName", concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS "siteAddress", coalesce(nullif(k.phone, ''), nullif(k.mobile, ''), b.phone) AS "contactPhone", coalesce(nullif(k.email, ''), b.email) AS "contactEmail", trim(k.first_name || ' ' || k.last_name) AS "contactName", t.number AS "taskNumber", i.name AS "ciName", i.managed AS "ciManaged", b.walk_in AS "walkIn", t.status AS "taskStatus", v.number AS "contractNumber", u.display_name AS "assigneeName", f.code || ' · ' || f.name AS "faultCode", w.number AS "serviceOrderNumber"
     FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN site s ON s.id = coalesce(o.site_id, (SELECT x.id FROM site x WHERE x.partner_id = o.partner_id ORDER BY x.is_primary DESC, x.created_at LIMIT 1)) LEFT JOIN contact k ON k.id = o.contact_id LEFT JOIN task t ON t.id = o.task_id LEFT JOIN configuration_item i ON i.id = o.ci_id
     LEFT JOIN contract v ON v.id = o.contract_id LEFT JOIN app_user u ON u.id = o.assignee_id LEFT JOIN repair_fault_code f ON f.id = o.fault_code_id LEFT JOIN service_order w ON w.id = o.service_order_id WHERE o.id = $1`);
  const costs = may("sales.internal") ? await ownCosts(c, o.id) : undefined;
  return {
    id: o.id, version: o.version, number: o.number, status: o.status, outcome: o.outcome, partnerId: o.partner_id, serviceOrderId: o.service_order_id, ...Object.fromEntries((Object.entries(FIELDS) as [Field, readonly [keyof RepairRow, object]][]).map(([k, [column]]) => [k, o[column]])),
    ...names, receivedAt: o.received_at, finishedAt: o.finished_at, closedAt: o.closed_at, releasedBy: o.released_by_name, releasedAt: o.released_at, createdBy: o.created_by_name, createdAt: o.created_at, ...transitionsOf(o, f, p),
    approval: f.approval, overrun: await repairOverrun(c, o), estimateState: await estimateState(c, o), net: netOf(lines), costLines: lines.map(({ cost: _cost, source: _source, ...l }) => l), ...(costs ? { costs } : {}),
    checks: await q(`SELECT id, version, phase, position, title, required, unit, min_value::text AS "minValue", max_value::text AS "maxValue", measured::text, result, note, done_by_name AS "doneBy", done_at AS "doneAt" FROM repair_check WHERE order_id = $1 ORDER BY phase, position, created_at, id`),
    labor: await q(`SELECT l.id, l.version, l.user_id AS "userId", u.display_name AS "userName", l.kind, l.description, l.work_on::text AS "workOn", l.minutes, l.hourly_rate::text AS "hourlyRate", l.time_entry_id AS "timeEntryId" FROM repair_labor l JOIN app_user u ON u.id = l.user_id WHERE l.order_id = $1 ORDER BY l.work_on, l.created_at`),
    charges: await q(`SELECT x.id, x.version, x.kind, x.name, x.charge_on::text AS "chargeOn", x.amount::text, ${may("sales.internal") ? "x.cost_amount::text" : "NULL"} AS "costAmount", x.supplier_id AS "supplierId", b.name AS "supplierName" FROM repair_charge x LEFT JOIN business_partner b ON b.id = x.supplier_id WHERE x.order_id = $1 ORDER BY x.charge_on, x.created_at`),
    parts: await q(`SELECT id, version, product_id AS "productId", product_number AS "productNumber", tracking, name, unit, quantity::text, unit_price::text AS "unitPrice", reserved::text, issued::text, requested::text, greatest(quantity - issued - reserved, 0)::text AS missing, unused::text, unused_reason AS "unusedReason",
      (SELECT coalesce(json_agg(json_build_object('id', h.id, 'number', h.number, 'status', h.status, 'open', g.open::text, 'expectedOn', coalesce(h.announced_on, i.confirmed_on, i.expected_on, h.expected_on)) ORDER BY h.number), '[]') FROM purchase_request q JOIN purchase_order_item i ON i.id = q.order_item_id JOIN purchase_order_item_progress g ON g.id = i.id JOIN purchase_order h ON h.id = i.order_id
       WHERE q.repair_order_id = repair_part_state.order_id AND q.product_id = repair_part_state.product_id AND q.status = 'ordered' AND g.open > 0) AS orders FROM repair_part_state WHERE order_id = $1 ORDER BY name, id`),
    movements: await q(`SELECT m.id, m.kind, m.product_id AS "productId", m.product_name AS "productName", m.quantity::text, m.unit, coalesce(m.from_code, m.to_code) AS location, coalesce(m.from_location_id, m.to_location_id) AS "locationId", m.serial_id AS "serialId", m.serial_number AS serial, m.batch_number AS batch, m.created_by_name AS "createdBy", m.created_at AS "createdAt",
        (SELECT coalesce(sum(x.quantity), 0)::text FROM stock_movement x WHERE x.origin_id = m.id) AS returned FROM stock_movement_list m WHERE m.document_type = 'repair' AND m.document_id = $1 AND m.kind IN ('issue_service', 'issue_warranty', 'issue_return') ORDER BY m.seq DESC`),
    oldParts: await q(`SELECT id, version, part_id AS "partId", name, serial_number AS "serialNumber", condition, has_data AS "hasData", disposition, return_due_on::text AS "returnDueOn", deposit_amount::text AS "depositAmount", settled_at AS "settledAt", settled_by_name AS "settledBy", settled_note AS "settledNote" FROM repair_old_part WHERE order_id = $1 ORDER BY created_at`),
    estimateDraft: (await q("SELECT version FROM repair_estimate_draft WHERE order_id = $1")).length > 0,
    estimates: await Promise.all((await q(`SELECT e.id, e.revision, e.status, e.note, e.valid_until::text AS "validUntil", e.net_total::text AS net, e.tax_total::text AS tax, e.gross_total::text AS gross, e.created_by_name AS "createdBy", e.created_at AS "createdAt", d.decision, d.name AS "decidedBy", d.note AS "decisionNote", d.channel, d.created_at AS "decidedAt",
        (SELECT r.sha256 FROM repair_paper r WHERE r.kind = 'estimate' AND r.document_id = e.id) AS sha256, ARRAY(SELECT json_build_object('kind', i.kind, 'productId', i.product_id, 'number', i.product_number, 'name', i.name, 'description', i.description, 'quantity', i.quantity::text, 'unit', i.unit, 'unitPrice', i.unit_price::text, 'net', i.net_amount::text, 'taxClass', i.tax_class, 'stocked', a.stocked) FROM repair_estimate_item i LEFT JOIN product a ON a.id = i.product_id WHERE i.estimate_id = e.id ORDER BY i.position) AS items
        FROM repair_estimate e LEFT JOIN repair_estimate_decision d ON d.estimate_id = e.id WHERE e.order_id = $1 ORDER BY e.revision DESC`)).map(async (e) => ({ ...e, signature: await signatureState(c, "estimate", e.id as string) }))),
    rmas: (await q(`SELECT r.id, r.version, r.supplier_id AS "supplierId", b.name AS "supplierName", r.rma_number AS "rmaNumber", r.item_name AS "itemName", r.serial_number AS "serialNumber", r.reason, r.status, r.advance, r.return_due_on::text AS "returnDueOn", r.carrier, r.tracking_number AS "trackingNumber", r.shipped_on::text AS "shippedOn", r.expected_on::text AS "expectedOn",
        r.received_on::text AS "receivedOn", r.reaction, r.replacement_serial AS "replacementSerial", r.credit_invoice_id AS "creditInvoiceId", v.number AS "creditNumber", r.cost_bearer AS "costBearer", ${may("sales.internal") ? "r.cost_amount::text" : "NULL"} AS "costAmount", r.cost_note AS "costNote",
        r.claim, r.wish, r.article_number AS "articleNumber", r.purchase_reference AS "purchaseReference", r.purchased_on::text AS "purchasedOn", r.warranty_until::text AS "warrantyUntil", r.fault_pattern AS "faultPattern", r.tests, r.accessories, r.condition, r.data_state AS "dataState", r.packages
        FROM repair_rma r JOIN business_partner b ON b.id = r.supplier_id LEFT JOIN supplier_invoice v ON v.id = r.credit_invoice_id WHERE r.order_id = $1 ORDER BY r.created_at DESC`)).map((r) => ({ ...r, transitions: rmaTransitions(r.status) })),
    loans: await q(`SELECT l.id, l.version, s.number AS serial, p.name AS "productName", l.condition_out AS "conditionOut", l.accessories, l.issued_on::text AS "issuedOn", l.due_on::text AS "dueOn", l.returned_on::text AS "returnedOn", l.condition_in AS "conditionIn", l.returned_on IS NULL AND l.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue FROM repair_loan l JOIN stock_serial s ON s.id = l.serial_id JOIN product p ON p.id = s.product_id WHERE l.order_id = $1 ORDER BY l.created_at DESC`),
    erasures: await q(`SELECT id, version, old_part_id AS "oldPartId", action, subject, method, status, decided_by AS "decidedBy", decided_channel AS channel, decided_note AS "decidedNote", decided_at AS "decidedAt", executed_by_name AS "executedBy", executed_at AS "executedAt", executed_note AS "executedNote" FROM repair_erasure WHERE order_id = $1 ORDER BY created_at DESC`),
    files: await q(`SELECT id, phase, customer_visible AS "customerVisible", file_name AS "fileName", mime_type AS "mimeType", size_bytes::int AS size, scan_status AS "scanStatus", created_by_name AS "createdBy", created_at AS "createdAt" FROM repair_file WHERE order_id = $1 ORDER BY created_at DESC`),
    events: await q(`SELECT id, kind, from_status AS "from", to_status AS "to", note, created_by_name AS "createdBy", created_at AS "createdAt" FROM repair_event WHERE order_id = $1 ORDER BY created_at DESC, id`),
    visits: may("order.internal") ? await q(`SELECT s.id, s.number, s.status, a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.people FROM service_order s
        LEFT JOIN LATERAL (SELECT x.starts_at, x.ends_at, (SELECT string_agg(u.display_name, ', ' ORDER BY lower(u.display_name)) FROM appointment_technician t JOIN app_user u ON u.id = t.user_id WHERE t.appointment_id = x.id) AS people
          FROM appointment x WHERE x.order_id = s.id AND x.status <> 'cancelled' ORDER BY x.status = 'planned' DESC, x.starts_at DESC LIMIT 1) a ON true
        WHERE s.repair_id = $1 AND s.status <> 'cancelled' ORDER BY s.created_at DESC`) : [],
    exchange: (await q(`SELECT e.old_ci_id AS "oldCiId", e.new_ci_id AS "newCiId", i.name AS "newCiName", e.old_serial AS "oldSerial", e.new_serial AS "newSerial", e.reason, e.consent_by AS "consentBy", e.data_migrated AS "dataMigrated", e.contracts_moved AS "contractsMoved", e.created_at AS "createdAt" FROM repair_exchange e JOIN configuration_item i ON i.id = e.new_ci_id WHERE e.order_id = $1`))[0] ?? null,
    handover: (await q(`SELECT way, name, handed_over_at AS "handedOverAt", accessories, tracking_number AS "trackingNumber", note, signature IS NOT NULL AS signed FROM repair_handover WHERE order_id = $1`))[0] ?? null,
    billables: may("invoice.internal") || may("sales.read") ? await q(`SELECT b.id, b.name, b.quantity::text, b.unit, b.net_amount::text AS net, b.status, b.block_reason AS "blockReason"${may("invoice.internal") ? ', v.id AS "invoiceId", v.number AS "invoiceNumber"' : ""}
        FROM billable_item b LEFT JOIN LATERAL (SELECT h.id, h.number FROM invoice_item i JOIN invoice h ON h.id = i.invoice_id WHERE i.billable_item_id = b.id AND h.corrects_id IS NULL ORDER BY h.created_at DESC LIMIT 1) v ON true
       WHERE (b.reference_type = 'repair' AND b.reference_id = $1) OR (b.source_type = 'time_entry' AND b.source_id IN (SELECT time_entry_id FROM repair_labor WHERE order_id = $1)) ORDER BY b.created_at, b.id`) : undefined,
    history: await q(`SELECT o.id, o.number, o.status, o.outcome, o.symptom, o.created_at AS "createdAt" FROM repair_order o JOIN repair_order x ON x.id = $1 AND (x.ci_id = o.ci_id OR (length(x.serial_number) > 3 AND o.serial_number <> '' AND upper(regexp_replace(x.serial_number, '\\s', '', 'g')) = upper(regexp_replace(o.serial_number, '\\s', '', 'g')))) WHERE o.id <> x.id ORDER BY o.created_at DESC LIMIT 20`),
    ...await reworkState(c, o), pickupRemindedAt: o.pickup_reminded_at, pickupReminders: o.pickup_reminders,
    remoteSignature: !(await isConsumer(c, o.partner_id)),
    signer: (await q(`SELECT coalesce(trim(k.first_name || ' ' || k.last_name), '') AS name, coalesce(nullif(k.email, ''), b.email) AS email FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN contact k ON k.id = o.contact_id WHERE o.id = $1`))[0],
    papers: await q(`SELECT DISTINCT ON (kind) kind, number, revision, created_at AS "createdAt" FROM repair_paper WHERE order_id = $1 AND kind IN ('intake', 'report') ORDER BY kind, revision DESC`),
  };
}

const object = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
const checkBody = { phase: { type: "string", enum: ["diagnosis", "quality"] }, title: { type: "string", minLength: 1, maxLength: 300 }, required: { type: "boolean" }, unit: line(20), minValue: { type: ["string", "null"], maxLength: 20 }, maxValue: { type: ["string", "null"], maxLength: 20 } } as const;
interface CheckInput { phase?: string; title: string; required?: boolean; unit?: string; minValue?: string | null; maxValue?: string | null }

/** Eingaben der Befehle; Weboberfläche und App (mobile/operations.ts) prüfen gegen dieselben. */
export const REPAIR_BODIES = {
  create: object({ partnerId: uuid, customer: CUSTOMER_BODY, device: DEVICE_BODY, openTicket: OPEN_TICKET, receive: { type: "boolean" }, ...properties }, ["deviceName"]),
  update: { ...object(properties), minProperties: 1 },
  status: object({ status: { type: "string", enum: REPAIR_STATUSES }, outcome: { type: "string", enum: REPAIR_OUTCOMES }, note: noteSchema }, ["status"]),
  checks: object({ templateId: uuid, phase: checkBody.phase, items: { type: "array", minItems: 1, maxItems: 100, items: object(checkBody, ["title"]) } }),
  check: object({ result: { type: "string", enum: ["open", "passed", "failed", "not_applicable"] }, measured: { type: ["string", "null"], maxLength: 20 }, note: noteSchema }),
  labor: object({ kind: { type: "string", enum: ["diagnosis", "repair", "quality"] }, description: noteSchema, workOn: nullableDay, minutes: { type: "integer", minimum: 1, maximum: 1440 }, userId: uuid, timeEntryId: uuid, hourlyRate: { type: "string", maxLength: 20 } }),
};

export type TakeIn = RepairInput & { partnerId?: string; customer?: NewCustomer; device?: NewDevice; openTicket?: OpenTicket; receive?: boolean };
/** Annahme in einem Zug: Laufkundschaft, Geräteakte, Ticket und Reparatur entstehen gemeinsam oder gar nicht. */
export async function takeIn(odata: ODataService, c: Client, p: Principal, { receive, customer, device, openTicket: withTicket, partnerId, ...b }: TakeIn) {
  if (!partnerId === !customer) throw invalid("partnerId", "REQUIRED");
  const row = { ...b, partnerId: partnerId ?? "" };
  if (customer) {
    if (b.ciId || b.taskId || b.contractId || b.siteId || b.contactId) throw invalid("customer");
    Object.assign(row, await createWalkIn(odata, c, p, customer));
  }
  const place = { partnerId: row.partnerId, siteId: (row.siteId as string) ?? null, contactId: (row.contactId as string) ?? null }, name = String(row.deviceName ?? "").trim();
  if (!name && !row.ciId) throw invalid("deviceName", "REQUIRED");
  if (device && !row.ciId) row.ciId = await registerDevice(odata, c, p, { ...place, name, manufacturer: String(row.manufacturer ?? ""), model: String(row.model ?? ""), serial: String(row.serialNumber ?? "") }, device);
  if (!row.taskId && await wantsTicket(c, p, row.partnerId, withTicket)) row.taskId = await openTicket(odata, c, p, { ...place, name, symptom: String(row.symptom ?? "") });
  const made = { ...await createRepair(c, p, row), partnerId: row.partnerId, ciId: row.ciId ?? null, taskId: row.taskId ?? null };
  return receive ? { ...made, version: await receiveRepair(c, p, made.id) } : made;
}
export async function updateRepair(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: RepairInput): Promise<{ version: number }> {
  const o = await lockRepair(c, id, ifMatch), keys = Object.keys(b) as Field[];
  const after = Object.fromEntries((["billing", "flatPrice", "contractId", "billingReason"] as Field[]).map((k) => [k, k in b ? b[k] : (o as unknown as Record<string, unknown>)[FIELDS[k][0]]])) as RepairInput;
  if ("deviceName" in b && !String(b.deviceName).trim()) throw invalid("deviceName", "REQUIRED");
  checkTerms(after); await checkAssignee(c, b.assigneeId as string | null);
  if (b.ciId && b.ciId !== o.ci_id) await checkDevice(c, b.ciId as string, o.id);
  // Das Gerät steht mit der Annahme fest: Beleg und Gerätestatus beziehen sich darauf
  if ("ciId" in b && b.ciId !== o.ci_id && o.status !== "registered") throw new AppError(409, "STATE_INVALID");
  const { rows } = await c.query(`UPDATE repair_order SET ${keys.map((k, i) => `${FIELDS[k][0]} = $${i + 2}`).join(", ")} WHERE id = $1 RETURNING version`, [o.id, ...keys.map((k) => b[k])]);
  if (b.taskId) await linkDocuments(c, p, { type: "ticket", id: b.taskId as string }, { type: "repair", id: o.id });
  if (b.taskId || b.ciId) await linkDevice(c, p, o.id);
  // Eine laufende Reparatur bringt ihren Stand gleich mit ans Ticket; eine beendete löst es nicht nachträglich
  if (b.taskId && b.taskId !== o.task_id && !["handed_over", "closed", "cancelled"].includes(o.status)) await followWork(c, p, b.taskId as string, { kind: "repair", id: o.id }, null);
  const accepted = b.budgetLimit && b.budgetLimit !== o.budget_limit ? await acceptOpenEstimate(c, p, o.id) : null;
  return accepted === null ? rows[0] : { version: accepted };
}
/** Macht aus den Angaben einer Reparatur ohne Geräteakte nachträglich eine Akte und verbindet beide. */
async function recordDevice(odata: ODataService, c: Client, p: Principal, id: string, ifMatch: string | undefined, b: NewDevice) {
  const o = await lockRepair(c, id, ifMatch);
  requireOpen(o);
  if (o.ci_id) throw new AppError(409, "STATE_INVALID");
  const ciId = await registerDevice(odata, c, p, { partnerId: o.partner_id, siteId: o.site_id, contactId: o.contact_id, name: o.device_name, manufacturer: o.manufacturer, model: o.model, serial: o.serial_number }, b);
  await checkDevice(c, ciId, o.id);
  // Liegt das Gerät schon in der Werkstatt, gilt das auch für die Akte
  const { rows } = await c.query("UPDATE repair_order SET ci_id = $2, ci_status_before = CASE WHEN status = 'registered' THEN '' ELSE (SELECT status FROM configuration_item WHERE id = $2) END WHERE id = $1 RETURNING version", [o.id, ciId]);
  if (o.status !== "registered") await deviceStatus(c, { ...o, ci_id: ciId }, "in_repair");
  await linkDevice(c, p, o.id);
  return { ciId, version: rows[0].version as number };
}
export async function setRepairStatus(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: RepairChange) {
  const o = await lockRepair(c, id, ifMatch);
  const version = await changeStatus(c, p, o, b);
  if (b.status === "received") await savePaper(c, p, "intake", o.id, { orderId: o.id }, await intakePaper(c, p, o.id));
  return { version, status: b.status };
}
interface ChecksInput { templateId?: string; phase?: string; items?: CheckInput[] }
export async function addChecks(c: Client, p: Principal, id: string, b: ChecksInput): Promise<{ version: number }> {
  const o = await lockRepair(c, id, null);
  requireOpen(o);
  let items = b.items ?? [];
  if (b.templateId) {
    const t = (await c.query("SELECT items FROM checklist_template WHERE id = $1 AND active", [b.templateId])).rows[0];
    if (!t) throw invalid("templateId", "REFERENCE_INVALID");
    items = [...items, ...(t.items as string).split("\n").map((x) => x.trim()).filter(Boolean).map((x) => ({ title: x.replace(/^!\s*/, ""), required: x.startsWith("!") }))];
  }
  if (!items.length) throw invalid("items", "REQUIRED");
  const at = (await c.query("SELECT coalesce(max(position), 0)::int AS n FROM repair_check WHERE order_id = $1", [o.id])).rows[0].n as number;
  for (const [i, x] of items.entries()) {
    for (const k of ["minValue", "maxValue"] as const) if (x[k] && !isMeasurement(x[k])) throw invalid(`items/${i}/${k}`);
    await c.query("INSERT INTO repair_check (tenant_id, order_id, phase, position, title, required, unit, min_value, max_value) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [p.tenantId, o.id, x.phase ?? b.phase ?? (o.status === "quality" ? "quality" : "diagnosis"), at + i + 1, x.title.trim(), x.required ?? true, x.unit?.trim() ?? "", x.minValue || null, x.maxValue || null]);
  }
  return { version: await touch(c, o.id) };
}
interface CheckRecord { result?: CheckResult; measured?: string | null; note?: string }
export async function recordCheck(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: CheckRecord): Promise<{ version: number; result: string; orderVersion: number }> {
  if (b.measured && !isMeasurement(b.measured)) throw invalid("measured");
  const x = (await c.query("SELECT id, order_id, version, min_value::text AS min, max_value::text AS max, measured::text, result, note FROM repair_check WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!x) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, x.version);
  const value = b.measured === undefined ? (x.measured as string | null) : b.measured || null;
  let result = b.result ?? (x.result as CheckResult);
  const within = value === null || result === "not_applicable" ? null : withinLimits(value, x.min, x.max);
  if (within !== null) result = within ? "passed" : "failed";
  else if ((x.min !== null || x.max !== null) && result === "passed") throw invalid("measured", "REQUIRED");
  if (result === "not_applicable" && !(b.note ?? x.note).trim()) throw invalid("note", "REASON_REQUIRED");
  const { rows } = await c.query("UPDATE repair_check SET result = $2, measured = $3, note = $4, done_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END, done_by_name = CASE WHEN $2 = 'open' THEN '' ELSE $5 END WHERE id = $1 RETURNING version, result",
    [x.id, result, value, b.note?.trim() ?? x.note, await actorName(c, p)]);
  return { ...rows[0], orderVersion: await touch(c, x.order_id) };
}
interface LaborInput { kind?: string; description?: string; workOn?: string | null; minutes?: number; userId?: string; timeEntryId?: string; hourlyRate?: string }
export async function addLabor(c: Client, p: Principal, id: string, b: LaborInput): Promise<{ id: string; version: number; time?: { planned: number; booked: number; excess: number } }> {
  const o = await lockRepair(c, id, null);
  requireOpen(o);
  let row = { userId: b.userId ?? p.userId, day: b.workOn ?? (await today(c)), minutes: b.minutes ?? 0, description: b.description ?? "" };
  if (b.timeEntryId) {
    const t = (await c.query("SELECT user_id, day::text AS day, round((work_seconds + travel_seconds) / 60.0)::int AS minutes, description, status FROM time_entry WHERE id = $1 AND partner_id = $2", [b.timeEntryId, o.partner_id])).rows[0];
    if (!t) throw invalid("timeEntryId", "REFERENCE_INVALID");
    if (t.status !== "released") throw new AppError(409, "STATE_INVALID");
    row = { userId: t.user_id, day: t.day, minutes: Math.min(Math.max(t.minutes, 1), 1440), description: b.description || t.description };
  } else if (!b.minutes) throw invalid("minutes", "REQUIRED");
  else if (row.day > (await today(c))) throw invalid("workOn");
  await checkAssignee(c, row.userId);
  const { rate, cost } = await laborRate(c, o, row.userId, row.day);
  if (b.hourlyRate !== undefined) { if (!p.permissions.has("sales.write")) throw new AppError(403, "FORBIDDEN"); if (!isPrice(b.hourlyRate)) throw invalid("hourlyRate"); }
  const { rows } = await c.query("INSERT INTO repair_labor (tenant_id, partner_id, order_id, user_id, kind, description, work_on, minutes, hourly_rate, cost_rate, time_entry_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
    [p.tenantId, o.partner_id, o.id, row.userId, b.kind ?? (o.status === "diagnosis" ? "diagnosis" : "repair"), row.description.trim(), row.day, row.minutes, b.hourlyRate ?? rate, cost, b.timeEntryId ?? null]);
  // Wer bucht, erfährt sofort, wenn der angenommene Voranschlag weniger Zeit vorsieht
  const work = await agreedWork(c, o);
  return { id: rows[0].id, version: await touch(c, o.id), ...(work?.planned != null ? { time: { planned: work.planned, booked: work.booked, excess: work.excess } } : {}) };
}

export async function repairOrderRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  const read = { permission: "repair.read" }, write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });

  app.post("/api/v1/repairs", {
    config: write, schema: meta("Reparatur anlegen: aus Ticket, Gerät oder am Tresen. `receive` nimmt das Gerät sofort an und erzeugt den Annahmebeleg. Kennwörter im Freitext werden abgelehnt (SECRET_IN_TEXT)", { body: REPAIR_BODIES.create }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => takeIn(odata, c, p, req.body as TakeIn)));
  });
  app.post("/api/v1/repairs/:id/device", { config: write, schema: meta("Geräteakte aus den Angaben der Reparatur anlegen oder über die Seriennummer verbinden; verlangt If-Match", { params: idParams, body: DEVICE_BODY }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => recordDevice(odata, c, p, idOf(req), req.headers["if-match"], req.body as NewDevice)));
  });
  app.get("/api/v1/repairs/find", {
    config: read, schema: meta("Reparatur zu einem gescannten Etikett, einer Auftrags-, Ticket- oder Seriennummer finden; offene zuerst", { querystring: object({ code: { type: "string", minLength: 1, maxLength: 300 } }, ["code"]) }),
  }, async (req) => {
    const raw = (req.query as { code: string }).code.trim(), own = /workshop.repairs.([0-9a-f]{8}(?:.[0-9a-f]{4}){3}.[0-9a-f]{12})$/i.exec(raw)?.[1]?.replace(/[^0-9a-f]/gi, "-") ?? null;
    // Scanner melden sich als Tastatur; steht einer auf US-Belegung, wird aus dem Bindestrich ein ß
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT o.id, o.number, o.device_name AS "deviceName" FROM repair_order o LEFT JOIN task t ON t.id = o.task_id
       WHERE o.id = $1::uuid OR upper(o.number) = $2 OR upper(t.number) = $2 OR (o.serial_number <> '' AND upper(o.serial_number) = $2)
       ORDER BY (o.status IN ('handed_over', 'closed', 'cancelled')), o.created_at DESC LIMIT 20`, [own, raw.replaceAll("ß", "-").toUpperCase()]));
    return { value: rows };
  });
  app.get("/api/v1/repairs/:id", { config: read, schema: meta("Reparatur mit Prüfungen, Teilen, Voranschlägen, RMA, Verlauf und offenen Punkten", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const body = await db.asPrincipal(p, async (c) => detail(c, p, await loadRepair(c, idOf(req))));
    return reply.header("etag", `W/"${body.version}"`).send(body);
  });
  app.patch("/api/v1/repairs/:id", { config: write, schema: meta("Angaben ändern; deckt ein neuer Freigabebetrag den offenen Voranschlag, gilt dieser als angenommen. Verlangt If-Match", { params: idParams, body: REPAIR_BODIES.update }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => updateRepair(c, p, idOf(req), req.headers["if-match"], req.body as RepairInput));
  });
  app.post("/api/v1/repairs/:id/status", {
    config: write, schema: meta("Status ändern; der Server prüft Pflichtangaben, Freigaben und offene Punkte. Verlangt If-Match", { params: idParams, body: REPAIR_BODIES.status }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => setRepairStatus(c, p, idOf(req), req.headers["if-match"], req.body as RepairChange));
  });
  for (const [kind, build] of [["intake", intakePaper], ["report", reportPaper]] as const)
    app.get(`/api/v1/repairs/:id/${kind}.pdf`, { config: read, schema: meta(kind === "intake" ? "Annahmebeleg, vor der Annahme als Entwurf" : "Reparaturbericht, bis zur Übergabe als Entwurf", { params: idParams }) }, async (req, reply) => {
      const p = requirePrincipal(req);
      const file = await db.asPrincipal(p, async (c) => {
        const o = await loadRepair(c, idOf(req)), stored = await readPaper(c, kind, o.id);
        return stored ?? { number: `${o.number}-Entwurf`, file: await renderPaper({ ...(await build(c, p, o.id)), draft: true }) };
      });
      return sendPdf(reply, file.number, file.file);
    });

  // ── Prüfungen ──
  app.post("/api/v1/repairs/:id/checks", {
    config: write, schema: meta("Prüfschritte ergänzen, einzeln oder aus einer Checklistenvorlage", { params: idParams, body: REPAIR_BODIES.checks }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => addChecks(c, p, idOf(req), req.body as ChecksInput)));
  });
  app.get("/api/v1/repair-checks/:id", { config: read, schema: meta("Einzelner Prüfschritt mit Änderungsstand", { params: idParams }) }, async (req, reply) => {
    const [x] = await db.asPrincipal(requirePrincipal(req), async (c) => (await c.query("SELECT id, version, result, measured::text, note FROM repair_check WHERE id = $1", [idOf(req)])).rows);
    if (!x) throw new AppError(404, "NOT_FOUND");
    return reply.header("etag", `W/"${x.version}"`).send(x);
  });
  app.patch("/api/v1/repair-checks/:id", {
    config: write, schema: meta("Ergebnis und Messwert erfassen; ein Messwert mit Grenzen entscheidet selbst über bestanden oder nicht. Verlangt If-Match", { params: idParams, body: REPAIR_BODIES.check }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => recordCheck(c, p, idOf(req), req.headers["if-match"], req.body as CheckRecord));
  });

  // ── Zeiten und sonstige Kosten ──
  app.post("/api/v1/repairs/:id/labor", {
    config: write, schema: meta("Arbeitszeit erfassen. Mit timeEntryId wird eine freigegebene Buchung der Zeiterfassung zugeordnet; sie ist dort abgerechnet und wird hier nicht erneut berechnet", { params: idParams, body: REPAIR_BODIES.labor }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => addLabor(c, p, idOf(req), req.body as LaborInput)));
  });
  app.post("/api/v1/repairs/:id/charges", {
    config: write, schema: meta("Versand, Fremdleistung oder sonstige Kosten ergänzen", { params: idParams, body: object({ kind: { type: "string", enum: REPAIR_CHARGE_KINDS }, name: { type: "string", minLength: 1, maxLength: 200 }, amount: amountSchema, costAmount: nullableAmount, supplierId: nullableUuid, chargeOn: nullableDay }, ["kind", "name", "amount"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { kind: string; name: string; amount: string; costAmount?: string | null; supplierId?: string | null; chargeOn?: string | null };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      const { rows } = await c.query("INSERT INTO repair_charge (tenant_id, order_id, kind, name, amount, cost_amount, supplier_id, charge_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [p.tenantId, o.id, b.kind, b.name.trim(), b.amount, b.costAmount || null, b.supplierId ?? null, b.chargeOn ?? (await today(c))]);
      return { id: rows[0].id, version: await touch(c, o.id) };
    }));
  });
  for (const [path, table] of [["repair-checks", "repair_check"], ["repair-labor", "repair_labor"], ["repair-charges", "repair_charge"]] as const)
    app.delete(`/api/v1/${path}/:id`, { config: write, schema: meta("Eintrag vor dem Abschluss entfernen; verlangt If-Match", { params: idParams }) }, async (req, reply) => {
      await db.asPrincipal(requirePrincipal(req), async (c) => {
        const x = (await c.query(`SELECT order_id, version FROM ${table} WHERE id = $1 FOR UPDATE`, [idOf(req)])).rows[0];
        if (!x) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], x.version);
        await c.query(`DELETE FROM ${table} WHERE id = $1`, [idOf(req)]);
        await touch(c, x.order_id);
      });
      return reply.code(204).send();
    });
  // Auswahl für die Zuordnung: freigegebene, noch nicht verwendete Zeiten desselben Kunden
  app.get("/api/v1/repairs/:id/time-entries", { config: write, schema: meta("Freigegebene Zeiten des Kunden, die noch keiner Reparatur zugeordnet sind", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const o = await loadRepair(c, idOf(req));
    return { value: (await c.query(
      `SELECT t.id, t.day::text AS day, u.display_name AS "userName", round((t.work_seconds + t.travel_seconds) / 60.0)::int AS minutes, t.description, coalesce(s.number, k.number) AS reference FROM time_entry t JOIN app_user u ON u.id = t.user_id LEFT JOIN service_order s ON s.id = t.order_id LEFT JOIN task k ON k.id = t.task_id
       WHERE t.partner_id = $1 AND t.status = 'released' AND t.day >= $2::date - 60 AND NOT EXISTS (SELECT 1 FROM repair_labor l WHERE l.time_entry_id = t.id) ORDER BY t.day DESC LIMIT 100`, [o.partner_id, o.created_at])).rows };
  }));
}
