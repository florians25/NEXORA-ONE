import type { FastifyInstance } from "fastify";
import type { Permission } from "@nexora/domain";
import type { Database } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";

/** Gedruckte Strichcodes und Etiketten: `number` ist die Belegnummer, `more` sind weitere Kennungen auf Ware, Gerät oder altem Papier. */
interface ScanType { key: string; permission: Permission; also?: Permission; table: string; number?: string; more?: string[]; where?: string; /** Pfad in der Adresse unserer QR-Etiketten */ path?: string }
export const SCAN_TYPES: readonly ScanType[] = [
  { key: "ticket", permission: "ticket.read", table: "task", more: ["previous_number"], path: "tickets" },
  { key: "order", permission: "order.read", table: "service_order", path: "orders" },
  { key: "repair", permission: "repair.read", table: "repair_order", more: ["serial_number"], path: "workshop/repairs" },
  { key: "quote", permission: "sales.read", table: "sales_document", more: ["previous_number"], where: "x.kind = 'quote'", path: "quotes" },
  { key: "salesOrder", permission: "sales.read", table: "sales_document", more: ["previous_number"], where: "x.kind = 'order'", path: "sales-orders" },
  { key: "invoice", permission: "invoice.read", also: "invoice.internal", table: "invoice", path: "finance/invoices" },
  { key: "delivery", permission: "stock.read", table: "delivery", path: "stock/deliveries" },
  { key: "inboundDelivery", permission: "stock.read", table: "inbound_delivery", path: "stock/inbound" },
  { key: "goodsReceipt", permission: "stock.read", table: "goods_receipt", path: "stock/receipts" },
  { key: "claim", permission: "stock.read", table: "claim", path: "stock/claims" },
  { key: "stockCount", permission: "stock.read", table: "stock_count", path: "stock/counts" },
  { key: "stockSerial", permission: "stock.read", table: "stock_serial", number: "", more: ["number"], path: "stock/serials" },
  { key: "purchaseOrder", permission: "purchase.read", table: "purchase_order", more: ["confirmation_number"], path: "purchase/orders" },
  { key: "supplierInquiry", permission: "purchase.read", table: "supplier_inquiry", path: "purchase/inquiries" },
  { key: "purchaseAgreement", permission: "purchase.read", table: "purchase_agreement", path: "purchase/agreements" },
  { key: "supplierInvoice", permission: "purchase.read", table: "supplier_invoice", path: "purchase/invoices" },
  { key: "contract", permission: "contract.read", table: "contract", more: ["previous_number"], path: "contracts" },
  { key: "project", permission: "project.read", table: "project", where: "NOT x.template", path: "projects" },
  { key: "asset", permission: "ci.read", table: "configuration_item", more: ["inventory_number", "serial_number"], path: "assets" },
  { key: "product", permission: "product.read", table: "product", more: ["gtin", "previous_number"], path: "products" },
  { key: "document", permission: "document.read", table: "doc_record", path: "documents" },
  { key: "partner", permission: "partner.read", table: "business_partner", more: ["customer_number", "supplier_number", "legacy_number"], path: "partners" },
];
interface Hit { type: string; id: string; number: string }
const LINK = /\/#\/([a-z/-]+)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/?].*)?$/i;

export async function scanPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/scan", {
    config: { permission: "partner.read" },
    schema: {
      tags: ["workspace"], summary: "Gescannten Strichcode genau auflösen: Beleg, Etikett oder Kassenbon",
      description: "Belegnummern haben Vorrang vor Seriennummern, GTIN und früheren Nummern. Ein Bon führt zu seiner Rechnung. Leer, wenn nichts genau passt oder das Recht fehlt.",
      querystring: { type: "object", additionalProperties: false, required: ["code"], properties: { code: { type: "string", minLength: 2, maxLength: 300 } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), code = (req.query as { code: string }).code.trim(), link = LINK.exec(code);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    // Ein Scanner mit englischer Tastatur tippt an einem deutschen Rechner „ß“ statt „-“
    const codes = [...new Set([code, code.toUpperCase(), code.replaceAll("ß", "-").toUpperCase()])];
    const types = SCAN_TYPES.filter((t) => p.permissions.has(t.permission) && (!t.also || p.permissions.has(t.also)));
    return db.asPrincipal(p, async (c) => {
      const find = async (part: (t: ScanType) => string, value: unknown): Promise<Hit[]> => {
        const sql = types.flatMap((t) => { const cond = part(t); return cond ? [`(SELECT '${t.key}' AS type, x.id, coalesce(x.number, '') AS number FROM ${t.table} x WHERE (${cond})${t.where ? ` AND ${t.where}` : ""} LIMIT 5)`] : []; });
        return sql.length ? (await c.query(sql.join(" UNION ALL "), [value])).rows : [];
      };
      if (link) return { value: await find((t) => (t.path === link[1] ? "x.id = $1" : ""), link[2]) };
      const own = await find((t) => (t.number === "" ? "" : "x.number = ANY($1)"), codes);
      if (own.length) return { value: own };
      if (p.permissions.has("invoice.read") && p.permissions.has("invoice.internal")) {
        const bon = (await c.query("SELECT 'invoice' AS type, r.invoice_id AS id, i.number FROM cash_receipt r JOIN cash_register g ON g.id = r.register_id JOIN invoice i ON i.id = r.invoice_id WHERE g.code || '-' || r.number = ANY($1)", [codes])).rows as Hit[];
        if (bon.length) return { value: bon };
      }
      const rma: Hit[] = p.permissions.has("repair.read") ? (await c.query("SELECT DISTINCT 'repair' AS type, o.id, o.number FROM repair_rma m JOIN repair_order o ON o.id = m.order_id WHERE m.rma_number = ANY($1) LIMIT 5", [codes])).rows : [];
      return { value: rma.length ? rma : await find((t) => (t.more ?? []).map((x) => `x.${x} = ANY($1)`).join(" OR "), codes) };
    });
  });
}
