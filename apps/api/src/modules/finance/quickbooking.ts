import { add, compare, isIban, mentionsItem, namesDocument, normalizeIban, pickRule, receiptFits, suggestMatches, sureMatch, TAX_KEYS, type BankEntry, type BookingRule, type Issue, type OpenItemInfo } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, exactNumber, oneOf, string, today } from "./base.ts";
import { ledgerStart, manualLines, openDay, post, reverseEntry } from "./ledger.ts";
import { assignTransaction, lockTransaction, openItems, type BankRow } from "./payments.ts";
import { linkReceipt, openReceipts } from "./receipts.ts";

// Schnellbuchen: Kontoumsätze per Klick, nach Regeln oder ohne Zutun buchen. Selbsttätig nur, was nach Belegnummer und Betrag oder nach einer dafür freigegebenen Regel eindeutig ist.

interface Rule extends BookingRule { version: number; name: string; text: string; active: boolean }
interface Target { accountId: string; taxKey?: string; costCenterId?: string | null; text?: string }
interface RuleInput extends Target { name: string; direction: "in" | "out"; counterparty?: string; purpose?: string; iban?: string; amountMin?: string | null; amountMax?: string | null; auto?: boolean; active?: boolean }
/** Ein Teil des Umsatzes; Beträge brutto und positiv */
export interface Split { accountId: string; taxKey?: string; costCenterId?: string | null; amount: string }
type Item = OpenItemInfo & { partnerId: string };
type Proposal = { kind: "item"; sure: boolean; itemId: string; number: string; partnerName: string; amount: string; discount: string; reasons: string[] } | ({ kind: "rule"; sure: boolean; ruleId: string; ruleName: string } & Target) | ({ kind: "history"; sure: false } & Target);

const RULE = `SELECT r.id, r.version, r.name, r.direction, r.counterparty, r.purpose, r.iban, r.amount_min AS "amountMin", r.amount_max AS "amountMax", r.account_id AS "accountId", a.number AS account, a.name AS "accountName", r.tax_key AS "taxKey", r.cost_center_id AS "costCenterId", k.code AS "costCenter",
  r.text, r.auto, r.active, r.created_by_name AS "createdBy", (SELECT count(*)::int FROM bank_transaction t WHERE t.booking_rule_id = r.id AND t.status = 'assigned') AS uses
  FROM booking_rule r JOIN ledger_account a ON a.id = r.account_id LEFT JOIN cost_center k ON k.id = r.cost_center_id`;
const TRANSACTION = `SELECT t.id, t.version, t.bank_account_id AS "bankAccountId", a.name AS "bankAccount", t.booked_on::text AS "bookedOn", t.value_on::text AS "valueOn", t.amount, t.counterparty, t.iban, t.purpose, t.end_to_end_id AS "endToEndId", t.bank_reference AS "bankReference", t.status, t.status_note = 'SIMILAR' AS similar
  FROM bank_transaction t JOIN bank_account a ON a.id = t.bank_account_id`;

/** Aufgeteilte Buchungen taugen nicht als Vorlage für ein einzelnes Konto. Steuer und Bank tragen eine Rolle, freie Konten nicht. */
export const UNSPLIT = "(SELECT count(*) FROM journal_line s JOIN ledger_account f ON f.id = s.account_id WHERE s.entry_id = e.id AND f.role IN ('', 'purchase', 'cash', 'private_in', 'private_out')) <= 1";

/** Wie Umsätze derselben Gegenseite zuletzt gebucht wurden */
async function lastBookings(c: Client): Promise<Map<string, Target>> {
  const rows = (await c.query(
    `SELECT t.iban, lower(t.counterparty) AS name, t.amount < 0 AS out, l.account_id AS "accountId", l.tax_key AS "taxKey", l.cost_center_id AS "costCenterId"
     FROM bank_transaction t JOIN journal_entry e ON e.source_type = 'bank' AND e.source_id = t.id JOIN journal_line l ON l.entry_id = e.id AND l.position = 1 JOIN ledger_account a ON a.id = l.account_id AND a.active
     WHERE t.status = 'assigned' AND ${UNSPLIT} AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id) ORDER BY e.entry_no DESC LIMIT 2000`)).rows as (Target & { iban: string; name: string; out: boolean })[];
  const known = new Map<string, Target>();
  for (const { iban, name, out, ...target } of rows) for (const key of [iban, name]) if (key && !known.has(`${out}${key}`)) known.set(`${out}${key}`, target);
  return known;
}

/** Vorschlag je Umsatz. Ein genannter offener Beleg geht jeder Regel vor, damit keine Rechnung an ihrem Posten vorbei gebucht wird. */
function propose(e: BankEntry & { similar: boolean }, { items, rules, known, active, settled }: Context): Proposal | null {
  const matches = suggestMatches(e, items), exact = sureMatch(matches), best = exact ?? matches[0];
  const item = (): Proposal => { const i = items.find((x) => x.id === best!.itemId)!; return { kind: "item", sure: !!exact && !e.similar, itemId: i.id, number: i.number, partnerName: i.partnerName, amount: best!.amount, discount: best!.discount, reasons: best!.reasons }; };
  if (exact || (best && mentionsItem(matches))) return item();
  if (active) {
    const hit = pickRule(e, rules);
    if (hit) return { kind: "rule", sure: hit.rule.auto && hit.clear && !e.similar && !namesDocument(e, settled), ruleId: hit.rule.id, ruleName: hit.rule.name, accountId: hit.rule.accountId, taxKey: hit.rule.taxKey, costCenterId: hit.rule.costCenterId, text: hit.rule.text };
    const before = known.get(`${e.amount.startsWith("-")}${e.iban}`) ?? known.get(`${e.amount.startsWith("-")}${e.counterparty.toLowerCase()}`);
    if (before) return { kind: "history", sure: false, ...before };
  }
  return best ? item() : null;
}
interface Context { active: boolean; items: Item[]; rules: Rule[]; known: Map<string, Target>; /** Nummern erledigter Belege: Doppel- oder Nachzahlungen entscheidet ein Mensch */ settled: string[] }
async function context(c: Client): Promise<Context> {
  const active = Boolean(await ledgerStart(c));
  return {
    active, items: await openItems(c) as Item[], rules: (await c.query(`${RULE} WHERE r.active AND a.active ORDER BY r.name`)).rows as Rule[], known: active ? await lastBookings(c) : new Map<string, Target>(),
    settled: (await c.query("SELECT o.number, s.supplier_number FROM open_item o LEFT JOIN supplier_invoice s ON s.id = o.supplier_invoice_id WHERE o.open_amount = 0 ORDER BY o.created_at DESC LIMIT 20000")).rows.flatMap((r) => [r.number, r.supplier_number ?? ""]),
  };
}

/** Bucht den Umsatz ohne offenen Posten: ein oder mehrere Konten gegen Bank, Steuer aus dem Bruttobetrag. */
export async function bookTransaction(c: Client, p: Principal, t: BankRow, b: { text?: string; document?: string; documentDate?: string | null; lines: Split[] }, by: { ruleId?: string | null; auto?: boolean } = {}): Promise<string> {
  const day = await openDay(c, t.value_day > today() ? t.booked : t.value_day), text = (b.text?.trim() || [t.counterparty, t.purpose].filter(Boolean).join(": ") || "Kontoumsatz").slice(0, 200);
  const bank = (await c.query("SELECT id FROM ledger_account WHERE role = 'bank'")).rows[0]?.id as string | undefined;
  if (!bank) throw new AppError(409, "LEDGER_OFF");
  const out = t.amount.startsWith("-"), value = t.amount.replace("-", ""), side = (own: boolean, v: string) => (own === out ? { debit: v, credit: "0.00" } : { debit: "0.00", credit: v });
  if (compare(add(...b.lines.map((l) => l.amount)), value) !== 0) throw validationError([{ field: "lines", code: "SPLIT_TOTAL" }]);
  const lines = await manualLines(c, { postedOn: day, text, lines: [...splitLines(b.lines, (v) => side(true, v)), { accountId: bank, ...side(false, value) }] });
  // Nach einem Storno darf derselbe Umsatz erneut gebucht werden
  const before = (await c.query("SELECT count(*)::int AS n FROM journal_entry WHERE source_type = 'bank' AND source_id = $1", [t.id])).rows[0].n as number;
  const id = await post(c, p, { day, documentDate: b.documentDate ?? t.booked, source: "bank", sourceId: t.id, sourceKey: before ? String(before) : "", document: b.document?.trim() || t.bank_reference.slice(0, 100), text, lines });
  if (!id) throw new AppError(409, "LEDGER_OFF");
  await c.query("UPDATE bank_transaction SET status = 'assigned', status_note = '', booked_auto = $2, booking_rule_id = $3 WHERE id = $1", [t.id, by.auto ?? false, by.ruleId ?? null]);
  return id;
}
export const splitLines = (lines: Split[], side: (amount: string) => { debit: string; credit: string }) => lines.map((l) => ({ accountId: l.accountId, taxKey: l.taxKey ?? "", costCenterId: l.costCenterId ?? null, ...side(l.amount) }));
const whole = (t: BankRow, b: Target) => ({ text: b.text, lines: [{ accountId: b.accountId, taxKey: b.taxKey, costCenterId: b.costCenterId, amount: t.amount.replace("-", "") }] });
/** Die Maske kennt keine Zeilen: Meldungen auf die eigenen Felder legen */
const own = (e: unknown): never => {
  if (e instanceof AppError && e.code === "VALIDATION") throw validationError(e.issues.map((i) => ({ ...i, field: i.field.replace(/^lines\/\d+\//, "") })));
  throw e;
};

/** Bucht alle eindeutigen Umsätze, höchstens 500 je Lauf. Was scheitert, bleibt mit Grund offen. */
export async function bookSure(c: Client, p: Principal, only?: string[]) {
  const x = await context(c), result = { assigned: 0, booked: 0, failed: [] as { id: string; code: string }[] };
  const open = (await c.query(`${TRANSACTION} WHERE t.status = 'open' AND ($1::uuid[] IS NULL OR t.id = ANY($1)) ORDER BY t.booked_on, t.id LIMIT 500`, [only ?? null])).rows as (BankEntry & { id: string; similar: boolean })[];
  for (const e of open) {
    const s = propose({ ...e, currency: "EUR" }, x);
    if (!s?.sure) continue;
    await c.query("SAVEPOINT quick_booking");
    try {
      const t = await lockTransaction(c, e.id, null);
      if (s.kind === "item") {
        await assignTransaction(c, p, t, { allocations: [{ openItemId: s.itemId, amount: s.amount, discount: s.discount }] }, true);
        x.items = x.items.filter((i) => i.id !== s.itemId);
        x.settled.push(s.number);
        result.assigned++;
      } else if (s.kind === "rule") { await bookTransaction(c, p, t, whole(t, s), { ruleId: s.ruleId, auto: true }).catch(own); result.booked++; }
      await c.query("RELEASE SAVEPOINT quick_booking");
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      await c.query("ROLLBACK TO SAVEPOINT quick_booking");
      result.failed.push({ id: e.id, code: error.issues[0]?.code ?? error.code });
    }
  }
  return result;
}
const positive = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" } as const;
export const splitSchema = { type: "array", minItems: 1, maxItems: 20, items: { type: "object", additionalProperties: false, required: ["accountId", "amount"], properties: { accountId: uuid, taxKey: oneOf(["", ...TAX_KEYS]), costCenterId: { ...uuid, type: ["string", "null"] }, amount: positive } } };
export const autoBooking = async (c: Client): Promise<boolean> => (await c.query("SELECT auto_booking FROM finance_settings")).rows[0]?.auto_booking ?? false;

export function quickBookingRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"], Q = "/api/v1/finance/quick-booking";
  const nullable = <T extends { type: string }>(t: T) => ({ ...t, type: [t.type, "null"] });
  const target = { accountId: uuid, taxKey: oneOf(["", ...TAX_KEYS]), costCenterId: nullable(uuid), text: string(200) };

  app.get(Q, { config: read, schema: { tags, summary: "Offene Kontoumsätze mit Buchungsvorschlag und zuletzt gebuchte" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const x = await context(c), s = (await c.query("SELECT version, auto_booking FROM finance_settings")).rows[0], receipts = await openReceipts(c);
    const open = (await c.query(`${TRANSACTION} WHERE t.status = 'open' ORDER BY t.booked_on DESC, t.created_at DESC, t.id LIMIT 300`)).rows as (BankEntry & { similar: boolean })[];
    const recent = (await c.query(
      `SELECT t.id, t.version, t.booked_on::text AS "bookedOn", t.amount, t.counterparty, t.purpose, t.booked_auto AS auto, r.name AS "ruleName", e.id AS "entryId", e.entry_no AS "entryNo", l.account, l.name AS "accountName",
              (SELECT string_agg(DISTINCT o.number, ', ') FROM payment p JOIN payment_allocation y ON y.payment_id = p.id JOIN open_item o ON o.id = y.open_item_id WHERE p.bank_transaction_id = t.id) AS documents
       FROM bank_transaction t LEFT JOIN booking_rule r ON r.id = t.booking_rule_id
       LEFT JOIN journal_entry e ON e.source_type = 'bank' AND e.source_id = t.id AND NOT EXISTS (SELECT 1 FROM journal_entry z WHERE z.reverses_id = e.id)
       LEFT JOIN LATERAL (SELECT a.number AS account, a.name FROM journal_line j JOIN ledger_account a ON a.id = j.account_id WHERE j.entry_id = e.id AND j.position = 1) l ON true
       WHERE t.status = 'assigned' ORDER BY t.updated_at DESC, t.id LIMIT 100`)).rows;
    return { version: s.version, active: x.active, auto: s.auto_booking, recent, value: open.map((t) => {
      // Nur ein einziger passender Beleg ist ein brauchbarer Vorschlag
      const fits = receipts.filter((r) => receiptFits(r, t as BankEntry & { bookedOn: string }));
      return { ...t, proposal: propose({ ...t, currency: "EUR" }, x), receipt: fits.length === 1 ? { id: fits[0]!.id, number: fits[0]!.number, seller: fits[0]!.seller } : null };
    }) };
  }));
  app.patch(Q, { config: write, schema: { tags, summary: "Eindeutige Umsätze gleich nach dem Einlesen buchen, ein oder aus; verlangt If-Match", body: { type: "object", additionalProperties: false, required: ["auto"], properties: { auto: { type: "boolean" } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM finance_settings FOR UPDATE")).rows[0].version);
      await c.query("UPDATE finance_settings SET auto_booking = $1", [(req.body as { auto: boolean }).auto]);
    });
    return reply.code(204).send();
  });
  app.post(`${Q}/run`, { config: write, schema: { tags, summary: "Alle eindeutigen Umsätze jetzt buchen; der Rest bleibt offen" } }, async (req) => { const p = requirePrincipal(req); return db.asPrincipal(p, (c) => bookSure(c, p)); });

  app.post("/api/v1/finance/bank-transactions/:id/book", { config: write, schema: { tags, summary: "Umsatz ohne offenen Posten auf ein Konto oder aufgeteilt auf mehrere buchen; Steuer wird aus dem Betrag gerechnet. Mit receiptId hängt der Beleg an der Buchung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, properties: { ...target, ruleId: nullable(uuid), receiptId: nullable(uuid), lines: splitSchema }, oneOf: [{ required: ["accountId"] }, { required: ["lines"] }] } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Target & { ruleId?: string | null; receiptId?: string | null; lines?: Split[] };
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => {
      const t = await lockTransaction(c, idOf(req), req.headers["if-match"]);
      const id = b.lines ? await bookTransaction(c, p, t, { text: b.text, lines: b.lines }) : await bookTransaction(c, p, t, whole(t, b), { ruleId: b.ruleId ?? null }).catch(own);
      if (b.receiptId) await linkReceipt(c, p, b.receiptId, id, "booked");
      return id;
    }) });
  });
  app.post("/api/v1/finance/bank-transactions/:id/unbook", { config: write, schema: { tags, summary: "Buchung eines Umsatzes stornieren und ihn wieder öffnen; Zahlungen zu Belegen löst die Zahlungsliste. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const t = await lockTransaction(c, idOf(req), req.headers["if-match"], "assigned");
      const e = (await c.query("SELECT e.id, e.posted_on::text AS day FROM journal_entry e WHERE e.source_type = 'bank' AND e.source_id = $1 AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id)", [t.id])).rows[0];
      if (!e) throw new AppError(409, "JOURNAL_SOURCE");
      await reverseEntry(c, p, e.id, await openDay(c, e.day), "Umsatz neu buchen");
      await c.query("UPDATE bank_transaction SET status = 'open', booked_auto = false, booking_rule_id = NULL WHERE id = $1", [t.id]);
    });
    return reply.code(204).send();
  });

  // ── Regeln ──
  const amount = nullable(exactNumber(2)), R = `${Q}/rules`;
  const body = {
    type: "object", additionalProperties: false, required: ["name", "direction", "accountId"], properties: {
      name: { type: "string", minLength: 1, maxLength: 100 }, direction: oneOf(["in", "out"]), counterparty: string(200), purpose: string(200), iban: string(50), amountMin: amount, amountMax: amount, ...target, auto: { type: "boolean" }, active: { type: "boolean" },
    },
  };
  const values = async (c: Client, b: RuleInput) => {
    const issues: Issue[] = [], iban = normalizeIban(b.iban ?? ""), min = b.amountMin ?? null, max = b.amountMax ?? null;
    if (iban && !isIban(iban)) issues.push({ field: "iban", code: "INVALID_IBAN" });
    if (!iban && !b.counterparty?.trim() && !b.purpose?.trim()) issues.push({ field: "counterparty", code: "BOOKING_RULE_CONDITION" });
    if (min?.startsWith("-")) issues.push({ field: "amountMin", code: "INVALID_VALUE" });
    if (max !== null && Number(max) < Number(min ?? "0")) issues.push({ field: "amountMax", code: "INVALID_VALUE" });
    if (issues.length) throw validationError(issues);
    const bank = (await c.query("SELECT id, role FROM ledger_account WHERE role IN ('bank', 'receivable', 'payable')")).rows as { id: string; role: string }[], self = bank.find((a) => a.role === "bank");
    if (!self) throw new AppError(409, "LEDGER_OFF");
    // Sammelkonten brauchen einen Partner und folgen den offenen Posten
    if (bank.some((a) => a.id === b.accountId)) throw validationError([{ field: "accountId", code: "REFERENCE_INVALID" }]);
    await manualLines(c, { postedOn: today(), text: "Prüfung", lines: [{ accountId: b.accountId, taxKey: b.taxKey ?? "", costCenterId: b.costCenterId ?? null, debit: "1.00", credit: "0.00" }] }).catch(own);
    return [b.name.trim(), b.direction, b.counterparty?.trim() ?? "", b.purpose?.trim() ?? "", iban, min, max, b.accountId, b.taxKey ?? "", b.costCenterId ?? null, b.text?.trim() ?? "", b.auto ?? false, b.active ?? true];
  };
  const one = async (c: Client, id: string) => (await c.query(`${RULE} WHERE r.id = $1`, [id])).rows[0];
  const lock = async (c: Client, id: string, ifMatch: string | undefined) => {
    const r = (await c.query("SELECT version FROM booking_rule WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, r.version);
  };
  app.get(R, { config: read, schema: { tags, summary: "Buchungsregeln für Kontoumsätze" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${RULE} ORDER BY r.name`)).rows })));
  app.post(R, { config: write, schema: { tags, summary: "Buchungsregel anlegen", body } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => one(c, (await c.query(
      `INSERT INTO booking_rule (tenant_id, created_by_name, name, direction, counterparty, purpose, iban, amount_min, amount_max, account_id, tax_key, cost_center_id, text, auto, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [p.tenantId, await actorName(c, p), ...await values(c, req.body as RuleInput)])).rows[0].id)));
  });
  app.put(`${R}/:id`, { config: write, schema: { tags, summary: "Buchungsregel ändern; Gebuchtes bleibt. Verlangt If-Match", params: idParams, body } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    await lock(c, idOf(req), req.headers["if-match"]);
    await c.query("UPDATE booking_rule SET name=$2, direction=$3, counterparty=$4, purpose=$5, iban=$6, amount_min=$7, amount_max=$8, account_id=$9, tax_key=$10, cost_center_id=$11, text=$12, auto=$13, active=$14 WHERE id = $1", [idOf(req), ...await values(c, req.body as RuleInput)]);
    return one(c, idOf(req));
  }));
  app.delete(`${R}/:id`, { config: write, schema: { tags, summary: "Buchungsregel löschen; Gebuchtes bleibt. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { await lock(c, idOf(req), req.headers["if-match"]); await c.query("DELETE FROM booking_rule WHERE id = $1", [idOf(req)]); });
    return reply.code(204).send();
  });
}
