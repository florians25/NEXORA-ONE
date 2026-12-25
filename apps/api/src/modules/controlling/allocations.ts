import { add, compare, CTL_ALLOC_BASES, ctlAllocate, isZero, subtract, sumOf, type CtlAllocBasis, type CtlAllocLine } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { internalPrincipal, todayOf, userName } from "../contracts/store.ts";
import { exactNumber, hash, oneOf, percent, string } from "../finance/base.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { loadCenters, MONTH, rangeOf, validIn, type Center } from "./centers.ts";
import type { Cell, Sheet } from "./export.ts";
import { factPeriods } from "./facts.ts";
import { EXPORT_FORMAT, sendSheet } from "./result.ts";

// Umlagen zwischen Kostenstellen und Betriebsabrechnungsbogen. Verteilt werden Gemeinkosten und interne Zeit; das Finanzjournal bleibt unberührt.

const ETAG = `'W/"' || version || '"' AS etag`;
export interface Cycle { id: string; name: string; position: number; senderId: string; percent: string; basis: CtlAllocBasis; statisticId: string | null; validFrom: string; validTo: string | null; active: boolean; note: string; receivers: { costCenterId: string; percent: string | null }[] }
const loadCycles = async (c: Client): Promise<(Cycle & { etag: string; statistic: string | null; used: boolean })[]> => (await c.query(
  `SELECT z.id, 'W/"' || z.version || '"' AS etag, z.name, z.position, z.sender_id AS "senderId", z.percent, z.basis, z.statistic_id AS "statisticId", s.name AS statistic, to_char(z.valid_from, 'YYYY-MM') AS "validFrom", to_char(z.valid_to, 'YYYY-MM') AS "validTo", z.active, z.note,
     EXISTS (SELECT 1 FROM ctl_alloc_line l WHERE l.cycle_id = z.id) AS used,
     (SELECT coalesce(jsonb_agg(jsonb_build_object('costCenterId', r.cost_center_id, 'percent', r.percent::text) ORDER BY k.code), '[]') FROM ctl_alloc_receiver r JOIN cost_center k ON k.id = r.cost_center_id WHERE r.cycle_id = z.id) AS receivers
   FROM ctl_alloc_cycle z LEFT JOIN ctl_statistic s ON s.id = z.statistic_id ORDER BY z.position, z.name`)).rows;

interface Primary { centerId: string | null; overhead: string; internal: string }
interface Line extends CtlAllocLine { name: string; position: number; basis: CtlAllocBasis }
/** Betriebsabrechnungsbogen: je Kostenstelle primäre Kosten, eine Spalte je Zyklus und Kosten nach Umlage */
function sheetOf(centers: Center[], primary: Primary[], lines: Line[]) {
  const steps = [...Map.groupBy(lines, (l) => l.cycle).values()].map((l) => ({ id: l[0]!.cycle, name: l[0]!.name, position: l[0]!.position, basis: l[0]!.basis, senderId: l[0]!.sender, amount: sumOf(l.map((x) => x.amount)) })).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const ids = new Set<string | null>([...primary.map((x) => x.centerId), ...lines.flatMap((l) => [l.sender, l.receiver])]);
  const row = (id: string | null, x: Pick<Center, "code" | "name" | "kind"> | null) => {
    const own = primary.find((r) => r.centerId === id), overhead = own?.overhead ?? "0.00", internal = own?.internal ?? "0.00", sum = add(overhead, internal);
    const cells = steps.map((s) => subtract(sumOf(lines.filter((l) => l.cycle === s.id && l.receiver === id).map((l) => l.amount)), s.senderId === id ? s.amount : "0.00"));
    return { id, code: x?.code ?? "", name: x?.name ?? "", kind: x?.kind ?? null, overhead, internal, primary: sum, steps: cells, allocated: sumOf(cells), after: add(sum, ...cells) };
  };
  const rows = [...centers.filter((x) => ids.has(x.id)).map((x) => row(x.id, x)), ...(ids.has(null) ? [row(null, null)] : [])], total = (key: "overhead" | "internal" | "primary" | "allocated" | "after") => sumOf(rows.map((r) => r[key]));
  return { steps, rows, total: { overhead: total("overhead"), internal: total("internal"), primary: total("primary"), steps: steps.map((_, i) => sumOf(rows.map((r) => r.steps[i]!))), allocated: total("allocated"), after: total("after") } };
}
export type Sheeted = ReturnType<typeof sheetOf>;

async function primaryOf(c: Client, month: string) {
  const [x] = await factPeriods(c, { basis: "service", filters: {} }, [rangeOf(month)], "cost_center");
  const rows = [...x!.groups].map(([centerId, f]): Primary => ({ centerId, overhead: f.overhead!, internal: f.labour_internal! })).filter((r) => !isZero(r.overhead) || !isZero(r.internal)).sort((a, b) => (a.centerId ?? "").localeCompare(b.centerId ?? ""));
  return { rows, groups: x!.groups, issues: x!.issues };
}
export interface Problem { key: "center" | "basis" | "unrated" | "uncosted"; cycle: string; center: string; blocking: boolean }
/** Rechnet die Umlage eines Monats aus den heutigen Kosten und Zyklen, ohne etwas zu speichern. */
async function preview(c: Client, month: string) {
  const range = rangeOf(month), centers = await loadCenters(c), costs = await primaryOf(c, month), problems: Problem[] = [];
  const cycles = (await loadCycles(c)).filter((x) => x.active && x.validFrom <= month && (!x.validTo || x.validTo >= month));
  const values = new Map((await c.query(`SELECT DISTINCT ON (statistic_id, cost_center_id) statistic_id || '/' || cost_center_id AS key, value::text AS value FROM ctl_statistic_value WHERE valid_from <= $1 ORDER BY statistic_id, cost_center_id, valid_from DESC`, [range.from])).rows.map((r) => [r.key as string, r.value as string]));
  const weight = (x: Cycle, r: Cycle["receivers"][number]) => {
    const f = costs.groups.get(r.costCenterId);
    switch (x.basis) {
      case "percent": return r.percent!;
      case "revenue": return f?.revenue ?? "0";
      // Kunden- und interne Zeit in Minuten
      case "hours": return add(f?.hours ?? "0", f?.hours_internal ?? "0");
      case "statistic": return values.get(`${x.statisticId}/${r.costCenterId}`) ?? "0";
    }
  };
  for (const x of cycles) for (const id of [x.senderId, ...x.receivers.map((r) => r.costCenterId)]) {
    const center = centers.find((z) => z.id === id)!;
    if (!validIn(center, range)) problems.push({ key: "center", cycle: x.name, center: `${center.code} ${center.name}`, blocking: true });
  }
  const done = ctlAllocate(new Map(costs.rows.map((r) => [r.centerId, add(r.overhead, r.internal)])), cycles.map((x) => ({ id: x.id, sender: x.senderId, percent: x.percent, receivers: x.receivers.map((r) => ({ center: r.costCenterId, weight: weight(x, r) })) })));
  const byId = new Map(cycles.map((x) => [x.id, x])), lines = done.lines.map((l): Line => { const x = byId.get(l.cycle)!; return { ...l, name: x.name, position: x.position, basis: x.basis }; });
  for (const id of done.empty) problems.push({ key: "basis", cycle: byId.get(id)!.name, center: "", blocking: false });
  for (const key of ["unrated", "uncosted"] as const) if (costs.issues[key]) problems.push({ key, cycle: "", center: String(costs.issues[key]), blocking: false });
  return { primary: costs.rows, lines, problems, cycles: cycles.length, sheet: sheetOf(centers, costs.rows, lines), fingerprint: hash(JSON.stringify([month, costs.rows, lines])) };
}

const RUN = `id, ${ETAG}, version, to_char(month, 'YYYY-MM') AS month, revision, status, note, created_by_name AS "createdBy", created_at AS "createdAt", reversed_by_name AS "reversedBy", reversed_at AS "reversedAt", reverse_reason AS "reverseReason"`;
interface Run { id: string; etag: string; version: number; month: string; revision: number; status: "posted" | "reversed"; note: string }
async function stored(c: Client, run: Run) {
  const primary = (await c.query(`SELECT cost_center_id AS "centerId", overhead, labour_internal AS internal FROM ctl_alloc_primary WHERE run_id = $1`, [run.id])).rows as Primary[];
  const lines = (await c.query(`SELECT cycle_id AS cycle, cycle_name AS name, position, basis, sender_id AS sender, receiver_id AS receiver, weight::text AS weight, amount FROM ctl_alloc_line WHERE run_id = $1`, [run.id])).rows as Line[];
  return { primary, lines, sheet: sheetOf(await loadCenters(c), primary, lines) };
}
const linesView = (lines: Line[], centers: Center[]) => { const name = new Map(centers.map((x) => [x.id, `${x.code} ${x.name}`])); return [...lines].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name) || (name.get(a.receiver) ?? "").localeCompare(name.get(b.receiver) ?? "")).map((l) => ({ cycle: l.name, basis: l.basis, sender: name.get(l.sender)!, receiver: name.get(l.receiver)!, weight: l.weight, amount: l.amount })); };

async function month(c: Client, p: Principal, value: string) {
  const ended = rangeOf(value).to < await todayOf(c, p), run = (await c.query(`SELECT ${RUN} FROM ctl_alloc_run WHERE month = $1 AND status = 'posted'`, [`${value}-01`])).rows[0] as Run | undefined, centers = await loadCenters(c), now = await preview(c, value);
  if (!run) return { month: value, ended, run: null, drift: null, problems: now.problems, cycles: now.cycles, sheet: now.sheet, lines: linesView(now.lines, centers), fingerprint: now.fingerprint };
  const saved = await stored(c, run), before = new Map(saved.primary.map((x) => [x.centerId, add(x.overhead, x.internal)])), after = new Map(now.primary.map((x) => [x.centerId, add(x.overhead, x.internal)]));
  // Nachträglich gebuchte oder stornierte Belege ändern den Lauf nicht, sie werden als Differenz sichtbar
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => compare(before.get(k) ?? "0", after.get(k) ?? "0") !== 0);
  return { month: value, ended, run, drift: { centers: changed.length, amount: subtract(now.sheet.total.primary, saved.sheet.total.primary) }, problems: [], cycles: now.cycles, sheet: saved.sheet, lines: linesView(saved.lines, centers), fingerprint: null };
}

/** Schreibt die Umlage eines abgeschlossenen Monats fest. Mit Prüfsumme nur, wenn sich seit der Vorschau nichts geändert hat. */
export async function postRun(c: Client, p: Principal, value: string, fingerprint: string | null, note = ""): Promise<string> {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('ctl_alloc:' || $1::text || $2::text, 0))", [p.tenantId, value]);
  if (rangeOf(value).to >= await todayOf(c, p)) throw new AppError(409, "CTL_ALLOC_MONTH");
  if ((await c.query("SELECT 1 FROM ctl_alloc_run WHERE month = $1 AND status = 'posted'", [`${value}-01`])).rowCount) throw new AppError(409, "CTL_ALLOC_POSTED");
  const x = await preview(c, value);
  if (x.problems.some((q) => q.blocking)) throw new AppError(409, "CTL_ALLOC_CENTER");
  if (!x.lines.length) throw new AppError(409, "CTL_ALLOC_EMPTY");
  if (fingerprint !== null && x.fingerprint !== fingerprint) throw new AppError(409, "CTL_ALLOC_CHANGED");
  const run = (await c.query("INSERT INTO ctl_alloc_run (tenant_id, month, revision, note) SELECT $1, $2, coalesce(max(revision), 0) + 1, $3 FROM ctl_alloc_run WHERE month = $2 RETURNING id", [p.tenantId, `${value}-01`, note.trim()])).rows[0].id as string;
  await c.query(`INSERT INTO ctl_alloc_primary (tenant_id, run_id, cost_center_id, overhead, labour_internal) SELECT $1, $2, x."centerId", x.overhead, x.internal FROM jsonb_to_recordset($3::jsonb) x("centerId" uuid, overhead numeric, internal numeric)`, [p.tenantId, run, JSON.stringify(x.primary)]);
  await c.query(`INSERT INTO ctl_alloc_line (tenant_id, run_id, cycle_id, cycle_name, position, basis, sender_id, receiver_id, weight, amount)
    SELECT $1, $2, x.cycle, x.name, x.position, x.basis, x.sender, x.receiver, x.weight, x.amount FROM jsonb_to_recordset($3::jsonb) x(cycle uuid, name text, position int, basis text, sender uuid, receiver uuid, weight numeric, amount numeric)`, [p.tenantId, run, JSON.stringify(x.lines)]);
  return run;
}

function exportSheet(x: { month: string; run: Run | null; sheet: Sheeted }): Sheet {
  const money = (number: string): Cell => ({ number, scale: 2 }), title = x.run ? `Lauf ${x.run.revision}${x.run.status === "reversed" ? " (storniert)" : ""}` : "Vorschau, nicht festgeschrieben";
  const cells = (r: Sheeted["total"]) => [money(r.overhead), money(r.internal), money(r.primary), ...r.steps.map(money), money(r.after)];
  return {
    name: `BAB ${x.month}`, notes: [`Betriebsabrechnungsbogen ${x.month.slice(5)}/${x.month.slice(0, 4)}`, title, "Interne Verrechnung, keine Buchung im Journal. Beträge netto in Euro."],
    header: ["Kostenstelle", "Bezeichnung", "Gemeinkosten", "Interne Zeit", "Primäre Kosten", ...x.sheet.steps.map((s) => s.name), "Kosten nach Umlage"],
    rows: [...x.sheet.rows.map((r) => [{ text: r.code }, { text: r.id ? r.name : "Ohne Kostenstelle" }, ...cells(r)]), [{ text: "Summe" }, { text: "" }, ...cells(x.sheet.total)]],
  };
}

type CycleInput = Omit<Cycle, "id">;
export async function saveCycle(c: Client, p: Principal, b: CycleInput, id: string | null): Promise<string> {
  const own = new Set(b.receivers.map((r) => r.costCenterId)), known = new Set((await loadCenters(c)).map((x) => x.id)), issues = [
    ...(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" }]), ...(known.has(b.senderId) ? [] : [{ field: "senderId", code: "INVALID_VALUE" }]), ...(compare(b.percent, "0") > 0 && compare(b.percent, "100") <= 0 ? [] : [{ field: "percent", code: "INVALID_VALUE" }]),
    ...(own.size && own.size === b.receivers.length && !own.has(b.senderId) && [...own].every((x) => known.has(x)) ? [] : [{ field: "receivers", code: "INVALID_VALUE" }]), ...((b.basis === "statistic") === !!b.statisticId ? [] : [{ field: "statisticId", code: "REQUIRED" }]),
    ...(b.validTo && b.validTo < b.validFrom ? [{ field: "validTo", code: "INVALID_VALUE" }] : []),
  ];
  // Feste Prozente müssen den ganzen Betrag verteilen
  if (b.basis === "percent" && (b.receivers.some((r) => !r.percent || compare(r.percent, "0") <= 0) || compare(sumOf(b.receivers.map((r) => r.percent ?? "0")), "100") !== 0)) issues.push({ field: "receivers", code: "CTL_ALLOC_PERCENT" });
  if (issues.length) throw validationError(issues);
  const values = [b.name.trim(), b.position, b.senderId, b.percent, b.basis, b.statisticId, `${b.validFrom}-01`, b.validTo && `${b.validTo}-01`, b.active, b.note.trim()];
  const row = id ? (await c.query("UPDATE ctl_alloc_cycle SET name = $2, position = $3, sender_id = $4, percent = $5, basis = $6, statistic_id = $7, valid_from = $8, valid_to = $9, active = $10, note = $11 WHERE id = $1 RETURNING id", [id, ...values])).rows[0]
    : (await c.query("INSERT INTO ctl_alloc_cycle (tenant_id, name, position, sender_id, percent, basis, statistic_id, valid_from, valid_to, active, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id", [p.tenantId, ...values])).rows[0];
  if (id) await c.query("DELETE FROM ctl_alloc_receiver WHERE cycle_id = $1", [id]);
  await c.query(`INSERT INTO ctl_alloc_receiver (tenant_id, cycle_id, cost_center_id, percent) SELECT $1, $2, x."costCenterId", x.percent FROM jsonb_to_recordset($3::jsonb) x("costCenterId" uuid, percent numeric)`,
    [p.tenantId, row.id, JSON.stringify(b.receivers.map((r) => ({ ...r, percent: b.basis === "percent" ? r.percent : null })))]);
  return row.id;
}
interface StatisticInput { name: string; unit: string; values: { costCenterId: string; validFrom: string; value: string }[] }
export async function saveStatistic(c: Client, p: Principal, b: StatisticInput, id: string | null): Promise<string> {
  const known = new Set((await loadCenters(c)).map((x) => x.id)), issues = [...(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" }]),
    ...(new Set(b.values.map((v) => `${v.costCenterId}/${v.validFrom}`)).size === b.values.length && b.values.every((v) => known.has(v.costCenterId) && compare(v.value, "0") >= 0) ? [] : [{ field: "values", code: "INVALID_VALUE" }])];
  if (issues.length) throw validationError(issues);
  const row = id ? (await c.query("UPDATE ctl_statistic SET name = $2, unit = $3 WHERE id = $1 RETURNING id", [id, b.name.trim(), b.unit.trim()])).rows[0] : (await c.query("INSERT INTO ctl_statistic (tenant_id, name, unit) VALUES ($1,$2,$3) RETURNING id", [p.tenantId, b.name.trim(), b.unit.trim()])).rows[0];
  if (id) await c.query("DELETE FROM ctl_statistic_value WHERE statistic_id = $1", [id]);
  await c.query(`INSERT INTO ctl_statistic_value (tenant_id, statistic_id, cost_center_id, valid_from, value) SELECT $1, $2, x."costCenterId", (x."validFrom" || '-01')::date, x.value FROM jsonb_to_recordset($3::jsonb) x("costCenterId" uuid, "validFrom" text, value numeric)`, [p.tenantId, row.id, JSON.stringify(b.values)]);
  return row.id;
}

export function allocationRoutes(app: FastifyInstance, db: Database) {
  const read = { permission: "controlling.read" }, write = { permission: "controlling.write" }, tags = ["controlling"], U = "/api/v1/controlling/allocations", nullable = <T extends object>(x: T) => ({ ...x, type: ["string", "null"] });
  const object = (properties: object, ...required: string[]) => ({ type: "object", additionalProperties: false, required, properties });
  const lock = async (c: Client, table: "ctl_alloc_cycle" | "ctl_statistic", id: string, ifMatch: string | undefined) => {
    const row = (await c.query(`SELECT version FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
  };
  const month4 = { querystring: object({ month: MONTH }, "month") };
  app.get(U, { config: read, schema: { tags, summary: "Betriebsabrechnungsbogen eines Monats: festgeschriebener Lauf oder Vorschau", ...month4 } }, async (req) => { const p = internalPrincipal(req); return db.asPrincipal(p, (c) => month(c, p, (req.query as { month: string }).month)); });
  app.get(`${U}/export`, { config: read, schema: { tags, summary: "Betriebsabrechnungsbogen als CSV oder XLSX", querystring: object({ month: MONTH, format: EXPORT_FORMAT }, "month", "format") } }, async (req, reply) => {
    const p = internalPrincipal(req), q = req.query as { month: string; format: "csv" | "xlsx" };
    return sendSheet(reply, exportSheet(await db.asPrincipal(p, (c) => month(c, p, q.month))), q.format, `Betriebsabrechnungsbogen ${q.month}`);
  });
  app.get(`${U}/runs`, { config: read, schema: { tags, summary: "Umlageläufe, neueste zuerst, einschließlich stornierter" } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => ({
    value: (await c.query(`SELECT ${RUN}, (SELECT coalesce(sum(l.amount), 0)::numeric(14,2) FROM ctl_alloc_line l WHERE l.run_id = ctl_alloc_run.id) AS amount FROM ctl_alloc_run ORDER BY month DESC, revision DESC LIMIT 200`)).rows,
  })));
  app.get(`${U}/runs/:id`, { config: read, schema: { tags, summary: "Ein Lauf mit seinem Betriebsabrechnungsbogen, auch storniert", params: idParams } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => {
    const run = (await c.query(`SELECT ${RUN} FROM ctl_alloc_run WHERE id = $1`, [idOf(req)])).rows[0] as Run | undefined;
    if (!run) throw new AppError(404, "NOT_FOUND");
    const x = await stored(c, run);
    return { month: run.month, run, sheet: x.sheet, lines: linesView(x.lines, await loadCenters(c)) };
  }));
  app.post(`${U}/runs`, { config: write, schema: { tags, summary: "Umlage eines abgeschlossenen Monats festschreiben, genau wie in der Vorschau gezeigt", body: object({ month: MONTH, fingerprint: { type: "string", pattern: "^[0-9a-f]{64}$" }, note: string(500) }, "month", "fingerprint") } }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { month: string; fingerprint: string; note?: string };
    const id = await db.asPrincipal(p, (c) => postRun(c, p, b.month, b.fingerprint, b.note));
    return reply.code(201).send({ id });
  });
  app.post(`${U}/runs/:id/reverse`, { config: write, schema: { tags, summary: "Lauf stornieren; er bleibt mit Grund erhalten, der Monat kann neu umgelegt werden", params: idParams, body: object({ reason: { type: "string", minLength: 1, maxLength: 500 } }, "reason") } }, async (req, reply) => {
    const p = internalPrincipal(req), reason = (req.body as { reason: string }).reason.trim();
    if (!reason) throw validationError([{ field: "reason", code: "REQUIRED" }]);
    await db.asPrincipal(p, async (c) => {
      const run = (await c.query("SELECT version, status FROM ctl_alloc_run WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0] as Run | undefined;
      if (!run) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], run.version);
      if (run.status !== "posted") throw new AppError(409, "CTL_ALLOC_FINAL");
      await c.query("UPDATE ctl_alloc_run SET status = 'reversed', reversed_at = now(), reversed_by_name = $2, reverse_reason = $3 WHERE id = $1", [idOf(req), await userName(c, p), reason]);
    });
    return reply.code(204).send();
  });

  // ── Zyklen ──
  const cycleBody = object({
    name: string(100), position: { type: "integer", minimum: 1, maximum: 999 }, senderId: uuid, percent, basis: oneOf(CTL_ALLOC_BASES), statisticId: nullable(uuid), validFrom: MONTH, validTo: nullable(MONTH), active: { type: "boolean" }, note: string(500),
    receivers: { type: "array", minItems: 1, maxItems: 100, items: object({ costCenterId: uuid, percent: nullable(percent) }, "costCenterId", "percent") },
  }, "name", "position", "senderId", "percent", "basis", "statisticId", "validFrom", "validTo", "active", "note", "receivers");
  app.get(`${U}/cycles`, { config: read, schema: { tags, summary: "Umlagezyklen in Rechenreihenfolge und statistische Kennzahlen" } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => ({
    value: await loadCycles(c), centers: await loadCenters(c),
    statistics: (await c.query(`SELECT s.id, 'W/"' || s.version || '"' AS etag, s.name, s.unit, EXISTS (SELECT 1 FROM ctl_alloc_cycle z WHERE z.statistic_id = s.id) AS used,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('costCenterId', v.cost_center_id, 'validFrom', to_char(v.valid_from, 'YYYY-MM'), 'value', trim_scale(v.value)::text) ORDER BY k.code, v.valid_from), '[]') FROM ctl_statistic_value v JOIN cost_center k ON k.id = v.cost_center_id WHERE v.statistic_id = s.id) AS values FROM ctl_statistic s ORDER BY s.name`)).rows,
  })));
  app.post(`${U}/cycles`, { config: write, schema: { tags, summary: "Umlagezyklus anlegen", body: cycleBody } }, async (req, reply) => { const p = internalPrincipal(req); return reply.code(201).send({ id: await db.asPrincipal(p, (c) => saveCycle(c, p, req.body as CycleInput, null)) }); });
  app.put(`${U}/cycles/:id`, { config: write, schema: { tags, summary: "Umlagezyklus ändern; festgeschriebene Läufe bleiben unberührt", params: idParams, body: cycleBody } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => { await lock(c, "ctl_alloc_cycle", idOf(req), req.headers["if-match"]); await saveCycle(c, p, req.body as CycleInput, idOf(req)); });
    return reply.code(204).send();
  });
  app.delete(`${U}/cycles/:id`, { config: write, schema: { tags, summary: "Umlagezyklus löschen, solange kein Lauf ihn verwendet hat", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      await lock(c, "ctl_alloc_cycle", idOf(req), req.headers["if-match"]);
      if ((await c.query("SELECT 1 FROM ctl_alloc_line WHERE cycle_id = $1 LIMIT 1", [idOf(req)])).rowCount) throw new AppError(409, "CTL_ALLOC_USED");
      await c.query("DELETE FROM ctl_alloc_cycle WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });

  // ── Statistische Kennzahlen ──
  const statisticBody = object({ name: string(100), unit: string(20), values: { type: "array", maxItems: 2000, items: object({ costCenterId: uuid, validFrom: MONTH, value: exactNumber(3) }, "costCenterId", "validFrom", "value") } }, "name", "unit", "values");
  app.post("/api/v1/controlling/statistics", { config: write, schema: { tags, summary: "Statistische Kennzahl je Kostenstelle anlegen", body: statisticBody } }, async (req, reply) => { const p = internalPrincipal(req); return reply.code(201).send({ id: await db.asPrincipal(p, (c) => saveStatistic(c, p, req.body as StatisticInput, null)) }); });
  app.put("/api/v1/controlling/statistics/:id", { config: write, schema: { tags, summary: "Statistische Kennzahl samt Werten ersetzen", params: idParams, body: statisticBody } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => { await lock(c, "ctl_statistic", idOf(req), req.headers["if-match"]); await saveStatistic(c, p, req.body as StatisticInput, idOf(req)); });
    return reply.code(204).send();
  });
  app.delete("/api/v1/controlling/statistics/:id", { config: write, schema: { tags, summary: "Statistische Kennzahl löschen, solange kein Zyklus sie verwendet", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      await lock(c, "ctl_statistic", idOf(req), req.headers["if-match"]);
      if ((await c.query("SELECT 1 FROM ctl_alloc_cycle WHERE statistic_id = $1 LIMIT 1", [idOf(req)])).rowCount) throw new AppError(409, "CTL_ALLOC_USED");
      await c.query("DELETE FROM ctl_statistic WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
}
