import { compare, CTL_PLAN_METRICS, ctlResult, monthEnd, monthsOf, subtract, sumOf, type CtlPlanMetric, type CtlRange, type CtlResult } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { internalPrincipal, userName } from "../contracts/store.ts";
import { id, defaults, prop, stamps, text } from "../fields.ts";
import { money, oneOf, percent } from "../finance/base.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { netAllocations, planAllocations } from "./cycles.ts";

const ETAG = `'W/"' || version || '"' AS etag`;
export type PlanFigures = Record<CtlPlanMetric, string> & { gross_profit: string; contribution: string };

/** Planwerte des Zeitraums aus den freigegebenen Fassungen; null, wenn Monate nur teilweise enthalten sind oder ein Jahr keine freigegebene Fassung hat. */
export async function planFigures(c: Client, range: CtlRange, costCenterId?: string): Promise<PlanFigures | null> {
  if (!range.from.endsWith("-01") || range.to !== monthEnd(range.to)) return null;
  const months = monthsOf(range), years = [...new Set(months.map((m) => Number(m.slice(0, 4))))];
  if ((await c.query("SELECT count(*)::int AS n FROM ctl_plan WHERE status = 'active' AND year = ANY($1)", [years])).rows[0].n !== years.length) return null;
  const rows = (await c.query(
    `SELECT v.metric, sum(v.amount)::text AS amount FROM ctl_plan_value v JOIN ctl_plan p ON p.id = v.plan_id WHERE p.status = 'active' AND p.year || '-' || lpad(v.month::text, 2, '0') = ANY($1)
       AND CASE $2 WHEN '' THEN true WHEN 'none' THEN v.cost_center_id IS NULL ELSE v.cost_center_id::text = $2 END GROUP BY v.metric`, [months, costCenterId ?? ""])).rows as { metric: CtlPlanMetric; amount: string }[];
  const of = (m: CtlPlanMetric) => sumOf(rows.filter((r) => r.metric === m).map((r) => r.amount));
  const gross = subtract(subtract(of("revenue"), of("material")), of("external"));
  return { revenue: of("revenue"), material: of("material"), external: of("external"), labour: of("labour"), overhead: of("overhead"), labour_internal: of("labour_internal"), gross_profit: gross, contribution: subtract(gross, of("labour")) };
}

/**
 * Planwerte als Ergebnisrechnung je Monat oder Kostenstelle; null wie bei planFigures. Fehlende Schlüssel haben keinen Planwert.
 * Je Kostenstelle enthält der Plan die Umlage der Monate, in denen auch das Ist umgelegt ist: Beide stehen auf derselben Stufe.
 */
export async function planResults(c: Client, range: CtlRange, group: "month" | "cost_center", allocated = group === "cost_center"): Promise<Map<string | null, CtlResult> | null> {
  if (!await planFigures(c, range)) return null;
  const rows = (await c.query(
    `SELECT ${group === "month" ? "p.year || '-' || lpad(v.month::text, 2, '0')" : "v.cost_center_id::text"} AS key, v.metric, sum(v.amount)::text AS amount FROM ctl_plan_value v JOIN ctl_plan p ON p.id = v.plan_id
     WHERE p.status = 'active' AND p.year || '-' || lpad(v.month::text, 2, '0') = ANY($1) GROUP BY 1, 2`, [monthsOf(range)])).rows as { key: string | null; metric: CtlPlanMetric; amount: string }[];
  const posted = allocated ? (await c.query("SELECT to_char(month, 'YYYY-MM') AS month FROM ctl_alloc_run WHERE status = 'posted' AND month BETWEEN $1 AND $2", [range.from, range.to])).rows.map((r) => r.month as string) : [];
  const shares: Map<string | null, string> = posted.length ? netAllocations((await planAllocations(c, posted)).lines) : new Map(), groups = Map.groupBy(rows, (r) => r.key);
  return new Map([...new Set([...groups.keys(), ...shares.keys()])].map((key) => {
    const list = groups.get(key) ?? [];
    const of = (m: CtlPlanMetric) => list.find((r) => r.metric === m)?.amount ?? "0.00", gross = subtract(subtract(of("revenue"), of("material")), of("external"));
    return [key, ctlResult({ revenue: of("revenue"), material: of("material"), external: of("external"), gross_profit: gross, labour: of("labour"), contribution: subtract(gross, of("labour")), overhead: of("overhead"), labour_internal: of("labour_internal") }, shares.get(key))];
  }));
}

/** Pflege über OData; Planfassungen und Annahmen laufen über REST-Befehle. */
export const controlling: Model = {
  RecurringCosts: {
    name: "RecurringCosts", type: "RecurringCost", table: "ctl_recurring_cost", versioned: true, search: ["Name"], defaultOrder: "Name",
    permissions: { read: "controlling.read", create: "controlling.write", update: "controlling.write", delete: "controlling.write" },
    properties: {
      ...id, Name: text("name", 100), Amount: prop("amount", "Edm.Decimal", { scale: 2 }), IntervalMonths: prop("interval_months", "Edm.Int32"), FirstOn: prop("first_on", "Edm.Date"), LastOn: prop("last_on", "Edm.Date", { nullable: true }),
      CostCenterID: prop("cost_center_id", "Edm.Guid", { nullable: true }), Note: text("note", 500),
      CostType: text("cost_type", 20), TaxPercent: prop("tax_percent", "Edm.Decimal", { scale: 2 }), SupplierID: prop("supplier_id", "Edm.Guid", { nullable: true }), ...stamps,
    },
    navigations: { CostCenter: { target: "CostCenters", collection: false, local: "CostCenterID", remote: "ID" }, Supplier: { target: "BusinessPartners", collection: false, local: "SupplierID", remote: "ID" } },
    prepare: (_c, _p, next) => {
      defaults(next, { IntervalMonths: 1, Note: "", CostType: "open", TaxPercent: "0" });
      const issues = ["Name", "Amount", "FirstOn"].filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));
      if (next.Amount && !(Number(next.Amount) > 0)) issues.push({ field: "Amount", code: "INVALID_VALUE" });
      if (![1, 2, 3, 6, 12].includes(next.IntervalMonths as number)) issues.push({ field: "IntervalMonths", code: "INVALID_VALUE" });
      if (next.LastOn && next.FirstOn && (next.LastOn as string) < (next.FirstOn as string)) issues.push({ field: "LastOn", code: "INVALID_VALUE" });
      if (!["open", "overhead", "personnel", "none"].includes(next.CostType as string)) issues.push({ field: "CostType", code: "INVALID_VALUE" });
      if (compare(String(next.TaxPercent), "0") < 0 || compare(String(next.TaxPercent), "30") > 0) issues.push({ field: "TaxPercent", code: "INVALID_VALUE" });
      return issues;
    },
  },
};

interface Value { month: number; metric: CtlPlanMetric; costCenterId: string | null; amount: string }
export function planRoutes(app: FastifyInstance, db: Database) {
  const read = { permission: "controlling.read" }, write = { permission: "controlling.write" }, tags = ["controlling"];
  app.get("/api/v1/controlling/plans", { config: read, schema: { tags, summary: "Planfassungen, neueste zuerst" } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => ({
    value: (await c.query(`SELECT id, ${ETAG}, year, revision, name, status, activated_by_name AS "activatedBy", activated_at AS "activatedAt" FROM ctl_plan ORDER BY year DESC, revision DESC`)).rows,
  })));
  const load = async (c: Client, planId: string) => {
    const plan = (await c.query(`SELECT id, version, ${ETAG}, year, revision, name, status, activated_by_name AS "activatedBy", activated_at AS "activatedAt" FROM ctl_plan WHERE id = $1 FOR UPDATE`, [planId])).rows[0];
    if (!plan) throw new AppError(404, "NOT_FOUND");
    return plan as { id: string; version: number; etag: string; year: number; revision: number; name: string; status: string };
  };
  app.get("/api/v1/controlling/plans/:id", { config: read, schema: { tags, summary: "Planfassung mit Werten je Monat, Kennzahl und Kostenstelle", params: idParams } }, async (req) => db.asPrincipal(internalPrincipal(req), async (c) => {
    const { version: _, ...plan } = await load(c, idOf(req));
    return { ...plan, values: (await c.query(`SELECT v.month, v.metric, v.cost_center_id AS "costCenterId", v.amount, z.code || ' ' || z.name AS "costCenter" FROM ctl_plan_value v LEFT JOIN cost_center z ON z.id = v.cost_center_id WHERE v.plan_id = $1 ORDER BY v.metric, z.code NULLS FIRST, v.month`, [plan.id])).rows };
  }));
  app.post("/api/v1/controlling/plans", {
    config: write, schema: {
      tags, summary: "Neue Planfassung als Entwurf, leer oder als Kopie einer vorhandenen (auch eines anderen Jahres)",
      body: { type: "object", additionalProperties: false, required: ["year", "name"], properties: { year: { type: "integer", minimum: 2000, maximum: 2100 }, name: { type: "string", minLength: 1, maxLength: 100 }, copyFrom: uuid } },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { year: number; name: string; copyFrom?: string };
    const created = await db.asPrincipal(p, async (c) => {
      if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
      if (b.copyFrom) await load(c, b.copyFrom);
      const plan = (await c.query("INSERT INTO ctl_plan (tenant_id, year, revision, name) SELECT $1, $2, coalesce(max(revision), 0) + 1, $3 FROM ctl_plan WHERE year = $2 RETURNING id, revision", [p.tenantId, b.year, b.name.trim()])).rows[0];
      if (b.copyFrom) await c.query("INSERT INTO ctl_plan_value (tenant_id, plan_id, month, metric, cost_center_id, amount) SELECT tenant_id, $2, month, metric, cost_center_id, amount FROM ctl_plan_value WHERE plan_id = $1", [b.copyFrom, plan.id]);
      return plan;
    });
    return reply.code(201).send(created);
  });
  app.put("/api/v1/controlling/plans/:id", {
    config: write, schema: {
      tags, summary: "Ersetzt alle Werte eines Entwurfs", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["name", "values"],
        properties: { name: { type: "string", minLength: 1, maxLength: 100 }, values: { type: "array", maxItems: 3000, items: { type: "object", additionalProperties: false, required: ["month", "metric", "costCenterId", "amount"], properties: { month: { type: "integer", minimum: 1, maximum: 12 }, metric: oneOf(CTL_PLAN_METRICS), costCenterId: { ...uuid, type: ["string", "null"] }, amount: money } } } },
      },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { name: string; values: Value[] };
    await db.asPrincipal(p, async (c) => {
      const plan = await load(c, idOf(req));
      assertVersion(req.headers["if-match"], plan.version);
      if (plan.status !== "draft") throw new AppError(409, "CTL_PLAN_FINAL");
      if (new Set(b.values.map((v) => `${v.month}/${v.metric}/${v.costCenterId}`)).size !== b.values.length) throw validationError([{ field: "values", code: "INVALID_VALUE" }]);
      await c.query("DELETE FROM ctl_plan_value WHERE plan_id = $1", [plan.id]);
      await c.query(`INSERT INTO ctl_plan_value (tenant_id, plan_id, month, metric, cost_center_id, amount) SELECT $1, $2, x.month, x.metric, x."costCenterId", x.amount FROM jsonb_to_recordset($3::jsonb) x(month int, metric text, "costCenterId" uuid, amount numeric)`, [p.tenantId, plan.id, JSON.stringify(b.values)]);
      await c.query("UPDATE ctl_plan SET name = $2 WHERE id = $1", [plan.id, b.name.trim()]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/controlling/plans/:id/activate", { config: write, schema: { tags, summary: "Fassung freigeben; die bisher geltende des Jahres wird archiviert", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const plan = await load(c, idOf(req));
      assertVersion(req.headers["if-match"], plan.version);
      if (plan.status === "active") return;
      await c.query("UPDATE ctl_plan SET status = 'archived' WHERE year = $1 AND status = 'active'", [plan.year]);
      await c.query("UPDATE ctl_plan SET status = 'active', activated_by_name = $2, activated_at = now() WHERE id = $1", [plan.id, await userName(c, p)]);
    });
    return reply.code(204).send();
  });
  app.delete("/api/v1/controlling/plans/:id", { config: write, schema: { tags, summary: "Entwurf löschen", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      const plan = await load(c, idOf(req));
      assertVersion(req.headers["if-match"], plan.version);
      if (plan.status !== "draft") throw new AppError(409, "CTL_PLAN_FINAL");
      await c.query("DELETE FROM ctl_plan WHERE id = $1", [plan.id]);
    });
    return reply.code(204).send();
  });

  // ── Annahmen ──
  const nullable = <T extends object>(x: T) => ({ ...x, type: ["string", "null"] });
  app.patch("/api/v1/controlling/settings", {
    config: write, schema: {
      tags, summary: "Annahmen der Cashflow-Vorschau",
      body: {
        type: "object", additionalProperties: false, minProperties: 1,
        properties: {
          weeks: { type: "integer", minimum: 4, maximum: 26 }, openingBalance: nullable(money), openingOn: nullable(day), delayDays: { type: "integer", minimum: 0, maximum: 120 }, oldPercent: percent,
          invoiceDays: { type: "integer", minimum: 0, maximum: 120 }, netDays: { type: "integer", minimum: 0, maximum: 120 }, taxPercent: percent, teamMinimum: { type: "integer", minimum: 2, maximum: 20 },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body as Record<string, unknown>;
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      const s = (await c.query("SELECT * , opening_on::text AS opening_on FROM ctl_settings FOR UPDATE")).rows[0];
      assertVersion(req.headers["if-match"], s.version);
      const next = { weeks: s.weeks, openingBalance: s.opening_balance, openingOn: s.opening_on, delayDays: s.delay_days, oldPercent: s.old_percent, invoiceDays: s.invoice_days, netDays: s.net_days, taxPercent: s.tax_percent, teamMinimum: s.team_minimum, ...b };
      const issues = [...((next.openingBalance === null) !== (next.openingOn === null) ? [{ field: next.openingOn === null ? "openingOn" : "openingBalance", code: "REQUIRED" }] : []),
        ...(Number(next.oldPercent) > 100 ? [{ field: "oldPercent", code: "INVALID_VALUE" }] : []), ...(Number(next.taxPercent) > 30 ? [{ field: "taxPercent", code: "INVALID_VALUE" }] : [])];
      if (issues.length) throw validationError(issues);
      await c.query("UPDATE ctl_settings SET weeks = $1, opening_balance = $2, opening_on = $3, delay_days = $4, old_percent = $5, invoice_days = $6, net_days = $7, tax_percent = $8, team_minimum = $9",
        [next.weeks, next.openingBalance, next.openingOn, next.delayDays, next.oldPercent, next.invoiceDays, next.netDays, next.taxPercent, next.teamMinimum]);
    });
    return reply.code(204).send();
  });
}
