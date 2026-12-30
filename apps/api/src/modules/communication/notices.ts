import type { FastifyInstance } from "fastify";
import { CUSTOMER_NOTICES, germanNumber, type CustomerNotice, type MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePermission, requirePrincipal } from "../auth.ts";
import { uuid } from "../rest.ts";
import { isUndeliverable } from "./bounce.ts";
import type { Job, JobContext, JobHandler } from "./jobs.ts";
import { effectiveMode, loadSettings } from "./mail.ts";
import { contactPerson, customerAccount, notify, pick, user, withPermission, type Person } from "./notify.ts";
import { assertVersion } from "./settings.ts";

// Termine, Reparaturen und Fristen des Inventars melden. Aufträge entstehen in der Datenbank (Migration 0029),
// zugestellt wird über denselben Weg wie bei Tickets.

interface NoticeSettings { disabled_events: CustomerNotice[]; replace_days: number; lease_days: number; warranty_days: number; time_zone: string; company: string }
const loadNotices = async (c: Client): Promise<NoticeSettings> =>
  (await c.query("SELECT s.*, n.time_zone, n.name AS company FROM notice_settings s JOIN tenant n ON n.id = s.tenant_id")).rows[0];

// ── Texte in E-Mails; die Oberfläche übersetzt selbst ──
const NONE = "–";
const locale = (language: MailLanguage) => (language === "en" ? "en-GB" : "de-DE");
/** Fachlicher Tag JJJJ-MM-TT ohne Umrechnung */
export const dayText = (day: string, language: MailLanguage) => new Intl.DateTimeFormat(locale(language), { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
/** Zeitraum in Ortszeit des Mandanten, auch über die Zeitumstellung und über Mitternacht */
export function periodText(from: Date, to: Date, language: MailLanguage, timeZone: string): string {
  const day = new Intl.DateTimeFormat(locale(language), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone });
  const time = new Intl.DateTimeFormat(locale(language), { hour: "2-digit", minute: "2-digit", timeZone }), end = language === "en" ? "" : " Uhr";
  return day.format(from) === day.format(to) ? `${day.format(from)}, ${time.format(from)}–${time.format(to)}${end}` : `${day.format(from)}, ${time.format(from)}${end} – ${day.format(to)}, ${time.format(to)}${end}`;
}
export const internalUrl = (config: Config, route: string) => new URL(`/#/${route}`, config.publicUrl).href;

/**
 * Ansprechpartner des Vorgangs, sonst der des Tickets, sonst wer es als Kunde gemeldet hat.
 * Ohne Leserecht im Portal bleibt es bei der E-Mail: `mailOnly` unterdrückt den Hinweis.
 */
async function customerOf(c: Client, x: { partner_id: string; contact_id: string | null; task_id: string | null }, permission: string): Promise<{ people: Person[]; mailOnly: string | null }> {
  const ticket = x.task_id ? (await c.query("SELECT contact_id, created_by FROM task WHERE id = $1", [x.task_id])).rows[0] : undefined;
  const contactId: string | null = x.contact_id ?? ticket?.contact_id ?? null;
  const person = contactId ? await contactPerson(c, x.partner_id, contactId) : ticket?.created_by ? await customerAccount(c, x.partner_id, ticket.created_by) : undefined;
  if (!person?.userId) return { people: person ? [person] : [], mailOnly: null };
  const may = (await c.query("SELECT 1 FROM membership m JOIN membership_role mr ON mr.membership_id = m.id JOIN role r ON r.id = mr.role_id WHERE m.user_id = $1 AND m.partner_id = $2 AND $3 = ANY(r.permissions)", [person.userId, x.partner_id, permission])).rowCount;
  return { people: [person], mailOnly: may ? null : person.userId };
}

/** Ob den Kunden E-Mails zu einem Auftrag oder einer Reparatur erreichen; leer, solange der Versand ausgeschaltet ist */
export async function mailReach(c: Client, config: Config, x: { partner_id: string; contact_id: string | null; task_id: string | null }): Promise<{ reason: "" | "no_address" | "undeliverable"; recipient: string }> {
  if (effectiveMode(await loadSettings(c), config) === "off") return { reason: "", recipient: "" };
  const recipient = (await customerOf(c, x, "order.read")).people[0]?.email ?? "";
  return { recipient, reason: !recipient ? "no_address" : await isUndeliverable(c, recipient) ? "undeliverable" : "" };
}

// ── Termine ──
interface Visit {
  id: string; tenant_id: string; partner_id: string; order_id: string; starts_at: Date; ends_at: Date; status: string; customer_state: string; customer_name: string; proposed_starts_at: Date | null; proposed_ends_at: Date | null; cancel_reason: string; note: string;
  number: string; title: string; contact_id: string | null; task_id: string | null; partner: string; place: string;
}
interface Told { user_id: string | null; starts_at: Date; ends_at: Date; confirmed: boolean }
const loadVisit = async (c: Client, id: string): Promise<Visit | undefined> => (await c.query(
  `SELECT a.*, o.number, o.title, o.contact_id, o.task_id, b.name AS partner, coalesce(concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')), '') AS place
   FROM appointment a JOIN service_order o ON o.id = a.order_id JOIN business_partner b ON b.id = a.partner_id LEFT JOIN site s ON s.id = o.site_id WHERE a.id = $1`, [id])).rows[0];
const sameTime = (a: { starts_at: Date; ends_at: Date }, b: { starts_at: Date; ends_at: Date }) => a.starts_at.getTime() === b.starts_at.getTime() && a.ends_at.getTime() === b.ends_at.getTime();
/** Hält fest, welchen Stand jemand kennt. Ein geänderter Zeitraum zählt als neue Mitteilung. */
const remember = (c: Client, a: Visit, userId: string | null) => c.query(
  `INSERT INTO appointment_notice AS n (tenant_id, appointment_id, user_id, starts_at, ends_at, confirmed) VALUES ($1,$2,$3,$4,$5,$6)
   ON CONFLICT ON CONSTRAINT appointment_notice_once DO UPDATE SET starts_at = excluded.starts_at, ends_at = excluded.ends_at, confirmed = excluded.confirmed,
     told_at = CASE WHEN (n.starts_at, n.ends_at) = (excluded.starts_at, excluded.ends_at) THEN n.told_at ELSE now() END
   WHERE (n.starts_at, n.ends_at, n.confirmed) IS DISTINCT FROM (excluded.starts_at, excluded.ends_at, excluded.confirmed)`,
  [a.tenant_id, a.id, userId, a.starts_at, a.ends_at, userId === null && a.customer_state === "confirmed"]);

/** Meldet dem Kunden einen Termin. `time` ist der Zeitraum, um den es geht, bei einer Absage der zuletzt mitgeteilte. */
async function tellCustomer(c: Client, config: Config, a: Visit, kind: Extract<CustomerNotice, `visit_${string}`>, key: string, time: { starts_at: Date; ends_at: Date }, previous?: Told) {
  const s = await loadNotices(c);
  if (s.disabled_events.includes(kind)) return;
  await notify(c, {
    event: "visit", key, tenantId: a.tenant_id, settings: await loadSettings(c), config, template: `customer_${kind}`, partnerId: a.partner_id, ...await customerOf(c, a, "order.read"),
    task: a.task_id ? { id: a.task_id, partnerId: a.partner_id } : undefined,
    data: { kind: kind.slice("visit_".length), number: a.number, title: a.title, startsAt: time.starts_at.toISOString(), endsAt: time.ends_at.toISOString(), route: `visits/${a.order_id}` },
    values: (language) => ({
      "company.name": s.company, "customer.name": a.partner, "order.number": a.number, "order.title": a.title, "visit.time": periodText(time.starts_at, time.ends_at, language, s.time_zone),
      "visit.previous": previous ? periodText(previous.starts_at, previous.ends_at, language, s.time_zone) : NONE, "visit.place": a.place || NONE, "visit.note": a.note, "visit.reason": a.cancel_reason || NONE,
      "portal.url": portalUrl(config, `visits/${a.order_id}`),
    }),
  });
}
/** Hinweise anderer Personen und deren Einstellungen sieht nur der Hintergrunddienst; dieselbe Transaktion arbeitet kurz ohne Benutzer. */
async function inBackground<T>(c: Client, fn: () => Promise<T>): Promise<T> {
  const actor = (await c.query("SELECT current_setting('app.user_id', true) AS id")).rows[0].id as string | null;
  await c.query("SELECT set_config('app.user_id', '', true)");
  const result = await fn();
  await c.query("SELECT set_config('app.user_id', $1, true)", [actor ?? ""]);
  return result;
}
/** Wie es mit einer Meldung von unterwegs ausging; der Postausgang kennt den weiteren Weg der E-Mail. */
export type VisitOutcome = "queued" | "recorded" | "suppressed" | "portal" | "off" | "disabled" | "opted_out" | "no_address";
export interface VisitNews { id: string; orderId: string; kind: "on_the_way" | "delayed"; minutes: number | null; at: Date }
/** Schlüssel im Postausgang; darüber findet der Arbeitsstand den Stand der Zustellung. */
export const visitNewsKey = (id: string) => `visit-news:${id}`;

/**
 * „Wir sind unterwegs“ oder „Wir verspäten uns“, ausgelöst von der Einsatzkraft. Sagt ehrlich, ob den Kunden etwas erreicht:
 * über E-Mail, nur im Kundenportal oder gar nicht.
 */
export async function tellVisitNews(c: Client, config: Config, { id, orderId, kind, minutes, at }: VisitNews): Promise<{ outcome: VisitOutcome; arrival: Date | null }> {
  const s = await loadNotices(c), settings = await loadSettings(c);
  const o = (await c.query(
    `SELECT o.tenant_id, o.partner_id, o.contact_id, o.task_id, o.number, o.title, b.name AS partner, b.email AS partner_email, coalesce(concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')), '') AS place
     FROM service_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN site s ON s.id = o.site_id WHERE o.id = $1`, [orderId])).rows[0] as Pick<Visit, "tenant_id" | "partner_id" | "contact_id" | "task_id" | "number" | "title" | "partner" | "place"> & { partner_email: string };
  // Um welchen Termin es geht: der heutige, der jetzt am nächsten liegt
  const visit: { starts_at: Date; ends_at: Date } | undefined = (await c.query(
    `SELECT starts_at, ends_at FROM appointment WHERE order_id = $1 AND status = 'planned' AND (starts_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date ORDER BY abs(extract(epoch FROM starts_at - now())), id LIMIT 1`, [orderId, s.time_zone])).rows[0];
  if (kind === "delayed" && !visit) throw new AppError(409, "VISIT_NOT_TODAY");
  const shift = (minutes ?? 0) * 60_000, now = new Date();
  // Eine Verspätung zählt ab dem vereinbarten Beginn, aber nie in die Vergangenheit
  const arrival = kind === "delayed" ? new Date(Math.max(visit!.starts_at.getTime() + shift, now.getTime())) : minutes ? new Date(Math.max(at.getTime() + shift, now.getTime())) : null;
  if (s.disabled_events.includes(`visit_${kind}`)) return { outcome: "disabled", arrival };

  const found = await customerOf(c, o, "order.read"), key = visitNewsKey(id), start = arrival ?? now;
  // Ohne Ansprechpartner gilt die Adresse des Kunden selbst
  const people = found.people.length || !o.partner_email ? found.people : [{ userId: null, email: o.partner_email, name: o.partner, language: null }];
  const time = kind === "delayed" ? { starts_at: start, ends_at: new Date(start.getTime() + visit!.ends_at.getTime() - visit!.starts_at.getTime()) } : { starts_at: start, ends_at: start };
  const clock = (at: Date, language: MailLanguage) => new Intl.DateTimeFormat(locale(language), { hour: "2-digit", minute: "2-digit", timeZone: s.time_zone }).format(at);
  await inBackground(c, () => notify(c, {
    event: "visit", key, tenantId: o.tenant_id, settings, config, template: `customer_visit_${kind}`, partnerId: o.partner_id, mailOnly: found.mailOnly, people,
    task: o.task_id ? { id: o.task_id, partnerId: o.partner_id } : undefined,
    data: { kind, number: o.number, title: o.title, startsAt: time.starts_at.toISOString(), endsAt: time.ends_at.toISOString(), route: `visits/${orderId}` },
    values: (language) => ({
      "company.name": s.company, "customer.name": o.partner, "order.number": o.number, "order.title": o.title, "visit.place": o.place || NONE,
      "visit.arrival": !arrival ? pick(["in Kürze", "shortly"], language) : language === "en" ? `around ${clock(arrival, language)}` : `gegen ${clock(arrival, language)} Uhr`,
      "visit.time": visit ? periodText(visit.starts_at, visit.ends_at, language, s.time_zone) : NONE, "visit.delay": pick([`${minutes} Minuten`, `${minutes} minutes`], language), "portal.url": portalUrl(config, `visits/${orderId}`),
    }),
  }));
  const mail = (await c.query("SELECT status FROM mail_outbound WHERE event_key = $1 LIMIT 1", [key])).rows[0]?.status as "queued" | "recorded" | "suppressed" | undefined;
  if (mail) return { outcome: mail, arrival };
  if (!people[0]?.email) return { outcome: "no_address", arrival };
  const { userId } = people[0];
  const inPortal = userId && await inBackground(c, async () => (await c.query("SELECT 1 FROM notification WHERE event_key = $1 AND user_id = $2", [key, userId])).rowCount);
  return { outcome: inPortal ? "portal" : effectiveMode(settings, config) === "off" ? "off" : "opted_out", arrival };
}
const CHANGE: Record<"assigned" | "changed" | "cancelled" | "proposed", [string, string]> = { assigned: ["Einsatz zugewiesen", "Assignment received"], changed: ["Einsatz geändert", "Assignment changed"], cancelled: ["Einsatz abgesagt", "Assignment cancelled"], proposed: ["Terminvorschlag", "Suggested time"] };

/** Vergleicht den Termin mit dem, was Kunde und Einsatzkräfte zuletzt wussten, und meldet nur den Unterschied. */
async function onVisitChanged(c: Client, job: Job, { config }: JobContext) {
  const a = await loadVisit(c, job.ref_id!);
  if (!a) return;
  const told: Told[] = (await c.query("SELECT user_id, starts_at, ends_at, confirmed FROM appointment_notice WHERE appointment_id = $1", [a.id])).rows;
  const now = Date.now(), key = `visit:${a.id}:${job.lock_token}`, planned = a.status === "planned";
  // Vergangenes meldet niemand mehr, auch nicht, wenn es nachträglich berichtigt wird
  const ahead = (x: { ends_at: Date }) => x.ends_at.getTime() > now;

  const customer = told.find((x) => x.user_id === null), confirmed = a.customer_state === "confirmed";
  if (planned && ahead(a)) {
    if (!customer) await tellCustomer(c, config, a, confirmed ? "visit_confirmed" : "visit_planned", key, a);
    else if (!sameTime(customer, a)) await tellCustomer(c, config, a, confirmed ? "visit_confirmed" : "visit_moved", key, a, customer);
    // Hat der Kunde selbst im Portal bestätigt, weiß er es schon
    else if (confirmed && !customer.confirmed && job.payload.byCustomer !== true) await tellCustomer(c, config, a, "visit_confirmed", key, a);
    await remember(c, a, null);
  } else if (a.status === "cancelled" && customer && ahead(customer)) await tellCustomer(c, config, a, "visit_cancelled", key, customer);

  const team: { user_id: string }[] = planned ? (await c.query("SELECT user_id FROM appointment_technician WHERE appointment_id = $1 ORDER BY user_id", [a.id])).rows : [];
  const settings = await loadSettings(c), s = await loadNotices(c), actor = job.payload.actor as string | null;
  const actorName: string = (actor && (await c.query("SELECT display_name FROM app_user WHERE id = $1", [actor])).rows[0]?.display_name) || "System";
  const tell = async (people: Person[], kind: keyof typeof CHANGE, time: { starts_at: Date; ends_at: Date }, previous?: { starts_at: Date; ends_at: Date }, who = actorName, eventKey = key) => {
    await notify(c, {
      event: "visit", key: eventKey, tenantId: a.tenant_id, settings, config, template: "staff_visit", partnerId: a.partner_id, people: people.filter((x) => x.userId !== actor),
      data: { kind, number: a.number, title: a.title, partner: a.partner, actor: who, startsAt: time.starts_at.toISOString(), endsAt: time.ends_at.toISOString(), route: `orders/${a.order_id}` },
      values: (language) => ({
        "company.name": s.company, "customer.name": a.partner, "order.number": a.number, "order.title": a.title, "actor.name": who, "visit.change": pick(CHANGE[kind], language), "visit.place": a.place || NONE,
        "visit.time": periodText(time.starts_at, time.ends_at, language, s.time_zone), "visit.previous": previous ? periodText(previous.starts_at, previous.ends_at, language, s.time_zone) : NONE, "record.url": internalUrl(config, `orders/${a.order_id}`),
      }),
    });
  };
  // Vorschlag des Kunden: an alle, die disponieren. Ist er schon beantwortet, entfällt die Meldung.
  if (planned && a.customer_state === "proposed" && job.payload.byCustomer === true && a.proposed_ends_at! > new Date())
    await tell(await withPermission(c, "schedule.write"), "proposed", { starts_at: a.proposed_starts_at!, ends_at: a.proposed_ends_at! }, a, a.customer_name, `visit-proposal:${a.id}:${a.proposed_starts_at!.getTime()}:${a.proposed_ends_at!.getTime()}`);
  for (const { user_id } of team) {
    const before = told.find((x) => x.user_id === user_id);
    if (!ahead(a)) continue;
    if (!before) await tell(await user(c, user_id), "assigned", a);
    else if (!sameTime(before, a)) await tell(await user(c, user_id), "changed", a, before);
    await remember(c, a, user_id);
  }
  for (const before of told)
    if (before.user_id && !team.some((x) => x.user_id === before.user_id) && a.status !== "done" && ahead(before)) await tell(await user(c, before.user_id), "cancelled", before);
  // Wer nicht mehr beteiligt ist, wird bei einer erneuten Einteilung wieder neu benachrichtigt
  await c.query("DELETE FROM appointment_notice WHERE appointment_id = $1 AND (NOT $2 OR user_id IS NOT NULL AND user_id <> ALL ($3::uuid[]))", [a.id, planned, team.map((x) => x.user_id)]);
}

/** Erinnerung an den Kunden; seit dem Einreihen kann der Termin verschoben, abgesagt oder begonnen sein. */
async function onVisitReminder(c: Client, job: Job, { config }: JobContext) {
  const a = await loadVisit(c, job.ref_id!);
  if (!a || a.status !== "planned" || Math.floor(a.starts_at.getTime() / 1000) !== Number(job.payload.start) || a.starts_at.getTime() <= Date.now()) return;
  await tellCustomer(c, config, a, "visit_reminder", `visit-reminder:${a.id}:${a.starts_at.getTime()}`, a);
}

// ── Reparaturen ──
interface Repair { id: string; tenant_id: string; partner_id: string; contact_id: string | null; task_id: string | null; number: string; device_name: string; status: string; outcome: string | null; finished_at: Date | null; partner: string }
const OUTCOME: Record<string, [string, string]> = { repaired: ["repariert", "repaired"], no_fault: ["kein Fehler gefunden", "no fault found"], not_repairable: ["nicht reparierbar", "not repairable"], declined: ["Reparatur abgelehnt", "repair declined"] };
const WAY: Record<string, [string, string]> = { pickup: ["Abholung", "collected"], delivery: ["Lieferung vor Ort", "delivered on site"], shipping: ["Versand", "shipped"] };

/** Erinnert an ein fertiges Gerät und zählt mit. Ohne E-Mail-Adresse oder bei ausgeschaltetem Versand geschieht nichts, und es zählt auch nicht. */
export async function remindPickup(c: Client, config: Config, id: string): Promise<"sent" | "no_recipient" | "mail_off" | "not_ready"> {
  const o: (Repair & { pickup_reminders: number; partner_email: string }) | undefined = (await c.query("SELECT o.*, b.name AS partner, b.email AS partner_email FROM repair_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.id = $1 FOR UPDATE OF o", [id])).rows[0];
  if (!o || o.status !== "ready") return "not_ready";
  const settings = await loadSettings(c);
  if (effectiveMode(settings, config) === "off") return "mail_off";
  const s = await loadNotices(c), found = await customerOf(c, o, "repair.read");
  // Laufkundschaft ohne Ansprechpartner: dann gilt die Adresse des Kunden selbst
  const people = found.people.length || !o.partner_email ? found.people : [{ userId: null, email: o.partner_email, name: o.partner, language: null }];
  const finished = (await c.query("SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS day", [o.finished_at, s.time_zone])).rows[0].day as string;
  if (!people.length) return "no_recipient";
  // Von Hand ausgelöst schreibt eine Person den Hinweis einer anderen
  await inBackground(c, () => notify(c, {
    event: "repair_update", key: `repair-pickup:${o.id}:${o.finished_at?.getTime()}:${o.pickup_reminders}`, tenantId: o.tenant_id, settings, config, template: "customer_repair_pickup", partnerId: o.partner_id, mailOnly: found.mailOnly, people,
    task: o.task_id ? { id: o.task_id, partnerId: o.partner_id } : undefined, data: { kind: "pickup", number: o.number, title: o.device_name, route: `repairs/${o.id}` },
    values: (language) => ({ "company.name": s.company, "customer.name": o.partner, "repair.number": o.number, "repair.device": o.device_name, "portal.url": portalUrl(config, `repairs/${o.id}`), "repair.finished": dayText(finished, language) }),
  }));
  await c.query("UPDATE repair_order SET pickup_reminded_at = now(), pickup_reminders = pickup_reminders + 1 WHERE id = $1", [o.id]);
  return "sent";
}

/** Bei Ausführung zählt der aktuelle Stand: Ist der Voranschlag entschieden oder das Gerät schon übergeben, entfällt die Meldung. */
const repairNotice = (kind: Extract<CustomerNotice, `repair_${string}`>): JobHandler => ({ tx: async (c, job, { config }) => {
  const o: Repair | undefined = (await c.query("SELECT o.*, b.name AS partner FROM repair_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.id = $1", [job.ref_id])).rows[0], s = await loadNotices(c);
  if (!o || s.disabled_events.includes(kind)) return;
  let key: string, detail: (language: MailLanguage) => Record<string, string>;
  if (kind === "repair_estimate") {
    const e = (await c.query("SELECT id, gross_total::text AS gross, valid_until::text AS valid FROM repair_estimate WHERE order_id = $1 AND status = 'sent' AND valid_until >= (now() AT TIME ZONE $2)::date", [o.id, s.time_zone])).rows[0];
    if (!e) return;
    key = `repair-estimate:${e.id}`;
    detail = (language) => ({ "estimate.total": language === "en" ? `€${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2 }).format(e.gross as `${number}`)}` : `${germanNumber(e.gross, 2)} €`, "estimate.valid": dayText(e.valid, language) });
  } else if (kind === "repair_ready") {
    if (o.status !== "ready") return;
    key = `repair-ready:${o.id}:${o.finished_at?.getTime()}`;
    detail = (language) => ({ "repair.outcome": pick(OUTCOME[o.outcome ?? ""], language, NONE) });
  } else if (kind === "repair_pickup") {
    if (await remindPickup(c, config, o.id) === "sent") await c.query("INSERT INTO repair_event (tenant_id, order_id, kind, note, created_by_name) VALUES ($1,$2,'reminder','Automatisch','System')", [o.tenant_id, o.id]);
    return;
  } else {
    const h = (await c.query("SELECT way, (handed_over_at AT TIME ZONE $2)::date::text AS day FROM repair_handover WHERE order_id = $1", [o.id, s.time_zone])).rows[0];
    // Verbleibt das Gerät zur Entsorgung, wurde nichts zurückgegeben
    if (!["handed_over", "closed"].includes(o.status) || !h || !WAY[h.way]) return;
    key = `repair-returned:${o.id}`;
    detail = (language) => ({ "repair.way": pick(WAY[h.way], language), "repair.returned": dayText(h.day, language) });
  }
  await notify(c, {
    event: "repair_update", key, tenantId: o.tenant_id, settings: await loadSettings(c), config, template: `customer_${kind}`, partnerId: o.partner_id, ...await customerOf(c, o, "repair.read"),
    task: o.task_id ? { id: o.task_id, partnerId: o.partner_id } : undefined, data: { kind: kind.slice("repair_".length), number: o.number, title: o.device_name, route: `repairs/${o.id}` },
    values: (language) => ({ "company.name": s.company, "customer.name": o.partner, "repair.number": o.number, "repair.device": o.device_name, "portal.url": portalUrl(config, `repairs/${o.id}`), ...detail(language) }),
  });
} });

// ── Entscheidungen des Kunden ──
const DECISION: Record<string, [string, string]> = {
  "quote.true": ["Angebot angenommen", "Quote accepted"], "quote.false": ["Angebot abgelehnt", "Quote rejected"], "cost_estimate.true": ["Kostenvoranschlag angenommen", "Cost estimate accepted"], "cost_estimate.false": ["Kostenvoranschlag abgelehnt", "Cost estimate rejected"],
  "estimate.true": ["Voranschlag freigegeben", "Estimate approved"], "estimate.false": ["Voranschlag abgelehnt", "Estimate rejected"],
  "erasure.true": ["Datenlöschung freigegeben", "Data erasure approved"], "erasure.false": ["Datenlöschung abgelehnt", "Data erasure rejected"],
};
/** Meldet die Antwort des Kunden der zuständigen Person, sonst allen mit dem Recht. */
export async function notifyDecision(c: Client, config: Config, d: { tenantId: string; partnerId: string; event: "sales_decision" | "repair_decision"; key: string; subject: "quote" | "cost_estimate" | "estimate" | "erasure"; accepted: boolean; ownerId: string | null; permission: string; number: string; title: string; partner: string; route: string }) {
  const owner = await user(c, d.ownerId), { company } = await loadNotices(c);
  await notify(c, {
    event: d.event, key: d.key, tenantId: d.tenantId, settings: await loadSettings(c), config, template: "staff_decision", partnerId: d.partnerId, people: owner.length ? owner : await withPermission(c, d.permission),
    data: { number: d.number, title: d.title, partner: d.partner, accepted: d.accepted, subject: d.subject, route: d.route },
    values: (language) => ({ "company.name": company, "customer.name": d.partner, "decision.text": pick(DECISION[`${d.subject}.${d.accepted}`], language), "record.number": d.number, "record.title": d.title, "record.url": internalUrl(config, d.route) }),
  });
}

// ── Fristen des Inventars ──
type Occasion = "replace" | "lease" | "warranty";
interface Due { ci_id: string; kind: Occasion; day: string; number: string; name: string; ownership: string; partner: string; steward_id: string | null }
const DUE: Record<string, [string, string]> = { replace: ["Ersatz fällig am", "replacement due on"], "lease.leased": ["Leasing endet am", "lease ends on"], "lease.rented": ["Miete endet am", "rental ends on"], warranty: ["Garantie endet am", "warranty ends on"] };
const GAP: Record<Occasion, string> = { replace: "replaceDue", lease: "ownershipDue", warranty: "warrantyDue" };
const LISTED = 50;

/** Täglich: neue Fristen vormerken und je Person in einer Nachricht zusammenfassen. Die Vormerkung verhindert jede Wiederholung. */
async function onInventoryDue(c: Client, job: Job, { config }: JobContext) {
  const s = await loadNotices(c);
  const due: Due[] = (await c.query(
    `WITH today AS (SELECT (now() AT TIME ZONE $1)::date AS d), fresh AS (
       INSERT INTO ci_reminder (tenant_id, ci_id, kind, due_on)
         SELECT i.tenant_id, i.id, x.kind, x.due FROM today, configuration_item i CROSS JOIN LATERAL (VALUES
           ('replace', i.replace_on, $2::int), ('lease', CASE WHEN i.ownership IN ('leased', 'rented') THEN i.ownership_until END, $3::int),
           -- Eine abgelaufene Garantie ist kein Anlass zum Handeln mehr
           ('warranty', CASE WHEN i.warranty_until >= today.d THEN i.warranty_until END, $4::int)) x (kind, due, lead)
         WHERE i.present AND x.due <= today.d + x.lead
       ON CONFLICT DO NOTHING RETURNING ci_id, kind, due_on)
     SELECT f.ci_id, f.kind, f.due_on::text AS day, i.number, i.name, i.ownership, i.steward_id, coalesce(b.name, 'Eigenes Gerät') AS partner FROM fresh f JOIN configuration_item i ON i.id = f.ci_id LEFT JOIN business_partner b ON b.id = i.partner_id
     ORDER BY f.due_on, i.number, f.kind`, [s.time_zone, s.replace_days, s.lease_days, s.warranty_days])).rows;
  if (!due.length) return;
  const groups = new Map<string, { person: Person; items: Due[] }>(), stewards = new Map<string, Person[]>();
  let others: Person[] | undefined;
  for (const x of due) {
    if (x.steward_id && !stewards.has(x.steward_id)) stewards.set(x.steward_id, await user(c, x.steward_id));
    const steward = x.steward_id ? stewards.get(x.steward_id)! : [];
    for (const person of steward.length ? steward : others ??= await withPermission(c, "ci.write")) {
      const group = groups.get(person.userId!) ?? { person, items: [] };
      group.items.push(x);
      groups.set(person.userId!, group);
    }
  }
  const settings = await loadSettings(c);
  for (const { person, items } of groups.values()) {
    const kinds = [...new Set(items.map((x) => x.kind))], devices = new Set(items.map((x) => x.ci_id)), first = items[0]!;
    const route = devices.size === 1 ? `assets/${first.ci_id}` : kinds.length === 1 ? `assets?gap=${GAP[kinds[0]!]}&months=12` : "assets";
    await notify(c, {
      event: "inventory_due", key: job.key, tenantId: job.tenant_id, settings, config, template: "staff_inventory", people: [person],
      data: { count: items.length, ...Object.fromEntries(kinds.map((k) => [k, items.filter((x) => x.kind === k).length])), ...(devices.size === 1 ? { number: first.number, title: first.name } : {}), route },
      values: (language) => ({
        "company.name": s.company, "inventory.count": String(items.length), "record.url": internalUrl(config, route),
        "inventory.list": [
          ...items.slice(0, LISTED).map((x) => `${x.number} ${x.name} (${x.partner}): ${pick(DUE[x.kind === "lease" ? `lease.${x.ownership}` : x.kind], language)} ${dayText(x.day, language)}`),
          ...(items.length > LISTED ? [pick([`und ${items.length - LISTED} weitere`, `and ${items.length - LISTED} more`], language)] : []),
        ].join("\n"),
      }),
    });
  }
}

export const noticeJobs: Record<string, JobHandler> = {
  "visit.notice": { tx: onVisitChanged }, "visit.remind": { tx: onVisitReminder }, "inventory.remind": { tx: onInventoryDue },
  "repair.estimate": repairNotice("repair_estimate"), "repair.ready": repairNotice("repair_ready"), "repair.pickup": repairNotice("repair_pickup"), "repair.returned": repairNotice("repair_returned"),
};

// ── Einstellungen ──
export function noticeRoutes(app: FastifyInstance, db: Database, appConfig: Config) {
  const config = { permission: "tenant.write" }, days = { type: "integer", minimum: 0, maximum: 365 } as const;
  const NUMBERS = { settleMinutes: "settle_minutes", reminderHours: "reminder_hours", replaceDays: "replace_days", leaseDays: "lease_days", warrantyDays: "warranty_days" } as const;
  const load = async (c: Client) => {
    const s = (await c.query("SELECT * FROM notice_settings")).rows[0];
    return { version: s.version as number, events: CUSTOMER_NOTICES.map((key) => ({ key, active: !s.disabled_events.includes(key) })), ...Object.fromEntries(Object.entries(NUMBERS).map(([k, column]) => [k, s[column] as number])) };
  };
  app.get("/api/v1/communication/reach", {
    config: { permission: "partner.read" },
    schema: { tags: ["communication"], summary: "Ob den Kunden E-Mails zu einem Auftrag oder einer Reparatur erreichen: no_address ohne E-Mail-Adresse, undeliverable bei zuletzt unzustellbarer", querystring: { type: "object", additionalProperties: false, minProperties: 1, maxProperties: 1, properties: { orderId: uuid, repairId: uuid } } },
  }, async (req) => {
    const p = requirePrincipal(req), { orderId, repairId } = req.query as { orderId?: string; repairId?: string };
    requirePermission(p, orderId ? "order.internal" : "repair.read");
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query(`SELECT partner_id, contact_id, task_id FROM ${orderId ? "service_order" : "repair_order"} WHERE id = $1`, [orderId ?? repairId])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      return mailReach(c, appConfig, row);
    });
  });
  app.get("/api/v1/communication/notices", { config, schema: { tags: ["communication"], summary: "Welche Ereignisse Kunden gemeldet werden, Ruhezeit und Vorläufe" } }, async (req) => db.asPrincipal(requirePrincipal(req), load));
  app.put("/api/v1/communication/notices", {
    config, schema: {
      tags: ["communication"], summary: "Ereignisse und Vorläufe sichern; verlangt If-Match",
      body: {
        type: "object", additionalProperties: false, required: ["disabledEvents", ...Object.keys(NUMBERS)],
        properties: {
          disabledEvents: { type: "array", uniqueItems: true, maxItems: CUSTOMER_NOTICES.length, items: { type: "string", enum: CUSTOMER_NOTICES }, description: "Ereignisse, die Kunden nicht erhalten" },
          settleMinutes: { type: "integer", minimum: 0, maximum: 60, description: "Ruhezeit, bevor eine Änderung gemeldet wird" }, reminderHours: { type: "integer", minimum: 1, maximum: 168, description: "Vorlauf der Terminerinnerung in Ortszeit" },
          replaceDays: days, leaseDays: days, warrantyDays: days,
        },
      },
    },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const b = req.body as { disabledEvents: string[] } & Record<keyof typeof NUMBERS, number>;
    assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM notice_settings FOR UPDATE")).rows[0].version);
    await c.query("UPDATE notice_settings SET disabled_events = $1, settle_minutes = $2, reminder_hours = $3, replace_days = $4, lease_days = $5, warranty_days = $6",
      [b.disabledEvents, ...(Object.keys(NUMBERS) as (keyof typeof NUMBERS)[]).map((k) => b[k])]);
    return load(c);
  }));
}
