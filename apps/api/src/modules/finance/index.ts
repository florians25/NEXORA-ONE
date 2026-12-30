import type { FastifyInstance } from "fastify";
import type { Issue } from "@nexora/domain";
import { message, pickLang } from "../../errors.ts";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { onSupplierInvoice, ledgerRoutes } from "./ledger.ts";
import { accountingRoutes } from "./accounting.ts";
import { closingRoutes } from "./closing.ts";
import { fixedAssetRoutes } from "./fixedassets.ts";
import { dunningRoutes } from "./dunning.ts";
import { inboundRoutes } from "./inbound.ts";
import { expenseRoutes, onExpenseRefund } from "./expenses.ts";
import { invoiceRoutes, recalculateDrafts } from "./invoices.ts";
import { overviewRoutes } from "./overview.ts";
import { portalInvoiceRoutes } from "./portal.ts";
import { paymentRoutes } from "./payments.ts";
import { quickBookingRoutes } from "./quickbooking.ts";
import { receiptHandlers, receiptRoutes } from "./receipts.ts";
import { settingsRoutes } from "./settings.ts";
import { runCheck } from "./validator.ts";
import { systemPrincipal, type JobHandler } from "../communication/jobs.ts";
import type { Stores } from "../communication/storage.ts";
import { storageOf } from "../communication/index.ts";

/** Hintergrundaufgaben des Finanzmoduls */
export const financeHandlers: Record<string, JobHandler> = { "finance.supplier_invoice": { tx: onSupplierInvoice }, "finance.retax": { tx: (c, job) => recalculateDrafts(c, systemPrincipal(job.tenant_id)) }, "finance.check": { run: runCheck }, "finance.expense_refund": { tx: onExpenseRefund }, ...receiptHandlers };

/** Rechnungen und Finanzen */
export async function financePlugin(app: FastifyInstance, { db, config, stores }: { db: Database; config: Config; stores: Stores }) {
  // Nur Kontoauszüge und E-Rechnungen; die Größe begrenzt jede Route selbst
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  // Prüfhinweise tragen ihren Text in der Sprache der Anfrage
  app.addHook("preSerialization", async (req, _reply, payload) => {
    const body = payload as { issues?: Issue[] } | null;
    return Array.isArray(body?.issues) ? { ...body, issues: body.issues.map((i) => ({ ...i, message: message(i.code, pickLang(req.headers["accept-language"])) })) } : payload;
  });
  settingsRoutes(app, { db, config });
  invoiceRoutes(app, { db, config });
  paymentRoutes(app, { db });
  quickBookingRoutes(app, { db });
  receiptRoutes(app, { db, stores, storage: storageOf(config) });
  expenseRoutes(app, { db });
  dunningRoutes(app, { db, config });
  ledgerRoutes(app, { db });
  accountingRoutes(app, { db });
  fixedAssetRoutes(app, { db });
  closingRoutes(app, { db });
  inboundRoutes(app, { db, config, stores });
  overviewRoutes(app, { db });
  portalInvoiceRoutes(app, { db });
}
