import { ctlFigures, monthsOf, type CtlBasis, type CtlDimension, type CtlFigures, type CtlFilter, type CtlMeasure, type CtlRange, type CtlSum } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";

// Einziger Zugang zur Faktensicht ctl_fact: Summen, Gruppen und Belegzeilen nutzen dieselben Bedingungen und denselben Betrag.

export interface FactQuery extends CtlRange { basis: CtlBasis; filters: Partial<Record<CtlFilter, string>> }
const FILTERS: Record<CtlFilter, string> = { partnerId: "partner_id", contractId: "contract_id", projectId: "project_id", userId: "user_id", costCenterId: "cost_center_id", productId: "product_id" };
const COLUMNS: Record<Exclude<CtlDimension, "month">, string> = { partner: "partner_id", contract: "contract_id", project: "project_id", cost_center: "cost_center_id", user: "user_id", product: "product_id" };
export const FILTER_OF: Record<Exclude<CtlDimension, "month">, CtlFilter> = { partner: "partnerId", contract: "contractId", project: "projectId", cost_center: "costCenterId", user: "userId", product: "productId" };

/** $1 = von, $2 = bis; Betrag nach Leistungszeitraum taggenau anteilig, nach Belegdatum in voller Höhe */
function source(q: FactQuery) {
  const values: unknown[] = [q.from, q.to];
  const where = Object.entries(q.filters).map(([key, value]) => {
    if (value === "none") return `f.${FILTERS[key as CtlFilter]} IS NULL`;
    values.push(value);
    return `f.${FILTERS[key as CtlFilter]} = $${values.length}`;
  });
  where.unshift(q.basis === "service" ? "f.service_from <= $2::date AND f.service_to >= $1::date AND f.measure <> 'advance'" : "f.day BETWEEN $1::date AND $2::date");
  return { values, where: where.join(" AND "), amount: q.basis === "service" ? "(ctl_accrued(f.amount, f.service_from, f.service_to, $2::date) - ctl_accrued(f.amount, f.service_from, f.service_to, $1::date - 1))" : "f.amount" };
}

type SumRow = CtlSum & { keys: (string | null)[]; issues: number };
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
  return (await c.query(
    `SELECT ARRAY[${keys.map((k) => `(${k})::text`).join(", ")}]::text[] AS keys, f.measure, sum(${amount})::text AS amount, sum(f.minutes)::int AS minutes, count(*) FILTER (WHERE f.issue <> '')::int AS issues
     FROM ${from} WHERE ${s.where} GROUP BY ${[...keys, "f.measure"].join(", ")}`, s.values)).rows;
}

export interface GroupRow { keys: (string | null)[]; figures: CtlFigures; issues: number }
export async function factGroups(c: Client, q: FactQuery, group: CtlDimension[]): Promise<GroupRow[]> {
  const rows = Map.groupBy(await factSums(c, q, group), (r) => JSON.stringify(r.keys));
  return [...rows.values()].map((list) => ({ keys: list[0]!.keys, figures: ctlFigures(list, q.basis), issues: list.reduce((n, r) => n + r.issues, 0) }));
}
export interface Total { figures: CtlFigures; issues: { unrated: number; uncosted: number } }
export async function factTotal(c: Client, q: FactQuery): Promise<Total> {
  const s = source(q);
  const rows = (await c.query(
    `SELECT f.measure, sum(${s.amount})::text AS amount, sum(f.minutes)::int AS minutes, count(*) FILTER (WHERE f.issue = 'unrated')::int AS unrated, count(*) FILTER (WHERE f.issue = 'uncosted')::int AS uncosted
     FROM ctl_fact f WHERE ${s.where} GROUP BY f.measure`, s.values)).rows as (CtlSum & { unrated: number; uncosted: number })[];
  return { figures: ctlFigures(rows, q.basis), issues: { unrated: rows.reduce((n, r) => n + r.unrated, 0), uncosted: rows.reduce((n, r) => n + r.uncosted, 0) } };
}
/** Verlauf über volle Monate, auch ohne Belege */
export async function factMonths(c: Client, q: FactQuery) {
  const rows = new Map((await factGroups(c, q, ["month"])).map((r) => [r.keys[0], r.figures]));
  return monthsOf(q).map((month) => ({ month, ...(rows.get(month) ?? ctlFigures([], q.basis)) }));
}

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
  const total = (await c.query(`SELECT count(*)::int AS count, coalesce(sum(amount), 0)::numeric(14,2) AS total, coalesce(sum(minutes), 0)::int AS minutes FROM (${base}) x WHERE x.amount <> 0 OR x.minutes > 0`, s.values)).rows[0] as { count: number; total: string; minutes: number };
  const rows = (await c.query(
    `SELECT x.id, x.measure, x."docType", x."docId", x.label, x.day::text, x.sf::text AS "serviceFrom", x.st::text AS "serviceTo", x.amount, x.full_amount AS "fullAmount", CASE WHEN x.measure LIKE 'labour%' THEN x.minutes END AS minutes,
            b.name AS partner, u.display_name AS person, x.issue, x.count FROM (${base}) x LEFT JOIN business_partner b ON b.id = x.partner_id LEFT JOIN app_user u ON u.id = x.user_id
     WHERE x.amount <> 0 OR x.minutes > 0 ORDER BY x.day DESC, x.id LIMIT ${limit} OFFSET ${offset}`, s.values)).rows as Omit<FactLine, "number" | "open">[];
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
