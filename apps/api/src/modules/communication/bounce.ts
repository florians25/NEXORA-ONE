import type { FastifyInstance } from "fastify";
import PostalMime from "postal-mime";
import { singleLine } from "@nexora/domain";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { notifyUsers, staffWith } from "./notice.ts";
import { customers, loadTicket, responsible } from "./notify.ts";

/** Unzustellbarkeitsnachricht nach RFC 3464: maschinenlesbarer Teil je Empfänger und Kennungen der gemeldeten Nachricht. */
export interface DeliveryReport { messageRefs: string[]; recipients: { addresses: string[]; action: string; code: string; text: string }[] }

const decode = (content: unknown) => (typeof content === "string" ? content : Buffer.from(content as ArrayBuffer).toString("utf8"));
/** Kopfzeilenblöcke, durch Leerzeilen getrennt; Fortsetzungszeilen gehören zur vorigen Zeile. */
function blocks(text: string): Map<string, string>[] {
  return text.replace(/\r\n?/g, "\n").replace(/\n[ \t]+/g, " ").split(/\n\s*\n/).map((block) => {
    const fields = new Map<string, string>();
    for (const line of block.split("\n")) {
      const at = line.indexOf(":"), key = line.slice(0, at).trim().toLowerCase();
      if (at > 0 && !fields.has(key)) fields.set(key, line.slice(at + 1).trim());
    }
    return fields;
  }).filter((f) => f.size > 0);
}
/** „rfc822;name@example.com“; das ursprüngliche Ziel darf nach RFC 3461 als xtext kodiert sein. */
function address(value: string | undefined): string | null {
  const [, type, text] = /^\s*([\w-]+)\s*;\s*(.+)$/.exec(value ?? "") ?? [];
  if (!type || !/^(rfc822|utf-8)$/i.test(type)) return null;
  return text!.replace(/\+([0-9A-F]{2})/g, (_m, hex: string) => { const ch = String.fromCharCode(parseInt(hex, 16)); return /[+=@ -~]/.test(ch) ? ch : ""; }).trim().replace(/^<|>$/g, "").toLowerCase();
}
const plain = (value: string | undefined) => { const text = value?.split(";").slice(1).join(";").trim().replace(/^<|>$/g, "").toLowerCase(); return text && text.includes("@") ? text : null; };
const refs = (value: string | undefined) => value?.match(/<[^<>\s]{3,498}>/g) ?? [];

/** Liest eine Unzustellbarkeitsnachricht; alles andere ergibt null. Fremde Angaben werden nur gelesen, nie geglaubt: siehe applyReport. */
export async function readReport(raw: Buffer): Promise<DeliveryReport | null> {
  const mail = await PostalMime.parse(raw, { maxNestingDepth: 30, maxHeadersSize: 512 * 1024, forceRfc822Attachments: true });
  const type = mail.headers.find((h) => h.key === "content-type")?.value ?? "";
  if (!/^multipart\/report\b/i.test(type.trim()) || !/report-type\s*=\s*"?delivery-status\b/i.test(type)) return null;
  const part = (pattern: RegExp) => mail.attachments.find((a) => pattern.test(a.mimeType));
  const status = part(/^message\/(global-)?delivery-status$/i);
  if (!status) return null;
  const [, ...groups] = blocks(decode(status.content).slice(0, 200_000));
  const original = part(/^(message\/(rfc822|global)|text\/rfc822-headers|message\/global-headers)$/i);
  const from = original && blocks(decode(original.content).slice(0, 200_000))[0];
  // Fehlt die ursprüngliche Nachricht, nennen manche Server sie im Kopf der Meldung
  const own = (key: string) => mail.headers.find((h) => h.key === key)?.value;
  return {
    messageRefs: (from ? refs(from.get("message-id")).slice(0, 1) : [...refs(own("in-reply-to")), ...refs(own("references"))]).slice(0, 20),
    recipients: groups.slice(0, 100).map((f) => {
      const text = singleLine((f.get("diagnostic-code") ?? "").replace(/^\s*[\w-]+\s*;\s*/, ""), 300);
      const code = /^[245]\.\d{1,3}\.\d{1,3}/.exec(f.get("status") ?? "")?.[0] ?? "";
      // Manche Server melden nur 5.0.0 und nennen den genauen Grund im Text der Gegenstelle
      const exact = /^5\.0\.0$|^$/.test(code) ? /\b5\.\d{1,3}\.\d{1,3}\b/.exec(text)?.[0] : undefined;
      return {
        addresses: [...new Set([address(f.get("original-recipient")), plain(f.get("original-recipient")), address(f.get("final-recipient")), plain(f.get("final-recipient"))].filter((a): a is string => Boolean(a)))],
        action: (f.get("action") ?? "").toLowerCase(), code: exact ?? code, text,
      };
    }).filter((r) => r.addresses.length > 0),
  };
}

/** Statuscodes nach RFC 3463 und RFC 7505, die sagen, dass es diese Adresse nicht (mehr) gibt; volle Postfächer, Filter und Störungen zählen nicht. */
const NO_SUCH_ADDRESS = /^5\.(1\.(1|2|3|6|10)|2\.1)$/;

/**
 * Ordnet die Meldung einer eigenen versendeten Nachricht zu. Den Absender einer Meldung kann jeder fälschen; wirksam wird sie nur,
 * wenn Message-ID (96 Bit Zufall) und Empfänger zu derselben Nachricht passen, die wirklich hinausging.
 */
export async function applyReport(c: Client, tenantId: string, report: DeliveryReport): Promise<"bounce" | "bounce_unknown"> {
  let matched = false;
  for (const r of report.recipients) {
    if (!["failed", "delayed"].includes(r.action) || !report.messageRefs.length) continue;
    const { rows: [mail] } = await c.query(
      "SELECT * FROM mail_outbound WHERE message_ref = ANY($1) AND status = 'sent' AND lower(sent_to) = ANY($2) ORDER BY created_at DESC LIMIT 1 FOR UPDATE", [report.messageRefs, r.addresses]);
    if (!mail) continue;
    matched = true;
    // Im Testmodus ging sie an die Umleitungsadresse; über den eigentlichen Empfänger sagt das nichts
    const direct = mail.sent_to.toLowerCase() === mail.recipient.toLowerCase();
    const kind = r.action === "delayed" ? "delayed" : NO_SUCH_ADDRESS.test(r.code) && direct ? "address" : "failed";
    // Eine spätere Verzögerungsmeldung nimmt ein endgültiges Ergebnis nicht zurück
    if (mail.bounce === "address" || mail.bounce === kind || (mail.bounce === "failed" && kind === "delayed")) continue;
    await c.query("UPDATE mail_outbound SET bounce = $2, bounce_code = $3, bounce_text = $4, bounced_at = now() WHERE id = $1", [mail.id, kind, r.code, r.text]);
    if (kind === "delayed") continue;
    if (kind === "address") await c.query("INSERT INTO mail_undeliverable (tenant_id, address, code, outbound_id) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, address) DO NOTHING", [tenantId, mail.recipient.toLowerCase(), r.code, mail.id]);
    await notifyUsers(c, tenantId, { event: "mail_bounce", key: `bounce:${mail.id}`, taskId: mail.task_id, ...(await concerned(c, mail)) });
  }
  return matched ? "bounce" : "bounce_unknown";
}

/** Zuständig: beim Ticket wie bei jeder Meldung, sonst wer die Nachricht ausgelöst hat, sonst wer solche Belege versendet. */
async function concerned(c: Client, mail: { id: string; task_id: string | null; recipient: string; subject: string; sales_file_id: string | null }): Promise<{ userIds: string[]; data: Record<string, unknown> }> {
  const actor = mail.recipient;
  if (mail.task_id) {
    const ticket = await loadTicket(c, mail.task_id);
    return { userIds: (await responsible(c, ticket)).flatMap((p) => p.userId ?? []), data: { number: ticket.number, title: ticket.title, actor } };
  }
  const { rows: [sender] } = await c.query(
    `SELECT e.actor_id FROM audit_event e JOIN membership m ON m.user_id = e.actor_id AND m.tenant_id = e.tenant_id AND m.active AND m.partner_id IS NULL
     WHERE e.entity = 'mail_outbound' AND e.entity_id = $1 AND e.action = 'insert'`, [mail.id]);
  const { rows: [invoice] } = await c.query("SELECT invoice_id AS id FROM mail_file WHERE mail_id = $1 AND invoice_id IS NOT NULL LIMIT 1", [mail.id]);
  const { rows: [document] } = await c.query("SELECT d.id, d.kind FROM sales_file f JOIN sales_document d ON d.id = f.document_id WHERE f.id = $1", [mail.sales_file_id]);
  const finance = Boolean(invoice) || Boolean((await c.query("SELECT 1 FROM mail_file WHERE mail_id = $1", [mail.id])).rowCount);
  const { rows: [supply] } = await c.query("SELECT m.order_id, m.agreement_id, i.inquiry_id FROM supply_mail m LEFT JOIN supplier_inquiry_supplier i ON i.id = m.invitation_id WHERE m.mail_id = $1", [mail.id]);
  if (supply) return {
    userIds: sender ? [sender.actor_id] : await staffWith(c, "purchase.write"), data: { title: mail.subject, actor, route: supply.order_id ? `purchase/orders/${supply.order_id}` : supply.agreement_id ? `purchase/agreements/${supply.agreement_id}` : `purchase/inquiries/${supply.inquiry_id}` },
  };
  const { rows: [report] } = await c.query("SELECT r.order_id FROM service_report_mail m JOIN service_report r ON r.id = m.report_id WHERE m.mail_id = $1", [mail.id]);
  if (report) return { userIds: sender ? [sender.actor_id] : await staffWith(c, "order.write"), data: { title: mail.subject, actor, route: `orders/${report.order_id}` } };
  const { rows: [sheet] } = await c.query("SELECT partner_id FROM time_sheet WHERE mail_id = $1", [mail.id]);
  if (sheet) return { userIds: sender ? [sender.actor_id] : await staffWith(c, "time.approve"), data: { title: mail.subject, actor, route: `partners/${sheet.partner_id}` } };
  return {
    userIds: sender ? [sender.actor_id] : await staffWith(c, finance ? "invoice.issue" : document ? "sales.write" : "tenant.write"),
    data: { title: mail.subject, actor, route: invoice ? `finance/invoices/${invoice.id}` : document ? `${document.kind === "order" ? "sales-orders" : "quotes"}/${document.id}` : finance ? "finance/dunning" : sender || document ? undefined : "communication/outgoing" },
  };
}

/** Die Adresse wurde zuletzt als nicht vorhanden gemeldet. */
export const isUndeliverable = async (c: Client, address: string): Promise<boolean> => Boolean((await c.query("SELECT 1 FROM mail_undeliverable WHERE address = $1", [address.trim().toLowerCase()])).rowCount);
/** Vor einem Versand von Hand: Rückfrage, wenn die Adresse zuletzt als nicht vorhanden gemeldet wurde. */
export async function assertDeliverable(c: Client, recipient: string, confirmed: boolean | undefined) {
  if (!confirmed && await isUndeliverable(c, recipient)) throw new AppError(409, "MAIL_UNDELIVERABLE");
}

export function bounceRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["communication"];
  app.get("/api/v1/tickets/:id/mail-problems", { config: { permission: "ticket.internal" }, schema: { tags, summary: "Unzustellbare Nachrichten zu einem Ticket und Beteiligte, deren Adresse es nicht mehr gibt", params: idParams } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => {
      const ticket = await loadTicket(c, idOf(req));
      if (!ticket) throw new AppError(404, "NOT_FOUND");
      const people = (await customers(c, ticket)).map((p) => p.email.toLowerCase());
      return {
        bounces: (await c.query(`SELECT id, recipient, subject, bounce AS kind, bounce_code AS code, bounce_text AS text, bounced_at AS at FROM mail_outbound WHERE task_id = $1 AND bounce <> '' ORDER BY bounced_at DESC LIMIT 20`, [ticket.id])).rows,
        undeliverable: (await c.query("SELECT address FROM mail_undeliverable WHERE address = ANY($1) ORDER BY address", [people])).rows.map((r) => r.address as string),
      };
    }));
  app.get("/api/v1/communication/undeliverable", {
    config: { permission: "partner.read" },
    schema: { tags, summary: "Unzustellbare Adressen eines Geschäftspartners: seine eigene, die der Ansprechpartner und der Portalzugänge", querystring: { type: "object", additionalProperties: false, required: ["partnerId"], properties: { partnerId: uuid } } },
  }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT u.id, u.address, u.code, u.created_at AS "since" FROM mail_undeliverable u WHERE u.address IN (
         SELECT lower(email) FROM contact WHERE partner_id = $1 UNION SELECT lower(email) FROM business_partner WHERE id = $1
         UNION SELECT lower(a.email) FROM membership m JOIN app_user a ON a.id = m.user_id WHERE m.partner_id = $1) ORDER BY u.address`, [(req.query as { partnerId: string }).partnerId]))).rows,
  }));
  app.delete("/api/v1/communication/undeliverable/:id", { config: { permission: "partner.write" }, schema: { tags, summary: "Kennzeichnung aufheben, weil die Adresse wieder erreichbar ist", params: idParams } }, async (req, reply) => {
    if (!(await db.asPrincipal(requirePrincipal(req), (c) => c.query("DELETE FROM mail_undeliverable WHERE id = $1", [idOf(req)]))).rowCount) throw new AppError(404, "NOT_FOUND");
    return reply.code(204).send();
  });
}
