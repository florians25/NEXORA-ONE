import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { addDays, isEmail, localDay } from "@nexora/domain";
import type { Config } from "../config.ts";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, validationError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { assertDeliverable } from "./communication/bounce.ts";
import { systemPrincipal, type Job, type JobHandler } from "./communication/jobs.ts";
import { effectiveMode, loadSettings, queueMail } from "./communication/mail.ts";
import { createForm, germanDate, MUTED } from "./form.ts";
import { paperTenant } from "./letterhead.ts";
import { notifyStaff } from "./repair/maintenance.ts";
import { assertVersion, day, idOf, idParams, uuid } from "./rest.ts";
import { actorName, invalid } from "./supply/core.ts";
import { confirmSchema, mailText } from "./supply/mail.ts";

const R = "/api/v1", TAGS = ["time"];
const month = { type: "string", pattern: "^20\\d{2}-(0[1-9]|1[0-2])$" } as const, clock = { type: ["string", "null"], pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;
const minutes = { type: "integer", minimum: 0, maximum: 60_000 } as const;
const monthText = (m: string, language = "de") => new Intl.DateTimeFormat(language, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const hours = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;

interface Row {
  id: string | null; version: number | null; day: string; person: string; from: string | null; to: string | null; reference: string; activity: string; description: string;
  workMinutes: number; travelMinutes: number; reviewed: boolean;
}
interface Line { day: string; person?: string; from?: string | null; to?: string | null; description: string; workMinutes: number; travelMinutes?: number }

const partnerOf = async (c: Client, id: string) => {
  const { rows: [b] } = await c.query("SELECT id, name, number, customer_number, email, version, time_sheet_since::text AS since FROM business_partner WHERE id = $1", [id]);
  if (!b) throw new AppError(404, "NOT_FOUND");
  return b as { id: string; name: string; number: string; customer_number: string | null; email: string; version: number; since: string | null };
};

/**
 * Alle Zeiten eines Kunden im Monat: gebuchte Zeiten, Werkstattarbeit ohne Zeitbuchung und von Hand ergänzte Einträge (nur sie haben `id`).
 * Enthält nur, was der Kunde sehen darf: keine internen Notizen, Sätze oder abrechenbaren Minuten. Abgelehntes fehlt.
 */
async function collect(c: Client, p: Principal, partnerId: string, m: string) {
  const tenant = await paperTenant(c, p), from = `${m}-01`, next = `${addDays(from, 31).slice(0, 7)}-01`;
  const { rows } = await c.query(
    `SELECT NULL::uuid AS id, NULL::int AS version, e.day::text AS day, u.display_name AS person, to_char(s.first AT TIME ZONE $4, 'HH24:MI') AS from, to_char(s.last AT TIME ZONE $4, 'HH24:MI') AS to,
            coalesce(o.number, k.number, j.number, '') AS reference, y.name AS activity, e.description, round(e.work_seconds / 60.0)::int AS "workMinutes", round(e.travel_seconds / 60.0)::int AS "travelMinutes", e.status = 'released' AS reviewed
     FROM time_entry e JOIN app_user u ON u.id = e.user_id JOIN activity_type y ON y.id = e.activity_type_id
       LEFT JOIN service_order o ON o.id = e.order_id LEFT JOIN task k ON k.id = e.task_id LEFT JOIN project j ON j.id = e.project_id
       LEFT JOIN LATERAL (SELECT min(v.started_at) AS first, max(v.ended_at) AS last FROM time_segment_valid v WHERE v.entry_id = e.id) s ON true
     WHERE e.partner_id = $1 AND e.day >= $2 AND e.day < $3 AND e.status IN ('recorded', 'released') AND e.work_seconds + e.travel_seconds >= 30
     UNION ALL
     SELECT NULL, NULL, l.work_on::text, u.display_name, NULL, NULL, r.number, '', l.description, l.minutes, 0, true
     FROM repair_labor l JOIN app_user u ON u.id = l.user_id JOIN repair_order r ON r.id = l.order_id WHERE l.partner_id = $1 AND l.work_on >= $2 AND l.work_on < $3 AND l.time_entry_id IS NULL AND l.minutes > 0
     UNION ALL
     SELECT x.id, x.version, x.day::text, x.person, to_char(x.starts_at, 'HH24:MI'), to_char(x.ends_at, 'HH24:MI'), '', '', x.description, x.work_minutes, x.travel_minutes, true
     FROM time_sheet_line x WHERE x.partner_id = $1 AND x.day >= $2 AND x.day < $3
     ORDER BY day, "from" NULLS LAST, person, description`, [partnerId, from, next, tenant.timeZone]);
  const running = (await c.query("SELECT count(*)::int AS n FROM time_entry WHERE partner_id = $1 AND day >= $2 AND day < $3 AND status IN ('running', 'paused')", [partnerId, from, next])).rows[0].n as number;
  const value = rows as Row[], sum = (key: "workMinutes" | "travelMinutes") => value.reduce((n, r) => n + r[key], 0);
  return { tenant, value, totals: { workMinutes: sum("workMinutes"), travelMinutes: sum("travelMinutes") }, unreviewed: value.filter((r) => !r.reviewed).length, running };
}
type Sheet = Awaited<ReturnType<typeof collect>>;
type Partner = Awaited<ReturnType<typeof partnerOf>>;

/** Der vergangene Monat, solange sein Blatt verlangt, nicht leer und noch nicht versendet ist. */
async function dueMonth(c: Client, p: Principal, partner: Pick<Partner, "id" | "since">): Promise<string | null> {
  if (!partner.since) return null;
  const first = `${localDay(Date.now(), (await paperTenant(c, p)).timeZone).slice(0, 7)}-01`, last = addDays(first, -1), m = last.slice(0, 7);
  if (last < partner.since || (await c.query("SELECT 1 FROM time_sheet WHERE partner_id = $1 AND month = $2 LIMIT 1", [partner.id, `${m}-01`])).rowCount) return null;
  return (await collect(c, p, partner.id, m)).value.length ? m : null;
}
/** Täglich, wo Kunden das Blatt verlangen: ein Hinweis je Kunde und Monat an alle, die es senden dürfen. */
async function remind(c: Client, job: Job) {
  const p = systemPrincipal(job.tenant_id);
  for (const b of (await c.query("SELECT id, name, time_sheet_since::text AS since FROM business_partner WHERE time_sheet_since IS NOT NULL AND status <> 'archived' ORDER BY name")).rows as Partner[]) {
    const m = await dueMonth(c, p, b);
    if (m) await notifyStaff(c, job.tenant_id, null, "time.approve", "time_sheet_due", `time-sheet-due:${b.id}:${m}`, { number: "", title: b.name, month: m, route: `partners/${b.id}` });
  }
}
export const timeSheetJobs: Record<string, JobHandler> = { "time_sheet.due": { tx: remind } };

const numberOf = (partner: Partner, m: string, revision = 1) => `AZ-${partner.customer_number ?? partner.number}-${m}${revision > 1 ? `-${revision}` : ""}`;

function render(sheet: Sheet, partner: Partner, m: string, number: string, address: string): Promise<Buffer> {
  const { tenant, value, totals } = sheet, right = "right" as const;
  const form = createForm({ title: "Arbeitszeitblatt", number, issuer: tenant.issuer, style: tenant.style, created: new Date() });
  form.letterhead({ recipient: [partner.name, ...address.split("\n")].filter(Boolean).join("\n"), subject: `Arbeitszeiten ${monthText(m)}`, facts: [["Monat", monthText(m)], ["Kunden-Nummer", partner.customer_number ?? ""]], codes: [] });
  if (value.length) form.table(
    [{ title: "Tag", width: 0.12 }, { title: "Mitarbeiter", width: 0.18 }, { title: "Von – bis", width: 0.14 }, { title: "Leistung", width: 0.34 }, { title: "Arbeit", width: 0.11, align: right }, { title: "Anfahrt", width: 0.11, align: right }],
    [...value.map((r) => {
      const head = [r.reference, r.activity].filter(Boolean).join(" · ");
      return { cells: [germanDate(r.day), r.person, r.from && r.to ? `${r.from} – ${r.to}` : "", head || r.description, hours(r.workMinutes), r.travelMinutes ? hours(r.travelMinutes) : ""], sub: head ? r.description : "" };
    }), { cells: ["Summe", "", "", "", hours(totals.workMinutes), hours(totals.travelMinutes)], bold: true }]);
  else form.paragraph("In diesem Monat wurden keine Zeiten erfasst.");
  form.gap(6);
  form.paragraph("Angaben in Stunden und Minuten. Dieses Blatt ist keine Rechnung.", { size: 7.5, color: MUTED });
  form.signatures("", ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift Kunde"]);
  return form.finish();
}
const addressOf = async (c: Client, id: string) => ((await c.query(
  "SELECT concat_ws(E'\\n', nullif(street, ''), nullif(address_addition, ''), nullif(trim(postal_code || ' ' || city), '')) AS a FROM site WHERE partner_id = $1 ORDER BY is_billing DESC, is_primary DESC, created_at LIMIT 1", [id])).rows[0]?.a ?? "") as string;

function check(b: Line) {
  const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  // Über Mitternacht endet der Eintrag am Folgetag
  const span = b.from && b.to ? (at(b.to) - at(b.from) + 1440) % 1440 : null;
  const issues = [
    ...(b.description.trim() ? [] : [{ field: "description", code: "REQUIRED" }]), ...(b.workMinutes + (b.travelMinutes ?? 0) > 0 ? [] : [{ field: "workMinutes", code: "REQUIRED" }]),
    ...(b.from && !b.to ? [{ field: "to", code: "REQUIRED" }] : []), ...(b.to && !b.from ? [{ field: "from", code: "REQUIRED" }] : []), ...(span !== null && b.workMinutes + (b.travelMinutes ?? 0) > span ? [{ field: "workMinutes", code: "TIME_SPAN" }] : []),
  ];
  if (issues.length) throw validationError(issues);
  return [b.day, b.person?.trim() ?? "", b.from ?? null, b.to ?? null, b.description.trim(), b.workMinutes, b.travelMinutes ?? 0];
}
const lineBody = {
  type: "object", additionalProperties: false, required: ["day", "description", "workMinutes"],
  properties: { day, person: { type: "string", maxLength: 200 }, from: clock, to: clock, description: { type: "string", maxLength: 2000, description: "erscheint auf dem Blatt" }, workMinutes: minutes, travelMinutes: minutes },
} as const;

export async function timeSheetPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "time.read" as const }, write = { permission: "time.approve" as const };
  const query = { type: "object", additionalProperties: false, required: ["month"], properties: { month } } as const;
  const pdf = (reply: import("fastify").FastifyReply, name: string, file: Buffer) =>
    reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name.replace(/[^\w.-]/g, "_")}.pdf"`).header("x-content-type-options", "nosniff").send(file);

  app.get(`${R}/partners/:id/time-sheet`, {
    config: read, schema: { tags: TAGS, summary: "Arbeitszeitblatt eines Kunden für einen Monat (JJJJ-MM) mit Summen, noch nicht freigegebenen Zeiten und bisherigem Versand", params: idParams, querystring: query },
  }, async (req) => {
    const p = requirePrincipal(req), m = (req.query as { month: string }).month;
    return db.asPrincipal(p, async (c) => {
      const partner = await partnerOf(c, idOf(req)), { value, totals, unreviewed, running } = await collect(c, p, partner.id, m);
      const sent = (await c.query(
        `SELECT s.id, s.number, m.recipient, m.status, m.detail, m.bounce, m.sent_at AS "sentAt", s.created_at AS "createdAt", s.created_by_name AS "createdBy" FROM time_sheet s JOIN mail_outbound m ON m.id = s.mail_id WHERE s.partner_id = $1 AND s.month = $2 ORDER BY s.revision DESC`, [partner.id, `${m}-01`])).rows;
      const last = (await c.query("SELECT m.recipient FROM time_sheet s JOIN mail_outbound m ON m.id = s.mail_id WHERE s.partner_id = $1 ORDER BY s.created_at DESC LIMIT 1", [partner.id])).rows[0];
      return { month: m, value, totals, unreviewed, running, sent, recipient: last?.recipient ?? partner.email, person: await actorName(c, p), reminder: !!partner.since, due: await dueMonth(c, p, partner), version: partner.version };
    });
  });

  app.put(`${R}/partners/:id/time-sheet/reminder`, {
    config: write,
    schema: {
      tags: TAGS, summary: "Monatliche Erinnerung an das Arbeitszeitblatt ein- oder ausschalten; verlangt If-Match mit der Fassung des Geschäftspartners. Versendet wird nichts von selbst.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["active"], properties: { active: { type: "boolean" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { active } = req.body as { active: boolean };
    await db.asPrincipal(p, async (c) => {
      await c.query("SELECT 1 FROM business_partner WHERE id = $1 FOR UPDATE", [idOf(req)]);
      const partner = await partnerOf(c, idOf(req));
      assertVersion(req.headers["if-match"], partner.version);
      // Ab heute: Für Monate vor dem Einschalten wird nicht erinnert
      if (active !== !!partner.since) await c.query("UPDATE business_partner SET time_sheet_since = $2 WHERE id = $1", [partner.id, active ? localDay(Date.now(), (await paperTenant(c, p)).timeZone) : null]);
    });
    return reply.code(204).send();
  });

  app.get(`${R}/partners/:id/time-sheet/pdf`, {
    config: read, schema: { tags: TAGS, summary: "Arbeitszeitblatt des Monats nach heutigem Stand als PDF", params: idParams, querystring: query },
  }, async (req, reply) => {
    const p = requirePrincipal(req), m = (req.query as { month: string }).month;
    const { number, file } = await db.asPrincipal(p, async (c) => {
      const partner = await partnerOf(c, idOf(req)), name = numberOf(partner, m);
      return { number: name, file: await render(await collect(c, p, partner.id, m), partner, m, name, await addressOf(c, partner.id)) };
    });
    return pdf(reply, number, file);
  });

  app.post(`${R}/partners/:id/time-sheet/mail`, {
    config: write,
    schema: {
      tags: TAGS, summary: "Arbeitszeitblatt als PDF per E-Mail senden und genau diese Fassung aufbewahren. operationId macht den Aufruf wiederholbar.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["operationId", "month", "recipient"], properties: { operationId: uuid, month, recipient: { type: "string", maxLength: 254 }, message: mailText, confirmUndeliverable: confirmSchema } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; month: string; recipient: string; message?: string; confirmUndeliverable?: boolean };
    return db.asPrincipal(p, async (c) => {
      const partner = await partnerOf(c, idOf(req)), settings = await loadSettings(c), recipient = b.recipient.trim().toLowerCase(), eventKey = `time_sheet:${partner.id}:${b.operationId}`;
      if (effectiveMode(settings, config) === "off") throw new AppError(409, "MAIL_OFF");
      if (!isEmail(recipient)) throw invalid("recipient", "INVALID_EMAIL");
      // Zwei gleichzeitige Sendungen nacheinander, damit Fassungsnummern eindeutig bleiben
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`time_sheet:${partner.id}`]);
      const queued = async () => (await c.query("SELECT id, status, recipient FROM mail_outbound WHERE event_key = $1", [eventKey])).rows[0];
      const before = await queued();
      if (before) return { status: before.status, recipient: before.recipient };
      await assertDeliverable(c, recipient, b.confirmUndeliverable);
      const sheet = await collect(c, p, partner.id, b.month);
      if (!sheet.value.length) throw new AppError(409, "TIME_SHEET_EMPTY");
      const revision = (await c.query("SELECT coalesce(max(revision), 0)::int + 1 AS n FROM time_sheet WHERE partner_id = $1 AND month = $2", [partner.id, `${b.month}-01`])).rows[0].n as number;
      const number = numberOf(partner, b.month, revision), file = await render(sheet, partner, b.month, number, await addressOf(c, partner.id));
      const reply = (await c.query("SELECT email FROM app_user WHERE id = $1", [p.userId])).rows[0]?.email as string | undefined;
      await queueMail(c, settings, config, {
        template: "time_sheet_sent", eventKey, recipient: { address: recipient, name: partner.name, language: null }, partnerId: partner.id, ...(reply ? { replyTo: reply } : {}),
        values: { "company.name": sheet.tenant.name, "document.number": number, "sheet.month": monthText(b.month), "sender.name": await actorName(c, p), "message.text": b.message?.trim() ?? "" },
      });
      const mail = await queued();
      await c.query("INSERT INTO time_sheet (tenant_id, partner_id, month, revision, number, mail_id, file, size, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [p.tenantId, partner.id, `${b.month}-01`, revision, number, mail.id, file, file.length, createHash("sha256").update(file).digest("hex")]);
      return { status: mail.status, recipient };
    });
  });

  app.get(`${R}/time-sheets/:id/pdf`, { config: read, schema: { tags: TAGS, summary: "Versendete Fassung eines Arbeitszeitblatts", params: idParams } }, async (req, reply) => {
    const { rows: [s] } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT number, file FROM time_sheet WHERE id = $1", [idOf(req)]));
    if (!s) throw new AppError(404, "NOT_FOUND");
    return pdf(reply, s.number, s.file);
  });

  // ── Von Hand ergänzte Einträge ──
  app.post(`${R}/partners/:id/time-sheet/lines`, {
    config: write, schema: { tags: TAGS, summary: "Eintrag von Hand ergänzen. Er steht nur auf dem Arbeitszeitblatt und wird weder abgerechnet noch als Arbeitszeit gezählt.", params: idParams, body: lineBody },
  }, async (req, reply) => {
    const p = requirePrincipal(req), values = check(req.body as Line);
    const id = await db.asPrincipal(p, async (c) => {
      const partner = await partnerOf(c, idOf(req));
      return (await c.query("INSERT INTO time_sheet_line (tenant_id, partner_id, day, person, starts_at, ends_at, description, work_minutes, travel_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [p.tenantId, partner.id, ...values])).rows[0].id;
    });
    return reply.code(201).send({ id });
  });
  const locked = async (c: Client, id: string, ifMatch: string | undefined) => {
    const { rows: [line] } = await c.query("SELECT version FROM time_sheet_line WHERE id = $1 FOR UPDATE", [id]);
    if (!line) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, line.version);
  };
  app.put(`${R}/time-sheet-lines/:id`, { config: write, schema: { tags: TAGS, summary: "Von Hand ergänzten Eintrag ändern; verlangt If-Match", params: idParams, body: lineBody } }, async (req, reply) => {
    const values = check(req.body as Line);
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      await locked(c, idOf(req), req.headers["if-match"]);
      await c.query("UPDATE time_sheet_line SET day = $2, person = $3, starts_at = $4, ends_at = $5, description = $6, work_minutes = $7, travel_minutes = $8 WHERE id = $1", [idOf(req), ...values]);
    });
    return reply.code(204).send();
  });
  app.delete(`${R}/time-sheet-lines/:id`, { config: write, schema: { tags: TAGS, summary: "Von Hand ergänzten Eintrag entfernen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { await locked(c, idOf(req), req.headers["if-match"]); await c.query("DELETE FROM time_sheet_line WHERE id = $1", [idOf(req)]); });
    return reply.code(204).send();
  });
}
