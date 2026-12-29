import { NOTIFICATION_EVENTS, type MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import type { Client } from "../../db.ts";
import { enqueue, type Job, type JobContext } from "./jobs.ts";
import { loadSettings, queueMail, type MailSettings } from "./mail.ts";

export interface Person { userId: string | null; email: string; name: string; language: MailLanguage | null }
export interface Ticket {
  id: string; tenant_id: string; partner_id: string; number: string; title: string; description: string; status: string; wait_reason: string | null; priority: number; resolution: string;
  assignee_id: string | null; contact_id: string | null; created_by: string | null; partner_name: string; company: string; time_zone: string;
}
interface EventPayload { id: string; actor: string | null; sender: string | null; external: boolean; from?: string; to?: string; assignee?: string; file?: string }

// Texte in E-Mails; die Oberfläche übersetzt selbst
const STATUS: Record<string, [string, string]> = {
  new: ["Neu", "New"], approval: ["Wartet auf Genehmigung", "Awaiting approval"], in_progress: ["In Bearbeitung", "In progress"], waiting: ["Wartet", "Waiting"],
  "waiting.customer": ["Wartet auf Ihre Rückmeldung", "Waiting for your reply"], "waiting.supplier": ["Wartet auf Lieferanten", "Waiting for supplier"], "waiting.appointment": ["Wartet auf Termin", "Waiting for appointment"],
  resolved: ["Gelöst", "Resolved"], closed: ["Abgeschlossen", "Closed"], rejected: ["Abgelehnt", "Rejected"], cancelled: ["Storniert", "Cancelled"],
};
const PRIORITY: [string, string][] = [["Kritisch", "Critical"], ["Hoch", "High"], ["Mittel", "Medium"], ["Niedrig", "Low"]];
export const pick = (pair: [string, string] | undefined, language: MailLanguage, fallback = "") => pair?.[language === "en" ? 1 : 0] ?? fallback;

const PEOPLE = `SELECT u.id AS "userId", u.email, u.display_name AS name, u.language FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.tenant_id = current_tenant() AND m.active`;

export async function loadTicket(c: Client, id: string): Promise<Ticket> {
  return (await c.query(
    `SELECT t.*, b.name AS partner_name, n.name AS company, n.time_zone FROM task t JOIN business_partner b ON b.id = t.partner_id JOIN tenant n ON n.id = t.tenant_id WHERE t.id = $1`, [id])).rows[0];
}
/** Interne Personen mit einem Recht */
export async function withPermission(c: Client, permission: string): Promise<Person[]> {
  return (await c.query(`${PEOPLE} AND m.partner_id IS NULL AND EXISTS (SELECT 1 FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id AND $1 = ANY(r.permissions))`, [permission])).rows;
}
/** Zuständig ist die eingetragene Person, sonst alle, die Tickets bearbeiten dürfen. */
const team = (c: Client) => withPermission(c, "ticket.write");
async function owners(c: Client): Promise<Person[]> {
  return (await c.query(`${PEOPLE} AND m.partner_id IS NULL AND EXISTS (SELECT 1 FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id AND r.key = 'owner')`)).rows;
}
export async function user(c: Client, id: string | null): Promise<Person[]> {
  return id ? (await c.query(`${PEOPLE} AND m.partner_id IS NULL AND u.id = $1`, [id])).rows : [];
}
export const responsible = async (c: Client, t: Ticket) => { const own = await user(c, t.assignee_id); return own.length ? own : team(c); };

/** Beobachter erhalten denselben Hinweis wie die zuständige Person, nie doppelt. */
async function withWatchers(c: Client, t: Ticket, people: Person[]): Promise<Person[]> {
  const more: Person[] = (await c.query(`${PEOPLE} AND m.partner_id IS NULL AND u.id IN (SELECT w.user_id FROM task_watcher w WHERE w.task_id = $1)`, [t.id])).rows;
  return [...people, ...more.filter((w) => !people.some((x) => x.userId === w.userId))];
}

/** Kundenseite: Ansprechpartner des Tickets, Personen in Kopie, Ersteller und alle Kundenbenutzer, die dort öffentlich geschrieben haben. */
export async function customers(c: Client, t: Ticket): Promise<Person[]> {
  const users: Person[] = (await c.query(
    `${PEOPLE} AND m.partner_id = $1 AND (u.id = $2 OR EXISTS (SELECT 1 FROM task_message x WHERE x.task_id = $3 AND x.author_id = u.id AND x.visibility = 'public'))`,
    [t.partner_id, t.created_by, t.id])).rows;
  // Wer per E-Mail beteiligt ist, wurde beim Übernehmen dem Kunden zugeordnet
  for (const sender of (await c.query("SELECT DISTINCT ON (from_address) from_address, from_name FROM mail_inbound WHERE task_id = $1 AND status = 'accepted' AND NOT EXISTS (SELECT 1 FROM task_external x WHERE x.task_id = $1 AND x.email = lower(from_address))", [t.id])).rows)
    if (!users.some((u) => u.email === sender.from_address)) {
      const known: Person | undefined = (await c.query(`${PEOPLE} AND m.partner_id = $1 AND u.email = $2`, [t.partner_id, sender.from_address])).rows[0];
      users.push(known ?? { userId: null, email: sender.from_address, name: sender.from_name || sender.from_address, language: null });
    }
  // Ansprechpartner und wer am Ticket in Kopie eingetragen ist
  const copies = (await c.query("SELECT contact_id FROM task_contact WHERE task_id = $1 AND in_copy ORDER BY created_at, id", [t.id])).rows.map((r) => r.contact_id as string);
  for (const id of new Set([...(t.contact_id ? [t.contact_id] : []), ...copies])) {
    const person = await contactPerson(c, t.partner_id, id);
    if (person && !users.some((u) => u.email.toLowerCase() === person.email.toLowerCase())) users.push(person);
  }
  return users;
}
/** Ansprechpartner mit E-Mail-Adresse. Hat er einen Zugang, gelten dessen Einstellungen. */
export async function contactPerson(c: Client, partnerId: string, contactId: string): Promise<Person | undefined> {
  const contact = (await c.query(
    `SELECT k.email, trim(k.first_name || ' ' || k.last_name) AS name FROM contact k WHERE k.id = $1 AND k.partner_id = $2 AND k.email <> ''`, [contactId, partnerId])).rows[0];
  const account: Person | undefined = contact && (await c.query(`${PEOPLE} AND m.partner_id = $1 AND u.email = lower($2)`, [partnerId, contact.email])).rows[0];
  return account ?? (contact && { userId: null, email: contact.email, name: contact.name, language: null });
}
/** Zugang eines Kunden, sofern er zum Geschäftspartner gehört */
export async function customerAccount(c: Client, partnerId: string, userId: string): Promise<Person | undefined> {
  return (await c.query(`${PEOPLE} AND m.partner_id = $1 AND u.id = $2`, [partnerId, userId])).rows[0];
}

interface Audience {
  event: string; key: string; people: Person[]; settings: MailSettings; config: Config; template?: string | undefined; messageId?: string | undefined;
  /** erhält E-Mail, aber keinen Hinweis in der Anwendung, z. B. Eingangsbestätigung an den Absender selbst */
  mailOnly?: string | null | undefined;
  /** nur E-Mail, weil die Anwendung schon einzeln hinweist */
  noApp?: boolean;
}
interface Notice extends Audience {
  tenantId: string; data: Record<string, unknown>; values?: ((language: MailLanguage) => Record<string, string>) | undefined;
  /** öffnet beim Antippen das Ticket */
  ticketId?: string; task?: { id: string; partnerId: string } | undefined; partnerId?: string | undefined;
}
/** Einziger Weg für Hinweise und E-Mails an Personen: beachtet deren Einstellung je Ereignis, danach Betriebsart und Sperren des Versands. */
export async function notify(c: Client, d: Notice) {
  const event = NOTIFICATION_EVENTS.find((e) => e.key === d.event)!;
  const ids = d.people.flatMap((p) => p.userId ?? []);
  const own = new Map((await c.query("SELECT user_id, in_app, email FROM notification_preference WHERE event = $1 AND user_id = ANY($2)", [d.event, ids])).rows.map((r) => [r.user_id, r]));
  for (const person of d.people) {
    const wants = own.get(person.userId);
    if (person.userId && (wants?.in_app ?? event.app) && !d.noApp && person.userId !== d.mailOnly)
      await c.query(
        "INSERT INTO notification (tenant_id, user_id, event, event_key, task_id, data) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING",
        [d.tenantId, person.userId, d.event, d.key, d.ticketId ?? null, JSON.stringify(d.data)]);
    // Ohne Zugang gibt es keine eigene Einstellung: Wer hier ankommt, soll die Nachricht erhalten
    if (!d.template || !event.mailable || (person.userId && !(wants?.email ?? event.email))) continue;
    await queueMail(c, d.settings, d.config, {
      template: d.template, eventKey: d.key, recipient: { address: person.email, name: person.name, language: person.language }, task: d.task, partnerId: d.partnerId, messageId: d.messageId,
      values: d.values?.(person.language ?? d.settings.language) ?? {},
    });
  }
}

interface Delivery extends Audience { ticket: Ticket; data?: Record<string, unknown>; values?: ((language: MailLanguage) => Record<string, string>) | undefined }
export async function deliver(c: Client, { ticket: t, data, values, ...d }: Delivery) {
  await notify(c, {
    ...d, tenantId: t.tenant_id, ticketId: t.id, task: { id: t.id, partnerId: t.partner_id }, data: { number: t.number, title: t.title, ...data },
    values: (language) => ({
      "company.name": t.company, "customer.name": t.partner_name, "ticket.number": t.number, "ticket.title": t.title, "ticket.description": t.description, "ticket.resolution": t.resolution,
      "ticket.status": pick(STATUS[t.wait_reason ? `waiting.${t.wait_reason}` : t.status], language, t.status), "ticket.priority": pick(PRIORITY[t.priority - 1], language),
      // Vorlagen für Kunden führen ins Portal, die des Teams in die interne Anwendung
      "ticket.url": d.template?.startsWith("customer_") ? portalUrl(d.config, `tickets/${t.id}`) : new URL(`/#/tickets/${t.id}`, d.config.publicUrl).href, ...values?.(language),
    }),
  });
}

const actorName = async (c: Client, e: EventPayload) =>
  e.sender ?? (e.actor && (await c.query("SELECT display_name FROM app_user WHERE id = $1", [e.actor])).rows[0]?.display_name) ?? "System";
const without = (people: Person[], actor: string | null) => people.filter((p) => !actor || p.userId !== actor);

export async function onTicketCreated(c: Client, job: Job, { config }: JobContext) {
  const e = job.payload as unknown as EventPayload;
  const [ticket, settings, actor] = [await loadTicket(c, e.id), await loadSettings(c), await actorName(c, e)];
  const base = { event: "ticket_created", ticket, settings, config, data: { actor } };
  await deliver(c, { ...base, key: `created:${ticket.id}`, people: await customers(c, ticket), template: "customer_created", mailOnly: e.actor });
  await deliver(c, { ...base, key: `created:${ticket.id}`, people: without(await responsible(c, ticket), e.actor), template: "staff_created", data: { actor, partner: ticket.partner_name } });
}

export async function onTicketMessage(c: Client, job: Job, { config }: JobContext) {
  const e = job.payload as unknown as EventPayload;
  const message = (await c.query("SELECT * FROM task_message WHERE id = $1", [e.id])).rows[0];
  const [ticket, settings] = [await loadTicket(c, message.task_id), await loadSettings(c)];
  const key = `message:${message.id}`;
  if (message.visibility !== "public") {
    // Interne Notiz: ausschließlich die zuständige Person und nur in der Anwendung, ohne Text
    await deliver(c, { event: "ticket_note", key, ticket, settings, config, people: without(await withWatchers(c, ticket, await (e.sender ? responsible(c, ticket) : user(c, ticket.assignee_id))), e.actor), data: { actor: message.author_name } });
    return;
  }
  const toStaff = message.from_customer as boolean;
  await deliver(c, {
    event: "ticket_reply", key, ticket, settings, config, data: { actor: message.author_name }, messageId: message.id,
    people: without(toStaff ? await withWatchers(c, ticket, await responsible(c, ticket)) : await customers(c, ticket), e.actor), template: toStaff ? "staff_reply" : "customer_reply",
    values: () => ({ "message.author": message.author_name, "message.text": message.body }),
  });
}

export async function onTicketStatus(c: Client, job: Job, { config }: JobContext) {
  const e = job.payload as unknown as EventPayload;
  // Genehmigte Bestellung: Wer Aufgaben daraus hat, erfährt es; andere Tickets übergeht die Aufgabe
  if (e.from === "approval") await enqueue(c, job.tenant_id, "order.ready", `order.ready:${e.id}`, e.id);
  const [ticket, settings, actor] = [await loadTicket(c, e.id), await loadSettings(c), await actorName(c, e)];
  // Den Stand des Ereignisses melden, nicht einen inzwischen neueren
  const current = { ...ticket, status: e.to!, wait_reason: e.to === ticket.status ? ticket.wait_reason : null };
  const base = { event: "ticket_status", key: `status:${job.id}`, ticket: current, settings, config, data: { actor, status: e.to }, values: () => ({ "actor.name": actor }) };
  // Eine Begründung entsteht in derselben Transaktion und trägt den Status schon in ihrer eigenen Nachricht
  const explained = (await c.query("SELECT 1 FROM task_message WHERE task_id = $1 AND created_at = (SELECT created_at FROM job WHERE id = $2) AND visibility = 'public'", [ticket.id, job.id])).rowCount;
  if (!e.external)
    await deliver(c, { ...base, people: without(await customers(c, ticket), e.actor), template: e.to === "resolved" ? "customer_resolved" : explained ? undefined : "customer_status" });
  // Schreibt der Kunde und das Ticket läuft dadurch weiter, genügt die Meldung über seine Antwort
  if (!(e.external && explained && e.to === "in_progress" && e.from === "waiting"))
    await deliver(c, { ...base, people: without(await withWatchers(c, ticket, await user(c, ticket.assignee_id)), e.actor), template: explained && e.external ? undefined : "staff_status" });
}

export async function onTicketAssigned(c: Client, job: Job, { config }: JobContext) {
  const e = job.payload as unknown as EventPayload;
  if (e.actor === e.assignee) return;
  const [ticket, settings, actor] = [await loadTicket(c, e.id), await loadSettings(c), await actorName(c, e)];
  await deliver(c, { event: "ticket_assigned", key: `assigned:${job.id}`, ticket, settings, config, people: await user(c, e.assignee ?? null), template: "staff_assigned", data: { actor }, values: () => ({ "actor.name": actor }) });
}

export async function onTicketFile(c: Client, job: Job, { config }: JobContext) {
  const e = job.payload as unknown as EventPayload;
  const file = (await c.query("SELECT visibility, file_name, uploaded_by_name FROM attachment WHERE id = $1", [e.id])).rows[0];
  const [ticket, settings] = [await loadTicket(c, job.ref_id!), await loadSettings(c)];
  const people = e.external || file.visibility !== "public" ? await user(c, ticket.assignee_id) : [...await customers(c, ticket), ...await user(c, ticket.assignee_id)];
  await deliver(c, { event: "ticket_file", key: `file:${job.id}`, ticket, settings, config, people: without(people, e.actor), data: { actor: file.uploaded_by_name, file: file.file_name } });
}

/** Meldet dem Team eine Nachricht in der Prüfablage. */
export async function notifyReview(c: Client, tenantId: string, inboundId: string, sender: string, subject: string) {
  for (const p of await team(c))
    await c.query(
      `INSERT INTO notification (tenant_id, user_id, event, event_key, data) SELECT $1,$2,'mail_review',$3,$4
       WHERE NOT EXISTS (SELECT 1 FROM notification_preference WHERE user_id = $2 AND event = 'mail_review' AND NOT in_app) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`,
      [tenantId, p.userId, `review:${inboundId}`, JSON.stringify({ actor: sender, title: subject })]);
}

/** Löst fällige Stufen aus. Nach einer Pause des Dienstes meldet je Uhr nur die höchste erreichte Stufe, die übrigen gelten als überholt. */
export async function runEscalations(c: Client, job: Job, { config }: JobContext) {
  const { rows } = await c.query(
    `SELECT s.id AS step, s.offset_minutes, s.recipients, k.id AS clock, k.target, k.due_at, k.task_id, now() >= k.due_at AS overdue,
            EXISTS (SELECT 1 FROM escalation_event e JOIN escalation_step o ON o.id = e.step_id WHERE e.clock_id = k.id AND o.offset_minutes > s.offset_minutes) AS passed
     FROM sla_clock k JOIN task t ON t.id = k.task_id JOIN escalation_step s ON s.target = k.target AND s.active
     WHERE k.stopped_at IS NULL AND k.paused_at IS NULL AND k.due_at + make_interval(mins => s.offset_minutes) <= now()
       AND t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')
       AND NOT EXISTS (SELECT 1 FROM escalation_event e WHERE e.clock_id = k.id AND e.step_id = s.id)
     ORDER BY k.id, s.offset_minutes DESC FOR UPDATE OF k`);
  const settings = await loadSettings(c);
  let last = "";
  for (const r of rows) {
    const notified = r.clock !== last && !r.passed;
    last = r.clock;
    const first = await c.query("INSERT INTO escalation_event (tenant_id, step_id, clock_id, due_at, notified) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, step_id, clock_id) DO NOTHING RETURNING id",
      [job.tenant_id, r.step, r.clock, r.due_at, notified]);
    if (!first.rowCount || !notified) continue;
    const ticket = await loadTicket(c, r.task_id);
    const people = new Map<string, Person>();
    for (const who of r.recipients as string[])
      for (const p of await (who === "team" ? team(c) : who === "owner" ? owners(c) : responsible(c, ticket))) people.set(p.userId!, p);
    await deliver(c, {
      event: "sla_escalation", key: `escalation:${r.step}:${r.clock}`, ticket, settings, config, people: [...people.values()], template: "staff_escalation",
      data: { target: r.target, overdue: r.overdue, due: r.due_at.toISOString(), partner: ticket.partner_name },
      values: (language) => ({
        "sla.target": pick(r.target === "response" ? ["Reaktionsfrist", "Response time"] : ["Lösungsfrist", "Resolution time"], language),
        "sla.state": pick(r.overdue ? ["überschritten", "overdue"] : ["bald fällig", "due soon"], language),
        "sla.due": new Intl.DateTimeFormat(language === "en" ? "en-GB" : "de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: ticket.time_zone }).format(r.due_at),
      }),
    });
  }
}
