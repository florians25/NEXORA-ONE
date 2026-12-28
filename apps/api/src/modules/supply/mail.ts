import { isEmail } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { assertDeliverable } from "../communication/bounce.ts";
import { effectiveMode, loadSettings, queueMail } from "../communication/mail.ts";
import { markRead } from "./replies.ts";
import { actorName, invalid } from "./core.ts";
import { paperTenant } from "./pdf.ts";

/** Zuletzt erfolgreich genutzte Adresse des Lieferanten, sonst die aus den Stammdaten; `$partner` ist die Spalte mit dem Lieferanten. */
export const supplierAddress = (partner: string) => `coalesce(
  (SELECT m.recipient FROM supply_mail x JOIN mail_outbound m ON m.id = x.mail_id WHERE x.supplier_id = ${partner} AND m.status <> 'failed' AND m.bounce NOT IN ('failed', 'address') ORDER BY x.created_at DESC LIMIT 1),
  (SELECT nullif(b.email, '') FROM business_partner b WHERE b.id = ${partner}),
  (SELECT k.email FROM contact k WHERE k.partner_id = ${partner} AND k.email <> '' ORDER BY k.is_primary DESC, k.created_at LIMIT 1), '')`;

export interface SupplyMail { id: string; recipient: string; status: string; detail: string; bounce: string; bounceCode: string; sentAt: string | null; createdAt: string; createdBy: string; revision: number; kind: "document" | "cancelled" }
/** Versandnachweise eines Belegs oder einer Einladung, neueste zuerst */
export const supplyMails = async (c: Client, column: "order_id" | "invitation_id" | "agreement_id", ids: string[]): Promise<(SupplyMail & { ref: string })[]> => (await c.query(
  `SELECT m.id, x.${column} AS ref, m.recipient, m.status, m.detail, m.bounce, m.bounce_code AS "bounceCode", m.sent_at AS "sentAt", m.created_at AS "createdAt", x.created_by_name AS "createdBy", f.revision, x.kind
   FROM supply_mail x JOIN mail_outbound m ON m.id = x.mail_id JOIN supply_pdf f ON f.id = x.pdf_id WHERE x.${column} = ANY($1::uuid[]) ORDER BY x.created_at DESC, x.id`, [ids])).rows;

interface Letter {
  template: "purchase_order_sent" | "purchase_order_cancelled" | "supplier_inquiry_sent" | "supplier_inquiry_cancelled" | "purchase_agreement_sent"; type: "purchase_order" | "supplier_inquiry" | "purchase_agreement"; documentId: string; supplierId: string;
  recipient: string; field: string; name: string; operationId: string; message?: string; confirmUndeliverable?: boolean; values: Record<string, string>;
}
/** Legt das festgeschriebene PDF als E-Mail an den Lieferanten ab; Stornos gehen ohne Anhang hinaus und nur, wenn der Beleg vorher versendet wurde. Antworten gehen in das Postfach der Anwendung, wenn der Abruf eingerichtet ist, sonst an die Person, die sendet; derselbe Vorgang sendet nur einmal. */
export async function mailToSupplier(c: Client, p: Principal, config: Config, m: Letter): Promise<{ status: string; recipient: string }> {
  const settings = await loadSettings(c), recipient = m.recipient.trim().toLowerCase();
  if (effectiveMode(settings, config) === "off") throw new AppError(409, "MAIL_OFF");
  if (!isEmail(recipient)) throw invalid(m.field, "INVALID_EMAIL");
  const eventKey = `${m.type}:${m.documentId}:${m.operationId}`;
  const kind = m.template.endsWith("_cancelled") ? "cancelled" : "document";
  const queued = async () => (await c.query("SELECT id, status, recipient FROM mail_outbound WHERE event_key = $1", [eventKey])).rows[0];
  const before = await queued();
  if (before) return { status: before.status, recipient: before.recipient };
  await assertDeliverable(c, recipient, m.confirmUndeliverable);
  const pdf = (await c.query("SELECT id FROM supply_pdf WHERE document_type = $1 AND document_id = $2 ORDER BY revision DESC LIMIT 1", [m.type, m.documentId])).rows[0];
  if (!pdf) throw new AppError(409, "STATE_INVALID");
  if (kind === "cancelled" && !(await c.query("SELECT 1 FROM supply_mail WHERE pdf_id IN (SELECT id FROM supply_pdf WHERE document_type = $1 AND document_id = $2) AND kind = 'document' LIMIT 1", [m.type, m.documentId])).rowCount) throw new AppError(409, "STATE_INVALID");
  const replyTo = (await c.query("SELECT email FROM app_user WHERE id = $1", [p.userId])).rows[0]?.email as string | undefined;
  await queueMail(c, settings, config, {
    template: m.template, eventKey, recipient: { address: recipient, name: m.name, language: null }, ...(replyTo ? { replyTo } : {}), supplyId: m.documentId,
    values: { ...m.values, "company.name": (await paperTenant(c, p)).name, "sender.name": await actorName(c, p), "message.text": m.message?.trim() ?? "" },
  });
  const mail = await queued();
  await c.query("INSERT INTO supply_mail (tenant_id, mail_id, pdf_id, supplier_id, order_id, invitation_id, agreement_id, kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [p.tenantId, mail.id, pdf.id, m.supplierId, m.type === "purchase_order" ? m.documentId : null, m.type === "supplier_inquiry" ? m.documentId : null, m.type === "purchase_agreement" ? m.documentId : null, kind]);
  await markRead(c, p, m.type === "purchase_order" ? "order_id" : m.type === "supplier_inquiry" ? "invitation_id" : "agreement_id", m.documentId);
  return { status: mail.status, recipient };
}
export const mailText = { type: "string", maxLength: 2000 } as const;
export const confirmSchema = { type: "boolean", description: "trotz früherem Rückläufer an diese Adresse senden; ohne die Angabe antwortet der Server mit MAIL_UNDELIVERABLE" } as const;
