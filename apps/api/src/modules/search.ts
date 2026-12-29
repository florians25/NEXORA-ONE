import type { FastifyInstance } from "fastify";
import type { Permission } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { requirePrincipal } from "./auth.ts";

interface SearchType {
  key: string;
  /** Eines davon genügt nicht: alle genannten Rechte sind nötig */
  permissions: readonly Permission[];
  /** Kunden finden hier nur Eigenes; alles andere bleibt ihnen verschlossen (Fachbereiche haben eigene Portalwege) */
  external?: true;
  /** Spalten zu Kandidaten `k`: Partner, Nummer, Bezeichnung, Zusatz, Status */
  sql: string;
}

const PARTNER = "LEFT JOIN business_partner b ON b.id = x.partner_id";
/** Reihenfolge der Gruppen bei gleichem Rang */
export const SEARCH_TYPES: readonly SearchType[] = [
  { key: "partner", permissions: ["partner.read"], external: true,
    // Ein zusammengeführter Partner führt zu seinem Ziel
    sql: `SELECT coalesce(m.id, x.id), x.number, x.name, concat_ws(' · ', x.number, x.customer_number, nullif(x.legacy_number, ''), CASE WHEN m.id IS NOT NULL THEN '→ ' || m.number || ' ' || m.name END), x.status FROM business_partner x LEFT JOIN business_partner m ON m.id = x.merged_into_id` },
  { key: "contact", permissions: ["partner.read"], external: true, sql: `SELECT x.partner_id, '', trim(x.first_name || ' ' || x.last_name), concat_ws(' · ', b.name, nullif(x.job_title, '')), '' FROM contact x ${PARTNER}` },
  { key: "site", permissions: ["partner.read"], external: true, sql: `SELECT x.partner_id, '', x.name, concat_ws(' · ', b.name, nullif(trim(x.street || ', ' || x.postal_code || ' ' || x.city, ', '), '')), '' FROM site x ${PARTNER}` },
  { key: "ticket", permissions: ["ticket.read"], external: true, sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, nullif(x.previous_number, ''), b.name), x.status FROM task x ${PARTNER}` },
  { key: "order", permissions: ["order.read"], external: true, sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, b.name), x.status FROM service_order x ${PARTNER}` },
  { key: "project", permissions: ["project.read"], sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, b.name), x.status FROM project x ${PARTNER}` },
  { key: "repair", permissions: ["repair.read"], sql: `SELECT x.partner_id, x.number, x.device_name, concat_ws(' · ', x.number, b.name, nullif(x.serial_number, '')), x.status FROM repair_order x ${PARTNER}` },
  { key: "asset", permissions: ["ci.read"], external: true, sql: `SELECT x.partner_id, x.number, x.name, concat_ws(' · ', x.number, b.name, nullif(x.serial_number, '')), x.status FROM configuration_item x ${PARTNER}` },
  { key: "quote", permissions: ["sales.read"], sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, nullif(x.previous_number, ''), b.name), x.status FROM sales_document x ${PARTNER}` },
  { key: "salesOrder", permissions: ["sales.read"], sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, nullif(x.previous_number, ''), b.name), x.status FROM sales_document x ${PARTNER}` },
  { key: "contract", permissions: ["contract.read"], sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, nullif(x.previous_number, ''), b.name), x.status FROM contract x ${PARTNER}` },
  // Entwürfe und interne Angaben gehören zur Rechnungsansicht der eigenen Mitarbeiter
  { key: "invoice", permissions: ["invoice.read", "invoice.internal"], sql: `SELECT x.partner_id, coalesce(x.number, ''), coalesce(nullif(x.title, ''), x.number, ''), concat_ws(' · ', x.number, b.name), x.status FROM invoice x ${PARTNER}` },
  { key: "purchaseOrder", permissions: ["purchase.read"], sql: `SELECT x.supplier_id, x.number, b.name, concat_ws(' · ', x.number, nullif(x.confirmation_number, '')), x.status FROM purchase_order x JOIN business_partner b ON b.id = x.supplier_id` },
  { key: "supplierInquiry", permissions: ["purchase.read"], sql: `SELECT NULL::uuid, x.number, coalesce(nullif((SELECT string_agg(b.name, ', ' ORDER BY b.name) FROM supplier_inquiry_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.inquiry_id = x.id), ''), x.number), concat_ws(' · ', x.number, nullif(left(x.note, 80), '')), x.status FROM supplier_inquiry x` },
  { key: "claim", permissions: ["stock.read"], sql: `SELECT x.partner_id, x.number, b.name, concat_ws(' · ', x.number, nullif(x.partner_reference, ''), nullif(left(x.description, 80), '')), x.status FROM claim x ${PARTNER}` },
  { key: "product", permissions: ["product.read"], sql: "SELECT NULL::uuid, x.number, x.name, concat_ws(' · ', x.number, nullif(x.manufacturer_number, '')), '' FROM product x" },
  { key: "document", permissions: ["document.read"], sql: `SELECT x.partner_id, x.number, x.title, concat_ws(' · ', x.number, b.name), '' FROM doc_record x ${PARTNER}` },
  { key: "article", permissions: ["knowledge.read"], sql: "SELECT NULL::uuid, x.number, v.title, x.number, x.status FROM kb_article x JOIN kb_version v ON v.article_id = x.id AND v.no = x.latest_no" },
];

const allowed = (p: Principal) => SEARCH_TYPES.filter((t) => (!p.partnerId || t.external) && t.permissions.every((x) => p.permissions.has(x)));

export async function searchPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/search", {
    config: { permission: "partner.read" },
    schema: {
      tags: ["workspace"], summary: "Globale Suche über alle Bereiche, die das eigene Recht erlaubt; Nummern vor Text",
      querystring: {
        type: "object", additionalProperties: false, required: ["q"],
        properties: {
          q: { type: "string", minLength: 2, maxLength: 100 },
          type: { type: "string", enum: SEARCH_TYPES.map((t) => t.key), description: "Nur diese Art" },
          top: { type: "string", pattern: "^([1-9]\\d?|100)$", description: "Treffer je Art" },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req), { q, type, ...more } = req.query as { q: string; type?: string; top?: string }, top = Number(more.top ?? 5);
    const types = allowed(p), wanted = types.filter((t) => !type || t.key === type);
    if (q.trim().length < 2 || !wanted.length) return { value: [], groups: [], types: types.map((t) => t.key) };
    // Einen Treffer mehr holen als gezeigt: so ist ohne zweites Zählen klar, ob es weitere gibt
    const sql = wanted.map((t, i) => `SELECT ${i} AS g, k.rank, row_number() OVER (ORDER BY k.ord) AS n, k.id, d.* FROM
      (SELECT id, rank, row_number() OVER () AS ord FROM search_candidates('${t.key}', $1, $2, $3)) k
      CROSS JOIN LATERAL (${t.sql} WHERE x.id = k.id) d ("partnerId", number, title, subtitle, status)`).join("\nUNION ALL\n");
    const { rows } = await db.asPrincipal(p, (c) => c.query(`SELECT * FROM (${sql}) r ORDER BY g, n`, [q, top + 1, p.permissions.has("privacy.manage")]));
    const groups = wanted.map((t, g) => {
      const hits = rows.filter((r) => r.g === g);
      return { type: t.key, rank: Math.min(...hits.map((r) => r.rank as number)), more: hits.length > top, hits: hits.slice(0, top) };
    }).filter((g) => g.hits.length).sort((a, b) => Number(a.rank > 0) - Number(b.rank > 0)); // genaue Nummer zuerst, sonst feste Reihenfolge
    return {
      value: groups.flatMap((g) => g.hits.map((h) => ({
        type: g.type, id: h.id, partnerId: h.partnerId, ticketId: g.type === "ticket" ? h.id : null, number: h.number, title: h.title, subtitle: h.subtitle, status: h.status, exact: h.rank === 0,
      }))),
      groups: groups.map((g) => ({ type: g.type, count: g.hits.length, more: g.more })),
      types: types.map((t) => t.key),
    };
  });
}
