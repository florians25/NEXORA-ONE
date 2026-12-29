import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { ImapFlow } from "imapflow";
import PostalMime, { type Email } from "postal-mime";
import { FINAL_STATUSES, htmlToText, isEmail, singleLine, stripQuote, type TicketStatus } from "@nexora/domain";
import type { Config, StorageConfig } from "../../config.ts";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { mailedInvoices, receiveMailed } from "../finance/inbound.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { applyReport, readReport, type DeliveryReport } from "./bounce.ts";
import { insertReply, isSupplierAddress, mentionedSupply, notifySupply, supplyTarget, type SupplyColumn, type SupplyTarget } from "./supplier-reply.ts";
import { insertAttachment, storeFile, type StoredFile } from "./attachments.ts";
import { PermanentError, systemPrincipal, type Job, type JobContext } from "./jobs.ts";
import { connection, isBound, loadSettings, readToken, type MailSettings } from "./mail.ts";
import { notifyReview } from "./notify.ts";
import { accessFor, dropAccess, type MailAccess } from "./oauth.ts";
import type { Stores } from "./storage.ts";

const MAX_MESSAGE = 25 * 1024 * 1024;
const MAX_FILES = 20;
const MAX_BODY = 10_000;
const MAX_PER_HOUR = 20;
const PER_RUN = 50;

export interface InboundContext { db: Database; config: Config; stores: Stores; storage: StorageConfig; model: Model }
export interface Incoming { messageRef: string; from: string; fromName: string; subject: string; body: string; full: string; size: number; receivedAt: Date; email: Email | null; files: { name: string; content: Buffer }[]; report?: DeliveryReport | null }
interface Decision { status: "accepted" | "review" | "ignored"; reason: string; partnerId?: string; taskId?: string; suggestedTaskId?: string; /** Antwort eines Dritten, den wir gefragt haben: nur intern */ external?: string; /** Einkaufsbeleg: angenommen heißt am Beleg abgelegt, sonst Vorschlag für die Prüfung */ supply?: SupplyTarget; automatic?: boolean }

const bytes = (content: ArrayBuffer | Uint8Array | string) => (typeof content === "string" ? Buffer.from(content) : content instanceof Uint8Array ? Buffer.from(content) : Buffer.from(content));

export async function parseMail(raw: Buffer): Promise<Incoming> {
  const email = await PostalMime.parse(raw, { maxNestingDepth: 30, maxHeadersSize: 512 * 1024 });
  const from = email.from && "address" in email.from ? (email.from.address ?? "").trim().toLowerCase() : "";
  // HTML wird nie übernommen, nur sein Text
  const full = (email.text?.trim() ? email.text.slice(0, 200_000) : htmlToText((email.html ?? "").slice(0, 500_000))).replaceAll("\0", "").trim();
  const own = stripQuote(full);
  const date = new Date(email.date ?? "");
  return {
    messageRef: email.messageId?.trim().slice(0, 500) || `<sha256.${createHash("sha256").update(raw).digest("hex")}>`,
    from: from.slice(0, 254), fromName: singleLine(email.from?.name ?? "", 200), subject: singleLine(email.subject ?? ""), full,
    body: own.length > MAX_BODY ? `${own.slice(0, MAX_BODY - 60)}\n\n[Gekürzt, vollständiger Text im Anhang]` : own,
    report: await readReport(raw), size: raw.length, receivedAt: Number.isNaN(date.getTime()) || date.getTime() > Date.now() ? new Date() : date, email,
    // Kleine eingebettete Bilder sind fast immer Signaturen
    files: email.attachments.map((a) => ({ name: a.filename ?? "", content: bytes(a.content), related: a.related })).filter((a) => a.name && a.content.length && !(a.related && a.content.length < 10_240)).slice(0, MAX_FILES),
  };
}

const header = (mail: Incoming, name: string) => mail.email?.headers.find((h) => h.key === name)?.value.trim() ?? "";

/** Automatische Antworten, Verteiler und eigene Nachrichten: niemals beantworten oder übernehmen. */
export function loopReason(mail: Incoming, s: MailSettings): string | null {
  const auto = header(mail, "auto-submitted");
  if (auto && !/^no\b/i.test(auto)) return "auto_submitted";
  if (/^(bulk|junk|list|auto_reply)$/i.test(header(mail, "precedence")) || header(mail, "list-id")) return "bulk";
  if (header(mail, "x-autoreply") || header(mail, "x-autorespond") || /^<>$/.test(header(mail, "return-path")) || /^multipart\/report/i.test(header(mail, "content-type"))) return "auto_submitted";
  if (/^(mailer-daemon|postmaster)@/i.test(mail.from)) return "auto_sender";
  const own = [s.from_address, s.inbound_address].map((a) => a.toLowerCase()).filter(Boolean);
  if (own.includes(mail.from.replace(/\+[^@]*@/, "@"))) return "own_address";
  return null;
}

/** Nur der oberste Eintrag des eigenen Mailservers zählt; tiefer stehende kann der Absender selbst geschrieben haben. */
export function isAuthenticated(mail: Incoming, authserv: string): boolean {
  const value = header(mail, "authentication-results");
  return value.split(";")[0]!.trim().split(/\s+/)[0]!.toLowerCase() === authserv.toLowerCase() && /(^|[;\s])dmarc=pass\b/i.test(value);
}

const isBusy = async (c: Client, address: string) => (await c.query("SELECT count(*)::int AS n FROM mail_inbound WHERE from_address = $1 AND created_at > now() - interval '1 hour'", [address])).rows[0].n >= MAX_PER_HOUR;
/** Aus dem Mailsystem des Lieferanten kommen Auftragsbestätigungen und Abwesenheiten; Unzustellbarkeitsmeldungen und Verteiler zählen nicht als Antwort. */
const isAutoReply = (mail: Incoming, loop: string | null) => loop === "auto_submitted" && !/^multipart\/report/i.test(header(mail, "content-type"));

/** Ticketnummern im Betreff, mit Kürzel aus früherer Zeit oder siebenstellig; sie dienen nur als Vorschlag */
const ticketNumbers = (subject: string) => [...new Set(subject.match(/\b(?:[A-Z]{2,5}-\d{6}|\d{7})\b/g) ?? [])].slice(0, 5);

/**
 * Antwort eines Lieferanten auf einen versendeten Einkaufsbeleg: dieselben Regeln wie beim Ticket. Nur eine gültige Kennung und ein Absender,
 * der zum Lieferanten passt, legen sie am Beleg ab. Alles andere mit Bezug zu einem Beleg geht in die Prüfung; ein Ticket entsteht daraus nie von selbst.
 */
async function decideSupply(c: Client, s: MailSettings, config: Config, mail: Incoming, addressed: string, loop: string | null): Promise<Decision | null> {
  const automatic = isAutoReply(mail, loop);
  if ((loop && !automatic) || !isEmail(mail.from)) return null;
  const token = readToken(addressed, s.tenant_id, config, "nv");
  const target = token && token !== "invalid" ? await supplyTarget(c, token) : null;
  const supply = target ?? (automatic ? null : await mentionedSupply(c, mail.subject, mail.from));
  if (!supply) return token && !loop ? { status: "review", reason: "invalid_token" } : null;
  const review = (reason: string): Decision => ({ status: "review", reason, supply });
  if (token === "invalid") return review("invalid_token");
  if ((await c.query("SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND u.email = $1", [mail.from])).rowCount) return review("staff_sender");
  if (!target) {
    // Die Nummer allein beweist nichts; gibt es dazu ein Ticket, entscheidet der Weg für Tickets
    return (await c.query("SELECT 1 FROM task WHERE number = ANY($1)", [ticketNumbers(mail.subject)])).rowCount ? null : review("subject_only");
  }
  if (!(await isSupplierAddress(c, target, mail.from))) return review("sender_mismatch");
  if (s.trusted_authserv && !isAuthenticated(mail, s.trusted_authserv)) return review("not_authenticated");
  if (await isBusy(c, mail.from)) return review("rate");
  return { status: "accepted", reason: "", partnerId: target.supplierId, supply: target, automatic };
}

/** Zuordnung über Token und Absender. Der Betreff ist höchstens ein Vorschlag für die Prüfung. */
async function decide(c: Client, s: MailSettings, config: Config, mail: Incoming): Promise<Decision> {
  if (mail.report) return { status: "ignored", reason: "bounce" }; // wirkt erst in receive, zusammen mit dem Eintrag
  const loop = loopReason(mail, s);
  const addressed = ["to", "cc", "delivered-to", "x-original-to", "envelope-to", "in-reply-to", "references"].map((h) => mail.email!.headers.filter((x) => x.key === h).map((x) => x.value).join(" ")).join(" ");
  const token = readToken(addressed.slice(0, 50_000), s.tenant_id, config);
  if (!token || token === "invalid") {
    const supplier = await decideSupply(c, s, config, mail, addressed.slice(0, 50_000), loop);
    if (supplier) return supplier;
  }
  if (loop) return { status: "ignored", reason: loop };
  if (!isEmail(mail.from)) return { status: "review", reason: "unknown_sender" };
  const partners = (await c.query(
    `SELECT DISTINCT b.id, b.status FROM business_partner b WHERE b.merged_into_id IS NULL AND (lower(b.email) = $1
       OR EXISTS (SELECT 1 FROM contact k WHERE k.partner_id = b.id AND lower(k.email) = $1)
       OR EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id = b.id AND m.active AND u.email = $1))`, [mail.from])).rows;
  // Dritte, die wir zu genau diesem Ticket gefragt haben. Die Kennung in der Adresse ist der Nachweis, die Nummer im Betreff genügt nicht
  const asked = token && token !== "invalid" ? (await c.query("SELECT x.id, t.id AS task_id, t.partner_id, t.status FROM task_external x JOIN task t ON t.id = x.task_id WHERE x.task_id = $1 AND x.email = $2", [token, mail.from])).rows[0] : null;
  if (asked) {
    const doubt = s.trusted_authserv && !isAuthenticated(mail, s.trusted_authserv) ? "not_authenticated" : await isBusy(c, mail.from) ? "rate" : FINAL_STATUSES.includes(asked.status as TicketStatus) ? "ticket_closed" : "";
    return doubt ? { status: "review", reason: doubt, suggestedTaskId: asked.task_id } : { status: "accepted", reason: "", partnerId: asked.partner_id, taskId: asked.task_id, external: asked.id };
  }
  const internal = (await c.query("SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND u.email = $1", [mail.from])).rowCount;
  // Antworten auf ein zusammengeführtes Ticket gehören zum führenden
  const task = token && token !== "invalid" ? (await c.query("SELECT id, partner_id, status FROM task WHERE id = coalesce((SELECT duplicate_of FROM task WHERE id = $1), $1)", [token])).rows[0] : null;
  const mentioned = task ?? (await c.query("SELECT id, partner_id, status FROM task WHERE number = ANY($1) ORDER BY array_position($1, number) LIMIT 1", [ticketNumbers(mail.subject)])).rows[0] ?? null;
  const partner = partners.length === 1 ? partners[0].id as string : null;
  const review = (reason: string): Decision => ({ status: "review", reason, ...(partner ? { partnerId: partner } : {}), ...(mentioned ? { suggestedTaskId: mentioned.id } : {}) });

  if (internal) return review("staff_sender");
  if (!partners.length) return review("unknown_sender");
  if (token === "invalid") return review("invalid_token");
  if (task && !partners.some((p) => p.id === task.partner_id)) return review("sender_mismatch");
  if (s.trusted_authserv && !isAuthenticated(mail, s.trusted_authserv)) return review("not_authenticated");
  if (await isBusy(c, mail.from)) return review("rate");
  if (task) return FINAL_STATUSES.includes(task.status as TicketStatus) ? review("ticket_closed") : { status: "accepted", reason: "", partnerId: task.partner_id, taskId: task.id };
  if (mentioned) return review("subject_only");
  if (!partner) return review("ambiguous_sender");
  if (partners[0].status !== "active" || !s.auto_create) return review("manual");
  return { status: "accepted", reason: "", partnerId: partner };
}

/** Rechnungen von Lieferanten kommen oft von automatischen Absendern; geantwortet wird darauf nie, eine Schleife ist also ausgeschlossen. */
async function invoicesIn(c: Client, s: MailSettings, mail: Incoming, d: Decision): Promise<Incoming["files"]> {
  if (!s.auto_einvoice || mail.report || d.taskId || !isEmail(mail.from) || ["own_address", "auto_sender", "invalid_token", "sender_mismatch", "rate"].includes(d.reason)) return [];
  if (s.trusted_authserv && !isAuthenticated(mail, s.trusted_authserv)) return [];
  // Leitet ein Kunde eine fremde Rechnung weiter, ist das eine Anfrage und kein Beleg an uns
  if (d.partnerId && !(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [d.partnerId])).rowCount) return [];
  if (await isBusy(c, mail.from)) return [];
  return mailedInvoices(c, mail.files);
}

/** Schreibt als Kunde ohne Konto: dieselbe Logik und dieselben Grenzen wie im Portal, der Absender steht als Verfasser. */
async function writeTicket(c: Client, p: Principal, ctx: InboundContext, mail: Incoming, partnerId: string, taskId: string | undefined, files: StoredFile[], skipped: string[]) {
  const service = new ODataService(ctx.model, ctx.db);
  await c.query("SELECT set_config('app.mail_sender', $1, true), set_config('app.mail_address', $2, true)", [mail.fromName || mail.from, mail.from]);
  const text = [mail.body || "(ohne Text)", ...(skipped.length ? [`[Nicht übernommene Anhänge: ${skipped.join(", ")}]`] : [])].join("\n\n").slice(0, MAX_BODY);
  const post = async (url: string, body: object) => {
    const res = await service.handle({ method: "POST", url, headers: {}, body }, p, "de", c);
    const data = JSON.parse(res.body!) as { ID: string; error?: { code: string } };
    if (res.status !== 201) throw new AppError(res.status, data.error?.code ?? "BAD_REQUEST");
    return data.ID;
  };
  let messageId: string | null = null;
  if (taskId) messageId = await post(`Tickets(${taskId})/Messages`, { Body: text });
  else {
    taskId = await post("Tickets", { Type: "incident", Title: mail.subject || "(ohne Betreff)", Description: text });
    await elevated(c, p, () => c.query(
      "UPDATE task SET contact_id = (SELECT id FROM contact WHERE partner_id = $2 AND lower(email) = $3 ORDER BY is_primary DESC, id LIMIT 1) WHERE id = $1", [taskId, partnerId, mail.from]));
  }
  for (const file of files) await insertAttachment(c, p, ctx.storage, file, { partnerId, taskId, messageId, visibility: "public" });
  return { taskId, messageId };
}

/** Antwort eines Herstellers oder Dienstleisters: interne Notiz samt interner Dateien. Wartete das Ticket auf ihn, läuft es weiter. */
async function writeExternal(c: Client, p: Principal, ctx: InboundContext, mail: Incoming, d: Decision, files: StoredFile[], skipped: string[]): Promise<string> {
  await c.query("SELECT set_config('app.mail_sender', $1, true), set_config('app.mail_address', $2, true)", [mail.fromName || mail.from, mail.from]);
  const text = [mail.body || "(ohne Text)", ...(skipped.length ? [`[Nicht übernommene Anhänge: ${skipped.join(", ")}]`] : [])].join("\n\n").slice(0, MAX_BODY);
  const messageId = (await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4) RETURNING id", [p.tenantId, d.partnerId, d.taskId, text])).rows[0].id as string;
  for (const file of files) await insertAttachment(c, p, ctx.storage, file, { partnerId: d.partnerId!, taskId: d.taskId!, messageId, visibility: "internal" });
  await c.query("SELECT set_config('app.mail_sender', '', true), set_config('app.mail_address', '', true)");
  await c.query("UPDATE task_external SET answered_at = now() WHERE id = $1", [d.external]);
  if ((await c.query("SELECT 1 FROM task WHERE id = $1 AND status = 'waiting' AND wait_reason = 'supplier'", [d.taskId])).rowCount)
    await changeTicketStatus(c, { ...p, permissions: new Set(["ticket.write"]) }, d.taskId!, "*", { status: "in_progress" });
  return messageId;
}

const customer = (tenantId: string, partnerId: string): Principal =>
  ({ tenantId, userId: "", membershipId: "", partnerId, permissions: new Set(["ticket.read", "ticket.create"]) });

async function storeFiles(ctx: InboundContext, tenantId: string, mail: Incoming) {
  const files: StoredFile[] = [], skipped: string[] = [];
  const all = mail.body.length < mail.full.length && /\[Gekürzt/.test(mail.body) ? [...mail.files, { name: "nachricht.txt", content: Buffer.from(mail.full) }] : mail.files;
  for (const file of all)
    try { files.push(await storeFile(ctx.stores, ctx.storage, tenantId, file.name, Readable.from([file.content]), file.content.length)); }
    catch (e) {
      if (!(e instanceof AppError) || e.code === "STORAGE_UNAVAILABLE") { await dropFiles(ctx, files); throw e; }
      skipped.push(singleLine(file.name, 100)); // Typ oder Größe nicht erlaubt
    }
  return { files, skipped };
}
const dropFiles = (ctx: InboundContext, files: StoredFile[]) => Promise.allSettled(files.map((f) => ctx.stores.at(f.storage).remove(f.key)));

async function record(c: Client, tenantId: string, mail: Incoming, d: Decision, more: { messageId?: string | null; raw?: { storage: string; key: string } | null } = {}) {
  const { rows } = await c.query(
    `INSERT INTO mail_inbound (tenant_id, message_ref, from_address, from_name, subject, body, size_bytes, attachment_count, received_at, status, reason, partner_id, task_id, message_id, suggested_task_id, raw_storage, raw_key, suggested_order_id, suggested_invitation_id, suggested_agreement_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (tenant_id, message_ref) DO NOTHING RETURNING id`,
    [tenantId, mail.messageRef, mail.from, mail.fromName, mail.subject, d.status === "ignored" ? "" : mail.body, mail.size, mail.files.length, mail.receivedAt, d.status, d.reason,
      d.partnerId ?? null, d.taskId ?? null, more.messageId ?? null, d.suggestedTaskId ?? null, more.raw?.storage ?? null, more.raw?.key ?? null,
      ...(["order_id", "invitation_id", "agreement_id"] as const).map((column) => (d.status === "review" && d.supply?.column === column ? d.supply.id : null))]);
  if (rows[0] && d.supply) await notifySupply(c, tenantId, rows[0].id, d.supply, mail.fromName || mail.from, d.status === "review");
  else if (rows[0] && d.status === "review") await notifyReview(c, tenantId, rows[0].id, mail.fromName || mail.from, mail.subject);
  return (rows[0]?.id as string | undefined) ?? null;
}

/** Verarbeitet eine Nachricht genau einmal; `after` läuft in derselben Transaktion (Lesestand). */
export async function receive(ctx: InboundContext, tenantId: string, mail: Incoming, raw: Buffer | null, after: (c: Client) => Promise<void> = async () => {}, forced?: Decision): Promise<string> {
  const system = systemPrincipal(tenantId);
  const { known, decision, invoices } = await ctx.db.asPrincipal(system, async (c) => {
    if ((await c.query("SELECT 1 FROM mail_inbound WHERE message_ref = $1", [mail.messageRef])).rowCount) { await after(c); return { known: true, decision: null, invoices: [] }; }
    const s = await loadSettings(c), decision = forced ?? await decide(c, s, ctx.config, mail);
    return { known: false, decision, invoices: forced ? [] : await invoicesIn(c, s, mail, decision) };
  });
  if (known || !decision) return "duplicate";

  if (decision.status === "accepted" && decision.supply) {
    const target = decision.supply, { files, skipped } = await storeFiles(ctx, tenantId, mail);
    try {
      const id = await ctx.db.asPrincipal(system, async (c) => {
        const id = await record(c, tenantId, mail, decision);
        if (id) await insertReply(c, tenantId, ctx.storage, id, target, { ...mail, automatic: Boolean(decision.automatic) }, files, skipped);
        // Eine angehängte E-Rechnung geht wie sonst auch in den Rechnungseingang; die Nachricht bleibt am Beleg lesbar
        if (id && invoices.length) await receiveMailed(c, system, ctx.config, id, invoices);
        await after(c);
        return id;
      });
      if (!id) await dropFiles(ctx, files);
      return id ? "accepted" : "duplicate";
    } catch (e) { await dropFiles(ctx, files); throw e; }
  }
  if (invoices.length) {
    return ctx.db.asPrincipal(system, async (c) => {
      const id = await record(c, tenantId, mail, { status: "accepted", reason: "einvoice", ...(decision.partnerId ? { partnerId: decision.partnerId } : {}) });
      if (id) await receiveMailed(c, system, ctx.config, id, invoices);
      await after(c);
      return id ? "accepted" : "duplicate";
    });
  }
  if (decision.status === "accepted") {
    const { files, skipped } = await storeFiles(ctx, tenantId, mail);
    const p = customer(tenantId, decision.partnerId!);
    if (decision.external) {
      try {
        const id = await ctx.db.asPrincipal(system, async (c) => {
          const messageId = await writeExternal(c, system, ctx, mail, decision, files, skipped), id = await record(c, tenantId, mail, decision, { messageId });
          if (!id) throw new AppError(409, "DUPLICATE");
          await after(c);
          return id;
        });
        return id ? "accepted" : "duplicate";
      } catch (e) {
        await dropFiles(ctx, files);
        if (e instanceof AppError && e.code === "DUPLICATE") return "duplicate";
        throw e;
      }
    }
    try {
      await ctx.db.asPrincipal(p, async (c) => {
        const written = await writeTicket(c, p, ctx, mail, decision.partnerId!, decision.taskId, files, skipped);
        await elevated(c, p, async () => {
          // Ein zweiter Prozess war schneller: alles verwerfen
          if (!(await record(c, tenantId, mail, { ...decision, taskId: written.taskId }, { messageId: written.messageId }))) throw new AppError(409, "DUPLICATE");
          await after(c);
        });
      });
      return "accepted";
    } catch (e) {
      await dropFiles(ctx, files);
      if (e instanceof AppError && e.code === "DUPLICATE") return "duplicate";
      throw e;
    }
  }
  let kept: { storage: string; key: string } | null = null;
  if (decision.status === "review" && raw) {
    kept = { storage: ctx.stores.current, key: ctx.stores.newKey(tenantId) };
    await ctx.stores.at(kept.storage).put(kept.key, Readable.from([raw]), raw.length);
  }
  const saved = await ctx.db.asPrincipal(system, async (c) => {
    if (mail.report && decision.reason === "bounce") decision.reason = await applyReport(c, tenantId, mail.report);
    const first = await record(c, tenantId, mail, decision, { raw: kept });
    await after(c);
    return first;
  });
  if (!saved && kept) await ctx.stores.at(kept.storage).remove(kept.key);
  return decision.status;
}

function personName(mail: Incoming): [string, string] {
  const parts = mail.fromName.split(/\s+/).filter(Boolean);
  return [parts.slice(0, -1).join(" ").slice(0, 100), (parts.at(-1) ?? mail.from).slice(0, 100)];
}

interface KeptRow { message_ref: string; from_address: string; from_name: string; subject: string; body: string; received_at: Date; raw_storage: string | null; raw_key: string | null }
async function originalOf(ctx: InboundContext, row: KeptRow): Promise<Incoming> {
  const chunks: Buffer[] = [];
  if (row.raw_key) for await (const chunk of await ctx.stores.at(row.raw_storage!).get(row.raw_key)) chunks.push(chunk as Buffer);
  return chunks.length ? parseMail(Buffer.concat(chunks))
    : { messageRef: row.message_ref, from: row.from_address, fromName: row.from_name, subject: row.subject, body: row.body, full: row.body, size: 0, receivedAt: row.received_at, email: null, files: [] };
}
const addContact = (c: Client, tenantId: string, partnerId: string, mail: Incoming) => c.query(
  `INSERT INTO contact (tenant_id, partner_id, first_name, last_name, email) SELECT $1,$2,$3,$4,$5
   WHERE NOT EXISTS (SELECT 1 FROM contact WHERE partner_id = $2 AND lower(email) = $5)`, [tenantId, partnerId, ...personName(mail), mail.from]);

/** Vorgeschlagener Einkaufsbeleg einer Nachricht in der Prüfung; ohne Vorschlag gibt es für den Einkauf nichts zu entscheiden. */
async function pendingSupply(c: Client, id: string, version: number, lock = ""): Promise<KeptRow & { target: SupplyTarget }> {
  const row = (await c.query(
    `SELECT m.*, coalesce(o.supplier_id, i.supplier_id, a.supplier_id) AS supplier FROM mail_inbound m LEFT JOIN purchase_order o ON o.id = m.suggested_order_id LEFT JOIN supplier_inquiry_supplier i ON i.id = m.suggested_invitation_id
     LEFT JOIN purchase_agreement a ON a.id = m.suggested_agreement_id WHERE m.id = $1 AND m.status = 'review' AND coalesce(m.suggested_order_id, m.suggested_invitation_id, m.suggested_agreement_id) IS NOT NULL ${lock}`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (row.version !== version) throw new AppError(412, "CONFLICT_VERSION");
  const column = (["order_id", "invitation_id", "agreement_id"] as const).find((x) => row[`suggested_${x}`]) as SupplyColumn;
  return { ...row, target: { column, id: row[`suggested_${column}`], supplierId: row.supplier } };
}
/** Legt eine geprüfte Nachricht auf Entscheidung des Einkaufs an dem Beleg ab, zu dem sie vorgeschlagen ist. */
export async function approveSupply(ctx: InboundContext, p: Principal, id: string, version: number, createContact: boolean): Promise<string> {
  const row = await ctx.db.asPrincipal(p, (c) => pendingSupply(c, id, version)), mail = await originalOf(ctx, row), { files, skipped } = await storeFiles(ctx, p.tenantId, mail);
  let reply: string;
  try {
    reply = await ctx.db.asPrincipal(p, async (c) => {
      const { target } = await pendingSupply(c, id, version, "FOR UPDATE OF m");
      if (createContact) await addContact(c, p.tenantId, target.supplierId, mail);
      await c.query("UPDATE mail_inbound SET status = 'accepted', partner_id = $2, raw_storage = NULL, raw_key = NULL, handled_by = $3, handled_at = now() WHERE id = $1", [id, target.supplierId, p.userId]);
      return insertReply(c, p.tenantId, ctx.storage, id, target, { ...mail, messageRef: row.message_ref, receivedAt: row.received_at, automatic: false }, files, skipped);
    });
  } catch (e) { await dropFiles(ctx, files); throw e; }
  if (row.raw_key) await ctx.stores.at(row.raw_storage!).remove(row.raw_key).catch(() => {});
  return reply;
}
export async function discardSupply(ctx: InboundContext, p: Principal, id: string, version: number) {
  const row = await ctx.db.asPrincipal(p, async (c) => {
    const kept = await pendingSupply(c, id, version, "FOR UPDATE OF m");
    await c.query("UPDATE mail_inbound SET status = 'discarded', body = '', raw_storage = NULL, raw_key = NULL, handled_by = $2, handled_at = now() WHERE id = $1", [id, p.userId]);
    return kept;
  });
  if (row.raw_key) await ctx.stores.at(row.raw_storage!).remove(row.raw_key).catch(() => {});
}

/** Übernimmt eine geprüfte Nachricht aus der Ablage auf Entscheidung eines Mitarbeiters. */
export async function approve(ctx: InboundContext, p: Principal, id: string, version: number | null, target: { partnerId: string; taskId?: string | undefined; createContact?: boolean | undefined }) {
  const load = async (c: Client, lock = "") => {
    const row = (await c.query(`SELECT * FROM mail_inbound WHERE id = $1 ${lock}`, [id])).rows[0];
    if (!row || row.status !== "review") throw new AppError(404, "NOT_FOUND");
    if (version !== null && row.version !== version) throw new AppError(412, "CONFLICT_VERSION");
    return row;
  };
  const row = await ctx.db.asPrincipal(p, async (c) => {
    if (target.taskId) {
      const task = (await c.query("SELECT partner_id, status FROM task WHERE id = $1", [target.taskId])).rows[0];
      if (!task || task.partner_id !== target.partnerId) throw new AppError(409, "REFERENCE_INVALID");
      if (FINAL_STATUSES.includes(task.status)) throw new AppError(409, "TICKET_CLOSED");
    } else if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_customer", [target.partnerId])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
    return load(c);
  });
  const mail = await originalOf(ctx, row);
  const { files, skipped } = await storeFiles(ctx, p.tenantId, mail);
  const acting = customer(p.tenantId, target.partnerId);
  try {
    const written = await ctx.db.asPrincipal(acting, async (c) => {
      await elevated(c, acting, () => load(c, "FOR UPDATE"));
      if (target.createContact)
        await elevated(c, acting, () => addContact(c, p.tenantId, target.partnerId, mail));
      const result = await writeTicket(c, acting, ctx, mail, target.partnerId, target.taskId, files, skipped);
      await elevated(c, acting, async () => {
        await c.query("SELECT set_config('app.user_id', $1, true)", [p.userId]); // Entscheidung im Protokoll dem Mitarbeiter zuordnen
        await c.query(
          "UPDATE mail_inbound SET status = 'accepted', partner_id = $2, task_id = $3, message_id = $4, raw_storage = NULL, raw_key = NULL, handled_by = $5, handled_at = now() WHERE id = $1",
          [id, target.partnerId, result.taskId, result.messageId, p.userId]);
      });
      return result;
    });
    if (row.raw_key) await ctx.stores.at(row.raw_storage).remove(row.raw_key).catch(() => {});
    return written;
  } catch (e) { await dropFiles(ctx, files); throw e; }
}

export async function imapClient(s: MailSettings, config: Config, access?: MailAccess) {
  const { security, auth, ...options } = await connection("imap", s, config, access);
  const client = new ImapFlow({
    ...options, ...(auth ? { auth } : {}), doSTARTTLS: security === "starttls" ? true : security === "none" ? false : undefined,
    logger: false, disableAutoIdle: true, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000,
  } as ConstructorParameters<typeof ImapFlow>[0]);
  client.on("error", () => {}); // der laufende Befehl meldet den Fehler
  return client;
}

/** Ruft neue Nachrichten ab. Beim ersten Mal wird nur der Stand gemerkt: Altbestand erzeugt keine Tickets. */
export async function fetchMail(job: Job, base: JobContext & { model: Model }) {
  const { db, config, stores } = base;
  const system = systemPrincipal(job.tenant_id);
  const { settings, cursor } = await db.asPrincipal(system, async (c) => ({ settings: await loadSettings(c), cursor: (await c.query("SELECT * FROM mail_cursor")).rows[0] }));
  if (!settings.inbound_enabled) return;
  if (!isBound(settings, config)) throw new PermanentError("Der Posteingang gehört zu einer anderen Installation");
  const ctx: InboundContext = { db, config, stores, storage: config.storage!, model: base.model };
  const access = await accessFor(db, settings, config), host = access?.imap.host ?? settings.imap_host;
  const mailbox = `${access?.user ?? settings.imap_user}@${host}/${settings.imap_folder}`;
  const client = await imapClient(settings, config, access);
  try {
    try { await client.connect(); } catch (e) {
      if (access && (e as { authenticationFailed?: boolean }).authenticationFailed) await dropAccess(db, job.tenant_id);
      throw e;
    }
    const lock = await client.getMailboxLock(settings.imap_folder);
    try {
      const box = client.mailbox;
      if (!box) throw new Error("Ordner nicht verfügbar");
      const validity = String(box.uidValidity);
      const advance = (uid: number) => (c: Client) => c.query(
        `INSERT INTO mail_cursor (tenant_id, mailbox, uid_validity, last_uid) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id) DO UPDATE SET mailbox = excluded.mailbox, uid_validity = excluded.uid_validity, last_uid = excluded.last_uid, fetched_at = now()`,
        [job.tenant_id, mailbox, validity, uid]).then(() => {});
      if (!cursor || cursor.mailbox !== mailbox) { await db.asPrincipal(system, advance(box.uidNext - 1)); return; }
      // Hat der Server die Nummerierung gewechselt, nach Datum suchen; bereits Bekanntes erkennt die Message-ID
      const same = cursor.uid_validity === validity;
      const last = same ? Number(cursor.last_uid) : 0;
      const found = (await client.search(same ? { uid: `${last + 1}:*` } : { since: new Date(cursor.fetched_at.getTime() - 86_400_000) }, { uid: true })) || [];
      const uids = found.filter((uid) => uid > last).sort((a, b) => a - b).slice(0, same ? PER_RUN : 500);
      for (const uid of uids) {
        const info = await client.fetchOne(String(uid), { uid: true, size: true, envelope: true }, { uid: true });
        if (!info) continue; // inzwischen gelöscht
        const size = info.size ?? 0;
        const envelope = info.envelope;
        const bare: Incoming = {
          messageRef: envelope?.messageId || `<uid.${validity}.${uid}@${host}>`, from: (envelope?.from?.[0]?.address ?? "").toLowerCase().slice(0, 254), fromName: singleLine(envelope?.from?.[0]?.name ?? ""),
          subject: singleLine(envelope?.subject ?? ""), body: "", full: "", size, receivedAt: new Date(), email: null, files: [],
        };
        if (size > MAX_MESSAGE) { await receive(ctx, job.tenant_id, bare, null, advance(uid), { status: "review", reason: "too_large" }); continue; }
        const source = (await client.fetchOne(String(uid), { source: true }, { uid: true }) || undefined)?.source;
        if (!source) continue;
        let mail: Incoming;
        // Eine unlesbare Nachricht darf das Postfach nicht blockieren
        try { mail = await parseMail(source); }
        catch { await receive(ctx, job.tenant_id, bare, null, advance(uid), { status: "review", reason: "unreadable" }); continue; }
        try { await receive(ctx, job.tenant_id, mail, source, advance(uid)); }
        catch (e) {
          if (!(e instanceof AppError) || e.status >= 500) throw e;
          await receive(ctx, job.tenant_id, mail, source, advance(uid), { status: "review", reason: "rejected" });
        }
        await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {}); // nur zur Übersicht im Postfach
      }
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => client.close());
  }
}
