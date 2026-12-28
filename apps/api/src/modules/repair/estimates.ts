import type { FastifyInstance } from "fastify";
import { add, addDays, isPrice, isQuantity, lineAmount, salesTotals, type TaxClass } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertOnlineContract } from "../consumer.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { idOf, idParams } from "../rest.ts";
import { invalid, noteSchema, nullableDay, priceSchema, quantitySchema, today } from "../supply/core.ts";
import { approval, changeStatus, costLines, laborRate, loadRepair, lockRepair, logEvent, touch, type RepairRow } from "./core.ts";
import { informRepair } from "./overrun.ts";
import { estimatePaper, readPaper, savePaper, sendPdf } from "./papers.ts";

// Kostenvoranschlag: jede Fassung ist mit ihrem PDF festgeschrieben, die Entscheidung hängt an dessen Prüfsumme.

export interface EstimateItem { kind: "labor" | "part" | "flat" | "charge"; name: string; quantity: string; unit?: string; unitPrice: string; taxClass?: TaxClass }
export async function sendEstimate(c: Client, p: Principal, o: RepairRow, b: { items: EstimateItem[]; note?: string | undefined; validUntil?: string | null | undefined }): Promise<{ id: string; revision: number; version: number }> {
  if (!["diagnosis", "waiting_approval", "parts", "in_repair"].includes(o.status)) throw new AppError(409, "STATE_INVALID");
  if (!o.diagnosis.trim()) throw invalid("diagnosis", "REQUIRED");
  if (!b.items.length) throw new AppError(422, "REPAIR_ESTIMATE_EMPTY");
  const day = await today(c), validUntil = b.validUntil ?? addDays(day, (await c.query("SELECT estimate_valid_days AS n FROM repair_settings")).rows[0].n);
  if (validUntil < day) throw invalid("validUntil");
  for (const [i, x] of b.items.entries()) {
    if (!x.name.trim()) throw invalid(`items/${i}/name`, "REQUIRED");
    if (!isQuantity(x.quantity)) throw invalid(`items/${i}/quantity`);
    if (!isPrice(x.unitPrice)) throw invalid(`items/${i}/unitPrice`);
  }
  const t = salesTotals(b.items.map((x) => ({ kind: "item", quantity: x.quantity, unitPrice: x.unitPrice, discountPercent: "0", taxClass: x.taxClass ?? "standard", unitCost: null, optional: false, selected: true })), "0", day, await smallBusinessOn(c, day));
  await c.query("UPDATE repair_estimate SET status = 'superseded' WHERE order_id = $1 AND status = 'sent'", [o.id]);
  const { rows } = await c.query(
    `INSERT INTO repair_estimate (tenant_id, order_id, revision, note, valid_until, net_total, tax_total, gross_total) SELECT $1,$2,(SELECT coalesce(max(revision), 0) + 1 FROM repair_estimate WHERE order_id = $2),$3,$4,$5,$6,$7 RETURNING id, revision`,
    [p.tenantId, o.id, b.note?.trim() ?? "", validUntil, t.net, t.tax, t.gross]);
  for (const [i, x] of b.items.entries())
    await c.query("INSERT INTO repair_estimate_item (tenant_id, estimate_id, position, kind, name, quantity, unit, unit_price, net_amount, tax_class) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [p.tenantId, rows[0].id, i + 1, x.kind, x.name.trim(), x.quantity, x.unit?.trim() || "Stück", x.unitPrice, lineAmount(x.quantity, x.unitPrice), x.taxClass ?? "standard"]);
  await savePaper(c, p, "estimate", rows[0].id, { orderId: o.id }, await estimatePaper(c, p, rows[0].id));
  await logEvent(c, p, o.id, "estimate", `Fassung ${rows[0].revision}`);
  const version = o.status === "waiting_approval" ? await touch(c, o.id) : await changeStatus(c, p, o, { status: "waiting_approval" });
  return { id: rows[0].id, revision: rows[0].revision, version };
}

export interface Decision { decision: "accept" | "reject"; name: string; note?: string | undefined; sha256: string; channel: "portal" | "link" | "onsite" | "phone" | "written" }
/** Entscheidung über genau die Fassung mit der genannten Prüfsumme. Danach geht der Auftrag von selbst weiter. */
export async function decideEstimate(c: Client, p: Principal, estimateId: string, d: Decision): Promise<{ status: string; orderId: string }> {
  const found = (await c.query("SELECT order_id FROM repair_estimate WHERE id = $1", [estimateId])).rows[0];
  if (!found) throw new AppError(404, "NOT_FOUND");
  const o = await lockRepair(c, found.order_id, null);
  const e = (await c.query("SELECT id, status, revision, valid_until::text AS valid FROM repair_estimate WHERE id = $1 FOR UPDATE", [estimateId])).rows[0];
  if (!d.name.trim()) throw invalid("name", "REQUIRED");
  if (e.status !== "sent") throw new AppError(409, "ESTIMATE_FINAL");
  if (d.decision === "accept" && e.valid < (await today(c))) throw new AppError(409, "ESTIMATE_EXPIRED");
  if ((await readPaper(c, "estimate", estimateId))?.sha256 !== d.sha256) throw new AppError(409, "ESTIMATE_OUTDATED");
  if (d.decision === "accept" && (d.channel === "portal" || d.channel === "link")) await assertOnlineContract(c, o.partner_id);
  const status = d.decision === "accept" ? "accepted" : "rejected";
  // Eine neue Annahme löst die vorige ab; so gilt immer genau eine Freigabe
  if (d.decision === "accept") await c.query("UPDATE repair_estimate SET status = 'superseded' WHERE order_id = $1 AND status = 'accepted'", [o.id]);
  await c.query("INSERT INTO repair_estimate_decision (tenant_id, estimate_id, decision, name, note, channel, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, estimateId, d.decision, d.name.trim(), d.note?.trim() ?? "", d.channel, d.sha256]);
  await c.query("UPDATE repair_estimate SET status = $2 WHERE id = $1", [estimateId, status]);
  await logEvent(c, p, o.id, "decision", `Fassung ${e.revision}: ${d.decision === "accept" ? "angenommen" : "abgelehnt"} von ${d.name.trim()}`);
  if (o.status === "waiting_approval") {
    const openParts = (await c.query("SELECT 1 FROM repair_part_state WHERE order_id = $1 AND issued < quantity LIMIT 1", [o.id])).rowCount;
    const to = d.decision === "reject" ? "diagnosis" : openParts ? "parts" : "in_repair";
    // Der Kunde entscheidet, den Folgeschritt führt der Server aus: Reicht die Freigabe nicht, bleibt der Auftrag stehen und die Technik klärt es
    const system: Principal = { ...p, permissions: new Set(["repair.write"]) };
    const { authorised } = await approval(c, o);
    if (d.decision === "reject" || authorised) await changeStatus(c, system, o, { status: to, note: d.note });
    else await touch(c, o.id);
  } else await touch(c, o.id);
  return { status, orderId: o.id };
}

export async function repairEstimateRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "repair.read" }, write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });
  app.get("/api/v1/repairs/:id/estimate-draft", { config: write, schema: meta("Vorschlag für den Voranschlag aus erfasster Zeit, geplanten Teilen und Kosten", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const o = await loadRepair(c, idOf(req)), lines = await costLines(c, o), { rate } = await laborRate(c, o, p.userId, await today(c));
      const items = lines.map((l) => ({ kind: l.kind === "diagnosis" ? "charge" : l.kind, name: l.name, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, taxClass: l.taxClass }));
      // Die Arbeit steht zum Zeitpunkt des Voranschlags noch bevor
      if (o.billing === "effort" && !lines.some((l) => l.kind === "labor")) items.unshift({ kind: "labor", name: "Werkstattarbeit", quantity: "1", unit: "Std.", unitPrice: rate ?? "0", taxClass: "standard" });
      return { items, net: add("0", ...items.map((i) => lineAmount(i.quantity, i.unitPrice))), hourlyRate: rate };
    });
  });
  app.post("/api/v1/repairs/:id/estimates", {
    config: write, schema: meta("Kostenvoranschlag als unveränderliche Fassung ausstellen; der Auftrag wartet danach auf die Freigabe. Eine offene Fassung wird ersetzt. Verlangt If-Match", { params: idParams, body: {
      type: "object", additionalProperties: false, required: ["items"], properties: { note: noteSchema, validUntil: nullableDay, items: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["kind", "name", "quantity", "unitPrice"], properties: {
        kind: { type: "string", enum: ["labor", "part", "flat", "charge"] }, name: { type: "string", maxLength: 200 }, quantity: quantitySchema, unit: { type: "string", maxLength: 20 }, unitPrice: priceSchema, taxClass: { type: "string", enum: ["standard", "reduced", "exempt"] } } } } } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => sendEstimate(c, p, await lockRepair(c, idOf(req), req.headers["if-match"]), req.body as { items: EstimateItem[] })));
  });
  app.post("/api/v1/repairs/:id/estimate-overrun/informed", {
    config: write, schema: meta("Festhalten, dass der Kunde über den Mehraufwand gegenüber dem angenommenen Voranschlag informiert ist; mit Zeitpunkt, Person und Betrag. Verschickt nichts. Verlangt If-Match", { params: idParams, body: { type: ["object", "null"], additionalProperties: false, properties: { note: noteSchema } } }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), req.headers["if-match"]);
      await informRepair(c, p, o, (req.body as { note?: string } | null)?.note ?? "");
      await logEvent(c, p, o.id, "estimate", "Kunde über den Mehraufwand informiert");
      return { version: await touch(c, o.id) };
    });
  });
  app.get("/api/v1/repair-estimates/:id/pdf", { config: read, schema: meta("Voranschlag als PDF, genau die ausgestellte Fassung", { params: idParams }) }, async (req, reply) => {
    const file = await db.asPrincipal(requirePrincipal(req), (c) => readPaper(c, "estimate", idOf(req)));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, file.number, file.file);
  });
  app.post("/api/v1/repair-estimates/:id/decision", {
    config: write, schema: meta("Entscheidung des Kunden festhalten, die am Tresen, telefonisch oder schriftlich fiel", { params: idParams, body: { type: "object", additionalProperties: false, required: ["decision", "name", "sha256", "channel"], properties: {
      decision: { type: "string", enum: ["accept", "reject"] }, name: { type: "string", maxLength: 200 }, note: noteSchema, channel: { type: "string", enum: ["onsite", "phone", "written"] }, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" } } } }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => ({ status: (await decideEstimate(c, p, idOf(req), req.body as Decision)).status }));
  });
}
