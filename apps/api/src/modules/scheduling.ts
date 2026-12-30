import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  addDays, capacityOf, findConflicts, localDay, publicHolidays, SETTLED_ORDER_STATUSES, startOfDay, type BusinessCalendar, type ConflictCode, type TechnicianPlan, type WeeklyHours,
} from "@nexora/domain";
import type { Config } from "../config.ts";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid, validationError } from "../errors.ts";
import { requirePrincipal, staffPrincipal } from "./auth.ts";
import { appointmentsToIcs } from "./ics.ts";
import { lockOrder } from "./orders.ts";
import { assertVersion, day, idOf, idParams, instant, uuid } from "./rest.ts";

export interface Tenant { time_zone: string; federal_state: string | null; name: string; legal_name: string; street: string; postal_code: string; city: string; phone: string; email: string }
export const loadTenant = async (c: Client, p: Principal): Promise<Tenant> => (await c.query("SELECT * FROM tenant WHERE id = $1", [p.tenantId])).rows[0];

interface Person extends TechnicianPlan { id: string; name: string; hours: WeeklyHours; ownHours: boolean }

/** Einsetzbare Personen mit Arbeitszeit, Abwesenheit, Qualifikation und Terminen im Zeitraum. */
export async function loadPeople(c: Client, p: Principal, from: number, to: number, only?: string[]): Promise<Person[]> {
  const tenant = await loadTenant(c, p);
  const range = [new Date(from), new Date(to)];
  const [people, schedules, absences, skills, busy] = [
    // Einteilbar ist, wer eigene Zeiten erfassen darf
    (await c.query(
      `SELECT u.id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id
       WHERE m.partner_id IS NULL AND m.active AND ($1::uuid[] IS NULL OR u.id = ANY($1))
         AND EXISTS (SELECT 1 FROM membership_role r JOIN role o ON o.id = r.role_id WHERE r.membership_id = m.id AND 'time.track' = ANY(o.permissions))
       ORDER BY lower(u.display_name), u.id`, [only ?? null])).rows,
    (await c.query("SELECT user_id, hours FROM work_schedule")).rows,
    (await c.query("SELECT user_id, first_day::text AS \"from\", last_day::text AS \"to\", part, from_time AS \"fromTime\", to_time AS \"toTime\" FROM absence WHERE last_day >= $1::date AND first_day <= $2::date ORDER BY first_day",
      [localDay(from, tenant.time_zone), localDay(to, tenant.time_zone)])).rows,
    (await c.query("SELECT user_id, qualification_id AS id, valid_until::text AS \"validUntil\" FROM user_qualification")).rows,
    (await c.query(
      `SELECT t.user_id, a.id, a.starts_at, a.ends_at, o.number || ' ' || o.title AS label FROM appointment_technician t
       JOIN appointment a ON a.id = t.appointment_id JOIN service_order o ON o.id = a.order_id
       WHERE a.status = 'planned' AND a.starts_at < $2 AND a.ends_at > $1 ORDER BY a.starts_at`, range)).rows,
  ];
  const standard = schedules.find((s) => s.user_id === null)!.hours as WeeklyHours;
  return people.map((u) => {
    const own = schedules.find((s) => s.user_id === u.id)?.hours as WeeklyHours | undefined;
    const hours = own ?? standard;
    return {
      id: u.id, name: u.name, hours, ownHours: !!own,
      calendar: { hours, timeZone: tenant.time_zone, state: tenant.federal_state, observeHolidays: true, closedDays: [] } satisfies BusinessCalendar,
      absences: absences.filter((x) => x.user_id === u.id), qualifications: skills.filter((x) => x.user_id === u.id),
      appointments: busy.filter((x) => x.user_id === u.id).map((x) => ({ id: x.id, startsAt: x.starts_at.getTime(), endsAt: x.ends_at.getTime(), label: x.label })),
    };
  });
}

interface Plan { startsAt: string; endsAt: string; technicianIds: string[]; note?: string; overrideReason?: string }
interface Conflict { userId: string; name: string; code: ConflictCode; detail: string }

async function conflictsOf(c: Client, p: Principal, orderId: string, plan: Plan, appointmentId?: string): Promise<Conflict[]> {
  const [startsAt, endsAt] = [Date.parse(plan.startsAt), Date.parse(plan.endsAt)];
  if (!(endsAt > startsAt) || endsAt - startsAt > 7 * 86_400_000) throw validationError([{ field: "endsAt", code: "INVALID_VALUE" }]);
  const people = await loadPeople(c, p, startsAt, endsAt, plan.technicianIds);
  if (people.length !== plan.technicianIds.length) throw new AppError(409, "REFERENCE_INVALID");
  const qualifications = (await c.query("SELECT q.id, q.name FROM service_order_qualification o JOIN qualification q ON q.id = o.qualification_id WHERE o.order_id = $1 ORDER BY lower(q.name)", [orderId])).rows;
  return people.flatMap((u) => findConflicts({ id: appointmentId, startsAt, endsAt, qualifications }, u).map((x) => ({ userId: u.id, name: u.name, ...x })));
}

const planBody = {
  type: "object", additionalProperties: false, required: ["startsAt", "endsAt", "technicianIds"],
  properties: {
    startsAt: instant, endsAt: instant, technicianIds: { type: "array", minItems: 1, maxItems: 20, uniqueItems: true, items: uuid },
    note: { type: "string", maxLength: 2000, description: "Hinweis für den Kunden" },
    overrideReason: { type: "string", maxLength: 2000, description: "Begründung, wenn trotz Konflikt geplant wird" },
  },
} as const;

export async function schedulingPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const plan = { permission: "schedule.write" };

  /** Prüft und schreibt einen Termin. Überschneidungen sichert zusätzlich ein Trigger gegen gleichzeitige Planung ab. */
  async function save(c: Client, p: Principal, orderId: string, body: Plan, current?: Record<string, unknown> & { id: string; starts_at: Date; ends_at: Date; proposed_starts_at: Date | null; proposed_ends_at: Date | null }) {
    const order = await lockOrder(c, orderId);
    if (SETTLED_ORDER_STATUSES.includes(order.status)) throw new AppError(409, "ORDER_CLOSED");
    const conflicts = await conflictsOf(c, p, orderId, body, current?.id);
    const reason = body.overrideReason?.trim() ?? "";
    if (conflicts.length && !reason) throw new AppError(409, "APPOINTMENT_CONFLICT", { issues: conflicts.map((x) => ({ field: x.userId, code: `CONFLICT_${x.code}` })) });
    const [startsAt, endsAt] = [new Date(body.startsAt), new Date(body.endsAt)];
    let appointmentId = current?.id;
    if (current) {
      const same = (a: Date | null, b: Date) => a?.getTime() === b.getTime();
      const moved = !same(current.starts_at, startsAt) || !same(current.ends_at, endsAt);
      const accepted = same(current.proposed_starts_at, startsAt) && same(current.proposed_ends_at, endsAt);
      await c.query("DELETE FROM appointment_technician WHERE appointment_id = $1 AND user_id <> ALL ($2::uuid[])", [current.id, body.technicianIds]);
      // Ein verschobener Termin ist neu zu bestätigen, außer er entspricht dem Vorschlag des Kunden
      await c.query(
        `UPDATE appointment SET starts_at = $2, ends_at = $3, note = coalesce($4, note), override_reason = $5,
                customer_state = CASE WHEN $6 THEN 'confirmed' WHEN $7 THEN 'open' ELSE customer_state END,
                customer_name = CASE WHEN $7 AND NOT $6 THEN '' ELSE customer_name END, customer_at = CASE WHEN $7 AND NOT $6 THEN NULL ELSE customer_at END,
                proposed_starts_at = CASE WHEN $6 OR $7 THEN NULL ELSE proposed_starts_at END, proposed_ends_at = CASE WHEN $6 OR $7 THEN NULL ELSE proposed_ends_at END
         WHERE id = $1`, [current.id, startsAt, endsAt, body.note?.trim() ?? null, conflicts.length ? reason : "", accepted, moved]);
    } else
      appointmentId = (await c.query("INSERT INTO appointment (tenant_id, partner_id, order_id, starts_at, ends_at, note, override_reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [p.tenantId, order.partner_id, orderId, startsAt, endsAt, body.note?.trim() ?? "", conflicts.length ? reason : ""])).rows[0].id;
    await c.query(
      `INSERT INTO appointment_technician (tenant_id, partner_id, appointment_id, user_id) SELECT $1, $2, $3, u FROM unnest($4::uuid[]) u
       WHERE NOT EXISTS (SELECT 1 FROM appointment_technician WHERE appointment_id = $3 AND user_id = u) ORDER BY u`, [p.tenantId, order.partner_id, appointmentId, body.technicianIds]);
    if (order.status === "new") await c.query("UPDATE service_order SET status = 'scheduled' WHERE id = $1", [orderId]);
    return { id: appointmentId!, conflicts };
  }
  /** Sperrt erst den Auftrag, dann den Termin: dieselbe Reihenfolge wie bei Statuswechseln. */
  async function lockAppointment(c: Client, appointmentId: string, ifMatch: string | undefined) {
    const found = (await c.query("SELECT order_id FROM appointment WHERE id = $1", [appointmentId])).rows[0];
    if (!found) throw new AppError(404, "NOT_FOUND");
    const order = await lockOrder(c, found.order_id);
    const appointment = (await c.query("SELECT * FROM appointment WHERE id = $1 FOR UPDATE", [appointmentId])).rows[0];
    assertVersion(ifMatch, appointment.version);
    if (appointment.status !== "planned") throw new AppError(409, "APPOINTMENT_CLOSED");
    return { appointment, order };
  }

  app.post("/api/v1/appointments/check", {
    config: plan,
    schema: {
      tags: ["scheduling"], summary: "Planungskonflikte ermitteln, ohne zu speichern",
      body: { ...planBody, required: [...planBody.required, "orderId"], properties: { ...planBody.properties, orderId: uuid, appointmentId: uuid } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const body = req.body as Plan & { orderId: string; appointmentId?: string };
    return { value: await db.asPrincipal(p, (c) => conflictsOf(c, p, body.orderId, body, body.appointmentId)) };
  });

  app.post("/api/v1/service-orders/:id/appointments", {
    config: plan, schema: { tags: ["scheduling"], summary: "Termin planen; bei Konflikten nur mit Begründung", params: idParams, body: planBody },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => save(c, p, idOf(req), req.body as Plan)));
  });

  app.put("/api/v1/appointments/:id", {
    config: plan, schema: { tags: ["scheduling"], summary: "Termin verschieben oder umbesetzen; verlangt If-Match", params: idParams, body: planBody },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const { appointment } = await lockAppointment(c, idOf(req), req.headers["if-match"]);
      return save(c, p, appointment.order_id, req.body as Plan, appointment);
    });
  });

  app.post("/api/v1/appointments/:id/cancel", {
    config: plan,
    schema: {
      tags: ["scheduling"], summary: "Termin absagen; verlangt If-Match. Der Grund ist für den Kunden sichtbar.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", maxLength: 2000 } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const reason = (req.body as { reason: string }).reason.trim();
    if (!reason) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const { appointment, order } = await lockAppointment(c, idOf(req), req.headers["if-match"]);
      await c.query("UPDATE appointment SET status = 'cancelled', cancel_reason = $2 WHERE id = $1", [appointment.id, reason]);
      if (order.status === "scheduled")
        await c.query("UPDATE service_order SET status = 'new' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM appointment WHERE order_id = $1 AND status = 'planned')", [order.id]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/appointments/:id/response", {
    config: { permission: "order.read" }, // Kunden brauchen order.confirm, das Team order.write; siehe unten
    schema: {
      tags: ["scheduling"], summary: "Termin als Kunde bestätigen oder einen anderen vorschlagen; verlangt If-Match. Das Team hält damit telefonische Antworten fest.", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["answer"],
        properties: { answer: { type: "string", enum: ["confirm", "propose"] }, startsAt: instant, endsAt: instant, note: { type: "string", maxLength: 2000 }, name: { type: "string", maxLength: 200, description: "nur Team: wer geantwortet hat" } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (!p.permissions.has(p.partnerId ? "order.confirm" : "order.write")) throw new AppError(403, "FORBIDDEN");
    const body = req.body as { answer: "confirm" | "propose"; startsAt?: string; endsAt?: string; note?: string; name?: string };
    const propose = body.answer === "propose";
    const issues = [
      ...(!p.partnerId && !body.name?.trim() ? [{ field: "name", code: "REQUIRED" }] : []),
      ...(propose && !body.startsAt ? [{ field: "startsAt", code: "REQUIRED" }] : []),
      ...(propose && !body.endsAt ? [{ field: "endsAt", code: "REQUIRED" }] : []),
    ];
    if (propose && !issues.length && !(Date.parse(body.endsAt!) > Date.parse(body.startsAt!) && Date.parse(body.startsAt!) > Date.now())) issues.push({ field: "startsAt", code: "INVALID_VALUE" });
    assertValid(issues);
    await db.asPrincipal(p, async (c) => {
      // Sichtbarkeit mit den Rechten des Aufrufers prüfen, erst dann mit internem Zugriff schreiben
      if (!(await c.query("SELECT 1 FROM appointment WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      await elevated(c, p, async () => {
        const { appointment } = await lockAppointment(c, idOf(req), req.headers["if-match"]);
        await c.query(
          `UPDATE appointment SET customer_state = $2, customer_note = $3, customer_at = now(), proposed_starts_at = $4, proposed_ends_at = $5,
                  customer_name = coalesce($6, (SELECT display_name FROM app_user WHERE id = $7)) WHERE id = $1`,
          [appointment.id, propose ? "proposed" : "confirmed", body.note?.trim() ?? "", propose ? new Date(body.startsAt!) : null, propose ? new Date(body.endsAt!) : null, p.partnerId ? null : body.name!.trim(), p.userId]);
      });
    });
    return reply.code(204).send();
  });

  // ── Kalenderexport ──
  const ICS = `SELECT a.id, a.version, a.starts_at, a.ends_at, a.status, a.note, a.updated_at, o.number, o.title, b.name AS partner,
      concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS location
    FROM appointment a JOIN service_order o ON o.id = a.order_id JOIN business_partner b ON b.id = a.partner_id LEFT JOIN site s ON s.id = o.site_id`;
  const send = (reply: import("fastify").FastifyReply, name: string, ics: string) =>
    reply.header("content-type", "text/calendar; charset=utf-8").header("content-disposition", `attachment; filename="${name}.ics"`).send(ics);
  app.get("/api/v1/appointments/:id/calendar", {
    config: { permission: "order.read" }, schema: { tags: ["scheduling"], summary: "Termin als iCalendar-Datei, ohne interne Angaben", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asPrincipal(p, (c) => c.query(`${ICS} WHERE a.id = $1`, [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return send(reply, rows[0].number, appointmentsToIcs(rows));
  });
  app.get("/api/v1/me/calendar", {
    config: { permission: "order.internal" }, schema: { tags: ["scheduling"], summary: "Eigene geplante Termine der nächsten 90 Tage als iCalendar-Datei" },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      `${ICS} WHERE a.status = 'planned' AND a.ends_at > now() AND a.starts_at < now() + interval '90 days'
         AND EXISTS (SELECT 1 FROM appointment_technician t WHERE t.appointment_id = a.id AND t.user_id = $1) ORDER BY a.starts_at`, [p.userId]));
    return send(reply, "termine", appointmentsToIcs(rows));
  });

  // Abo: Kalenderprogramme melden sich nicht an. Das Geheimnis steht deshalb in der Adresse, als Suchteil, den kein Protokoll festhält; gespeichert ist nur die Prüfsumme.
  const digest = (key: string) => createHash("sha256").update(key).digest("hex");
  const feed = { permission: "order.internal" } as const, feedState = async (c: Client, p: Principal) => (await c.query('SELECT created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM calendar_feed WHERE user_id = $1', [p.userId])).rows[0] ?? null;
  app.get("/api/v1/me/calendar-feed", { config: feed, schema: { tags: ["scheduling"], summary: "Stand des eigenen Kalender-Abos; die Adresse selbst ist nicht abrufbar" } }, async (req) => {
    const p = requirePrincipal(req);
    return { feed: await db.asPrincipal(p, (c) => feedState(c, p)) };
  });
  app.post("/api/v1/me/calendar-feed", { config: feed, schema: { tags: ["scheduling"], summary: "Kalender-Abo einschalten oder Adresse erneuern. Die Adresse wird nur einmal genannt; eine frühere gilt sofort nicht mehr." } }, async (req, reply) => {
    const p = requirePrincipal(req), key = randomBytes(32).toString("base64url");
    await db.asPrincipal(p, (c) => c.query(
      `INSERT INTO calendar_feed (tenant_id, user_id, token_hash) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now(), last_used_at = NULL`, [p.tenantId, p.userId, digest(key)]));
    return reply.code(201).send({ url: new URL(`/api/v1/calendar.ics?key=${key}`, config.publicUrl).href });
  });
  app.delete("/api/v1/me/calendar-feed", { config: feed, schema: { tags: ["scheduling"], summary: "Kalender-Abo ausschalten" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => c.query("DELETE FROM calendar_feed WHERE user_id = $1", [p.userId]));
    return reply.code(204).send();
  });
  app.get("/api/v1/calendar.ics", {
    config: { public: true, rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["scheduling"], security: [], summary: "Abonnierter Kalender: Termine der letzten 30 und der nächsten 365 Tage; abgesagte entfallen",
      querystring: { type: "object", additionalProperties: false, required: ["key"], properties: { key: { type: "string", pattern: "^[\\w-]{43}$" } } },
    },
  }, async (req, reply) => {
    const hash = digest((req.query as { key: string }).key), owner = (await db.pool.query("SELECT tenant_id, user_id FROM calendar_feed_owner($1)", [hash])).rows[0] as { tenant_id: string; user_id: string } | undefined;
    if (!owner) throw new AppError(404, "NOT_FOUND");
    const as = (permissions: Set<string>): Principal => ({ tenantId: owner.tenant_id, userId: owner.user_id, membershipId: "", partnerId: null, permissions });
    // Es gelten die Rechte von jetzt: Wer gesperrt ist oder keine Aufträge mehr sehen darf, bekommt dieselbe Antwort wie bei einer falschen Adresse
    const p = await db.asPrincipal(as(new Set()), (c) => staffPrincipal(c, owner.tenant_id, owner.user_id));
    if (!p?.permissions.has("order.internal")) throw new AppError(404, "NOT_FOUND");
    const [rows, company] = await db.asPrincipal(p, async (c) => {
      await c.query("UPDATE calendar_feed SET last_used_at = now() WHERE token_hash = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '15 minutes')", [hash]);
      return [(await c.query(
        `${ICS} WHERE a.status <> 'cancelled' AND a.ends_at > now() - interval '30 days' AND a.starts_at < now() + interval '365 days'
           AND EXISTS (SELECT 1 FROM appointment_technician t WHERE t.appointment_id = a.id AND t.user_id = $1) ORDER BY a.starts_at LIMIT 2000`, [p.userId])).rows, (await loadTenant(c, p)).name as string] as const;
    });
    return reply.header("content-type", "text/calendar; charset=utf-8").header("content-disposition", 'inline; filename="termine.ics"').send(appointmentsToIcs(rows, `Termine ${company}`));
  });

  // ── Dispositionstafel ──
  app.get("/api/v1/dispatch", {
    config: { permission: "order.internal" },
    schema: {
      tags: ["scheduling"], summary: "Einsatzplan je Person mit Auslastung sowie Aufträge ohne Termin",
      querystring: {
        type: "object", additionalProperties: false, required: ["from", "days"],
        properties: { from: day, days: { type: "string", pattern: "^([1-9]|[12]\\d|3[01])$" }, q: { type: "string", maxLength: 100 }, type: { type: "string", maxLength: 20 } },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const q = req.query as { from: string; days: string; q?: string; type?: string };
    return db.asPrincipal(p, async (c) => {
      const tz = (await loadTenant(c, p)).time_zone;
      const until = addDays(q.from, Number(q.days));
      const [from, to] = [startOfDay(q.from, tz), startOfDay(until, tz)];
      const people = await loadPeople(c, p, from, to);
      const appointments = (await c.query(
        `SELECT a.id, a.version, a.order_id AS "orderId", a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.status, a.customer_state AS "customerState", a.override_reason AS "overrideReason",
                o.number, o.title, o.type, o.status AS "orderStatus", o.priority, a.note, b.name AS partner, s.city, s.street, s.postal_code AS "postalCode", trim(k.first_name || ' ' || k.last_name) AS contact, coalesce(nullif(k.mobile, ''), nullif(k.phone, ''), nullif(s.phone, ''), nullif(b.phone, '')) AS phone, ARRAY(SELECT user_id FROM appointment_technician t WHERE t.appointment_id = a.id ORDER BY user_name) AS "technicianIds"
         FROM appointment a JOIN service_order o ON o.id = a.order_id JOIN business_partner b ON b.id = a.partner_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact k ON k.id = o.contact_id
         WHERE a.status <> 'cancelled' AND a.starts_at < $2 AND a.ends_at > $1 ORDER BY a.starts_at, a.id`, [new Date(from), new Date(to)])).rows;
      const unscheduled = (await c.query(
        `SELECT o.id, o.number, o.title, o.type, o.status, o.priority, o.planned_minutes AS "plannedMinutes", o.due_on::text AS "dueOn", o.lead_id AS "leadId", b.name AS partner, s.city, s.street, s.postal_code AS "postalCode",
                ARRAY(SELECT q.name FROM service_order_qualification x JOIN qualification q ON q.id = x.qualification_id WHERE x.order_id = o.id ORDER BY lower(q.name)) AS qualifications
         FROM service_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN site s ON s.id = o.site_id
         WHERE o.status IN ('new', 'in_progress', 'on_hold') AND NOT EXISTS (SELECT 1 FROM appointment a WHERE a.order_id = o.id AND a.status = 'planned')
           AND ($1 = '' OR lower(o.number || ' ' || o.title || ' ' || b.name || ' ' || coalesce(s.city, '')) LIKE $2) AND ($3 = '' OR o.type = $3)
         ORDER BY o.priority, o.due_on NULLS LAST, o.created_at LIMIT 200`,
        [q.q?.trim() ?? "", `%${(q.q ?? "").trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%`, q.type ?? ""])).rows;
      const plansDue = (await c.query("SELECT count(*)::int AS n FROM maintenance_plan WHERE active AND trigger_kind = 'calendar' AND next_due - lead_days <= (now() AT TIME ZONE $1)::date", [tz])).rows[0].n;
      const names = (await c.query("SELECT id, name FROM qualification")).rows;
      const dates = Array.from({ length: Number(q.days) }, (_, i) => addDays(q.from, i));
      return {
        technicians: people.map((u) => {
          const capacity = capacityOf(dates, u.calendar, u.absences);
          const planned = appointments.filter((a) => a.technicianIds.includes(u.id)).reduce((sum, a) => sum + Math.min(a.endsAt.getTime(), to) - Math.max(a.startsAt.getTime(), from), 0);
          return {
            id: u.id, name: u.name, hours: u.hours, absences: u.absences.map(({ from: f, to: t, part, fromTime, toTime }) => ({ from: f, to: t, part, fromTime, toTime })),
            qualifications: u.qualifications.filter((s) => !s.validUntil || s.validUntil >= q.from).map((s) => names.find((n) => n.id === s.id)?.name).sort(),
            capacityMinutes: Math.round(capacity / 60_000), plannedMinutes: Math.round(planned / 60_000),
          };
        }),
        appointments, unscheduled, plansDue, timeZone: tz,
        holidays: dates.filter((d) => publicHolidays(Number(d.slice(0, 4)), people[0]?.calendar.state ?? null).has(d)),
      };
    });
  });

  app.get("/api/v1/my-day", {
    config: { permission: "order.internal" },
    schema: { tags: ["scheduling"], summary: "Eigene Einsätze eines Tages, nächste Termine und offene Aufträge", querystring: { type: "object", additionalProperties: false, properties: { day } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const tz = (await loadTenant(c, p)).time_zone;
      const today = (req.query as { day?: string }).day ?? localDay(Date.now(), tz);
      const [from, to] = [new Date(startOfDay(today, tz)), new Date(startOfDay(addDays(today, 1), tz))];
      const APPOINTMENT = `SELECT a.id, a.version, a.order_id AS "orderId", a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.status, a.note, a.customer_state AS "customerState",
          o.number, o.title, o.type, o.status AS "orderStatus", o.priority, o.description, b.name AS partner, s.name AS site, s.access_note AS "accessNote",
          concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS address,
          trim(k.first_name || ' ' || k.last_name) AS contact, coalesce(nullif(k.mobile, ''), nullif(k.phone, ''), nullif(s.phone, ''), nullif(b.phone, '')) AS phone,
          (SELECT count(*)::int FROM service_order_item i WHERE i.order_id = o.id) AS items, (SELECT count(*)::int FROM service_order_item i WHERE i.order_id = o.id AND i.state <> 'open') AS "itemsDone"
        FROM appointment a JOIN service_order o ON o.id = a.order_id JOIN business_partner b ON b.id = o.partner_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact k ON k.id = o.contact_id
        WHERE a.status <> 'cancelled' AND EXISTS (SELECT 1 FROM appointment_technician t WHERE t.appointment_id = a.id AND t.user_id = $1)`;
      const [appointments, upcoming, open] = [
        (await c.query(`${APPOINTMENT} AND a.starts_at < $3 AND a.ends_at > $2 ORDER BY a.starts_at`, [p.userId, from, to])).rows,
        (await c.query(`${APPOINTMENT} AND a.starts_at >= $2 ORDER BY a.starts_at LIMIT 5`, [p.userId, to])).rows,
        (await c.query(
          `SELECT o.id, o.number, o.title, o.type, o.status, o.priority, o.due_on::text AS "dueOn", b.name AS partner FROM service_order o JOIN business_partner b ON b.id = o.partner_id
           WHERE o.lead_id = $1 AND o.status IN ('new', 'scheduled', 'in_progress', 'on_hold') ORDER BY o.priority, o.due_on NULLS LAST, o.created_at LIMIT 20`, [p.userId])).rows,
      ];
      return { day: today, appointments, upcoming, open };
    });
  });
}
