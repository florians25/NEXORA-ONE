import type { FastifyInstance } from "fastify";
import { add, addDays, compare, FREE_BILLING, isPrice, isQuantity, isWhole, isZero, lineAmount, multiply, salesTotals, subtract, type TaxClass } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertOnlineContract } from "../consumer.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { loadProduct, priceFor, unitCost, type ProductRow } from "../sales/pricing.ts";
import { productFacts } from "../sales/product-facts.ts";
import { germanNumber } from "../supply/pdf.ts";
import { invalid, noteSchema, nullableDay, nullableUuid, priceSchema, quantitySchema, requirePermission, today } from "../supply/core.ts";
import { approval, changeStatus, costLines, laborRate, loadRepair, lockRepair, logEvent, requireOpen, touch, type RepairRow } from "./core.ts";
import { partsMissing } from "./continue.ts";
import { planEstimateParts } from "./estimate-parts.ts";
import { informRepair } from "./overrun.ts";
import { estimatePaper, readPaper, savePaper, sendPdf } from "./papers.ts";

// Kostenvoranschlag: jede Fassung ist mit ihrem PDF festgeschrieben, die Entscheidung hängt an dessen Prüfsumme.

type LineKind = "labor" | "part" | "flat" | "charge";
/**
 * Position einer neuen Fassung: Bezeichnung, Art, Einheit und Steuerklasse stehen im Artikel und kommen nie vom Aufrufer.
 * Zahlt der Kunde nichts (Garantie, Vertrag, Kulanz), geht auch eine freie Position: `label` und `unit` statt eines Artikels, Preis immer 0.
 */
export interface EstimateItem { productId?: string | null; label?: string; unit?: string; description?: string; quantity: string; unitPrice: string }
interface Settings { labor: string | null; diagnosis: string | null; days: number }
const settings = async (c: Client): Promise<Settings> => (await c.query("SELECT labor_product_id AS labor, diagnosis_product_id AS diagnosis, estimate_valid_days AS days FROM repair_settings")).rows[0];
const kindOf = (x: ProductRow, s: Settings): LineKind => (x.id === s.diagnosis ? "charge" : x.kind === "service" ? "labor" : x.kind === "flat" ? "flat" : "part");
const HOUR = "HUR", PIECE = "Stk";
const isFree = (o: RepairRow) => FREE_BILLING.includes(o.billing);
/** Freie Position prüfen: benannt und ohne Preis */
function checkFree(o: RepairRow, x: { label?: string; unitPrice: string }, i: number) {
  if (!isFree(o)) throw invalid(`items/${i}/name`, "ESTIMATE_PRODUCT_REQUIRED");
  if (!x.label?.trim()) throw invalid(`items/${i}/name`, "REQUIRED");
  if (!isZero(x.unitPrice)) throw invalid(`items/${i}/unitPrice`, "ESTIMATE_FREE_PRICE");
}

export async function sendEstimate(c: Client, p: Principal, o: RepairRow, b: { items: EstimateItem[]; note?: string | undefined; validUntil?: string | null | undefined }): Promise<{ id: string; revision: number; version: number; accepted: boolean }> {
  if (!["diagnosis", "waiting_approval", "parts", "in_repair"].includes(o.status)) throw new AppError(409, "STATE_INVALID");
  if (!o.diagnosis.trim()) throw invalid("diagnosis", "REQUIRED");
  if (!b.items.length) throw new AppError(422, "REPAIR_ESTIMATE_EMPTY");
  const day = await today(c), s = await settings(c), validUntil = b.validUntil ?? addDays(day, s.days);
  if (validUntil < day) throw invalid("validUntil");
  const products = new Map(((await c.query("SELECT id, number, kind, name, unit, tax_class, active, stocked, tracking FROM product WHERE id = ANY($1)", [b.items.map((x) => x.productId).filter(Boolean)])).rows as (ProductRow & { tracking: string })[]).map((x) => [x.id, x])), goods = new Set<string>();
  const lines = b.items.map((x, i) => {
    const product = products.get(x.productId ?? "");
    if (!product && x.productId) throw invalid(`items/${i}/name`, "ESTIMATE_PRODUCT_REQUIRED");
    if (product && !product.active) throw invalid(`items/${i}/name`, "ESTIMATE_PRODUCT_INACTIVE");
    if (!isQuantity(x.quantity)) throw invalid(`items/${i}/quantity`);
    if (!isPrice(x.unitPrice)) throw invalid(`items/${i}/unitPrice`);
    if (!product) {
      checkFree(o, x, i);
      return { ...x, id: null, number: "", name: x.label!.trim(), unit: x.unit?.trim() || PIECE, kind: "charge" as LineKind, taxClass: "standard" as TaxClass };
    }
    // Lagergeführte Ware wird mit der Zusage zum Teil der Reparatur; dort steht ein Artikel nur einmal
    if (product.stocked) {
      if (goods.has(product.id)) throw invalid(`items/${i}/name`, "ESTIMATE_PART_TWICE");
      if (product.tracking === "serial" && !isWhole(x.quantity)) throw invalid(`items/${i}/quantity`);
      goods.add(product.id);
    }
    return { ...x, id: product.id, number: product.number, name: product.name, unit: product.unit, kind: kindOf(product, s), taxClass: product.tax_class };
  });
  const t = salesTotals(lines.map((x) => ({ kind: "item", quantity: x.quantity, unitPrice: x.unitPrice, discountPercent: "0", taxClass: x.taxClass, unitCost: null, optional: false, selected: true })), "0", day, await smallBusinessOn(c, day));
  await c.query("UPDATE repair_estimate SET status = 'superseded' WHERE order_id = $1 AND status = 'sent'", [o.id]);
  const { rows } = await c.query(
    `INSERT INTO repair_estimate (tenant_id, order_id, revision, note, valid_until, net_total, tax_total, gross_total) SELECT $1,$2,(SELECT coalesce(max(revision), 0) + 1 FROM repair_estimate WHERE order_id = $2),$3,$4,$5,$6,$7 RETURNING id, revision`,
    [p.tenantId, o.id, b.note?.trim() ?? "", validUntil, t.net, t.tax, t.gross]);
  for (const [i, x] of lines.entries())
    await c.query("INSERT INTO repair_estimate_item (tenant_id, estimate_id, position, kind, product_id, product_number, name, description, quantity, unit, unit_price, net_amount, tax_class) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [p.tenantId, rows[0].id, i + 1, x.kind, x.id, x.number, x.name, x.description?.trim() ?? "", x.quantity, x.unit, x.unitPrice, lineAmount(x.quantity, x.unitPrice), x.taxClass]);
  await savePaper(c, p, "estimate", rows[0].id, { orderId: o.id }, await estimatePaper(c, p, rows[0].id));
  await c.query("DELETE FROM repair_estimate_draft WHERE order_id = $1", [o.id]);
  await logEvent(c, p, o.id, "estimate", `Fassung ${rows[0].revision}`);
  const done = { id: rows[0].id as string, revision: rows[0].revision as number };
  if (withinLimit(t.net, o.budget_limit)) return { ...done, accepted: true, version: await acceptWithinLimit(c, p, o, done.id) };
  const version = o.status === "waiting_approval" ? await touch(c, o.id) : await changeStatus(c, p, o, { status: "waiting_approval" });
  return { ...done, accepted: false, version };
}
const withinLimit = (net: string, limit: string | null) => limit !== null && compare(net, limit) <= 0;
/** Bis zum Betrag aus der Annahme hat der Kunde schon zugestimmt: Der Voranschlag gilt sofort, ohne Rückfrage. */
async function acceptWithinLimit(c: Client, p: Principal, o: RepairRow, estimateId: string): Promise<number> {
  await decideEstimate(c, p, estimateId, { decision: "accept", name: "Freigabe bei Annahme", note: `Bis ${germanNumber(o.budget_limit!, 2)} € netto freigegeben`, sha256: (await readPaper(c, "estimate", estimateId))!.sha256, channel: "limit" });
  return (await loadRepair(c, o.id)).version;
}
/** Hebt der Kunde den freigegebenen Betrag später an, gilt das auch für den Voranschlag, der noch wartet. */
export async function acceptOpenEstimate(c: Client, p: Principal, id: string): Promise<number | null> {
  const o = await loadRepair(c, id);
  const e = (await c.query("SELECT id, net_total::text AS net FROM repair_estimate WHERE order_id = $1 AND status = 'sent' AND valid_until >= $2", [id, await today(c)])).rows[0] as { id: string; net: string } | undefined;
  return e && withinLimit(e.net, o.budget_limit) ? acceptWithinLimit(c, p, o, e.id) : null;
}

/** Zeile des Vorschlags. Ohne Artikel nennt `label`, wofür noch einer zu wählen ist. */
export interface DraftItem { productId: string | null; number: string; name: string; label: string; kind: LineKind; quantity: string; unit: string; unitPrice: string; taxClass: TaxClass; stocked: boolean; description: string }
/** Vorschlag für einen Artikel: Für Arbeit gilt der Stundensatz dieser Reparatur, für die Diagnose ihre Pauschale, sonst der Verkaufspreis des Kunden. */
async function proposeProduct(c: Client, p: Principal, o: RepairRow, productId: string, quantity: string): Promise<DraftItem> {
  const x = await loadProduct(c, productId), s = await settings(c), day = await today(c);
  const agreed = x.id === s.labor && x.unit_code === HOUR ? (await laborRate(c, o, p.userId, day)).rate : x.id === s.diagnosis && !isZero(o.diagnosis_fee) ? o.diagnosis_fee : null;
  const price = await priceFor(c, x, o.partner_id, quantity, day);
  return {
    productId: x.id, number: x.number, name: x.name, label: x.name, kind: kindOf(x, s), quantity, unit: x.unit, taxClass: x.tax_class, stocked: x.stocked, description: "",
    // Der Voranschlag kennt keine Rabattspalte: Der Preis ist schon der nach Rabatt
    // Zahlt der Kunde nichts, steht auch kein Preis im Voranschlag
    unitPrice: isFree(o) ? "0" : agreed ?? multiply([price.unitPrice, subtract("100", price.discountPercent), "0.01"], 4),
  };
}
/** Vorschlag aus erfasster Zeit, geplanten Teilen und Kosten. Was sich keinem aktiven Artikel zuordnen lässt, bleibt als Zeile ohne Artikel stehen. */
async function draftItems(c: Client, p: Principal, o: RepairRow): Promise<{ items: DraftItem[]; rate: string | null }> {
  const s = await settings(c), lines = await costLines(c, o), { rate } = await laborRate(c, o, p.userId, await today(c));
  const minutes = new Map((await c.query("SELECT id, minutes, hourly_rate::text AS rate FROM repair_labor WHERE order_id = $1", [o.id])).rows.map((x) => [x.id as string, x as { minutes: number; rate: string | null }]));
  const wanted = [s.labor, s.diagnosis, ...lines.map((l) => l.productId)].filter(Boolean);
  const products = new Map(((await c.query("SELECT id, number, kind, name, unit, unit_code, tax_class, stocked FROM product WHERE id = ANY($1) AND active", [wanted])).rows as ProductRow[]).map((x) => [x.id, x]));
  const row = (productId: string | null, label: string, kind: LineKind, quantity: string, unit: string, unitPrice: string): DraftItem => {
    const x = products.get(productId ?? "");
    return x ? { productId: x.id, number: x.number, name: x.name, label, kind: kindOf(x, s), quantity, unit: x.unit, unitPrice, taxClass: x.tax_class, stocked: x.stocked, description: "" }
      : { productId: null, number: "", name: "", label, kind, quantity, unit, unitPrice, taxClass: "standard", stocked: false, description: "" };
  };
  // Der Satz gilt je Stunde; ein Arbeitsartikel mit anderer Einheit passt nicht. Ohne Satz gilt der Preis des Artikels
  const work = products.get(s.labor ?? "")?.unit_code === HOUR ? s.labor : null, base = rate ?? (work ? (await proposeProduct(c, p, o, work, "1")).unitPrice : "0");
  const labor = (quantity: string, price: string | null) => row(work, "Werkstattarbeit", "labor", quantity, "Std.", price ?? base);
  const items = lines.map((l) => {
    const m = l.kind === "labor" ? minutes.get(l.source.id) : undefined;
    // Auf Tausendstel Stunden aufgerundet, damit die Freigabe die erfasste Zeit deckt
    if (m) return labor((Math.ceil(m.minutes * 50 / 3) / 1000).toFixed(3), m.rate);
    return l.kind === "diagnosis" ? row(s.diagnosis, l.name, "charge", l.quantity, l.unit, l.unitPrice) : row(l.productId, l.name, l.kind === "agreed" ? "labor" : l.kind as LineKind, l.quantity, l.unit, l.unitPrice);
  });
  // Die Arbeit steht zum Zeitpunkt des Voranschlags noch bevor
  if (o.billing === "effort" && !lines.some((l) => l.kind === "labor" || l.kind === "agreed")) items.unshift(labor("1", null));
  return { items, rate };
}

/** Gesicherter Arbeitsstand; Bezeichnung, Einheit und Steuerklasse kommen auch hier immer aus dem Artikel */
async function storedDraft(c: Client, orderId: string): Promise<{ version: number; items: DraftItem[] } | null> {
  const head = (await c.query("SELECT id, version FROM repair_estimate_draft WHERE order_id = $1", [orderId])).rows[0] as { id: string; version: number } | undefined;
  if (!head) return null;
  const s = await settings(c);
  const { rows } = await c.query(
    `SELECT x.label, x.description, x.quantity::text, x.unit_price::text AS price, x.unit AS own_unit, p.id, p.number, p.kind, p.name, p.unit, p.tax_class, p.stocked FROM repair_estimate_draft_item x LEFT JOIN product p ON p.id = x.product_id WHERE x.draft_id = $1 ORDER BY x.position`, [head.id]);
  return { version: head.version, items: rows.map((x) => ({
    productId: x.id, number: x.number ?? "", name: x.name ?? "", label: x.label, kind: x.id ? kindOf(x as ProductRow, s) : "charge", quantity: x.quantity, unit: x.unit ?? x.own_unit, unitPrice: x.price, taxClass: x.tax_class ?? "standard", stocked: x.stocked ?? false, description: x.description,
  })) };
}
interface DraftInput { productId?: string | null; label?: string; unit?: string; description?: string; quantity: string; unitPrice: string }
/** Beträge und Summen; eigene Kosten nur mit dem Recht auf interne Verkaufswerte */
async function draftTotals(c: Client, p: Principal, items: DraftInput[]) {
  const day = await today(c), internal = p.permissions.has("sales.internal");
  const products = new Map(((await c.query("SELECT id, kind, tax_class, purchase_price::text FROM product WHERE id = ANY($1)", [items.map((x) => x.productId).filter(Boolean)])).rows as ProductRow[]).map((x) => [x.id, x]));
  const lines = await Promise.all(items.map(async (x) => {
    const product = products.get(x.productId ?? "");
    return { kind: "item" as const, quantity: x.quantity, unitPrice: x.unitPrice, discountPercent: "0", taxClass: product?.tax_class ?? "standard" as TaxClass, unitCost: product ? await unitCost(c, product) : null, optional: false, selected: true };
  }));
  const { cost, margin, marginPercent, withoutCost, ...totals } = salesTotals(lines, "0", day, await smallBusinessOn(c, day));
  return { nets: lines.map((x) => lineAmount(x.quantity, x.unitPrice)), costs: internal ? lines.map((x) => x.unitCost) : undefined, totals: internal ? { ...totals, cost, margin, marginPercent, withoutCost } : totals };
}

export interface Decision { decision: "accept" | "reject"; name: string; note?: string | undefined; sha256: string; channel: "portal" | "link" | "onsite" | "phone" | "written" | /** Betrag aus der Annahme; nur der Server */ "limit" }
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
  if (d.decision === "accept" && d.channel === "link") await assertOnlineContract(c, o.partner_id);
  const status = d.decision === "accept" ? "accepted" : "rejected";
  // Eine neue Annahme löst die vorige ab; so gilt immer genau eine Freigabe
  if (d.decision === "accept") await c.query("UPDATE repair_estimate SET status = 'superseded' WHERE order_id = $1 AND status = 'accepted'", [o.id]);
  await c.query("INSERT INTO repair_estimate_decision (tenant_id, estimate_id, decision, name, note, channel, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, estimateId, d.decision, d.name.trim(), d.note?.trim() ?? "", d.channel, d.sha256]);
  await c.query("UPDATE repair_estimate SET status = $2 WHERE id = $1", [estimateId, status]);
  await logEvent(c, p, o.id, "decision", d.channel === "limit" ? `Fassung ${e.revision}: automatisch angenommen. ${d.note}` : `Fassung ${e.revision}: ${d.decision === "accept" ? "angenommen" : "abgelehnt"} von ${d.name.trim()}`);
  // Die Zusage gilt für alles im Voranschlag: Seine Teile sind ab jetzt eingeplant, reserviert oder als Bedarf gemeldet
  if (d.decision === "accept" && !["ready", "handed_over", "closed", "cancelled"].includes(o.status)) await planEstimateParts(c, p, o, true);
  // Ohne Rückfrage gibt es auch kein Warten auf den Kunden: Aus der Diagnose geht es direkt weiter
  if (o.status === "waiting_approval" || (d.channel === "limit" && o.status === "diagnosis")) {
    const openParts = await partsMissing(c, o.id);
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
  const itemsSchema = (more: object, required: string[]) => ({ type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required, properties: { productId: nullableUuid, quantity: quantitySchema, unitPrice: priceSchema, ...more } } });
  app.get("/api/v1/repairs/:id/estimate-draft", { config: write, schema: meta("Positionen für den nächsten Voranschlag: der gesicherte Arbeitsstand, sonst ein Vorschlag aus erfasster Zeit, geplanten Teilen und Kosten. Zeilen ohne passenden Artikel haben productId null; label nennt, wofür er fehlt. Mit free: true zahlt der Kunde nichts, dann sind Zeilen ohne Artikel freie Positionen mit Preis 0. Der ETag gehört zum Arbeitsstand, 0 ohne einen", {
    params: idParams, querystring: { type: "object", additionalProperties: false, properties: { suggest: { type: "string", enum: ["true"], description: "Vorschlag auch dann, wenn es einen Arbeitsstand gibt" } } } }) }, async (req, reply) => {
    const p = requirePrincipal(req), { suggest } = req.query as { suggest?: string };
    const { version, ...body } = await db.asPrincipal(p, async (c) => {
      const o = await loadRepair(c, idOf(req)), stored = await storedDraft(c, o.id), draft = await draftItems(c, p, o), items = stored && !suggest ? stored.items : draft.items;
      return { version: stored?.version ?? 0, stored: !!stored, free: isFree(o), items, net: add("0", ...items.map((i) => lineAmount(i.quantity, i.unitPrice))), hourlyRate: draft.rate, ...await draftTotals(c, p, items) };
    });
    return reply.header("etag", `W/"${version}"`).send({ version, ...body });
  });
  app.put("/api/v1/repairs/:id/estimate-draft", { config: write, schema: meta("Arbeitsstand des Voranschlags sichern; ohne Positionen gilt wieder der Vorschlag. Verlangt If-Match mit dem ETag des Arbeitsstands", {
    params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: itemsSchema({ label: { type: "string", maxLength: 200 }, unit: { type: "string", maxLength: 20 }, description: { type: "string", maxLength: 500 } }, ["quantity", "unitPrice"]) } } }) }, async (req) => {
    const p = requirePrincipal(req), { items } = req.body as { items: DraftInput[] };
    return db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      const old = (await c.query("SELECT id, version FROM repair_estimate_draft WHERE order_id = $1", [o.id])).rows[0] as { id: string; version: number } | undefined;
      assertVersion(req.headers["if-match"], old?.version ?? 0);
      if (!items.length) { await c.query("DELETE FROM repair_estimate_draft WHERE order_id = $1", [o.id]); return { version: 0 }; }
      const known = new Set((await c.query("SELECT id FROM product WHERE id = ANY($1)", [items.map((x) => x.productId).filter(Boolean)])).rows.map((x) => x.id as string));
      for (const [i, x] of items.entries()) if (x.productId ? !known.has(x.productId) : !x.label?.trim()) throw invalid(`items/${i}/name`, x.productId || !isFree(o) ? "ESTIMATE_PRODUCT_REQUIRED" : "REQUIRED"); else if (!x.productId && isFree(o)) checkFree(o, x, i);
      const head = (await c.query(old ? "UPDATE repair_estimate_draft SET updated_at = now() WHERE tenant_id = $1 AND order_id = $2 RETURNING id, version" : "INSERT INTO repair_estimate_draft (tenant_id, order_id) VALUES ($1, $2) RETURNING id, version", [p.tenantId, o.id])).rows[0] as { id: string; version: number };
      await c.query("DELETE FROM repair_estimate_draft_item WHERE draft_id = $1", [head.id]);
      for (const [i, x] of items.entries())
        await c.query("INSERT INTO repair_estimate_draft_item (tenant_id, draft_id, position, product_id, label, description, quantity, unit_price, unit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.tenantId, head.id, i + 1, x.productId ?? null, x.label?.trim() ?? "", x.description?.trim() ?? "", x.quantity, x.unitPrice, x.productId ? "" : x.unit?.trim() ?? ""]);
      return { version: head.version };
    });
  });
  app.post("/api/v1/repairs/:id/estimate-calculate", { config: write, schema: meta("Beträge und Summen für noch nicht gesicherte Positionen; speichert nichts. Eigene Kosten nur mit sales.internal", {
    params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: itemsSchema({}, ["quantity", "unitPrice"]) } } }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => { await loadRepair(c, idOf(req)); return draftTotals(c, p, (req.body as { items: DraftInput[] }).items); });
  });
  app.post("/api/v1/repairs/:id/estimate-parts", { config: write, schema: meta("Teile des Voranschlags einplanen: aus der offenen oder angenommenen Fassung, sonst aus dem Arbeitsstand. Vorhandenes wird reserviert, der Rest als Bedarf gemeldet; mehr Geplantes bleibt. Nach einer Zusage geschieht das von selbst", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.write");
    return db.asPrincipal(p, async (c) => {
      const o = await lockRepair(c, idOf(req), null);
      requireOpen(o);
      const planned = await planEstimateParts(c, p, o, false);
      return { planned, version: planned ? await touch(c, o.id) : o.version };
    });
  });
  // Artikel verlangen zusätzlich ihr eigenes Leserecht
  app.get("/api/v1/repairs/:id/estimate-products/:productId", { config: write, schema: meta("Artikel als Vorschlag für eine Position des Voranschlags, mit dem Preis dieses Kunden", {
    params: { type: "object", required: ["id", "productId"], properties: { id: uuid, productId: uuid } }, querystring: { type: "object", additionalProperties: false, properties: { quantity: quantitySchema } } }) }, async (req) => {
    const p = requirePrincipal(req), { quantity } = req.query as { quantity?: string };
    if (p.partnerId || !p.permissions.has("product.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => proposeProduct(c, p, await loadRepair(c, idOf(req)), (req.params as { productId: string }).productId, quantity && isQuantity(quantity) ? quantity : "1"));
  });
  app.get("/api/v1/repairs/:id/estimate-products/:productId/facts", { config: read, schema: meta("Bestand, Lieferanten und letzte Verkäufe an diesen Kunden für eine Position. Einkaufspreise nur mit purchase.read, Verkäufe nur mit sales.read", {
    params: { type: "object", required: ["id", "productId"], properties: { id: uuid, productId: uuid } }, querystring: { type: "object", additionalProperties: false, properties: { quantity: quantitySchema } } }) }, async (req) => {
    const p = requirePrincipal(req), { quantity = "1" } = req.query as { quantity?: string };
    if (p.partnerId || !p.permissions.has("product.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => productFacts(c, p, (req.params as { productId: string }).productId, p.permissions.has("sales.read") ? (await loadRepair(c, idOf(req))).partner_id : null, quantity));
  });
  app.post("/api/v1/repairs/:id/estimates", {
    config: write, schema: meta("Kostenvoranschlag als unveränderliche Fassung ausstellen. Bis zum Betrag, den der Kunde bei der Annahme freigegeben hat (budgetLimit, netto), gilt sie sofort als angenommen (accepted: true); darüber wartet der Auftrag auf die Freigabe. Eine offene Fassung wird ersetzt. Jede Position nennt einen aktiven Artikel (sonst 422 an items/N/name); bei Garantie, Vertrag und Kulanz geht statt des Artikels auch label mit unit und Preis 0; Bezeichnung, Einheit und Steuerklasse kommen aus ihm. Verlangt If-Match", { params: idParams, body: {
      type: "object", additionalProperties: false, required: ["items"], properties: { note: noteSchema, validUntil: nullableDay, items: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["quantity", "unitPrice"], properties: {
        productId: nullableUuid, label: { type: "string", maxLength: 200 }, unit: { type: "string", maxLength: 20 }, description: { type: "string", maxLength: 500 }, quantity: quantitySchema, unitPrice: priceSchema } } } } } }),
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
