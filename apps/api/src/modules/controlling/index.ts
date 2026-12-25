import { CTL_BASES, CTL_FILTERS, CTL_METRICS, ctlCompareRange, ctlMetric, type CtlFilter, type CtlMeasure } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { internalPrincipal, todayOf } from "../contracts/store.ts";
import { oneOf } from "../finance/base.ts";
import { day, uuid } from "../rest.ts";
import { abcRoutes } from "./abc.ts";
import { allocationRoutes } from "./allocations.ts";
import { cashflow, unbilled } from "./cash.ts";
import { centerRoutes } from "./centers.ts";
import { factLines, type FactQuery } from "./facts.ts";
import { forecastRoutes } from "./forecast.ts";
import { cockpit, entity, reconcile, type EntityType, type MetricQuery } from "./metrics.ts";
import { utilisation } from "./people.ts";
import { planRoutes } from "./plans.ts";
import { rateRoutes } from "./rates.ts";
import { recurring } from "./recurring.ts";
import { reportRoutes } from "./reports.ts";
import { resultRoutes } from "./result.ts";

const tags = ["controlling"], read = { permission: "controlling.read" };
const range = { from: day, to: day } as const, basis = oneOf(CTL_BASES), mode = oneOf(["previous", "year"]);
const query = (properties: object, ...required: string[]) => ({ type: "object", additionalProperties: false, required, properties });
/** Höchstens zehn Jahre je Abruf */
function checked<T extends { from: string; to: string }>(q: T): T {
  if (q.to < q.from || Date.parse(q.to) - Date.parse(q.from) > 3_660 * 86_400_000) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
  return q;
}
const need = (p: Principal, permission: string) => { if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN"); };

/** Controlling und Berichte. Jede Route ist intern und verlangt controlling.read; Personen und Kostensätze brauchen eigene Rechte. */
export async function controllingPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/controlling/cockpit", { config: read, schema: { tags, summary: "Kennzahlen, Verlauf, Abweichungen und Handlungsbedarf", querystring: query({ ...range, basis, compare: mode }, "from", "to") } }, async (req) => {
    const p = internalPrincipal(req), q = checked({ basis: "service", compare: "previous", ...(req.query as object) } as MetricQuery);
    return db.asPrincipal(p, async (c) => cockpit(c, p, q, await todayOf(c, p)));
  });
  app.get("/api/v1/controlling/entities/:type/:id", {
    config: read, schema: { tags, summary: "Kunde, Vertrag, Projekt oder Person im Detail", params: { type: "object", required: ["type", "id"], properties: { type: oneOf(["partner", "contract", "project", "user"]), id: uuid } }, querystring: query({ ...range, basis, compare: mode }, "from", "to") },
  }, async (req) => {
    const p = internalPrincipal(req), { type, id } = req.params as { type: EntityType; id: string }, q = checked({ basis: "service", compare: "previous", ...(req.query as object) } as MetricQuery);
    // Kosten einer einzelnen Person lassen auf ihren Satz schließen
    if (type === "user") { need(p, "controlling.people"); need(p, "controlling.rates"); }
    return db.asPrincipal(p, async (c) => entity(c, p, type, id, q, await todayOf(c, p)));
  });
  app.get("/api/v1/controlling/lines", {
    config: read, schema: {
      tags, summary: "Originalbelege hinter einer Kennzahl; die Summe stimmt mit der Kennzahl überein",
      querystring: query({ ...range, basis, metric: oneOf(CTL_METRICS.map((m) => m.key)), offset: { type: "string", pattern: "^\\d{1,7}$" }, ...Object.fromEntries(CTL_FILTERS.map((f) => [f, { anyOf: [uuid, { type: "string", enum: ["none"] }] }])) }, "from", "to", "metric"),
    },
  }, async (req) => {
    const p = internalPrincipal(req), { from, to, basis: by = "service", metric, offset = "0", ...rest } = checked(req.query as { from: string; to: string; basis?: FactQuery["basis"]; metric: string; offset?: string } & Partial<Record<CtlFilter, string>>);
    if (rest.userId) { need(p, "controlling.people"); if (ctlMetric(metric)!.labour) need(p, "controlling.rates"); }
    const measures: CtlMeasure[] = [...ctlMetric(metric)!.measures];
    if (!measures.length) throw validationError([{ field: "metric", code: "INVALID_VALUE" }]);
    if (by === "booking" && measures.includes("revenue")) measures.push("advance");
    return db.asPrincipal(p, (c) => factLines(c, p, { from, to, basis: by, filters: rest }, measures, ["gross_profit", "contribution"].includes(metric), Number(offset), 200));
  });
  app.get("/api/v1/controlling/utilisation", { config: read, schema: { tags, summary: "Fakturierbare Auslastung; Personen nur mit controlling.people", querystring: query({ ...range, compare: mode }, "from", "to") } }, async (req) => {
    const p = internalPrincipal(req), { compare, ...q } = checked(req.query as { from: string; to: string; compare?: "previous" | "year" });
    return db.asPrincipal(p, async (c) => { const today = await todayOf(c, p); return { ...(await utilisation(c, p, q, today, null)), before: compare ? (await utilisation(c, p, ctlCompareRange(q, compare), today, null)).team : null }; });
  });
  app.get("/api/v1/controlling/recurring", { config: read, schema: { tags, summary: "Wiederkehrender Umsatz (MRR, ARR) mit Bewegungen je Monat", querystring: query({ months: { type: "string", enum: ["6", "12", "24", "36"] }, partnerId: uuid }) } }, async (req) => {
    const p = internalPrincipal(req), { months = "12", partnerId = null } = req.query as { months?: string; partnerId?: string };
    return db.asPrincipal(p, async (c) => recurring(c, await todayOf(c, p), Number(months), partnerId));
  });
  app.get("/api/v1/controlling/cashflow", { config: read, schema: { tags, summary: "Cashflow-Vorschau in Wochen mit Annahmen und Einzelposten" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => cashflow(c, await todayOf(c, p)));
  });
  app.get("/api/v1/controlling/unbilled", { config: read, schema: { tags, summary: "Nicht fakturierte Leistungen je Kunde" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => unbilled(c, await todayOf(c, p)));
  });
  app.get("/api/v1/controlling/reconciliation", { config: read, schema: { tags, summary: "Abgleich mit Finanzen, Journal, Einkauf, Verträgen und Projekten", querystring: query(range, "from", "to") } }, async (req) =>
    db.asPrincipal(internalPrincipal(req), async (c) => ({ value: await reconcile(c, checked(req.query as { from: string; to: string })) })));
  app.get("/api/v1/controlling/options", { config: read, schema: { tags, summary: "Auswahl für Filter: Bezeichnungen, höchstens 500 je Art" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const list = async (sql: string) => (await c.query(`${sql} LIMIT 500`)).rows;
      return {
        partners: await list("SELECT id, name FROM business_partner b WHERE EXISTS (SELECT 1 FROM invoice i WHERE i.partner_id = b.id) OR EXISTS (SELECT 1 FROM service_order o WHERE o.partner_id = b.id) OR EXISTS (SELECT 1 FROM contract k WHERE k.partner_id = b.id) OR EXISTS (SELECT 1 FROM project j WHERE j.partner_id = b.id) ORDER BY lower(name)"),
        contracts: await list("SELECT id, number || ' ' || title AS name FROM contract WHERE status <> 'draft' ORDER BY number DESC"), projects: await list("SELECT id, number || ' ' || title AS name FROM project WHERE NOT template ORDER BY number DESC"),
        costCenters: await list("SELECT id, code || ' ' || name AS name FROM cost_center ORDER BY code"),
        products: await list("SELECT id, number || ' ' || name AS name FROM product ORDER BY lower(name)"), productGroups: await list("SELECT id, name FROM product_group ORDER BY lower(name)"),
        people: p.permissions.has("controlling.people") ? await list("SELECT u.id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL ORDER BY lower(u.display_name)") : [],
      };
    });
  });
  for (const routes of [resultRoutes, centerRoutes, allocationRoutes, forecastRoutes, abcRoutes, rateRoutes]) routes(app, db);
  planRoutes(app, db);
  reportRoutes(app, db);
}
