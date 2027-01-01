import type { FastifyInstance } from "fastify";
import { ACCESS_DUTIES, BACKUP_DUTIES, isQuantity } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { remindPickup } from "../communication/notices.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { invalid, nullableDay, nullableUuid, quantitySchema, requirePermission } from "../supply/core.ts";
import { lockRepair, logEvent, requireOpen, touch, type RepairRow } from "./core.ts";
import { FOREIGN_TYPES, OPEN_TICKET, openTicket, type OpenTicket, wantsTicket } from "./intake.ts";
import { addChecks, takeIn } from "./orders.ts";
import { planPart } from "./parts.ts";

// Reparaturvorlagen, Nachbesserung, Abholerinnerung und Sammelannahme.

const object = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
const line = (max: number) => ({ type: "string", maxLength: max }) as const;
interface TemplateInput { name: string; diagnosis?: string; workSummary?: string; diagnosisChecks?: string; qualityChecks?: string; flatPrice?: string | null; active?: boolean; parts?: { productId: string; quantity: string }[] }
const TEMPLATE = object({
  name: { type: "string", minLength: 1, maxLength: 100 }, diagnosis: line(10_000), workSummary: line(10_000), diagnosisChecks: { ...line(5000), description: "je Zeile ein Prüfpunkt, ! am Anfang für Pflicht" }, qualityChecks: line(5000),
  flatPrice: { type: ["string", "null"], pattern: "^\\d{1,12}(\\.\\d{1,2})?$" }, active: { type: "boolean" }, parts: { type: "array", maxItems: 50, items: object({ productId: uuid, quantity: quantitySchema }, ["productId", "quantity"]) },
}, ["name"]);
const LIST = `SELECT t.id, t.version, t.name, t.diagnosis, t.work_summary AS "workSummary", t.diagnosis_checks AS "diagnosisChecks", t.quality_checks AS "qualityChecks", t.flat_price::text AS "flatPrice", t.active,
  coalesce((SELECT json_agg(json_build_object('productId', x.product_id, 'product', p.name, 'number', p.number, 'unit', p.unit, 'quantity', x.quantity::text) ORDER BY p.name) FROM repair_template_part x JOIN product p ON p.id = x.product_id WHERE x.template_id = t.id), '[]') AS parts FROM repair_template t`;
const checksOf = (text: string) => text.split("\n").map((x) => x.trim()).filter(Boolean).map((x) => ({ title: x.replace(/^!\s*/, "").slice(0, 300), required: x.startsWith("!") })).filter((x) => x.title);

async function saveTemplate(c: Client, p: Principal, id: string | null, b: TemplateInput): Promise<{ id: string; version: number }> {
  if (!b.name.trim()) throw invalid("name", "REQUIRED");
  if ((await c.query("SELECT 1 FROM repair_template WHERE lower(trim(name)) = lower($1) AND id IS DISTINCT FROM $2", [b.name.trim(), id])).rowCount) throw invalid("name", "DUPLICATE");
  const parts = b.parts ?? [];
  for (const [i, x] of parts.entries()) {
    if (!isQuantity(x.quantity)) throw invalid(`parts/${i}/quantity`);
    if (parts.findIndex((y) => y.productId === x.productId) !== i) throw invalid(`parts/${i}/productId`, "DUPLICATE");
    if (!(await c.query("SELECT 1 FROM product WHERE id = $1 AND stocked", [x.productId])).rowCount) throw invalid(`parts/${i}/productId`, "PRODUCT_NOT_STOCKED");
  }
  const values = [b.name.trim(), b.diagnosis?.trim() ?? "", b.workSummary?.trim() ?? "", b.diagnosisChecks?.trim() ?? "", b.qualityChecks?.trim() ?? "", b.flatPrice || null, b.active ?? true];
  const { rows } = id
    ? await c.query("UPDATE repair_template SET name = $1, diagnosis = $2, work_summary = $3, diagnosis_checks = $4, quality_checks = $5, flat_price = $6, active = $7 WHERE id = $8 RETURNING id, version", [...values, id])
    : await c.query("INSERT INTO repair_template (name, diagnosis, work_summary, diagnosis_checks, quality_checks, flat_price, active, tenant_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, version", [...values, p.tenantId]);
  await c.query("DELETE FROM repair_template_part WHERE template_id = $1", [rows[0].id]);
  for (const x of parts) await c.query("INSERT INTO repair_template_part (tenant_id, template_id, product_id, quantity) VALUES ($1,$2,$3,$4)", [p.tenantId, rows[0].id, x.productId, x.quantity]);
  return rows[0];
}

/** Übernimmt eine Vorlage. Was schon in der Reparatur steht, bleibt: Texte werden nur in leere Felder geschrieben, geplante Teile nicht verdoppelt. */
async function applyTemplate(c: Client, p: Principal, o: RepairRow, templateId: string) {
  requireOpen(o);
  const t = (await c.query(`${LIST} WHERE t.id = $1 AND t.active`, [templateId])).rows[0];
  if (!t) throw invalid("templateId", "REFERENCE_INVALID");
  if (t.parts.length) requirePermission(p, "stock.write");
  // Ein Festpreis ersetzt keine Vereinbarung, die der Kunde schon kennt
  const flat = t.flatPrice !== null && o.billing === "effort" && !(await c.query("SELECT 1 FROM repair_estimate WHERE order_id = $1 AND status IN ('sent', 'accepted')", [o.id])).rowCount;
  await c.query("UPDATE repair_order SET diagnosis = CASE WHEN trim(diagnosis) = '' THEN $2 ELSE diagnosis END, work_summary = CASE WHEN trim(work_summary) = '' THEN $3 ELSE work_summary END, billing = CASE WHEN $4 THEN 'flat' ELSE billing END, flat_price = CASE WHEN $4 THEN $5::numeric ELSE flat_price END WHERE id = $1",
    [o.id, t.diagnosis, t.workSummary, flat, t.flatPrice]);
  const known = new Set((await c.query("SELECT phase || ':' || lower(title) AS k FROM repair_check WHERE order_id = $1", [o.id])).rows.map((r) => r.k as string));
  for (const [phase, text] of [["diagnosis", t.diagnosisChecks], ["quality", t.qualityChecks]] as const) {
    const items = checksOf(text).filter((x) => !known.has(`${phase}:${x.title.toLowerCase()}`));
    if (items.length) await addChecks(c, p, o.id, { phase, items });
  }
  const planned = new Set((await c.query("SELECT product_id FROM repair_part WHERE order_id = $1", [o.id])).rows.map((r) => r.product_id as string));
  let added = 0;
  for (const x of t.parts as { productId: string; quantity: string }[]) if (!planned.has(x.productId)) { await planPart(c, p, o, x); added++; }
  await logEvent(c, p, o.id, "template", t.name);
  return { version: await touch(c, o.id), parts: added, partsSkipped: t.parts.length - added, flatPrice: flat };
}

/** Frühere, fertige Reparatur desselben Geräts innerhalb der eingestellten Monate. Ob der Mangel derselbe ist, entscheidet ein Mensch. */
export async function reworkState(c: Client, o: RepairRow) {
  const q = async (condition: string, value: unknown) => (await c.query(
    `SELECT x.id, x.number, x.work_summary AS "workSummary", (x.finished_at AT TIME ZONE 'Europe/Berlin')::date::text AS "finishedOn" FROM repair_order x, repair_settings s WHERE ${condition} ORDER BY x.finished_at DESC LIMIT 1`, [value, o.id])).rows[0] ?? null;
  if (o.rework_of_id) return { reworkOf: await q("x.id = $1 AND x.id <> $2", o.rework_of_id), reworkCandidate: null };
  const candidate = o.ci_id && !["ready", "handed_over", "closed", "cancelled"].includes(o.status)
    ? await q("x.ci_id = $1 AND x.id <> $2 AND x.status IN ('handed_over', 'closed') AND x.outcome = 'repaired' AND x.finished_at > now() - make_interval(months => s.rework_months)", o.ci_id) : null;
  return { reworkOf: null, reworkCandidate: candidate };
}

interface BatchItem { ciId?: string | null; deviceName: string; manufacturer?: string; model?: string; serialNumber?: string; serialMissingReason?: string; symptom?: string; accessories?: string; condition?: string }
interface Batch { partnerId: string; contactId?: string | null; siteId?: string | null; deviceType: (typeof FOREIGN_TYPES)[number]; managed?: boolean; backupDuty?: string | null; accessDuty?: string | null; storagePlace?: string; promisedOn?: string | null; receive?: boolean; openTicket?: OpenTicket; items: BatchItem[] }

export async function repairExtraRoutes(app: FastifyInstance, { db, odata, config }: { db: Database; odata: ODataService; config: Config }) {
  const read = { permission: "repair.read" }, write = { permission: "repair.write" }, manage = { permission: "repair.release" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });

  app.get("/api/v1/repair-templates", { config: read, schema: meta("Reparaturvorlagen mit Teilen, aktive zuerst") }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return { value: (await db.asPrincipal(p, (c) => c.query(`${LIST} ORDER BY t.active DESC, lower(t.name)`))).rows };
  });
  app.post("/api/v1/repair-templates", { config: manage, schema: meta("Reparaturvorlage anlegen", { body: TEMPLATE }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => saveTemplate(c, p, null, req.body as TemplateInput)));
  });
  app.put("/api/v1/repair-templates/:id", { config: manage, schema: meta("Reparaturvorlage ändern; verlangt If-Match. Bereits übernommene Angaben bleiben", { params: idParams, body: TEMPLATE }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT version FROM repair_template WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], t.version);
      return saveTemplate(c, p, idOf(req), req.body as TemplateInput);
    });
  });
  app.post("/api/v1/repairs/:id/template", {
    config: write, schema: meta("Vorlage übernehmen: plant Teile, ergänzt Prüfpunkte und füllt leere Texte; verlangt If-Match", { params: idParams, body: object({ templateId: uuid }, ["templateId"]) }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => applyTemplate(c, p, await lockRepair(c, idOf(req), req.headers["if-match"]), (req.body as { templateId: string }).templateId));
  });

  app.post("/api/v1/repairs/:id/rework", {
    config: write, schema: meta("Als Nachbesserung zu einer früheren Reparatur desselben Kunden führen (ohne Berechnung) oder das zurücknehmen; verlangt If-Match", { params: idParams, body: object({ orderId: nullableUuid }, ["orderId"]) }),
  }, async (req) => {
    const p = requirePrincipal(req), { orderId } = req.body as { orderId: string | null };
    return db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), req.headers["if-match"]);
      requireOpen(o);
      if (orderId) {
        const first = (await c.query("SELECT number FROM repair_order WHERE id = $1 AND partner_id = $2 AND id <> $3 AND status IN ('handed_over', 'closed')", [orderId, o.partner_id, o.id])).rows[0];
        if (!first) throw invalid("orderId", "REFERENCE_INVALID");
        await c.query("UPDATE repair_order SET rework_of_id = $2, billing = 'warranty', billing_reason = $3 WHERE id = $1", [o.id, orderId, `Nachbesserung zu ${first.number}`]);
        await logEvent(c, p, o.id, "rework", first.number);
      } else if (o.rework_of_id) {
        // Eine inzwischen anders gewählte Abrechnung bleibt
        await c.query("UPDATE repair_order SET rework_of_id = NULL, billing_reason = '', billing = CASE WHEN billing = 'warranty' THEN 'effort' ELSE billing END WHERE id = $1", [o.id]);
        await logEvent(c, p, o.id, "rework", "Keine Nachbesserung");
      }
      return { version: await touch(c, o.id) };
    });
  });

  app.post("/api/v1/repairs/:id/pickup-reminder", { config: write, schema: meta("Kunden sofort an die Abholung erinnern; ohne E-Mail-Adresse oder bei ausgeschaltetem Versand abgelehnt", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      const result = await remindPickup(c, config, o.id);
      if (result !== "sent") throw new AppError(409, { not_ready: "STATE_INVALID", no_recipient: "REPAIR_NO_RECIPIENT", mail_off: "REPAIR_MAIL_OFF" }[result]);
      await logEvent(c, p, o.id, "reminder", "Von Hand");
      return { version: await touch(c, o.id) };
    });
  });

  app.post("/api/v1/repairs/batch", {
    config: write, schema: meta("Sammelannahme: bis zu 50 Geräte eines Kunden in einem Zug, je Gerät eine Reparatur und auf Wunsch ein gemeinsames Ticket. Ist eine Angabe falsch, entsteht nichts", {
      body: object({
        partnerId: uuid, contactId: nullableUuid, siteId: nullableUuid, deviceType: { type: "string", enum: FOREIGN_TYPES }, managed: { type: "boolean" }, backupDuty: { enum: [...BACKUP_DUTIES, null] }, accessDuty: { enum: [...ACCESS_DUTIES, null] },
        storagePlace: line(100), promisedOn: nullableDay, receive: { type: "boolean" }, openTicket: OPEN_TICKET,
        items: { type: "array", minItems: 1, maxItems: 50, items: object({ ciId: nullableUuid, deviceName: { type: "string", minLength: 1, maxLength: 200 }, manufacturer: line(100), model: line(100), serialNumber: line(100), serialMissingReason: line(300), symptom: line(5000), accessories: line(2000), condition: line(5000) }, ["deviceName"]) },
      }, ["partnerId", "deviceType", "items"]),
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { items, openTicket: withTicket, deviceType, managed, receive, ...common } = req.body as Batch;
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const place = { partnerId: common.partnerId, siteId: common.siteId ?? null, contactId: common.contactId ?? null };
      const taskId = await wantsTicket(c, p, common.partnerId, withTicket) ? await openTicket(odata, c, p, { ...place, name: items.length === 1 ? items[0]!.deviceName : `${items.length} Geräte`, symptom: items.map((x) => `${x.deviceName}${x.serialNumber ? ` (${x.serialNumber})` : ""}: ${x.symptom ?? ""}`).join("\n").slice(0, 10_000) }) : null;
      const value: { id: string; number: string }[] = [];
      for (const [i, x] of items.entries())
        try {
          const made = await takeIn(odata, c, p, { ...common, ...x, ...(taskId ? { taskId } : {}), device: { type: deviceType, managed: managed ?? false }, receive: receive ?? false });
          value.push({ id: made.id, number: made.number });
        } catch (e) {
          // Die Meldung soll am richtigen Gerät erscheinen
          if (e instanceof AppError && e.issues.length) throw validationError(e.issues.map((y) => ({ ...y, field: y.field in common ? y.field : `items/${i}/${y.field}` })));
          if (e instanceof AppError) throw new AppError(e.status, e.code, { hint: x.deviceName });
          throw e;
        }
      return { value, taskId };
    }));
  });
}
