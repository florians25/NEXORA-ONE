import { add, compare, depreciatedUntil, depreciationPlan, isZero, subtract, type DepreciableAsset, type DepreciationMethod, LOW_VALUE_LIMIT } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { actorName, money, oneOf, string, today } from "./base.ts";
import { ledgerStart, openDay, post, reverseEntry, type Line } from "./ledger.ts";

// Anlagenverzeichnis und Abschreibung. Arbeitet auch ohne doppelte Buchführung; dann entstehen Werte, aber keine Buchungen.

const tags = ["finance"];
const nullableUuid = { ...uuid, type: ["string", "null"] } as const;
interface Row extends DepreciableAsset { id: string; version: number; number: string; name: string; assetAccountId: string | null; expenseAccountId: string | null; costCenterId: string | null; status: string; disposedOn: string | null; depreciated: string }
const SELECT = `SELECT f.id, f.version, f.number, f.name, f.description, f.serial_number AS "serialNumber", f.location, f.purchased_on::text AS "purchasedOn", f.in_service_on::text AS "inServiceOn", f.cost::text, f.residual::text, f.method, f.months, f.asset_account_id AS "assetAccountId",
  a.number AS "assetAccount", a.name AS "assetAccountName", f.expense_account_id AS "expenseAccountId", x.number AS "expenseAccount", x.name AS "expenseAccountName", f.cost_center_id AS "costCenterId", k.code AS "costCenter", f.status, f.disposed_on::text AS "disposedOn", f.disposal_reason AS "disposalReason",
  f.invoice_item_id AS "invoiceItemId", v.id AS "invoiceId", v.number AS "invoiceNumber", b.id AS "supplierId", b.name AS supplier, f.created_by_name AS "createdBy", f.created_at AS "createdAt",
  coalesce((SELECT sum(i.amount) FROM depreciation_item i JOIN depreciation_run r ON r.id = i.run_id WHERE i.asset_id = f.id AND r.reversed_at IS NULL), 0)::numeric(14,2)::text AS depreciated
  FROM fixed_asset f LEFT JOIN ledger_account a ON a.id = f.asset_account_id LEFT JOIN ledger_account x ON x.id = f.expense_account_id LEFT JOIN cost_center k ON k.id = f.cost_center_id
  LEFT JOIN supplier_invoice_item s ON s.id = f.invoice_item_id LEFT JOIN supplier_invoice v ON v.id = s.invoice_id LEFT JOIN business_partner b ON b.id = v.supplier_id`;
const withValue = <T extends { cost: string; depreciated: string; status: string }>(x: T) => ({ ...x, bookValue: x.status === "disposed" ? "0.00" : subtract(x.cost, x.depreciated) });
const first = (day: string) => `${day.slice(0, 7)}-01`;

/** Was bis zu einem Monat noch abzuschreiben ist */
async function due(c: Client, month: string, only: string | null = null) {
  const rows = (await c.query(`${SELECT} WHERE f.status = 'active' AND f.method <> 'none' AND ($1::uuid IS NULL OR f.id = $1) ORDER BY f.number`, [only])).rows as Row[];
  return rows.map((a) => ({ ...a, amount: subtract(depreciatedUntil(a, month), a.depreciated) })).filter((a) => compare(a.amount, "0") > 0);
}
const lines = (list: { amount: string; assetAccountId: string | null; expenseAccountId: string | null; costCenterId: string | null }[]): Line[] => {
  const sums = new Map<string, Line>();
  for (const a of list) {
    for (const [side, accountId, costCenterId] of [["debit", a.expenseAccountId!, a.costCenterId], ["credit", a.assetAccountId!, null]] as const) {
      const key = `${side}|${accountId}|${costCenterId ?? ""}`, known = sums.get(key) ?? { role: "", accountId, costCenterId, debit: "0.00", credit: "0.00" };
      known[side] = add(known[side], a.amount);
      sums.set(key, known);
    }
  }
  return [...sums.values()].sort((a, b) => compare(b.debit, a.debit));
};
async function record(c: Client, p: Principal, kind: "monthly" | "disposal", month: string, items: (Row & { amount: string })[], entryId: string | null) {
  const id = (await c.query("INSERT INTO depreciation_run (tenant_id, kind, month, total, entry_id, created_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, kind, month, add("0", ...items.map((i) => i.amount)), entryId, await actorName(c, p)])).rows[0].id as string;
  for (const i of items) await c.query("INSERT INTO depreciation_item (tenant_id, run_id, asset_id, amount, book_value) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, id, i.id, i.amount, subtract(subtract(i.cost, i.depreciated), i.amount)]);
  return id;
}
/** Offene Abschreibung für die Prüfliste zum Monatsabschluss */
export const openDepreciation = async (c: Client, month: string) => (await due(c, month)).length;

interface Input { name?: string; description?: string; serialNumber?: string; location?: string; purchasedOn?: string; inServiceOn?: string; cost?: string; residual?: string; method?: DepreciationMethod; months?: number; assetAccountId?: string | null; expenseAccountId?: string | null; costCenterId?: string | null; invoiceItemId?: string | null }
const COLUMNS: Record<keyof Input, string> = {
  name: "name", description: "description", serialNumber: "serial_number", location: "location", purchasedOn: "purchased_on", inServiceOn: "in_service_on", cost: "cost", residual: "residual", method: "method", months: "months", assetAccountId: "asset_account_id", expenseAccountId: "expense_account_id",
  costCenterId: "cost_center_id", invoiceItemId: "invoice_item_id",
};
const fields = {
  name: { type: "string", minLength: 1, maxLength: 200 }, description: string(2000), serialNumber: string(100), location: string(200), purchasedOn: dayType, inServiceOn: dayType, cost: money, residual: money, method: oneOf(["linear", "immediate", "none"]), months: { type: "integer", minimum: 0, maximum: 600 },
  assetAccountId: nullableUuid, expenseAccountId: nullableUuid, costCenterId: nullableUuid, invoiceItemId: nullableUuid,
};
async function check(c: Client, x: Input) {
  const issues: { field: string; code: string }[] = [], bad = (field: string, code = "INVALID_VALUE") => issues.push({ field, code });
  if (!x.name?.trim()) bad("name", "REQUIRED");
  if (compare(x.cost!, "0") <= 0) bad("cost");
  if (compare(x.residual ?? "0", "0") < 0 || compare(x.residual ?? "0", x.cost!) >= 0) bad("residual");
  if (x.inServiceOn! < x.purchasedOn!) bad("inServiceOn");
  if (x.purchasedOn! > today()) bad("purchasedOn");
  if (x.method === "linear" ? !x.months : Boolean(x.months)) bad("months");
  // Über der Grenze braucht es einen Grund, etwa einjährige Nutzungsdauer bei Hard- und Software (BMF-Schreiben vom 22.02.2022)
  if (x.method === "immediate" && compare(x.cost!, LOW_VALUE_LIMIT) > 0 && !x.description?.trim()) bad("description", "ASSET_LOW_VALUE");
  for (const [field, type] of [["assetAccountId", "asset"], ["expenseAccountId", "expense"]] as const)
    if (x[field] && !(await c.query("SELECT 1 FROM ledger_account WHERE id = $1 AND type = $2 AND role = ''", [x[field], type])).rowCount) bad(field, "REFERENCE_INVALID");
  if (issues.length) throw validationError(issues);
}

export function fixedAssetRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, B = "/api/v1/finance/fixed-assets";
  const one = async (c: Client, id: string) => {
    const a = (await c.query(`${SELECT} WHERE f.id = $1`, [id])).rows[0] as Row | undefined;
    if (!a) throw new AppError(404, "NOT_FOUND");
    const runs = (await c.query(`SELECT r.id, r.kind, r.month::text, i.amount::text, i.book_value::text AS "bookValue", r.entry_id AS "entryId", e.entry_no AS "entryNo", r.reversed_at AS "reversedAt", r.created_by_name AS "createdBy" FROM depreciation_item i JOIN depreciation_run r ON r.id = i.run_id LEFT JOIN journal_entry e ON e.id = r.entry_id WHERE i.asset_id = $1 ORDER BY r.created_at DESC`, [id])).rows;
    return { ...withValue(a), plan: depreciationPlan(a), runs };
  };
  app.get(B, { config: read, schema: { tags, summary: "Anlagenverzeichnis mit Restbuchwerten, Läufen und Rechnungspositionen auf Anlagekonten ohne Anlage" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const value = ((await c.query(`${SELECT} ORDER BY f.status, f.number`)).rows as Row[]).map(withValue), list = value.filter((a) => a.status === "active"), sum = (k: "cost" | "depreciated" | "bookValue") => add("0", ...list.map((a) => a[k]));
    return {
      value, totals: { cost: sum("cost"), depreciated: sum("depreciated"), bookValue: sum("bookValue"), count: list.length },
      runs: (await c.query(`SELECT r.id, r.version, r.kind, r.month::text, r.total::text, r.entry_id AS "entryId", e.entry_no AS "entryNo", r.reversed_at AS "reversedAt", r.reversed_by_name AS "reversedBy", r.created_by_name AS "createdBy", r.created_at AS "createdAt", (SELECT count(*)::int FROM depreciation_item i WHERE i.run_id = r.id) AS items
        FROM depreciation_run r LEFT JOIN journal_entry e ON e.id = r.entry_id ORDER BY r.created_at DESC LIMIT 200`)).rows,
      candidates: (await c.query(
        `SELECT i.id, i.name, abs(i.net_amount)::text AS "netAmount", i.quantity::text, v.id AS "invoiceId", v.number AS "invoiceNumber", v.invoice_date::text AS "invoiceDate", b.name AS supplier, i.cost_center_id AS "costCenterId", x.account_id AS "accountId" FROM supplier_invoice_account x JOIN ledger_account a ON a.id = x.account_id AND a.report_group = 'fixed_assets'
         JOIN supplier_invoice_item i ON i.id = x.invoice_item_id JOIN supplier_invoice v ON v.id = i.invoice_id AND v.status = 'approved' AND v.kind = 'invoice' JOIN business_partner b ON b.id = v.supplier_id WHERE NOT EXISTS (SELECT 1 FROM fixed_asset f WHERE f.invoice_item_id = i.id) ORDER BY v.invoice_date DESC LIMIT 200`)).rows,
    };
  }));
  app.post(B, { config: write, schema: { tags, summary: "Anlage anlegen", body: { type: "object", additionalProperties: false, required: ["name", "purchasedOn", "inServiceOn", "cost", "method"], properties: fields } } }, async (req, reply) => {
    const p = requirePrincipal(req), b: Input = { ...(req.body as Input) };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await check(c, b);
      if (b.invoiceItemId && !(await c.query("SELECT 1 FROM supplier_invoice_item i JOIN supplier_invoice v ON v.id = i.invoice_id WHERE i.id = $1 AND v.status = 'approved'", [b.invoiceItemId])).rowCount) throw validationError([{ field: "invoiceItemId", code: "REFERENCE_INVALID" }]);
      const keys = (Object.keys(COLUMNS) as (keyof Input)[]).filter((k) => b[k] !== undefined);
      const id = (await c.query(`INSERT INTO fixed_asset (tenant_id, number, created_by_name, ${keys.map((k) => COLUMNS[k]).join(", ")}) VALUES ($1,$2,$3,${keys.map((_, i) => `$${i + 4}`).join(",")}) RETURNING id`, [p.tenantId, await nextNumber(c, "fixed_asset"), await actorName(c, p), ...keys.map((k) => b[k])])).rows[0].id as string;
      return one(c, id);
    }));
  });
  app.post(`${B}/plan`, { config: read, schema: { tags, summary: "Abschreibungsplan berechnen, ohne etwas zu speichern", body: { type: "object", additionalProperties: false, required: ["inServiceOn", "cost", "method"], properties: { inServiceOn: dayType, cost: money, residual: money, method: fields.method, months: fields.months } } } }, async (req) => {
    const b = req.body as { inServiceOn: string; cost: string; residual?: string; method: DepreciationMethod; months?: number }, residual = b.residual ?? "0.00";
    if (compare(b.cost, "0") <= 0 || compare(residual, "0") < 0 || compare(residual, b.cost) >= 0) throw validationError([{ field: "cost", code: "INVALID_VALUE" }]);
    if (b.method === "linear" && !b.months) throw validationError([{ field: "months", code: "INVALID_VALUE" }]);
    return { value: depreciationPlan({ inServiceOn: b.inServiceOn, cost: b.cost, residual, method: b.method, months: b.months ?? 0 }) };
  });
  app.get(`${B}/:id`, { config: read, schema: { tags, summary: "Anlage mit Plan und gebuchten Abschreibungen", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => one(c, idOf(req))));
  app.patch(`${B}/:id`, { config: write, schema: { tags, summary: "Anlage ändern; nach der ersten Abschreibung stehen Kosten, Dauer und Anlagekonto fest. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: fields } } }, async (req) => {
    const b = req.body as Input;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      await c.query("SELECT 1 FROM fixed_asset WHERE id = $1 FOR UPDATE", [idOf(req)]);
      const old = await one(c, idOf(req));
      assertVersion(req.headers["if-match"], old.version);
      await check(c, { ...(old as unknown as Input), ...b });
      const keys = (Object.keys(COLUMNS) as (keyof Input)[]).filter((k) => b[k] !== undefined && k !== "invoiceItemId");
      await c.query(`UPDATE fixed_asset SET ${keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}`).join(", ")} WHERE id = $1`, [idOf(req), ...keys.map((k) => b[k])]);
      return one(c, idOf(req));
    });
  });
  /** Abgang: restliche Abschreibung bis zum Abgangsmonat, danach Ausbuchung des Restbuchwerts */
  app.post(`${B}/:id/dispose`, {
    config: write, schema: { tags, summary: "Abgang erfassen; schreibt bis zum Abgangsmonat ab und bucht den Restbuchwert aus. Den Verkaufserlös bucht die Rechnung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["disposedOn", "reason"], properties: { disposedOn: dayType, reason: { type: "string", minLength: 3, maxLength: 500 }, residualAccountId: nullableUuid } } },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { disposedOn: string; reason: string; residualAccountId?: string | null };
    return db.asPrincipal(p, async (c) => {
      await c.query("SELECT 1 FROM fixed_asset WHERE id = $1 FOR UPDATE", [idOf(req)]);
      const a = await one(c, idOf(req)), month = first(b.disposedOn);
      assertVersion(req.headers["if-match"], a.version);
      if (a.status === "disposed") throw new AppError(409, "ASSET_DISPOSED");
      if (b.disposedOn > today() || b.disposedOn < (a as unknown as Input).purchasedOn!) throw validationError([{ field: "disposedOn", code: "INVALID_VALUE" }]);
      // Ein späterer Lauf hätte bereits über den Abgang hinaus abgeschrieben
      if (a.runs.some((r) => !r.reversedAt && r.month > month)) throw validationError([{ field: "disposedOn", code: "DEPRECIATION_ORDER" }]);
      const items = await due(c, month, a.id), booked = Boolean(await ledgerStart(c)), rest = subtract(a.bookValue, items[0]?.amount ?? "0");
      let entryId: string | null = null;
      if (booked) {
        if (!a.assetAccountId || (items.length && !a.expenseAccountId)) throw new AppError(409, "ASSET_ACCOUNTS");
        if (!isZero(rest) && !(b.residualAccountId && (await c.query("SELECT 1 FROM ledger_account WHERE id = $1 AND type = 'expense' AND active AND role = ''", [b.residualAccountId])).rowCount)) throw validationError([{ field: "residualAccountId", code: "REQUIRED" }]);
        entryId = await post(c, p, { day: await openDay(c, b.disposedOn), source: "depreciation", sourceId: a.id, sourceKey: "disposal", document: a.number, text: `Abgang ${a.number} ${a.name}`, lines: [...lines(items), ...(isZero(rest) ? [] : lines([{ amount: rest, assetAccountId: a.assetAccountId, expenseAccountId: b.residualAccountId!, costCenterId: a.costCenterId }]))] });
      }
      if (items.length) await record(c, p, "disposal", month, items, entryId);
      await c.query("UPDATE fixed_asset SET status = 'disposed', disposed_on = $2, disposal_reason = $3 WHERE id = $1", [a.id, b.disposedOn, b.reason.trim()]);
      return { ...await one(c, a.id), disposalEntryId: entryId, writtenOff: rest };
    });
  });

  // ── Läufe ──
  const monthField = { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" } as const;
  app.get(`${B}/depreciation`, { config: read, schema: { tags, summary: "Vorschau: Abschreibung bis zu einem Monat", querystring: { type: "object", additionalProperties: false, required: ["month"], properties: { month: monthField } } } }, async (req) => {
    const month = `${(req.query as { month: string }).month}-01`;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const items = await due(c, month), booked = Boolean(await ledgerStart(c));
      return { month, total: add("0", ...items.map((i) => i.amount)), ledger: booked, value: items.map((i) => ({ id: i.id, number: i.number, name: i.name, amount: i.amount, bookValue: subtract(subtract(i.cost, i.depreciated), i.amount), accountsMissing: booked && !(i.assetAccountId && i.expenseAccountId) })) };
    });
  });
  app.post(`${B}/depreciation`, { config: write, schema: { tags, summary: "Abschreibung bis einschließlich eines Monats buchen; holt ausgelassene Monate nach", body: { type: "object", additionalProperties: false, required: ["month"], properties: { month: monthField } } } }, async (req, reply) => {
    const p = requirePrincipal(req), month = `${(req.body as { month: string }).month}-01`;
    if (month > first(today())) throw validationError([{ field: "month", code: "INVALID_VALUE" }]);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      // Läufe nacheinander, sonst rechneten zwei vom selben Stand
      await c.query("SELECT 1 FROM finance_settings FOR UPDATE");
      if ((await c.query("SELECT 1 FROM depreciation_run WHERE kind = 'monthly' AND reversed_at IS NULL AND month >= $1", [month])).rowCount) throw new AppError(409, "DEPRECIATION_ORDER");
      const items = await due(c, month);
      if (!items.length) throw new AppError(409, "DEPRECIATION_NOTHING");
      let entryId: string | null = null;
      if (await ledgerStart(c)) {
        if (items.some((i) => !i.assetAccountId || !i.expenseAccountId)) throw new AppError(409, "ASSET_ACCOUNTS");
        const day = (await c.query("SELECT ($1::date + interval '1 month' - interval '1 day')::date::text AS d", [month])).rows[0].d as string;
        entryId = await post(c, p, { day: await openDay(c, day), source: "depreciation", document: `AfA ${month.slice(0, 7)}`, text: `Abschreibung ${month.slice(5, 7)}/${month.slice(0, 4)}`, lines: lines(items) });
      }
      return { id: await record(c, p, "monthly", month, items, entryId), entryId, count: items.length, total: add("0", ...items.map((i) => i.amount)) };
    }));
  });
  app.post(`${B}/depreciation/:id/reverse`, { config: write, schema: { tags, summary: "Jüngsten Abschreibungslauf zurücknehmen; storniert auch die Buchung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 120 } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), { reason } = req.body as { reason: string };
    await db.asPrincipal(p, async (c) => {
      await c.query("SELECT 1 FROM finance_settings FOR UPDATE");
      const r = (await c.query("SELECT id, version, kind, entry_id, month::text, created_at, reversed_at FROM depreciation_run WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!r) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], r.version);
      if (r.reversed_at || r.kind !== "monthly") throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM depreciation_run n WHERE n.reversed_at IS NULL AND n.id <> $1 AND (n.kind = 'monthly' AND n.month > $2 OR n.kind = 'disposal' AND EXISTS (SELECT 1 FROM depreciation_item a JOIN depreciation_item b ON b.asset_id = a.asset_id WHERE a.run_id = n.id AND b.run_id = $1))", [r.id, r.month])).rowCount
        || (await c.query("SELECT 1 FROM depreciation_item i JOIN fixed_asset f ON f.id = i.asset_id AND f.status = 'disposed' WHERE i.run_id = $1", [r.id])).rowCount) throw new AppError(409, "DEPRECIATION_LATEST");
      if (r.entry_id) await reverseEntry(c, p, r.entry_id, await openDay(c, (await c.query("SELECT posted_on::text AS d FROM journal_entry WHERE id = $1", [r.entry_id])).rows[0].d), reason);
      await c.query("UPDATE depreciation_run SET reversed_at = now(), reversed_by_name = $2 WHERE id = $1", [r.id, await actorName(c, p)]);
    });
    return reply.code(204).send();
  });
}
