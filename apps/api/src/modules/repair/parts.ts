import type { FastifyInstance } from "fastify";
import { add, compare, FREE_BILLING, isPrice, isQuantity, isWhole, serialKey, subtract, type StockState } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import {
  amountSchema, batchId, book, findSerials, invalid, loadProduct, locationOfKind, noteSchema, nullableDay, once, priceSchema, quantitySchema, requirePermission, reserveStock, serialsSchema, suggestPicks, takeStock, today, type StockProduct,
} from "../supply/core.ts";
import { approval, documentOf, lockRepair, logEvent, releaseMaterial, requireOpen, touch, type RepairRow } from "./core.ts";
import { partsChanged } from "./continue.ts";
import { loanPaper, savePaper } from "./papers.ts";
import { partUnused, useParts, type Unused } from "./use-parts.ts";

// Teile, Altteile, Gerätetausch und Leihgeräte. Bestand bewegt ausschließlich die Buchungsfunktion des Lagers.

export interface Part { id: string; version: number; order_id: string; product_id: string; name: string; quantity: string; reserved: string; issued: string; requested: string; unused: string }
async function lockPart(c: Client, partId: string, ifMatch: string | undefined | null): Promise<{ part: Part; order: RepairRow }> {
  const orderId = (await c.query("SELECT order_id FROM repair_part WHERE id = $1", [partId])).rows[0]?.order_id;
  if (!orderId) throw new AppError(404, "NOT_FOUND");
  const order = await lockRepair(c, orderId, null);
  const part = (await c.query("SELECT id, version, order_id, product_id, name, quantity::text, reserved::text, issued::text, requested::text, unused::text FROM repair_part_state WHERE id = $1", [partId])).rows[0] as Part;
  if (ifMatch !== null) assertVersion(ifMatch, part.version);
  requireOpen(order);
  return { part, order };
}
const wholeForSerial = (product: StockProduct, quantity: string) => { if (!isQuantity(quantity) || (product.tracking === "serial" && !isWhole(quantity))) throw invalid("quantity"); };

/** Reserviert, was da ist, und meldet den Rest als Bedarf an den Einkauf. Wiederholen ist unschädlich. */
export async function coverPart(c: Client, p: Principal, order: RepairRow, partId: string): Promise<{ reserved: string; requested: string }> {
  const read = async () => (await c.query("SELECT product_id, quantity::text, reserved::text, issued::text, requested::text FROM repair_part_state WHERE id = $1", [partId])).rows[0] as Part;
  const before = await read(), product = await loadProduct(c, before.product_id);
  const missing = subtract(subtract(before.quantity, before.issued), before.reserved);
  let reserved = "0", requested = "0";
  if (compare(missing, "0") > 0) {
    reserved = await reserveStock(c, p, product, missing, { repairOrderId: order.id }, order.partner_id, documentOf(order, partId));
    const rest = subtract(subtract(missing, reserved), before.requested);
    if (compare(rest, "0") > 0) {
      requested = rest;
      await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, needed_on, supplier_id, source, repair_order_id, note) SELECT $1,$2,$3,$4,$5,$6,(SELECT supplier_id FROM product_supplier WHERE product_id = $2 AND NOT blocked ORDER BY preferred DESC, created_at LIMIT 1),'repair',$7,$8",
        [p.tenantId, product.id, product.name, rest, product.unit, order.promised_on, order.id, `Reparatur ${order.number}, ${order.device_name}`]);
    }
  }
  return { reserved, requested };
}

export async function planPart(c: Client, p: Principal, order: RepairRow, b: { productId: string; quantity: string; unitPrice?: string | undefined }): Promise<{ id: string; reserved: string; requested: string }> {
  requireOpen(order);
  const product = await loadProduct(c, b.productId);
  if (!product.stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
  wholeForSerial(product, b.quantity);
  if (b.unitPrice !== undefined) { requirePermission(p, "sales.write"); if (!isPrice(b.unitPrice)) throw invalid("unitPrice"); }
  // Ein zuvor nicht verwendetes Teil wird doch gebraucht: dieselbe Zeile gilt wieder
  const again = (await c.query("UPDATE repair_part SET quantity = $3, unused = 0, unused_reason = '', unused_at = NULL, unit_price = coalesce($4, unit_price) WHERE order_id = $1 AND product_id = $2 AND quantity = 0 RETURNING id", [order.id, product.id, b.quantity, b.unitPrice ?? null])).rows;
  const rows = again.length ? again : (await c.query("INSERT INTO repair_part (tenant_id, order_id, product_id, name, unit, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, order.id, product.id, product.name, product.unit, b.quantity, b.unitPrice ?? product.sales_price])).rows;
  const covered = await coverPart(c, p, order, rows[0].id);
  await logEvent(c, p, order.id, "part", `Geplant: ${b.quantity} ${product.unit} ${product.name}`);
  return { id: rows[0].id, ...covered };
}

export interface Issue { operationId: string; quantity: string; locationId: string; serials?: string[]; batch?: { number: string } }
/** Entnimmt ein Teil. Ohne gültige Freigabe des Kunden bleibt das Teil im Regal. */
export async function issuePart(c: Client, p: Principal, order: RepairRow, part: Part, b: Issue) {
  if (!["diagnosis", "parts", "in_repair"].includes(order.status)) throw new AppError(409, "STATE_INVALID");
  const a = await approval(c, order);
  if (!a.authorised) throw new AppError(409, a.overBudget ? "REPAIR_BUDGET" : "REPAIR_NOT_AUTHORISED");
  const product = await loadProduct(c, part.product_id);
  wholeForSerial(product, b.quantity);
  if (compare(b.quantity, subtract(part.quantity, part.issued)) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
  const serialIds = product.tracking === "serial" ? await findSerials(c, product.id, b.serials ?? [], b.quantity) : [];
  const batch = product.tracking === "batch" ? await batchId(c, p, product.id, b.batch) : null;
  const free = FREE_BILLING.includes(order.billing);
  const booked = await takeStock(c, p, {
    kind: free ? "issue_warranty" : "issue_service", product, quantity: b.quantity, locationId: b.locationId, batchId: batch, serialIds, demand: { repairOrderId: order.id }, partnerId: order.partner_id, document: documentOf(order, part.id),
    reason: free ? `Reparatur ${order.number}` : "", key: `repair:${b.operationId}`,
  });
  await logEvent(c, p, order.id, "part", `Entnommen: ${b.quantity} ${product.unit} ${product.name}`);
  return { movementIds: booked.map((m) => m.id), serialIds };
}

export const UNUSED_PROPS = { reason: noteSchema, quantity: quantitySchema, serials: serialsSchema } as const;
/** Auch für die App: Wiederholungen mit derselben operationId sind unschädlich */
export async function setUnused(c: Client, p: Principal, partId: string, b: Unused) {
  requirePermission(p, "stock.write");
  const { operationId, ...payload } = b;
  return once(c, p, operationId, "repair.unused", { part: partId, ...payload }, async () => {
    const { part, order } = await lockPart(c, partId, null), done = await partUnused(c, p, order, part, b);
    return { ...done, version: await partsChanged(c, p, order.id) };
  });
}

export async function repairPartRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });
  const object = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
  const op = (props: object, required: string[] = []) => object({ operationId: uuid, ...props }, ["operationId", ...required]);
  const line = (max: number) => ({ type: "string", maxLength: max }) as const;

  app.post("/api/v1/repairs/:id/parts", {
    config: write, schema: meta("Teil planen: vorhandener Bestand wird reserviert, der Rest als Bedarf an den Einkauf gemeldet", { params: idParams, body: object({ productId: uuid, quantity: quantitySchema, unitPrice: priceSchema }, ["productId", "quantity"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null), done = await planPart(c, p, o, req.body as { productId: string; quantity: string });
      return { ...done, version: await touch(c, o.id) };
    }));
  });
  app.patch("/api/v1/repair-parts/:id", { config: write, schema: meta("Menge oder Preis ändern; verlangt If-Match", { params: idParams, body: object({ quantity: quantitySchema, unitPrice: priceSchema }) }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { quantity?: string; unitPrice?: string };
    requirePermission(p, "stock.write");
    if (b.unitPrice !== undefined) { requirePermission(p, "sales.write"); if (!isPrice(b.unitPrice)) throw invalid("unitPrice"); }
    return db.asPrincipal(p, async (c) => {
      const { part, order } = await lockPart(c, idOf(req), req.headers["if-match"]), quantity = b.quantity ?? part.quantity;
      wholeForSerial(await loadProduct(c, part.product_id), quantity);
      if (compare(quantity, part.issued) < 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
      // Weniger Bedarf: Reservierung und Anforderung neu aufbauen, statt Reste stehen zu lassen
      if (compare(quantity, part.quantity) < 0) await releaseMaterial(c, p, order.id, part.product_id);
      await c.query("UPDATE repair_part SET quantity = $2, unit_price = coalesce($3, unit_price) WHERE id = $1", [part.id, quantity, b.unitPrice ?? null]);
      return { ...(await coverPart(c, p, order, part.id)), version: await partsChanged(c, p, order.id) };
    });
  });
  app.delete("/api/v1/repair-parts/:id", { config: write, schema: meta("Teil aus der Planung nehmen, solange nichts entnommen ist; verlangt If-Match", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.write");
    await db.asPrincipal(p, async (c) => {
      const { part, order } = await lockPart(c, idOf(req), req.headers["if-match"]);
      if (compare(part.issued, "0") > 0 || compare(part.unused, "0") > 0 || (await c.query("SELECT 1 FROM repair_old_part WHERE part_id = $1", [part.id])).rowCount) throw new AppError(409, "REPAIR_MATERIAL_ISSUED");
      await releaseMaterial(c, p, order.id, part.product_id);
      await c.query("DELETE FROM repair_part WHERE id = $1", [part.id]);
      await partsChanged(c, p, order.id);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/repair-parts/:id/cover", { config: write, schema: meta("Fehlende Menge erneut reservieren oder anfordern, z. B. nach dem Wareneingang", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.write");
    return db.asPrincipal(p, async (c) => { const { part, order } = await lockPart(c, idOf(req), null); return { ...(await coverPart(c, p, order, part.id)), version: await partsChanged(c, p, order.id) }; });
  });
  app.get("/api/v1/repair-parts/:id/sources", { config: write, schema: meta("Woher das Teil entnommen werden kann: zuerst die eigenen Reservierungen, dann freier Bestand", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const part = (await c.query("SELECT product_id, order_id, (quantity - issued)::text AS open FROM repair_part_state WHERE id = $1", [idOf(req)])).rows[0];
    if (!part) throw new AppError(404, "NOT_FOUND");
    const own = (await c.query(
      `SELECT r.location_id AS "locationId", l.code || ' · ' || l.name AS location, r.serial_id AS "serialId", s.number AS serial, b.number AS batch, r.open_quantity::text AS quantity, true AS reserved FROM stock_reservation r JOIN stock_location l ON l.id = r.location_id
       LEFT JOIN stock_serial s ON s.id = r.serial_id LEFT JOIN stock_batch b ON b.id = r.batch_id WHERE r.repair_order_id = $1 AND r.product_id = $2 AND r.open_quantity > 0 ORDER BY r.created_at`, [part.order_id, part.product_id])).rows;
    const picks = await suggestPicks(c, await loadProduct(c, part.product_id), "99999");
    const names = new Map((await c.query("SELECT id, code || ' · ' || name AS name FROM stock_location")).rows.map((r) => [r.id, r.name]));
    const serials = new Map((await c.query("SELECT id, number FROM stock_serial WHERE id = ANY($1)", [picks.map((x) => x.serialId).filter(Boolean)])).rows.map((r) => [r.id, r.number]));
    const batches = new Map((await c.query("SELECT id, number FROM stock_batch WHERE id = ANY($1)", [picks.map((x) => x.batchId).filter(Boolean)])).rows.map((r) => [r.id, r.number]));
    return { open: part.open, value: [...own, ...picks.map((x) => ({ locationId: x.locationId, location: names.get(x.locationId), serialId: x.serialId, serial: serials.get(x.serialId!) ?? null, batch: batches.get(x.batchId!) ?? null, quantity: x.quantity, reserved: false }))] };
  }));
  app.post("/api/v1/repair-parts/:id/issue", {
    config: write, schema: meta("Teil entnehmen; die operationId macht Wiederholungen unschädlich. Ohne Freigabe des Kunden: 409 REPAIR_NOT_AUTHORISED oder REPAIR_BUDGET", { params: idParams, body: op({ quantity: quantitySchema, locationId: uuid, serials: serialsSchema, batch: object({ number: line(100) }, ["number"]) }, ["quantity", "locationId"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Issue, { operationId, ...payload } = b;
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.issue", { part: idOf(req), ...payload }, async () => {
      const { part, order } = await lockPart(c, idOf(req), null), done = await issuePart(c, p, order, part, b);
      return { ...done, version: await partsChanged(c, p, order.id) };
    })));
  });
  app.post("/api/v1/repair-parts/:id/use", {
    config: write, schema: meta("Teil auf verwendet setzen: entnimmt den offenen Rest von selbst aus dem Zurückgelegten oder freiem Bestand. 409 PARTS_NOT_READY, wenn nichts da ist", { params: idParams, body: op({ quantity: quantitySchema }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, quantity } = req.body as { operationId: string; quantity?: string };
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.use", { part: idOf(req), quantity: quantity ?? null }, async () => {
      const { part, order } = await lockPart(c, idOf(req), null), done = await useParts(c, p, order, operationId, { partId: part.id, quantity });
      return { quantity: done.reduce((n, x) => add(n, x.quantity), "0"), serials: done.flatMap((x) => x.serials), version: await partsChanged(c, p, order.id) };
    })));
  });
  app.post("/api/v1/repair-parts/:id/unused", {
    config: write, schema: meta("Teil auf nicht verwendet setzen: Begründung ab 10 Zeichen, Ware geht ins Ersatzteillager, wird nicht berechnet", { params: idParams, body: op(UNUSED_PROPS, ["reason"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Unused;
    return reply.code(201).send(await db.asPrincipal(p, (c) => setUnused(c, p, idOf(req), b)));
  });
  app.post("/api/v1/repairs/:id/parts/issue-ready", {
    config: write, schema: meta("Alles entnehmen, was für die Reparatur bereitliegt, in einem Schritt; die operationId macht Wiederholungen unschädlich", { params: idParams, body: op({}) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId } = req.body as { operationId: string };
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.issue_ready", { order: idOf(req) }, async () => {
      const order = await lockRepair(c, idOf(req), null);
      requireOpen(order);
      const done = await useParts(c, p, order, operationId);
      return { issued: done.length, version: await partsChanged(c, p, order.id) };
    })));
  });
  app.post("/api/v1/repairs/:id/parts/return", {
    config: write, schema: meta("Entnommenes Teil zurücklegen", { params: idParams, body: op({ movementId: uuid, quantity: quantitySchema, locationId: uuid, state: { type: "string", enum: ["available", "blocked", "defective"] }, reason: noteSchema }, ["movementId", "quantity", "locationId"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; movementId: string; quantity: string; locationId: string; state?: StockState; reason?: string }, { operationId, ...payload } = b;
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.return", { order: idOf(req), ...payload }, async () => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      const m = (await c.query(
        `SELECT m.product_id, m.serial_id, m.batch_id, m.document_item_id, m.quantity::text AS quantity, m.unit_cost::text AS unit_cost, (SELECT coalesce(sum(quantity), 0)::text FROM stock_movement x WHERE x.origin_id = m.id AND x.kind = 'issue_return') AS returned FROM stock_movement m
         WHERE m.id = $1 AND m.document_type = 'repair' AND m.document_id = $2 AND m.kind IN ('issue_service', 'issue_warranty')`, [b.movementId, o.id])).rows[0];
      if (!m) throw new AppError(404, "NOT_FOUND");
      if (!isQuantity(b.quantity) || compare(b.quantity, subtract(m.quantity, m.returned)) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
      if (m.serial_id && (await c.query("SELECT 1 FROM repair_exchange e JOIN stock_serial s ON s.number = e.new_serial WHERE e.order_id = $1 AND s.id = $2", [o.id, m.serial_id])).rowCount) throw new AppError(409, "STATE_INVALID");
      const [done] = await book(c, p, [{
        kind: "issue_return", productId: m.product_id, quantity: b.quantity, to: { locationId: b.locationId, state: b.state ?? "available" }, serialId: m.serial_id, batchId: m.batch_id, partnerId: o.partner_id, unitCost: m.unit_cost, originId: b.movementId,
        document: documentOf(o, m.document_item_id), reason: b.reason ?? "", key: `repair:${operationId}`,
      }]);
      await logEvent(c, p, o.id, "part", `Zurückgelegt: ${b.quantity}`);
      return { movementId: done!.id, version: await touch(c, o.id) };
    })));
  });

  // ── Altteile ──
  app.post("/api/v1/repairs/:id/old-parts", {
    config: write, schema: meta("Ausgebautes Altteil dokumentieren", { params: idParams, body: object({ partId: uuid, name: { type: "string", minLength: 1, maxLength: 200 }, serialNumber: line(100), condition: line(1000), hasData: { type: "boolean" }, disposition: { type: "string", enum: ["customer", "supplier", "dispose", "keep"] }, returnDueOn: nullableDay, depositAmount: { ...amountSchema, type: ["string", "null"] } }, ["name", "disposition"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { partId?: string; name: string; serialNumber?: string; condition?: string; hasData?: boolean; disposition: string; returnDueOn?: string | null; depositAmount?: string | null };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      const { rows } = await c.query("INSERT INTO repair_old_part (tenant_id, order_id, part_id, name, serial_number, condition, has_data, disposition, return_due_on, deposit_amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        [p.tenantId, o.id, b.partId ?? null, b.name.trim(), b.serialNumber?.trim() ?? "", b.condition?.trim() ?? "", b.hasData ?? false, b.disposition, b.returnDueOn ?? null, b.depositAmount || null]);
      await logEvent(c, p, o.id, "part", `Altteil: ${b.name.trim()}`);
      return { id: rows[0].id, version: await touch(c, o.id) };
    }));
  });
  app.post("/api/v1/repair-old-parts/:id/settle", {
    config: write, schema: meta("Verbleib eines Altteils abschließen; ein Datenträger verlangt vorher die durchgeführte Löschung. Verlangt If-Match", { params: idParams, body: object({ note: noteSchema, disposition: { type: "string", enum: ["customer", "supplier", "dispose", "keep"] } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { note?: string; disposition?: string };
    return db.asPrincipal(p, async (c) => {
      const x = (await c.query("SELECT order_id, version FROM repair_old_part WHERE id = $1", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      const o = await lockRepair(c, x.order_id, null);
      assertVersion(req.headers["if-match"], x.version);
      if (["closed", "cancelled"].includes(o.status)) throw new AppError(409, "REPAIR_SETTLED");
      await c.query("UPDATE repair_old_part SET disposition = coalesce($2, disposition), settled_at = now(), settled_note = $3, settled_by_name = (SELECT display_name FROM app_user WHERE id = $4) WHERE id = $1", [idOf(req), b.disposition ?? null, b.note?.trim() ?? "", p.userId]);
      return { version: await touch(c, o.id) };
    });
  });

  // ── Gerätetausch ──
  app.post("/api/v1/repairs/:id/exchange", {
    config: write, schema: meta("Gerät tauschen: altes Gerät ausmustern, neues anlegen, Tauschbeziehung, Verträge und Wartungspläne übernehmen", { params: idParams, body: object({
      newSerial: { type: "string", minLength: 1, maxLength: 100 }, name: line(200), manufacturer: line(100), model: line(100), reason: { type: "string", minLength: 1, maxLength: 1000 }, consentBy: { type: "string", minLength: 1, maxLength: 200 }, dataMigrated: { type: "boolean" }, moveContracts: { type: "boolean" }, warrantyUntil: nullableDay,
    }, ["newSerial", "reason", "consentBy"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { newSerial: string; name?: string; manufacturer?: string; model?: string; reason: string; consentBy: string; dataMigrated?: boolean; moveContracts?: boolean; warrantyUntil?: string | null };
    requirePermission(p, "ci.write");
    for (const k of ["newSerial", "reason", "consentBy"] as const) if (!b[k].trim()) throw invalid(k, "REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      if (!["diagnosis", "parts", "in_repair", "external"].includes(o.status) || !o.ci_id) throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM repair_exchange WHERE order_id = $1", [o.id])).rowCount) throw new AppError(409, "DUPLICATE");
      const old = (await c.query("SELECT * FROM configuration_item WHERE id = $1 FOR UPDATE", [o.ci_id])).rows[0], serial = b.newSerial.trim();
      if (old.serial_number && serialKey(old.serial_number) === serialKey(serial)) throw invalid("newSerial", "SERIAL_DUPLICATE");
      // Stammt das neue Gerät aus dem eigenen Lager, bleibt die Verbindung zum Exemplar erhalten
      const stock = (await c.query(
        `SELECT s.id, s.warranty_until::text AS warranty, x.name, x.manufacturer, x.manufacturer_number FROM stock_movement m JOIN stock_serial s ON s.id = m.serial_id JOIN product x ON x.id = s.product_id
         WHERE m.document_type = 'repair' AND m.document_id = $1 AND m.kind IN ('issue_service', 'issue_warranty') AND s.status = 'installed' AND upper(regexp_replace(s.number, '\\s', '', 'g')) = $2 LIMIT 1`, [o.id, serialKey(serial)])).rows[0];
      const newId = (await c.query(
        `INSERT INTO configuration_item (tenant_id, partner_id, number, site_id, contact_id, name, type, status, manufacturer, model, serial_number, inventory_number, criticality, warranty_until, notes, secret_reference) VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [p.tenantId, o.partner_id, await nextNumber(c, "ci"), old.site_id, old.contact_id, b.name?.trim() || old.name, old.type, (b.manufacturer?.trim() || stock?.manufacturer || old.manufacturer).slice(0, 100), (b.model?.trim() || stock?.manufacturer_number || old.model).slice(0, 100), serial, old.inventory_number, old.criticality,
          b.warrantyUntil ?? stock?.warranty ?? null, old.notes, old.secret_reference])).rows[0].id as string;
      // Platz, Eigentum und Zuständigkeit gelten für das Ersatzgerät weiter
      await c.query("UPDATE configuration_item n SET room = x.room, ownership = x.ownership, ownership_until = x.ownership_until, steward_id = x.steward_id, replace_on = x.replace_on FROM configuration_item x WHERE n.id = $1 AND x.id = $2", [newId, o.ci_id]);
      if (stock) await c.query("INSERT INTO serial_asset (tenant_id, partner_id, serial_id, ci_id) VALUES ($1,$2,$3,$4)", [p.tenantId, o.partner_id, stock.id, newId]);
      await c.query("INSERT INTO ci_relation (tenant_id, partner_id, source_id, target_id, kind) VALUES ($1,$2,$3,$4,'replaces')", [p.tenantId, o.partner_id, newId, o.ci_id]);
      let moved = 0;
      if (b.moveContracts !== false) {
        moved = (await c.query("INSERT INTO contract_ci (tenant_id, partner_id, contract_id, ci_id) SELECT tenant_id, partner_id, contract_id, $2 FROM contract_ci WHERE ci_id = $1 ON CONFLICT DO NOTHING", [o.ci_id, newId])).rowCount ?? 0;
        await c.query("DELETE FROM contract_ci WHERE ci_id = $1", [o.ci_id]);
      }
      await c.query("UPDATE maintenance_plan SET ci_id = $2 WHERE ci_id = $1 AND trigger_kind <> 'meter'", [o.ci_id, newId]);
      // Zählerpläne beginnen am neuen Gerät von vorn, mit dessen erstem Zählerstand
      await c.query("UPDATE maintenance_plan SET ci_id = $2, next_meter = meter_interval WHERE ci_id = $1 AND trigger_kind = 'meter'", [o.ci_id, newId]);
      await withCiReason(c, { reason: `Ausgetauscht in Reparatur ${o.number}` }, () => c.query("UPDATE configuration_item SET status = 'retired', contact_id = NULL WHERE id = $1", [o.ci_id]));
      await c.query("INSERT INTO repair_exchange (tenant_id, partner_id, order_id, old_ci_id, new_ci_id, old_serial, new_serial, reason, consent_by, data_migrated, contracts_moved) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [p.tenantId, o.partner_id, o.id, o.ci_id, newId, o.serial_number || old.serial_number, serial, b.reason.trim(), b.consentBy.trim(), b.dataMigrated ?? false, moved]);
      await logEvent(c, p, o.id, "exchange", `${o.serial_number || old.serial_number} → ${serial}`);
      return { ciId: newId, contractsMoved: moved, version: await touch(c, o.id) };
    }));
  });

  // ── Leihgerät ──
  app.post("/api/v1/repairs/:id/loans", {
    config: write, schema: meta("Eigenes Gerät als Leihgerät ausgeben; der Bestand liegt bis zur Rückgabe gesperrt im Transit", { params: idParams, body: op({ serial: { type: "string", minLength: 1, maxLength: 100 }, dueOn: { type: "string", format: "date" }, conditionOut: line(1000), accessories: line(1000) }, ["serial", "dueOn"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; serial: string; dueOn: string; conditionOut?: string; accessories?: string }, { operationId, ...payload } = b;
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.loan", { order: idOf(req), ...payload }, async () => {
      const o = await lockRepair(c, idOf(req), null), on = await today(c);
      if (["handed_over", "closed", "cancelled"].includes(o.status)) throw new AppError(409, "REPAIR_SETTLED");
      if (b.dueOn < on) throw invalid("dueOn");
      const s = (await c.query("SELECT id, product_id, location_id, state FROM stock_serial WHERE upper(regexp_replace(number, '\\s', '', 'g')) = $1 AND status = 'in_stock' AND owner_id IS NULL ORDER BY state = 'available' DESC LIMIT 1 FOR UPDATE", [serialKey(b.serial)])).rows[0];
      if (!s) throw new AppError(409, "SERIAL_UNKNOWN");
      if (s.state !== "available") throw new AppError(409, "STOCK_INSUFFICIENT");
      const { rows } = await c.query("INSERT INTO repair_loan (tenant_id, order_id, serial_id, condition_out, accessories, issued_on, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, o.id, s.id, b.conditionOut?.trim() ?? "", b.accessories?.trim() ?? "", on, b.dueOn]);
      await book(c, p, [{ kind: "transfer", productId: s.product_id, quantity: "1", from: { locationId: s.location_id, state: "available" }, to: { locationId: await locationOfKind(c, "transit"), state: "blocked" }, serialId: s.id, partnerId: o.partner_id, document: documentOf(o), reason: "Leihgerät ausgegeben", key: `repair:${operationId}` }]);
      await logEvent(c, p, o.id, "loan", `Ausgegeben: ${b.serial.trim()}`);
      await savePaper(c, p, "loan", rows[0].id, { orderId: o.id }, await loanPaper(c, p, rows[0].id));
      return { id: rows[0].id, version: await touch(c, o.id) };
    })));
  });
  app.post("/api/v1/repair-loans/:id/return", {
    config: write, schema: meta("Leihgerät zurücknehmen", { params: idParams, body: op({ locationId: uuid, state: { type: "string", enum: ["available", "blocked", "defective"] }, conditionIn: line(1000) }, ["locationId"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; locationId: string; state?: StockState; conditionIn?: string }, { operationId, ...payload } = b;
    requirePermission(p, "stock.write");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "repair.loan_return", { loan: idOf(req), ...payload }, async () => {
      const l = (await c.query("SELECT l.id, l.order_id, l.returned_on, s.id AS serial_id, s.number, s.product_id, s.location_id, s.state FROM repair_loan l JOIN stock_serial s ON s.id = l.serial_id WHERE l.id = $1 FOR UPDATE OF l", [idOf(req)])).rows[0];
      if (!l) throw new AppError(404, "NOT_FOUND");
      if (l.returned_on) throw new AppError(409, "STATE_INVALID");
      const o = await lockRepair(c, l.order_id, null);
      await book(c, p, [{ kind: "transfer", productId: l.product_id, quantity: "1", from: { locationId: l.location_id, state: l.state }, to: { locationId: b.locationId, state: b.state ?? "available" }, serialId: l.serial_id, partnerId: o.partner_id, document: documentOf(o), reason: "Leihgerät zurück", key: `repair:${operationId}` }]);
      await c.query("UPDATE repair_loan SET returned_on = $2, condition_in = $3 WHERE id = $1", [l.id, await today(c), b.conditionIn?.trim() ?? ""]);
      await logEvent(c, p, o.id, "loan", `Zurück: ${l.number}`);
      return { version: await touch(c, o.id) };
    })));
  });
}
