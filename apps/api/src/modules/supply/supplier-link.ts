import { createHash, createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { addDays, compare, localDay } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { notifyStaff } from "../repair/maintenance.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { strict } from "../security/context.ts";
import { invalid, quantitySchema } from "./core.ts";
import { announce } from "./inbound.ts";
import { paperTenant } from "./pdf.ts";

// Der Lieferant meldet seine Lieferung über einen Link zur Bestellung. Er sieht Positionen und Mengen seiner eigenen Bestellung, aber keine Preise.
// Der Link gilt, solange die Bestellung offen ist. Er lässt sich jederzeit neu anzeigen, weil der Server das Geheimnis ableitet statt es zu speichern.

const secretOf = (config: Config, id: string) => createHmac("sha256", config.encryptionKey).update(`supplier-link:${id}`).digest("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const urlOf = (config: Config, id: string) => new URL(`/portal/#/delivery/${secretOf(config, id)}`, config.publicUrl).href;

/** Offener Link der Bestellung; legt ihn beim ersten Mal an */
export async function supplierLink(c: Client, p: Principal, config: Config, orderId: string): Promise<{ id: string; url: string }> {
  const order = (await c.query("SELECT status FROM purchase_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order) throw new AppError(404, "NOT_FOUND");
  if (order.status !== "ordered") throw new AppError(409, "STATE_INVALID");
  let id = (await c.query("SELECT id FROM supplier_link WHERE order_id = $1 AND status = 'open'", [orderId])).rows[0]?.id as string | undefined;
  if (!id) {
    id = (await c.query("SELECT gen_random_uuid() AS id")).rows[0].id as string;
    await c.query("INSERT INTO supplier_link (id, tenant_id, order_id, token_hash) VALUES ($1,$2,$3,$4)", [id, p.tenantId, orderId, hashOf(secretOf(config, id))]);
  }
  return { id, url: urlOf(config, id) };
}

interface Report { token: string; reportId: string; expectedOn: string; supplierNote?: string; carrier?: string; trackingNumber?: string; packages?: number | null; note?: string; items: { orderItemId: string; quantity: string }[] }
const text = { type: "string", maxLength: 100 } as const, str = { type: "string" } as const;

export async function supplierLinkPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const write = { permission: "purchase.write" }, tags = ["purchasing"];
  app.post("/api/v1/purchase/orders/:id/supplier-link", { config: write, schema: { tags, summary: "Link, über den der Lieferant seine Lieferung zu dieser Bestellung meldet; gilt, solange sie offen ist", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return { url: (await db.asPrincipal(p, (c) => supplierLink(c, p, config, idOf(req)))).url };
  });
  app.post("/api/v1/purchase/orders/:id/supplier-link/withdraw", { config: write, schema: { tags, summary: "Link sofort ungültig machen; der nächste bekommt eine neue Adresse", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      if (!(await c.query("UPDATE supplier_link SET status = 'withdrawn' WHERE order_id = $1 AND status = 'open'", [idOf(req)])).rowCount) throw new AppError(409, "STATE_INVALID");
    });
    return reply.code(204).send();
  });

  // ── Seite des Lieferanten: ohne Anmeldung. Das Geheimnis steht im Rumpf, nie in der Adresse ──
  const token = { type: "string", pattern: "^[\\w-]{43}$" } as const, open = { public: true, ...strict };
  async function viaLink<T>(value: string, fn: (c: Client, p: Principal, link: { id: string; orderId: string }) => Promise<T>): Promise<T> {
    const hash = hashOf(value), tenantId: string | null = (await db.pool.query("SELECT supplier_link_tenant($1) AS id", [hash])).rows[0].id;
    if (!tenantId) throw new AppError(404, "LINK_INVALID");
    const p = systemPrincipal(tenantId);
    return db.asPrincipal(p, async (c) => {
      const link = (await c.query("SELECT id, order_id, status FROM supplier_link WHERE token_hash = $1", [hash])).rows[0];
      if (!link || link.status !== "open") throw new AppError(404, "LINK_INVALID");
      return fn(c, p, { id: link.id, orderId: link.order_id });
    });
  }
  app.post("/api/v1/supplier-notice/open", {
    config: open, schema: { tags, security: [], summary: "Bestellung zum Link des Lieferanten: offene Positionen und schon gemeldete Lieferungen, ohne Preise", body: { type: "object", additionalProperties: false, required: ["token"], properties: { token } },
      response: { 200: { type: "object", properties: {
        company: str, phone: str, email: str, number: str, orderDate: str, expectedOn: { type: ["string", "null"] }, open: { type: "boolean" },
        items: { type: "array", items: { type: "object", properties: { id: str, position: { type: "integer" }, supplierNumber: str, name: str, unit: str, quantity: str, free: str } } },
        reported: { type: "array", items: { type: "object", properties: { number: str, expectedOn: { type: ["string", "null"] }, supplierNote: str, trackingNumber: str, received: { type: "boolean" } } } },
      } } } },
  }, async (req) => viaLink((req.body as { token: string }).token, async (c, p, link) => {
    await c.query("UPDATE supplier_link SET opened_at = now() WHERE id = $1 AND opened_at IS NULL", [link.id]);
    const { issuer } = await paperTenant(c, p);
    const o = (await c.query(`SELECT number, status, order_date::text AS "orderDate", coalesce(confirmed_on, expected_on)::text AS "expectedOn" FROM purchase_order WHERE id = $1`, [link.orderId])).rows[0];
    const items = (await c.query(
      `SELECT i.id, i.position, coalesce(i.supplier_number, '') AS "supplierNumber", i.name, i.unit, i.quantity::text,
              greatest(g.open - (SELECT coalesce(sum(x.quantity), 0) FROM inbound_delivery_item x JOIN inbound_delivery d ON d.id = x.inbound_id WHERE x.order_item_id = i.id AND d.status = 'announced'), 0)::text AS free
       FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.order_id = $1 ORDER BY i.position`, [link.orderId])).rows as { free: string }[];
    return {
      company: issuer.name, phone: issuer.phone, email: issuer.email, number: o.number, orderDate: o.orderDate, expectedOn: o.expectedOn, open: o.status === "ordered", items: items.filter((i) => compare(i.free, "0") > 0),
      // Nur eigene Meldungen, nichts, was der Betrieb selbst eingetragen hat
      reported: (await c.query(`SELECT number, expected_on::text AS "expectedOn", supplier_note AS "supplierNote", tracking_number AS "trackingNumber", status = 'received' AS received FROM inbound_delivery WHERE order_id = $1 AND link_id IS NOT NULL AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 20`, [link.orderId])).rows,
    };
  }));
  app.post("/api/v1/supplier-notice/report", {
    config: open, schema: { tags, security: [], summary: "Lieferung melden. Es entsteht eine Anlieferung zur Bestellung, kein Bestand; dieselbe reportId zählt nur einmal", body: {
      type: "object", additionalProperties: false, required: ["token", "reportId", "expectedOn", "items"], properties: {
        token, reportId: uuid, expectedOn: { type: "string", format: "date" }, supplierNote: text, carrier: text, trackingNumber: text, packages: { type: ["integer", "null"], minimum: 1, maximum: 9999 }, note: { type: "string", maxLength: 500 },
        items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["orderItemId", "quantity"], properties: { orderItemId: uuid, quantity: quantitySchema } } },
      } } },
  }, async (req, reply) => {
    const { token: value, reportId, ...b } = req.body as Report;
    return reply.code(201).send(await viaLink(value, async (c, p, link) => {
      // Dieselbe Sperre wie jede Änderung an Anlieferungen; danach ist eine doppelte Meldung sicher zu sehen
      const order = (await c.query("SELECT number, status FROM purchase_order WHERE id = $1 FOR UPDATE", [link.orderId])).rows[0];
      const known = (await c.query("SELECT number FROM inbound_delivery WHERE order_id = $1 AND report_id = $2", [link.orderId, reportId])).rows[0];
      if (known) return { number: known.number };
      if (order.status !== "ordered") throw new AppError(409, "SUPPLIER_ORDER_CLOSED");
      const now = localDay(Date.now(), "Europe/Berlin");
      if (b.expectedOn < now || b.expectedOn > addDays(now, 730)) throw invalid("expectedOn", "INVALID_VALUE");
      const d = await announce(c, p, link.orderId, b, null, { linkId: link.id, reportId });
      const supplier = (await c.query("SELECT b.name FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id WHERE o.id = $1", [link.orderId])).rows[0].name as string;
      await notifyStaff(c, p.tenantId, null, "stock.write", "supplier_notice", `supplier-notice:${d.id}`, { number: d.number, title: order.number, partner: supplier, day: b.expectedOn, route: `stock/inbound/${d.id}` });
      return { number: d.number };
    }));
  });
}
