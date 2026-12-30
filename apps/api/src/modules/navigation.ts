import type { FastifyInstance } from "fastify";
import type { Database } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { body, str } from "./security/context.ts";
import { pendingDecisions } from "./workflow/approvals.ts";

const TODAY = "(now() AT TIME ZONE 'Europe/Berlin')::date";
/** Offene Vorgänge je Eintrag der Seitennavigation: Schlüssel, Recht, Abfrage. Die Bedingung entspricht der Liste, die sich dahinter öffnet. */
const COUNTS: [key: string, permission: string, sql: string][] = [
  ["tickets", "ticket.read", "task WHERE status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')"],
  ["majors", "ticket.internal", "major_incident WHERE status NOT IN ('resolved', 'closed')"],
  ["problems", "problem.read", "problem WHERE status IN ('new', 'analysis', 'known_error')"],
  ["changes", "change.read", "change_request WHERE status NOT IN ('closed', 'rejected', 'cancelled')"],
  ["alerts", "ticket.internal", "event_alert WHERE status = 'open'"],
  ["orders", "order.read", "service_order WHERE status NOT IN ('completed', 'closed', 'cancelled')"],
  ["projects", "project.read", "project WHERE NOT template AND status IN ('draft', 'active', 'on_hold')"],
  ["repairs", "repair.read", "repair_order WHERE status NOT IN ('handed_over', 'closed', 'cancelled')"],
  ["rmas", "repair.read", "repair_rma WHERE status NOT IN ('closed', 'rejected', 'cancelled')"],
  ["leads", "sales.read", "sales_lead WHERE status IN ('new', 'contacted', 'qualified')"],
  ["pipeline", "sales.read", "opportunity WHERE closed_at IS NULL"],
  ["salesActivities", "sales.read", `crm_activity WHERE done_at IS NULL AND (due_at AT TIME ZONE 'Europe/Berlin')::date <= ${TODAY}`],
  ["quotes", "sales.read", "sales_document WHERE kind = 'quote' AND status IN ('draft', 'sent')"],
  ["salesOrders", "sales.read", "sales_document WHERE kind = 'order' AND status = 'open'"],
  ["billingRuns", "contract.read", "billing_run WHERE status IN ('preview', 'approved', 'failed')"],
  ["purchaseOrders", "purchase.read", "purchase_order WHERE status IN ('draft', 'approval', 'approved', 'ordered')"],
  ["purchaseDemand", "purchase.read", "purchase_request WHERE status = 'open'"],
  ["supplierInquiries", "purchase.read", "supplier_inquiry WHERE status IN ('draft', 'open')"],
  ["supplierInvoices", "purchase.read", "supplier_invoice WHERE status IN ('received', 'review')"],
  ["receiving", "stock.read", "purchase_order WHERE status = 'ordered'"],
  ["fulfilments", "stock.read", "fulfilment_list WHERE status = 'open' AND open_items > 0"],
  ["deliveries", "stock.read", "delivery WHERE status IN ('draft', 'picked')"],
  ["claims", "stock.read", "claim WHERE status NOT IN ('done', 'cancelled')"],
  ["stockCounts", "stock.read", "stock_count WHERE status = 'open'"],
  ["finInvoices", "invoice.internal", "invoice WHERE status = 'draft'"],
  ["finBillables", "invoice.internal", "billable_item WHERE status = 'open'"],
  ["finOpenItems", "finance.read", "open_item WHERE side = 'receivable' AND open_amount <> 0"],
  ["finBank", "finance.read", "bank_transaction WHERE status = 'open'"],
  ["finInbound", "purchase.read", "einvoice_inbound WHERE status = 'new'"],
  ["finQuick", "finance.read", "receipt WHERE discarded_at IS NULL AND NOT EXISTS (SELECT 1 FROM receipt_entry e WHERE e.receipt_id = receipt.id)"],
];

export async function navigationPlugin(app: FastifyInstance, { db }: { db: Database }) {
  // Sonst erfährt der Betrieb nie davon: Der Grund stünde nur im Protokoll des Browsers
  app.post("/api/v1/client-errors", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { tags: ["system"], summary: "Eine Seite der Oberfläche ließ sich nicht anzeigen; der Grund kommt ins Protokoll des Servers", body: body(["page", "message"], { page: str(200), message: str(1000) }) },
  }, async (req, reply) => {
    requirePrincipal(req);
    const { page, message } = req.body as { page: string; message: string };
    req.log.warn({ page, message }, "Seite im Browser nicht darstellbar");
    return reply.code(204).send();
  });
  app.get("/api/v1/navigation/counts", { schema: { tags: ["system"], summary: "Offene Vorgänge je Eintrag der Seitennavigation, nur für Bereiche mit Leserecht und ohne Nullwerte" } }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const mine = COUNTS.filter(([, permission]) => p.permissions.has(permission));
      const row = mine.length ? (await c.query(`SELECT ${mine.map(([key, , sql]) => `(SELECT count(*)::int FROM ${sql}) AS "${key}"`).join(", ")}`)).rows[0] as Record<string, number> : {};
      if (p.permissions.has("tenant.read")) { const { chain, documents } = await pendingDecisions(c, p); row.wfApprovals = chain.length + documents.length; }
      return { counts: Object.fromEntries(Object.entries(row).filter(([, n]) => n > 0)) };
    });
  });
}
