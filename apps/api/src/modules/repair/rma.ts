import type { FastifyInstance } from "fastify";
import { RMA_COST_BEARERS, RMA_DONE, RMA_REACTIONS, RMA_STATUSES, rmaTransitions, type RmaStatus } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, invalid, noteSchema, nullableDay, nullableUuid, requirePermission, today } from "../supply/core.ts";
import { loanPaper, readPaper, rmaPaper, savePaper, sendPdf } from "./papers.ts";
import { renderPaper } from "../supply/pdf.ts";
import { lockRepair, logEvent, requireOpen, touch } from "./core.ts";

// Herstellerabwicklung und Datenlöschung

const RMA_FIELDS = {
  rmaNumber: "rma_number", itemName: "item_name", serialNumber: "serial_number", reason: "reason", advance: "advance", returnDueOn: "return_due_on", carrier: "carrier", trackingNumber: "tracking_number", shippedOn: "shipped_on", expectedOn: "expected_on", receivedOn: "received_on",
  reaction: "reaction", replacementSerial: "replacement_serial", creditInvoiceId: "credit_invoice_id", costBearer: "cost_bearer", costAmount: "cost_amount", costNote: "cost_note",
  claim: "claim", wish: "wish", articleNumber: "article_number", purchaseReference: "purchase_reference", purchasedOn: "purchased_on", warrantyUntil: "warranty_until", faultPattern: "fault_pattern", tests: "tests", accessories: "accessories", condition: "condition", dataState: "data_state", packages: "packages",
} as const;
type RmaInput = Partial<Record<keyof typeof RMA_FIELDS, string | number | boolean | null>> & { status?: RmaStatus };

/** Entscheidung über Löschung oder Entsorgung; der Name steht für die Person, die freigibt. */
export async function decideErasure(c: Client, p: Principal, erasureId: string, d: { decision: "accept" | "reject"; name: string; note?: string | undefined; channel: "portal" | "onsite" | "written" }): Promise<{ status: string }> {
  const x = (await c.query("SELECT order_id, status, subject FROM repair_erasure WHERE id = $1 FOR UPDATE", [erasureId])).rows[0];
  if (!x) throw new AppError(404, "NOT_FOUND");
  if (!d.name.trim()) throw invalid("name", "REQUIRED");
  if (x.status !== "requested") throw new AppError(409, "STATE_INVALID");
  const status = d.decision === "accept" ? "approved" : "rejected";
  await c.query("UPDATE repair_erasure SET status = $2, decided_by = $3, decided_channel = $4, decided_note = $5, decided_at = now() WHERE id = $1", [erasureId, status, d.name.trim(), d.channel, d.note?.trim() ?? ""]);
  await logEvent(c, p, x.order_id, "erasure", `${x.subject}: ${status === "approved" ? "freigegeben" : "abgelehnt"} von ${d.name.trim()}`);
  await c.query("UPDATE repair_order SET updated_at = now() WHERE id = $1 AND status NOT IN ('closed', 'cancelled')", [x.order_id]);
  return { status };
}

export async function repairRmaRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });
  const object = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
  const line = (max: number) => ({ type: "string", maxLength: max }) as const;
  const rma = {
    rmaNumber: line(100), itemName: line(200), serialNumber: line(100), reason: line(2000), advance: { type: "boolean" }, returnDueOn: nullableDay, carrier: line(100), trackingNumber: line(100), shippedOn: nullableDay, expectedOn: nullableDay, receivedOn: nullableDay,
    reaction: { enum: [...RMA_REACTIONS, null] }, replacementSerial: line(100), creditInvoiceId: nullableUuid, costBearer: { enum: [...RMA_COST_BEARERS, null] }, costAmount: { type: ["string", "null"], pattern: "^\\d{1,12}(\\.\\d{1,2})?$" }, costNote: line(2000),
    claim: { enum: ["warranty", "guarantee", "contract", "paid", null] }, wish: { enum: ["repair", "replace", "credit", "quote", null] }, articleNumber: line(100), purchaseReference: line(100), purchasedOn: nullableDay, warrantyUntil: nullableDay, faultPattern: { enum: ["permanent", "sporadic", null] },
    tests: line(2000), accessories: line(1000), condition: line(1000), dataState: { enum: ["none", "removed", "erased", "kept", null] }, packages: { type: "integer", minimum: 1, maximum: 99 },
  };

  app.get("/api/v1/repairs/:id/rma-draft", { config: write, schema: meta("Vorschlag für einen Herstellervorgang aus Gerät, Bestand und Prüfungen; speichert nichts", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const x = (await c.query(
      `SELECT o.device_name AS "itemName", o.serial_number AS "serialNumber", o.condition, coalesce(nullif(a.manufacturer_number, ''), '') AS "articleNumber", coalesce(s.warranty_until, i.warranty_until)::text AS "warrantyUntil", CASE WHEN o.billing = 'warranty' THEN 'guarantee' END AS claim,
         (SELECT coalesce(string_agg(k.title || CASE k.result WHEN 'passed' THEN ': in Ordnung' ELSE ': fehlerhaft' END, E'\\n' ORDER BY k.position, k.created_at), '') FROM repair_check k WHERE k.order_id = o.id AND k.phase = 'diagnosis' AND k.result IN ('passed', 'failed')) AS tests
       FROM repair_order o LEFT JOIN configuration_item i ON i.id = o.ci_id
       LEFT JOIN LATERAL (SELECT warranty_until, product_id FROM stock_serial WHERE number = o.serial_number AND o.serial_number <> '' ORDER BY created_at DESC LIMIT 1) s ON true LEFT JOIN product a ON a.id = s.product_id WHERE o.id = $1`, [idOf(req)])).rows[0];
    if (!x) throw new AppError(404, "NOT_FOUND");
    return x;
  }));

  app.post("/api/v1/repairs/:id/rmas", {
    config: write, schema: meta("Herstellerabwicklung (RMA, Garantie, Vorabaustausch) eröffnen", { params: idParams, body: object({ supplierId: uuid, ...rma }, ["supplierId", "itemName", "reason"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { supplierId, ...b } = req.body as RmaInput & { supplierId: string };
    if (!String(b.reason ?? "").trim()) throw invalid("reason", "REQUIRED");
    if (!String(b.itemName ?? "").trim()) throw invalid("itemName", "REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [supplierId])).rowCount) throw invalid("supplierId", "REFERENCE_INVALID");
      const keys = (Object.keys(b) as (keyof typeof RMA_FIELDS)[]).filter((k) => b[k] !== undefined);
      const { rows } = await c.query(`INSERT INTO repair_rma (tenant_id, order_id, supplier_id, ${keys.map((k) => RMA_FIELDS[k]).join(", ")}) VALUES ($1,$2,$3${keys.map((_, i) => `,$${i + 4}`).join("")}) RETURNING id`, [p.tenantId, o.id, supplierId, ...keys.map((k) => b[k])]);
      await logEvent(c, p, o.id, "rma", `Eröffnet: ${String(b.itemName).trim()}`);
      return { id: rows[0].id, version: await touch(c, o.id) };
    }));
  });
  app.patch("/api/v1/repair-rmas/:id", {
    config: write, schema: meta("RMA fortschreiben: Nummer, Versand, Reaktion, Ersatz, Gutschrift, Kostenentscheidung. Verlangt If-Match", { params: idParams, body: { ...object({ status: { type: "string", enum: RMA_STATUSES }, ...rma }), minProperties: 1 } }),
  }, async (req) => {
    const p = requirePrincipal(req), b = { ...(req.body as RmaInput) };
    return db.asPrincipal(p, async (c) => {
      const head = (await c.query("SELECT order_id FROM repair_rma WHERE id = $1", [idOf(req)])).rows[0];
      if (!head) throw new AppError(404, "NOT_FOUND");
      const o = await lockRepair(c, head.order_id, null);
      const x = (await c.query("SELECT *, shipped_on::text AS shipped_on, received_on::text AS received_on FROM repair_rma WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      assertVersion(req.headers["if-match"], x.version);
      if (RMA_DONE.includes(x.status)) throw new AppError(409, "DOCUMENT_FINAL");
      const to = b.status ?? (x.status as RmaStatus);
      if (to !== x.status && !rmaTransitions(x.status).includes(to)) throw new AppError(409, "TRANSITION_INVALID");
      const value = (k: keyof typeof RMA_FIELDS) => (k in b ? b[k] : x[RMA_FIELDS[k]]) as string | null;
      const need = (k: keyof typeof RMA_FIELDS) => { if (!String(value(k) ?? "").trim()) throw invalid(k, "REQUIRED"); };
      const day = await today(c);
      if (to !== x.status) {
        if (["approved", "shipped"].includes(to)) need("rmaNumber");
        if (to === "shipped") b.shippedOn ??= x.shipped_on ?? day;
        if (to === "received") b.receivedOn ??= x.received_on ?? day;
        if (to === "closed") {
          need("reaction"); need("costBearer");
          if (value("reaction") === "replaced") need("replacementSerial");
          if (value("reaction") === "credited") need("creditInvoiceId");
        }
        if (to === "rejected") need("costNote");
      }
      if (b.creditInvoiceId) {
        if (!(await c.query("SELECT 1 FROM supplier_invoice WHERE id = $1 AND supplier_id = $2 AND kind = 'credit_note' AND status NOT IN ('rejected', 'cancelled')", [b.creditInvoiceId, x.supplier_id])).rowCount) throw invalid("creditInvoiceId", "REFERENCE_INVALID");
        await linkDocuments(c, p, { type: "repair", id: o.id }, { type: "supplier_invoice", id: b.creditInvoiceId as string });
      }
      const keys = (Object.keys(RMA_FIELDS) as (keyof typeof RMA_FIELDS)[]).filter((k) => b[k] !== undefined);
      const { rows } = await c.query(`UPDATE repair_rma SET status = $2${keys.map((k, i) => `, ${RMA_FIELDS[k]} = $${i + 3}`).join("")} WHERE id = $1 RETURNING version`, [x.id, to, ...keys.map((k) => b[k])]);
      if (to !== x.status) await logEvent(c, p, o.id, "rma", `${x.item_name}: ${to}`);
      // Der Begleitschein liegt der Sendung bei und steht ab dem Versand fest
      if (to === "shipped" && x.status !== "shipped") await savePaper(c, p, "rma", x.id, { orderId: o.id }, await rmaPaper(c, p, x.id));
      return { version: rows[0].version, orderVersion: ["closed", "cancelled"].includes(o.status) ? o.version : await touch(c, o.id) };
    });
  });

  app.get("/api/v1/repair-rmas", {
    config: { permission: "repair.read" }, schema: meta("Alle Herstellervorgänge, offene zuerst nach Frist", { querystring: { type: "object", additionalProperties: false, properties: { scope: { type: "string", enum: ["open", "done"] } } } }),
  }, async (req) => {
    const done = (req.query as { scope?: string }).scope === "done";
    return { value: await db.asPrincipal(requirePrincipal(req), async (c) => (await c.query(
      `SELECT r.id, r.order_id AS "orderId", o.number AS "orderNumber", c.name AS "partnerName", b.name AS "supplierName", r.item_name AS "itemName", r.serial_number AS "serialNumber", r.rma_number AS "rmaNumber", r.status, r.advance, r.carrier, r.tracking_number AS "trackingNumber",
              r.shipped_on::text AS "shippedOn", r.due::text AS "dueOn", NOT $1::boolean AND r.due < d.today AS overdue, d.today - r.shipped_on AS days, r.reaction
       FROM (SELECT *, CASE WHEN status IN ('requested', 'approved') THEN return_due_on ELSE expected_on END AS due FROM repair_rma) r CROSS JOIN (SELECT (now() AT TIME ZONE 'Europe/Berlin')::date AS today) d
       JOIN repair_order o ON o.id = r.order_id JOIN business_partner c ON c.id = o.partner_id JOIN business_partner b ON b.id = r.supplier_id
       WHERE (r.status = ANY($2)) = $1::boolean ORDER BY CASE WHEN $1::boolean THEN NULL ELSE r.due END NULLS LAST, r.updated_at DESC, r.id LIMIT 500`, [done, RMA_DONE])).rows) };
  });
  for (const [path, kind, paper] of [["repair-rmas", "rma", rmaPaper], ["repair-loans", "loan", loanPaper]] as const)
    app.get(`/api/v1/${path}/:id/pdf`, { config: { permission: "repair.read" }, schema: meta(kind === "rma" ? "RMA-Begleitschein; ab dem Versand die festgeschriebene Fassung" : "Leihschein zur Unterschrift", { params: idParams }) }, async (req, reply) => {
      const p = requirePrincipal(req), id = idOf(req);
      const f = await db.asPrincipal(p, async (c) => {
        const stored = await readPaper(c, kind, id);
        if (stored) return stored;
        if (!(await c.query(`SELECT 1 FROM ${kind === "rma" ? "repair_rma" : "repair_loan"} WHERE id = $1`, [id])).rowCount) throw new AppError(404, "NOT_FOUND");
        const content = await paper(c, p, id);
        return { number: content.number, file: await renderPaper(content) };
      });
      return sendPdf(reply, f.number, f.file);
    });

  // ── Datenlöschung und Entsorgung ──
  app.post("/api/v1/repairs/:id/erasures", {
    config: write, schema: meta("Löschung oder Entsorgung beim Kunden anfragen; ohne Freigabe ist keine Durchführung möglich", { params: idParams, body: object({ action: { type: "string", enum: ["erase", "dispose", "erase_dispose"] }, subject: { type: "string", minLength: 1, maxLength: 300 }, method: line(500), oldPartId: uuid }, ["action", "subject"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { action: string; subject: string; method?: string; oldPartId?: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      if (["closed", "cancelled"].includes(o.status)) throw new AppError(409, "REPAIR_SETTLED");
      const { rows } = await c.query("INSERT INTO repair_erasure (tenant_id, order_id, old_part_id, action, subject, method) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, o.id, b.oldPartId ?? null, b.action, b.subject.trim(), b.method?.trim() ?? ""]);
      await logEvent(c, p, o.id, "erasure", `Angefragt: ${b.subject.trim()}`);
      return { id: rows[0].id, version: await touch(c, o.id) };
    }));
  });
  app.post("/api/v1/repair-erasures/:id/decision", {
    config: write, schema: meta("Schriftliche oder vor Ort erteilte Entscheidung des Kunden protokollieren; verlangt If-Match", { params: idParams, body: object({ decision: { type: "string", enum: ["accept", "reject"] }, name: line(200), note: noteSchema, channel: { type: "string", enum: ["onsite", "written"] } }, ["decision", "name", "channel"]) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { decision: "accept" | "reject"; name: string; note?: string; channel: "onsite" | "written" };
    return db.asPrincipal(p, async (c) => {
      const x = (await c.query("SELECT version FROM repair_erasure WHERE id = $1", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], x.version);
      return decideErasure(c, p, idOf(req), b);
    });
  });
  app.post("/api/v1/repair-erasures/:id/execute", {
    config: write, schema: meta("Durchgeführte Löschung oder Entsorgung mit Verfahren protokollieren; nur nach Freigabe (409 ERASURE_NOT_APPROVED). Verlangt If-Match", { params: idParams, body: object({ method: { type: "string", minLength: 1, maxLength: 500 }, note: noteSchema }, ["method"]) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { method: string; note?: string };
    requirePermission(p, "repair.release");
    if (!b.method.trim()) throw invalid("method", "REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const x = (await c.query("SELECT order_id, version, status, subject FROM repair_erasure WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], x.version);
      if (x.status !== "approved") throw new AppError(409, "ERASURE_NOT_APPROVED");
      await c.query("UPDATE repair_erasure SET status = 'done', method = $2, executed_note = $3, executed_at = now(), executed_by_name = $4 WHERE id = $1", [idOf(req), b.method.trim(), b.note?.trim() ?? "", await actorName(c, p)]);
      await logEvent(c, p, x.order_id, "erasure", `Durchgeführt: ${x.subject}`);
      return { status: "done", orderVersion: await touch(c, x.order_id) };
    });
  });
  app.post("/api/v1/repair-erasures/:id/withdraw", { config: write, schema: meta("Anfrage zurückziehen; verlangt If-Match", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const x = (await c.query("SELECT order_id, version FROM repair_erasure WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
    if (!x) throw new AppError(404, "NOT_FOUND");
    assertVersion(req.headers["if-match"], x.version);
    await c.query("UPDATE repair_erasure SET status = 'withdrawn' WHERE id = $1", [idOf(req)]);
    return { status: "withdrawn", orderVersion: await touch(c, x.order_id) };
  }));
}
