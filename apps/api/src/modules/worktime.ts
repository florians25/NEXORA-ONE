import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  addDays, averageHint, breakMinutes, lacksBreak, localDay, localMs, monthDays, publicHolidays, targetMinutes, toCsv, worktimeHints, workMinutes, WORKTIME_STAMPS,
  type HintCode, type Issue, type WeeklyHours, type WorktimeHint, type WorktimeRule, type WorktimeShift, type WorktimeStamp,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid, pickLang, type Lang } from "../errors.ts";
import { requirePermission, requirePrincipal } from "./auth.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "./rest.ts";
import { loadTenant, type Tenant } from "./scheduling.ts";

// Arbeitszeit einer Person: Kommen, Gehen, Pausen, Monat. Getrennt von der abrechenbaren Zeit (time.ts).

const CLOCK_SKEW = 2 * 60_000, DAY = 86_400_000;
/** So lange nach dem Kommen fragt die Oberfläche, ob das Gehen vergessen wurde */
const FORGOTTEN = 16 * 3_600_000;

interface ShiftRow { id: string; user_id: string; day: string; started_at: Date; ended_at: Date | null; breaks: { from: string; to: string }[]; break_started_at: Date | null; corrected: boolean; removed: boolean; version: number }
interface EventRow { user_id: string; kind: "confirmed" | "changed" | "closed" | "reopened"; reason: string; targets: Record<string, number> | null; created_at: Date; by: string }
interface Settings { hints: boolean; hintsNote: string; plannedBreak: number; version: number }
interface Row {
  day: string; shiftId: string | null; version: number; startedAt: Date | null; endedAt: Date | null; breakMinutes: number; workMinutes: number | null; running: boolean; corrected: boolean;
  /** Tage ohne Schicht: warum die Zeile da ist */
  note: "" | "missing" | "holiday" | "vacation" | "training" | "unavailable"; hints: WorktimeHint[];
}

const BREAKS = "coalesce((SELECT json_agg(json_build_object('from', lower(r), 'to', upper(r)) ORDER BY r) FROM unnest(s.breaks) r), '[]')";
const SHIFT = `SELECT s.id, s.user_id, s.day::text, s.started_at, s.ended_at, ${BREAKS} AS breaks, s.break_started_at, s.corrected, s.removed, s.version FROM worktime_shift s`;

/** Laufende Schichten enden für die Rechnung jetzt; eine laufende Pause zählt bis jetzt. */
const toShift = (s: ShiftRow, now: number): WorktimeShift => {
  const to = Math.max(s.started_at.getTime(), s.ended_at?.getTime() ?? now);
  return { day: s.day, from: s.started_at.getTime(), to, breaks: [...s.breaks.map((b) => [Date.parse(b.from), Date.parse(b.to)] as const), ...(s.break_started_at ? [[s.break_started_at.getTime(), to] as const] : [])] };
};

async function loadRules(c: Client): Promise<WorktimeRule[]> {
  return (await c.query(
    `SELECT valid_from::text AS "validFrom", source, break_after AS "breakAfter", break_minutes AS "breakMinutes", long_break_after AS "longBreakAfter", long_break_minutes AS "longBreakMinutes", break_part AS "breakPart", max_stretch AS "maxStretch",
            day_normal AS "dayNormal", day_max AS "dayMax", week_max AS "weekMax", average_weeks AS "averageWeeks", rest_minutes AS "restMinutes" FROM worktime_rule ORDER BY valid_from`)).rows;
}

/** Monat einer oder aller Personen. Ohne `userId` alle, die Arbeitszeit erfassen dürfen oder erfasst haben. */
async function loadMonth(c: Client, p: Principal, month: string, userId?: string) {
  const tenant = await loadTenant(c, p), now = Date.now(), today = localDay(now, tenant.time_zone);
  const days = monthDays(month), first = days[0]!, last = days.at(-1)!, rules = await loadRules(c);
  // Für Ruhezeit, Woche und Ausgleichszeitraum reicht der Blick vor den Monat zurück
  const back = addDays(first, -7 * Math.max(2, ...rules.map((r) => r.averageWeeks)));
  const people = (await c.query(
    `SELECT u.id, u.display_name AS name, (SELECT min(day)::text FROM worktime_shift s WHERE s.user_id = u.id AND NOT s.removed) AS first
     FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND CASE WHEN $1::uuid IS NOT NULL THEN u.id = $1
       ELSE EXISTS (SELECT 1 FROM worktime_shift s WHERE s.user_id = u.id AND s.day BETWEEN $2 AND $3)
         OR (m.active AND EXISTS (SELECT 1 FROM membership_role r JOIN role o ON o.id = r.role_id WHERE r.membership_id = m.id AND 'worktime.own' = ANY(o.permissions))) END
     ORDER BY lower(u.display_name), u.id`, [userId ?? null, first, last])).rows as { id: string; name: string; first: string | null }[];
  if (userId && !people.length) throw new AppError(404, "NOT_FOUND");
  const ids = people.map((x) => x.id);
  const shifts = (await c.query(`${SHIFT} WHERE s.user_id = ANY($1) AND s.day BETWEEN $2 AND $3 ORDER BY s.started_at`, [ids, back, last])).rows as ShiftRow[];
  const events = (await c.query(
    `SELECT e.user_id, e.kind, e.reason, e.targets, e.created_at, u.display_name AS by FROM worktime_month_event e JOIN app_user u ON u.id = e.created_by WHERE e.user_id = ANY($1) AND e.month = $2 ORDER BY e.seq`, [ids, first])).rows as EventRow[];
  const schedules = (await c.query("SELECT user_id, hours FROM work_schedule")).rows as { user_id: string | null; hours: WeeklyHours }[];
  const absences = (await c.query(`SELECT user_id, kind, first_day::text AS "from", last_day::text AS "to" FROM absence WHERE user_id = ANY($1) AND last_day >= $2 AND first_day <= $3 ORDER BY first_day`, [ids, back, last])).rows as { user_id: string; kind: Row["note"]; from: string; to: string }[];
  const settings = new Map((await c.query(`SELECT user_id, hints, hints_note AS "hintsNote", planned_break AS "plannedBreak", version FROM worktime_person WHERE user_id = ANY($1)`, [ids])).rows.map(({ user_id, ...x }) => [user_id as string, x as Settings]));
  return people.map((person) => monthOf(person, {
    tenant, now, today, days, rules, shifts: shifts.filter((s) => s.user_id === person.id), events: events.filter((e) => e.user_id === person.id), absences: absences.filter((a) => a.user_id === person.id),
    hours: (schedules.find((s) => s.user_id === person.id) ?? schedules.find((s) => s.user_id === null)!).hours, settings: settings.get(person.id) ?? { hints: true, hintsNote: "", plannedBreak: 0, version: 0 },
  }));
}
export type WorktimeMonth = ReturnType<typeof monthOf>;

function monthOf(person: { id: string; name: string; first: string | null }, x: {
  tenant: Tenant; now: number; today: string; days: string[]; rules: WorktimeRule[]; shifts: ShiftRow[]; events: EventRow[]; absences: { kind: Row["note"]; from: string; to: string }[]; hours: WeeklyHours; settings: Settings;
}) {
  const first = x.days[0]!, last = x.days.at(-1)!, state = x.tenant.federal_state, valid = x.shifts.filter((s) => !s.removed), own = valid.filter((s) => s.day >= first);
  const open = valid.find((s) => !s.ended_at), event = x.events.at(-1), closed = event?.kind === "closed" ? event : undefined;
  const absence = (day: string) => x.absences.find((a) => a.from <= day && day <= a.to)?.kind;
  const holiday = (day: string) => publicHolidays(Number(day.slice(0, 4)), state).has(day);
  const planned = (day: string) => targetMinutes(day, x.hours, x.settings.plannedBreak);
  // Soll zählt ab dem ersten erfassten Tag. Beim Abschluss festgehaltenes Soll ändert sich nicht mehr.
  const target = (day: string) => (closed ? closed.targets![day] ?? 0 : !person.first || day < person.first || holiday(day) || absence(day) ? 0 : planned(day));
  // Heute zählt erst mit, wenn die Schicht beendet ist
  let through = last < x.today ? last : own.some((s) => s.day === x.today) ? x.today : addDays(x.today, -1);
  if (open && open.day <= through) through = addDays(open.day, -1);
  const counted = own.filter((s) => s.day <= through).map((s) => toShift(s, x.now)), calc = valid.map((s) => toShift(s, x.now));
  const hints = x.settings.hints ? worktimeHints(calc, x.rules, { timeZone: x.tenant.time_zone, state }) : new Map<string, WorktimeHint[]>();
  const average = x.settings.hints && through >= first ? averageHint(calc, through, person.first, x.rules, state, (d) => !!absence(d)) : null;

  const rows = x.days.filter((d) => d <= x.today).flatMap((day): Row[] => {
    const list = own.filter((s) => s.day === day);
    if (list.length) return list.map((s, i) => { const t = toShift(s, x.now); return { day, shiftId: s.id, version: s.version, startedAt: s.started_at, endedAt: s.ended_at, breakMinutes: breakMinutes(t), workMinutes: s.ended_at ? workMinutes(t) : null, running: !s.ended_at, corrected: s.corrected, note: "", hints: i ? [] : hints.get(day) ?? [] }; });
    const note = !person.first || day < person.first || !planned(day) ? "" : holiday(day) ? "holiday" : absence(day) ?? (day < x.today ? "missing" : "");
    return note ? [{ day, shiftId: null, version: 0, startedAt: null, endedAt: null, breakMinutes: 0, workMinutes: 0, running: false, corrected: false, note, hints: [] }] : [];
  });
  const targets = Object.fromEntries(x.days.filter((d) => d <= through && target(d)).map((d) => [d, target(d)]));
  const totals = { target: Object.values(targets).reduce((a, b) => a + b, 0), work: counted.reduce((a, s) => a + workMinutes(s), 0), break: counted.reduce((a, s) => a + breakMinutes(s), 0) };
  const status = closed ? "closed" : event?.kind === "confirmed" ? "confirmed" : "open", over = last < x.today, ready = over && !own.some((s) => !s.ended_at);
  // Bestätigt und abgeschlossen wird genau der gezeigte Stand
  const etag = createHash("sha256").update(JSON.stringify([x.events.length, totals, x.shifts.filter((s) => s.day >= first).map((s) => [s.id, s.version])])).digest("hex").slice(0, 16);
  return {
    person: { id: person.id, name: person.name }, month: first.slice(0, 7), etag, status, over, ready, started: !!person.first && person.first <= last,
    through: through >= first && !!person.first && person.first <= through ? through : null, totals: { ...totals, balance: totals.work - totals.target }, targets, rows, average, hintsOff: !x.settings.hints,
    event: event ? { kind: event.kind, at: event.created_at, by: event.by, reason: event.reason } : null,
    settings: { ...x.settings, lacksBreak: lacksBreak(x.hours) && !x.settings.plannedBreak },
  };
}

/** Jetziger Stand der angemeldeten Person */
async function current(c: Client, p: Principal) {
  const now = Date.now(), s = (await c.query(`${SHIFT} WHERE s.user_id = $1 AND s.ended_at IS NULL AND NOT s.removed`, [p.userId])).rows[0] as ShiftRow | undefined;
  if (!s) return { state: "out" as const };
  const t = toShift(s, now);
  return { state: s.break_started_at ? "break" as const : "in" as const, shiftId: s.id, since: s.started_at, breakSince: s.break_started_at, workMinutes: workMinutes(t), breakMinutes: breakMinutes(t), forgotten: now - t.from > FORGOTTEN };
}

interface Entry { startedAt: string; endedAt: string | null; breaks: { from: string; to: string }[]; reason: string }
function checkEntry(e: Entry) {
  const issues: Issue[] = [], from = Date.parse(e.startedAt), to = e.endedAt ? Date.parse(e.endedAt) : null, limit = Date.now() + CLOCK_SKEW;
  if (from > limit) issues.push({ field: "startedAt", code: "WORKTIME_FUTURE" });
  if (to !== null) {
    if (to <= from) issues.push({ field: "endedAt", code: "WORKTIME_ORDER" });
    else if (to - from > DAY) issues.push({ field: "endedAt", code: "WORKTIME_TOO_LONG" });
    else if (to > limit) issues.push({ field: "endedAt", code: "WORKTIME_FUTURE" });
  }
  const breaks = e.breaks.map((b) => [Date.parse(b.from), Date.parse(b.to)] as const).sort((a, b) => a[0] - b[0]);
  if (breaks.some(([a, b], i) => b <= a || a < from || b > (to ?? limit) || (i > 0 && a < breaks[i - 1]![1]))) issues.push({ field: "breaks", code: "WORKTIME_BREAK" });
  assertValid(issues);
}
/** Legt Nachtrag oder Korrektur an; der Trigger führt die Schicht nach. */
const correct = async (c: Client, p: Principal, userId: string, shiftId: string | null, e: Entry, removed = false): Promise<string> => (await c.query(
  `INSERT INTO worktime_correction (tenant_id, shift_id, user_id, started_at, ended_at, breaks, removed, reason)
   VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(range_agg(tstzrange(f, t)), '{}') FROM unnest($6::timestamptz[], $7::timestamptz[]) b(f, t)), $8, $9) RETURNING shift_id`,
  [p.tenantId, shiftId, userId, e.startedAt, e.endedAt, e.breaks.map((b) => b.from), e.breaks.map((b) => b.to), removed, e.reason.trim()])).rows[0].shift_id;

const HINT_TEXT: Record<HintCode, [string, string]> = {
  BREAK_SHORT: ["Pause zu kurz", "Break too short"], BREAK_LATE: ["Über 6 Stunden ohne Pause", "More than 6 hours without a break"], DAY_OVER: ["Mehr als 8 Stunden", "More than 8 hours"], DAY_MAX: ["Mehr als 10 Stunden", "More than 10 hours"],
  REST_SHORT: ["Weniger als 11 Stunden Ruhezeit", "Less than 11 hours of rest"], SUNDAY: ["Sonntagsarbeit", "Work on Sunday"], HOLIDAY: ["Feiertagsarbeit", "Work on a public holiday"], WEEK_MAX: ["Wochengrenze überschritten", "Weekly limit exceeded"], AVERAGE_OVER: ["Durchschnitt über 8 Stunden", "Average above 8 hours"],
};
const NOTE_TEXT: Record<Row["note"], [string, string]> = { "": ["", ""], missing: ["Nichts erfasst", "Nothing recorded"], holiday: ["Feiertag", "Public holiday"], vacation: ["Urlaub", "Vacation"], training: ["Schulung", "Training"], unavailable: ["Abwesend", "Absent"] };
const HEADER: Record<Lang, string[]> = {
  de: ["Person", "Tag", "Kommen", "Gehen", "Pause (Minuten)", "Arbeitszeit (Minuten)", "Soll (Minuten)", "Hinweis", "Korrigiert"],
  en: ["Person", "Day", "In", "Out", "Break (minutes)", "Working time (minutes)", "Target (minutes)", "Note", "Corrected"],
};
function toRows(m: WorktimeMonth, lang: Lang, timeZone: string): string[][] {
  const i = lang === "en" ? 1 : 0, iso = (at: Date) => new Date(localMs(at.getTime(), timeZone)).toISOString(), german = (day: string) => day.split("-").reverse().join(".");
  const time = (at: Date | null) => (at ? `${german(iso(at).slice(0, 10))} ${iso(at).slice(11, 16)}` : "");
  return m.rows.map((r, n) => [
    m.person.name, german(r.day), time(r.startedAt), time(r.endedAt), r.shiftId ? String(r.breakMinutes) : "", r.shiftId && r.workMinutes !== null ? String(r.workMinutes) : "",
    // Das Soll gilt je Tag und steht deshalb nur in dessen erster Zeile
    m.rows[n - 1]?.day === r.day ? "" : String(m.targets[r.day] ?? 0), [NOTE_TEXT[r.note][i], ...r.hints.map((h) => HINT_TEXT[h.code][i])].filter(Boolean).join(", "), r.corrected ? ["ja", "yes"][i]! : "",
  ]);
}

const month = { type: "string", pattern: "^20\\d{2}-(0[1-9]|1[0-2])$", description: "YYYY-MM" } as const;
const reason = { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" } as const;
const entry = {
  startedAt: instant, endedAt: { ...instant, type: ["string", "null"], description: "leer nur bei einer laufenden Schicht" },
  breaks: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: instant, to: instant } } }, reason,
} as const;

export async function worktimePlugin(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["worktime"], own = { permission: "worktime.own" }, manage = { permission: "worktime.manage" };
  /** Eigene Zeiten oder, mit dem Recht der Leitung, die einer anderen Person */
  const access = (req: FastifyRequest, userId?: string): Principal => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!p.permissions.has("worktime.manage")) { requirePermission(p, "worktime.own"); if (userId && userId !== p.userId) throw new AppError(403, "FORBIDDEN"); }
    return p;
  };
  const view = (p: Principal, m: WorktimeMonth) => {
    const self = p.userId === m.person.id, lead = p.permissions.has("worktime.manage"), { targets: _, settings, ...rest } = m;
    return { ...rest, settings: lead ? settings : null, can: { edit: m.status !== "closed" && (lead || p.permissions.has("worktime.own")), confirm: self && p.permissions.has("worktime.own") && m.ready && m.started && m.status === "open", close: lead && m.ready && m.started && m.status !== "closed", reopen: lead && m.status === "closed" } };
  };

  app.get("/api/v1/worktime", {
    schema: { tags, summary: "Monat einer Person mit Zeilen, Hinweisen, Soll und Saldo; ohne userId der eigene, dann mit jetzigem Stand", querystring: { type: "object", additionalProperties: false, properties: { month, userId: uuid } } },
  }, async (req) => {
    const q = req.query as { month?: string; userId?: string }, p = access(req, q.userId);
    return db.asPrincipal(p, async (c) => {
      const today = localDay(Date.now(), (await loadTenant(c, p)).time_zone), id = q.userId ?? p.userId;
      return { ...view(p, (await loadMonth(c, p, q.month ?? today.slice(0, 7), id))[0]!), now: id === p.userId && p.permissions.has("worktime.own") ? await current(c, p) : null };
    });
  });
  app.get("/api/v1/worktime/overview", { config: manage, schema: { tags, summary: "Monat aller Personen", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month } } } }, async (req) => {
    const p = access(req);
    return db.asPrincipal(p, async (c) => ({
      value: (await loadMonth(c, p, (req.query as { month: string }).month)).map((m) => ({ id: m.person.id, name: m.person.name, started: m.started, status: m.status, running: m.rows.some((r) => r.running), hints: m.rows.reduce((n, r) => n + r.hints.length, m.average ? 1 : 0), ...m.totals })),
    }));
  });
  app.get("/api/v1/worktime/export", {
    schema: { tags, summary: "Monat als CSV; all=true für alle Personen", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month, userId: uuid, all: { type: "string", enum: ["true"] } } } },
  }, async (req, reply) => {
    const q = req.query as { month: string; userId?: string; all?: string }, p = access(req, q.userId), lang = pickLang(req.headers["accept-language"]);
    if (q.all) requirePermission(p, "worktime.manage");
    const csv = await db.asPrincipal(p, async (c) => {
      const zone = (await loadTenant(c, p)).time_zone, months = await loadMonth(c, p, q.month, q.all ? undefined : q.userId ?? p.userId);
      return toCsv([HEADER[lang], ...months.flatMap((m) => toRows(m, lang, zone))]);
    });
    const name = `arbeitszeit-${q.month}.csv`;
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"; filename*=UTF-8''${name}`).send(`\uFEFF${csv}`);
  });

  app.post("/api/v1/worktime/stamps", {
    config: own, schema: { tags, summary: "Kommen (in), Pause (break), Weiter (resume), Gehen (out); es gilt die Uhrzeit des Servers", body: { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { type: "string", enum: WORKTIME_STAMPS } } } },
  }, async (req, reply) => {
    const p = access(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await c.query("INSERT INTO worktime_stamp (tenant_id, kind) VALUES ($1, $2)", [p.tenantId, (req.body as { kind: WorktimeStamp }).kind]);
      return current(c, p);
    }));
  });

  // ── Nachtragen und korrigieren ──
  app.post("/api/v1/worktime/shifts", {
    schema: { tags, summary: "Schicht nachtragen", body: { type: "object", additionalProperties: false, required: ["startedAt", "endedAt", "breaks", "reason"], properties: { ...entry, endedAt: instant, userId: { ...uuid, description: "nur mit worktime.manage eine andere Person" } } } },
  }, async (req, reply) => {
    const body = req.body as Entry & { userId?: string }, p = access(req, body.userId), userId = body.userId ?? p.userId;
    checkEntry(body);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND partner_id IS NULL", [userId])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      return { id: await correct(c, p, userId, null, body) };
    }));
  });
  /** Fremde Schichten sind ohne Recht wie nicht vorhanden */
  const load = async (c: Client, p: Principal, id: string): Promise<ShiftRow> => {
    const s = (await c.query(`${SHIFT} WHERE s.id = $1`, [id])).rows[0] as ShiftRow | undefined;
    if (!s || (s.user_id !== p.userId && !p.permissions.has("worktime.manage"))) throw new AppError(404, "NOT_FOUND");
    return s;
  };
  /** Geprüfter Stand zum Ändern; die Sperre je Person hält ihn bis zum Ende der Transaktion fest */
  const locked = async (c: Client, p: Principal, req: FastifyRequest) => {
    await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, (await load(c, p, idOf(req))).user_id]);
    const s = await load(c, p, idOf(req));
    assertVersion(req.headers["if-match"], s.version);
    return s;
  };
  app.get("/api/v1/worktime/shifts/:id", { schema: { tags, summary: "Schicht mit Rohstempeln und Korrekturen", params: idParams } }, async (req, reply) => {
    const p = access(req);
    return db.asPrincipal(p, async (c) => {
      const s = await load(c, p, idOf(req));
      reply.header("etag", `W/"${s.version}"`);
      return {
        id: s.id, userId: s.user_id, day: s.day, startedAt: s.started_at, endedAt: s.ended_at, breaks: s.breaks, removed: s.removed, version: s.version,
        stamps: (await c.query("SELECT kind, at FROM worktime_stamp WHERE shift_id = $1 ORDER BY at", [s.id])).rows,
        corrections: (await c.query(`SELECT s.started_at AS "startedAt", s.ended_at AS "endedAt", ${BREAKS} AS breaks, s.removed, s.reason, s.created_at AS at, u.display_name AS by FROM worktime_correction s JOIN app_user u ON u.id = s.created_by WHERE s.shift_id = $1 ORDER BY s.created_at`, [s.id])).rows,
      };
    });
  });
  app.put("/api/v1/worktime/shifts/:id", { schema: { tags, summary: "Schicht korrigieren: neuer Stand mit Begründung, die Rohstempel bleiben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["startedAt", "endedAt", "breaks", "reason"], properties: entry } } }, async (req) => {
    const p = access(req), body = req.body as Entry;
    checkEntry(body);
    return db.asPrincipal(p, async (c) => {
      const s = await locked(c, p, req);
      return { id: await correct(c, p, s.user_id, s.id, body) };
    });
  });
  app.post("/api/v1/worktime/shifts/:id/remove", { schema: { tags, summary: "Irrtümliche Schicht entfernen; sie bleibt mit Begründung gespeichert; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason } } } }, async (req, reply) => {
    const p = access(req);
    await db.asPrincipal(p, async (c) => {
      const s = await locked(c, p, req);
      await correct(c, p, s.user_id, s.id, { startedAt: s.started_at.toISOString(), endedAt: s.ended_at?.toISOString() ?? null, breaks: s.breaks, reason: (req.body as { reason: string }).reason }, true);
    });
    return reply.code(204).send();
  });

  // ── Monat ──
  const step = (action: "confirm" | "close" | "reopen", summary: string, config: object) => app.post(`/api/v1/worktime/months/:userId/:month/${action}`, {
    config, schema: { tags, summary, params: { type: "object", required: ["userId", "month"], properties: { userId: uuid, month } }, body: { type: "object", additionalProperties: false, properties: { reason: { type: "string", maxLength: 500 } } } },
  }, async (req, reply) => {
    const { userId, month: value } = req.params as { userId: string; month: string }, p = access(req, userId), note = (req.body as { reason?: string }).reason?.trim() ?? "";
    // Bestätigen kann nur die Person selbst
    if (action === "confirm" && userId !== p.userId) throw new AppError(403, "FORBIDDEN");
    await db.asPrincipal(p, async (c) => {
      await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, userId]);
      const m = (await loadMonth(c, p, value, userId))[0]!;
      assertVersion(req.headers["if-match"], m.etag);
      if (action === "reopen") { if (m.status !== "closed") throw new AppError(409, "WORKTIME_STATE"); } else {
        if (m.status === "closed") throw new AppError(409, "WORKTIME_CLOSED");
        if (!m.over) throw new AppError(409, "WORKTIME_MONTH_RUNNING");
        if (!m.ready) throw new AppError(409, "WORKTIME_SHIFT_OPEN");
        if (action === "confirm" && m.status === "confirmed") throw new AppError(409, "WORKTIME_STATE");
      }
      // Ohne Bestätigung der Person verlangt der Abschluss eine Begründung
      if (!note && (action === "reopen" || (action === "close" && m.status !== "confirmed"))) assertValid([{ field: "reason", code: "REQUIRED" }]);
      const { totals: t } = m, sums = action === "reopen" ? [null, null, null, null] : [t.target, t.work, t.break, action === "close" ? JSON.stringify(m.targets) : null];
      await c.query("INSERT INTO worktime_month_event (tenant_id, user_id, month, kind, reason, target_minutes, work_minutes, break_minutes, targets) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [p.tenantId, userId, `${value}-01`, { confirm: "confirmed", close: "closed", reopen: "reopened" }[action], note, ...sums]);
    });
    return reply.code(204).send();
  });
  step("confirm", "Eigenen Monat bestätigen; verlangt If-Match", own);
  step("close", "Monat abschließen; ohne Bestätigung der Person nur mit Begründung; verlangt If-Match", manage);
  step("reopen", "Abgeschlossenen Monat mit Begründung wieder öffnen; verlangt If-Match", manage);

  app.put("/api/v1/worktime/people/:id", {
    config: manage, schema: { tags, summary: "Hinweise und eingeplante Pause einer Person; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["hints", "plannedBreak"], properties: { hints: { type: "boolean" }, hintsNote: { type: "string", maxLength: 500, description: "Pflicht, wenn die Hinweise aus sind" }, plannedBreak: { type: "integer", minimum: 0, maximum: 240 } } } },
  }, async (req, reply) => {
    const p = access(req), b = req.body as { hints: boolean; hintsNote?: string; plannedBreak: number }, note = b.hintsNote?.trim() ?? "";
    if (!b.hints && !note) assertValid([{ field: "hintsNote", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND partner_id IS NULL", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      await c.query("SELECT worktime_lock($1, $2)", [p.tenantId, idOf(req)]);
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM worktime_person WHERE user_id = $1", [idOf(req)])).rows[0]?.version ?? 0);
      await c.query(
        `INSERT INTO worktime_person (tenant_id, user_id, hints, hints_note, planned_break) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET hints = EXCLUDED.hints, hints_note = EXCLUDED.hints_note, planned_break = EXCLUDED.planned_break`, [p.tenantId, idOf(req), b.hints, note, b.plannedBreak]);
    });
    return reply.code(204).send();
  });
}
