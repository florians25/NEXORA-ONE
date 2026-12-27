import { ctlFigures, type CtlBasis, type CtlDimension, type CtlFigures, type CtlFilter, type CtlMeasure, type CtlRange, type CtlSum } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";

// Einziger Zugang zur Faktensicht ctl_fact: Summen, Gruppen und Belegzeilen nutzen dieselben Bedingungen und denselben Betrag.

export interface FactQuery extends CtlRange { basis: CtlBasis; filters: Partial<Record<CtlFilter, string>> }
const FILTERS: Record<Exclude<CtlFilter, "productGroupId">, string> = { partnerId: "partner_id", contractId: "contract_id", projectId: "project_id", userId: "user_id", costCenterId: "cost_center_id", productId: "product_id" };
const COLUMNS: Record<Exclude<CtlDimension, "month">, string> = { partner: "partner_id", contract: "contract_id", project: "project_id", cost_center: "cost_center_id", user: "user_id", product: "product_id" };
export const FILTER_OF: Record<Exclude<CtlDimension, "month">, CtlFilter> = { partner: "partnerId", contract: "contractId", project: "projectId", cost_center: "costCenterId", user: "userId", product: "productId" };

/**
 * Abfrage auf die Faktensicht. Row Level Security lässt den Planer die Treffermengen um Größenordnungen unterschätzen; verschachtelte Schleifen und die
 * Übersetzung zur Laufzeit (jit) kosten dann viele Sekunden. Beides ist nur für diese Abfragen aus, das Ergebnis bleibt gleich.
 */
export async function facts<T extends object>(c: Client, sql: string, values: unknown[]): Promise<T[]> {
  await c.query("SET LOCAL enable_nestloop = off; SET LOCAL jit = off");
  const { rows } = await c.query(sql, values);
  await c.query("SET LOCAL enable_nestloop = on");
  return rows as T[];
}

/** $1 = von, $2 = bis; Betrag nach Leistungszeitraum taggenau anteilig, nach Belegdatum in voller Höhe */
function source(q: FactQuery) {
  const values: unknown[] = [q.from, q.to];
  const where = Object.entries(q.filters).map(([name, value]) => {
    const key = name as CtlFilter;
    // Die Gruppe steht am Artikel, nicht in der Belegzeile
    if (key === "productGroupId") {
      if (value === "none") return "(f.product_id IS NULL OR f.product_id IN (SELECT id FROM product WHERE group_id IS NULL))";
      values.push(value);
      return `f.product_id IN (SELECT id FROM product WHERE group_id = $${values.length})`;
    }
    if (value === "none") return `f.${FILTERS[key]} IS NULL`;
    values.push(value);
    return `f.${FILTERS[key]} = $${values.length}`;
  });
  where.unshift(q.basis === "service" ? "f.service_from <= $2::date AND f.service_to >= $1::date AND f.measure <> 'advance'" : "f.day BETWEEN $1::date AND $2::date");
  return { values, where: where.join(" AND "), amount: q.basis === "service" ? "(ctl_accrued(f.amount, f.service_from, f.service_to, $2::date) - ctl_accrued(f.amount, f.service_from, f.service_to, $1::date - 1))" : "f.amount" };
}

type SumRow = CtlSum & { keys: (string | null)[]; unrated: number; uncosted: number };
/** Summen je Kombination der Gruppen */
export async function factSums(c: Client, q: FactQuery, group: CtlDimension[]): Promise<SumRow[]> {
  const s = source(q), byMonth = group.includes("month");
  // Je Monat eigener Anteil: Zeilen über mehrere Monate werden an den Monatsgrenzen geteilt
  const spread = byMonth && q.basis === "service";
  const from = spread
    ? "ctl_fact f CROSS JOIN LATERAL generate_series(date_trunc('month', greatest(f.service_from, $1::date)::timestamp), least(f.service_to, $2::date)::timestamp, interval '1 month') m" : "ctl_fact f";
  const amount = spread
    ? "(ctl_accrued(f.amount, f.service_from, f.service_to, least($2::date, (m + interval '1 month')::date - 1)) - ctl_accrued(f.amount, f.service_from, f.service_to, greatest($1::date, m::date) - 1))" : s.amount;
  const month = spread ? "to_char(m, 'YYYY-MM')" : "to_char(f.day, 'YYYY-MM')";
  const keys = group.map((g) => (g === "month" ? month : `f.${COLUMNS[g]}`));
  return facts(c,
    `SELECT ARRAY[${keys.map((k) => `(${k})::text`).join(", ")}]::text[] AS keys, f.measure, sum(${amount})::text AS amount, sum(f.minutes)::int AS minutes, count(*) FILTER (WHERE f.issue = 'unrated')::int AS unrated, count(*) FILTER (WHERE f.issue = 'uncosted')::int AS uncosted
     FROM ${from} WHERE ${s.where} GROUP BY ${[...keys, "f.measure"].join(", ")}`, s.values);
}

export interface GroupRow { keys: (string | null)[]; figures: CtlFigures; issues: number }
export async function factGroups(c: Client, q: FactQuery, group: CtlDimension[]): Promise<GroupRow[]> {
  const rows = Map.groupBy(await factSums(c, q, group), (r) => JSON.stringify(r.keys));
  return [...rows.values()].map((list) => ({ keys: list[0]!.keys, figures: ctlFigures(list, q.basis), issues: list.reduce((n, r) => n + r.unrated + r.uncosted, 0) }));
}
export interface Total { figures: CtlFigures; issues: { unrated: number; uncosted: number } }
type PeriodRow = CtlSum & { n: number; key: string | null; unrated: number; uncosted: number };
/** Mehrere Zeiträume in einem Durchgang, auf Wunsch je Schlüssel; die Gesamtwerte eines Zeitraums sind die Summe über alle Schlüssel. */
export async function factPeriods(c: Client, q: Omit<FactQuery, "from" | "to">, periods: CtlRange[], group?: Exclude<CtlDimension, "month">) {
  const from = periods.map((p) => p.from).sort()[0]!, to = periods.map((p) => p.to).sort().at(-1)!, s = source({ ...q, from, to }), n = s.values.length, service = q.basis === "service";
  s.values.push(periods.map((p) => p.from), periods.map((p) => p.to));
  const rows = await facts<PeriodRow>(c,
    `WITH f AS MATERIALIZED (SELECT f.measure, f.day, f.service_from, f.service_to, f.amount, f.minutes, f.issue, ${group ? `f.${COLUMNS[group]}` : "NULL"}::text AS key FROM ctl_fact f WHERE ${s.where})
     SELECT r.n::int, f.key, f.measure, sum(${service ? "ctl_accrued(f.amount, f.service_from, f.service_to, r.b) - ctl_accrued(f.amount, f.service_from, f.service_to, r.a - 1)" : "f.amount"})::text AS amount, sum(f.minutes)::int AS minutes,
            count(*) FILTER (WHERE f.issue = 'unrated')::int AS unrated, count(*) FILTER (WHERE f.issue = 'uncosted')::int AS uncosted
     FROM f JOIN unnest($${n + 1}::date[], $${n + 2}::date[]) WITH ORDINALITY AS r(a, b, n) ON ${service ? "f.service_from <= r.b AND f.service_to >= r.a" : "f.day BETWEEN r.a AND r.b"} GROUP BY 1, 2, 3`, s.values);
  const count = (list: PeriodRow[], key: "unrated" | "uncosted") => list.reduce((sum, r) => sum + r[key], 0);
  return periods.map((_, i) => {
    const own = rows.filter((r) => r.n === i + 1);
    const total: Total = { figures: ctlFigures(own, q.basis), issues: { unrated: count(own, "unrated"), uncosted: count(own, "uncosted") } };
    return { ...total, groups: new Map([...Map.groupBy(own, (r) => r.key)].map(([key, list]) => [key, ctlFigures(list, q.basis)])) };
  });
}
export const factTotal = async (c: Client, q: FactQuery): Promise<Total> => (await factPeriods(c, q, [q]))[0]!;

const NAMES: Record<Exclude<CtlDimension, "month">, string> = {
  partner: "SELECT id, name AS label FROM business_partner", contract: "SELECT id, number || ' ' || title AS label FROM contract", project: "SELECT id, number || ' ' || title AS label FROM project",
  cost_center: "SELECT id, code || ' ' || name AS label FROM cost_center", user: "SELECT user_id AS id, u.display_name AS label FROM membership m JOIN app_user u ON u.id = m.user_id", product: "SELECT id, number || ' ' || name AS label FROM product",
};
/** Bezeichnungen zu Schlüsseln; leer steht für „nicht zugeordnet“ */
export async function labelsOf(c: Client, dimension: CtlDimension, ids: (string | null)[]): Promise<Map<string | null, string>> {
  const known = [...new Set(ids.filter((x): x is string => !!x))];
  if (dimension === "month") return new Map(known.map((x) => [x, `${x.slice(5)}/${x.slice(0, 4)}`]));
  if (!known.length) return new Map();
  return new Map((await c.query(`SELECT id, label FROM (${NAMES[dimension]}) x WHERE id = ANY($1::uuid[])`, [known])).rows.map((r) => [r.id as string, r.label as string]));
}

/** Recht, mit dem sich ein Originalbeleg öffnen lässt; ohne Recht bleibt die Nummer sichtbar, aber ohne Sprung */
export const DOCUMENTS: Record<string, { permission: string; number: string }> = {
  invoice: { permission: "invoice.internal", number: "SELECT number FROM invoice" }, service_order: { permission: "order.internal", number: "SELECT number FROM service_order" }, ticket: { permission: "ticket.internal", number: "SELECT number FROM task" },
  project: { permission: "project.internal", number: "SELECT number FROM project" }, delivery: { permission: "stock.read", number: "SELECT number FROM delivery" }, supplier_invoice: { permission: "purchase.read", number: "SELECT number FROM supplier_invoice" },
  stock_document: { permission: "stock.read", number: "SELECT number FROM stock_document" },
};
export interface FactLine {
  id: string; measure: CtlMeasure; docType: string; docId: string | null; number: string | null; label: string; day: string; serviceFrom: string; serviceTo: string; amount: string; fullAmount: string;
  minutes: number | null; partner: string | null; person: string | null; issue: string; count: number; open: boolean;
}
/**
 * Belegzeilen hinter einer Summe. Zeiten stehen ohne controlling.rates nur je Beleg zusammengefasst da, Namen nur mit controlling.people.
 * `total` ist die Summe aller Zeilen, nicht nur der ausgelieferten Seite. `net` zieht Kosten vom Umsatz ab (Rohertrag, Deckungsbeitrag).
 */
export async function factLines(c: Client, p: Principal, q: FactQuery, measures: CtlMeasure[], net: boolean, offset: number, limit: number) {
  const s = source(q), rates = p.permissions.has("controlling.rates"), people = p.permissions.has("controlling.people");
  s.values.push(measures);
  const wanted = `${s.where} AND f.measure = ANY($${s.values.length})`, single = rates ? "true" : "f.measure NOT LIKE 'labour%'";
  const sign = net ? "CASE WHEN f.measure IN ('revenue', 'advance') THEN 1 ELSE -1 END * " : "";
  const base = `SELECT CASE WHEN ${single} THEN f.line_id::text ELSE f.measure || coalesce(f.doc_id::text, '') END AS id, f.measure, f.doc_type AS "docType", f.doc_id AS "docId", CASE WHEN count(*) = 1 AND bool_and(${single}) THEN min(f.label) ELSE '' END AS label,
      max(f.day) AS day, min(f.service_from) AS sf, max(f.service_to) AS st, sum(${sign}${s.amount})::numeric(14,2) AS amount, sum(${sign}f.amount)::numeric(14,2) AS full_amount, sum(f.minutes)::int AS minutes, (array_agg(f.partner_id))[1] AS partner_id,
      CASE WHEN count(DISTINCT f.user_id) = 1 AND bool_and(${single}) THEN (array_agg(f.user_id))[1] END AS user_id, max(f.issue) AS issue, count(*)::int AS count
    FROM ctl_fact f WHERE ${wanted} GROUP BY 1, 2, 3, 4`;
  type Sum = { allCount: number; allTotal: string; allMinutes: number };
  // Summe und Seite in einem Durchgang; ohne Zeilen bleibt genau die Summenzeile
  const found = await facts<Sum & Omit<FactLine, "number" | "open" | "id"> & { id: string | null }>(c,
    `WITH x AS MATERIALIZED (SELECT * FROM (${base}) y WHERE y.amount <> 0 OR y.minutes > 0), t AS (SELECT count(*)::int AS "allCount", coalesce(sum(amount), 0)::numeric(14,2) AS "allTotal", coalesce(sum(minutes), 0)::int AS "allMinutes" FROM x)
     SELECT t.*, x.id, x.measure, x."docType", x."docId", x.label, x.day::text, x.sf::text AS "serviceFrom", x.st::text AS "serviceTo", x.amount, x.full_amount AS "fullAmount", CASE WHEN x.measure LIKE 'labour%' THEN x.minutes END AS minutes,
            b.name AS partner, u.display_name AS person, x.issue, x.count FROM t LEFT JOIN (SELECT * FROM x ORDER BY x.day DESC, x.id LIMIT ${limit} OFFSET ${offset}) x ON true LEFT JOIN business_partner b ON b.id = x.partner_id LEFT JOIN app_user u ON u.id = x.user_id
     ORDER BY x.day DESC, x.id`, s.values);
  const total = { count: found[0]!.allCount, total: found[0]!.allTotal, minutes: found[0]!.allMinutes };
  const rows = found.flatMap(({ allCount: _c, allTotal: _t, allMinutes: _m, id, ...r }) => (id === null ? [] : [{ ...r, id }]));
  const numbers = new Map<string, string>();
  for (const [type, list] of Map.groupBy(rows.filter((r) => r.docId), (r) => r.docType)) {
    const document = DOCUMENTS[type];
    if (document) for (const r of (await c.query(`SELECT id, number FROM (${document.number.replace("SELECT number", "SELECT id, number")}) x WHERE id = ANY($1::uuid[])`, [[...new Set(list.map((l) => l.docId))]])).rows) numbers.set(r.id, r.number);
  }
  return {
    ...total,
    value: rows.map((r): FactLine => ({ ...r, person: people ? r.person : null, label: people || !r.measure.startsWith("labour") ? r.label : "", number: (r.docId && numbers.get(r.docId)) || null, open: !!r.docId && p.permissions.has(DOCUMENTS[r.docType]?.permission ?? "") })),
  };
}
