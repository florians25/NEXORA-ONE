import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import net from "node:net";
import nodemailer from "nodemailer";
import { MAIL_TEMPLATES, REPLY_MARKER, renderBody, renderTemplate, singleLine, type MailLanguage } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { decrypt, encrypt, safeEqual } from "../../crypto.ts";
import type { Client } from "../../db.ts";
import { isPrivateAddress } from "../../outbound.ts";
import { accessFor, dropAccess, type MailAccess } from "./oauth.ts";
import { enqueue, PermanentError, systemPrincipal, type Job, type JobContext } from "./jobs.ts";

export type MailMode = "off" | "record" | "redirect" | "live";
type Security = "tls" | "starttls" | "none";
/** Zeile aus mail_settings; Kennwörter verschlüsselt. Nie ausliefern. */
export interface MailSettings {
  id: string; tenant_id: string; version: number; mode: MailMode; bound_origin: string; redirect_to: string; allowed_domains: string[]; language: MailLanguage;
  from_name: string; from_address: string; smtp_host: string; smtp_port: number; smtp_security: Security; smtp_user: string; smtp_password: string | null;
  inbound_enabled: boolean; inbound_address: string; plus_addressing: boolean; auto_create: boolean; auto_einvoice: boolean; trusted_authserv: string;
  imap_host: string; imap_port: number; imap_security: Security; imap_user: string; imap_password: string | null; imap_folder: string; poll_minutes: number;
  auth_method: "password" | "oauth";
}
export const loadSettings = async (c: Client): Promise<MailSettings> => (await c.query("SELECT * FROM mail_settings")).rows[0];

/** Eine kopierte Datenbank unter anderer Adresse versendet und liest nichts. */
export const isBound = (s: MailSettings, config: Config) => s.bound_origin === config.publicUrl.origin;
export const effectiveMode = (s: MailSettings, config: Config): MailMode => (s.mode !== "off" && isBound(s, config) ? s.mode : "off");

const secretContext = (tenantId: string, purpose: "smtp" | "imap" | "body") => `${tenantId}:mail:${purpose}`;
export const seal = (value: string, tenantId: string, purpose: "smtp" | "imap" | "body", config: Config) => encrypt(value, config.encryptionKey, secretContext(tenantId, purpose));
export const unseal = (value: string, tenantId: string, purpose: "smtp" | "imap" | "body", config: Config) => decrypt(value, config.encryptionKey, secretContext(tenantId, purpose));

// ── Signierter Ticketbezug: 26 Zeichen Kennung, 16 Zeichen (80 Bit) Signatur ──
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
function base32(bytes: Uint8Array): string {
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  const length = Math.ceil((bytes.length * 8) / 5);
  bits <<= BigInt(length * 5 - bytes.length * 8);
  return Array.from({ length }, (_, i) => ALPHABET[Number((bits >> BigInt((length - 1 - i) * 5)) & 31n)]).join("");
}
/** nx = Ticket, nv = Bestellung, Einladung einer Anfrage oder Rahmenvereinbarung. Jede Art hat ihre eigene Signatur, eine Kennung gilt nie für die andere. */
type TokenKind = "nx" | "nv";
function signature(kind: TokenKind, id: string, tenantId: string, config: Config) {
  const key = Buffer.from(hkdfSync("sha256", config.encryptionKey, "", kind === "nx" ? "nexora mail token" : "nexora supply mail token", 32));
  return base32(createHmac("sha256", key).update(`${tenantId}|${id}`).digest().subarray(0, 10));
}
const tokenFor = (kind: TokenKind, id: string, tenantId: string, config: Config) => `${kind}${base32(Buffer.from(id.replaceAll("-", ""), "hex"))}${signature(kind, id, tenantId, config)}`;
export const ticketToken = (taskId: string, tenantId: string, config: Config) => tokenFor("nx", taskId, tenantId, config);
export const supplyToken = (documentId: string, tenantId: string, config: Config) => tokenFor("nv", documentId, tenantId, config);

/** Ticket oder Einkaufsbeleg zum ersten gültigen Token im Text; "invalid", wenn nur gefälschte oder fremde vorkommen. */
export function readToken(text: string, tenantId: string, config: Config, kind: TokenKind = "nx"): string | "invalid" | null {
  const found = text.toLowerCase().match(kind === "nx" ? /nx[a-z2-7]{42}(?![a-z2-7])/g : /nv[a-z2-7]{42}(?![a-z2-7])/g);
  if (!found) return null;
  for (const token of found.slice(0, 50)) {
    let bits = 0n;
    for (const ch of token.slice(2, 28)) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(ch));
    const id = (bits >> 2n).toString(16).padStart(32, "0").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    if (safeEqual(token.slice(28), signature(kind, id, tenantId, config))) return id;
  }
  return "invalid";
}

// ── Verbindungen ──
const PORTS = { smtp: [25, 465, 587, 2525], imap: [143, 993] };

/**
 * Löst den Namen selbst auf und verbindet zur geprüften Adresse: Mandanten erreichen darüber keine Dienste im Netz des Servers,
 * auch nicht über einen Namen, der erst beim zweiten Nachschlagen dorthin zeigt.
 */
export async function connection(kind: "smtp" | "imap", s: MailSettings, config: Config, access?: MailAccess) {
  const [host, port, security, user, password] = access ? [access[kind].host, access[kind].port, access[kind].security, access.user, null] : kind === "smtp"
    ? [s.smtp_host, s.smtp_port, s.smtp_security, s.smtp_user, s.smtp_password] : [s.imap_host, s.imap_port, s.imap_security, s.imap_user, s.imap_password];
  if (!host) throw new PermanentError("Kein Mailserver eingetragen");
  const addresses = await lookup(host, { all: true });
  if (!config.mailPrivateHosts) {
    if (security === "none") throw new PermanentError("Unverschlüsselte Verbindungen sind gesperrt");
    if (!PORTS[kind].includes(port)) throw new PermanentError(`Port ${port} ist gesperrt`);
    if (addresses.some((a) => isPrivateAddress(a.address))) throw new PermanentError("Der Mailserver liegt in einem gesperrten Netz");
  }
  return {
    host: addresses[0]!.address, port, security, secure: security === "tls", ...(net.isIP(host) ? {} : { servername: host }),
    auth: access ? { user, accessToken: access.accessToken } : user ? { user, pass: password ? unseal(password, s.tenant_id, kind, config) : "" } : undefined,
  };
}

export async function smtpTransport(s: MailSettings, config: Config, access?: MailAccess) {
  const { servername, security, auth, ...options } = await connection("smtp", s, config, access);
  return nodemailer.createTransport({
    ...options, ...(auth ? { auth: "accessToken" in auth ? { type: "OAuth2" as const, ...auth } : auth } : {}), requireTLS: security === "starttls", ignoreTLS: security === "none", name: config.publicUrl.hostname, tls: servername ? { servername } : {},
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000, disableFileAccess: true, disableUrlAccess: true,
  });
}

// ── Ausgang ──
export interface Recipient { address: string; name: string; language: MailLanguage | null }
export interface OutboundMail {
  template: string; eventKey: string; recipient: Recipient; values: Record<string, string>;
  task?: { id: string; partnerId: string } | undefined; messageId?: string | undefined;
  /** Kunde der Nachricht, wenn weder Ticket noch Beleg ihn nennt */
  partnerId?: string | undefined;
  /** festgeschriebenes PDF eines Verkaufsbelegs als Anlage */
  sales?: { partnerId: string; fileId: string };
  /** Antworten gehen an diese Adresse statt in das Ticketpostfach */
  replyTo?: string;
  /** Einkaufsbeleg: Ist der Abruf eingerichtet, gehen Antworten in das Postfach und tragen seine Kennung, sonst an `replyTo` */
  supplyId?: string;
  /** Text enthält ein Geheimnis: verschlüsselt ablegen, nur an echte Empfänger, danach löschen */
  secret?: boolean;
}

async function templateText(c: Client, key: string, language: MailLanguage) {
  const own = (await c.query("SELECT subject, body FROM mail_template WHERE key = $1 AND language = $2", [key, language])).rows[0];
  return own ?? MAIL_TEMPLATES.find((t) => t.key === key)![language];
}
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();

/** Legt eine Nachricht samt Versandauftrag in der laufenden Transaktion ab. Liefert, ob sie wirklich versendet werden soll. */
export async function queueMail(c: Client, settings: MailSettings, config: Config, mail: OutboundMail): Promise<boolean> {
  const mode = effectiveMode(settings, config);
  if (mode === "off" || (mail.secret && mode !== "live")) return false;
  const template = MAIL_TEMPLATES.find((t) => t.key === mail.template)!;
  const recipient = mail.recipient.address.trim().toLowerCase();
  const text = await templateText(c, mail.template, mail.recipient.language ?? settings.language);
  const values = { ...mail.values, "recipient.name": mail.recipient.name };
  const subject = singleLine(renderTemplate(text.subject, values)), body = renderBody(text.body, values);
  const blocked = mode === "live" && settings.allowed_domains.length > 0 && !settings.allowed_domains.includes(domainOf(recipient));
  const status = mode === "record" ? "recorded" : blocked ? "suppressed" : "queued";

  const domain = domainOf(settings.from_address);
  const inbox = (settings.inbound_enabled && settings.inbound_address) || "";
  const token = mail.task ? ticketToken(mail.task.id, settings.tenant_id, config) : mail.supplyId && inbox ? supplyToken(mail.supplyId, settings.tenant_id, config) : undefined;
  const [local, inboxDomain] = [inbox.slice(0, inbox.lastIndexOf("@")), domainOf(inbox)];
  // Länger als 64 Zeichen darf der Teil vor dem @ nicht sein; dann trägt nur die Message-ID den Bezug
  const replyTo = token && inbox && settings.plus_addressing && local.length + token.length + 1 <= 64 ? `${local}+${token}@${inboxDomain}` : inbox;
  const lastInbound = mail.task ? (await c.query("SELECT message_ref FROM mail_inbound WHERE task_id = $1 AND from_address = $2 ORDER BY created_at DESC LIMIT 1", [mail.task.id, recipient])).rows[0]?.message_ref
    : token && mail.supplyId ? (await c.query("SELECT message_ref FROM supply_reply WHERE coalesce(order_id, invitation_id, agreement_id) = $1 AND from_address = $2 ORDER BY received_at DESC LIMIT 1", [mail.supplyId, recipient])).rows[0]?.message_ref : undefined;
  const { rows } = await c.query(
    `INSERT INTO mail_outbound (tenant_id, partner_id, task_id, message_id, template, audience, event_key, recipient, recipient_name, subject, body, sealed_body, message_ref, reply_to, thread_refs, status, detail, sales_file_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (tenant_id, event_key, recipient) DO NOTHING RETURNING id`,
    [settings.tenant_id, mail.task?.partnerId ?? mail.sales?.partnerId ?? mail.partnerId ?? null, mail.task?.id ?? null, mail.messageId ?? null, mail.template, template.audience, mail.eventKey, recipient, singleLine(mail.recipient.name),
      subject, mail.secret ? "(Einmal-Link, nicht gespeichert)" : body, mail.secret ? seal(body, settings.tenant_id, "body", config) : null,
      `<${randomBytes(12).toString("hex")}${token ? `.${token}` : ""}@${domain}>`, token && mail.supplyId ? replyTo : mail.replyTo ?? replyTo,
      [...(token ? [`<${token}@${domain}>`] : []), ...(lastInbound ? [lastInbound] : [])], status, blocked ? "domain" : "", mail.sales?.fileId ?? null]);
  if (rows[0] && status === "queued") await enqueue(c, settings.tenant_id, "mail.send", `mail.send:${rows[0].id}`, rows[0].id);
  return Boolean(rows[0]) && status === "queued";
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const toHtml = (text: string) => `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${
  escapeHtml(text).replace(/https?:\/\/[^\s<>]+/g, (url) => `<a href="${url}">${url}</a>`)}</div>`;

/** Sendet eine abgelegte Nachricht. Die Message-ID bleibt bei Wiederholungen gleich, damit Postfächer Dubletten erkennen. */
export async function sendMail(job: Job, { db, config }: JobContext) {
  const system = systemPrincipal(job.tenant_id);
  const loaded = await db.asPrincipal(system, async (c) => ({
    settings: await loadSettings(c), mail: (await c.query("SELECT * FROM mail_outbound WHERE id = $1", [job.ref_id])).rows[0],
    // Anhänge sind unveränderliche Belege aus Finanzen, Vertrieb, Einkauf und Service
    files: (await c.query(
      `SELECT f.name, f.mime, f.content FROM mail_file m JOIN finance_file f ON f.id = m.file_id WHERE m.mail_id = $1
       UNION ALL SELECT f.number || '.pdf', 'application/pdf', f.file FROM sales_file f JOIN mail_outbound m ON m.sales_file_id = f.id WHERE m.id = $1
       UNION ALL SELECT f.number || '.pdf', 'application/pdf', f.file FROM supply_mail s JOIN supply_pdf f ON f.id = s.pdf_id WHERE s.mail_id = $1 AND s.kind = 'document'
       UNION ALL SELECT f.number || '.pdf', 'application/pdf', f.file FROM service_report_mail s JOIN service_report f ON f.id = s.report_id WHERE s.mail_id = $1
       UNION ALL SELECT f.name, 'application/pdf', f.file FROM cash_receipt_mail f WHERE f.mail_id = $1
       UNION ALL SELECT f.number || '.pdf', 'application/pdf', f.file FROM time_sheet f WHERE f.mail_id = $1 ORDER BY mime`, [job.ref_id])).rows as { name: string; mime: string; content: Buffer }[],
  }));
  const { settings, mail, files } = loaded;
  if (!mail || mail.status !== "queued") return;
  const set = (status: string, detail: string, sentTo = "") => db.asPrincipal(system, (c) => c.query(
    `UPDATE mail_outbound SET status = $2, detail = $3, sent_to = $4, sent_at = CASE WHEN $2 = 'sent' THEN now() END, sealed_body = CASE WHEN $2 = 'failed' THEN sealed_body END WHERE id = $1`,
    [mail.id, status, detail, sentTo]));

  // Der Versand kann seit dem Ereignis abgeschaltet oder umgestellt worden sein
  const mode = effectiveMode(settings, config);
  if (mode === "off" || mode === "record" || (mail.sealed_body && mode !== "live")) { await set(mode === "record" ? "recorded" : "suppressed", "mode"); return; }
  if (mode === "live" && settings.allowed_domains.length && !settings.allowed_domains.includes(domainOf(mail.recipient))) { await set("suppressed", "domain"); return; }
  if (["account_link", "password_reset", "status_confirm"].includes(mail.template) && !mail.sealed_body) { await set("suppressed", "expired"); return; }
  const to = mode === "redirect" ? settings.redirect_to : mail.recipient;
  const content = mail.sealed_body ? unseal(mail.sealed_body, job.tenant_id, "body", config) : mail.body;
  const text = `${mail.task_id && mail.audience === "customer" && settings.inbound_enabled ? `${REPLY_MARKER}\n\n` : ""}${mode === "redirect" ? `[Testmodus: eigentlich an ${mail.recipient}]\n\n` : ""}${content}`;
  try {
    const transport = await smtpTransport(settings, config, await accessFor(db, settings, config));
    try {
      await transport.sendMail({
        from: { name: settings.from_name, address: settings.from_address }, to: { name: mode === "redirect" ? "" : mail.recipient_name, address: to },
        ...(mail.reply_to ? { replyTo: mail.reply_to } : {}), subject: mode === "redirect" ? singleLine(`[Test] ${mail.subject}`) : mail.subject,
        messageId: mail.message_ref, references: mail.thread_refs, ...(mail.thread_refs.length ? { inReplyTo: mail.thread_refs.at(-1) } : {}),
        // Andere Systeme sollen darauf nicht automatisch antworten
        headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
        text, html: toHtml(text), ...(files.length ? { attachments: files.map((f) => ({ filename: f.name, contentType: f.mime, content: f.content })) } : {}),
      });
    } finally { transport.close(); }
  } catch (error) {
    const { code, responseCode = 0 } = error as { code?: string; responseCode?: number };
    if (code === "EAUTH" && settings.auth_method === "oauth") await dropAccess(db, job.tenant_id);
    // Eine abgelehnte Anmeldung liegt an den Einstellungen, nicht an der Nachricht: weiter versuchen
    const permanent = error instanceof PermanentError || (responseCode >= 500 && code !== "EAUTH");
    if (permanent || job.attempts >= job.max_attempts) await set("failed", "smtp");
    throw permanent && !(error instanceof PermanentError) ? new PermanentError((error as Error).message) : error;
  }
  await set("sent", mode === "redirect" ? "redirect" : "", to);
}

/** Einmal-Link zusätzlich per E-Mail, sofern der echte Versand eingerichtet ist. Läuft in der Transaktion, die den Link erzeugt. */
export async function queueAccountLink(c: Client, config: Config, tenantId: string, userId: string, url: string, template: "account_link" | "password_reset" = "account_link"): Promise<boolean> {
  const settings = await loadSettings(c);
  if (!settings) return false;
  const user = (await c.query("SELECT email, display_name, language FROM app_user WHERE id = $1", [userId])).rows[0];
  const company = (await c.query("SELECT name FROM tenant WHERE id = $1", [tenantId])).rows[0].name;
  return queueMail(c, settings, config, {
    template, eventKey: `account:${randomBytes(8).toString("hex")}`, secret: true,
    recipient: { address: user.email, name: user.display_name, language: user.language }, values: { "account.url": url, "company.name": company },
  });
}
