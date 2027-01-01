import { crc32 } from "node:zlib";
import {
  ACCOUNT_SUGGESTIONS, ACCOUNT_TEMPLATES, add, allocate, CHARTS, compare, credit, debit, encodeWindows1252, expandTax, isBalanced, isRecipientTax, isZero, multiply, negate, pairLines, postInvoice, proportion, recipientTaxAmount, recipientTaxDay, recipientTaxRoles, significant, subtract, TAX_KEYS, templateGroup, toCsv, writeExtf,
  type Chart, type InvoiceKind, type InvoicePostingLine, type JournalLine, type TaxTreatment,
} from "@nexora/domain";
import type { FastifyInstance, FastifyReply } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import type { Job } from "../communication/jobs.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day as dayType, idList, idOf, idParams, uuid } from "../rest.ts";
import { loadTenant } from "../scheduling.ts";
import { actorName, exactNumber, hash, oneOf, sendBlob, string, today } from "./base.ts";
import { taxPeriodOn } from "./invoices.ts";

// Optionale doppelte Buchführung: nur anfügen, je Buchung ausgeglichen. Ohne Aktivierung entsteht kein Journal.

export type Line = JournalLine & { accountId?: string; taxKey?: string };
export interface Posting { day: string; documentDate?: string | null; note?: string; source: "invoice" | "supplier_invoice" | "payment" | "manual" | "reversal" | "depreciation" | "bank" | "cash"; sourceId?: string | null; sourceKey?: string; document: string; text: string; reversesId?: string; lines: Line[] }

export const ledgerStart = async (c: Client): Promise<string | null> => (await c.query(`SELECT ledger_from::text AS "from" FROM finance_settings`)).rows[0]?.from ?? null;

/** Schreibt eine Buchung. Vorgänge vor Beginn der Buchführung gehören in die Eröffnungswerte und werden übergangen. */
export async function post(c: Client, p: Principal, x: Posting): Promise<string | null> {
  const start = await ledgerStart(c), lines = significant(x.lines) as Line[];
  if (!start || x.day < start || !lines.length) return null;
  if (!isBalanced(lines)) throw new AppError(409, "JOURNAL_UNBALANCED");
  const accounts = new Map((await c.query("SELECT id, role FROM ledger_account WHERE role <> ''")).rows.map((r) => [r.role as string, r.id as string]));
  const id = (await c.query(
    `INSERT INTO journal_entry (tenant_id, entry_no, posted_on, source_type, source_id, source_key, document, text, reverses_id, created_by_name, document_date, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [p.tenantId, await nextNumber(c, "journal"), x.day, x.source, x.sourceId ?? null, x.sourceKey ?? "", x.document, x.text.slice(0, 200), x.reversesId ?? null, await actorName(c, p), x.documentDate ?? null, x.note ?? ""])).rows[0].id as string;
  for (const [i, l] of lines.entries()) {
    const account = l.accountId ?? accounts.get(l.role) ?? await templateAccount(c, p, l.role);
    if (!account) throw new AppError(409, "LEDGER_ACCOUNT_MISSING");
    await c.query("INSERT INTO journal_line (tenant_id, entry_id, position, account_id, partner_id, cost_center_id, debit, credit, tax_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.tenantId, id, i + 1, account, l.partnerId ?? null, l.costCenterId ?? null, l.debit, l.credit, l.taxKey ?? ""]);
  }
  return id;
}

/** Legt ein Konto des Buchungsschemas an, das es beim Einschalten der Buchführung noch nicht gab. Eine schon vergebene Nummer wird übernommen, wenn sie frei von einer anderen Aufgabe ist. */
async function templateAccount(c: Client, p: Principal, role: string): Promise<string | undefined> {
  const chart = (await c.query("SELECT ledger_chart FROM finance_settings")).rows[0]?.ledger_chart as Chart | null, t = ACCOUNT_TEMPLATES.find((x) => x.role === role);
  if (!chart || !t) return undefined;
  return (await c.query(
    `INSERT INTO ledger_account AS a (tenant_id, role, number, name, type, report_group) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, number) DO UPDATE SET role = excluded.role, report_group = excluded.report_group, active = true, tax_key = '' WHERE a.role = '' AND a.type = excluded.type RETURNING id`,
    [p.tenantId, role, t[chart], t.name, t.type, templateGroup(t)])).rows[0]?.id;
}

const rateRole = (prefix: string, rate: string, none: string) => (isZero(rate) ? none : compare(rate, "10") > 0 ? `${prefix}_19` : `${prefix}_7`);
/** Verteilt nach Gewichten beliebigen Vorzeichens; ohne Gewicht fällt alles auf den ersten Eintrag. */
function share(amount: string, weights: string[]): string[] {
  const size = weights.map((w) => w.replace("-", ""));
  return size.some((w) => !isZero(w)) ? allocate(amount, size) : weights.map((_, i) => (i ? "0.00" : amount));
}

export interface InvoicePosting { id: string; number: string; date: string; partnerId: string; kind: InvoiceKind; gross: string; cash: boolean }
export async function postInvoiceEntry(c: Client, p: Principal, inv: InvoicePosting) {
  if (!(await ledgerStart(c))) return;
  const items = (await c.query("SELECT kind, treatment, tax_category, tax_rate, net_amount, cost_center_id FROM invoice_item WHERE invoice_id = $1 ORDER BY position", [inv.id])).rows;
  const taxes = (await c.query("SELECT category, rate, discount, tax FROM invoice_tax WHERE invoice_id = $1", [inv.id])).rows;
  const advance = (await c.query("SELECT coalesce(o.kind, i.kind) = 'advance' AS advance FROM invoice i LEFT JOIN invoice o ON o.id = i.corrects_id WHERE i.id = $1", [inv.id])).rows[0].advance as boolean;
  const lines: InvoicePostingLine[] = [];
  for (const t of taxes) {
    const group = items.filter((i) => i.tax_category === t.category && compare(i.tax_rate, t.rate) === 0);
    // Der Kopfrabatt mindert nur echte Leistungen, keine Abzüge
    const own = group.filter((i) => i.kind === "item"), parts = own.length ? share(t.discount, own.map((i) => i.net_amount)) : [];
    for (const i of group) {
      const n = own.indexOf(i);
      lines.push({ treatment: i.treatment as TaxTreatment, rate: i.tax_rate, base: n < 0 ? i.net_amount : subtract(i.net_amount, parts[n]!), advance: advance || i.kind === "deduction", costCenterId: i.cost_center_id });
    }
  }
  await post(c, p, { day: inv.date, source: "invoice", sourceId: inv.id, document: inv.number, text: `Rechnung ${inv.number}`, lines: postInvoice(inv.partnerId, inv.gross, lines, taxes, inv.cash) });
}

/** Buchungsanteile einer Eingangsrechnung: Vorsteuer nur bei deutschen Sätzen und Regelbesteuerung, sonst Teil der Kosten. */
async function supplierLines(c: Client, invoiceId: string) {
  const s = (await c.query("SELECT *, invoice_date::text AS day FROM supplier_invoice WHERE id = $1", [invoiceId])).rows[0];
  const sign = s.kind === "credit_note" ? (v: string) => negate(v.replace("-", "")) : (v: string) => v;
  // Konto: eigene Angabe der Position, sonst Warengruppe, sonst Lieferant; ohne alles das Sammelkonto
  const items = (await c.query(
    `SELECT i.net_amount, i.tax_rate, i.cost_center_id, coalesce(x.account_id, g.expense_account_id, h.expense_account_id, f.expense_account_id) AS account_id FROM supplier_invoice_item i LEFT JOIN supplier_invoice_account x ON x.invoice_item_id = i.id
     LEFT JOIN product a ON a.id = i.product_id LEFT JOIN product_group g ON g.id = a.group_id LEFT JOIN product_group h ON h.id = g.parent_id LEFT JOIN partner_finance f ON f.partner_id = $2 WHERE i.invoice_id = $1 ORDER BY i.position`, [invoiceId, s.supplier_id])).rows;
  const deductible = (await taxPeriodOn(c, s.day))?.scheme !== "small_business";
  const taxShares = share(s.tax_total, items.map((i) => multiply([i.net_amount, i.tax_rate])));
  const taxes = new Map<string, string>();
  for (const [n, i] of items.entries()) if (deductible && /^(19|7)(\.0+)?$/.test(i.tax_rate)) { const role = rateRole("input", i.tax_rate, ""); taxes.set(role, add(taxes.get(role) ?? "0", taxShares[n]!)); }
  const gross = sign(s.gross_total), signed = [...taxes].map(([role, tax]) => ({ role, tax: sign(tax) }));
  const cost = subtract(gross, add("0", ...signed.map((t) => t.tax))), costs = items.length ? share(cost, items.map((i) => i.net_amount)) : [cost];
  return { s, gross, deductible, taxes: signed, costs: costs.map((amount, n) => ({ amount, costCenterId: (items[n]?.cost_center_id ?? null) as string | null, accountId: (items[n]?.account_id ?? null) as string | null })) };
}
/** Buchung der vom Empfänger geschuldeten Steuer; ohne Vorsteuerabzug bleibt sie als Aufwand. */
const ACTIVE = "NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id)", TAX_KEY = "tax/";
const activeTax = async (c: Client, id: string) => (await c.query(
  `SELECT e.id, e.posted_on::text AS day, (SELECT sum(l.credit - l.debit)::text FROM journal_line l JOIN ledger_account a ON a.id = l.account_id WHERE l.entry_id = e.id AND a.role LIKE 'tax\\_%') AS tax
   FROM journal_entry e WHERE e.source_type = 'supplier_invoice' AND e.source_id = $1 AND e.source_key LIKE '${TAX_KEY}%' AND ${ACTIVE}`, [id])).rows[0] as { id: string; day: string; tax: string } | undefined;
async function postRecipientTax(c: Client, p: Principal, id: string, known?: string) {
  const { s, deductible, costs } = await supplierLines(c, id);
  if (s.status !== "approved" || !isRecipientTax(s.recipient_tax) || !isZero(s.tax_total)) return;
  const net = s.kind === "credit_note" ? negate(s.net_total.replace("-", "")) : s.net_total;
  const tax = known ?? recipientTaxAmount(net);
  const performed = (await c.query("SELECT greatest(v.service_to, (SELECT max(service_to) FROM supplier_invoice_item WHERE invoice_id = v.id))::text AS day FROM supplier_invoice v WHERE v.id = $1", [id])).rows[0].day as string | null;
  const start = (await ledgerStart(c))!, wanted = recipientTaxDay(s.recipient_tax, s.day, performed), roles = recipientTaxRoles(s.recipient_tax), key = { taxKey: s.recipient_tax as string };
  // Liegt die Rechnung schon in der Buchführung, die Leistung aber davor, gehört die Steuer in den ersten geführten Tag
  const count = (await c.query("SELECT count(*)::int AS n FROM journal_entry WHERE source_type = 'supplier_invoice' AND source_id = $1 AND source_key LIKE $2", [id, `${TAX_KEY}%`])).rows[0].n;
  const parts = share(tax, costs.map((x) => x.amount));
  await post(c, p, {
    day: await openDay(c, wanted < start && s.day >= start ? start : wanted), documentDate: s.day, source: "supplier_invoice", sourceId: id, sourceKey: `${TAX_KEY}${count + 1}`, document: s.supplier_number, text: `Steuerschuld des Empfängers ${s.number}`,
    lines: [...(deductible ? [{ ...debit(roles.input, tax), ...key }] : costs.map((x, i) => ({ ...debit("purchase", parts[i]!, { costCenterId: x.costCenterId }), ...(x.accountId ? { accountId: x.accountId } : {}) }))), { ...credit(roles.tax, tax), ...key }],
  });
}
/** Nach geänderter Entscheidung zur Steuerschuld: bisherige Buchung aufheben und neu buchen. Schon gewährtes Skonto mindert die Grundlage. */
export async function changeRecipientTax(c: Client, p: Principal, id: string) {
  if (!(await ledgerStart(c))) return;
  const active = await activeTax(c, id);
  const discount = (await c.query("SELECT coalesce(sum(a.discount), 0)::text AS n FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id WHERE o.supplier_invoice_id = $1", [id])).rows[0].n as string;
  if (active) {
    // Das Skonto hat die bisherige Steuer schon berichtigt; ein Wechsel ließe diese Berichtigung auf den falschen Konten
    if (!isZero(discount)) throw new AppError(409, "DOCUMENT_IN_USE");
    await reverseEntry(c, p, active.id, await openDay(c, active.day), "Steuerschuld geändert");
  }
  const v = (await c.query("SELECT kind, net_total FROM supplier_invoice WHERE id = $1", [id])).rows[0];
  await postRecipientTax(c, p, id, isZero(discount) ? undefined : recipientTaxAmount(subtract(v.kind === "credit_note" ? negate(v.net_total.replace("-", "")) : v.net_total, discount)));
}
const supplierPosting = (costs: { amount: string; costCenterId: string | null; accountId: string | null }[], taxes: { role: string; tax: string }[], gross: string, partnerId: string): Line[] => [
  ...costs.map((x) => ({ ...debit("purchase", x.amount, { costCenterId: x.costCenterId }), ...(x.accountId ? { accountId: x.accountId } : {}) })), ...taxes.map((t) => debit(t.role, t.tax)), credit("payable", gross, { partnerId })];
export async function postSupplierInvoice(c: Client, p: Principal, id: string) {
  if (!(await ledgerStart(c))) return;
  const status = (await c.query("SELECT status, version FROM supplier_invoice WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!status) return;
  const active = (await c.query("SELECT e.id FROM journal_entry e WHERE e.source_type = 'supplier_invoice' AND e.source_id = $1 AND e.source_key NOT LIKE 'tax/%' AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id)", [id])).rows[0];
  if (status.status === "approved" && !active) {
    const { s, gross, taxes, costs } = await supplierLines(c, id);
    await post(c, p, {
      day: await openDay(c, s.day), source: "supplier_invoice", sourceId: id, sourceKey: String(status.version), document: s.supplier_number, text: `Eingangsrechnung ${s.number}`,
      lines: supplierPosting(costs, taxes, gross, s.supplier_id),
    });
  } else if (status.status !== "approved" && active) await reverseEntry(c, p, active.id, await openDay(c, today()), "Freigabe der Eingangsrechnung zurückgenommen");
  const tax = await activeTax(c, id);
  if (status.status === "approved" && !tax) await postRecipientTax(c, p, id);
  else if (status.status !== "approved" && tax) await reverseEntry(c, p, tax.id, await openDay(c, today()), "Freigabe der Eingangsrechnung zurückgenommen");
}
/** Nach geänderter Kontierung: bisherige Buchung aufheben und neu buchen. Ohne Buchung bleibt es bei der Zuordnung. */
export async function repostSupplierInvoice(c: Client, p: Principal, id: string): Promise<boolean> {
  const { rows } = await c.query("SELECT e.id, e.posted_on::text AS day FROM journal_entry e WHERE e.source_type = 'supplier_invoice' AND e.source_id = $1 AND e.source_key NOT LIKE 'tax/%' ORDER BY e.entry_no", [id]);
  const active = (await c.query("SELECT e.id FROM journal_entry e WHERE e.id = ANY($1) AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id)", [rows.map((r) => r.id)])).rows[0];
  if (!active) return false;
  await reverseEntry(c, p, active.id, await openDay(c, rows.find((r) => r.id === active.id)!.day), "Kontierung geändert");
  const { s, gross, taxes, costs, deductible } = await supplierLines(c, id), tax = deductible ? undefined : await activeTax(c, id);
  // Ohne Vorsteuerabzug liegt die geschuldete Steuer auf denselben Aufwandskonten
  if (tax) { await reverseEntry(c, p, tax.id, await openDay(c, tax.day), "Kontierung geändert"); await postRecipientTax(c, p, id, tax.tax); }
  await post(c, p, {
    day: await openDay(c, s.day), source: "supplier_invoice", sourceId: id, sourceKey: `${s.version}/${rows.length}`, document: s.supplier_number, text: `Eingangsrechnung ${s.number}`,
    lines: supplierPosting(costs, taxes, gross, s.supplier_id),
  });
  return true;
}
/** Belege aus abgeschlossenen Monaten laufen in den ersten offenen Monat. */
export async function openDay(c: Client, day: string): Promise<string> {
  return (await c.query(
    `SELECT CASE WHEN EXISTS (SELECT 1 FROM posting_period WHERE month = date_trunc('month', $1::date) AND status = 'closed')
       THEN (SELECT min(m)::date FROM generate_series(date_trunc('month', $1::date), date_trunc('month', $1::date) + interval '10 years', interval '1 month') m WHERE NOT EXISTS (SELECT 1 FROM posting_period x WHERE x.month = m::date AND x.status = 'closed')) ELSE $1::date END::text AS day`, [day])).rows[0].day;
}
export const onSupplierInvoice = (c: Client, job: Job) => postSupplierInvoice(c, systemPrincipal(job.tenant_id), job.ref_id!);

export interface PostedAllocation { side: "receivable" | "payable"; partnerId: string; invoiceId: string | null; supplierInvoiceId: string | null; amount: string; discount: string; writeOff: string; /** offener Betrag vor dieser Zuordnung */ openBefore: string; total: string; /** Angaben eines übernommenen Postens: Satz, enthaltene Steuer, Istversteuerung */ imported?: { rate: string; tax: string; cash: boolean } | null }
/** Steuer im übernommenen Rest aus dem Satz des Altsystems; ohne Satz bleibt sie unbekannt. */
export const IMPORTED = (o: string) => `CASE WHEN ${o}.import_id IS NOT NULL AND ${o}.tax_rate IS NOT NULL THEN json_build_object('rate', ${o}.tax_rate::text, 'tax', round(${o}.amount * ${o}.tax_rate / (100 + ${o}.tax_rate), 2)::text, 'cash', ${o}.tax_on_payment) END`;
/** Wo das Geld liegt: Bankkonto, Kasse oder unterwegs vom Kartenanbieter */
export type Money = "bank" | "cash" | "card" | "voucher";
const MONEY_ACCOUNT: Record<Money, string> = { bank: "bank", cash: "cash", card: "transit", voucher: "voucher" };
/** Zahlung oder spätere Zuordnung. Noch nicht zugeordnetes Geld steht auf "Zahlungen unterwegs". */
export async function postPaymentEntry(c: Client, p: Principal, x: { id: string; key: string; day: string; reference: string; text: string; bank: string; fee: string; allocations: PostedAllocation[]; money?: Money }) {
  if (!(await ledgerStart(c))) return;
  const lines: Line[] = [debit(MONEY_ACCOUNT[x.money ?? "bank"], subtract(x.bank, x.fee)), debit("bank_fee", x.fee)];
  let rest = x.bank;
  for (const a of x.allocations) {
    const receivable = a.side === "receivable", reduction = add(a.amount, a.discount, a.writeOff);
    rest = receivable ? subtract(rest, a.amount) : add(rest, a.amount);
    lines.push(receivable ? credit("receivable", reduction, { partnerId: a.partnerId }) : debit("payable", reduction, { partnerId: a.partnerId }));
    if (!receivable && !isZero(a.writeOff)) lines.push(credit("purchase_discount", a.writeOff));
    if (receivable) {
      const taxes = a.invoiceId ? (await c.query("SELECT rate, base, tax FROM invoice_tax WHERE invoice_id = $1 ORDER BY rate DESC, category", [a.invoiceId])).rows : a.imported ? [{ rate: a.imported.rate, base: subtract(a.total, a.imported.tax), tax: a.imported.tax }] : [];
      const cash = a.invoiceId ? (await c.query("SELECT accounting FROM invoice WHERE id = $1", [a.invoiceId])).rows[0].accounting === "cash" : !!a.imported?.cash;
      // Skonto und Ausbuchung mindern Entgelt und Steuer im Verhältnis der Rechnung (§ 17 UStG); ob ein Ausfall vorliegt, begründet der Benutzer
      for (const [value, role] of [[a.discount, null], [a.writeOff, "bad_debt"]] as const) {
        if (isZero(value)) continue;
        const parts = taxes.length ? share(value, taxes.map((t) => add(t.base, t.tax))) : [value];
        parts.forEach((part, i) => {
          const t = taxes[i], tax = t && !isZero(t.tax) ? proportion(t.tax, "0.00", part, add(t.base, t.tax)) : "0.00";
          lines.push(debit(role ?? rateRole("discount", t?.rate ?? "0", "discount_0"), subtract(part, tax)), debit(rateRole(cash ? "tax_pending" : "tax", t?.rate ?? "0", "tax_19"), tax));
        });
      }
      // Vereinnahmtes Entgelt: Steuer wird mit der Zahlung fällig
      if (cash && !isZero(a.amount)) {
        const before = subtract(a.total, a.openBefore), after = add(before, a.amount);
        for (const t of taxes.filter((y) => !isZero(y.tax))) {
          const due = proportion(t.tax, before, after, a.total);
          lines.push(debit(rateRole("tax_pending", t.rate, ""), due), credit(rateRole("tax", t.rate, ""), due));
        }
      }
    } else if (!isZero(a.discount)) {
      const known = a.supplierInvoiceId ? await supplierLines(c, a.supplierInvoiceId) : null;
      // Auch der übernommene Posten mindert die Vorsteuer nur bei deutschen Sätzen
      const source = known?.taxes ?? (a.imported && /^(19|7)(\.0+)?$/.test(a.imported.rate) ? [{ role: rateRole("input", a.imported.rate, ""), tax: a.imported.tax }] : []);
      const taxes = source.map((t) => ({ role: t.role, tax: proportion(t.tax, "0.00", a.discount, known?.gross ?? a.total) }));
      lines.push(credit("purchase_discount", subtract(a.discount, add("0", ...taxes.map((t) => t.tax)))), ...taxes.map((t) => credit(t.role, t.tax)));
      // Skonto mindert auch die selbst geschuldete Steuer und ihren Abzug (§ 17 UStG)
      if (known && isRecipientTax(known.s.recipient_tax) && isZero(known.s.tax_total)) {
        const roles = recipientTaxRoles(known.s.recipient_tax), tax = recipientTaxAmount(a.discount), key = { taxKey: known.s.recipient_tax as string };
        lines.push({ ...debit(roles.tax, tax), ...key }, known.deductible ? { ...credit(roles.input, tax), ...key } : credit("purchase_discount", tax));
      }
    }
  }
  lines.push(credit("transit", rest));
  await post(c, p, { day: x.day, source: "payment", sourceId: x.id, sourceKey: x.key, document: x.reference.slice(0, 100), text: x.text, lines: merge(lines) });
}
/** Fasst gleiche Konten einer Buchung zusammen. */
function merge(lines: readonly Line[]): Line[] {
  const sums = new Map<string, Line>();
  for (const l of lines) {
    const key = [l.role, l.partnerId ?? "", l.costCenterId ?? "", l.taxKey ?? ""].join("|"), known = sums.get(key), value = subtract(l.debit, l.credit);
    sums.set(key, { ...debit(l.role, known ? add(subtract(known.debit, known.credit), value) : value, { partnerId: l.partnerId ?? null, costCenterId: l.costCenterId ?? null }), ...(l.taxKey ? { taxKey: l.taxKey } : {}) });
  }
  return [...sums.values()];
}

export async function reverseEntry(c: Client, p: Principal, id: string, day: string, text: string): Promise<string> {
  const entry = (await c.query("SELECT * FROM journal_entry WHERE id = $1", [id])).rows[0];
  if (!entry) throw new AppError(404, "NOT_FOUND");
  if (entry.source_type === "reversal" || (await c.query("SELECT 1 FROM journal_entry WHERE reverses_id = $1", [id])).rowCount) throw new AppError(409, "STATE_INVALID");
  const lines = (await c.query("SELECT account_id, partner_id, cost_center_id, debit, credit, tax_key FROM journal_line WHERE entry_id = $1 ORDER BY position", [id])).rows;
  const result = await post(c, p, { day, source: "reversal", sourceId: id, document: entry.document, text: `Storno Nr. ${entry.entry_no}: ${text}`, reversesId: id, lines: lines.map((l) => ({ role: "", accountId: l.account_id, partnerId: l.partner_id, costCenterId: l.cost_center_id, debit: l.credit, credit: l.debit, taxKey: l.tax_key })) });
  if (!result) throw new AppError(409, "LEDGER_OFF");
  return result;
}

/** Schaltet die Buchführung ein: Konten anlegen und vorhandene Vorgänge ab dem Beginn nachbuchen. */
async function activate(c: Client, p: Principal, chart: Chart, from: string) {
  await c.query("UPDATE finance_settings SET ledger_chart = $1, ledger_from = $2", [chart, from]);
  for (const a of ACCOUNT_TEMPLATES) await c.query("INSERT INTO ledger_account (tenant_id, role, number, name, type, report_group) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, a.role, a[chart], a.name, a.type, templateGroup(a)]);
  for (const a of ACCOUNT_SUGGESTIONS) await c.query("INSERT INTO ledger_account (tenant_id, number, name, type, report_group, tax_key) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, a[chart], a.name, a.type, a.group, a.taxKey ?? ""]);
  const invoices = (await c.query("SELECT id, number, invoice_date::text AS date, partner_id, kind, gross_total, accounting FROM invoice WHERE status = 'issued' AND invoice_date >= $1 ORDER BY invoice_date, number", [from])).rows;
  for (const i of invoices) await postInvoiceEntry(c, p, { id: i.id, number: i.number, date: i.date, partnerId: i.partner_id, kind: i.kind, gross: i.gross_total, cash: i.accounting === "cash" });
  for (const s of (await c.query("SELECT id FROM supplier_invoice WHERE status = 'approved' AND invoice_date >= $1 ORDER BY invoice_date, number", [from])).rows) await postSupplierInvoice(c, p, s.id);
  // Zahlungen samt Zuordnungen in ihrer damaligen Reihenfolge; der offene Betrag davor ergibt sich aus den späteren Minderungen
  const payments = (await c.query("SELECT id, kind, paid_on::text AS day, amount, fee_amount, reference FROM payment WHERE paid_on >= $1 ORDER BY paid_on, created_at", [from])).rows;
  for (const x of payments) {
    const allocations = (await c.query(
      `SELECT o.side, o.partner_id AS "partnerId", o.invoice_id AS "invoiceId", o.supplier_invoice_id AS "supplierInvoiceId", a.amount, a.discount, a.write_off AS "writeOff", o.amount AS total, ${IMPORTED("o")} AS imported,
              (o.amount - coalesce((SELECT sum(y.amount + y.discount + y.write_off) FROM payment_allocation y WHERE y.open_item_id = o.id AND (y.created_at, y.id) < (a.created_at, a.id)), 0))::text AS "openBefore"
       FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id WHERE a.payment_id = $1 ORDER BY a.created_at, a.id`, [x.id])).rows as PostedAllocation[];
    await postPaymentEntry(c, p, { id: x.id, key: "", day: x.day, reference: x.reference, text: "Zahlung", bank: x.amount, fee: x.fee_amount, allocations });
  }
}

// ── Auswertung und Dateien ──

const JOURNAL = `SELECT e.entry_no AS no, e.posted_on::text AS day, e.document, e.text, e.source_type AS source, e.document_date::text AS "documentDate", l.tax_key AS "taxKey", e.created_at AS "createdAt", e.created_by_name AS "createdBy", l.debit, l.credit, a.number AS account, a.name AS "accountName", a.role,
  b.name AS partner, coalesce(CASE a.role WHEN 'receivable' THEN b.customer_number WHEN 'payable' THEN b.supplier_number END, '') AS "partnerAccount", coalesce(k.code, '') AS "costCenter", e.id AS "entryId"
  FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id LEFT JOIN business_partner b ON b.id = l.partner_id LEFT JOIN cost_center k ON k.id = l.cost_center_id
  WHERE e.posted_on BETWEEN $1 AND $2 ORDER BY e.entry_no, l.position`;
export const balances = async (c: Client, from: string, to: string) => (await c.query(
  `SELECT a.id, a.number, a.name, a.type, coalesce(sum(l.debit - l.credit) FILTER (WHERE e.posted_on < $1), 0)::text AS opening, coalesce(sum(l.debit) FILTER (WHERE e.posted_on >= $1), 0)::text AS debit,
          coalesce(sum(l.credit) FILTER (WHERE e.posted_on >= $1), 0)::text AS credit, coalesce(sum(l.debit - l.credit), 0)::text AS closing
   FROM ledger_account a JOIN journal_line l ON l.account_id = a.id JOIN journal_entry e ON e.id = l.entry_id WHERE e.posted_on <= $2 GROUP BY a.id ORDER BY a.number`, [from, to])).rows as { number: string; name: string; type: string; opening: string; debit: string; credit: string; closing: string }[];
const de = (v: string) => v.replace(".", ",");
const BOM = "\ufeff";
const csv = (rows: string[][]) => Buffer.from(BOM + toCsv(rows), "utf8");

/** ZIP ohne Kompression: Belege sind bereits verdichtet, und der Aufbau bleibt nachprüfbar. */
export function zipFiles(files: { name: string; content: Buffer }[], at: Date): Buffer {
  const body: Buffer[] = [], directory: Buffer[] = [];
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1), date = ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"), common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(0, 4); common.writeUInt16LE(time, 6); common.writeUInt16LE(date, 8);
    common.writeUInt32LE(crc32(f.content), 10); common.writeUInt32LE(f.content.length, 14); common.writeUInt32LE(f.content.length, 18); common.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, name, f.content]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, name]));
    body.push(local);
    offset += local.length;
  }
  const index = Buffer.concat(directory), end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4); end.writeUInt16LE(files.length, 6); end.writeUInt32LE(index.length, 8); end.writeUInt32LE(offset, 12);
  return Buffer.concat([...body, index, Buffer.from("PK\x05\x06", "latin1"), end]);
}

const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
/** Ausgewählte festgeschriebene Belege als eine Datei. Ohne einen einzigen fertigen Beleg gibt es nichts zu laden. */
export function pdfCollection(reply: FastifyReply, title: string, files: { name: string; content: Buffer }[]) {
  if (!files.length) throw new AppError(404, "NOT_FOUND");
  const safe = files.map((f) => ({ name: f.name.replace(/[^\p{L}\p{N}. _-]/gu, "_"), content: f.content }));
  return sendBlob(reply, { name: `${title}_${today()}.zip`, mime: "application/zip", content: zipFiles(safe, new Date()) });
}
/** Tabellen des Prüfexports: Rechnungen, Positionen, Zahlungen, Journal, Salden. Auch Teil des Prüfexports der Dokumentenablage. */
export async function auditTables(c: Client, from: string, to: string): Promise<{ name: string; content: Buffer }[]> {
  const files: { name: string; content: Buffer }[] = [];
  const table = async (name: string, sql: string, header: string[], numbers: string[] = []) => {
    const { rows, fields } = await c.query(sql, [from, to]);
    files.push({ name: `${name}.csv`, content: csv([header, ...rows.map((r) => fields.map((f) => { const v = r[f.name]; return v === null ? "" : v instanceof Date ? v.toISOString() : numbers.includes(f.name) ? de(String(v)) : String(v); }))]) });
  };
  await table("rechnungen", `SELECT i.number, i.kind, i.invoice_date::text AS date, b.number AS partner, i.buyer ->> 'name' AS buyer, i.net_total AS net, i.tax_total AS tax, i.gross_total AS gross, i.due_on::text AS due, o.number AS corrects, i.issued_at AS at, i.issued_by_name AS by, s.hash
    FROM invoice i JOIN business_partner b ON b.id = i.partner_id JOIN invoice_seal s ON s.invoice_id = i.id LEFT JOIN invoice o ON o.id = i.corrects_id WHERE i.invoice_date BETWEEN $1 AND $2 ORDER BY s.chain_no`,
  ["Nummer", "Art", "Datum", "Partner", "Empfänger", "Netto", "Steuer", "Brutto", "Fällig", "Bezug", "Festgeschrieben", "Durch", "Siegel"], ["net", "tax", "gross"]);
  await table("rechnungspositionen", `SELECT i.number, x.position, x.name, x.quantity, x.unit, x.unit_price AS price, x.discount_percent AS discount, x.net_amount AS net, x.treatment, x.tax_rate AS rate, x.tax_rule AS rule, x.tax_rules_version AS version, x.tax_reason AS reason, x.tax_decided_by_name AS by
    FROM invoice_item x JOIN invoice i ON i.id = x.invoice_id WHERE i.status = 'issued' AND i.invoice_date BETWEEN $1 AND $2 ORDER BY i.number, x.position`,
  ["Nummer", "Position", "Bezeichnung", "Menge", "Einheit", "Einzelpreis", "Rabatt %", "Netto", "Behandlung", "Steuersatz", "Regel", "Regelstand", "Begründung", "Entschieden durch"], ["quantity", "price", "discount", "net", "rate"]);
  await table("zahlungen", `SELECT p.paid_on::text AS day, p.kind, b.name AS partner, p.amount, p.fee_amount AS fee, p.reference, o.number AS document, a.amount AS allocated, a.discount, a.write_off AS written, a.note, p.created_by_name AS by
    FROM payment p LEFT JOIN business_partner b ON b.id = p.partner_id LEFT JOIN payment_allocation a ON a.payment_id = p.id LEFT JOIN open_item o ON o.id = a.open_item_id WHERE p.paid_on BETWEEN $1 AND $2 ORDER BY p.paid_on, p.created_at, a.created_at`,
  ["Datum", "Art", "Partner", "Betrag", "Entgelt", "Verwendungszweck", "Beleg", "Zugeordnet", "Skonto", "Ausgebucht", "Bemerkung", "Erfasst durch"], ["amount", "fee", "allocated", "discount", "written"]);
  const journal = (await c.query(JOURNAL, [from, to])).rows;
  files.push({ name: "journal.csv", content: csv([["Nr.", "Buchungstag", "Beleg", "Text", "Konto", "Bezeichnung", "Personenkonto", "Partner", "Kostenstelle", "Soll", "Haben", "Erfasst am", "Erfasst durch"],
    ...journal.map((l) => [String(l.no), l.day, l.document, l.text, l.account, l.accountName, l.partnerAccount, l.partner ?? "", l.costCenter, de(l.debit), de(l.credit), l.createdAt.toISOString(), l.createdBy])]) });
  await table("belegbilder", `SELECT r.number, r.receipt_date::text AS date, r.seller, r.document_no AS document, r.amount, r.file_name AS file, r.sha256, e.entry_no AS entry, r.created_at AS at, r.created_by_name AS by
    FROM receipt_entry x JOIN receipt r ON r.id = x.receipt_id JOIN journal_entry e ON e.id = x.entry_id WHERE e.posted_on BETWEEN $1 AND $2 ORDER BY e.entry_no, r.number`,
  ["Beleg", "Belegdatum", "Aussteller", "Belegnummer", "Betrag", "Datei", "SHA-256", "Buchung Nr.", "Abgelegt", "Durch"], ["amount"]);
  files.push({ name: "summen-salden.csv", content: csv([["Konto", "Bezeichnung", "Anfangssaldo", "Soll", "Haben", "Endsaldo"], ...(await balances(c, from, to)).map((b) => [b.number, b.name, de(b.opening), de(b.debit), de(b.credit), de(b.closing)])]) });
  return files;
}
async function auditExport(c: Client, p: Principal, from: string, to: string): Promise<Buffer> {
  const size = (await c.query("SELECT coalesce(sum(f.size), 0)::float8 AS n FROM invoice i JOIN finance_file f ON f.id IN (i.pdf_file_id, i.xml_file_id) WHERE i.status = 'issued' AND i.invoice_date BETWEEN $1 AND $2", [from, to])).rows[0].n as number;
  if (size > MAX_EXPORT_BYTES) throw new AppError(422, "EXPORT_TOO_LARGE");
  const files = await auditTables(c, from, to);
  for (const f of (await c.query("SELECT f.name, f.content, f.mime FROM invoice i JOIN finance_file f ON f.id IN (i.pdf_file_id, i.xml_file_id) WHERE i.status = 'issued' AND i.invoice_date BETWEEN $1 AND $2 ORDER BY i.number, f.mime", [from, to])).rows)
    files.push({ name: `belege/${f.name.replace(/[^\p{L}\p{N}. _-]/gu, "_")}`, content: f.content });
  const tenant = await loadTenant(c, p);
  files.push({ name: "LIESMICH.txt", content: Buffer.from(`Export aus Nexora One für ${tenant.name}\nZeitraum ${from} bis ${to}, erstellt ${new Date().toISOString()}\n\nCSV: UTF-8, Semikolon, Dezimalkomma. pruefsummen.csv enthält SHA-256 je Datei.\nDies ist ein Datenexport in eigenem Aufbau, kein amtliches Austauschformat.\n`, "utf8") });
  files.push({ name: "pruefsummen.csv", content: csv([["Datei", "SHA-256"], ...files.map((f) => [f.name, hash(f.content)])]) });
  return zipFiles(files, new Date());
}

export interface EntryInput { postedOn: string; documentDate?: string | null; document?: string; text: string; note?: string; lines: { accountId: string; debit: string; credit: string; partnerId?: string | null; costCenterId?: string | null; taxKey?: string }[] }
const nullableId = { ...uuid, type: ["string", "null"] } as const;
export const entryLines = (min: number) => ({ type: "array", minItems: min, maxItems: 200, items: { type: "object", additionalProperties: false, required: ["accountId", "debit", "credit"], properties: { accountId: uuid, debit: exactNumber(2), credit: exactNumber(2), partnerId: nullableId, costCenterId: nullableId, taxKey: oneOf(["", ...TAX_KEYS]) } } });
const entryBody = {
  type: "object", additionalProperties: false, required: ["postedOn", "text", "lines"], properties: { postedOn: dayType, documentDate: { ...dayType, type: ["string", "null"] }, document: string(100), text: { type: "string", minLength: 1, maxLength: 200 }, note: string(1000), lines: entryLines(1) },
};
/** Prüft die Zeilen einer manuellen Buchung und löst Steuerschlüssel auf. */
export async function manualLines(c: Client, b: EntryInput): Promise<Line[]> {
  const accounts = new Map((await c.query("SELECT id, role, active, cost_center_required FROM ledger_account")).rows.map((a) => [a.id as string, a as { id: string; role: string; active: boolean; cost_center_required: boolean }]));
  const issues: { field: string; code: string }[] = [], small = (await taxPeriodOn(c, b.postedOn))?.scheme === "small_business";
  for (const [i, l] of b.lines.entries()) {
    const a = accounts.get(l.accountId), at = (field: string) => `lines/${i}/${field}`;
    if (!a) issues.push({ field: at("accountId"), code: "REFERENCE_INVALID" });
    else if (!a.active) issues.push({ field: at("accountId"), code: "ACCOUNT_INACTIVE" });
    else {
      // Ohne Partner ließe sich das Sammelkonto nicht mehr mit den offenen Posten abstimmen
      if (["receivable", "payable"].includes(a.role) && !l.partnerId) issues.push({ field: at("partnerId"), code: "PARTNER_REQUIRED" });
      if (a.cost_center_required && !l.costCenterId) issues.push({ field: at("costCenterId"), code: "COST_CENTER_REQUIRED" });
      if (l.taxKey && a.role) issues.push({ field: at("taxKey"), code: "TAX_KEY_ACCOUNT" });
    }
    if (l.taxKey && small) issues.push({ field: at("taxKey"), code: "TAX_KEY_SMALL_BUSINESS" });
    if (l.debit.startsWith("-") || l.credit.startsWith("-") || isZero(l.debit) === isZero(l.credit)) issues.push({ field: at("debit"), code: "INVALID_VALUE" });
  }
  if (issues.length) throw validationError(issues);
  const byRole = new Map([...accounts.values()].filter((a) => a.role).map((a) => [a.role, a.id]));
  return expandTax(b.lines).map(({ role, accountId, ...l }) => {
    const id = accountId ?? byRole.get(role);
    if (!id) throw new AppError(409, "LEDGER_ACCOUNT_MISSING");
    return { ...l, role: "", accountId: id };
  });
}

const range = { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: dayType, to: dayType } } as const;
export function ledgerRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"];
  const span = (req: { query: unknown }) => { const q = req.query as { from: string; to: string }; if (q.to < q.from) throw validationError([{ field: "to", code: "INVALID_VALUE" }]); return q; };

  app.post("/api/v1/finance/ledger/activate", {
    config: write, schema: { tags, summary: "Doppelte Buchführung einschalten; Kontenplan und Beginn sind danach fest. Verlangt If-Match der Finanzeinstellungen", body: { type: "object", additionalProperties: false, required: ["chart", "from"], properties: { chart: oneOf(CHARTS), from: dayType } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { chart, from } = req.body as { chart: Chart; from: string };
    if (!from.endsWith("-01")) throw validationError([{ field: "from", code: "INVALID_VALUE" }]);
    await db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT version, ledger_chart FROM finance_settings FOR UPDATE")).rows[0];
      assertVersion(req.headers["if-match"], s.version);
      if (s.ledger_chart) throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM open_item WHERE import_id IS NOT NULL AND amount <> 0 AND document_date >= $1 LIMIT 1", [from])).rowCount) throw new AppError(409, "LEDGER_IMPORTED_ITEMS");
      await activate(c, p, chart, from);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/finance/ledger/balances", { config: read, schema: { tags, summary: "Summen- und Saldenliste", querystring: range } }, async (req) => { const { from, to } = span(req); return db.asPrincipal(requirePrincipal(req), async (c) => ({ value: await balances(c, from, to) })); });
  app.get("/api/v1/finance/ledger/journal", { config: read, schema: { tags, summary: "Journal eines Zeitraums, höchstens 2000 Zeilen", querystring: range } }, async (req) => {
    const { from, to } = span(req);
    return db.asPrincipal(requirePrincipal(req), async (c) => { const { rows } = await c.query(`${JOURNAL} LIMIT 2001`, [from, to]); return { more: rows.length > 2000, value: rows.slice(0, 2000) }; });
  });
  app.post("/api/v1/finance/ledger/journal", { config: write, schema: { tags, summary: "Manuelle Buchung; Soll und Haben müssen aufgehen, Zeilen mit Steuerschlüssel sind brutto", body: entryBody } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as EntryInput;
    const id = await db.asPrincipal(p, async (c) => post(c, p, { day: b.postedOn, documentDate: b.documentDate ?? null, note: b.note ?? "", source: "manual", document: b.document ?? "", text: b.text, lines: await manualLines(c, b) }));
    if (!id) throw new AppError(409, "LEDGER_OFF");
    return reply.code(201).send({ id });
  });
  app.post("/api/v1/finance/ledger/journal/preview", { config: read, schema: { tags, summary: "Zeigt, welche Zeilen eine manuelle Buchung ergibt; bucht nichts", body: entryBody } }, async (req) => {
    const b = req.body as EntryInput;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const lines = await manualLines(c, b), names = new Map((await c.query("SELECT id, number, name FROM ledger_account")).rows.map((a) => [a.id as string, a as { number: string; name: string }]));
      const debits = add("0", ...lines.map((l) => l.debit)), credits = add("0", ...lines.map((l) => l.credit));
      return { lines: lines.map((l) => ({ ...l, number: names.get(l.accountId!)?.number ?? "", name: names.get(l.accountId!)?.name ?? "" })), debit: debits, credit: credits, difference: subtract(debits, credits) };
    });
  });
  app.post("/api/v1/finance/ledger/journal/:id/reverse", { config: write, schema: { tags, summary: "Buchung durch eine Gegenbuchung aufheben", params: idParams, body: { type: "object", additionalProperties: false, required: ["postedOn", "reason"], properties: { postedOn: dayType, reason: { type: "string", minLength: 3, maxLength: 120 } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { postedOn: string; reason: string };
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => {
      // Beleg- und Zahlungsbuchungen folgen ihrem Vorgang; sonst liefen Posten und Journal auseinander
      if ((await c.query("SELECT source_type FROM journal_entry WHERE id = $1", [idOf(req)])).rows[0]?.source_type !== "manual") throw new AppError(409, "JOURNAL_SOURCE");
      return reverseEntry(c, p, idOf(req), b.postedOn, b.reason);
    }) });
  });

  app.get("/api/v1/finance/exports/datev", { config: read, schema: { tags, summary: "Buchungsstapel als EXTF-Datei nach öffentlich beschriebenem Aufbau; der Import in DATEV ist nicht geprüft", querystring: range } }, async (req, reply) => {
    const p = requirePrincipal(req), { from, to } = span(req);
    if (from.slice(0, 4) !== to.slice(0, 4)) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
    const content = await db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT ledger_chart, consultant_number, client_number FROM finance_settings")).rows[0];
      if (!s.ledger_chart) throw new AppError(409, "LEDGER_OFF");
      if (!s.consultant_number || !s.client_number) throw new AppError(409, "DATEV_NUMBERS");
      const lines = (await c.query(JOURNAL, [from, to])).rows, entries = new Map<string, typeof lines>();
      for (const l of lines) entries.set(l.entryId, [...(entries.get(l.entryId) ?? []), l]);
      const rows = [...entries.values()].flatMap((e) => pairLines(e).map((x) => ({
        amount: x.amount, debitAccount: x.debit.partnerAccount || x.debit.account, creditAccount: x.credit.partnerAccount || x.credit.account, day: x.debit.day, document: x.debit.document, text: x.debit.text, costCenter: x.debit.costCenter || x.credit.costCenter, plain: true,
      })));
      const locked = !(await c.query("SELECT 1 FROM generate_series(date_trunc('month', $1::date), $2::date, interval '1 month') m WHERE NOT EXISTS (SELECT 1 FROM posting_period x WHERE x.month = m::date AND x.status = 'closed')", [from, to])).rowCount;
      await audit(c, p.tenantId, p.userId, "export", "journal_entry", null, { from: { new: from }, to: { new: to } });
      return Buffer.from(encodeWindows1252(writeExtf({ createdAt: new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 17), consultant: s.consultant_number, client: s.client_number, fiscalYearStart: `${from.slice(0, 4)}-01-01`, accountLength: 4, from, to, name: `Nexora ${from.slice(0, 7)}`, locked }, rows)));
    });
    return sendBlob(reply, { name: `EXTF_Buchungsstapel_${from}_${to}.csv`, mime: "text/csv; charset=windows-1252", content });
  });
  app.get("/api/v1/finance/exports/invoices", { config: { permission: "invoice.internal" }, schema: { tags, summary: "Festgeschriebene Rechnungen als PDF in einer ZIP-Datei, höchstens 100; Entwürfe bleiben außen vor", querystring: idList } }, async (req, reply) => {
    const p = requirePrincipal(req), ids = (req.query as { ids: string }).ids.split(",");
    return pdfCollection(reply, "Rechnungen", await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("SELECT f.id, f.name, f.size FROM invoice i JOIN finance_file f ON f.id = i.pdf_file_id WHERE i.id = ANY($1::uuid[]) AND i.status = 'issued' ORDER BY i.number", [ids]);
      if (rows.reduce((sum, f) => sum + f.size, 0) > MAX_EXPORT_BYTES) throw new AppError(422, "EXPORT_TOO_LARGE");
      if (rows.length) await audit(c, p.tenantId, p.userId, "export", "invoice", null, { files: { new: rows.length } });
      return (await c.query("SELECT f.name, f.content FROM finance_file f WHERE f.id = ANY($1::uuid[]) ORDER BY f.name", [rows.map((f) => f.id)])).rows;
    }));
  });
  app.get("/api/v1/finance/exports/audit", { config: read, schema: { tags, summary: "Prüfexport als ZIP: Belege, Positionen, Zahlungen, Journal, Salden und Prüfsummen", querystring: range } }, async (req, reply) => {
    const p = requirePrincipal(req), { from, to } = span(req);
    const content = await db.asPrincipal(p, async (c) => { await audit(c, p.tenantId, p.userId, "export", "invoice", null, { from: { new: from }, to: { new: to } }); return auditExport(c, p, from, to); });
    return sendBlob(reply, { name: `Pruefexport_${from}_${to}.zip`, mime: "application/zip", content });
  });
}
