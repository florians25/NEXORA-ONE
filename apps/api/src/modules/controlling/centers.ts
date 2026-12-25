import { addMonths, ctlCells, ctlFigures, ctlResult, ctlResultSum, monthEnd, monthsOf, subtract, type CtlFigures, type CtlRange, type CtlResult } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { internalPrincipal } from "../contracts/store.ts";
import { oneOf, string } from "../finance/base.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { factPeriods } from "./facts.ts";
import { planResults } from "./plans.ts";
import { costsOf, postedAllocations } from "./result.ts";

export const MONTH = { type: "string", pattern: "^20\\d\\d-(0[1-9]|1[0-2])$" } as const;
export const rangeOf = (month: string): CtlRange => ({ from: `${month}-01`, to: monthEnd(`${month}-01`) });

export interface Center {
  id: string; etag: string; version: number; code: string; name: string; active: boolean; kind: "main" | "auxiliary"; parentId: string | null; responsibleId: string | null; responsible: string | null; validFrom: string | null; validTo: string | null; note: string; level: number;
}
/** Alle Kostenstellen in Reihenfolge der Hierarchie: Unterstellen stehen unmittelbar unter ihrer übergeordneten */
export async function loadCenters(c: Client): Promise<Center[]> {
  const rows = (await c.query(
    `SELECT z.id, 'W/"' || z.version || '"' AS etag, z.version, z.code, z.name, z.active, z.kind, z.parent_id AS "parentId", z.responsible_id AS "responsibleId", u.display_name AS responsible, z.valid_from::text AS "validFrom", z.valid_to::text AS "validTo", z.note
     FROM cost_center z LEFT JOIN app_user u ON u.id = z.responsible_id ORDER BY z.code`)).rows as Omit<Center, "level">[];
  const out: Center[] = [], add = (parentId: string | null, level: number) => { for (const r of rows.filter((x) => x.parentId === parentId)) { out.push({ ...r, level }); add(r.id, level + 1); } };
  add(null, 0);
  return out;
}
/** Eine Kostenstelle gilt im ganzen Monat, wenn sie aktiv ist und ihre Gültigkeit ihn überdeckt */
export const validIn = (x: Pick<Center, "active" | "validFrom" | "validTo">, r: CtlRange) => x.active && (!x.validFrom || x.validFrom <= r.from) && (!x.validTo || x.validTo >= r.to);
const family = (all: Center[], id: string): string[] => { const at = all.findIndex((x) => x.id === id), own = all[at]!, end = all.findIndex((x, i) => i > at && x.level <= own.level); return all.slice(at, end < 0 ? undefined : end).map((x) => x.id); };

const ZERO = ctlResult(ctlFigures([], "service"));
const pick = (map: ReadonlyMap<string | null, CtlFigures>, posted: ReadonlyMap<string | null, string>, ids: (string | null)[]): CtlResult => ctlResultSum([ZERO, ...ids.map((id) => ctlResult(map.get(id) ?? ctlFigures([], "service"), posted.get(id)))]);
const planOf = (map: ReadonlyMap<string | null, CtlResult> | null, ids: (string | null)[]) => map && ctlResultSum([ZERO, ...ids.map((id) => map.get(id) ?? ZERO)]);

async function list(c: Client, month: string) {
  const centers = await loadCenters(c), range = rangeOf(month), [now] = await factPeriods(c, { basis: "service", filters: {} }, [range], "cost_center"), plan = await planResults(c, range, "cost_center"), posted = await postedAllocations(c, [month]);
  const row = (ids: (string | null)[]) => {
    const actual = pick(now!.groups, posted, ids), planned = planOf(plan, ids), costs = costsOf(actual);
    return { revenue: actual.revenue, costs, allocation: actual.allocation, result: actual.result, planCosts: planned && costsOf(planned), difference: planned && subtract(costs, costsOf(planned)) };
  };
  return {
    month, hasPlan: !!plan, allocated: posted.size > 0,
    value: centers.map((x) => ({ ...x, valid: validIn(x, range), own: row([x.id]), total: row(family(centers, x.id)), children: family(centers, x.id).length - 1 })),
    unassigned: row([null]), sum: row([...centers.map((x) => x.id), null]),
  };
}

async function sheet(c: Client, id: string, month: string, children: boolean) {
  const centers = await loadCenters(c), center = centers.find((x) => x.id === id);
  if (!center) throw new AppError(404, "NOT_FOUND");
  const ids = children ? family(centers, id) : [id], range = rangeOf(month), year: CtlRange = { from: `${month.slice(0, 4)}-01-01`, to: range.to };
  const months = monthsOf({ from: addMonths(range.from, -11), to: range.to }), previous = rangeOf(months.at(-2)!), lastYear: CtlRange = { from: addMonths(year.from, -12), to: monthEnd(addMonths(range.from, -12)) };
  const [ytd, before, ...trend] = await factPeriods(c, { basis: "service", filters: {} }, [year, lastYear, ...months.map(rangeOf)], "cost_center");
  const posted: Map<string | null, string>[] = [];
  for (const r of [year, lastYear, previous, range]) posted.push(await postedAllocations(c, monthsOf(r)));
  const monthPlan = planOf(await planResults(c, range, "cost_center"), ids), yearPlan = planOf(await planResults(c, year, "cost_center"), ids);
  const lines = (await c.query(
    `SELECT l.id, l.cycle_name AS cycle, l.basis, l.sender_id AS "senderId", s.code || ' ' || s.name AS sender, l.receiver_id AS "receiverId", e.code || ' ' || e.name AS receiver, l.amount FROM ctl_alloc_line l JOIN ctl_alloc_run r ON r.id = l.run_id
       JOIN cost_center s ON s.id = l.sender_id JOIN cost_center e ON e.id = l.receiver_id WHERE r.status = 'posted' AND r.month = $1 AND (l.sender_id = ANY($2::uuid[]) OR l.receiver_id = ANY($2::uuid[])) ORDER BY l.position, l.cycle_name, e.code`, [range.from, ids])).rows;
  // Buchungen außerhalb der Gültigkeit werden nicht verhindert, aber gezeigt
  const outside = center.validFrom || center.validTo ? (await c.query("SELECT count(*)::int AS n FROM ctl_fact WHERE cost_center_id = $1 AND (day < $2::date OR day > $3::date)", [id, center.validFrom ?? "0001-01-01", center.validTo ?? "9999-12-31"])).rows[0].n as number : 0;
  return {
    center, month, children, count: ids.length - 1, parent: centers.find((x) => x.id === center.parentId) ?? null, below: centers.filter((x) => x.parentId === id).map((x) => ({ id: x.id, code: x.code, name: x.name, kind: x.kind, active: x.active })),
    range, year, monthCells: ctlCells(pick(trend.at(-1)!.groups, posted[3]!, ids), pick(trend.at(-2)!.groups, posted[2]!, ids), monthPlan), yearCells: ctlCells(pick(ytd!.groups, posted[0]!, ids), pick(before!.groups, posted[1]!, ids), yearPlan),
    trend: months.map((m, i) => { const r = pick(trend[i]!.groups, new Map(), ids); return { month: m, revenue: r.revenue, costs: costsOf(r) }; }), allocations: lines, outside, valid: validIn(center, range),
    statistics: (await c.query(`SELECT DISTINCT ON (s.id) s.id, s.name, s.unit, v.value::float8::text AS value, v.valid_from::text AS "validFrom" FROM ctl_statistic_value v JOIN ctl_statistic s ON s.id = v.statistic_id WHERE v.cost_center_id = $1 AND v.valid_from <= $2 ORDER BY s.id, v.valid_from DESC`, [id, range.from])).rows,
  };
}

interface Input { code: string; name: string; kind: Center["kind"]; parentId: string | null; responsibleId: string | null; validFrom: string | null; validTo: string | null; active: boolean; note: string }
async function check(c: Client, b: Input, before: Center | null) {
  const issues = [
    ...(/^[A-Za-z0-9._-]{1,20}$/.test(b.code) ? [] : [{ field: "code", code: "INVALID_VALUE" }]), ...(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" }]), ...(b.validFrom && b.validTo && b.validTo < b.validFrom ? [{ field: "validTo", code: "INVALID_VALUE" }] : []),
    ...(b.parentId && !(await c.query("SELECT 1 FROM cost_center WHERE id = $1", [b.parentId])).rowCount ? [{ field: "parentId", code: "INVALID_VALUE" }] : []),
    // Neu zuweisen lässt sich nur eine aktive interne Person; eine bestehende Zuordnung bleibt nach dem Austritt erhalten
    ...(b.responsibleId && b.responsibleId !== before?.responsibleId && !(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", [b.responsibleId])).rowCount ? [{ field: "responsibleId", code: "INVALID_VALUE" }] : []),
  ];
  if (issues.length) throw validationError(issues);
  return [b.code, b.name.trim(), b.kind, b.parentId, b.responsibleId, b.validFrom, b.validTo, b.active, b.note.trim()];
}

export function centerRoutes(app: FastifyInstance, db: Database) {
  const read = { permission: "controlling.read" }, write = { permission: "controlling.write" }, tags = ["controlling"], none = <T extends object>(x: T) => ({ ...x, type: ["string", "null"] });
  const body = {
    type: "object", additionalProperties: false, required: ["code", "name", "kind", "parentId", "responsibleId", "validFrom", "validTo", "active", "note"],
    properties: { code: string(20), name: string(100), kind: oneOf(["main", "auxiliary"]), parentId: none(uuid), responsibleId: none(uuid), validFrom: none(day), validTo: none(day), active: { type: "boolean" }, note: string(500) },
  };
  app.get("/api/v1/controlling/cost-centers", { config: read, schema: { tags, summary: "Kostenstellen in ihrer Hierarchie mit Kosten, Umlage und Plan des Monats", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month: MONTH } } } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      ...(await list(c, (req.query as { month: string }).month)),
      people: p.permissions.has("controlling.write") ? (await c.query("SELECT u.id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND m.active ORDER BY lower(u.display_name)")).rows : [],
    }));
  });
  app.get("/api/v1/controlling/cost-centers/:id", {
    config: read, schema: { tags, summary: "Kostenstellenblatt: Ist, Plan und Abweichung für Monat und Jahr", params: idParams, querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month: MONTH, children: oneOf(["true", "false"]) } } },
  }, async (req) => { const q = req.query as { month: string; children?: string }; return db.asPrincipal(internalPrincipal(req), (c) => sheet(c, idOf(req), q.month, q.children === "true")); });
  app.post("/api/v1/controlling/cost-centers", { config: write, schema: { tags, summary: "Kostenstelle anlegen", body } }, async (req, reply) => {
    const p = internalPrincipal(req);
    const id = await db.asPrincipal(p, async (c) => (await c.query("INSERT INTO cost_center (tenant_id, code, name, kind, parent_id, responsible_id, valid_from, valid_to, active, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [p.tenantId, ...await check(c, req.body as Input, null)])).rows[0].id);
    return reply.code(201).send({ id });
  });
  app.put("/api/v1/controlling/cost-centers/:id", { config: write, schema: { tags, summary: "Kostenstelle ändern; ein Kreis in der Hierarchie wird abgelehnt", params: idParams, body } }, async (req, reply) => {
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      const before = (await c.query(`SELECT version, responsible_id AS "responsibleId" FROM cost_center WHERE id = $1 FOR UPDATE`, [idOf(req)])).rows[0] as Center | undefined;
      if (!before) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], before.version);
      await c.query("UPDATE cost_center SET code = $2, name = $3, kind = $4, parent_id = $5, responsible_id = $6, valid_from = $7, valid_to = $8, active = $9, note = $10 WHERE id = $1", [idOf(req), ...await check(c, req.body as Input, before)]);
    });
    return reply.code(204).send();
  });
}
