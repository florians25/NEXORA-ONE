import { addMonths, compare, CTL_METRICS, ctlChange, ctlCompareRange, ctlFigures, ctlMetric, ctlRange, ctlReportNeeds, NOTIFICATION_EVENTS, parseCtlReport, type CtlDimension, type CtlFigures, type CtlMetricKey, type CtlRange, type CtlReport } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { PermanentError, type Job, type JobContext } from "../communication/jobs.ts";
import { loadSettings, queueMail } from "../communication/mail.ts";
import { internalPrincipal, todayOf } from "../contracts/store.ts";
import { oneOf, sendBlob } from "../finance/base.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { loadTenant } from "../scheduling.ts";
import { metricCell, MIME, toCsvFile, toXlsxFile, type Cell, type Sheet } from "./export.ts";
import { factGroups, factTotal, labelsOf, type FactQuery } from "./facts.ts";
import { cockpit } from "./metrics.ts";
import { renderTables } from "./pdf.ts";

export type Format = "csv" | "xlsx" | "pdf";
const DIMENSION: Record<CtlDimension, string> = { month: "Monat", partner: "Kunde", contract: "Vertrag", project: "Projekt", cost_center: "Kostenstelle", user: "Person", product: "Artikel" };
export const METRIC: Record<CtlMetricKey, string> = {
  revenue: "Umsatz", advance: "davon Anzahlungen", material: "Materialeinsatz", external: "Fremdkosten", gross_profit: "Rohertrag", labour: "Personalkosten", contribution: "Deckungsbeitrag", contribution_percent: "Deckungsbeitrag %",
  overhead: "Nicht zugeordnete Kosten", labour_internal: "Interne Zeit (Kosten)", hours: "Kundenzeit (h)", hours_internal: "Interne Zeit (h)",
};
const dayDe = (day: string) => day.split("-").reverse().join(".");
const span = (r: CtlRange) => `${dayDe(r.from)} – ${dayDe(r.to)}`;
const BASIS = { service: "Leistungszeitraum, ohne Anzahlungen", booking: "Belegdatum, einschließlich Anzahlungen" } as const;

function allow(p: Principal, r: CtlReport) { if (ctlReportNeeds(r).some((x) => !p.permissions.has(x))) throw new AppError(403, "FORBIDDEN"); }
export interface ReportRow { keys: (string | null)[]; labels: string[]; figures: Partial<CtlFigures>; compared: Partial<CtlFigures> | null; changes: Record<string, ReturnType<typeof ctlChange>> | null }
/** Führt eine geprüfte Definition mit den Rechten der betrachtenden Person aus. */
export async function runReport(c: Client, p: Principal, r: CtlReport, today: string) {
  allow(p, r);
  const range = r.preset ? ctlRange(r.preset, today) : { from: r.from!, to: r.to! }, q: FactQuery = { ...range, basis: r.basis, filters: r.filters }, other = r.compare === "none" ? null : ctlCompareRange(range, r.compare);
  const month = r.group.indexOf("month"), shift = other ? (Number(range.from.slice(0, 4)) - Number(other.from.slice(0, 4))) * 12 + Number(range.from.slice(5, 7)) - Number(other.from.slice(5, 7)) : 0;
  const now = await factGroups(c, q, r.group), before = other ? await factGroups(c, { ...q, ...other }, r.group) : [];
  // Ein Monat steht dem entsprechenden Monat des Vergleichszeitraums gegenüber
  const keyOf = (keys: (string | null)[], by: number) => JSON.stringify(keys.map((k, i) => (i === month && by ? addMonths(`${k}-01`, by).slice(0, 7) : k)));
  const pick = (f: CtlFigures) => Object.fromEntries(r.metrics.map((m) => [m, f[m]])) as Partial<CtlFigures>;
  const rows = new Map<string, { keys: (string | null)[]; now?: CtlFigures; before?: CtlFigures }>();
  for (const x of now) rows.set(keyOf(x.keys, 0), { keys: x.keys, now: x.figures });
  for (const x of before) { const key = keyOf(x.keys, shift), known = rows.get(key); if (known) known.before = x.figures; else rows.set(key, { keys: JSON.parse(key) as (string | null)[], before: x.figures }); }
  const labels = await Promise.all(r.group.map((g, i) => labelsOf(c, g, [...rows.values()].map((x) => x.keys[i] ?? null))));
  const zero = ctlFigures([], r.basis);
  const list = [...rows.values()].map((x): ReportRow => {
    const figures = pick(x.now ?? zero), compared = other ? pick(x.before ?? zero) : null;
    return { keys: x.keys, labels: x.keys.map((k, i) => labels[i]!.get(k) ?? ""), figures, compared, changes: compared && Object.fromEntries(r.metrics.map((m) => [m, ctlChange(m, figures[m] ?? null, compared[m] ?? null)])) };
  });
  const name = (x: ReportRow) => r.group.map((g, i) => (g === "month" ? x.keys[i] : x.labels[i] ? `0${x.labels[i]!.toLowerCase()}` : "1")).join("\u0000"), sort = r.sort;
  list.sort((a, b) => (sort === "group" ? 0 : compare(b.figures[sort] ?? "0", a.figures[sort] ?? "0")) || name(a).localeCompare(name(b), "de"));
  const total = await factTotal(c, q), past = other && (await factTotal(c, { ...q, ...other })).figures;
  return {
    range, compared: other, definition: r, rows: list.slice(0, r.limit), count: list.length, truncated: list.length > r.limit, issues: total.issues,
    total: { figures: pick(total.figures), compared: past && pick(past), changes: past && Object.fromEntries(r.metrics.map((m) => [m, ctlChange(m, total.figures[m], past[m])])) },
  };
}
type Result = Awaited<ReturnType<typeof runReport>>;
function sheetOf(name: string, x: Result): Sheet {
  const { definition: r } = x, cells = (f: Partial<CtlFigures>, b: Partial<CtlFigures> | null): Cell[] => r.metrics.flatMap((m) => [metricCell(m, f[m] ?? null), ...(b ? [metricCell(m, b[m] ?? null)] : [])]);
  return {
    name, notes: [name, `Zeitraum ${span(x.range)}${x.compared ? `, verglichen mit ${span(x.compared)}` : ""}`, `Zuordnung: ${BASIS[r.basis]}`, ...(x.truncated ? [`Es erscheinen ${r.limit} von ${x.count} Zeilen; die Summe umfasst alle.`] : [])],
    header: [...r.group.map((g) => DIMENSION[g]), ...r.metrics.flatMap((m) => [METRIC[m], ...(x.compared ? [`${METRIC[m]} (Vergleich)`] : [])])],
    rows: [...x.rows.map((row) => [...row.labels.map((label): Cell => ({ text: label || "Nicht zugeordnet" })), ...cells(row.figures, row.compared)]),
      [...r.group.map((_, i): Cell => ({ text: i ? "" : "Summe" })), ...cells(x.total.figures, x.total.compared)]],
  };
}

const ACTION: Record<string, string> = {
  overdue: "Überfällige Forderungen", project_over: "Projekte über Budget", project_warn: "Projekte kurz vor der Budgetgrenze", contract_loss: "Verträge mit negativer Marge (12 Monate)", unbilled_old: "Kunden mit offenen Leistungen älter als 30 Tage", periods: "Verträge mit fälliger Abrechnung",
  times: "Abrechenbare Zeiten ohne Freigabe", contract_alerts: "Hinweise aus Verträgen", unrated: "Zeitbuchungen ohne Kostensatz", uncosted: "Lagerbewegungen ohne Einstandswert", plan_missing: "Kein freigegebener Plan für das Jahr",
};
/** Monatsübersicht als PDF aus denselben Zahlen wie das Cockpit */
export async function monthlyPdf(c: Client, p: Principal, month: string, today: string): Promise<{ name: string; mime: string; content: Buffer }> {
  const range = { from: `${month}-01`, to: ctlRange("month", `${month}-01`).to }, tenant = await loadTenant(c, p);
  const x = await cockpit(c, p, { ...range, basis: "service", compare: "previous" }, today), year = (await factTotal(c, { ...ctlCompareRange(range, "year"), basis: "service", filters: {} })).figures;
  const keys: CtlMetricKey[] = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "contribution_percent", "overhead", "hours"], plan = x.plan?.figures as Partial<Record<string, string>> | undefined;
  const money = (value: string | null): Cell => ({ number: value, scale: 2 }), text = (value: string): Cell => ({ text: value });
  const content = await renderTables({
    title: `Monatsübersicht ${month.slice(5)}/${month.slice(0, 4)}`, subtitle: `Zuordnung nach Leistungszeitraum, Beträge netto in Euro`, tenant: tenant.name, createdAt: new Date(), timeZone: tenant.time_zone,
    sections: [
      { title: "Kennzahlen", empty: "", sheet: { header: ["Kennzahl", "Monat", "Vormonat", "Vorjahresmonat", "Plan"], rows: keys.map((k) => [text(METRIC[k]), metricCell(k, x.figures[k]), metricCell(k, x.compared.figures[k]), metricCell(k, year[k]), metricCell(k, plan?.[k] ?? null)]) } },
      { title: "Verlauf über zwölf Monate", empty: "", sheet: { header: ["Monat", "Umsatz", "Rohertrag", "Personalkosten", "Deckungsbeitrag"], rows: x.months.map((m) => [text(`${m.month.slice(5)}/${m.month.slice(0, 4)}`), money(m.revenue), money(m.gross_profit), money(m.labour), money(m.contribution)]) } },
      { title: "Kunden nach Deckungsbeitrag", empty: "Keine Umsätze oder Kosten im Zeitraum.", sheet: { header: ["Kunde", "Umsatz", "Deckungsbeitrag", "Vormonat"], rows: x.top.map((t) => [text(t.name || "Nicht zugeordnet"), money(t.revenue), money(t.contribution), money(t.before)]) } },
      { title: "Stand heute", note: `Stichtag ${dayDe(today)}`, empty: "", sheet: { header: ["Position", "Betrag"], rows: ([["Wiederkehrender Umsatz je Monat (MRR)", x.recurring.mrr], ["Offene Forderungen (brutto)", x.receivable.open], ["davon überfällig (brutto)", x.receivable.overdue], ["Fakturavorrat (netto)", x.unbilled.open]] as const).map(([a, b]) => [text(a), money(b)]) } },
      { title: "Handlungsbedarf", empty: "Nichts offen.", sheet: { header: ["Thema", "Anzahl", "Betrag"], rows: x.actions.map((a) => [text(ACTION[a.key]!), { number: String(a.count), scale: 0 }, money(a.amount)]) } },
    ],
    notes: ["Umsatz: festgeschriebene Rechnungen ohne Anzahlungen, Korrekturen und Stornos mindern ihn. Rohertrag: Umsatz abzüglich Material und Fremdkosten. Deckungsbeitrag: Rohertrag abzüglich Kundenzeit zum internen Kostensatz.", "Interne Auswertung, kein Jahresabschluss und keine Steuerunterlage."],
  });
  return { name: `Monatsübersicht ${month}.pdf`, mime: MIME.pdf, content };
}

interface Stored { id: string; version: number; owner_id: string; name: string; description: string; kind: "table" | "monthly"; definition: unknown; shared: boolean }
export async function exportReport(c: Client, p: Principal, report: Pick<Stored, "name" | "kind" | "definition">, format: Format, today: string) {
  if (report.kind === "monthly") return monthlyPdf(c, p, addMonths(`${today.slice(0, 7)}-01`, -1).slice(0, 7), today);
  const { report: definition, issues } = parseCtlReport(report.definition);
  assertValid(issues);
  const sheet = sheetOf(report.name, await runReport(c, p, definition, today)), name = `${report.name.replace(/[\\/:*?"<>|]/g, "_")} ${today}.${format}`;
  if (format === "csv") return { name, mime: MIME.csv, content: toCsvFile(sheet) };
  if (format === "xlsx") return { name, mime: MIME.xlsx, content: toXlsxFile(sheet, new Date()) };
  const tenant = await loadTenant(c, p), [, ...notes] = sheet.notes;
  return { name, mime: MIME.pdf, content: await renderTables({ title: report.name, subtitle: notes.join(" · "), tenant: tenant.name, createdAt: new Date(), timeZone: tenant.time_zone, sections: [{ title: "Ergebnis", sheet, empty: "Keine Daten im Zeitraum." }], notes: ["Beträge netto in Euro."] }) };
}

/** Rechte einer internen Person, wie sie jetzt gelten; null, wenn der Zugang fehlt oder gesperrt ist */
async function principalOf(c: Client, tenantId: string, userId: string): Promise<Principal | null> {
  const m = (await c.query("SELECT m.id, coalesce(array_agg(DISTINCT x) FILTER (WHERE x IS NOT NULL), '{}') AS permissions FROM membership m LEFT JOIN membership_role mr ON mr.membership_id = m.id LEFT JOIN role r ON r.id = mr.role_id LEFT JOIN LATERAL unnest(r.permissions) x ON true WHERE m.user_id = $1 AND m.active AND m.partner_id IS NULL GROUP BY m.id", [userId])).rows[0];
  return m ? { tenantId, userId, membershipId: m.id, partnerId: null, permissions: new Set(m.permissions as string[]) } : null;
}
const needsOf = (r: Pick<Stored, "kind" | "definition">) => ["controlling.read", ...(r.kind === "monthly" ? [] : ctlReportNeeds(parseCtlReport(r.definition).report))];

/** Aufgabe "controlling.report": rechnet je Empfänger mit dessen aktuellen Rechten; die Mail enthält nur den Hinweis mit Link, nie die Zahlen. */
export async function runScheduledReport(c: Client, job: Job, { config }: JobContext) {
  const s = (await c.query("SELECT s.id, s.format, s.active, r.id AS report_id, r.name, r.kind, r.definition, r.owner_id, r.shared FROM ctl_report_schedule s JOIN ctl_report r ON r.id = s.report_id WHERE s.id = $1", [job.ref_id])).rows[0] as (Stored & { format: Format; active: boolean; report_id: string }) | undefined;
  if (!s?.active) return;
  const due = String(job.payload.day), event = NOTIFICATION_EVENTS.find((e) => e.key === "report_ready")!, settings = await loadSettings(c);
  if (!/^\d{4}-\d\d-\d\d$/.test(due)) throw new PermanentError("Ungültiger Termin");
  for (const { user_id: userId, email, name, language, company } of (await c.query(
    "SELECT x.user_id, u.email, u.display_name AS name, u.language, n.name AS company FROM ctl_report_recipient x JOIN app_user u ON u.id = x.user_id JOIN tenant n ON n.id = x.tenant_id WHERE x.schedule_id = $1 ORDER BY x.user_id", [s.id])).rows) {
    const person = await principalOf(c, job.tenant_id, userId);
    // Wer inzwischen kein Recht mehr hat oder den Bericht nicht sehen darf, erhält nichts
    if (!person || !(s.shared || s.owner_id === userId) || needsOf(s).some((x) => !person.permissions.has(x))) continue;
    const file = await exportReport(c, person, s, s.kind === "monthly" ? "pdf" : s.format, due);
    const { rows } = await c.query("INSERT INTO ctl_report_file (tenant_id, report_id, user_id, run_on, report_name, name, mime, content) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id", [job.tenant_id, s.report_id, userId, due, s.name, file.name, file.mime, file.content]);
    if (!rows[0]) continue;
    const wants = (await c.query("SELECT in_app, email FROM notification_preference WHERE event = 'report_ready' AND user_id = $1", [userId])).rows[0], key = `report:${s.report_id}:${due}`;
    if (wants?.in_app ?? event.app) await c.query("INSERT INTO notification (tenant_id, user_id, event, event_key, data) VALUES ($1,$2,'report_ready',$3,$4) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING", [job.tenant_id, userId, key, JSON.stringify({ title: s.name, fileId: rows[0].id, route: "controlling/reports" })]);
    if (settings && (wants?.email ?? event.email)) await queueMail(c, settings, config, {
      template: "staff_report", eventKey: key, recipient: { address: email, name, language }, values: { "company.name": company, "report.name": s.name, "report.date": dayDe(due), "report.url": new URL("/#/controlling/reports", config.publicUrl).href },
    });
  }
}

const COLUMNS = `r.id, 'W/"' || r.version || '"' AS etag, r.name, r.description, r.kind, r.definition, r.shared, r.owner_id = current_actor() AS mine, u.display_name AS owner, r.updated_at AS "updatedAt"`;
export function reportRoutes(app: FastifyInstance, db: Database) {
  const read = { permission: "controlling.read" }, tags = ["controlling"], definition = { type: "object", description: "Berichtsdefinition aus dem Feldkatalog" } as const;
  const parse = (input: unknown) => { const { report, issues } = parseCtlReport(input); assertValid(issues); return report; };
  const load = async (c: Client, id: string, own = false): Promise<Stored & { mine: boolean }> => {
    const r = (await c.query("SELECT *, owner_id = current_actor() AS mine FROM ctl_report WHERE id = $1", [id])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    if (own && !r.mine) throw new AppError(403, "FORBIDDEN");
    return r;
  };
  app.get("/api/v1/controlling/catalog", { config: read, schema: { tags, summary: "Feldkatalog des Berichtsgenerators für die angemeldete Person" } }, async (req) => {
    const p = internalPrincipal(req), people = p.permissions.has("controlling.people");
    return { dimensions: (Object.keys(DIMENSION) as CtlDimension[]).filter((d) => d !== "user" || people), metrics: CTL_METRICS.map((m) => ({ key: m.key, unit: m.unit, labour: !!ctlMetric(m.key)?.labour })), rates: p.permissions.has("controlling.rates") };
  });
  app.get("/api/v1/controlling/reports", { config: read, schema: { tags, summary: "Eigene und geteilte Berichte mit Zeitplan" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const rows = (await c.query(
        `SELECT ${COLUMNS}, (SELECT jsonb_build_object('frequency', s.frequency, 'day', s.day, 'format', s.format, 'active', s.active, 'recipients', (SELECT coalesce(jsonb_agg(x.user_id), '[]') FROM ctl_report_recipient x WHERE x.schedule_id = s.id)) FROM ctl_report_schedule s WHERE s.report_id = r.id) AS schedule
         FROM ctl_report r JOIN app_user u ON u.id = r.owner_id ORDER BY lower(r.name), r.id`)).rows as (Stored & { mine: boolean })[];
      // Geteilte Berichte, für die ein Recht fehlt, erscheinen nicht als kaputte Einträge
      return { value: rows.filter((r) => r.mine || needsOf(r).every((x) => p.permissions.has(x))), files: (await c.query(`SELECT id, report_name AS "reportName", name, run_on::text AS "runOn", created_at AS "createdAt" FROM ctl_report_file ORDER BY created_at DESC LIMIT 50`)).rows };
    });
  });
  app.get("/api/v1/controlling/recipients", { config: read, schema: { tags, summary: "Interne Personen mit dem Recht controlling.read" } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => ({
    value: (await c.query(`SELECT u.id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.active AND m.partner_id IS NULL AND EXISTS (SELECT 1 FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id AND 'controlling.read' = ANY(r.permissions)) ORDER BY lower(u.display_name)`)).rows,
  })));
  app.post("/api/v1/controlling/reports/run", { config: read, schema: { tags, summary: "Bericht rechnen, ohne ihn zu speichern", body: definition } }, async (req) => {
    const p = internalPrincipal(req), r = parse(req.body);
    return db.asPrincipal(p, async (c) => runReport(c, p, r, await todayOf(c, p)));
  });
  app.get("/api/v1/controlling/reports/export", {
    config: read, schema: { tags, summary: "Bericht als CSV, XLSX oder PDF", querystring: { type: "object", additionalProperties: false, required: ["definition", "format"], properties: { definition: { type: "string", maxLength: 6000 }, format: oneOf(["csv", "xlsx", "pdf"]), name: { type: "string", maxLength: 100 } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), q = req.query as { definition: string; format: Format; name?: string };
    let input: unknown;
    try { input = JSON.parse(q.definition); } catch { throw validationError([{ field: "definition", code: "INVALID_VALUE" }]); }
    const r = parse(input);
    return sendBlob(reply, await db.asPrincipal(p, async (c) => exportReport(c, p, { name: q.name?.trim() || "Bericht", kind: "table", definition: r }, q.format, await todayOf(c, p))));
  });
  app.get("/api/v1/controlling/monthly.pdf", {
    config: read, schema: { tags, summary: "Monatsübersicht als PDF", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month: { type: "string", pattern: "^20\\d\\d-(0[1-9]|1[0-2])$" } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), { month } = req.query as { month: string };
    return sendBlob(reply, await db.asPrincipal(p, async (c) => monthlyPdf(c, p, month, await todayOf(c, p))));
  });
  app.get("/api/v1/controlling/report-files/:id", { config: read, schema: { tags, summary: "Zugestellter Bericht; nur die empfangende Person", params: idParams } }, async (req, reply) => {
    const file = await db.asPrincipal(internalPrincipal(req), async (c) => (await c.query("SELECT name, mime, content FROM ctl_report_file WHERE id = $1 AND user_id = current_actor()", [idOf(req)])).rows[0]);
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendBlob(reply, file);
  });

  const body = { type: "object", additionalProperties: false, required: ["name", "kind"], properties: { name: { type: "string", minLength: 1, maxLength: 100 }, description: { type: "string", maxLength: 500 }, kind: oneOf(["table", "monthly"]), definition, shared: { type: "boolean" } } } as const;
  type Input = { name: string; description?: string; kind: "table" | "monthly"; definition?: unknown; shared?: boolean };
  const clean = (p: Principal, b: Input) => {
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    if (b.kind === "monthly") return "{}";
    const r = parse(b.definition);
    allow(p, r);
    return JSON.stringify(r);
  };
  app.post("/api/v1/controlling/reports", { config: read, schema: { tags, summary: "Bericht speichern", body } }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as Input, stored = clean(p, b);
    const id = await db.asPrincipal(p, async (c) => (await c.query("INSERT INTO ctl_report (tenant_id, owner_id, name, description, kind, definition, shared) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, p.userId, b.name.trim(), b.description?.trim() ?? "", b.kind, stored, b.shared ?? false])).rows[0].id);
    return reply.code(201).send({ id });
  });
  const others = async (c: Client, id: string) => (await c.query("SELECT 1 FROM ctl_report_recipient x JOIN ctl_report_schedule s ON s.id = x.schedule_id WHERE s.report_id = $1 AND x.user_id <> current_actor()", [id])).rowCount;
  app.put("/api/v1/controlling/reports/:id", { config: read, schema: { tags, summary: "Eigenen Bericht ändern", params: idParams, body } }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as Input, stored = clean(p, b);
    await db.asPrincipal(p, async (c) => {
      const r = await load(c, idOf(req), true);
      assertVersion(req.headers["if-match"], r.version);
      if (b.shared === false && await others(c, r.id)) throw new AppError(409, "CTL_SCHEDULE_SHARED");
      await c.query("UPDATE ctl_report SET name = $2, description = $3, kind = $4, definition = $5, shared = $6 WHERE id = $1", [r.id, b.name.trim(), b.description?.trim() ?? "", b.kind, stored, b.shared ?? r.shared]);
    });
    return reply.code(204).send();
  });
  app.delete("/api/v1/controlling/reports/:id", { config: read, schema: { tags, summary: "Eigenen Bericht samt Zeitplan löschen; zugestellte Dateien bleiben bis zum Ablauf", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(internalPrincipal(req), async (c) => { const r = await load(c, idOf(req), true); assertVersion(req.headers["if-match"], r.version); await c.query("DELETE FROM ctl_report WHERE id = $1", [r.id]); });
    return reply.code(204).send();
  });
  app.put("/api/v1/controlling/reports/:id/schedule", {
    config: read, schema: {
      tags, summary: "Zeitplan setzen; Empfänger sind interne Personen mit den nötigen Rechten", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["frequency", "day", "format", "active", "recipients"], properties: { frequency: oneOf(["weekly", "monthly"]), day: { type: "integer", minimum: 1, maximum: 31 }, format: oneOf(["csv", "xlsx", "pdf"]), active: { type: "boolean" }, recipients: { type: "array", minItems: 1, maxItems: 50, uniqueItems: true, items: uuid } } },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { frequency: "weekly" | "monthly"; day: number; format: Format; active: boolean; recipients: string[] };
    await db.asPrincipal(p, async (c) => {
      const r = await load(c, idOf(req), true);
      assertVersion(req.headers["if-match"], r.version);
      if (b.frequency === "weekly" && b.day > 7) throw validationError([{ field: "day", code: "INVALID_VALUE" }]);
      if (!r.shared && b.recipients.some((x) => x !== p.userId)) throw new AppError(409, "CTL_SCHEDULE_SHARED");
      for (const userId of b.recipients) { const person = await principalOf(c, p.tenantId, userId); if (!person || needsOf(r).some((x) => !person.permissions.has(x))) throw new AppError(422, "CTL_RECIPIENT"); }
      // Ein neuer Zeitplan gilt ab heute und holt keine alten Termine nach
      const s = (await c.query(`INSERT INTO ctl_report_schedule (tenant_id, report_id, frequency, day, format, active, active_from) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (tenant_id, report_id) DO UPDATE SET frequency = $3, day = $4, format = $5, active = $6, active_from = $7 RETURNING id`, [p.tenantId, r.id, b.frequency, b.day, r.kind === "monthly" ? "pdf" : b.format, b.active, await todayOf(c, p)])).rows[0].id;
      await c.query("DELETE FROM ctl_report_recipient WHERE schedule_id = $1 AND user_id <> ALL($2::uuid[])", [s, b.recipients]);
      await c.query("INSERT INTO ctl_report_recipient (tenant_id, schedule_id, user_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, s, b.recipients]);
      await c.query("UPDATE ctl_report SET updated_at = now() WHERE id = $1", [r.id]);
    });
    return reply.code(204).send();
  });
}
