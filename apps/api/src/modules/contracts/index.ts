import type { FastifyInstance } from "fastify";
import {
  addDays, addMonths, BILLING_ALIGNMENTS, BILLING_TIMINGS, compare, consumerHints, contractTerm, daysBetween, divide, isDue, isZero, monthlyValue, multiply, negate, periodsUntil, PRICE_MODELS, PRORATIONS, subtract, sumOf, TAX_CLASSES,
  type ContractStatus, type Issue,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { enqueue } from "../communication/jobs.ts";
import { addBillable, linkDocuments } from "../erp.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { loadProduct, priceFor } from "../sales/pricing.ts";
import { creditAccount, lockAccount, postEntry, reservedFor, reverseEntry } from "./accounts.ts";
import { analyticsRoutes, marginRows, plannedCosts, withMargin } from "./analytics.ts";
import { cancelBillables, createRun, planContracts, withdrawLine } from "./billing.ts";
import { costRoutes } from "./costs.ts";
import { portalRoutes } from "./portal.ts";
import { coverageFor, reverseSettlement, settleOrderPosition, settleTimeEntry } from "./settle.ts";
import { isTopUpEntry, loadTopUps, topUpRoutes } from "./topup.ts";
import { dateDe, internalPrincipal, loadItems, loadPauses, lockContract, moneyDe, recordVersion, refreshContract, termRule, todayOf, userName, versionOn, type ContractRow, type ItemRow } from "./store.ts";

const amount = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" } as const;
const signed = { type: "string", pattern: "^-?\\d{1,10}(\\.\\d{1,2})?$" } as const;
const quantity = { type: "string", pattern: "^\\d{1,9}(\\.\\d{1,3})?$" } as const;
const price = { type: "string", pattern: "^\\d{1,9}(\\.\\d{1,4})?$" } as const;
const percent = { type: "string", pattern: "^\\d{1,4}(\\.\\d{1,2})?$" } as const;
const reason = { type: "string", minLength: 1, maxLength: 1000 } as const;
const optionalId = { type: ["string", "null"], format: "uuid" } as const, optionalDay = { type: ["string", "null"], format: "date" } as const;
const object = (properties: object, ...required: string[]) => ({ type: "object", additionalProperties: false, properties, ...(required.length ? { required } : {}) });

const PRICE = { quantity, unitPrice: price, discountPercent: percent, minQuantity: quantity };
const ITEM = {
  name: { type: "string", minLength: 1, maxLength: 200 }, description: { type: "string", maxLength: 4000 }, productId: optionalId, costCenterId: optionalId, unit: { type: "string", minLength: 1, maxLength: 20 }, unitCode: { type: "string", pattern: "^[A-Z0-9]{2,3}$" },
  taxClass: { type: "string", enum: TAX_CLASSES }, validFrom: day, validTo: optionalDay, intervalMonths: { type: "integer", minimum: 1, maximum: 60 }, timing: { type: "string", enum: BILLING_TIMINGS }, alignment: { type: "string", enum: BILLING_ALIGNMENTS },
  proration: { type: "string", enum: PRORATIONS, description: "Regel für angebrochene Perioden, immer ausdrücklich" }, priceModel: { type: "string", enum: PRICE_MODELS }, markupPercent: percent, settlement: { type: "string", enum: ["invoice", "account"] },
  accountId: optionalId, supplierId: optionalId, plannedCost: { type: ["string", "null"], pattern: "^\\d{1,10}(\\.\\d{1,2})?$" }, ...PRICE,
};
export interface ItemInput {
  name?: string; description?: string; productId?: string | null; costCenterId?: string | null; unit?: string; unitCode?: string; taxClass?: "standard" | "reduced" | "exempt"; validFrom?: string; validTo?: string | null; intervalMonths?: number;
  timing?: string; alignment?: string; proration: string; priceModel?: string; markupPercent?: string; settlement?: string; accountId?: string | null; supplierId?: string | null; plannedCost?: string | null;
  quantity?: string; unitPrice?: string; discountPercent?: string; minQuantity?: string; reason?: string;
}
const OPEN: ContractStatus[] = ["draft", "active", "paused", "terminated"];
const assertOpen = (k: ContractRow) => { if (!OPEN.includes(k.status)) throw new AppError(409, "CONTRACT_CLOSED"); };
const assertLive = (k: ContractRow) => { if (k.status === "draft") throw new AppError(409, "TRANSITION_INVALID"); assertOpen(k); };

async function itemValues(c: Client, p: Principal, k: ContractRow, x: ItemInput) {
  const product = x.productId ? (await c.query("SELECT name, unit, unit_code, tax_class, sales_price FROM product WHERE id = $1", [x.productId])).rows[0] : null;
  if (x.productId && !product) throw new AppError(409, "REFERENCE_INVALID");
  const costPlus = x.priceModel === "cost_plus";
  const settlement = x.settlement ?? "invoice";
  const issues: Issue[] = [];
  if (!(x.name ?? product?.name)?.trim()) issues.push({ field: "name", code: "REQUIRED" });
  if (!costPlus && x.unitPrice === undefined && !product) issues.push({ field: "unitPrice", code: "REQUIRED" });
  if (settlement === "account") {
    const a = (await c.query("SELECT unit FROM contract_account WHERE id = $1 AND contract_id = $2", [x.accountId ?? null, k.id])).rows[0];
    if (!a) issues.push({ field: "accountId", code: "REQUIRED" });
    else if (a.unit !== "money") issues.push({ field: "accountId", code: "ACCOUNT_UNIT" });
  }
  const validFrom = x.validFrom ?? k.start_date;
  if (validFrom < k.start_date) issues.push({ field: "validFrom", code: "INVALID_VALUE" });
  if (x.validTo && x.validTo < validFrom) issues.push({ field: "validTo", code: "INVALID_VALUE" });
  if (x.discountPercent && compare(x.discountPercent, "100") > 0) issues.push({ field: "discountPercent", code: "INVALID_VALUE" });
  if ((x.plannedCost ?? null) !== null && !p.permissions.has("contract.internal")) issues.push({ field: "plannedCost", code: "INVALID_VALUE" });
  assertValid(issues);
  return {
    item: {
      product_id: x.productId ?? null, cost_center_id: x.costCenterId ?? null, name: (x.name ?? product.name).trim(), description: x.description ?? "", unit: x.unit ?? product?.unit ?? "Stück", unit_code: x.unitCode ?? product?.unit_code ?? "C62",
      tax_class: x.taxClass ?? product?.tax_class ?? "standard", valid_from: validFrom, valid_to: x.validTo ?? null, interval_months: x.intervalMonths ?? 1, timing: costPlus ? "arrears" : x.timing ?? "advance", alignment: x.alignment ?? "calendar",
      proration: x.proration, price_model: x.priceModel ?? "agreed", markup_percent: x.markupPercent ?? "0", settlement, account_id: settlement === "account" ? x.accountId : null, supplier_id: x.supplierId ?? null, planned_cost: x.plannedCost ?? null,
    } as Record<string, unknown>,
    version: { quantity: costPlus ? "1" : x.quantity ?? "1", min: x.minQuantity ?? "0", price: costPlus ? "0" : x.unitPrice ?? product.sales_price, discount: x.discountPercent ?? "0" },
  };
}
const addVersion = (c: Client, p: Principal, k: ContractRow, itemId: string, from: string, v: { quantity: string; min: string; price: string; discount: string }, why: string) => c.query(
  "INSERT INTO contract_item_version (tenant_id, partner_id, contract_id, item_id, valid_from, quantity, min_quantity, unit_price, discount_percent, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
  [p.tenantId, k.partner_id, k.id, itemId, from, v.quantity, v.min, v.price, v.discount, why]);
async function findItem(c: Client, k: ContractRow, itemId: string): Promise<ItemRow> {
  const item = (await loadItems(c, k.id)).find((i) => i.id === itemId);
  if (!item) throw new AppError(404, "NOT_FOUND");
  return item;
}

/** Position im Entwurf oder als Add-on eines laufenden Vertrags. */
export async function addItem(c: Client, p: Principal, k: ContractRow, b: ItemInput): Promise<{ id: string }> {
  assertOpen(k);
  const { item, version } = await itemValues(c, p, k, b);
  const names = Object.keys(item);
  const { rows } = await c.query(
    `INSERT INTO contract_item (tenant_id, partner_id, contract_id, position, addon, ${names.join(", ")}) SELECT $1,$2,$3, coalesce(max(position), 0) + 1, $4, ${names.map((_, i) => `$${i + 5}`).join(", ")} FROM contract_item WHERE contract_id = $3 RETURNING id`,
    [p.tenantId, k.partner_id, k.id, k.status !== "draft", ...Object.values(item)]);
  await addVersion(c, p, k, rows[0].id, String(item.valid_from), version, b.reason?.trim() ?? "");
  if (k.status !== "draft") await recordVersion(c, p, k, "item_added", String(item.valid_from), String(item.name));
  return { id: rows[0].id };
}
export async function activateContract(c: Client, p: Principal, k: ContractRow, acknowledged: boolean) {
  if (k.status !== "draft") throw new AppError(409, "TRANSITION_INVALID");
  if (!(await loadItems(c, k.id)).length && !(await c.query("SELECT 1 FROM contract_account WHERE contract_id = $1", [k.id])).rowCount) throw new AppError(422, "CONTRACT_EMPTY");
  const hints = consumerHints(termRule(k));
  if (hints.length && !acknowledged) throw new AppError(422, "CONSUMER_REVIEW", { issues: hints.map((code) => ({ field: "acknowledgeConsumer", code })) });
  await c.query("UPDATE contract SET status = 'active', consumer_confirmed_by = $2 WHERE id = $1", [k.id, hints.length ? await userName(c, p) : ""]);
  await recordVersion(c, p, k, "activation", k.start_date, "");
}

export async function contractsPlugin(app: FastifyInstance, { db }: { db: Database }) {
  analyticsRoutes(app, db);
  costRoutes(app, db);
  topUpRoutes(app, db);
  portalRoutes(app, db);

  const read = { permission: "contract.read" }, write = { permission: "contract.write" }, billing = { permission: "billing.run" };
  const itemParams = { type: "object", required: ["id", "itemId"], properties: { id: uuid, itemId: uuid } } as const;
  const itemOf = (req: { params: unknown }) => (req.params as { itemId: string }).itemId;

  /** Befehl am Vertrag: sperren, Version prüfen, ändern, abgeleitete Werte erneuern. */
  const command = <T>(method: "POST" | "PUT" | "DELETE", url: string, summary: string, body: object | null, run: (c: Client, p: Principal, k: ContractRow, body: T, req: { params: unknown }, today: string) => Promise<unknown>) =>
    app.route({
      method, url: `/api/v1/contracts/${url}`, config: write,
      schema: { tags: ["contracts"], summary: `${summary}; verlangt If-Match des Vertrags`, params: url.includes(":itemId") ? itemParams : idParams, ...(body ? { body } : {}) },
      handler: async (req, reply) => {
        const p = internalPrincipal(req);
        const result = await db.asPrincipal(p, async (c) => {
          const k = await lockContract(c, idOf(req), req.headers["if-match"]), today = await todayOf(c, p);
          const out = await run(c, p, k, (req.body ?? {}) as T, req, today);
          await refreshContract(c, k.id, today, true);
          return out;
        });
        return result === undefined ? reply.code(204).send() : reply.code(201).send(result);
      },
    });

  command<{ acknowledgeConsumer?: boolean }>("POST", ":id/activate", "Entwurf aktivieren", object({ acknowledgeConsumer: { type: "boolean", description: "Hinweise für Verbraucherverträge geprüft" } }), async (c, p, k, b) => activateContract(c, p, k, !!b.acknowledgeConsumer));
  command("POST", ":id/discard", "Entwurf verwerfen", null, async (c, _p, k) => {
    if (k.status !== "draft") throw new AppError(409, "TRANSITION_INVALID");
    await c.query("UPDATE contract SET status = 'cancelled' WHERE id = $1", [k.id]);
  });

  // Artikel verlangen zusätzlich ihr eigenes Leserecht
  app.get("/api/v1/contracts/:id/products/:productId", {
    config: write, schema: { tags: ["contracts"], summary: "Artikel als Vorschlag für eine Position: Bezeichnung, Einheit, Steuerklasse und Preis des Kunden am Stichtag", params: { type: "object", required: ["id", "productId"], properties: { id: uuid, productId: uuid } }, querystring: object({ quantity, day }) },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { quantity?: string; day?: string };
    if (!p.permissions.has("product.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const k = await lockContract(c, idOf(req), null), x = await loadProduct(c, (req.params as { productId: string }).productId);
      const price = await priceFor(c, x, k.partner_id, q.quantity && !isZero(q.quantity) ? q.quantity : "1", q.day ?? await todayOf(c, p));
      return { id: x.id, number: x.number, name: x.name, description: x.description, unit: x.unit, unitCode: x.unit_code, taxClass: x.tax_class, unitPrice: price.unitPrice, discountPercent: price.discountPercent };
    });
  });
  command<ItemInput>("POST", ":id/items", "Position oder Add-on hinzufügen", object({ ...ITEM, reason }, "proration"), addItem);
  command<ItemInput>("PUT", ":id/items/:itemId", "Position im Entwurf ersetzen", object(ITEM, "proration"), async (c, p, k, b, req) => {
    if (k.status !== "draft") throw new AppError(409, "CONTRACT_ACTIVE");
    const old = await findItem(c, k, itemOf(req));
    const { item, version } = await itemValues(c, p, k, b);
    if (!p.permissions.has("contract.internal")) item.planned_cost = old.planned_cost;
    const names = Object.keys(item);
    await c.query(`UPDATE contract_item SET ${names.map((n, i) => `${n} = $${i + 2}`).join(", ")} WHERE id = $1`, [old.id, ...Object.values(item)]);
    await c.query("DELETE FROM contract_item_version WHERE item_id = $1", [old.id]);
    await addVersion(c, p, k, old.id, String(item.valid_from), version, "");
  });
  command("DELETE", ":id/items/:itemId", "Position im Entwurf löschen", null, async (c, _p, k, _b, req) => {
    if (k.status !== "draft") throw new AppError(409, "CONTRACT_ACTIVE");
    const old = await findItem(c, k, itemOf(req));
    await c.query("DELETE FROM contract_item_version WHERE item_id = $1", [old.id]);
    await c.query("DELETE FROM contract_item WHERE id = $1", [old.id]);
  });
  command<{ validFrom: string; reason: string; quantity?: string; unitPrice?: string; discountPercent?: string; minQuantity?: string }>(
    "POST", ":id/items/:itemId/change", "Menge oder Preis zum Stichtag ändern; rückwirkend ergibt der nächste Lauf eine Differenzzeile", object({ validFrom: day, reason, ...PRICE }, "validFrom", "reason"), async (c, p, k, b, req) => {
      assertOpen(k);
      const i = await findItem(c, k, itemOf(req));
      if (i.price_model !== "agreed") throw new AppError(409, "TRANSITION_INVALID");
      const issues: Issue[] = [];
      if (!b.reason.trim()) issues.push({ field: "reason", code: "REQUIRED" });
      if (b.validFrom < i.valid_from || (i.valid_to && b.validFrom > i.valid_to)) issues.push({ field: "validFrom", code: "INVALID_VALUE" });
      if (b.discountPercent && compare(b.discountPercent, "100") > 0) issues.push({ field: "discountPercent", code: "INVALID_VALUE" });
      assertValid(issues);
      const base = versionOn(i.versions, b.validFrom)!;
      const next = { quantity: b.quantity ?? base.quantity, min: b.minQuantity ?? base.minQuantity ?? "0", price: b.unitPrice ?? base.unitPrice, discount: b.discountPercent ?? base.discountPercent ?? "0" };
      await addVersion(c, p, k, i.id, b.validFrom, next, b.reason.trim());
      if (k.status !== "draft") await recordVersion(c, p, k, "item_changed", b.validFrom, `${i.name}: ${base.quantity} × ${base.unitPrice} → ${next.quantity} × ${next.price}`);
    });
  command<{ validTo: string; reason: string }>("POST", ":id/items/:itemId/end", "Position zum Stichtag beenden (letzter Tag)", object({ validTo: day, reason }, "validTo", "reason"), async (c, p, k, b, req) => {
    assertLive(k);
    const i = await findItem(c, k, itemOf(req));
    if (b.validTo < addDays(i.valid_from, -1)) throw validationError([{ field: "validTo", code: "INVALID_VALUE" }]);
    await c.query("UPDATE contract_item SET valid_to = $2 WHERE id = $1", [i.id, b.validTo]);
    await recordVersion(c, p, k, "item_ended", b.validTo, `${i.name}: ${b.reason.trim()}`);
  });
  command<{ plannedCost: string | null; supplierId: string | null }>("PUT", ":id/items/:itemId/planned-cost", "Geplante Fremdkosten und Lieferant pflegen", object({ plannedCost: ITEM.plannedCost, supplierId: optionalId }, "plannedCost", "supplierId"), async (c, p, k, b, req) => {
    if (!p.permissions.has("contract.internal")) throw new AppError(403, "FORBIDDEN");
    assertOpen(k);
    await c.query("UPDATE contract_item SET planned_cost = $2, supplier_id = $3 WHERE id = $1", [(await findItem(c, k, itemOf(req))).id, b.plannedCost, b.supplierId]);
  });

  command<{ from: string; to?: string | null; suspendBilling?: boolean; reason: string }>("POST", ":id/pause", "Vertrag pausieren", object({ from: day, to: optionalDay, suspendBilling: { type: "boolean" }, reason }, "from", "reason"), async (c, p, k, b) => {
    assertLive(k);
    assertValid([...(b.from < k.start_date ? [{ field: "from", code: "INVALID_VALUE" }] : []), ...(b.to && b.to < b.from ? [{ field: "to", code: "INVALID_VALUE" }] : []), ...(b.reason.trim() ? [] : [{ field: "reason", code: "REQUIRED" }])]);
    await c.query("INSERT INTO contract_pause (tenant_id, partner_id, contract_id, first_day, last_day, suspend_billing, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, k.partner_id, k.id, b.from, b.to ?? null, b.suspendBilling ?? true, b.reason.trim()]);
    await recordVersion(c, p, k, "paused", b.from, b.reason.trim());
  });
  command<{ lastDay: string }>("POST", ":id/resume", "Laufende Pause beenden (letzter Tag der Pause)", object({ lastDay: day }, "lastDay"), async (c, p, k, b) => {
    const open = (await loadPauses(c, k.id)).filter((x) => !x.to || x.to >= b.lastDay).at(0);
    if (!open) throw new AppError(409, "TRANSITION_INVALID");
    if (b.lastDay < open.from) throw validationError([{ field: "lastDay", code: "INVALID_VALUE" }]);
    await c.query("UPDATE contract_pause SET last_day = $2 WHERE id = $1", [open.id, b.lastDay]);
    await recordVersion(c, p, k, "resumed", addDays(b.lastDay, 1), "");
  });

  command<{ receivedOn: string; endsOn?: string; by: "customer" | "provider"; reason: string; extraordinary?: boolean }>(
    "POST", ":id/terminate", "Kündigung erfassen; ohne Enddatum zum nächstmöglichen Termin", object({ receivedOn: day, endsOn: day, by: { type: "string", enum: ["customer", "provider"] }, reason, extraordinary: { type: "boolean", description: "vor dem nächstmöglichen Ende, z. B. aus wichtigem Grund oder einvernehmlich" } }, "receivedOn", "by", "reason"),
    async (c, p, k, b) => {
      assertLive(k);
      if (k.terminated_on) throw new AppError(409, "TRANSITION_INVALID");
      const possible = contractTerm(termRule(k), b.receivedOn).earliestEnd, end = b.endsOn ?? possible;
      const issues: Issue[] = [];
      if (!b.reason.trim()) issues.push({ field: "reason", code: "REQUIRED" });
      if (end < k.start_date) issues.push({ field: "endsOn", code: "INVALID_VALUE" });
      else if (end < possible && !b.extraordinary) issues.push({ field: "endsOn", code: "NOTICE_PERIOD" });
      assertValid(issues);
      await c.query("UPDATE contract SET terminated_on = $2, termination_end = $3, terminated_by = $4, termination_reason = $5 WHERE id = $1", [k.id, b.receivedOn, end, b.by, b.reason.trim()]);
      await recordVersion(c, p, k, "terminated", end, `${dateDe(b.receivedOn)}: ${b.reason.trim()}`);
    });
  command<{ reason: string }>("POST", ":id/withdraw-termination", "Kündigung zurücknehmen", object({ reason }, "reason"), async (c, p, k, b, _req, today) => {
    if (!k.terminated_on) throw new AppError(409, "TRANSITION_INVALID");
    await c.query("UPDATE contract SET terminated_on = NULL, termination_end = NULL, terminated_by = NULL, termination_reason = '' WHERE id = $1", [k.id]);
    await recordVersion(c, p, k, "termination_withdrawn", today, b.reason.trim());
  });

  // ── Vertragsübersicht ──
  app.get("/api/v1/contracts/:id/overview", { config: read, schema: { tags: ["contracts"], summary: "Vertrag mit Laufzeit, Positionen, Konten, Periodenkalender, Leistungen und Geschichte; Kosten nur mit contract.internal", params: idParams } }, async (req) => {
    const p = internalPrincipal(req), internal = p.permissions.has("contract.internal");
    return db.asPrincipal(p, async (c) => {
      const today = await todayOf(c, p);
      const k = await lockContract(c, idOf(req), null) as ContractRow & Record<string, unknown>;
      const [items, pauses] = [await loadItems(c, k.id), await loadPauses(c, k.id)];
      const products = new Map((await c.query("SELECT id, number, name FROM product WHERE id = ANY($1)", [items.map((i) => i.product_id).filter(Boolean)])).rows.map((x) => [x.id as string | null, x as { number: string; name: string }]));
      const accounts = (await c.query(
        `SELECT a.id, a.name, a.unit, a.valid_from::text AS "validFrom", a.valid_to::text AS "validTo", a.planned_amount AS "plannedAmount", a.grant_amount AS "grantAmount", a.grant_interval_months AS "grantIntervalMonths", a.overdraft_rule AS "overdraftRule",
                a.overdraft_limit AS "overdraftLimit", a.overage_price AS "overagePrice", a.rollover_rule AS "rolloverRule", a.rollover_limit AS "rolloverLimit", a.rollover_clause AS "rolloverClause", a.low_balance AS "lowBalance", a.active, a.version,
                coalesce(sum(e.amount), 0)::numeric(14,2) AS balance, coalesce(sum(e.reserved), 0)::numeric(14,2) AS reserved, coalesce(sum(e.amount) FILTER (WHERE e.type IN ('payment', 'opening') OR (e.type = 'reversal' AND o.type IN ('payment', 'opening')) OR e.rule = 'payment_returned'), 0)::numeric(14,2) AS paid,
                coalesce(-sum(e.amount) FILTER (WHERE 'consumption' IN (e.type, o.type)), 0)::numeric(14,2) AS consumed
         FROM contract_account a LEFT JOIN contract_entry e ON e.account_id = a.id LEFT JOIN contract_entry o ON o.id = e.origin_id WHERE a.contract_id = $1 GROUP BY a.id ORDER BY a.valid_from, lower(a.name)`, [k.id])).rows
        .map((a) => ({ ...a, free: subtract(a.balance, a.reserved), outstanding: a.plannedAmount ? subtract(a.plannedAmount, a.paid) : null }));
      const term = contractTerm(termRule(k), today);
      const lines = (await c.query(
        `SELECT l.id, l.item_id AS "itemId", l.kind, l.period_key::text AS "periodKey", l.revision, l.section_from::text AS "from", l.section_to::text AS "to", l.name, l.description, l.amount, l.excess_amount AS "excessAmount", l.settlement, l.withdrawn_at AS "withdrawnAt",
                r.id AS "runId", r.number AS "runNumber", billable_state(b.id) AS "billableStatus", l.updated_at AS "bookedAt"
         FROM billing_run_line l JOIN billing_run r ON r.id = l.run_id LEFT JOIN billable_item b ON b.id = l.billable_id WHERE l.contract_id = $1 AND l.status = 'done' ORDER BY l.section_from DESC, l.name, l.revision LIMIT 500`, [k.id])).rows;
      const billedKeys = new Set(lines.filter((l) => !l.withdrawnAt).map((l) => `${l.itemId}/${l.periodKey}`));
      const horizon = addMonths(today, 12);
      const schedule = k.status === "cancelled" ? [] : items.flatMap((i) => {
        const end = [k.effective_end, i.valid_to].filter((d): d is string => !!d).sort()[0] ?? null;
        if (end && end < k.start_date) return [];
        const open = i.valid_from > k.billing_from ? i.valid_from : k.billing_from;
        return periodsUntil({ start: k.start_date, end, intervalMonths: i.interval_months, alignment: i.alignment }, horizon).filter((x) => x.to >= open && x.to >= addMonths(today, -12)).map((x) => ({
          itemId: i.id, name: i.name, key: x.key, from: x.from > open ? x.from : open, to: x.to, billed: billedKeys.has(`${i.id}/${x.key}`), due: isDue({ ...x, from: x.from > open ? x.from : open }, i.timing, today),
        }));
      });
      const settled = (await c.query(
        `SELECT s.id, s.source_type AS "sourceType", s.day::text AS day, s.state, s.minutes, s.consumed, a.unit, s.billed_amount AS "billedAmount", s.blocked, s.detail ->> 'blockReason' AS "blockReason", s.order_id AS "orderId", s.task_id AS "ticketId", coalesce(o.number, t.number) AS number
         FROM service_settlement s LEFT JOIN contract_account a ON a.id = s.account_id LEFT JOIN service_order o ON o.id = s.order_id LEFT JOIN task t ON t.id = s.task_id
         WHERE s.contract_id = $1 AND s.status = 'active' ORDER BY s.day DESC, s.created_at DESC LIMIT 200`, [k.id])).rows;
      const bookings = (await c.query(
        `SELECT q.id, q.account_id AS "accountId", a.name AS "accountName", a.unit, q.type, q.amount, q.gross_amount AS "grossAmount", q.tax_amount AS "taxAmount", q.booked_on::text AS "bookedOn", q.document_label AS "documentLabel", q.note, q.status, q.decision_note AS "decisionNote",
                q.decided_by_name AS "decidedByName", q.decided_at AS "decidedAt", q.created_by_name AS "createdByName", q.created_at AS "createdAt", q.version FROM contract_booking q JOIN contract_account a ON a.id = q.account_id WHERE q.contract_id = $1 ORDER BY q.created_at DESC LIMIT 100`, [k.id])).rows
        .map((q) => ({ ...q, etag: `W/"${q.version}"` }));
      const history = (await c.query(`SELECT number, valid_from::text AS "validFrom", change, summary, created_by_name AS "createdByName", created_at AS "createdAt" FROM contract_version WHERE contract_id = $1 ORDER BY number DESC`, [k.id])).rows;
      const margins = internal ? await marginRows(c, k.id, addMonths(`${today.slice(0, 7)}-01`, -12)) : [];
      const end = term.termEnd ?? term.earliestEnd;
      return {
        id: k.id, etag: `W/"${k.version}"`, number: k.number, status: k.status, today, term, consumer: k.consumer, consumerHints: consumerHints(termRule(k)), consumerConfirmedBy: k.consumer_confirmed_by,
        termination: k.terminated_on ? { receivedOn: k.terminated_on, endsOn: k.termination_end, by: k.terminated_by, reason: k.termination_reason } : null,
        monthlyValue: k.monthly_value, yearlyValue: multiply([k.monthly_value, "12"]), remainingValue: end >= today ? divide(multiply([k.monthly_value, String(daysBetween(today, end)), "12"]), "365") : "0.00",
        items: items.map((i) => {
          const v = versionOn(i.versions, today);
          return {
            id: i.id, position: i.position, name: i.name, description: i.description, unit: i.unit, unitCode: i.unit_code, taxClass: i.tax_class, productId: i.product_id, productNumber: products.get(i.product_id)?.number ?? null, productName: products.get(i.product_id)?.name ?? "", costCenterId: i.cost_center_id, addon: i.addon, validFrom: i.valid_from, validTo: i.valid_to, intervalMonths: i.interval_months,
            timing: i.timing, alignment: i.alignment, proration: i.proration, priceModel: i.price_model, markupPercent: i.markup_percent, settlement: i.settlement, accountId: i.account_id, accountName: accounts.find((a) => a.id === i.account_id)?.name ?? null,
            quantity: v?.quantity ?? "0", minQuantity: v?.minQuantity ?? "0", unitPrice: v?.unitPrice ?? "0", discountPercent: v?.discountPercent ?? "0", monthly: v && i.price_model === "agreed" ? monthlyValue(v, i.interval_months) : null, versions: i.versions, billed: lines.some((l) => l.itemId === i.id),
            ...(internal ? { supplierId: i.supplier_id, plannedCost: i.planned_cost } : {}),
          };
        }),
        pauses, accounts: accounts.map((a) => ({ ...a, etag: `W/"${a.version}"` })), schedule, lines, settled, bookings, topUps: await loadTopUps(c, k.id), history,
        costs: internal ? {
          months: margins.map((m) => ({ month: m.month, ...withMargin(m.revenue, m.cost) })), total: withMargin(sumOf(margins.map((m) => m.revenue)), sumOf(margins.map((m) => m.cost))),
          planned: (await plannedCosts(c, k.id, today)).map(({ contract: _, ...x }) => ({ ...x, difference: subtract(x.actual, x.planned) })),
          allocations: (await c.query(
            `SELECT l.id, s.id AS "invoiceId", s.number AS "invoiceNumber", s.supplier_number AS "supplierNumber", b.name AS "supplierName", i.id AS "invoiceItemId", i.name, x.name AS "contractItemName", l.amount, l.service_from::text AS "from", l.service_to::text AS "to", a.method, a.basis, l.rechargeable, a.status
             FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id JOIN supplier_invoice_item i ON i.id = a.invoice_item_id JOIN supplier_invoice s ON s.id = i.invoice_id JOIN business_partner b ON b.id = s.supplier_id
             LEFT JOIN contract_item x ON x.id = l.contract_item_id WHERE l.contract_id = $1 AND a.status <> 'reversed' ORDER BY l.service_from DESC LIMIT 200`, [k.id])).rows,
        } : null,
      };
    });
  });

  // ── Vertragskonto ──
  app.post("/api/v1/contract-accounts/:id/bookings", {
    config: write,
    schema: {
      tags: ["contracts"], summary: "Manuelle Buchung beantragen; wirkt erst nach Freigabe. Zahlung und Umsatzsteuer bleiben Vorgänge der Buchhaltung.", params: idParams,
      body: object({ type: { type: "string", enum: ["opening", "payment", "refund", "correction"] }, amount: { ...signed, description: "netto in Euro oder Minuten; nur Korrekturen dürfen negativ sein, Rückerstattungen werden abgezogen" }, grossAmount: amount, taxAmount: amount, bookedOn: day, documentLabel: { type: "string", minLength: 1, maxLength: 200 }, note: { type: "string", maxLength: 1000 } }, "type", "amount", "bookedOn", "documentLabel"),
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { type: string; amount: string; grossAmount?: string; taxAmount?: string; bookedOn: string; documentLabel: string; note?: string };
    assertValid([...(isZero(b.amount) || (b.type !== "correction" && b.amount.startsWith("-")) ? [{ field: "amount", code: "INVALID_VALUE" }] : []), ...(b.documentLabel.trim() ? [] : [{ field: "documentLabel", code: "REQUIRED" }]), ...(b.type === "correction" && !b.note?.trim() ? [{ field: "note", code: "REQUIRED" }] : [])]);
    const bookingId = await db.asPrincipal(p, async (c) => {
      const a = await lockAccount(c, idOf(req));
      return (await c.query("INSERT INTO contract_booking (tenant_id, partner_id, contract_id, account_id, type, amount, gross_amount, tax_amount, booked_on, document_label, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
        [p.tenantId, a.partner_id, a.contract_id, a.id, b.type, b.type === "refund" ? negate(b.amount) : b.amount, b.grossAmount ?? null, b.taxAmount ?? null, b.bookedOn, b.documentLabel.trim(), b.note?.trim() ?? ""])).rows[0].id;
    });
    return reply.code(201).send({ id: bookingId });
  });
  app.post("/api/v1/contract-bookings/:id/decision", {
    config: billing, schema: { tags: ["contracts"], summary: "Manuelle Buchung freigeben oder ablehnen; verlangt If-Match", params: idParams, body: object({ decision: { type: "string", enum: ["approve", "reject"] }, note: { type: "string", maxLength: 1000 } }, "decision") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { decision: "approve" | "reject"; note?: string };
    if (b.decision === "reject" && !b.note?.trim()) throw validationError([{ field: "note", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const q = (await c.query("SELECT *, booked_on::text AS booked_on FROM contract_booking WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!q) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], q.version);
      if (q.status !== "pending") throw new AppError(409, "TRANSITION_INVALID");
      const name = await userName(c, p), document = { type: "", id: null, label: q.document_label as string };
      let entryId: string | null = null;
      if (b.decision === "approve") {
        const common = { key: `booking/${q.id}`, bookedOn: q.booked_on as string, document, note: q.note as string, approvedBy: name };
        entryId = (q.type === "payment" || q.type === "opening" ? await creditAccount(c, p, { ...common, accountId: q.account_id, amount: q.amount, type: q.type, grossAmount: q.gross_amount, taxAmount: q.tax_amount })
          : await postEntry(c, p, await lockAccount(c, q.account_id), { ...common, type: q.type, amount: q.amount, rule: q.type === "refund" ? "refund_paid" : "manual_correction", detail: { gross: q.gross_amount, tax: q.tax_amount } })).id;
      }
      await c.query("UPDATE contract_booking SET status = $2, decision_note = $3, decided_by_name = $4, decided_at = now(), entry_id = $5 WHERE id = $1", [q.id, b.decision === "approve" ? "approved" : "rejected", b.note?.trim() ?? "", name, entryId]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/contract-entries/:id/reverse", {
    config: billing, schema: { tags: ["contracts"], summary: "Zahlung, Gutschrift oder Korrektur stornieren. Verbräuche nimmt ihr Ursprung zurück (Zeitfreigabe oder Abrechnungszeile).", params: idParams, body: object({ reason }, "reason") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { reason: string };
    if (!b.reason.trim()) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    const entryId = await db.asPrincipal(p, async (c) => {
      const e = (await c.query("SELECT type, key FROM contract_entry WHERE id = $1", [idOf(req)])).rows[0];
      if (!e) throw new AppError(404, "NOT_FOUND");
      if (!["opening", "payment", "refund", "correction", "expiry", "settlement"].includes(e.type) || isTopUpEntry(e.key)) throw new AppError(409, "REVERSE_AT_SOURCE");
      return reverseEntry(c, p, idOf(req), await todayOf(c, p), b.reason.trim(), await userName(c, p));
    });
    return reply.code(201).send({ id: entryId });
  });
  app.post("/api/v1/contract-accounts/:id/reservations", {
    config: write, schema: { tags: ["contracts"], summary: "Guthaben für einen Auftrag oder ein Ticket reservieren; 0 löst die Reservierung auf", params: idParams, body: object({ orderId: uuid, ticketId: uuid, amount }, "amount") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { orderId?: string; ticketId?: string; amount: string };
    if (!b.orderId === !b.ticketId) throw validationError([{ field: "orderId", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const a = await lockAccount(c, idOf(req)), documentId = b.orderId ?? b.ticketId!;
      const subject = (await c.query(b.orderId ? "SELECT number, partner_id FROM service_order WHERE id = $1" : "SELECT number, partner_id FROM task WHERE id = $1", [documentId])).rows[0];
      if (!subject || subject.partner_id !== a.partner_id) throw new AppError(409, "REFERENCE_INVALID");
      const change = subtract(b.amount, await reservedFor(c, a.id, documentId));
      if (isZero(change)) return;
      const n = (await c.query("SELECT count(*)::int AS n FROM contract_entry WHERE account_id = $1 AND document_id = $2", [a.id, documentId])).rows[0].n;
      const more = compare(change, "0") > 0;
      await postEntry(c, p, a, { type: more ? "reserve" : "release", reserved: change, key: `reservation/${documentId}/${n}`, rule: more ? "reservation" : "reservation_released", bookedOn: await todayOf(c, p), document: { type: b.orderId ? "service_order" : "ticket", id: documentId, label: subject.number } });
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/contract-accounts/:id/transfer", {
    config: billing, schema: { tags: ["contracts"], summary: "Freies Guthaben auf ein Folgekonto desselben Kunden übertragen", params: idParams, body: object({ targetId: uuid, amount, reason }, "targetId", "amount", "reason") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { targetId: string; amount: string; reason: string };
    await db.asPrincipal(p, async (c) => {
      // Beide Konten in fester Reihenfolge sperren
      const [x, y] = [idOf(req), b.targetId].sort() as [string, string];
      if (x === y) throw validationError([{ field: "targetId", code: "INVALID_VALUE" }]);
      const locked = [await lockAccount(c, x), await lockAccount(c, y)];
      const [from, to] = [locked.find((a) => a.id === idOf(req))!, locked.find((a) => a.id === b.targetId)!];
      if (from.partner_id !== to.partner_id || from.unit !== to.unit) throw new AppError(409, "REFERENCE_INVALID");
      if (isZero(b.amount)) throw validationError([{ field: "amount", code: "INVALID_VALUE" }]);
      const n = (await c.query("SELECT count(*)::int AS n FROM contract_entry WHERE account_id = $1 AND type = 'carryover'", [from.id])).rows[0].n;
      const common = { type: "carryover", key: `carryover/${from.id}/${to.id}/${n}`, rule: "carryover", bookedOn: await todayOf(c, p), note: b.reason.trim(), approvedBy: await userName(c, p) } as const;
      const number = async (contractId: string) => ({ type: "contract", id: contractId, label: (await c.query("SELECT number FROM contract WHERE id = $1", [contractId])).rows[0].number as string });
      await postEntry(c, p, from, { ...common, amount: negate(b.amount), document: await number(to.contract_id) });
      await postEntry(c, p, to, { ...common, amount: b.amount, document: await number(from.contract_id) });
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/contract-accounts/:id/settle-overdraft", {
    config: billing, schema: { tags: ["contracts"], summary: "Überziehung ausgleichen: als Mehrverbrauch in den Fakturavorrat, Konto zurück auf null", params: idParams },
  }, async (req, reply) => {
    const p = internalPrincipal(req);
    const billableId = await db.asPrincipal(p, async (c) => {
      const a = await lockAccount(c, idOf(req)), today = await todayOf(c, p);
      if (compare(a.balance, "0") >= 0) throw new AppError(409, "TRANSITION_INVALID");
      if (a.unit === "time" && !a.overage_price) throw new AppError(422, "OVERAGE_PRICE_MISSING");
      const k = (await c.query("SELECT number, partner_id FROM contract WHERE id = $1", [a.contract_id])).rows[0], over = negate(a.balance);
      const due = a.unit === "money" ? over : divide(multiply([over, a.overage_price!], 6), "60");
      const n = (await c.query("SELECT count(*)::int AS n FROM contract_entry WHERE account_id = $1 AND type = 'settlement'", [a.id])).rows[0].n;
      const billable = isZero(due) ? null : await addBillable(c, p, {
        partnerId: k.partner_id, source: { type: "contract_account", id: a.id, key: `settlement/${n}` }, reference: { type: "contract", id: a.contract_id, label: k.number }, name: `${a.name}: Mehrverbrauch`,
        description: a.unit === "money" ? `Ausgleich der Überziehung von ${moneyDe(over)}` : `Ausgleich von ${Math.round(Number(over))} Minuten × ${moneyDe(sumOf([a.overage_price!]))}/Stunde`, serviceFrom: a.valid_from > today ? today : a.valid_from, serviceTo: today, quantity: "1", unit: "pauschal", unitPrice: due,
      });
      await postEntry(c, p, a, { type: "settlement", amount: over, key: `settlement/${n}`, rule: "overdraft_billed", bookedOn: today, document: { type: "contract", id: a.contract_id, label: k.number }, detail: { billableId: billable?.id ?? null, due }, approvedBy: await userName(c, p) });
      return billable?.id ?? null;
    });
    return reply.code(201).send({ billableId });
  });

  // ── Abrechnungslauf ──
  app.post("/api/v1/billing-runs", {
    config: billing, schema: { tags: ["contracts"], summary: "Vorschau aller bis zum Stichtag fälligen Perioden; bucht nichts", body: object({ asOf: day, partnerId: uuid, contractId: uuid }, "asOf") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { asOf: string; partnerId?: string; contractId?: string };
    const runId = await db.asPrincipal(p, async (c) => {
      if (b.asOf > addMonths(await todayOf(c, p), 13)) throw validationError([{ field: "asOf", code: "INVALID_VALUE" }]);
      return createRun(c, p, await nextNumber(c, "billing_run"), b.asOf, { partnerId: b.partnerId ?? null, contractId: b.contractId ?? null });
    });
    return reply.code(201).send({ id: runId });
  });
  app.get("/api/v1/billing-runs/:id", { config: read, schema: { tags: ["contracts"], summary: "Lauf mit Protokoll je Zeile", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const run = (await c.query(
        `SELECT r.id, r.number, r.as_of::text AS "asOf", r.status, r.line_count AS "lineCount", r.invoice_total AS "invoiceTotal", r.account_total AS "accountTotal", r.approved_by_name AS "approvedByName", r.approved_at AS "approvedAt", r.started_at AS "startedAt", r.finished_at AS "finishedAt",
                r.message, r.created_by_name AS "createdByName", r.created_at AS "createdAt", r.version, b.name AS "partnerName", k.number AS "contractNumber" FROM billing_run r LEFT JOIN business_partner b ON b.id = r.partner_id LEFT JOIN contract k ON k.id = r.contract_id WHERE r.id = $1`, [idOf(req)])).rows[0];
      if (!run) throw new AppError(404, "NOT_FOUND");
      const lines = (await c.query(
        `SELECT l.id, l.contract_id AS "contractId", l.partner_id AS "partnerId", k.number AS "contractNumber", b.name AS "partnerName", l.kind, l.period_key::text AS "periodKey", l.revision, l.section_from::text AS "from", l.section_to::text AS "to", l.name, l.description, l.quantity, l.unit_price AS "unitPrice",
                l.discount_percent AS "discountPercent", l.amount, l.excess_amount AS "excessAmount", l.settlement, l.status, l.message, l.withdrawn_at AS "withdrawnAt", l.withdrawn_reason AS "withdrawnReason", billable_state(f.id) AS "billableStatus", coalesce(a.unit, 'money') AS unit
         FROM billing_run_line l JOIN contract k ON k.id = l.contract_id JOIN business_partner b ON b.id = l.partner_id LEFT JOIN billable_item f ON f.id = l.billable_id LEFT JOIN contract_account a ON a.id = l.account_id
         WHERE l.run_id = $1 ORDER BY lower(b.name), k.number, l.section_from, l.name, l.revision`, [run.id])).rows;
      return { ...run, etag: `W/"${run.version}"`, lines };
    });
  });
  for (const [action, summary] of [["approve", "Vorschau freigeben; die Ausführung übernimmt der Hintergrunddienst"], ["cancel", "Vorschau verwerfen"], ["retry", "Fehlgeschlagenen Lauf fortsetzen; Erledigtes wird nicht wiederholt"]] as const)
    app.post(`/api/v1/billing-runs/:id/${action}`, { config: billing, schema: { tags: ["contracts"], summary: `${summary}; verlangt If-Match`, params: idParams } }, async (req, reply) => {
      const p = internalPrincipal(req);
      await db.asPrincipal(p, async (c) => {
        const r = (await c.query("SELECT status, version, line_count FROM billing_run WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
        if (!r) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], r.version);
        if (r.status !== (action === "retry" ? "failed" : "preview") || (action === "approve" && !r.line_count)) throw new AppError(409, "TRANSITION_INVALID");
        if (action === "cancel") return c.query("UPDATE billing_run SET status = 'cancelled', finished_at = now() WHERE id = $1", [idOf(req)]);
        await c.query(`UPDATE billing_run SET status = 'approved', finished_at = NULL, approved_by_name = CASE WHEN $3 THEN approved_by_name ELSE $2 END, approved_at = CASE WHEN $3 THEN approved_at ELSE now() END WHERE id = $1`, [idOf(req), await userName(c, p), action === "retry"]);
        await enqueue(c, p.tenantId, "contract.billing", `contract.billing:${idOf(req)}:${r.version}`, idOf(req), {}, 5);
      });
      return reply.code(204).send();
    });
  app.post("/api/v1/billing-run-lines/:id/withdraw", {
    config: billing, schema: { tags: ["contracts"], summary: "Abgerechnete Zeile zurücknehmen, solange sie auf keiner Rechnung steht", params: idParams, body: object({ reason }, "reason") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { reason: string };
    if (!b.reason.trim()) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, (c) => withdrawLine(c, p, idOf(req), b.reason.trim()));
    return reply.code(204).send();
  });
  app.get("/api/v1/contracts/:id/preview", { config: read, schema: { tags: ["contracts"], summary: "Offene Perioden eines Vertrags bis zum Stichtag, ohne einen Lauf anzulegen", params: idParams, querystring: object({ asOf: day }) } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const [found] = await planContracts(c, [idOf(req)], (req.query as { asOf?: string }).asOf ?? await todayOf(c, p));
      if (!found) throw new AppError(404, "NOT_FOUND");
      return { value: found.lines.map((l) => ({ kind: l.kind, periodKey: l.periodKey, from: l.from, to: l.to, name: l.name, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount, excess: l.excess, settlement: l.settlement })) };
    });
  });

  // ── Deckung und Leistungen ──
  app.get("/api/v1/contracts/coverage", {
    config: read, schema: { tags: ["contracts"], summary: "Vertragsdeckung eines Tickets oder Serviceauftrags je Leistungsart", querystring: object({ ticketId: uuid, orderId: uuid }) },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { ticketId?: string; orderId?: string };
    if (!q.ticketId === !q.orderId) throw new AppError(400, "BAD_REQUEST");
    return db.asPrincipal(p, (c) => coverageFor(c, p, { orderId: q.orderId ?? null, taskId: q.ticketId ?? null }));
  });
  app.get("/api/v1/service-settlements/open", { config: billing, schema: { tags: ["contracts"], summary: "Leistungen, die auf einen Preis oder eine Entscheidung zum Mehrverbrauch warten" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(
      `SELECT s.id, s.source_type AS "sourceType", s.day::text AS day, s.state, s.minutes, s.detail ->> 'blockReason' AS reason, b.name AS partner, coalesce(o.number, t.number) AS number, s.order_id AS "orderId", s.task_id AS "ticketId", s.billed_amount AS amount, s.version
       FROM service_settlement s JOIN business_partner b ON b.id = s.partner_id LEFT JOIN service_order o ON o.id = s.order_id LEFT JOIN task t ON t.id = s.task_id
       WHERE s.status = 'active' AND s.blocked ORDER BY s.day, s.created_at LIMIT 300`)).rows.map((s) => ({ ...s, etag: `W/"${s.version}"` })) }));
  });
  app.post("/api/v1/service-settlements/:id/resolve", {
    config: billing, schema: { tags: ["contracts"], summary: "Offene Leistung klären: mit aktuellen Preisen neu berechnen, berechnen oder erlassen; verlangt If-Match", params: idParams, body: object({ action: { type: "string", enum: ["reprice", "bill", "waive"] }, reason }, "action", "reason") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { action: "reprice" | "bill" | "waive"; reason: string };
    if (!b.reason.trim()) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT * FROM service_settlement WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!s) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], s.version);
      if (s.status !== "active" || !s.blocked) throw new AppError(409, "TRANSITION_INVALID");
      if (b.action === "reprice") {
        await reverseSettlement(c, p, s.source_type, s.source_id, b.reason.trim());
        if (s.source_type === "time_entry") return settleTimeEntry(c, p, s.source_id);
        return settleOrderPosition(c, p, s.source_id);
      }
      const rows = (await c.query("SELECT id, net_amount FROM billable_item WHERE source_type = $1 AND source_id = $2 AND source_key LIKE $3 AND status = 'blocked' FOR UPDATE", [s.source_type, s.source_id, `g${s.generation}/%`])).rows;
      if (b.action === "bill") {
        // Ohne Preis gibt es nichts zu berechnen; erst Preis hinterlegen und neu berechnen
        if (rows.some((r) => isZero(r.net_amount))) throw new AppError(409, "PRICE_MISSING");
        await c.query("UPDATE billable_item SET status = 'open', block_reason = '' WHERE id = ANY($1)", [rows.map((r) => r.id)]);
      } else await cancelBillables(c, rows.map((r) => r.id));
      await c.query("UPDATE service_settlement SET blocked = false, billed_amount = CASE WHEN $2 THEN 0 ELSE billed_amount END, detail = detail || $3 WHERE id = $1",
        [s.id, b.action === "waive", JSON.stringify({ resolution: b.action, resolutionReason: b.reason.trim(), resolvedBy: await userName(c, p) })]);
    });
    return reply.code(204).send();
  });

  // Aus einem angenommenen Kundenauftrag entsteht der Vertragsentwurf über linkDocuments nachvollziehbar
  app.post("/api/v1/contracts/:id/source", {
    config: write, schema: { tags: ["contracts"], summary: "Vertrag mit Angebot oder Kundenauftrag verknüpfen", params: idParams, body: object({ type: { type: "string", enum: ["quote", "order"] }, id: uuid }, "type", "id") },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { type: string; id: string };
    await db.asPrincipal(p, async (c) => {
      const k = await lockContract(c, idOf(req), null);
      if (!(await c.query("SELECT 1 FROM sales_document WHERE id = $1 AND partner_id = $2 AND kind = $3", [b.id, k.partner_id, b.type])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      await linkDocuments(c, p, { type: b.type, id: b.id }, { type: "contract", id: k.id });
    });
    return reply.code(204).send();
  });
}
