import type { FastifyInstance } from "fastify";
import { addDays, addMonths, allocate, compare, daysBetween, divide, isZero, multiply, round, SPLIT_METHODS, subtract, sumOf, type Issue } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { linkDocuments } from "../erp.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { internalPrincipal, userName } from "./store.ts";

// Fremdkosten: Positionen von Eingangsrechnungen auf Kunden, Verträge, Aufträge, Geräte und Kostenstellen aufteilen.
// Die Aufteilung belastet nie selbst einen Kunden; nur Ist-Kosten-Positionen greifen im Abrechnungslauf darauf zu.

/** Ab dieser Abweichung zur Vorlage braucht die Freigabe eine Begründung. */
const DEVIATION_PERCENT = "10";

const ITEM = `SELECT i.id, i.name, i.description, i.quantity, i.unit, i.product_id AS "productId", i.cost_center_id AS "costCenterId", supplier_item_cost(s.kind, i.net_amount) AS cost,
    coalesce(i.service_from, s.service_from, s.invoice_date)::text AS "serviceFrom", coalesce(i.service_to, s.service_to, i.service_from, s.service_from, s.invoice_date)::text AS "serviceTo",
    s.id AS "invoiceId", s.number AS "invoiceNumber", s.supplier_number AS "supplierNumber", s.kind, s.status AS "invoiceStatus", s.invoice_date::text AS "invoiceDate", s.corrects_id AS "correctsId",
    s.supplier_id AS "supplierId", b.name AS "supplierName",
    coalesce((SELECT sum(a.total) FROM cost_allocation a WHERE a.invoice_item_id = i.id AND a.status = 'approved'), 0)::numeric(14,2) AS allocated,
    coalesce((SELECT sum(a.total) FROM cost_allocation a WHERE a.invoice_item_id = i.id AND a.status = 'draft'), 0)::numeric(14,2) AS drafted,
    -- Lagerware wird erst mit der Ausgabe zu Kosten; eine Aufteilung zählte sie ein zweites Mal
    i.category = 'goods' AND coalesce((SELECT g.stocked FROM product g WHERE g.id = i.product_id), false) AS stocked
  FROM supplier_invoice_item i JOIN supplier_invoice s ON s.id = i.invoice_id JOIN business_partner b ON b.id = s.supplier_id`;
interface CostItem {
  id: string; name: string; cost: string; allocated: string; drafted: string; serviceFrom: string; serviceTo: string; invoiceId: string; invoiceNumber: string; supplierNumber: string; kind: string; invoiceStatus: string;
  supplierId: string; productId: string | null; correctsId: string | null; stocked: boolean;
}
async function loadItem(c: Client, id: string): Promise<CostItem> {
  const item = (await c.query(`${ITEM} WHERE i.id = $1`, [id])).rows[0];
  if (!item) throw new AppError(404, "NOT_FOUND");
  return item;
}

/** Stand der Aufteilung je Position einer Rechnung; Entwürfe mit Fassung, damit die Rechnung sie zur Freigabe anbieten kann */
export async function invoiceCosts(c: Client, invoiceId: string) {
  const drafts = (await c.query(
    `SELECT a.id, a.invoice_item_id AS "itemId", a.total, a.version FROM cost_allocation a JOIN supplier_invoice_item i ON i.id = a.invoice_item_id WHERE i.invoice_id = $1 AND a.status = 'draft' ORDER BY a.created_at`, [invoiceId])).rows;
  return (await c.query(`${ITEM} WHERE s.id = $1 ORDER BY i.position`, [invoiceId])).rows.map((i: CostItem) => {
    const open = subtract(i.cost, i.allocated);
    return {
      itemId: i.id, name: i.name, cost: i.cost, allocated: i.allocated, drafted: i.drafted, open,
      state: i.stocked ? "stock" : isZero(open) ? "done" : !isZero(i.allocated) ? "partial" : drafts.some((d) => d.itemId === i.id) ? "draft" : "none",
      drafts: drafts.filter((d) => d.itemId === i.id).map((d) => ({ id: d.id, total: d.total, version: d.version })),
    };
  });
}
/** Eine zurückgewiesene oder verworfene Rechnung hat keine Kosten; ihre Entwürfe entfallen */
export async function dropDrafts(c: Client, invoiceId: string) {
  const ids = (await c.query("SELECT a.id FROM cost_allocation a JOIN supplier_invoice_item i ON i.id = a.invoice_item_id WHERE i.invoice_id = $1 AND a.status = 'draft'", [invoiceId])).rows.map((r) => r.id);
  await c.query("DELETE FROM cost_allocation_line WHERE allocation_id = ANY($1)", [ids]);
  await c.query("DELETE FROM cost_allocation WHERE id = ANY($1)", [ids]);
}

export interface SplitLine {
  partnerId?: string | null; contractId?: string | null; contractItemId?: string | null; orderId?: string | null; ciId?: string | null; costCenterId?: string | null; projectId?: string | null; projectItemId?: string | null;
  weight?: string; amount?: string; serviceFrom?: string; serviceTo?: string; rechargeable?: boolean; note?: string;
}
export interface SplitInput { itemId: string; method: (typeof SPLIT_METHODS)[number]; amount?: string; basis?: string; templateId?: string | null; lines: SplitLine[] }

/** Legt eine Aufteilung als Entwurf an. Restcents gehen nach dem größten Rest, die Summe stimmt immer. */
export async function draftAllocation(c: Client, p: Principal, x: SplitInput): Promise<string> {
  const item = await loadItem(c, x.itemId);
  if (["rejected", "cancelled"].includes(item.invoiceStatus)) throw new AppError(409, "REFERENCE_INVALID");
  if (item.stocked) throw new AppError(409, "ALLOCATION_STOCKED");
  const open = subtract(item.cost, item.allocated);
  const total = x.amount ?? open;
  if (isZero(total)) throw new AppError(409, "ALLOCATION_MISMATCH");
  const lines = x.lines.map((l) => ({ ...l, serviceFrom: l.serviceFrom ?? item.serviceFrom, serviceTo: l.serviceTo ?? item.serviceTo }));
  const issues: Issue[] = [];
  if (!x.basis?.trim()) issues.push({ field: "basis", code: "REQUIRED" }); // ohne Nachweis der Verteilungsregel keine Aufteilung
  for (const [i, l] of lines.entries()) {
    if (!l.partnerId && !l.costCenterId) issues.push({ field: `lines/${i}/partnerId`, code: "REQUIRED" });
    if (l.serviceTo < l.serviceFrom) issues.push({ field: `lines/${i}/serviceTo`, code: "INVALID_VALUE" });
    if (x.method === "manual" && !l.amount) issues.push({ field: `lines/${i}/amount`, code: "REQUIRED" });
    if (l.rechargeable) {
      // Weiterberechnen nur, wo der Vertrag Ist-Kosten mit Aufschlag vereinbart
      const target = (await c.query("SELECT price_model, valid_from::text AS f, valid_to::text AS t FROM contract_item WHERE id = $1", [l.contractItemId ?? null])).rows[0];
      if (target?.price_model !== "cost_plus" || l.serviceFrom < target.f || (target.t && l.serviceFrom > target.t)) issues.push({ field: `lines/${i}/rechargeable`, code: "NOT_RECHARGEABLE" });
    }
  }
  const weights = lines.map((l) => (x.method === "duration" ? String(daysBetween(l.serviceFrom, l.serviceTo)) : l.weight ?? "1"));
  if (x.method !== "manual" && weights.every((w) => isZero(w))) issues.push({ field: "lines", code: "INVALID_VALUE" });
  assertValid(issues);
  const amounts = x.method === "manual" ? lines.map((l) => round(l.amount!)) : allocate(total, weights);
  if (compare(sumOf(amounts), total)) throw new AppError(409, "ALLOCATION_MISMATCH");
  const { rows } = await c.query("INSERT INTO cost_allocation (tenant_id, invoice_item_id, method, total, basis, template_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.tenantId, x.itemId, x.method, total, x.basis!.trim(), x.templateId ?? null]);
  for (const [i, l] of lines.entries())
    await c.query(
      `INSERT INTO cost_allocation_line (tenant_id, allocation_id, position, partner_id, contract_id, contract_item_id, order_id, ci_id, cost_center_id, weight, amount, service_from, service_to, rechargeable, note, project_id, project_item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [p.tenantId, rows[0].id, i + 1, l.partnerId ?? null, l.contractId ?? null, l.contractItemId ?? null, l.orderId ?? null, l.ciId ?? null, l.costCenterId ?? null, x.method === "manual" ? "1" : weights[i], amounts[i],
        l.serviceFrom, l.serviceTo, l.rechargeable ?? false, l.note ?? "", l.projectId ?? null, l.projectItemId ?? null]);
  return rows[0].id;
}

async function deviation(c: Client, templateId: string | null, total: string): Promise<string | null> {
  if (!templateId) return null;
  const before = (await c.query("SELECT total FROM cost_allocation WHERE id = $1", [templateId])).rows[0]?.total as string | undefined;
  return before && !isZero(before) ? divide(multiply([subtract(total, before), "100"], 2), before.replace("-", ""), 1) : null;
}

/** Gibt frei. Der Datenbanktrigger prüft unter Sperre der Rechnungsposition Summe und Restbetrag. */
export async function approveAllocation(c: Client, p: Principal, id: string, ifMatch: string | undefined | null, note = "") {
  const a = (await c.query("SELECT * FROM cost_allocation WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!a) throw new AppError(404, "NOT_FOUND");
  if (ifMatch !== null) assertVersion(ifMatch, a.version);
  if (a.status !== "draft") throw new AppError(409, "TRANSITION_INVALID");
  if ((await loadItem(c, a.invoice_item_id)).stocked) throw new AppError(409, "ALLOCATION_STOCKED");
  const change = await deviation(c, a.template_id, a.total);
  if (change && compare(change.replace("-", ""), DEVIATION_PERCENT) > 0 && !note.trim()) throw new AppError(422, "ALLOCATION_DEVIATES", { issues: [{ field: "deviationNote", code: "REQUIRED" }] });
  await c.query("UPDATE cost_allocation SET status = 'approved', deviation_note = $2, approved_by_name = $3, approved_at = now() WHERE id = $1", [id, note.trim(), await userName(c, p)]);
  const item = await loadItem(c, a.invoice_item_id);
  const from = { type: "supplier_invoice", id: item.invoiceId, itemId: item.id };
  for (const l of (await c.query("SELECT DISTINCT contract_id, contract_item_id, order_id, project_id FROM cost_allocation_line WHERE allocation_id = $1", [id])).rows) {
    if (l.contract_id) await linkDocuments(c, p, from, { type: "contract", id: l.contract_id, itemId: l.contract_item_id });
    if (l.order_id) await linkDocuments(c, p, from, { type: "service_order", id: l.order_id });
    if (l.project_id) await linkDocuments(c, p, from, { type: "project", id: l.project_id });
  }
}

/** Vorschlag aus der ursprünglichen Rechnung (Gutschrift) oder der letzten freigegebenen Aufteilung derselben Leistung. */
async function suggest(c: Client, itemId: string) {
  const item = await loadItem(c, itemId);
  const same = "(($2::uuid IS NOT NULL AND i.product_id = $2) OR lower(trim(i.name)) = lower(trim($3)))";
  const find = async (where: string, value: string) => (await c.query(
    `SELECT a.id, a.method, a.total, a.basis, s.number AS "invoiceNumber" FROM cost_allocation a JOIN supplier_invoice_item i ON i.id = a.invoice_item_id JOIN supplier_invoice s ON s.id = i.invoice_id
     WHERE a.status = 'approved' AND i.id <> $4 AND ${where} AND ${same} ORDER BY a.approved_at DESC LIMIT 1`, [value, item.productId, item.name, itemId])).rows[0];
  const template = (item.correctsId && (await find("s.id = $1", item.correctsId))) || (await find("s.supplier_id = $1 AND s.kind = 'invoice'", item.supplierId));
  if (!template) return { template: null, lines: [], deviationPercent: null };
  const lines = (await c.query(
    `SELECT l.partner_id AS "partnerId", l.contract_id AS "contractId", l.contract_item_id AS "contractItemId", l.order_id AS "orderId", l.ci_id AS "ciId", l.cost_center_id AS "costCenterId", l.weight, abs(l.amount)::numeric(14,2)::text AS share,
            l.rechargeable, l.note, b.name AS "partnerName", k.number AS "contractNumber", x.name AS "contractItemName", t.name AS "costCenterName", l.service_from::text AS "oldFrom", l.service_to::text AS "oldTo"
     FROM cost_allocation_line l LEFT JOIN business_partner b ON b.id = l.partner_id LEFT JOIN contract k ON k.id = l.contract_id LEFT JOIN contract_item x ON x.id = l.contract_item_id LEFT JOIN cost_center t ON t.id = l.cost_center_id
     WHERE l.allocation_id = $1 ORDER BY l.position`, [template.id])).rows;
  // Eine Gutschrift bezieht sich auf den alten Leistungszeitraum, eine neue Rechnung auf ihren eigenen
  const credit = item.kind === "credit_note";
  const change = await deviation(c, template.id, item.cost);
  return {
    template, deviationPercent: credit ? null : change, needsNote: !credit && !!change && compare(change.replace("-", ""), DEVIATION_PERCENT) > 0,
    lines: lines.map(({ oldFrom, oldTo, share, ...l }) => ({ ...l, weight: template.method === "manual" ? share : l.weight, serviceFrom: credit ? oldFrom : item.serviceFrom, serviceTo: credit ? oldTo : item.serviceTo })),
  };
}

const amountSchema = { type: "string", pattern: "^-?\\d{1,10}(\\.\\d{1,2})?$" } as const;
const target = { type: ["string", "null"], format: "uuid" } as const;

export function costRoutes(app: FastifyInstance, db: Database) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, approve = { permission: "purchase.approve" };

  app.get("/api/v1/cost-allocations/items", {
    config: read,
    schema: {
      tags: ["contracts"], summary: "Positionen von Eingangsrechnungen mit zugeordnetem und offenem Betrag; Gutschriften negativ",
      querystring: { type: "object", additionalProperties: false, properties: { open: { type: "string", enum: ["true", "false"] }, q: { type: "string", maxLength: 100 } } },
    },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { open?: string; q?: string };
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT * FROM (${ITEM}) x WHERE x."invoiceStatus" NOT IN ('rejected', 'cancelled') AND NOT x.stocked AND ($1::boolean IS NULL OR (x.cost <> x.allocated) = $1)
           AND ($2 = '' OR lower(x.name || ' ' || x."supplierName" || ' ' || x."invoiceNumber" || ' ' || x."supplierNumber") LIKE '%' || lower($2) || '%') ORDER BY x."invoiceDate" DESC, x."invoiceNumber", x.name LIMIT 300`,
        [q.open === undefined ? null : q.open === "true", (q.q ?? "").replace(/[\\%_]/g, "\\$&")])).rows.map((r) => ({ ...r, open: subtract(r.cost, r.allocated) })),
    }));
  });

  app.get("/api/v1/cost-allocations/targets", { config: read, schema: { tags: ["contracts"], summary: "Mögliche Ziele einer Aufteilung: Verträge mit Positionen, Aufträge, Geräte und Kostenstellen" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      contracts: (await c.query(
        `SELECT k.id, k.number, k.title, k.partner_id AS "partnerId", b.name AS partner, coalesce(json_agg(json_build_object('id', i.id, 'name', i.name, 'costPlus', i.price_model = 'cost_plus') ORDER BY i.position) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
         FROM contract k JOIN business_partner b ON b.id = k.partner_id LEFT JOIN contract_item i ON i.contract_id = k.id WHERE k.status NOT IN ('draft', 'cancelled') GROUP BY k.id, b.name ORDER BY lower(b.name), k.number LIMIT 1000`)).rows,
      orders: (await c.query(`SELECT o.id, o.number, o.title, o.partner_id AS "partnerId", b.name AS partner FROM service_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.status <> 'cancelled' ORDER BY o.created_at DESC LIMIT 300`)).rows,
      devices: (await c.query(`SELECT d.id, d.number, d.name AS title, d.partner_id AS "partnerId", b.name AS partner FROM configuration_item d JOIN business_partner b ON b.id = d.partner_id WHERE d.status <> 'retired' ORDER BY lower(b.name), lower(d.name) LIMIT 1000`)).rows,
      costCenters: (await c.query("SELECT id, name FROM cost_center ORDER BY lower(name)")).rows,
    }));
  });

  app.get("/api/v1/cost-allocations/items/:id", { config: read, schema: { tags: ["contracts"], summary: "Position mit allen Aufteilungen und einem Vorschlag aus wiederkehrenden Rechnungen", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const item = await loadItem(c, idOf(req));
      const allocations = (await c.query(
        `SELECT id, method, total, status, basis, deviation_note AS "deviationNote", approved_by_name AS "approvedByName", approved_at AS "approvedAt", reversed_by_name AS "reversedByName", reversed_at AS "reversedAt", reversal_reason AS "reversalReason",
                created_by_name AS "createdByName", created_at AS "createdAt", version, template_id AS "templateId" FROM cost_allocation WHERE invoice_item_id = $1 ORDER BY created_at DESC`, [item.id])).rows;
      const lines = (await c.query(
        `SELECT l.allocation_id AS "allocationId", l.id, l.partner_id AS "partnerId", l.contract_id AS "contractId", l.order_id AS "orderId", l.ci_id AS "ciId", l.weight, l.amount, l.service_from::text AS "serviceFrom", l.service_to::text AS "serviceTo",
                l.rechargeable, l.note, b.name AS "partnerName", k.number AS "contractNumber", x.name AS "contractItemName", o.number AS "orderNumber", d.name AS "deviceName", t.name AS "costCenterName",
                l.project_id AS "projectId", j.number AS "projectNumber"
         FROM cost_allocation_line l LEFT JOIN business_partner b ON b.id = l.partner_id LEFT JOIN contract k ON k.id = l.contract_id LEFT JOIN contract_item x ON x.id = l.contract_item_id LEFT JOIN project j ON j.id = l.project_id
         LEFT JOIN service_order o ON o.id = l.order_id LEFT JOIN configuration_item d ON d.id = l.ci_id LEFT JOIN cost_center t ON t.id = l.cost_center_id
         WHERE l.allocation_id = ANY($1) ORDER BY l.position`, [allocations.map((a) => a.id)])).rows;
      return { ...item, open: subtract(item.cost, item.allocated), allocations: allocations.map((a) => ({ ...a, etag: `W/"${a.version}"`, lines: lines.filter((l) => l.allocationId === a.id) })), suggestion: item.stocked ? { template: null, lines: [], deviationPercent: null } : await suggest(c, item.id) };
    });
  });

  app.post("/api/v1/cost-allocations", {
    config: write,
    schema: {
      tags: ["contracts"], summary: "Aufteilung als Entwurf anlegen: nach Quote, Anzahl, Menge, Laufzeit oder von Hand",
      body: {
        type: "object", additionalProperties: false, required: ["itemId", "method", "basis", "lines"],
        properties: {
          itemId: uuid, monthly: { type: "boolean", description: "Leistungszeitraum jeder Zeile in Monate teilen, z. B. bei Jahreslizenzen; nur nach Laufzeit" }, method: { type: "string", enum: SPLIT_METHODS }, amount: { ...amountSchema, description: "Teilbetrag; ohne Angabe der offene Rest" }, basis: { type: "string", maxLength: 1000, description: "Nachweis der Verteilungsregel" }, templateId: target,
          lines: {
            type: "array", minItems: 1, maxItems: 200, items: {
              type: "object", additionalProperties: false, properties: {
                partnerId: target, contractId: target, contractItemId: target, orderId: target, ciId: target, costCenterId: target, weight: { type: "string", pattern: "^\\d{1,9}(\\.\\d{1,4})?$" }, amount: amountSchema,
                serviceFrom: day, serviceTo: day, rechargeable: { type: "boolean" }, note: { type: "string", maxLength: 500 },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req);
    const { monthly, ...input } = req.body as SplitInput & { monthly?: boolean };
    if (monthly && input.method !== "duration") throw validationError([{ field: "monthly", code: "INVALID_VALUE" }]);
    const id = await db.asPrincipal(p, async (c) => {
      const item = await loadItem(c, input.itemId);
      return draftAllocation(c, p, monthly ? { ...input, lines: input.lines.flatMap((l) => monthlyLines(l, l.serviceFrom ?? item.serviceFrom, l.serviceTo ?? item.serviceTo)) } : input);
    });
    return reply.code(201).send({ id });
  });

  app.post("/api/v1/cost-allocations/:id/approve", {
    config: approve, schema: { tags: ["contracts"], summary: "Aufteilung freigeben; verlangt If-Match. Die Summe darf den Rechnungsbetrag nie überschreiten.", params: idParams, body: { type: "object", additionalProperties: false, properties: { deviationNote: { type: "string", maxLength: 1000 } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, (c) => approveAllocation(c, p, idOf(req), req.headers["if-match"], (req.body as { deviationNote?: string }).deviationNote));
    return reply.code(204).send();
  });
  app.post("/api/v1/cost-allocations/:id/reverse", {
    config: approve, schema: { tags: ["contracts"], summary: "Freigegebene Aufteilung zurücknehmen; der Betrag ist danach wieder offen", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", maxLength: 1000 } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), { reason } = req.body as { reason: string };
    if (!reason.trim()) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const a = (await c.query("SELECT status, version FROM cost_allocation WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!a) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], a.version);
      if (a.status !== "approved") throw new AppError(409, "TRANSITION_INVALID");
      await c.query("UPDATE cost_allocation SET status = 'reversed', reversed_by_name = $2, reversed_at = now(), reversal_reason = $3 WHERE id = $1", [idOf(req), await userName(c, p), reason.trim()]);
    });
    return reply.code(204).send();
  });
  app.delete("/api/v1/cost-allocations/:id", { config: write, schema: { tags: ["contracts"], summary: "Entwurf verwerfen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const a = (await c.query("SELECT status, version FROM cost_allocation WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!a) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], a.version);
      if (a.status !== "draft") throw new AppError(409, "TRANSITION_INVALID");
      await c.query("DELETE FROM cost_allocation_line WHERE allocation_id = $1", [idOf(req)]);
      await c.query("DELETE FROM cost_allocation WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
}

/** Teilt eine Position mit langem Leistungszeitraum in Monate, z. B. eine Jahreslizenz auf zwölf Verbrauchsperioden. */
export function monthlyLines(line: SplitLine, from: string, to: string): SplitLine[] {
  const out: SplitLine[] = [];
  for (let at = from; at <= to; at = addMonths(`${at.slice(0, 8)}01`, 1)) {
    const end = addDays(addMonths(`${at.slice(0, 8)}01`, 1), -1);
    out.push({ ...line, serviceFrom: at, serviceTo: end < to ? end : to });
  }
  return out;
}
