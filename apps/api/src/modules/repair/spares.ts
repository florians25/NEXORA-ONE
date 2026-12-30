import type { FastifyInstance } from "fastify";
import { isQuantity } from "@nexora/domain";
import { ESTIMATE_BILLING } from "./core.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { invalid, loadProduct, nullableUuid } from "../supply/core.ts";

// Ersatzteilkatalog und Einstellungen der Werkstatt

interface SpareInput { productId: string; category?: string; note?: string; depositAmount?: string | null; returnRequired?: boolean; active?: boolean; models: { manufacturer: string; model: string; quantity?: string }[]; alternatives?: { id: string; note?: string }[] }
async function writeLists(c: Client, p: Principal, id: string, b: SpareInput) {
  await c.query("DELETE FROM spare_part_model WHERE spare_part_id = $1", [id]);
  for (const [i, m] of b.models.entries()) {
    if (!m.manufacturer.trim() || !m.model.trim()) throw invalid(`models/${i}/model`, "REQUIRED");
    if (m.quantity && !isQuantity(m.quantity)) throw invalid(`models/${i}/quantity`);
    await c.query("INSERT INTO spare_part_model (tenant_id, spare_part_id, manufacturer, model, quantity) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, id, m.manufacturer.trim(), m.model.trim(), m.quantity ?? "1"]);
  }
  await c.query("DELETE FROM spare_part_alternative WHERE spare_part_id = $1", [id]);
  for (const a of b.alternatives ?? []) {
    if (a.id === id) throw invalid("alternatives");
    await c.query("INSERT INTO spare_part_alternative (tenant_id, spare_part_id, alternative_id, note) VALUES ($1,$2,$3,$4)", [p.tenantId, id, a.id, a.note?.trim() ?? ""]);
  }
}
const amount = { type: ["string", "null"], pattern: "^\\d{1,10}(\\.\\d{1,4})?$" } as const;

export async function spareRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "repair.read" }, write = { permission: "product.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });
  const text = (max: number) => ({ type: "string", maxLength: max }) as const;
  const body = {
    type: "object", additionalProperties: false, required: ["productId", "models"], properties: {
      productId: uuid, category: text(100), note: text(2000), depositAmount: amount, returnRequired: { type: "boolean" }, active: { type: "boolean" },
      models: { type: "array", maxItems: 200, items: { type: "object", additionalProperties: false, required: ["manufacturer", "model"], properties: { manufacturer: text(100), model: text(100), quantity: text(20) } } },
      alternatives: { type: "array", maxItems: 50, items: { type: "object", additionalProperties: false, required: ["id"], properties: { id: uuid, note: text(300) } } } },
  };
  const values = (b: SpareInput) => [b.category?.trim() ?? "", b.note?.trim() ?? "", b.depositAmount || null, b.returnRequired ?? false, b.active ?? true];

  app.get("/api/v1/spare-parts/compatible", { config: read, schema: meta("Passende Ersatzteile zu Hersteller und Modell, mit Alternativen und verfügbarem Bestand", { querystring: { type: "object", additionalProperties: false, required: ["manufacturer", "model"], properties: { manufacturer: text(100), model: text(100) } } }) }, async (req) => {
    const p = requirePrincipal(req), q = req.query as { manufacturer: string; model: string };
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(
      `SELECT s.id, s.product_id AS "productId", s.number, s.name, s.category, s.unit, s.sales_price::text AS "salesPrice", s.available::text, m.quantity::text, s.return_required AS "returnRequired",
              ARRAY(SELECT json_build_object('id', x.id, 'productId', x.product_id, 'number', x.number, 'name', x.name, 'available', x.available::text, 'note', a.note) FROM spare_part_alternative a JOIN spare_part_list x ON x.id = a.alternative_id AND x.active WHERE a.spare_part_id = s.id ORDER BY x.name) AS alternatives
       FROM spare_part_model m JOIN spare_part_list s ON s.id = m.spare_part_id AND s.active WHERE lower(trim(m.manufacturer)) = lower(trim($1)) AND lower(trim(m.model)) = lower(trim($2)) ORDER BY s.category, s.name`, [q.manufacturer, q.model])).rows }));
  });
  app.get("/api/v1/spare-parts/:id", { config: read, schema: meta("Ersatzteil mit passenden Modellen, Alternativen und letzten Einbauten", { params: idParams }) }, async (req, reply) => {
    const row = await db.asPrincipal(requirePrincipal(req), async (c) => {
      const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      const [s] = await q(`SELECT id, version, product_id AS "productId", number, name, manufacturer, unit, sales_price::text AS "salesPrice", category, note, deposit_amount::text AS "depositAmount", return_required AS "returnRequired", active, available::text FROM spare_part_list WHERE id = $1`);
      if (!s) throw new AppError(404, "NOT_FOUND");
      return {
        ...s, models: await q("SELECT manufacturer, model, quantity::text FROM spare_part_model WHERE spare_part_id = $1 ORDER BY manufacturer, model"),
        alternatives: await q("SELECT x.id, x.number, x.name, x.available::text, a.note FROM spare_part_alternative a JOIN spare_part_list x ON x.id = a.alternative_id WHERE a.spare_part_id = $1 ORDER BY x.name"),
        usage: await q(`SELECT o.id, o.number, o.device_name AS device, r.issued::text AS quantity, o.created_at AS "createdAt" FROM repair_part_state r JOIN repair_order o ON o.id = r.order_id JOIN spare_part s ON s.product_id = r.product_id WHERE s.id = $1 AND r.issued > 0 ORDER BY o.created_at DESC LIMIT 20`),
      };
    });
    return reply.header("etag", `W/"${row.version}"`).send(row);
  });
  app.post("/api/v1/spare-parts", { config: write, schema: meta("Artikel als Ersatzteil mit passenden Modellen führen", { body }) }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as SpareInput;
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      if (!(await loadProduct(c, b.productId)).stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
      const { rows } = await c.query("INSERT INTO spare_part (tenant_id, product_id, category, note, deposit_amount, return_required, active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, version", [p.tenantId, b.productId, ...values(b)]);
      await c.query("UPDATE product SET material_type = 'spare' WHERE id = $1 AND material_type <> 'spare'", [b.productId]);
      await writeLists(c, p, rows[0].id, b);
      return rows[0];
    }));
  });
  app.put("/api/v1/spare-parts/:id", { config: write, schema: meta("Ersatzteil ändern, Modelle und Alternativen vollständig ersetzen; der Artikel bleibt. Verlangt If-Match", { params: idParams, body }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as SpareInput;
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT version FROM spare_part WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!s) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], s.version);
      const { rows } = await c.query("UPDATE spare_part SET category = $2, note = $3, deposit_amount = $4, return_required = $5, active = $6 WHERE id = $1 RETURNING version", [idOf(req), ...values(b)]);
      await writeLists(c, p, idOf(req), b);
      return rows[0];
    });
  });

  app.get("/api/v1/repair-settings", { config: read, schema: meta("Einstellungen der Werkstatt; der Kostensatz nur mit internen Verkaufswerten") }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    const s = (await db.asPrincipal(p, (c) => c.query(`SELECT version, diagnosis_fee::text AS "diagnosisFee", labor_rate::text AS "laborRate", labor_cost_rate::text AS "laborCostRate", estimate_valid_days AS "estimateValidDays", pickup_reminder_days AS "pickupReminderDays", rework_months AS "reworkMonths", estimate_billing AS "estimateBilling", spare_location_id AS "spareLocationId", intake_ticket AS "intakeTicket",
      labor_product_id AS "laborProductId", coalesce((SELECT name FROM product WHERE id = labor_product_id), '') AS "laborProductName", diagnosis_product_id AS "diagnosisProductId", coalesce((SELECT name FROM product WHERE id = diagnosis_product_id), '') AS "diagnosisProductName" FROM repair_settings`))).rows[0];
    if (!p.permissions.has("sales.internal")) delete s.laborCostRate;
    return reply.header("etag", `W/"${s.version}"`).send(s);
  });
  app.patch("/api/v1/repair-settings", {
    config: { permission: "tenant.write" }, schema: meta("Einstellungen der Werkstatt ändern; verlangt If-Match", { body: { type: "object", additionalProperties: false, minProperties: 1, properties: { diagnosisFee: { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" }, laborRate: amount, laborCostRate: amount, estimateValidDays: { type: "integer", minimum: 1, maximum: 180 }, pickupReminderDays: { type: ["integer", "null"], minimum: 1, maximum: 90 }, reworkMonths: { type: "integer", minimum: 1, maximum: 60 }, estimateBilling: { type: "string", enum: ESTIMATE_BILLING }, spareLocationId: nullableUuid, intakeTicket: { type: "string", enum: ["company", "always", "never"] }, laborProductId: nullableUuid, diagnosisProductId: nullableUuid } } }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Record<string, string | number | null>;
    const columns: Record<string, string> = { diagnosisFee: "diagnosis_fee", laborRate: "labor_rate", laborCostRate: "labor_cost_rate", estimateValidDays: "estimate_valid_days", pickupReminderDays: "pickup_reminder_days", reworkMonths: "rework_months", estimateBilling: "estimate_billing", spareLocationId: "spare_location_id", intakeTicket: "intake_ticket", laborProductId: "labor_product_id", diagnosisProductId: "diagnosis_product_id" };
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT version FROM repair_settings FOR UPDATE")).rows[0], keys = Object.keys(b);
      assertVersion(req.headers["if-match"], s.version);
      const product = async (key: string) => (b[key] ? (await c.query("SELECT kind, unit_code FROM product WHERE id = $1 AND active", [b[key]])).rows[0] : null) as { kind: string; unit_code: string } | null | undefined;
      if (b.spareLocationId && !(await c.query("SELECT 1 FROM stock_location WHERE id = $1 AND active AND kind NOT IN ('transit', 'quarantine')", [b.spareLocationId])).rowCount) throw invalid("spareLocationId");
      const labor = await product("laborProductId");
      if (labor === undefined || (labor && (labor.kind !== "service" || labor.unit_code !== "HUR"))) throw invalid("laborProductId", "REPAIR_LABOR_PRODUCT");
      if (await product("diagnosisProductId") === undefined) throw invalid("diagnosisProductId", "ESTIMATE_PRODUCT_REQUIRED");
      return (await c.query(`UPDATE repair_settings SET ${keys.map((k, i) => `${columns[k]} = $${i + 1}`).join(", ")} RETURNING version`, keys.map((k) => (b[k] === "" ? null : b[k])))).rows[0];
    });
  });
}
