import { singleLine } from "@nexora/domain";
import type { StorageConfig } from "../../config.ts";
import type { Client } from "../../db.ts";
import type { StoredFile } from "./attachments.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "./jobs.ts";
import { notifyUsers, staffWith } from "./notice.ts";
import { scan } from "./storage.ts";

// Antworten von Lieferanten auf versendete Anfragen, Bestellungen und Rahmenvereinbarungen: Zuordnung zum Beleg, nie zu einem Ticket

export type SupplyColumn = "order_id" | "invitation_id" | "agreement_id";
export interface SupplyTarget { column: SupplyColumn; /** Bestellung, Einladung einer Anfrage oder Rahmenvereinbarung */ id: string; supplierId: string }

const COLUMN = `CASE WHEN x.order_id IS NOT NULL THEN 'order_id' WHEN x.invitation_id IS NOT NULL THEN 'invitation_id' ELSE 'agreement_id' END AS "column", coalesce(x.order_id, x.invitation_id, x.agreement_id) AS id, x.supplier_id AS "supplierId"`;
/** Beleg zur Antwortkennung; nur wenn er wirklich per E-Mail hinausging. */
export const supplyTarget = async (c: Client, id: string): Promise<SupplyTarget | null> =>
  (await c.query(`SELECT ${COLUMN} FROM supply_mail x WHERE coalesce(x.order_id, x.invitation_id, x.agreement_id) = $1 LIMIT 1`, [id])).rows[0] ?? null;

/** Zum Lieferanten gehören seine Stammadresse, seine Ansprechpartner und die Adressen, an die dieser Beleg ging. */
export async function isSupplierAddress(c: Client, target: SupplyTarget, address: string): Promise<boolean> {
  return Boolean((await c.query(
    `WITH b AS (SELECT p.id, p.email FROM business_partner p WHERE p.id = $1 OR p.id = (SELECT merged_into_id FROM business_partner WHERE id = $1))
     SELECT 1 FROM b WHERE lower(b.email) = $2 UNION ALL SELECT 1 FROM contact k JOIN b ON b.id = k.partner_id WHERE lower(k.email) = $2
     UNION ALL SELECT 1 FROM supply_mail x JOIN mail_outbound m ON m.id = x.mail_id WHERE x.${target.column} = $3 AND lower(m.recipient) = $2 LIMIT 1`, [target.supplierId, address, target.id])).rowCount);
}

/** Beleg zu einer Nummer im Betreff: nur ein Vorschlag für die Prüfung. Eine Anfrage ging an mehrere; hier zählt der Lieferant mit dieser Adresse. */
export async function mentionedSupply(c: Client, subject: string, address: string): Promise<SupplyTarget | null> {
  const numbers = [...new Set(subject.toUpperCase().match(/\b(?:[A-Z]{1,8}-\d{4,9}|\d{7})\b/g) ?? [])].slice(0, 5);
  if (!numbers.length) return null;
  const found = (await c.query(
    `SELECT DISTINCT ${COLUMN} FROM supply_mail x LEFT JOIN purchase_order o ON o.id = x.order_id LEFT JOIN supplier_inquiry_supplier i ON i.id = x.invitation_id LEFT JOIN supplier_inquiry q ON q.id = i.inquiry_id
     LEFT JOIN purchase_agreement a ON a.id = x.agreement_id WHERE coalesce(o.number, q.number, a.number) = ANY($1) LIMIT 50`, [numbers])).rows as SupplyTarget[];
  const own: SupplyTarget[] = [];
  for (const x of found) if (await isSupplierAddress(c, x, address)) own.push(x);
  if (own.length === 1) return own[0]!;
  return own.length || found.length !== 1 ? null : found[0]!;
}

const ROUTE = `SELECT coalesce(o.number, q.number, a.number) AS number, CASE WHEN o.id IS NOT NULL THEN 'purchase/orders/' || o.id WHEN q.id IS NOT NULL THEN 'purchase/inquiries/' || q.id ELSE 'purchase/agreements/' || a.id END AS route, b.name AS supplier
  FROM (SELECT $1::uuid AS id) d LEFT JOIN purchase_order o ON o.id = d.id LEFT JOIN supplier_inquiry_supplier i ON i.id = d.id LEFT JOIN supplier_inquiry q ON q.id = i.inquiry_id LEFT JOIN purchase_agreement a ON a.id = d.id
  LEFT JOIN business_partner b ON b.id = coalesce(o.supplier_id, i.supplier_id, a.supplier_id)`;
/** Hinweis an die Person, die den Beleg zuletzt gesendet hat; gibt es sie nicht mehr, an alle mit Einkaufsrecht. */
export async function notifySupply(c: Client, tenantId: string, inboundId: string, target: SupplyTarget, from: string, review: boolean) {
  const { rows: [doc] } = await c.query(ROUTE, [target.id]);
  const { rows: [sender] } = await c.query(
    `SELECT e.actor_id FROM supply_mail x JOIN audit_event e ON e.entity = 'mail_outbound' AND e.entity_id = x.mail_id AND e.action = 'insert' JOIN membership m ON m.user_id = e.actor_id AND m.tenant_id = e.tenant_id AND m.active AND m.partner_id IS NULL
     WHERE x.${target.column} = $1 ORDER BY x.created_at DESC LIMIT 1`, [target.id]);
  await notifyUsers(c, tenantId, {
    event: "supplier_reply", key: `supplier-reply:${inboundId}`, userIds: sender ? [sender.actor_id] : await staffWith(c, "purchase.write"),
    data: { number: doc.number, title: doc.supplier, actor: singleLine(from, 200), route: doc.route, ...(review ? { reason: "review" } : {}) },
  });
}

export interface ReplyText { messageRef: string; from: string; fromName: string; subject: string; body: string; receivedAt: Date; automatic: boolean }
/** Hält die Antwort unveränderlich am Beleg fest; Anhänge warten auf den Virenscanner, sofern einer eingerichtet ist. */
export async function insertReply(c: Client, tenantId: string, storage: StorageConfig, inboundId: string, target: SupplyTarget, mail: ReplyText, files: StoredFile[], skipped: string[]): Promise<string> {
  const body = [mail.body || "(ohne Text)", ...(skipped.length ? [`[Nicht übernommene Anhänge: ${skipped.join(", ")}]`] : [])].join("\n\n");
  const id = (await c.query(
    `INSERT INTO supply_reply (tenant_id, inbound_id, message_ref, supplier_id, ${target.column}, from_address, from_name, subject, body, automatic, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [tenantId, inboundId, mail.messageRef, target.supplierId, target.id, mail.from, mail.fromName, mail.subject, body, mail.automatic, mail.receivedAt])).rows[0].id as string;
  for (const f of files) {
    const file = (await c.query(
      "INSERT INTO supply_reply_file (tenant_id, reply_id, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [tenantId, id, f.fileName, f.mimeType, f.size, f.sha256, f.storage, f.key, storage.clamd ? "pending" : "unscanned"])).rows[0].id as string;
    if (storage.clamd) await enqueue(c, tenantId, "supply_reply.scan", `supply_reply.scan:${file}`, null, { id: file });
  }
  return id;
}
export async function scanReplyFile(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM supply_reply_file WHERE id = $1 AND scan_status = 'pending'", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE supply_reply_file SET scan_status = $2, scan_detail = $3, scanned_at = now() WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail]));
}
