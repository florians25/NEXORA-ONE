import { runScheduledReport } from "../controlling/reports.ts";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { onProjectAcceptance } from "../projects/portal.ts";
import { resolve } from "node:path";
import type { Config, StorageConfig } from "../../config.ts";
import type { Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { watchContracts } from "../contracts/analytics.ts";
import { billingJob } from "../contracts/billing.ts";
import { financeHandlers } from "../finance/index.ts";
import { attachmentRoutes, removeFile, scanAttachment } from "./attachments.ts";
import { bounceRoutes } from "./bounce.ts";
import { approve, fetchMail, type InboundContext } from "./inbound.ts";
import { jobRoutes, Worker, type JobHandler } from "./jobs.ts";
import { sendMail } from "./mail.ts";
import { onTicketAssigned, onTicketCreated, onTicketFile, onTicketMessage, onTicketStatus, runEscalations } from "./notify.ts";
import { noticeJobs, noticeRoutes } from "./notices.ts";
import { decisionJobs } from "./decisions.ts";
import { scanArticleFile } from "../knowledge-files.ts";
import { documentJobs } from "../documents/jobs.ts";
import { deskJobs } from "../desk/follow-ups.ts";
import { ODataService } from "../../odata/service.ts";
import { outboxJobs } from "../desk/ticket-functions.ts";
import { deviceJobs } from "../itsm/device-sync.ts";
import { itsmJobs, recurringJobs } from "../itsm/jobs.ts";
import { monitorJobs } from "../itsm/monitor.ts";
import { mobileJobs } from "../mobile/push.ts";
import { assertVersion, notificationRoutes, settingsRoutes } from "./settings.ts";
import { Stores } from "./storage.ts";
import { retentionJobs } from "../operations/retention.ts";
import { repairHandlers } from "../repair/index.ts";
import { scanReplyFile } from "./supplier-reply.ts";
import { scanInvoiceFile } from "../supply/invoices.ts";
import { workflowJobs } from "../workflow/engine.ts";
import { onQuoteDecision, onSalesDue } from "../sales/reminders.ts";
import { timeSheetJobs } from "../time-sheet.ts";
import { repairJobs } from "../repair/continue.ts";
import { timeBillingJobs } from "../time-billing.ts";
import { worktimeJobs } from "../worktime.ts";

export const storageOf = (config: Config): StorageConfig => config.storage ?? { directory: resolve("data/attachments"), maxBytes: 25 * 1024 * 1024 };

/** Hintergrunddienst mit allen Aufgabenarten dieses Moduls. */
export function createWorker(db: Database, base: Config, model: Model, log: Pick<FastifyBaseLogger, "error" | "warn" | "info">): Worker {
  const storage = storageOf(base);
  const config = base.storage ? base : { ...base, storage };
  const handlers: Record<string, JobHandler> = {
    "ticket.created": { tx: onTicketCreated }, "ticket.message": { tx: onTicketMessage }, "ticket.status": { tx: onTicketStatus }, "ticket.assigned": { tx: onTicketAssigned }, "ticket.file": { tx: onTicketFile },
    escalation: { tx: runEscalations }, "mail.send": { run: sendMail }, "mail.fetch": { run: (job, context) => fetchMail(job, { ...context, model }) },
    "sales.due": { tx: onSalesDue }, "sales.decision": { tx: onQuoteDecision }, "project.acceptance": { tx: onProjectAcceptance },
    "contract.billing": billingJob, "contract.watch": { tx: watchContracts },
    "attachment.scan": { run: scanAttachment }, "file.remove": { run: removeFile }, ...financeHandlers,
    ...repairHandlers,
    "supplier_file.scan": { run: scanInvoiceFile }, "supply_reply.scan": { run: scanReplyFile }, ...itsmJobs, ...deviceJobs, ...recurringJobs(model), ...monitorJobs(model), ...deskJobs, ...outboxJobs(new ODataService(model, db)), ...documentJobs, ...mobileJobs, ...workflowJobs(model), ...retentionJobs,
    "controlling.report": { tx: runScheduledReport }, ...noticeJobs, ...decisionJobs, ...worktimeJobs, ...timeSheetJobs, ...timeBillingJobs, ...repairJobs, "kb_file.scan": { run: scanArticleFile },
  };
  return new Worker({ db, config, stores: new Stores(storage) }, handlers, log);
}

/** Kommunikation: Anhänge, Benachrichtigungen, E-Mail-Einstellungen, Prüfablage und Aufgabenübersicht. */
export async function communicationPlugin(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const storage = storageOf(config), stores = new Stores(storage);
  attachmentRoutes(app, { db, stores, config: storage });
  settingsRoutes(app, { db, config });
  bounceRoutes(app, { db });
  notificationRoutes(app, { db });
  noticeRoutes(app, db, config);
  jobRoutes(app, db);

  // ── Prüfablage für eingegangene E-Mails ──
  const context: InboundContext = { db, config, stores, storage, model };
  const uuid = { type: "string", format: "uuid" } as const;
  const params = { type: "object", required: ["id"], properties: { id: uuid } } as const;
  const review = { permission: "ticket.write" };
  app.get("/api/v1/communication/inbound", {
    config: review,
    schema: { tags: ["communication"], summary: "Eingegangene E-Mails, neueste zuerst", querystring: { type: "object", additionalProperties: false, properties: { status: { type: "string", enum: ["accepted", "review", "ignored", "discarded"] } } } },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    counts: Object.fromEntries((await c.query("SELECT status, count(*)::int AS n FROM mail_inbound GROUP BY status")).rows.map((r) => [r.status, r.n])),
    value: (await c.query(
      `SELECT i.id, i.version, i.from_address AS "from", i.from_name AS "fromName", i.subject, i.body, i.size_bytes::int AS size, i.attachment_count AS "attachmentCount", i.received_at AS "receivedAt", i.status, i.reason,
              i.partner_id AS "partnerId", b.name AS "partnerName", i.task_id AS "ticketId", t.number AS "ticketNumber", i.suggested_task_id AS "suggestedTicketId", s.number AS "suggestedNumber", s.partner_id AS "suggestedPartnerId",
              (SELECT e.id FROM einvoice_inbound e WHERE e.mail_id = i.id ORDER BY e.received_at, e.id LIMIT 1) AS "einvoiceId",
              d.kind AS "documentKind", d.id AS "documentId", d.number AS "documentNumber", i.handled_at AS "handledAt", (SELECT display_name FROM app_user u WHERE u.id = i.handled_by) AS "handledBy"
       FROM mail_inbound i LEFT JOIN business_partner b ON b.id = i.partner_id LEFT JOIN task t ON t.id = i.task_id LEFT JOIN task s ON s.id = i.suggested_task_id
       LEFT JOIN supply_reply r ON r.inbound_id = i.id LEFT JOIN supplier_inquiry_supplier v ON v.id = coalesce(r.invitation_id, i.suggested_invitation_id)
       LEFT JOIN LATERAL (SELECT 'orders' AS kind, o.id, o.number FROM purchase_order o WHERE o.id = coalesce(r.order_id, i.suggested_order_id) UNION ALL SELECT 'inquiries', q.id, q.number FROM supplier_inquiry q WHERE q.id = v.inquiry_id
         UNION ALL SELECT 'agreements', a.id, a.number FROM purchase_agreement a WHERE a.id = coalesce(r.agreement_id, i.suggested_agreement_id)) d ON true
       WHERE $1::text IS NULL OR i.status = $1 ORDER BY i.created_at DESC, i.id LIMIT 200`, [(req.query as { status?: string }).status ?? null])).rows,
  })));
  app.post("/api/v1/communication/inbound/:id/accept", {
    config: review,
    schema: {
      tags: ["communication"], summary: "Nachricht als neues Ticket oder als Kundenantwort übernehmen; verlangt If-Match", params,
      body: { type: "object", required: ["partnerId"], additionalProperties: false, properties: { partnerId: uuid, ticketId: uuid, createContact: { type: "boolean", description: "Absender als Ansprechpartner anlegen" } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const match = /^W\/"(\d+)"$/.exec(req.headers["if-match"] ?? "");
    if (!match) throw new AppError(428, "PRECONDITION_REQUIRED");
    const b = req.body as { partnerId: string; ticketId?: string; createContact?: boolean };
    if (b.createContact && !p.permissions.has("partner.write")) throw new AppError(403, "FORBIDDEN");
    return { ticketId: (await approve(context, p, (req.params as { id: string }).id, Number(match[1]), { partnerId: b.partnerId, taskId: b.ticketId, createContact: b.createContact })).taskId };
  });
  app.post("/api/v1/communication/inbound/:id/discard", { config: review, schema: { tags: ["communication"], summary: "Nachricht verwerfen; verlangt If-Match", params } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version, raw_storage, raw_key FROM mail_inbound WHERE id = $1 AND status = 'review' FOR UPDATE", [(req.params as { id: string }).id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("UPDATE mail_inbound SET status = 'discarded', body = '', raw_storage = NULL, raw_key = NULL, handled_by = $2, handled_at = now() WHERE id = $1", [(req.params as { id: string }).id, p.userId]);
      return row;
    });
    if (file.raw_key) await stores.at(file.raw_storage).remove(file.raw_key).catch(() => {});
    return reply.code(204).send();
  });
}
