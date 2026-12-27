import { add, chargesFor, compare, costPlus, expiring, isDue, isZero, negate, periodsUntil, splitQuota, subtract, sumOf, type ChargeSection, type Pause, type Period } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, toAppError } from "../../errors.ts";
import { PermanentError, describe, systemPrincipal, type Job, type JobHandler } from "../communication/jobs.ts";
import { addBillable, billableParts, type Billable } from "../erp.ts";
import { lockAccount, postEntry, reverseEntry, usableOn, type Account } from "./accounts.ts";
import { COLUMNS, dateDe, decimalDe, loadItemsOf, lockContract, moneyDe, todayOf, type ContractRow, type ItemRow } from "./store.ts";

// Abrechnungslauf. Vorschau und Ausführung rechnen mit derselben Funktion; die Ausführung rechnet unter Sperre erneut
// und bucht nur, was in der freigegebenen Vorschau stand und noch unverändert offen ist.

export interface PlannedLine {
  itemId: string | null; accountId: string | null; kind: "regular" | "correction" | "grant" | "expiry";
  periodKey: string; revision: number; from: string; to: string; name: string; description: string;
  quantity: string; unitPrice: string; discountPercent: string; amount: string; excess: string; settlement: "invoice" | "account";
  /** Eigene Kosten, soweit bekannt */
  cost: string | null;
  /** Menge 1 zum genauen Betrag statt Menge × Preis */
  flat?: boolean;
  item?: ItemRow; account?: Simulated; originEntry?: string | null;
}
type Simulated = Account & { free: string; balance: string; reserved: string };
interface Cost { item_id: string; amount: string; day: string }
interface Billed { item_id: string; period_key: string; amount: string; excess_amount: string; revision: number; withdrawn: boolean; entry_id: string | null; section_to: string }

const maxDay = (...days: string[]) => days.reduce((a, b) => (a > b ? a : b));
const minDay = (...days: (string | null)[]) => days.reduce((a, b) => (a && b ? (a < b ? a : b) : a ?? b), null);
const span = (from: string, to: string) => `${dateDe(from)} – ${dateDe(to)}`;
const RULES = { daily: "taggenau", thirtieth: "30 Tage je Monat", full: "volle Periode", free: "angebrochene Periode frei" } as const;

/** Genau eine Position, Periode, Fassung und Abschnitt. */
export const lineKey = (l: Pick<PlannedLine, "itemId" | "accountId" | "kind" | "periodKey" | "revision" | "from">) =>
  l.itemId ? `${l.itemId}/${l.periodKey}/r${l.revision}/${l.from}` : `${l.kind}/${l.accountId}/${l.periodKey}`;

function describeSection(i: ItemRow, period: Period, s: ChargeSection): string {
  const base = `Leistungszeitraum ${span(s.from, s.to)}`;
  if (s.whole && period.from === period.fullFrom && period.to === period.fullTo) return base;
  const discount = isZero(s.discountPercent) ? "" : ` abzüglich ${decimalDe(s.discountPercent)} %`;
  return `${base}; ${decimalDe(s.quantity)} ${i.unit} × ${moneyDe(add(s.unitPrice))}${discount}, anteilig ${s.days} von ${s.totalDays} Tagen (${RULES[i.proration]})`;
}

export interface Plan { contract: ContractRow; lines: PlannedLine[] }
interface Basis { items: ItemRow[]; pauses: Pause[]; billed: Billed[]; costs: Cost[]; accounts: Simulated[]; done: { account_id: string; key: string }[] }

/** Zum Buchen: sperrt den Vertrag und seine Konten und rechnet auf dem gesperrten Stand. */
async function planLocked(c: Client, contractId: string, asOf: string): Promise<Plan> {
  const contract = await lockContract(c, contractId, null), accounts: Simulated[] = [];
  for (const { id } of (await c.query("SELECT id FROM contract_account WHERE contract_id = $1 ORDER BY id", [contractId])).rows) accounts.push(await lockAccount(c, id));
  return (await plan(c, [contract], accounts, asOf))[0]!;
}
/** Zur Ansicht: alle Verträge zusammen mit wenigen Abfragen und ohne Sperre, in der Reihenfolge der Vertragsnummern. Gebucht wird danach nur, was unter Sperre noch genauso offen ist. */
export async function planContracts(c: Client, contractIds: string[], asOf: string): Promise<Plan[]> {
  if (!contractIds.length) return [];
  const contracts = (await c.query(`SELECT ${COLUMNS} FROM contract k WHERE k.id = ANY($1::uuid[]) ORDER BY k.number`, [contractIds])).rows as ContractRow[];
  const accounts = (await c.query(
    `SELECT a.*, a.valid_from::text AS valid_from, a.valid_to::text AS valid_to, coalesce(e.balance, 0)::numeric(14,2) AS balance, coalesce(e.reserved, 0)::numeric(14,2) AS reserved, (coalesce(e.balance, 0) - coalesce(e.reserved, 0))::numeric(14,2) AS free
     FROM contract_account a LEFT JOIN (SELECT account_id, sum(amount) AS balance, sum(reserved) AS reserved FROM contract_entry WHERE contract_id = ANY($1::uuid[]) GROUP BY account_id) e ON e.account_id = a.id
     WHERE a.contract_id = ANY($1::uuid[]) ORDER BY a.id`, [contractIds])).rows as Simulated[];
  return plan(c, contracts, accounts, asOf);
}
async function plan(c: Client, contracts: ContractRow[], accounts: Simulated[], asOf: string): Promise<Plan[]> {
  const ids = contracts.filter((k) => !["draft", "cancelled"].includes(k.status)).map((k) => k.id), open = new Set(ids);
  const by = async <T extends { contract_id: string }>(sql: string) => Map.groupBy((await c.query(sql, [ids])).rows as T[], (r) => r.contract_id);
  const items = await loadItemsOf(c, ids);
  const pauses = await by<Pause & { contract_id: string }>(`SELECT contract_id, first_day::text AS "from", last_day::text AS "to" FROM contract_pause WHERE contract_id = ANY($1::uuid[]) AND suspend_billing ORDER BY first_day`);
  const billed = await by<Billed & { contract_id: string }>(
    `SELECT contract_id, item_id, period_key::text AS period_key, amount, excess_amount, revision, withdrawn_at IS NOT NULL AS withdrawn, entry_id, section_to::text AS section_to
     FROM billing_run_line WHERE contract_id = ANY($1::uuid[]) AND status = 'done' AND item_id IS NOT NULL ORDER BY revision, section_from`);
  const costs = await by<Cost & { contract_id: string }>(
    `SELECT l.contract_id, l.contract_item_id AS item_id, l.amount, l.service_from::text AS day FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved'
     WHERE l.contract_id = ANY($1::uuid[]) AND l.rechargeable`);
  const done = await by<{ contract_id: string; account_id: string; key: string }>(
    "SELECT contract_id, account_id, kind || '/' || period_key::text AS key FROM billing_run_line WHERE contract_id = ANY($1::uuid[]) AND account_id IS NOT NULL AND status = 'done' AND item_id IS NULL");
  const mine = Map.groupBy(accounts, (a) => a.contract_id), of = <T,>(rows: Map<string, T[]>, id: string) => rows.get(id) ?? [];
  return contracts.map((k) => ({
    contract: k, lines: open.has(k.id) ? compute(k, { items: of(items, k.id), pauses: of(pauses, k.id), billed: of(billed, k.id), costs: of(costs, k.id), accounts: of(mine, k.id), done: of(done, k.id) }, asOf) : [],
  }));
}

/** Alles, was für einen Vertrag bis zum Stichtag offen ist, einschließlich Nachberechnung bereits abgerechneter Perioden. */
function compute(k: ContractRow, { items, pauses, billed, costs, accounts: own, done: settled }: Basis, asOf: string): PlannedLine[] {
  // Der Kontostand wird innerhalb des Laufs mitgerechnet
  const accounts = new Map(own.map((a) => [a.id, a]));
  const events: { day: string; order: number; run: () => PlannedLine[] }[] = [];

  for (const i of items) {
    const mine = Map.groupBy(billed.filter((b) => b.item_id === i.id), (b) => b.period_key);
    const horizon = maxDay(asOf, ...[...mine.values()].flat().map((b) => b.section_to));
    const end = minDay(k.effective_end, i.valid_to);
    const open = maxDay(i.valid_from, k.billing_from);
    const timing = i.price_model === "cost_plus" ? "arrears" : i.timing;
    const periods = new Map<string, Period>();
    if (!end || end >= k.start_date)
      for (const x of periodsUntil({ start: k.start_date, end, intervalMonths: i.interval_months, alignment: i.alignment }, horizon)) {
        const period = { ...x, from: maxDay(x.from, open) };
        if (period.from <= period.to && (mine.has(period.key) || isDue(period, timing, asOf))) periods.set(period.key, period);
      }
    // Abgerechnete Perioden, die es nach Kündigung oder Wegfall nicht mehr gibt, werden gutgeschrieben
    for (const key of [...new Set([...periods.keys(), ...mine.keys()])].sort()) {
      const period = periods.get(key), past = mine.get(key) ?? [], valid = past.filter((b) => !b.withdrawn);
      const revision = Math.max(0, ...past.map((b) => b.revision)) + 1;
      const common = { itemId: i.id, accountId: i.account_id, periodKey: key, revision, name: i.name, settlement: i.settlement, item: i, excess: "0.00", discountPercent: "0" } as const;
      let sections: (Pick<ChargeSection, "from" | "to" | "quantity" | "unitPrice" | "discountPercent" | "amount" | "whole"> & { text: string; cost: string | null })[] = [];
      if (period && i.price_model === "cost_plus") {
        const own = costs.filter((x) => x.item_id === i.id && x.day >= period.fullFrom && x.day <= period.fullTo).map((x) => x.amount);
        const amount = own.length ? costPlus(own, i.markup_percent) : "0.00";
        sections = [{ from: period.from, to: period.to, quantity: "1", unitPrice: amount, discountPercent: "0", amount, whole: false, cost: sumOf(own), text: `Leistungszeitraum ${span(period.from, period.to)}; Fremdleistung nach Aufwand zuzüglich ${decimalDe(i.markup_percent)} % laut Vertrag` }];
      } else if (period)
        sections = chargesFor(period, i.versions, i.proration, pauses).map((s) => ({ ...s, text: describeSection(i, period, s), cost: s.whole ? i.planned_cost : null }));
      sections = sections.filter((s) => !isZero(s.amount));
      const target = sumOf(sections.map((s) => s.amount));
      if (!valid.length) {
        for (const s of sections)
          events.push({ day: s.from, order: 2, run: () => [consume({
            ...common, kind: "regular", from: s.from, to: s.to, description: s.text, cost: s.cost,
            ...(s.whole ? { quantity: s.quantity, unitPrice: s.unitPrice, discountPercent: s.discountPercent } : { flat: true, quantity: "1", unitPrice: s.amount }), amount: s.amount,
          }, accounts)] });
        continue;
      }
      const before = sumOf(valid.map((b) => b.amount)), difference = subtract(target, before);
      if (isZero(difference)) continue;
      const [from, to] = [sections[0]?.from ?? period?.from ?? key, sections.at(-1)?.to ?? period?.to ?? maxDay(key, ...valid.map((b) => b.section_to))];
      events.push({ day: from, order: 2, run: () => [consume({
        ...common, kind: "correction", from, to, cost: null, flat: true, quantity: "1", unitPrice: difference, amount: difference, originEntry: valid.find((b) => b.entry_id)?.entry_id ?? null,
        description: `Nachberechnung ${span(from, to)}: neu ${moneyDe(target)}, bisher ${moneyDe(before)}`,
      }, accounts, sumOf(valid.map((b) => b.excess_amount)))] });
    }
  }

  for (const a of accounts.values()) {
    if (!a.grant_amount || !a.active) continue;
    const done = new Set(settled.filter((r) => r.account_id === a.id).map((r) => r.key));
    const end = minDay(k.effective_end, a.valid_to);
    const start = maxDay(k.start_date, a.valid_from);
    if (end && end < start) continue;
    const periods = periodsUntil({ start, end, intervalMonths: a.grant_interval_months, alignment: "calendar" }, asOf);
    for (const [index, x] of periods.entries()) {
      const period = { ...x, from: maxDay(x.from, k.billing_from) };
      if (period.from > period.to) continue;
      const common = { itemId: null, accountId: a.id, periodKey: period.key, revision: 1, from: period.from, to: period.to, quantity: "1", unitPrice: "0", discountPercent: "0", excess: "0.00", settlement: "account", cost: null, account: a } as const;
      // Reihenfolge am Periodenwechsel: erst verfällt der Rest, dann kommt das neue Kontingent
      if (index > 0 && !done.has(`expiry/${period.key}`) && !done.has(`grant/${period.key}`))
        events.push({ day: period.from, order: 0, run: () => {
          const amount = expiring(a.free, a.rollover_rule, a.rollover_limit, a.rollover_clause);
          if (isZero(amount)) return [];
          a.free = subtract(a.free, amount);
          return [{ ...common, kind: "expiry", name: `${a.name}: Verfall`, description: `Restguthaben beim Periodenwechsel, Vertragsklausel: ${a.rollover_clause}`, amount: negate(amount) }];
        } });
      if (!done.has(`grant/${period.key}`)) {
        const amount = sumOf(chargesFor(period, [{ validFrom: start, quantity: "1", unitPrice: a.grant_amount }], "daily", pauses).map((s) => s.amount));
        if (!isZero(amount)) events.push({ day: period.from, order: 1, run: () => { a.free = add(a.free, amount); return [{ ...common, kind: "grant", name: `${a.name}: Kontingent`, description: `Kontingent ${span(period.from, period.to)}`, amount }]; } });
      }
    }
  }
  return events.sort((x, y) => (x.day === y.day ? x.order - y.order : x.day < y.day ? -1 : 1)).flatMap((e) => e.run());
}

/** Rechnet einen Kontoverbrauch auf dem laufenden Stand; der ungedeckte Teil ist Mehrverbrauch. */
function consume(l: PlannedLine, accounts: Map<string, Simulated>, excessBefore = "0"): PlannedLine {
  if (l.settlement === "invoice") return l;
  const a = accounts.get(l.accountId!)!;
  if (compare(l.amount, "0") < 0) {
    // Gutschrift: zuerst berechneten Mehrverbrauch mindern, der Rest geht aufs Konto zurück
    const wanted = negate(l.amount), back = compare(excessBefore, wanted) > 0 ? wanted : excessBefore;
    a.free = add(a.free, subtract(wanted, back));
    return { ...l, account: a, excess: negate(add(back)) };
  }
  const { covered, excess } = usableOn(a, l.from) ? splitQuota(l.amount, a.free, a.overdraft_rule, a.overdraft_limit) : { covered: "0.00", excess: l.amount };
  a.free = subtract(a.free, covered);
  return { ...l, account: a, excess };
}

const LINE = `INSERT INTO billing_run_line (tenant_id, run_id, partner_id, contract_id, item_id, account_id, kind, period_key, revision, section_from, section_to, name, description, quantity, unit_price, discount_percent, amount, excess_amount, settlement)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`;

/** Legt einen Lauf mit Vorschau an. Es entsteht noch keine Buchung und keine abrechenbare Zeile. */
export async function createRun(c: Client, p: Principal, number: string, asOf: string, scope: { partnerId: string | null; contractId: string | null }): Promise<string> {
  if (scope.contractId && !scope.partnerId) scope.partnerId = (await c.query("SELECT partner_id FROM contract WHERE id = $1", [scope.contractId])).rows[0]?.partner_id ?? null;
  const contracts = (await c.query("SELECT id FROM contract WHERE status NOT IN ('draft', 'cancelled') AND ($1::uuid IS NULL OR partner_id = $1) AND ($2::uuid IS NULL OR id = $2) AND billing_from <= $3 ORDER BY number",
    [scope.partnerId, scope.contractId, asOf])).rows;
  const runId = (await c.query("INSERT INTO billing_run (tenant_id, number, as_of, partner_id, contract_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, number, asOf, scope.partnerId, scope.contractId])).rows[0].id;
  for (const { contract: k, lines } of await planContracts(c, contracts.map((k) => k.id), asOf)) {
    for (const l of lines)
      await c.query(LINE, [p.tenantId, runId, k.partner_id, k.id, l.itemId, l.accountId, l.kind, l.periodKey, l.revision, l.from, l.to, l.name, l.description, l.quantity, l.unitPrice, l.discountPercent, l.amount, l.excess, l.settlement]);
  }
  await c.query(
    `UPDATE billing_run r SET line_count = s.n, invoice_total = s.invoice, account_total = s.account FROM
       (SELECT count(*)::int AS n, coalesce(sum(CASE WHEN settlement = 'invoice' THEN amount ELSE excess_amount END), 0) AS invoice,
               coalesce(sum(amount - excess_amount) FILTER (WHERE settlement = 'account' AND item_id IS NOT NULL), 0) AS account FROM billing_run_line WHERE run_id = $1) s WHERE r.id = $1`, [runId]);
  return runId;
}

async function book(c: Client, p: Principal, k: ContractRow, l: PlannedLine, today: string): Promise<{ billableId: string | null; entryId: string | null }> {
  const key = lineKey(l);
  const billable = async (more: Pick<Billable, "quantity" | "unitPrice" | "name" | "description"> & Partial<Billable>, suffix = "") => {
    const i = l.item!;
    return (await addBillable(c, p, {
      partnerId: k.partner_id, source: { type: "contract_item", id: i.id, key: `${l.periodKey}/r${l.revision}/${l.from}${suffix}` }, reference: { type: "contract", id: k.id, label: k.number },
      productId: i.product_id, costCenterId: i.cost_center_id, serviceFrom: l.from, serviceTo: l.to, unit: "pauschal", taxClass: i.tax_class, ...more,
    })).id;
  };
  if (l.settlement === "invoice") {
    const i = l.item!;
    const billableId = await billable({
      name: l.name, description: [i.description, l.description].filter(Boolean).join("\n"), quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, costAmount: l.cost,
      ...(l.flat ? {} : { unit: i.unit, unitCode: i.unit_code }),
    });
    return { billableId, entryId: null };
  }
  const a = l.account!;
  const service = { serviceFrom: l.from, serviceTo: l.to, bookedOn: today, document: { type: "contract", id: k.id, label: k.number } };
  if (l.kind === "grant") return { billableId: null, entryId: (await postEntry(c, p, a, { type: "grant", amount: l.amount, key, rule: "period_grant", ...service, detail: { rule: l.description } })).id };
  if (l.kind === "expiry") return { billableId: null, entryId: (await postEntry(c, p, a, { type: "expiry", amount: l.amount, key, rule: "rollover_clause", ...service, note: a.rollover_clause, detail: { rule: a.rollover_rule, limit: a.rollover_limit } })).id };
  const own = subtract(l.amount, l.excess), i = l.item!;
  const detail = { item: i.name, quantity: l.quantity, unitPrice: l.unitPrice, calculation: l.description, excess: l.excess };
  const entryId = isZero(own) ? null : (await postEntry(c, p, a, compare(own, "0") > 0
    ? { type: "consumption", amount: negate(own), key, rule: i.price_model === "cost_plus" ? "cost_plus" : "agreed_price", ...service, detail }
    : { type: "correction", amount: negate(own), key, rule: "recalculation", ...service, detail, originId: l.originEntry ?? null })).id;
  const billableId = isZero(l.excess) ? null : await billable({
    name: `${l.name}: Mehrverbrauch`, description: `${l.description}\nVom Guthaben „${a.name}“ nicht gedeckter Teil`, quantity: "1", unitPrice: l.excess,
    ...(a.overdraft_rule === "block" && compare(l.excess, "0") > 0 ? { blockReason: "Guthaben überschritten: Klärung nötig" } : {}),
  }, "/excess");
  return { billableId, entryId };
}

/** Bucht einen Vertrag des freigegebenen Laufs in einer Transaktion. Bereits Erledigtes bleibt, Überholtes wird übersprungen. */
export async function executeContract(c: Client, p: Principal, runId: string, contractId: string, asOf: string) {
  const { contract: k, lines } = await planLocked(c, contractId, asOf);
  const today = await todayOf(c, p);
  const current = new Map(lines.map((l) => [lineKey(l), l]));
  const planned = (await c.query(
    `SELECT id, item_id AS "itemId", account_id AS "accountId", kind, period_key::text AS "periodKey", revision, section_from::text AS "from", amount FROM billing_run_line
     WHERE run_id = $1 AND contract_id = $2 AND status = 'planned'`, [runId, contractId])).rows as (PlannedLine & { id: string })[];
  const approved = new Map(planned.map((l) => [lineKey(l), l]));
  // In der gerechneten Reihenfolge buchen, damit Kontingent vor Verbrauch auf dem Konto steht
  for (const l of lines) {
    const row = approved.get(lineKey(l));
    if (!row || (l.kind !== "expiry" && compare(row.amount, l.amount))) continue;
    const { billableId, entryId } = await book(c, p, k, l, today);
    await c.query("UPDATE billing_run_line SET status = 'done', amount = $2, excess_amount = $3, billable_id = $4, entry_id = $5 WHERE id = $1", [row.id, l.amount, l.excess, billableId, entryId]);
    approved.delete(lineKey(l));
  }
  for (const [key, row] of approved)
    await c.query("UPDATE billing_run_line SET status = 'skipped', message = $2 WHERE id = $1", [row.id, current.has(key) ? "changed" : "obsolete"]);
}

/** Aufgabe "contract.billing": je Vertrag eine Transaktion. Nach einem Abbruch setzt der nächste Versuch bei den offenen Verträgen fort. */
export const billingJob: JobHandler = {
  async run(job: Job, { db }: { db: Database }) {
    const p = systemPrincipal(job.tenant_id), runId = job.ref_id!;
    const run = await db.asPrincipal(p, async (c) => (await c.query(
      "UPDATE billing_run SET status = 'running', started_at = coalesce(started_at, now()), message = '' WHERE id = $1 AND status IN ('approved', 'running') RETURNING as_of::text AS as_of", [runId])).rows[0]);
    if (!run) throw new PermanentError("Abrechnungslauf ist nicht freigegeben");
    const contracts = await db.asPrincipal(p, async (c) => (await c.query(
      "SELECT DISTINCT l.contract_id AS id, k.number FROM billing_run_line l JOIN contract k ON k.id = l.contract_id WHERE l.run_id = $1 AND l.status = 'planned' ORDER BY k.number", [runId])).rows);
    const failures: string[] = [];
    for (const k of contracts)
      await db.asPrincipal(p, (c) => executeContract(c, p, runId, k.id, run.as_of)).catch((e: unknown) => { failures.push(`${k.number}: ${toAppError(e).code === "INTERNAL" ? describe(e) : toAppError(e).code}`); });
    const last = job.attempts >= job.max_attempts;
    await db.asPrincipal(p, (c) => c.query(
      "UPDATE billing_run SET status = $2, message = $3, finished_at = CASE WHEN $2 = 'running' THEN NULL ELSE now() END WHERE id = $1",
      [runId, failures.length ? (last ? "failed" : "running") : "done", failures.join("; ").slice(0, 1000)]));
    if (failures.length) throw new Error(failures.join("; "));
  },
};

/** Nimmt eine ausgeführte Zeile zurück, solange sie nicht auf einer Rechnung steht. Die Periode ist danach wieder offen. */
export async function withdrawLine(c: Client, p: Principal, lineId: string, reason: string) {
  const known = (await c.query("SELECT contract_id FROM billing_run_line WHERE id = $1", [lineId])).rows[0];
  if (!known) throw new AppError(404, "NOT_FOUND");
  await lockContract(c, known.contract_id, null);
  const l = (await c.query("SELECT * FROM billing_run_line WHERE id = $1 FOR UPDATE", [lineId])).rows[0];
  if (l.status !== "done" || l.withdrawn_at || !l.item_id) throw new AppError(409, "TRANSITION_INVALID");
  if (l.kind === "regular" && (await c.query("SELECT 1 FROM billing_run_line WHERE item_id = $1 AND period_key = $2 AND kind = 'correction' AND status = 'done' AND withdrawn_at IS NULL", [l.item_id, l.period_key])).rowCount)
    throw new AppError(409, "CONTRACT_CORRECTED");
  if (l.billable_id) await cancelBillables(c, [l.billable_id]);
  if (l.entry_id) await reverseEntry(c, p, l.entry_id, await todayOf(c, p), reason);
  await c.query("UPDATE billing_run_line SET withdrawn_at = now(), withdrawn_reason = $2 WHERE id = $1", [lineId, reason]);
}

/** Setzt offene Zeilen des Fakturavorrats auf storniert; entworfene oder berechnete bleiben und verlangen eine Rechnungskorrektur. */
export async function cancelBillables(c: Client, ids: string[]) {
  const rows = await billableParts(c, ids);
  if (rows.some((r) => ["drafted", "invoiced"].includes(r.status))) throw new AppError(409, "ALREADY_INVOICED");
  await c.query("UPDATE billable_item SET status = 'cancelled' WHERE id = ANY($1) AND status IN ('open', 'blocked')", [rows.map((r) => r.id)]);
}
