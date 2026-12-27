import { compare, ctlAbc, isZero, type CtlBasis, type CtlRange } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { validationError } from "../../errors.ts";
import { internalPrincipal } from "../contracts/store.ts";
import { oneOf, percent } from "../finance/base.ts";
import { day } from "../rest.ts";
import type { Sheet } from "./export.ts";
import { factPeriods, labelsOf } from "./facts.ts";
import { checkedRange, EXPORT_FORMAT, ROW, sendSheet, spanDe } from "./result.ts";

// ABC-Analyse und Konzentration: wie viel hängt an wenigen Kunden oder Artikeln?

interface AbcQuery extends CtlRange { basis: CtlBasis; by: "partner" | "product"; metric: "revenue" | "gross_profit" | "contribution"; a: string; b: string }
async function abc(c: Client, q: AbcQuery) {
  const [x] = await factPeriods(c, { basis: q.basis, filters: {} }, [q], q.by), names = await labelsOf(c, q.by, [...x!.groups.keys()]);
  const items = [...x!.groups].flatMap(([id, f]) => (id && !(isZero(f.revenue!) && isZero(f[q.metric]!)) ? [{ id, amount: f[q.metric]!, name: names.get(id) ?? "", revenue: f.revenue! }] : []));
  const { rows, ...sums } = ctlAbc(items, q.a, q.b), more = new Map(items.map((i) => [i.id, i]));
  return { range: { from: q.from, to: q.to }, basis: q.basis, by: q.by, metric: q.metric, limits: { a: q.a, b: q.b }, ...sums, unassigned: x!.groups.get(null)?.[q.metric] ?? "0.00", rows: rows.map((r) => ({ ...r, name: more.get(r.id)!.name, revenue: more.get(r.id)!.revenue })) };
}
const sheet = (x: Awaited<ReturnType<typeof abc>>): Sheet => ({
  name: "ABC-Analyse", notes: [`ABC-Analyse ${x.by === "partner" ? "Kunden" : "Artikel"} nach ${ROW[x.metric]}`, `Zeitraum ${spanDe(x.range)}`, `Grenzen: A bis ${x.limits.a} %, B bis ${x.limits.b} %. Anteile an der Summe der positiven Beträge.`],
  header: ["Rang", x.by === "partner" ? "Kunde" : "Artikel", ROW[x.metric], "Anteil %", "Kumuliert %", "Klasse"],
  rows: [...x.rows.map((r) => [{ number: String(r.rank), scale: 0 }, { text: r.name }, { number: r.amount, scale: 2 }, { number: r.share, scale: 1 }, { number: r.cumulated, scale: 1 }, { text: r.class }]),
    [{ text: "" }, { text: "Nicht zugeordnet" }, { number: x.unassigned, scale: 2 }, { text: "" }, { text: "" }, { text: "" }]],
});

export function abcRoutes(app: FastifyInstance, db: Database) {
  const config = { permission: "controlling.read" }, tags = ["controlling"], query = { from: day, to: day, basis: oneOf(["service", "booking"]), by: oneOf(["partner", "product"]), metric: oneOf(["revenue", "gross_profit", "contribution"]), a: percent, b: percent };
  const parse = (x: CtlRange & Partial<AbcQuery>): AbcQuery => {
    const q = checkedRange({ from: x.from, to: x.to, basis: x.basis ?? "service", by: x.by ?? "partner", metric: x.metric ?? "revenue", a: x.a ?? "80", b: x.b ?? "95" });
    if (compare(q.a, "0") <= 0 || compare(q.a, q.b) >= 0 || compare(q.b, "100") > 0) throw validationError([{ field: "b", code: "INVALID_VALUE" }]);
    // Zeiten ohne Artikel blieben außen vor: Eine Rangfolge nach DB II wäre scheingenau. Die Ergebnisrechnung zeigt sie als „nicht zugeordnet“
    if (q.by === "product" && q.metric === "contribution") throw validationError([{ field: "metric", code: "INVALID_VALUE" }]);
    return q;
  };
  app.get("/api/v1/controlling/abc", { config, schema: { tags, summary: "ABC-Analyse mit Konzentration auf größten Kunden und Top 5", querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: query } } }, async (req) => { const q = parse(req.query as AbcQuery); return db.asPrincipal(internalPrincipal(req), (c) => abc(c, q)); });
  app.get("/api/v1/controlling/abc/export", { config, schema: { tags, summary: "ABC-Analyse als CSV oder XLSX", querystring: { type: "object", additionalProperties: false, required: ["from", "to", "format"], properties: { ...query, format: EXPORT_FORMAT } } } }, async (req, reply) => {
    const { format, ...rest } = req.query as AbcQuery & { format: "csv" | "xlsx" }, q = parse(rest);
    return sendSheet(reply, sheet(await db.asPrincipal(internalPrincipal(req), (c) => abc(c, q))), format, `ABC-Analyse ${q.from} bis ${q.to}`);
  });
}
