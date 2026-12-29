import {
  add, allowedDiscount, compare, decodeCsv, decodeXml, entryKeys, isZero, negate, parseXml, readBankCsv, readCamt053, sepaText, subtract, suggestMatches, writePain001, writePain008,
  type BankEntry, type Issue, type OpenItemInfo,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { syncTopUps } from "../contracts/topup.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { actorName, bodyBuffer, exactNumber, hash, loadBlob, oneOf, sendBlob, storeBlob, string, today } from "./base.ts";
import { day } from "./documents.ts";
import { IMPORTED, postPaymentEntry, type Money, type PostedAllocation } from "./ledger.ts";
import { autoBooking, bookSure } from "./quickbooking.ts";

// Offene Posten, Zahlungen, Kontoauszüge und SEPA-Dateien. Offene Beträge ändert allein apply_allocation in der Datenbank.

export interface AllocationInput { openItemId: string; amount: string; discount?: string; writeOff?: string; note?: string }
interface PaymentInput {
  kind: "payment" | "refund" | "chargeback" | "clearing"; partnerId: string | null; bankAccountId?: string | null; bankTransactionId?: string | null; paidOn: string; amount: string; fee?: string; reference?: string; reversesId?: string;
  /** Zahlung an der Kasse; ohne Angabe Bankkonto */ money?: Money; cashReceiptId?: string | null;
  allocations: AllocationInput[]; /** Rest als Guthaben des Partners führen */ onAccount?: boolean;
}
interface OpenItemRow { id: string; side: "receivable" | "payable"; kind: string; partner_id: string; invoice_id: string | null; supplier_invoice_id: string | null; number: string; amount: string; open_amount: string; discount_day: string | null; discount_percent: string; due: string; payment_blocked: boolean; imported: PostedAllocation["imported"] }

/** Sperrt Posten immer in derselben Reihenfolge, damit gleichzeitige Zuordnungen warten statt sich zu blockieren. */
async function lockItems(c: Client, ids: string[]): Promise<Map<string, OpenItemRow>> {
  const { rows } = await c.query(`SELECT *, discount_on::text AS discount_day, due_on::text AS due, ${IMPORTED("open_item")} AS imported FROM open_item WHERE id = ANY($1) ORDER BY id FOR UPDATE`, [ids]);
  if (rows.length !== new Set(ids).size) throw new AppError(409, "REFERENCE_INVALID");
  return new Map(rows.map((r) => [r.id, r]));
}
const nonZero = (v: string | undefined) => v !== undefined && !isZero(v);

/** Ordnet zu und liefert die Angaben für das Journal. */
async function allocateTo(c: Client, p: Principal, paymentId: string, paidOn: string, list: AllocationInput[], checked: boolean): Promise<PostedAllocation[]> {
  const items = await lockItems(c, list.map((a) => a.openItemId)), issues: Issue[] = [], posted: PostedAllocation[] = [];
  list.forEach((a, i) => {
    const item = items.get(a.openItemId)!;
    if (!checked || a.note?.trim()) return;
    if (nonZero(a.writeOff)) issues.push({ field: `allocations/${i}/note`, code: "WRITE_OFF_REASON" });
    // Skonto nach Fristablauf oder über den vereinbarten Satz hinaus ist eine Kulanzentscheidung
    const allowed = allowedDiscount({ amount: item.amount, open: item.open_amount, discountOn: item.discount_day, discountPercent: item.discount_percent }, paidOn);
    if (nonZero(a.discount) && compare(a.discount!, allowed) > 0) issues.push({ field: `allocations/${i}/note`, code: "DISCOUNT_REASON" });
  });
  if (issues.length) throw validationError(issues);
  for (const a of [...list].sort((x, y) => x.openItemId.localeCompare(y.openItemId))) {
    const item = items.get(a.openItemId)!, amount = a.amount, discount = a.discount ?? "0", writeOff = a.writeOff ?? "0";
    await c.query("INSERT INTO payment_allocation (tenant_id, payment_id, open_item_id, amount, discount, write_off, note) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, paymentId, item.id, amount, discount, writeOff, a.note?.trim() ?? ""]);
    posted.push({ side: item.side, partnerId: item.partner_id, invoiceId: item.invoice_id, supplierInvoiceId: item.supplier_invoice_id, amount, discount, writeOff, openBefore: item.open_amount, total: item.amount, imported: item.imported });
    item.open_amount = subtract(item.open_amount, add(amount, discount, writeOff));
    // Ein eingereichter Zahllauf ist für diesen Posten erledigt
    await c.query("UPDATE payment_run_item x SET active = false FROM payment_run r WHERE r.id = x.run_id AND r.status = 'exported' AND x.active AND x.open_item_id = $1", [item.id]);
  }
  // Bezahltes Guthaben erreicht das Vertragskonto in derselben Transaktion, eine Rückgabe nimmt es zurück
  const invoices = posted.flatMap((a) => (a.side === "receivable" && a.invoiceId ? [a.invoiceId] : []));
  if (invoices.length) await syncTopUps(c, p, invoices, { day: paidOn, document: { type: "payment", id: paymentId, label: `Zahlung ${day(paidOn)}` } });
  return posted;
}

export async function recordPayment(c: Client, p: Principal, d: PaymentInput): Promise<string> {
  if (d.paidOn > today()) throw validationError([{ field: "paidOn", code: "INVALID_VALUE" }]);
  const { rows } = await c.query(
    `INSERT INTO payment (tenant_id, kind, partner_id, bank_account_id, bank_transaction_id, paid_on, amount, fee_amount, reverses_id, reference, created_by_name, money, cash_receipt_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [p.tenantId, d.kind, d.partnerId, d.bankAccountId ?? null, d.bankTransactionId ?? null, d.paidOn, d.amount, d.fee ?? "0", d.reversesId ?? null, d.reference?.trim() ?? "", await actorName(c, p), d.money ?? "bank", d.cashReceiptId ?? null]);
  const id = rows[0].id as string;
  const posted = await allocateTo(c, p, id, d.paidOn, d.allocations, d.kind === "payment" || d.kind === "refund");
  if (d.onAccount) posted.push(...await toAccount(c, p, id, d));
  await postPaymentEntry(c, p, { id, key: "", day: d.paidOn, reference: d.reference ?? "", text: { payment: "Zahlung", refund: "Erstattung", chargeback: "Rückgabe einer Zahlung", clearing: "Verrechnung" }[d.kind], bank: d.amount, fee: d.fee ?? "0", allocations: posted, money: d.money ?? "bank" });
  return id;
}
/** Führt den nicht zugeordneten Rest als Guthaben: Eingang bei Kunden, Ausgang bei Lieferanten. */
async function toAccount(c: Client, p: Principal, paymentId: string, d: Pick<PaymentInput, "partnerId" | "paidOn">): Promise<PostedAllocation[]> {
  const pay = (await c.query("SELECT amount - allocated_amount AS rest FROM payment WHERE id = $1", [paymentId])).rows[0];
  if (isZero(pay.rest)) return [];
  if (!d.partnerId) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
  const side = pay.rest.startsWith("-") ? "payable" : "receivable", amount = pay.rest.replace("-", "");
  const item = (await c.query("INSERT INTO open_item (tenant_id, side, kind, partner_id, number, document_date, due_on, amount, open_amount) VALUES ($1,$2,'on_account',$3,$4,$5,$5,0,0) RETURNING id", [p.tenantId, side, d.partnerId, `Guthaben ${day(d.paidOn)}`, d.paidOn])).rows[0].id;
  return allocateTo(c, p, paymentId, d.paidOn, [{ openItemId: item, amount }], false);
}
/** Verrechnet Forderung und Guthaben desselben Partners bis zum kleineren Betrag. */
export async function clearItems(c: Client, p: Principal, d: { partnerId: string; debitId: string; creditId: string; day: string; reference: string }): Promise<string | null> {
  const items = await lockItems(c, [d.debitId, d.creditId]), a = items.get(d.debitId)!, b = items.get(d.creditId)!;
  const credit = negate(b.open_amount), amount = compare(a.open_amount, credit) <= 0 ? a.open_amount : credit;
  if (compare(amount, "0") <= 0) return null;
  return recordPayment(c, p, { kind: "clearing", partnerId: d.partnerId, paidOn: d.day, amount: "0", reference: d.reference, allocations: [{ openItemId: a.id, amount }, { openItemId: b.id, amount: negate(amount) }] });
}

/** Rückgabe durch die Bank (z. B. Rücklastschrift): hebt alle Zuordnungen der ursprünglichen Zahlung auf. */
/** Zahlungen sind nur anfügbar; eine Zeilensperre würde das Änderungsrecht verlangen */
const lockPayment = (c: Client, p: Principal, id: string) => c.query("SELECT pg_advisory_xact_lock(hashtextextended('payment' || $1::uuid || $2::uuid, 0))", [p.tenantId, id]);

export async function chargeback(c: Client, p: Principal, paymentId: string, d: { returnedOn: string; fee: string; reason: string; bankTransactionId?: string | null; /** Stornobeleg der Kasse */ cashReceiptId?: string }): Promise<string> {
  await lockPayment(c, p, paymentId);
  const x = (await c.query("SELECT * FROM payment WHERE id = $1", [paymentId])).rows[0];
  if (!x) throw new AppError(404, "NOT_FOUND");
  if (x.kind !== "payment" || (await c.query("SELECT 1 FROM payment WHERE reverses_id = $1", [paymentId])).rowCount) throw new AppError(409, "STATE_INVALID");
  // Was die Kasse gebucht hat, nimmt nur ein Storno an der Kasse zurück
  if ((x.money !== "bank") !== !!d.cashReceiptId) throw new AppError(409, "CASH_PAYMENT_FIXED");
  return recordPayment(c, p, {
    money: x.money, cashReceiptId: d.cashReceiptId ?? null, kind: "chargeback", partnerId: x.partner_id, bankAccountId: x.bank_account_id, bankTransactionId: d.bankTransactionId ?? null, paidOn: d.returnedOn, amount: negate(x.amount), fee: d.fee, reference: d.reason, reversesId: paymentId,
    allocations: await netAllocations(c, paymentId, d.reason),
  });
}
/** Gegenbeträge zu allen noch wirksamen Zuordnungen einer Zahlung */
const netAllocations = async (c: Client, paymentId: string, note: string): Promise<AllocationInput[]> => (await c.query(
  `SELECT open_item_id AS "openItemId", (-sum(amount))::text AS amount, (-sum(discount))::text AS discount, (-sum(write_off))::text AS "writeOff" FROM payment_allocation WHERE payment_id = $1
   GROUP BY open_item_id HAVING sum(amount) <> 0 OR sum(discount) <> 0 OR sum(write_off) <> 0`, [paymentId])).rows.map((r) => ({ ...r, note }));

const PAYMENT = `SELECT p.id, p.kind, p.partner_id AS "partnerId", b.name AS "partnerName", p.paid_on::text AS "paidOn", p.amount, p.allocated_amount AS allocated, (p.amount - p.allocated_amount)::text AS unallocated, p.fee_amount AS fee, p.reference, p.created_by_name AS "createdBy",
  p.created_at AS "createdAt", p.bank_transaction_id AS "bankTransactionId", p.reverses_id AS "reversesId", (SELECT r.id FROM payment r WHERE r.reverses_id = p.id) AS "returnedBy",
  coalesce((SELECT json_agg(json_build_object('openItemId', o.id, 'number', o.number, 'invoiceId', o.invoice_id, 'amount', a.amount::text, 'discount', a.discount::text, 'writeOff', a.write_off::text, 'note', a.note) ORDER BY a.created_at, a.id) FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id WHERE a.payment_id = p.id), '[]') AS allocations
  FROM payment p LEFT JOIN business_partner b ON b.id = p.partner_id`;

export async function openItems(c: Client): Promise<OpenItemInfo[]> {
  return (await c.query(
    `SELECT o.id, o.side, o.number, coalesce(s.supplier_number, '') AS "externalNumber", b.name AS "partnerName", o.partner_id AS "partnerId", o.open_amount AS open, o.amount, o.discount_on::text AS "discountOn", o.discount_percent AS "discountPercent",
            ARRAY(SELECT iban FROM partner_bank_account x WHERE x.partner_id = o.partner_id AND x.active UNION SELECT iban FROM sepa_mandate m WHERE m.partner_id = o.partner_id) AS ibans,
            ARRAY(SELECT end_to_end_id FROM payment_run_item r WHERE r.open_item_id = o.id) AS "endToEndIds"
     FROM open_item o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN supplier_invoice s ON s.id = o.supplier_invoice_id WHERE o.open_amount <> 0 ORDER BY o.due_on, o.id LIMIT 5000`)).rows;
}

/** Liest einen Kontoauszug ein. Bekannte Umsätze werden übergangen, das Original bleibt unverändert abgelegt. */
export async function importStatement(c: Client, p: Principal, accountId: string, name: string, content: Buffer): Promise<{ entries: number; created: number; skipped: number; similar: number; booked: number }> {
  const account = (await c.query("SELECT iban FROM bank_account WHERE id = $1 FOR UPDATE", [accountId])).rows[0];
  if (!account) throw new AppError(404, "NOT_FOUND");
  const xml = /^\s*(\ufeff|\xef\xbb\xbf|\xff\xfe|\xfe\xff)?\s*</.test(content.subarray(0, 100).toString("latin1"));
  let statements: { statementId: string; opening: string | null; closing: string | null; entries: BankEntry[] }[];
  if (xml) {
    const read = readCamt053(parseXml(decodeXml(content)));
    if (read.some((s) => s.iban && s.iban !== account.iban)) throw new AppError(422, "BANK_ACCOUNT_MISMATCH");
    statements = read;
  } else statements = [{ statementId: "", opening: null, closing: null, entries: readBankCsv(decodeCsv(content).text) }];
  if (statements.some((s) => s.entries.some((e) => e.currency !== "EUR"))) throw new AppError(422, "BANK_CURRENCY");
  const file = await storeBlob(c, p, name, xml ? "application/xml" : "text/csv", content), who = await actorName(c, p);
  const result = { entries: 0, created: 0, skipped: 0, similar: 0, booked: 0 }, added: string[] = [];
  // Schlüssel über alle Auszüge der Datei, damit gleiche Umsätze eine eigene Nummer erhalten
  const all = statements.flatMap((s) => s.entries), keys = entryKeys(all).map(hash);
  const known = new Set((await c.query("SELECT fingerprint FROM bank_transaction WHERE bank_account_id = $1 AND fingerprint = ANY($2)", [accountId, keys])).rows.map((r) => r.fingerprint));
  let n = 0;
  for (const s of statements) {
    const from = n, fresh = s.entries.filter((_, i) => !known.has(keys[from + i]!)).length;
    const statement = (await c.query(
      `INSERT INTO bank_statement (tenant_id, bank_account_id, file_id, format, statement_id, opening_balance, closing_balance, entry_count, new_count, imported_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [p.tenantId, accountId, file.id, xml ? "camt.053" : "csv", s.statementId, s.opening, s.closing, s.entries.length, fresh, who])).rows[0].id;
    for (const e of s.entries) {
      const key = keys[n++]!;
      result.entries++;
      if (known.has(key)) { result.skipped++; continue; }
      // Derselbe Umsatz aus einem anderen Dateiformat trägt oft andere Texte: nur Hinweis, keine stille Auslassung
      const similar = (await c.query(
        `SELECT 1 FROM bank_transaction t JOIN bank_statement s ON s.id = t.statement_id WHERE t.bank_account_id = $1 AND t.booked_on = $2 AND t.amount = $3 AND s.format <> $4 LIMIT 1`, [accountId, e.bookedOn, e.amount, xml ? "camt.053" : "csv"])).rowCount;
      if (similar) result.similar++;
      added.push((await c.query(
        `INSERT INTO bank_transaction (tenant_id, bank_account_id, statement_id, fingerprint, booked_on, value_on, amount, counterparty, iban, purpose, end_to_end_id, bank_reference, status_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [p.tenantId, accountId, statement, key, e.bookedOn, e.valueOn, e.amount, e.counterparty, e.iban, e.purpose, e.endToEndId, e.bankReference, similar ? "SIMILAR" : ""])).rows[0].id);
      result.created++;
    }
  }
  if (added.length && await autoBooking(c)) { const run = await bookSure(c, p, added); result.booked = run.assigned + run.booked; }
  return result;
}

export interface BankRow { id: string; bank_account_id: string; amount: string; counterparty: string; purpose: string; bank_reference: string; booked: string; value_day: string }
/** Sperrt einen Umsatz im erwarteten Zustand. Ohne `ifMatch` nur aus dem selbsttätigen Buchen, das denselben Stand eben gelesen hat. */
export async function lockTransaction(c: Client, id: string, ifMatch: string | undefined | null, status = "open"): Promise<BankRow> {
  const t = (await c.query("SELECT *, booked_on::text AS booked, value_on::text AS value_day FROM bank_transaction WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!t) throw new AppError(404, "NOT_FOUND");
  if (ifMatch !== null) assertVersion(ifMatch, t.version);
  if (t.status !== status) throw new AppError(409, "BANK_TRANSACTION_DONE");
  return t;
}
/** Übernimmt einen gesperrten Umsatz als Zahlung und ordnet Posten zu. */
export async function assignTransaction(c: Client, p: Principal, t: BankRow, b: { partnerId?: string | null; allocations: AllocationInput[]; onAccount?: boolean }, auto = false): Promise<string> {
  const first = b.allocations[0] && (await c.query("SELECT partner_id, side FROM open_item WHERE id = $1", [b.allocations[0].openItemId])).rows[0];
  const partnerId = b.partnerId ?? first?.partner_id ?? null;
  if (!partnerId) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
  const refund = first && (first.side === "receivable") === t.amount.startsWith("-");
  await c.query("UPDATE bank_transaction SET status = 'assigned', status_note = '', booked_auto = $2 WHERE id = $1", [t.id, auto]);
  return recordPayment(c, p, { kind: refund ? "refund" : "payment", partnerId, bankAccountId: t.bank_account_id, bankTransactionId: t.id, paidOn: t.value_day > today() ? t.booked : t.value_day, amount: t.amount, reference: t.purpose.slice(0, 500), allocations: b.allocations, ...(b.onAccount ? { onAccount: true } : {}) });
}

// ── Zahlläufe ──
interface RunItemInput { openItemId: string; discount?: string }
async function createRun(c: Client, p: Principal, d: { kind: "transfer" | "direct_debit"; scheme?: "CORE" | "B2B"; bankAccountId: string; executionOn: string; items: RunItemInput[] }): Promise<string> {
  if (d.executionOn < today()) throw validationError([{ field: "executionOn", code: "INVALID_VALUE" }]);
  const debit = d.kind === "direct_debit", scheme = debit ? d.scheme ?? "CORE" : null;
  if (debit && !(await c.query("SELECT creditor_id FROM finance_settings")).rows[0].creditor_id) throw new AppError(409, "CREDITOR_ID_MISSING");
  const items = await lockItems(c, d.items.map((i) => i.openItemId)), number = await nextNumber(c, "payment_run");
  const run = (await c.query("INSERT INTO payment_run (tenant_id, number, kind, scheme, bank_account_id, execution_on, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, number, d.kind, scheme, d.bankAccountId, d.executionOn, await actorName(c, p)])).rows[0].id as string;
  const firstUse = new Set<string>();
  let total = "0";
  for (const [n, input] of d.items.entries()) {
    const o = items.get(input.openItemId)!, discount = input.discount ?? "0";
    if (o.side !== (debit ? "receivable" : "payable") || compare(o.open_amount, "0") <= 0 || o.payment_blocked) throw new AppError(409, "ITEM_NOT_PAYABLE");
    if (compare(discount, allowedDiscount({ amount: o.amount, open: o.open_amount, discountOn: o.discount_day, discountPercent: o.discount_percent }, d.executionOn)) > 0) throw validationError([{ field: `items/${n}/discount`, code: "DISCOUNT_REASON" }]);
    const account = debit
      ? (await c.query("SELECT id, holder, iban, bic, last_used_on FROM sepa_mandate WHERE partner_id = $1 AND status = 'active' AND scheme = $2 AND id = coalesce((SELECT mandate_id FROM invoice WHERE id = $3), id) ORDER BY signed_on DESC LIMIT 1", [o.partner_id, scheme, o.invoice_id])).rows[0]
      : (await c.query("SELECT id, holder, iban, bic FROM partner_bank_account WHERE partner_id = $1 AND active ORDER BY updated_at DESC LIMIT 1", [o.partner_id])).rows[0];
    if (!account) throw new AppError(409, debit ? "MANDATE_MISSING" : "PARTNER_ACCOUNT_MISSING");
    const external = o.supplier_invoice_id ? (await c.query("SELECT supplier_number FROM supplier_invoice WHERE id = $1", [o.supplier_invoice_id])).rows[0].supplier_number : o.number;
    const amount = subtract(o.open_amount, discount), first = debit && !account.last_used_on && !firstUse.has(account.id);
    if (first) firstUse.add(account.id);
    await c.query(
      `INSERT INTO payment_run_item (tenant_id, run_id, open_item_id, partner_id, mandate_id, holder, iban, bic, amount, discount, end_to_end_id, purpose, sequence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [p.tenantId, run, o.id, o.partner_id, debit ? account.id : null, account.holder, account.iban, account.bic, amount, discount, `${number}-${n + 1}`, sepaText(`${debit ? "Rechnung" : "Rechnung/Beleg"} ${external}`, 140), debit ? (first ? "FRST" : "RCUR") : null]);
    total = add(total, amount);
  }
  await c.query("UPDATE payment_run SET total = $2, item_count = $3 WHERE id = $1", [run, total, d.items.length]);
  return run;
}
async function viewRun(c: Client, id: string) {
  const run = (await c.query(
    `SELECT r.id, r.version, r.number, r.kind, r.scheme, r.execution_on::text AS "executionOn", r.status, r.total, r.item_count AS "itemCount", r.status_note AS "statusNote", r.released_by_name AS "releasedBy", r.released_at AS "releasedAt", r.created_by_name AS "createdBy", r.created_at AS "createdAt",
            a.name AS "bankAccount", a.iban FROM payment_run r JOIN bank_account a ON a.id = r.bank_account_id WHERE r.id = $1`, [id])).rows[0];
  if (!run) throw new AppError(404, "NOT_FOUND");
  run.items = (await c.query(
    `SELECT i.id, i.open_item_id AS "openItemId", o.number, b.name AS "partnerName", i.holder, i.iban, i.amount, i.discount, i.end_to_end_id AS "endToEndId", i.purpose, i.sequence, i.active, o.open_amount AS open, m.reference AS "mandateReference"
     FROM payment_run_item i JOIN open_item o ON o.id = i.open_item_id JOIN business_partner b ON b.id = i.partner_id LEFT JOIN sepa_mandate m ON m.id = i.mandate_id WHERE i.run_id = $1 ORDER BY i.created_at, i.end_to_end_id`, [id])).rows;
  return run;
}

export function paymentRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"];
  const allocations = { type: "array", maxItems: 200, items: { type: "object", additionalProperties: false, required: ["openItemId", "amount"], properties: { openItemId: uuid, amount: exactNumber(2), discount: exactNumber(2), writeOff: exactNumber(2), note: string(500) } } } as const;
  const nullableId = { ...uuid, type: ["string", "null"] };

  app.get("/api/v1/finance/open-items", {
    config: read, schema: { tags, summary: "Offene Posten mit Zahlungsangaben, älteste Fälligkeit zuerst", querystring: { type: "object", additionalProperties: false, properties: { side: oneOf(["receivable", "payable"]), partnerId: uuid, settled: { type: "boolean" } } } },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = req.query as { side?: string; partnerId?: string; settled?: boolean }, now = today();
    return {
      value: (await c.query(
        `SELECT o.id, o.version, o.side, o.kind, o.number, o.partner_id AS "partnerId", b.name AS "partnerName", o.invoice_id AS "invoiceId", o.supplier_invoice_id AS "supplierInvoiceId", o.import_id IS NOT NULL AS imported, s.supplier_number AS "supplierNumber", o.document_date::text AS date, o.due_on::text AS "dueOn", o.discount_on::text AS "discountOn",
                o.discount_percent AS "discountPercent", o.amount, o.open_amount AS open, CASE WHEN o.open_amount > 0 THEN greatest($1::date - o.due_on, 0) ELSE 0 END AS "daysOverdue", o.dunning_level AS "dunningLevel", o.last_dunned_on::text AS "lastDunnedOn",
                o.dunning_blocked OR coalesce(f.dunning_blocked, false) AS "dunningBlocked", o.dunning_note AS "dunningNote", o.payment_blocked AS "paymentBlocked", EXISTS (SELECT 1 FROM payment_run_item x WHERE x.open_item_id = o.id AND x.active) AS "inPaymentRun",
                EXISTS (SELECT 1 FROM partner_bank_account x WHERE x.partner_id = o.partner_id AND x.active) AS "hasAccount", (SELECT m.scheme FROM sepa_mandate m WHERE m.partner_id = o.partner_id AND m.status = 'active' ORDER BY m.signed_on DESC LIMIT 1) AS mandate
         FROM open_item o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN partner_finance f ON f.partner_id = o.partner_id LEFT JOIN supplier_invoice s ON s.id = o.supplier_invoice_id
         WHERE ($2::text IS NULL OR o.side = $2) AND ($3::uuid IS NULL OR o.partner_id = $3) AND (o.open_amount <> 0) <> $4 AND NOT (o.import_id IS NOT NULL AND o.amount = 0) ORDER BY o.due_on, o.number LIMIT 1000`, [now, q.side ?? null, q.partnerId ?? null, q.settled ?? false])).rows,
    };
  }));
  app.patch("/api/v1/finance/open-items/:id", {
    config: write, schema: { tags, summary: "Mahn- oder Zahlungssperre setzen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { dunningBlocked: { type: "boolean" }, dunningNote: string(500), paymentBlocked: { type: "boolean" } } } },
  }, async (req, reply) => {
    const b = req.body as { dunningBlocked?: boolean; dunningNote?: string; paymentBlocked?: boolean };
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const o = (await c.query("SELECT version, dunning_note FROM open_item WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!o) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], o.version);
      if (b.dunningBlocked && !(b.dunningNote ?? o.dunning_note).trim()) throw validationError([{ field: "dunningNote", code: "REQUIRED" }]);
      await c.query("UPDATE open_item SET dunning_blocked = coalesce($2, dunning_blocked), dunning_note = coalesce($3, dunning_note), payment_blocked = coalesce($4, payment_blocked) WHERE id = $1", [idOf(req), b.dunningBlocked ?? null, b.dunningNote?.trim() ?? null, b.paymentBlocked ?? null]);
    });
    return reply.code(204).send();
  });

  // ── Zahlungen ──
  app.get("/api/v1/finance/payments", { config: read, schema: { tags, summary: "Zahlungen und Zuordnungen, neueste zuerst", querystring: { type: "object", additionalProperties: false, properties: { partnerId: uuid } } } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`${PAYMENT} WHERE $1::uuid IS NULL OR p.partner_id = $1 ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 300`, [(req.query as { partnerId?: string }).partnerId ?? null])).rows,
  })));
  app.post("/api/v1/finance/payments", {
    config: write, schema: {
      tags, summary: "Zahlung ohne Kontoauszug erfassen und zuordnen", body: {
        type: "object", additionalProperties: false, required: ["paidOn", "amount", "allocations"], properties: { kind: oneOf(["payment", "refund"]), partnerId: nullableId, bankAccountId: nullableId, paidOn: dayType, amount: { ...exactNumber(2), description: "Sicht des eigenen Kontos: Eingang positiv, Ausgang negativ" }, reference: string(500), allocations, onAccount: { type: "boolean" } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Omit<PaymentInput, "kind"> & { kind?: "payment" | "refund" };
    if (isZero(b.amount)) throw validationError([{ field: "amount", code: "INVALID_VALUE" }]);
    return reply.code(201).send({ id: await db.asPrincipal(p, (c) => recordPayment(c, p, { ...b, kind: b.kind ?? "payment", partnerId: b.partnerId ?? null })) });
  });
  app.post("/api/v1/finance/payments/:id/allocations", { config: write, schema: { tags, summary: "Noch nicht zugeordneten Rest einer Zahlung zuordnen", params: idParams, body: { type: "object", additionalProperties: false, properties: { allocations, partnerId: uuid, onAccount: { type: "boolean" } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { allocations?: AllocationInput[]; partnerId?: string; onAccount?: boolean };
    await db.asPrincipal(p, async (c) => {
      await lockPayment(c, p, idOf(req));
      const x = (await c.query("SELECT kind, partner_id, paid_on::text AS day, reference FROM payment WHERE id = $1", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      if (!["payment", "refund"].includes(x.kind) || (await c.query("SELECT 1 FROM payment WHERE reverses_id = $1", [idOf(req)])).rowCount) throw new AppError(409, "STATE_INVALID");
      const posted = await allocateTo(c, p, idOf(req), x.day, b.allocations ?? [], true);
      if (b.onAccount) posted.push(...await toAccount(c, p, idOf(req), { partnerId: x.partner_id ?? b.partnerId ?? null, paidOn: x.day }));
      await postAgain(c, p, idOf(req), x.reference, "Zuordnung einer Zahlung", posted);
    });
    return reply.code(204).send();
  });
  /** Spätere Änderungen an Zuordnungen buchen am Tag der Änderung. */
  const postAgain = async (c: Client, p: Principal, id: string, reference: string, text: string, posted: PostedAllocation[]) => {
    const n = (await c.query("SELECT count(*)::int AS n FROM journal_entry WHERE source_type = 'payment' AND source_id = $1", [id])).rows[0].n;
    await postPaymentEntry(c, p, { id, key: `z${n}`, day: today(), reference, text, bank: "0", fee: "0", allocations: posted });
  };
  const reason = { type: "string", minLength: 3, maxLength: 500 } as const;
  app.post("/api/v1/finance/payments/:id/release", { config: write, schema: { tags, summary: "Zuordnungen einer Zahlung aufheben; die Posten werden wieder offen, die Zahlung bleibt bestehen", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason } } } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      await lockPayment(c, p, idOf(req));
      const x = (await c.query("SELECT reference, kind, money FROM payment WHERE id = $1", [idOf(req)])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      if (x.money !== "bank") throw new AppError(409, "CASH_PAYMENT_FIXED");
      if (x.kind === "chargeback" || (await c.query("SELECT 1 FROM payment WHERE reverses_id = $1", [idOf(req)])).rowCount) throw new AppError(409, "STATE_INVALID");
      const list = await netAllocations(c, idOf(req), (req.body as { reason: string }).reason);
      if (!list.length) throw new AppError(409, "STATE_INVALID");
      await postAgain(c, p, idOf(req), x.reference, "Zuordnung aufgehoben", await allocateTo(c, p, idOf(req), today(), list, false));
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/finance/payments/:id/chargeback", {
    config: write, schema: { tags, summary: "Rücklastschrift oder Rückgabe: Posten werden wieder offen; das Bankentgelt wird getrennt geführt", params: idParams, body: { type: "object", additionalProperties: false, required: ["returnedOn", "reason"], properties: { returnedOn: dayType, fee: exactNumber(2), reason, bankTransactionId: uuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { returnedOn: string; fee?: string; reason: string; bankTransactionId?: string };
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => {
      const fee = b.fee ?? "0";
      if (b.bankTransactionId) {
        const t = (await c.query("SELECT amount, status FROM bank_transaction WHERE id = $1 FOR UPDATE", [b.bankTransactionId])).rows[0], x = (await c.query("SELECT amount FROM payment WHERE id = $1", [idOf(req)])).rows[0];
        if (!t || t.status !== "open") throw new AppError(409, "BANK_TRANSACTION_DONE");
        // Umsatz = Rückgabe zuzüglich Entgelt
        if (x && compare(t.amount, subtract(negate(x.amount), fee)) !== 0) throw new AppError(409, "BANK_AMOUNT_MISMATCH");
        await c.query("UPDATE bank_transaction SET status = 'assigned', status_note = '' WHERE id = $1", [b.bankTransactionId]);
      }
      return chargeback(c, p, idOf(req), { returnedOn: b.returnedOn, fee, reason: b.reason, bankTransactionId: b.bankTransactionId ?? null });
    }) });
  });
  app.post("/api/v1/finance/clearings", { config: write, schema: { tags, summary: "Forderung mit Guthaben oder Gutschrift desselben Partners verrechnen", body: { type: "object", additionalProperties: false, required: ["debitItemId", "creditItemId"], properties: { debitItemId: uuid, creditItemId: uuid } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { debitItemId: string; creditItemId: string };
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => {
      const items = [...(await lockItems(c, [b.debitItemId, b.creditItemId])).values()];
      if (items.length !== 2 || items[0]!.partner_id !== items[1]!.partner_id || items[0]!.side !== items[1]!.side) throw new AppError(409, "REFERENCE_INVALID");
      const id = await clearItems(c, p, { partnerId: items[0]!.partner_id, debitId: b.debitItemId, creditId: b.creditItemId, day: today(), reference: "Verrechnung" });
      if (!id) throw new AppError(409, "ALLOCATION_INVALID");
      return id;
    }) });
  });

  // ── Bank ──
  app.post("/api/v1/finance/bank-accounts/:id/statements", {
    config: { ...write, rateLimit: { max: 60, timeWindow: "1 minute" } }, bodyLimit: 10 * 1024 * 1024, schema: { tags, summary: "Kontoauszug einlesen: CAMT.053 oder CSV (application/octet-stream, höchstens 10 MB); Wiederholungen erzeugen keine zweite Zeile", params: idParams, querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 200 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), content = bodyBuffer(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => importStatement(c, p, idOf(req), (req.query as { fileName: string }).fileName, content)));
  });
  app.get("/api/v1/finance/bank-transactions", {
    config: read, schema: { tags, summary: "Kontoumsätze mit Zuordnungsvorschlägen", querystring: { type: "object", additionalProperties: false, properties: { status: oneOf(["open", "assigned", "ignored"]), bankAccountId: uuid } } },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = req.query as { status?: string; bankAccountId?: string };
    const rows = (await c.query(
      `SELECT t.id, t.version, t.bank_account_id AS "bankAccountId", a.name AS "bankAccount", t.booked_on::text AS "bookedOn", t.value_on::text AS "valueOn", t.amount, t.counterparty, t.iban, t.purpose, t.end_to_end_id AS "endToEndId", t.bank_reference AS "bankReference", t.status, t.status_note AS "statusNote",
              (SELECT p.id FROM payment p WHERE p.bank_transaction_id = t.id) AS "paymentId", (SELECT string_agg(DISTINCT o.number, ', ') FROM payment p JOIN payment_allocation x ON x.payment_id = p.id JOIN open_item o ON o.id = x.open_item_id WHERE p.bank_transaction_id = t.id) AS documents
       FROM bank_transaction t JOIN bank_account a ON a.id = t.bank_account_id WHERE ($1::text IS NULL OR t.status = $1) AND ($2::uuid IS NULL OR t.bank_account_id = $2) ORDER BY t.booked_on DESC, t.created_at DESC, t.id LIMIT 300`, [q.status ?? null, q.bankAccountId ?? null])).rows;
    const items = rows.some((r) => r.status === "open") ? await openItems(c) : [], byId = new Map(items.map((i) => [i.id, i as OpenItemInfo & { partnerId: string }]));
    for (const r of rows) r.suggestions = r.status !== "open" ? [] : suggestMatches({ ...r, currency: "EUR" }, items).map((s) => { const i = byId.get(s.itemId)!; return { ...s, number: i.number, partnerId: i.partnerId, partnerName: i.partnerName, open: i.open, side: i.side }; });
    return { value: rows };
  }));
  app.post("/api/v1/finance/bank-transactions/:id/assign", {
    config: write, schema: { tags, summary: "Umsatz als Zahlung übernehmen und Posten zuordnen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["allocations"], properties: { partnerId: nullableId, allocations, onAccount: { type: "boolean" } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { partnerId?: string | null; allocations: AllocationInput[]; onAccount?: boolean };
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => assignTransaction(c, p, await lockTransaction(c, idOf(req), req.headers["if-match"]), b)) });
  });
  app.post("/api/v1/finance/bank-transactions/:id/ignore", { config: write, schema: { tags, summary: "Umsatz ohne Bezug zu offenen Posten kennzeichnen (z. B. Gehalt, Steuer) oder mit leerer Begründung zurückholen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: string(500) } } } }, async (req, reply) => {
    const note = (req.body as { reason: string }).reason.trim();
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const t = await lockTransaction(c, idOf(req), req.headers["if-match"], note ? "open" : "ignored");
      await c.query("UPDATE bank_transaction SET status = $2, status_note = $3 WHERE id = $1", [t.id, note ? "ignored" : "open", note]);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/finance/statements", { config: read, schema: { tags, summary: "Eingelesene Kontoauszüge" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT s.id, a.name AS "bankAccount", f.name AS "fileName", s.format, s.statement_id AS "statementId", s.opening_balance AS opening, s.closing_balance AS closing, s.entry_count AS entries, s.new_count AS created, s.imported_by_name AS "importedBy", s.created_at AS "createdAt"
      FROM bank_statement s JOIN bank_account a ON a.id = s.bank_account_id JOIN finance_file f ON f.id = s.file_id ORDER BY s.created_at DESC LIMIT 100`)).rows,
  })));

  // ── Zahlläufe ──
  app.get("/api/v1/finance/payment-runs", { config: read, schema: { tags, summary: "Zahlläufe, neueste zuerst" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT r.id, r.version, r.number, r.kind, r.scheme, r.execution_on::text AS "executionOn", r.status, r.total, r.item_count AS "itemCount", a.name AS "bankAccount", r.created_at AS "createdAt" FROM payment_run r JOIN bank_account a ON a.id = r.bank_account_id ORDER BY r.created_at DESC LIMIT 200`)).rows,
  })));
  app.get("/api/v1/finance/payment-runs/:id", { config: read, schema: { tags, summary: "Zahllauf mit Positionen", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => viewRun(c, idOf(req))));
  app.post("/api/v1/finance/payment-runs", {
    config: write, schema: {
      tags, summary: "Zahllauf aus offenen Posten vorbereiten", body: {
        type: "object", additionalProperties: false, required: ["kind", "bankAccountId", "executionOn", "items"], properties: { kind: oneOf(["transfer", "direct_debit"]), scheme: oneOf(["CORE", "B2B"]), bankAccountId: uuid, executionOn: dayType,
          items: { type: "array", minItems: 1, maxItems: 500, items: { type: "object", additionalProperties: false, required: ["openItemId"], properties: { openItemId: uuid, discount: exactNumber(2) } } } },
      },
    },
  }, async (req, reply) => { const p = requirePrincipal(req); return reply.code(201).send(await db.asPrincipal(p, async (c) => viewRun(c, await createRun(c, p, req.body as never)))); });
  const lockRun = async (c: Client, id: string, ifMatch: string | undefined) => {
    const r = (await c.query("SELECT *, execution_on::text AS day FROM payment_run WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, r.version);
    return r;
  };
  app.post("/api/v1/finance/payment-runs/:id/export", { config: write, schema: { tags, summary: "SEPA-Datei erzeugen (pain.001 oder pain.008). Die Datei wird nicht übertragen; eingereicht wird sie bei der Bank. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const r = await lockRun(c, idOf(req), req.headers["if-match"]);
      if (r.status !== "draft") throw new AppError(409, "STATE_INVALID");
      if (r.day < today()) throw validationError([{ field: "executionOn", code: "INVALID_VALUE" }]);
      const own = (await c.query("SELECT holder, iban, bic FROM bank_account WHERE id = $1", [r.bank_account_id])).rows[0], creditorId = (await c.query("SELECT creditor_id FROM finance_settings")).rows[0].creditor_id;
      const items = (await c.query("SELECT i.*, o.open_amount, o.payment_blocked, m.reference, m.signed_on::text AS signed, m.status AS mandate_status FROM payment_run_item i JOIN open_item o ON o.id = i.open_item_id LEFT JOIN sepa_mandate m ON m.id = i.mandate_id WHERE i.run_id = $1 ORDER BY i.open_item_id FOR UPDATE OF o", [r.id])).rows;
      // Seit der Vorbereitung bezahlt, gesperrt oder widerrufen: nicht einreichen
      if (items.some((i) => compare(i.open_amount, add(i.amount, i.discount)) !== 0 || i.payment_blocked || (i.mandate_status && i.mandate_status !== "active"))) throw new AppError(409, "PAYMENT_RUN_OUTDATED");
      const file = { messageId: `NX-${r.number}`.slice(0, 35), createdAt: new Date().toISOString().slice(0, 19), executionOn: r.day, own: { name: own.holder, iban: own.iban, bic: own.bic }, creditorId };
      const base = items.map((i) => ({ name: i.holder, iban: i.iban, bic: i.bic, endToEndId: i.end_to_end_id, amount: i.amount, purpose: i.purpose }));
      const xml = r.kind === "transfer" ? writePain001(file, base) : writePain008(file, r.scheme, items.map((i, n) => ({ ...base[n]!, mandateReference: i.reference, mandateSignedOn: i.signed, sequence: i.sequence })));
      const blob = await storeBlob(c, p, `${r.number}-${r.kind === "transfer" ? "pain.001" : "pain.008"}.xml`, "application/xml", Buffer.from(xml, "utf8"));
      await c.query("UPDATE payment_run SET status = 'exported', file_id = $2, released_by_name = $3, released_at = now() WHERE id = $1", [r.id, blob.id, await actorName(c, p)]);
      await c.query("UPDATE sepa_mandate SET last_used_on = $2 WHERE id IN (SELECT mandate_id FROM payment_run_item WHERE run_id = $1)", [r.id, r.day]);
      await audit(c, p.tenantId, p.userId, "export", "payment_run", r.id, { sha256: { new: blob.sha256 } });
      return viewRun(c, r.id);
    });
  });
  app.get("/api/v1/finance/payment-runs/:id/file", { config: read, schema: { tags, summary: "Erzeugte SEPA-Datei", params: idParams } }, async (req, reply) =>
    sendBlob(reply, await db.asPrincipal(requirePrincipal(req), async (c) => loadBlob(c, (await c.query("SELECT file_id FROM payment_run WHERE id = $1", [idOf(req)])).rows[0]?.file_id ?? null))));
  app.post("/api/v1/finance/payment-runs/:id/cancel", { config: write, schema: { tags, summary: "Zahllauf aufheben; bei bereits erzeugter Datei nur, wenn sie nicht eingereicht wurde. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const r = await lockRun(c, idOf(req), req.headers["if-match"]);
      if (r.status === "cancelled") throw new AppError(409, "STATE_INVALID");
      await c.query("UPDATE payment_run_item SET active = false WHERE run_id = $1", [r.id]);
      await c.query("UPDATE payment_run SET status = 'cancelled', status_note = $2 WHERE id = $1", [r.id, (req.body as { reason: string }).reason]);
    });
    return reply.code(204).send();
  });
}
