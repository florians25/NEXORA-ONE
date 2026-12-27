import { groupsFor,
  ACCOUNT_SUGGESTIONS, RECIPIENT_TAXES, suggestRecipientTax, add, addDays, balanceReport, baseOfTax, compare, divide, isZero, monthsOf, multiply, negate, nextPosting, reportGroup, resultReport, subtract, TAX_KEYS,
  type AccountSum, type Chart, type ReportRow,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { MIME, toCsvFile, toXlsxFile, type Cell, type Sheet } from "../controlling/export.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { actorName, hash, money, oneOf, sendBlob, string, today } from "./base.ts";
import { assertReleased, taxPeriodOn } from "./invoices.ts";
import { changeRecipientTax, entryLines, ledgerStart, manualLines, post, repostSupplierInvoice, type EntryInput } from "./ledger.ts";

// Kontenplan, Kontoblätter, Kontierung, Vorlagen, Auswertungen und Umsatzsteuer. Gebucht wird ausschließlich über post().

const tags = ["finance"];
const nullableUuid = { ...uuid, type: ["string", "null"] } as const, nullableDay = { ...dayType, type: ["string", "null"] } as const;
const range = { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: dayType, to: dayType } } as const;
const last = (rows: { n: string }[]) => rows[0]!.n;

/** Soll − Haben je Konto für beliebig viele Zeiträume in einer Abfrage */
export async function accountSums(c: Client, ranges: { from: string | null; to: string }[]): Promise<AccountSum[]> {
  const values = ranges.map((_, i) => `coalesce(sum(l.debit - l.credit) FILTER (WHERE e.posted_on <= $${i * 2 + 2} AND ($${i * 2 + 1}::date IS NULL OR e.posted_on >= $${i * 2 + 1})), 0)::text`);
  return (await c.query(
    `SELECT a.id, a.number, a.name, a.type, a.report_group AS "reportGroup", ARRAY[${values.join(",")}] AS values FROM ledger_account a JOIN journal_line l ON l.account_id = a.id JOIN journal_entry e ON e.id = l.entry_id GROUP BY a.id ORDER BY a.number`,
    ranges.flatMap((r) => [r.from, r.to]))).rows as AccountSum[];
}

const LINE = `SELECT l.id, e.id AS "entryId", e.entry_no AS no, e.posted_on::text AS day, e.document, e.text, e.source_type AS source, e.source_id AS "sourceId", l.debit::text, l.credit::text, l.tax_key AS "taxKey", b.name AS partner, coalesce(k.code, '') AS "costCenter",
  coalesce((SELECT string_agg(DISTINCT a.number, ', ') FROM journal_line o JOIN ledger_account a ON a.id = o.account_id WHERE o.entry_id = e.id AND (o.debit > 0) <> (l.debit > 0)), '') AS counter,
  EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id) AS reversed
  FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id LEFT JOIN business_partner b ON b.id = l.partner_id LEFT JOIN cost_center k ON k.id = l.cost_center_id`;
const MAX_LINES = 5000;
/** Kontoblatt mit laufendem Saldo; mit Partner als Personenkonto */
async function statement(c: Client, accountId: string, partnerId: string | null, from: string, to: string) {
  const opening = last((await c.query("SELECT coalesce(sum(l.debit - l.credit), 0)::numeric(14,2)::text AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.account_id = $1 AND ($2::uuid IS NULL OR l.partner_id = $2) AND e.posted_on < $3", [accountId, partnerId, from])).rows);
  const { rows } = await c.query(`${LINE} WHERE l.account_id = $1 AND ($2::uuid IS NULL OR l.partner_id = $2) AND e.posted_on BETWEEN $3 AND $4 ORDER BY e.posted_on, e.entry_no, l.position LIMIT ${MAX_LINES + 1}`, [accountId, partnerId, from, to]);
  let balance = opening;
  const value = rows.slice(0, MAX_LINES).map((r) => ({ ...r, balance: (balance = add(balance, subtract(r.debit, r.credit))) }));
  return { opening, value, debit: add("0", ...value.map((r) => r.debit)), credit: add("0", ...value.map((r) => r.credit)), closing: balance, more: rows.length > MAX_LINES };
}

/** Zeiträume für Vergleich und Jahresverlauf */
function resultColumns(from: string, to: string, compareWith: string) {
  if (compareWith === "months") return [...monthsOf({ from, to } as never).map((m) => ({ key: m, from: `${m}-01` < from ? from : `${m}-01`, to: addDays(nextMonth(m), -1) > to ? to : addDays(nextMonth(m), -1) })), { key: "total", from, to }];
  const columns = [{ key: "current", from, to }];
  if (compareWith === "previous") { const length = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1, whole = from.endsWith("-01") && addDays(to, 1).endsWith("-01"); columns.push(whole ? { key: "previous", from: shift(from, -monthsOf({ from, to } as never).length), to: addDays(from, -1) } : { key: "previous", from: addDays(from, -length), to: addDays(from, -1) }); }
  if (compareWith === "year") columns.push({ key: "year", from: shift(from, -12), to: addDays(to, 1).endsWith("-01") ? addDays(shift(addDays(to, 1), -12), -1) : shift(to, -12) });
  columns.push({ key: "ytd", from: `${to.slice(0, 4)}-01-01`, to });
  return columns;
}
const nextMonth = (m: string) => shift(`${m}-01`, 1);
function shift(day: string, months: number): string {
  const index = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months, y = Math.floor(index / 12), m = (index % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(Number(day.slice(8, 10)), new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, "0")}`;
}

const BILLING_COUNTRY = "(SELECT country FROM site s WHERE s.partner_id = i.supplier_id ORDER BY s.is_billing DESC, s.is_primary DESC, s.created_at LIMIT 1)";
/** Eingangsrechnungen aus dem Ausland ohne Steuer: Der Empfänger kann sie schulden, auch als Kleinunternehmer (§ 13b, § 1a UStG). Gebucht wird erst nach der Entscheidung. */
export const reverseChargeChecks = async (c: Client, from: string, to: string) => (await c.query(
  `SELECT i.id, i.version, i.number, i.supplier_number AS "supplierNumber", b.name AS supplier, s.country, i.invoice_date::text AS "invoiceDate", i.net_total::text AS net FROM supplier_invoice i JOIN business_partner b ON b.id = i.supplier_id
   JOIN LATERAL ${BILLING_COUNTRY} s ON s.country <> 'DE'
   WHERE i.recipient_tax = '' AND i.tax_total = 0 AND i.net_total <> 0 AND i.status NOT IN ('rejected', 'cancelled') AND i.invoice_date BETWEEN $1 AND $2 ORDER BY i.invoice_date, i.number LIMIT 500`, [from, to])).rows;
/** Stand und Vorschlag zur Steuerschuld einer Eingangsrechnung */
async function recipientTax(c: Client, id: string) {
  const v = (await c.query(
    `SELECT i.id, i.version, i.recipient_tax AS "recipientTax", i.recipient_tax_by_name AS "decidedBy", i.recipient_tax_at AS "decidedAt", i.tax_total = 0 AND i.net_total <> 0 AND i.status NOT IN ('rejected', 'cancelled') AS possible, coalesce(${BILLING_COUNTRY}, '') AS country,
       EXISTS (SELECT 1 FROM supplier_invoice_item x WHERE x.invoice_id = i.id AND x.category = 'goods') AS goods,
       coalesce((SELECT jsonb_path_query_array(e.content, '$.lines[*].category') FROM einvoice_inbound e WHERE e.supplier_invoice_id = i.id LIMIT 1), '[]') AS categories,
       coalesce((SELECT json_agg(t) FROM (SELECT unnest(treatments) AS t FROM finance_release WHERE revoked_at IS NULL) r WHERE t LIKE 'in\\_%'), '[]') AS released
     FROM supplier_invoice i WHERE i.id = $1`, [id])).rows[0];
  if (!v) throw new AppError(404, "NOT_FOUND");
  const { goods, categories, ...rest } = v;
  return { ...rest, suggestion: v.possible ? suggestRecipientTax({ country: v.country, goods, categories }) : "" };
}

/** Zahlen für die Umsatzsteuer-Voranmeldung aus den Steuerkonten. Vorbereitung, keine Übermittlung. */
export async function vatFigures(c: Client, from: string, to: string) {
  const period = await taxPeriodOn(c, to);
  const sums = new Map((await c.query(
    `SELECT a.role, sum(l.credit - l.debit)::text AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id WHERE a.role <> '' AND e.posted_on BETWEEN $1 AND $2 GROUP BY a.role`, [from, to])).rows.map((r) => [r.role as string, r.n as string]));
  const of = (role: string) => add(sums.get(role) ?? "0"), cash = period?.accounting === "cash";
  const taxed = (["19", "7"] as const).map((rate) => {
    const tax = of(`tax_${rate}`), base = baseOfTax(tax, rate), accounts = add(of(`revenue_${rate}`), of(`discount_${rate}`));
    // Bei Istversteuerung entsteht die Steuer mit der Zahlung; die Erlöskonten zeigen dann einen anderen Zeitpunkt
    return { key: `rate_${rate}`, rate, base, tax, accountBase: cash ? null : accounts, difference: cash ? null : subtract(base, accounts) };
  });
  const free = ["eu_service", "eu_supply", "export", "third_country_service", "reverse_charge_domestic", "exempt", "not_taxable"].map((key) => ({ key, base: of(`revenue_${key}`) })).filter((r) => !isZero(r.base));
  const input: { key: string; tax: string }[] = (["19", "7"] as const).map((rate) => ({ key: `input_${rate}`, tax: negate(of(`input_${rate}`)) }));
  // Selbst geschuldete Steuer je Fall; der Schlüssel der Buchungszeile trennt die Kennzahlen, das Konto nicht
  const own = (await c.query(
    `SELECT CASE WHEN l.tax_key LIKE 'in\\_%' THEN l.tax_key ELSE 'in_other' END AS key, sum(l.credit - l.debit)::text AS tax FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id
     WHERE a.role IN ('tax_13b', 'tax_acquisition') AND e.posted_on BETWEEN $1 AND $2 GROUP BY 1 HAVING sum(l.credit - l.debit) <> 0 ORDER BY 1`, [from, to])).rows.map((r) => ({ key: r.key as string, base: baseOfTax(r.tax, "19"), tax: r.tax as string }));
  // Kleinunternehmer melden nur die selbst geschuldete Steuer, ohne Vorsteuerabzug
  if (period?.scheme === "small_business" && !own.length) throw new AppError(409, "VAT_SMALL_BUSINESS");
  for (const key of ["input_13b", "input_acquisition"]) if (!isZero(of(key))) input.push({ key, tax: negate(of(key)) });
  const due = add("0", ...taxed.map((t) => t.tax), ...own.map((t) => t.tax)), deductible = add("0", ...input.map((t) => t.tax));
  return { accounting: period?.accounting ?? null, taxed, own, free, input, due, deductible, payable: subtract(due, deductible), pending: add(of("tax_pending_19"), of("tax_pending_7")) };
}

interface TemplateInput { name: string; text: string; document?: string; intervalMonths?: number | null; startOn?: string | null; endsOn?: string | null; active?: boolean; lines: EntryInput["lines"] }
async function writeLines(c: Client, p: Principal, id: string, lines: TemplateInput["lines"]) {
  const known = new Set((await c.query("SELECT id FROM ledger_account WHERE active")).rows.map((r) => r.id as string));
  const issues = lines.flatMap((l, i) => [...(known.has(l.accountId) ? [] : [{ field: `lines/${i}/accountId`, code: "ACCOUNT_INACTIVE" }]), ...(l.debit.startsWith("-") || l.credit.startsWith("-") || (!isZero(l.debit) && !isZero(l.credit)) ? [{ field: `lines/${i}/debit`, code: "INVALID_VALUE" }] : [])]);
  if (issues.length) throw validationError(issues);
  for (const [i, l] of lines.entries()) await c.query("INSERT INTO posting_template_line (tenant_id, template_id, position, account_id, partner_id, cost_center_id, tax_key, debit, credit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.tenantId, id, i + 1, l.accountId, l.partnerId ?? null, l.costCenterId ?? null, l.taxKey ?? "", l.debit, l.credit]);
}
export async function templates(c: Client, id: string | null = null) {
  const { rows } = await c.query(
    `SELECT t.id, t.version, t.name, t.text, t.document, t.interval_months AS "intervalMonths", t.start_on::text AS "startOn", t.ends_on::text AS "endsOn", t.runs, t.active, t.created_by_name AS "createdBy",
            (SELECT max(e.posted_on)::text FROM journal_entry e WHERE e.source_type = 'manual' AND e.source_id = t.id) AS "lastPostedOn",
            (SELECT coalesce(json_agg(json_build_object('accountId', l.account_id, 'account', a.number, 'accountName', a.name, 'partnerId', l.partner_id, 'partnerName', b.name, 'costCenterId', l.cost_center_id, 'taxKey', l.tax_key, 'debit', l.debit::text, 'credit', l.credit::text) ORDER BY l.position), '[]')
             FROM posting_template_line l JOIN ledger_account a ON a.id = l.account_id LEFT JOIN business_partner b ON b.id = l.partner_id WHERE l.template_id = t.id) AS lines
     FROM posting_template t WHERE $1::uuid IS NULL OR t.id = $1 ORDER BY t.name`, [id]);
  return rows.map((t) => { const nextOn = t.intervalMonths && t.active ? nextPosting({ startOn: t.startOn, intervalMonths: t.intervalMonths, runs: t.runs, endsOn: t.endsOn }) : null; return { ...t, nextOn, due: nextOn !== null && nextOn <= today() }; });
}

/** Positionen einer Eingangsrechnung mit dem Konto, auf das sie gebucht werden */
async function coding(c: Client, id: string) {
  const v = (await c.query("SELECT id, version, number, status, supplier_id FROM supplier_invoice WHERE id = $1", [id])).rows[0];
  if (!v) throw new AppError(404, "NOT_FOUND");
  const items = (await c.query(
    `SELECT i.id, i.position, i.name, i.net_amount::text AS "netAmount", i.tax_rate::text AS "taxRate", k.code AS "costCenter", x.account_id AS "ownAccountId", coalesce(x.account_id, g.expense_account_id, f.expense_account_id, d.id) AS "accountId",
            CASE WHEN x.account_id IS NOT NULL THEN 'item' WHEN g.expense_account_id IS NOT NULL THEN 'group' WHEN f.expense_account_id IS NOT NULL THEN 'supplier' ELSE 'collective' END AS origin, z.number AS account, z.name AS "accountName", fa.id AS "assetId", fa.number AS "assetNumber",
            z.report_group = 'fixed_assets' AS "fixedAsset"
     FROM supplier_invoice_item i LEFT JOIN supplier_invoice_account x ON x.invoice_item_id = i.id LEFT JOIN product a ON a.id = i.product_id LEFT JOIN product_group g ON g.id = a.group_id LEFT JOIN partner_finance f ON f.partner_id = $2
     LEFT JOIN ledger_account d ON d.role = 'purchase' LEFT JOIN ledger_account z ON z.id = coalesce(x.account_id, g.expense_account_id, f.expense_account_id, d.id) LEFT JOIN cost_center k ON k.id = i.cost_center_id LEFT JOIN fixed_asset fa ON fa.invoice_item_id = i.id
     WHERE i.invoice_id = $1 ORDER BY i.position`, [id, v.supplier_id])).rows;
  const entries = (await c.query("SELECT e.id, e.entry_no AS no, e.posted_on::text AS day, EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id) AS reversed FROM journal_entry e WHERE e.source_type = 'supplier_invoice' AND e.source_id = $1 ORDER BY e.entry_no", [id])).rows;
  // Stand der Kontierung: ändert sich mit jeder Zuordnung, unabhängig vom Beleg
  const version = parseInt(hash(JSON.stringify([v.version, items.map((i) => [i.id, i.ownAccountId])])).slice(0, 8), 16);
  return { id: v.id, version, number: v.number, status: v.status, active: Boolean(await ledgerStart(c)), items, entries };
}

const sheetOf = (name: string, notes: string[], header: string[], rows: { label: string; values: (string | null)[] }[]): Sheet => ({ name, notes, header, rows: rows.map((r) => [{ text: r.label }, ...r.values.map((number): Cell => ({ number, scale: 2 }))]) });
const LABEL: Record<string, string> = {
  revenue: "Umsatzerlöse", other_income: "Sonstige Erträge", output: "Gesamtleistung", material: "Material und Waren", external: "Fremdleistungen", unassigned: "Eingangsrechnungen ohne Zuordnung", gross_profit: "Rohertrag", personnel: "Personal", rooms: "Räume und Energie", insurance: "Versicherungen und Beiträge",
  vehicle: "Fahrzeuge", marketing: "Werbung", travel: "Reisen", software: "Software und Wartung", office: "Büro und Kommunikation", consulting: "Beratung", depreciation: "Abschreibungen", other_cost: "Sonstige Kosten", operating: "Betriebsergebnis", interest: "Zinsen und Bank", neutral: "Neutrales Ergebnis", before_tax: "Ergebnis vor Steuern",
  income_tax: "Ertragsteuern", result: "Vorläufiges Ergebnis", fixed_assets: "Anlagevermögen", stock: "Vorräte", receivables: "Forderungen", tax_receivable: "Vorsteuer", other_asset: "Sonstiges Vermögen", cash: "Bank und Kasse", prepaid: "Vorausbezahltes", clearing: "Noch nicht zugeordnet", equity: "Eigenkapital", provisions: "Rückstellungen", loans: "Darlehen",
  advances: "Erhaltene Abschläge", payables: "Verbindlichkeiten", tax_payable: "Umsatzsteuer", other_liability: "Sonstige Verbindlichkeiten", deferred_income: "Im Voraus erhalten", current_result: "Laufendes Ergebnis",
};
const COLUMN: Record<string, string> = { current: "Zeitraum", previous: "Vorzeitraum", year: "Vorjahr", ytd: "Jahr bis dahin", total: "Summe" };
const flat = (rows: ReportRow[]) => rows.flatMap((r) => [{ label: LABEL[r.key] ?? r.key, values: r.values }, ...r.accounts.map((a) => ({ label: `   ${a.number} ${a.name}`, values: a.values }))]);

export function accountingRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" };
  const span = (req: { query: unknown }) => { const q = req.query as { from: string; to: string }; if (q.to < q.from) throw validationError([{ field: "to", code: "INVALID_VALUE" }]); return q; };
  const active = async (c: Client) => { if (!(await ledgerStart(c))) throw new AppError(409, "LEDGER_OFF"); };

  // ── Kontenplan ──
  app.get("/api/v1/finance/ledger/accounts", { config: read, schema: { tags, summary: "Kontenplan mit Salden eines Zeitraums", querystring: range } }, async (req) => {
    const { from, to } = span(req);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const rows = (await c.query(
        `SELECT a.id, a.version, a.role, a.number, a.name, a.type, a.active, a.report_group AS "ownGroup", a.note, a.tax_key AS "taxKey", a.cost_center_required AS "costCenterRequired", count(l.id)::int AS postings,
                coalesce(sum(l.debit - l.credit) FILTER (WHERE e.posted_on < $1), 0)::numeric(14,2)::text AS opening, coalesce(sum(l.debit) FILTER (WHERE e.posted_on BETWEEN $1 AND $2), 0)::numeric(14,2)::text AS debit,
                coalesce(sum(l.credit) FILTER (WHERE e.posted_on BETWEEN $1 AND $2), 0)::numeric(14,2)::text AS credit, coalesce(sum(l.debit - l.credit) FILTER (WHERE e.posted_on <= $2), 0)::numeric(14,2)::text AS closing
         FROM ledger_account a LEFT JOIN journal_line l ON l.account_id = a.id LEFT JOIN journal_entry e ON e.id = l.entry_id GROUP BY a.id ORDER BY a.number`, [from, to])).rows;
      const s = (await c.query(`SELECT ledger_chart AS chart, ledger_from::text AS "from" FROM finance_settings`)).rows[0];
      return { chart: s.chart, from: s.from, value: rows.map((a) => ({ ...a, reportGroup: reportGroup({ type: a.type, reportGroup: a.ownGroup }) })) };
    });
  });
  app.get("/api/v1/finance/ledger/accounts/suggestions", { config: read, schema: { tags, summary: "Häufige Konten, die im Kontenplan noch fehlen; Nummern sind ein ungeprüfter Vorschlag" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const chart = (await c.query("SELECT ledger_chart FROM finance_settings")).rows[0].ledger_chart as Chart | null;
    if (!chart) throw new AppError(409, "LEDGER_OFF");
    const known = new Set((await c.query("SELECT number FROM ledger_account")).rows.map((r) => r.number as string));
    return { value: ACCOUNT_SUGGESTIONS.filter((s) => !known.has(s[chart])).map((s) => ({ number: s[chart], name: s.name, type: s.type, reportGroup: s.group, taxKey: s.taxKey ?? "" })) };
  }));
  app.post("/api/v1/finance/ledger/accounts/suggestions", { config: write, schema: { tags, summary: "Vorgeschlagene Konten übernehmen", body: { type: "object", additionalProperties: false, required: ["numbers"], properties: { numbers: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", pattern: "^\\d{4}$" } } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), { numbers } = req.body as { numbers: string[] };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const chart = (await c.query("SELECT ledger_chart FROM finance_settings")).rows[0].ledger_chart as Chart | null;
      if (!chart) throw new AppError(409, "LEDGER_OFF");
      let created = 0;
      for (const s of ACCOUNT_SUGGESTIONS.filter((x) => numbers.includes(x[chart]))) created += (await c.query("INSERT INTO ledger_account (tenant_id, number, name, type, report_group, tax_key) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, number) DO NOTHING", [p.tenantId, s[chart], s.name, s.type, s.group, s.taxKey ?? ""])).rowCount ?? 0;
      return { created };
    }));
  });
  app.get("/api/v1/finance/ledger/accounts/:id/statement", {
    config: read, schema: { tags, summary: `Kontoblatt mit laufendem Saldo, höchstens ${MAX_LINES} Zeilen; mit partnerId als Personenkonto`, params: idParams, querystring: { ...range, properties: { ...range.properties, partnerId: uuid, format: oneOf(["json", "csv", "xlsx"]) } } },
  }, async (req, reply) => {
    const { from, to } = span(req), q = req.query as { partnerId?: string; format?: string }, p = requirePrincipal(req);
    const r = await db.asPrincipal(p, async (c) => {
      const account = (await c.query(`SELECT id, version, number, name, type, role, note, active, report_group AS "reportGroup" FROM ledger_account WHERE id = $1`, [idOf(req)])).rows[0];
      if (!account) throw new AppError(404, "NOT_FOUND");
      const partner = q.partnerId ? (await c.query(`SELECT id, name, number, customer_number AS "customerNumber", supplier_number AS "supplierNumber" FROM business_partner WHERE id = $1`, [q.partnerId])).rows[0] : null;
      if (q.partnerId && !partner) throw new AppError(404, "NOT_FOUND");
      // Monatssummen für den Verlauf über dem Kontoblatt
      const months = (await c.query(
        `SELECT to_char(e.posted_on, 'YYYY-MM') AS month, sum(l.debit)::text AS debit, sum(l.credit)::text AS credit FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.account_id = $1 AND ($2::uuid IS NULL OR l.partner_id = $2) AND e.posted_on BETWEEN $3 AND $4 GROUP BY 1 ORDER BY 1`,
        [account.id, q.partnerId ?? null, from, to])).rows;
      const partners = !partner && ["receivable", "payable"].includes(account.role) ? (await c.query(
        `SELECT b.id, b.name, sum(l.debit - l.credit)::text AS balance FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN business_partner b ON b.id = l.partner_id WHERE l.account_id = $1 AND e.posted_on <= $2 GROUP BY b.id HAVING sum(l.debit - l.credit) <> 0 ORDER BY b.name LIMIT 1000`, [account.id, to])).rows : [];
      if (q.format && q.format !== "json") await audit(c, p.tenantId, p.userId, "export", "ledger_account", account.id, { from: { new: from }, to: { new: to } });
      return { account: { ...account, reportGroup: reportGroup(account) }, partner, months, partners, ...await statement(c, account.id, q.partnerId ?? null, from, to) };
    });
    if (!q.format || q.format === "json") return r;
    const sheet: Sheet = {
      name: `Konto ${r.account.number}`, notes: [`${r.account.number} ${r.account.name}${r.partner ? ` · ${r.partner.name}` : ""}`, `${from} bis ${to}`], header: ["Tag", "Nr.", "Beleg", "Text", "Gegenkonto", "Partner", "Kostenstelle", "Soll", "Haben", "Saldo"],
      rows: [[{ text: "Anfangssaldo" }, ...Array.from({ length: 8 }, () => ({ text: "" })), { number: r.opening, scale: 2 }], ...r.value.map((l) => [l.day, String(l.no), l.document, l.text, l.counter, l.partner ?? "", l.costCenter].map((text) => ({ text }) as Cell).concat([l.debit, l.credit, l.balance].map((number) => ({ number, scale: 2 }))))],
    };
    return sendBlob(reply, q.format === "csv" ? { name: `Konto_${r.account.number}.csv`, mime: MIME.csv, content: toCsvFile(sheet) } : { name: `Konto_${r.account.number}.xlsx`, mime: MIME.xlsx, content: toXlsxFile(sheet, new Date()) });
  });
  app.get("/api/v1/finance/ledger/journal/:id", { config: read, schema: { tags, summary: "Buchung mit allen Zeilen, Herkunft und Storno", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const e = (await c.query(
      `SELECT e.id, e.entry_no AS no, e.posted_on::text AS "postedOn", e.document_date::text AS "documentDate", e.source_type AS source, e.source_id AS "sourceId", e.document, e.text, e.note, e.created_by_name AS "createdBy", e.created_at AS "createdAt", e.reverses_id AS "reversesId", o.entry_no AS "reversesNo", r.id AS "reversedId", r.entry_no AS "reversedNo",
              CASE e.source_type WHEN 'invoice' THEN (SELECT number FROM invoice WHERE id = e.source_id) WHEN 'supplier_invoice' THEN (SELECT number FROM supplier_invoice WHERE id = e.source_id) WHEN 'manual' THEN (SELECT name FROM posting_template WHERE id = e.source_id) END AS "sourceLabel"
       FROM journal_entry e LEFT JOIN journal_entry o ON o.id = e.reverses_id LEFT JOIN journal_entry r ON r.reverses_id = e.id WHERE e.id = $1`, [idOf(req)])).rows[0];
    if (!e) throw new AppError(404, "NOT_FOUND");
    const lines = (await c.query(`SELECT l.position, l.account_id AS "accountId", a.number AS account, a.name AS "accountName", a.role, l.partner_id AS "partnerId", b.name AS partner, l.cost_center_id AS "costCenterId", k.code AS "costCenter", l.tax_key AS "taxKey", l.debit::text, l.credit::text
      FROM journal_line l JOIN ledger_account a ON a.id = l.account_id LEFT JOIN business_partner b ON b.id = l.partner_id LEFT JOIN cost_center k ON k.id = l.cost_center_id WHERE l.entry_id = $1 ORDER BY l.position`, [e.id])).rows;
    const receipts = (await c.query(`SELECT r.id, r.version, r.number, r.file_name AS "fileName", r.mime_type AS "mimeType", r.scan_status AS "scanStatus", x.kind FROM receipt_entry x JOIN receipt r ON r.id = x.receipt_id WHERE x.entry_id = $1 ORDER BY x.created_at, r.number`, [e.id])).rows;
    return { ...e, lines, receipts, total: add("0", ...lines.map((l) => l.debit as string)), reversible: e.source === "manual" && !e.reversedId };
  }));

  app.get("/api/v1/finance/ledger/choices", { config: read, schema: { tags, summary: "Auswahl für Buchungsmasken: aktive Konten, Kostenstellen, Steuerschlüssel" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    active: Boolean(await ledgerStart(c)), groups: Object.fromEntries((["asset", "liability", "equity", "revenue", "expense"] as const).map((t) => [t, groupsFor(t)])), taxKeys: (await taxPeriodOn(c, today()))?.scheme === "small_business" ? [] : TAX_KEYS,
    accounts: (await c.query(`SELECT id, number, name, type, role, report_group AS "reportGroup", tax_key AS "taxKey", cost_center_required AS "costCenterRequired" FROM ledger_account WHERE active ORDER BY number`)).rows,
    costCenters: (await c.query("SELECT id, code, name FROM cost_center WHERE active ORDER BY code")).rows,
  })));

  // ── Buchungsvorlagen ──
  const templateBody = {
    type: "object", additionalProperties: false, required: ["name", "text", "lines"], properties: {
      name: { type: "string", minLength: 1, maxLength: 100 }, text: { type: "string", minLength: 1, maxLength: 200 }, document: string(100), intervalMonths: { type: ["integer", "null"], enum: [1, 3, 6, 12, null] }, startOn: nullableDay, endsOn: nullableDay, active: { type: "boolean" }, lines: entryLines(1),
    },
  };
  const checkTemplate = (b: TemplateInput) => {
    if (Boolean(b.intervalMonths) !== Boolean(b.startOn)) throw validationError([{ field: "startOn", code: "REQUIRED" }]);
    if (b.endsOn && (!b.startOn || b.endsOn < b.startOn)) throw validationError([{ field: "endsOn", code: "INVALID_VALUE" }]);
  };
  app.get("/api/v1/finance/ledger/templates", { config: read, schema: { tags, summary: "Buchungsvorlagen und wiederkehrende Buchungen mit nächstem Termin" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: await templates(c) })));
  app.post("/api/v1/finance/ledger/templates", { config: write, schema: { tags, summary: "Buchungsvorlage anlegen; gebucht wird nie von selbst", body: templateBody } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as TemplateInput;
    checkTemplate(b);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await active(c);
      const id = (await c.query("INSERT INTO posting_template (tenant_id, name, text, document, interval_months, start_on, ends_on, active, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [p.tenantId, b.name.trim(), b.text.trim(), b.document ?? "", b.intervalMonths ?? null, b.startOn ?? null, b.endsOn ?? null, b.active ?? true, await actorName(c, p)])).rows[0].id as string;
      await writeLines(c, p, id, b.lines);
      return (await templates(c, id))[0];
    }));
  });
  const lockTemplate = async (c: Client, id: string, ifMatch: string | undefined) => {
    const t = (await c.query("SELECT version, runs, start_on::text AS start, interval_months AS step FROM posting_template WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!t) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, t.version);
    return t as { runs: number; start: string | null; step: number | null };
  };
  app.put("/api/v1/finance/ledger/templates/:id", { config: write, schema: { tags, summary: "Buchungsvorlage ändern; verlangt If-Match", params: idParams, body: templateBody } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as TemplateInput;
    checkTemplate(b);
    return db.asPrincipal(p, async (c) => {
      const old = await lockTemplate(c, idOf(req), req.headers["if-match"]);
      // Neuer Beginn oder Abstand zählt neu; bereits Gebuchtes bleibt im Journal
      const fresh = (b.startOn ?? null) !== old.start || (b.intervalMonths ?? null) !== old.step;
      await c.query("UPDATE posting_template SET name = $2, text = $3, document = $4, interval_months = $5, start_on = $6, ends_on = $7, active = $8, runs = $9 WHERE id = $1", [idOf(req), b.name.trim(), b.text.trim(), b.document ?? "", b.intervalMonths ?? null, b.startOn ?? null, b.endsOn ?? null, b.active ?? true, fresh ? 0 : old.runs]);
      await c.query("DELETE FROM posting_template_line WHERE template_id = $1", [idOf(req)]);
      await writeLines(c, p, idOf(req), b.lines);
      return (await templates(c, idOf(req)))[0];
    });
  });
  app.delete("/api/v1/finance/ledger/templates/:id", { config: write, schema: { tags, summary: "Buchungsvorlage löschen; gebuchte Vorgänge bleiben. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { await lockTemplate(c, idOf(req), req.headers["if-match"]); await c.query("DELETE FROM posting_template WHERE id = $1", [idOf(req)]); });
    return reply.code(204).send();
  });
  app.post("/api/v1/finance/ledger/templates/:id/post", { config: write, schema: { tags, summary: "Fälligen Termin einer wiederkehrenden Buchung buchen; jeder Termin nur einmal. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await lockTemplate(c, idOf(req), req.headers["if-match"]);
      const t = (await templates(c, idOf(req)))[0]!;
      if (!t.nextOn) throw new AppError(409, "POSTING_ENDED");
      if (!t.due) throw new AppError(409, "POSTING_NOT_DUE");
      const id = await post(c, p, { day: t.nextOn, source: "manual", sourceId: t.id, sourceKey: t.nextOn, document: t.document, text: t.text, lines: await manualLines(c, { postedOn: t.nextOn, text: t.text, lines: t.lines }) });
      if (!id) throw new AppError(409, "LEDGER_OFF");
      await c.query("UPDATE posting_template SET runs = runs + 1 WHERE id = $1", [t.id]);
      return { id, template: (await templates(c, t.id))[0] };
    }));
  });

  // ── Kontierung ──
  app.get("/api/v1/finance/supplier-invoices/:id/accounts", { config: read, schema: { tags, summary: "Konten der Positionen einer Eingangsrechnung und ihre Buchungen", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => coding(c, idOf(req))));
  app.put("/api/v1/finance/supplier-invoices/:id/accounts", {
    config: write, schema: { tags, summary: "Positionen kontieren; nach der Freigabe wird storniert und neu gebucht. Verlangt If-Match der Kontierung", params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["id", "accountId"], properties: { id: uuid, accountId: nullableUuid } } } } } },
  }, async (req) => {
    const p = requirePrincipal(req), { items } = req.body as { items: { id: string; accountId: string | null }[] };
    return db.asPrincipal(p, async (c) => {
      await active(c);
      // Sperrt gegen gleichzeitige Freigabe und zweite Umkontierung
      const v = (await c.query("SELECT status FROM supplier_invoice WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!v) throw new AppError(404, "NOT_FOUND");
      if (["rejected", "cancelled"].includes(v.status)) throw new AppError(409, "DOCUMENT_FINAL");
      const before = await coding(c, idOf(req)), known = new Map((await c.query("SELECT id, active, role, type FROM ledger_account")).rows.map((a) => [a.id as string, a as { active: boolean; role: string; type: string }]));
      assertVersion(req.headers["if-match"], before.version);
      const changed = items.filter((x) => { const row = before.items.find((i) => i.id === x.id); if (!row) throw new AppError(404, "NOT_FOUND"); return (row.ownAccountId ?? null) !== x.accountId; });
      const issues = changed.flatMap((x) => { const a = x.accountId ? known.get(x.accountId) : null; return x.accountId && (!a?.active || (a.role && a.role !== "purchase") || !["expense", "asset"].includes(a.type)) ? [{ field: `items/${items.indexOf(x)}/accountId`, code: "ACCOUNT_INACTIVE" }] : []; });
      if (issues.length) throw validationError(issues);
      for (const x of changed) {
        if (before.items.find((i) => i.id === x.id)!.assetId) throw new AppError(409, "ACCOUNT_IN_USE");
        if (x.accountId) await c.query("INSERT INTO supplier_invoice_account (tenant_id, invoice_item_id, account_id) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, invoice_item_id) DO UPDATE SET account_id = excluded.account_id", [p.tenantId, x.id, x.accountId]);
        else await c.query("DELETE FROM supplier_invoice_account WHERE invoice_item_id = $1", [x.id]);
      }
      const after = await coding(c, idOf(req));
      // Nur neu buchen, wenn sich ein Konto wirklich ändert
      if (after.items.some((i, n) => i.accountId !== before.items[n]!.accountId)) await repostSupplierInvoice(c, p, idOf(req));
      return coding(c, idOf(req));
    });
  });
  app.get("/api/v1/finance/ledger/defaults", { config: read, schema: { tags, summary: "Vorgabekonten je Artikelgruppe und Lieferant" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    groups: (await c.query(`SELECT id, version, name, expense_account_id AS "accountId" FROM product_group WHERE active OR expense_account_id IS NOT NULL ORDER BY name`)).rows,
    suppliers: (await c.query(`SELECT b.id, coalesce(f.version, 0) AS version, b.name, f.expense_account_id AS "accountId" FROM business_partner b LEFT JOIN partner_finance f ON f.partner_id = b.id WHERE b.is_supplier AND b.status <> 'archived' ORDER BY b.name LIMIT 2000`)).rows,
  })));
  app.put("/api/v1/finance/ledger/defaults/:kind/:id", {
    config: write, schema: { tags, summary: "Vorgabekonto setzen oder entfernen; gilt für künftige Buchungen. Verlangt If-Match", params: { type: "object", required: ["kind", "id"], properties: { kind: oneOf(["group", "supplier"]), id: uuid } }, body: { type: "object", additionalProperties: false, required: ["accountId"], properties: { accountId: nullableUuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { kind, id } = req.params as { kind: string; id: string }, { accountId } = req.body as { accountId: string | null };
    await db.asPrincipal(p, async (c) => {
      if (accountId && !(await c.query("SELECT 1 FROM ledger_account WHERE id = $1 AND active AND role IN ('', 'purchase') AND type IN ('expense', 'asset')", [accountId])).rowCount) throw validationError([{ field: "accountId", code: "ACCOUNT_INACTIVE" }]);
      if (kind === "group") {
        const g = (await c.query("SELECT version FROM product_group WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!g) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], g.version);
        await c.query("UPDATE product_group SET expense_account_id = $2 WHERE id = $1", [id, accountId]);
      } else {
        if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier FOR UPDATE", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM partner_finance WHERE partner_id = $1", [id])).rows[0]?.version ?? 0);
        await c.query("INSERT INTO partner_finance (tenant_id, partner_id, expense_account_id) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, partner_id) DO UPDATE SET expense_account_id = excluded.expense_account_id", [p.tenantId, id, accountId]);
      }
    });
    return reply.code(204).send();
  });

  // ── Auswertungen ──
  const format = oneOf(["json", "csv", "xlsx"]);
  const file = (reply: Parameters<typeof sendBlob>[0], kind: string, name: string, sheet: Sheet) => sendBlob(reply, kind === "csv" ? { name: `${name}.csv`, mime: MIME.csv, content: toCsvFile(sheet) } : { name: `${name}.xlsx`, mime: MIME.xlsx, content: toXlsxFile(sheet, new Date()) });
  app.get("/api/v1/finance/ledger/reports/result", {
    config: read, schema: { tags, summary: "Ergebnisrechnung aus dem Journal mit Vergleich oder je Monat (höchstens 24)", querystring: { ...range, properties: { ...range.properties, compare: oneOf(["none", "previous", "year", "months"]), format } } },
  }, async (req, reply) => {
    const { from, to } = span(req), q = req.query as { compare?: string; format?: string }, p = requirePrincipal(req), columns = resultColumns(from, to, q.compare ?? "none");
    if (columns.length > 25) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
    const r = await db.asPrincipal(p, async (c) => {
      await active(c);
      if (q.format && q.format !== "json") await audit(c, p.tenantId, p.userId, "export", "journal_entry", null, { from: { new: from }, to: { new: to } });
      const rows = resultReport(await accountSums(c, columns), columns.length), sales = rows[0]!.values;
      return { columns, rows: rows.map((x) => ({ ...x, percent: x.values.map((v, i) => (compare(sales[i]!, "0") > 0 ? percentage(v, sales[i]!) : null)) })) };
    });
    if (!q.format || q.format === "json") return r;
    return file(reply, q.format, `Ergebnis_${from}_${to}`, sheetOf("Ergebnis", ["Ergebnisrechnung aus dem Journal, vorläufig", `${from} bis ${to}`], ["Zeile", ...columns.map((c) => COLUMN[c.key] ?? c.key)], flat(r.rows)));
  });
  app.get("/api/v1/finance/ledger/reports/balance", {
    config: read, schema: { tags, summary: "Vermögensübersicht zum Stichtag mit Vergleich zum Jahresbeginn; kein Jahresabschluss", querystring: { type: "object", additionalProperties: false, required: ["day"], properties: { day: dayType, format } } },
  }, async (req, reply) => {
    const { day, format: kind } = req.query as { day: string; format?: string }, p = requirePrincipal(req), before = `${Number(day.slice(0, 4)) - 1}-12-31`;
    const r = await db.asPrincipal(p, async (c) => {
      await active(c);
      if (kind && kind !== "json") await audit(c, p.tenantId, p.userId, "export", "journal_entry", null, { day: { new: day } });
      return { day, before, ...balanceReport(await accountSums(c, [{ from: null, to: day }, { from: null, to: before }]), 2) };
    });
    if (!kind || kind === "json") return r;
    return file(reply, kind, `Vermoegen_${day}`, sheetOf("Vermögen", ["Vermögensübersicht aus dem Journal, vorläufig"], ["Zeile", day, before], [...flat(r.assets), { label: "Summe Vermögen", values: r.assetTotal }, ...flat(r.liabilities), { label: "Summe Mittel", values: r.liabilityTotal }]));
  });
  app.get("/api/v1/finance/ledger/reverse-charge", { config: read, schema: { tags, summary: "Eingangsrechnungen aus dem Ausland ohne Steuer: Steuerschuld nach § 13b UStG prüfen; auch für Kleinunternehmer", querystring: range } }, async (req) => {
    const { from, to } = span(req);
    return db.asPrincipal(requirePrincipal(req), async (c) => ({ value: await reverseChargeChecks(c, from, to) }));
  });
  app.get("/api/v1/finance/supplier-invoices/:id/recipient-tax", { config: read, schema: { tags, summary: "Steuerschuld des Empfängers: Stand, Vorschlag und freigegebene Fälle", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => recipientTax(c, idOf(req))));
  app.put("/api/v1/finance/supplier-invoices/:id/recipient-tax", {
    config: write, schema: { tags, summary: "Steuerschuld des Empfängers festlegen; gebucht wird mit der Freigabe der Rechnung. Verlangt If-Match und eine Freigabe der Steuerberatung für den Fall", params: idParams, body: { type: "object", additionalProperties: false, required: ["recipientTax"], properties: { recipientTax: { ...oneOf(["none", ...RECIPIENT_TAXES]), description: "none = geprüft, keine Steuerschuld" } } } },
  }, async (req) => {
    const p = requirePrincipal(req), { recipientTax: value } = req.body as { recipientTax: string };
    return db.asPrincipal(p, async (c) => {
      const v = (await c.query("SELECT version, recipient_tax FROM supplier_invoice WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!v) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], v.version);
      if (!(await recipientTax(c, idOf(req))).possible) throw new AppError(409, "RECIPIENT_TAX_NONE");
      if (value !== "none") await assertReleased(c, today(), [value]);
      if (value !== v.recipient_tax) {
        await c.query("UPDATE supplier_invoice SET recipient_tax = $2, recipient_tax_by_name = $3, recipient_tax_at = now() WHERE id = $1", [idOf(req), value, await actorName(c, p)]);
        await changeRecipientTax(c, p, idOf(req));
      }
      return recipientTax(c, idOf(req));
    });
  });
  app.get("/api/v1/finance/ledger/vat", { config: read, schema: { tags, summary: "Zahlen zur Umsatzsteuer-Voranmeldung aus den Steuerkonten; Vorbereitung ohne Übermittlung", querystring: range } }, async (req) => {
    const { from, to } = span(req);
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      await active(c);
      const now = await vatFigures(c, from, to);
      const returns = (await c.query(`SELECT id, submitted_on::text AS "submittedOn", reference, note, payable::text, created_by_name AS "createdBy", created_at AS "createdAt" FROM vat_return WHERE period_from = $1 AND period_to = $2 ORDER BY created_at DESC`, [from, to])).rows;
      return { from, to, ...now, checks: await reverseChargeChecks(c, from, to), returns, change: returns[0] ? subtract(now.payable, returns[0].payable) : null };
    });
  });
  app.post("/api/v1/finance/ledger/vat/returns", {
    config: write, schema: { tags, summary: "Festhalten, dass eine Voranmeldung außerhalb dieser Anwendung abgegeben wurde", body: { type: "object", additionalProperties: false, required: ["from", "to", "submittedOn", "payable"], properties: { from: dayType, to: dayType, submittedOn: dayType, payable: money, reference: string(200), note: string(1000) } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { from: string; to: string; submittedOn: string; payable: string; reference?: string; note?: string };
    const issues = [...(b.from.endsWith("-01") && addDays(b.to, 1).endsWith("-01") && b.to > b.from ? [] : [{ field: "to", code: "INVALID_VALUE" }]), ...(b.submittedOn > today() || b.submittedOn < b.from ? [{ field: "submittedOn", code: "INVALID_VALUE" }] : [])];
    if (issues.length) throw validationError(issues);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      await active(c);
      return (await c.query("INSERT INTO vat_return (tenant_id, period_from, period_to, submitted_on, reference, note, payable, figures, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
        [p.tenantId, b.from, b.to, b.submittedOn, b.reference ?? "", b.note ?? "", b.payable, JSON.stringify(await vatFigures(c, b.from, b.to)), await actorName(c, p)])).rows[0];
    }));
  });
}
const percentage = (part: string, whole: string) => divide(multiply([part, "100"]), whole, 1);
