import {
  add, compare, costPlus, decideCoverage, isZero, multiply, negate, pickRate, priceMinutes, splitQuota, sumOf, surchargeMinutes,
  type CoverageMatch, type CoverageRule, type HourlyRate, type SurchargeRule,
} from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { addBillable, type Billable } from "../erp.ts";
import { billTimeToOrder, projectOf, withdrawProjectTransfer } from "../projects/settle.ts";
import { bookVisitTime, dropVisitTime } from "../repair/visits.ts";
import { overAgreed } from "../sales/agreed.ts";
import { lockAccount, postEntry, releaseFor, reservedFor, reverseEntry, usableOn } from "./accounts.ts";
import { cancelBillables } from "./billing.ts";
import { dateDe, decimalDe, moneyDe, todayOf } from "./store.ts";

// Freigegebene Zeiten und Auftragspositionen: Deckung bestimmen, Kontingent verbrauchen oder in den Fakturavorrat übergeben.

/** Deckungsregeln aller am Tag laufenden Verträge eines Kunden; ausgesetzte Verträge decken nichts. */
export async function coverageRules(c: Client, partnerId: string, day: string): Promise<CoverageRule[]> {
  return (await c.query(
    `SELECT k.id AS "contractId", k.number AS "contractNumber", v.id AS "ruleId", v.activity_type_id AS "activityTypeId", v.mode, v.account_id AS "accountId", k.devices_only AS "devicesOnly",
            ARRAY(SELECT d.ci_id FROM contract_ci d WHERE d.contract_id = k.id) AS "deviceIds"
     FROM contract k JOIN contract_coverage v ON v.contract_id = k.id
     WHERE k.partner_id = $1 AND k.status NOT IN ('draft', 'cancelled') AND k.start_date <= $2 AND (k.effective_end IS NULL OR k.effective_end >= $2)
       AND NOT EXISTS (SELECT 1 FROM contract_pause x WHERE x.contract_id = k.id AND x.suspend_billing AND x.first_day <= $2 AND (x.last_day IS NULL OR x.last_day >= $2))
     ORDER BY k.number`, [partnerId, day])).rows;
}
export const loadRates = async (c: Client, partnerId: string): Promise<(HourlyRate & { name: string; productId: string | null })[]> => (await c.query(
  `SELECT id, name, price, valid_from::text AS "validFrom", valid_to::text AS "validTo", contract_id AS "contractId", partner_id AS "partnerId", qualification_id AS "qualificationId",
          activity_type_id AS "activityTypeId", product_id AS "productId" FROM hourly_rate WHERE partner_id IS NULL OR partner_id = $1`, [partnerId])).rows;
export const devicesOf = async (c: Client, ref: { orderId: string | null; taskId: string | null }): Promise<string[]> => (await c.query(
  "SELECT ci_id FROM service_order_ci WHERE order_id = $1 UNION SELECT ci_id FROM task_ci WHERE task_id = $2 OR task_id = (SELECT task_id FROM service_order WHERE id = $1)", [ref.orderId, ref.taskId])).rows.map((r) => r.ci_id);

interface Settlement {
  sourceType: "time_entry" | "service_order_position"; sourceId: string; partnerId: string; day: string; orderId: string | null; taskId: string | null;
  state: "included" | "quota" | "over_quota" | "uncovered" | "not_billable"; contractId?: string | null; accountId?: string | null; minutes?: number; consumed?: string; billed?: string;
  rateId?: string | null; ratePrice?: string | null; blocked?: boolean; detail?: object; projectId?: string | null; transferId?: string | null;
}
async function nextGeneration(c: Client, sourceType: string, sourceId: string): Promise<number> {
  const { rows } = await c.query("SELECT coalesce(max(generation), 0)::int + 1 AS n, bool_or(status = 'active') AS active FROM service_settlement WHERE source_type = $1 AND source_id = $2", [sourceType, sourceId]);
  if (rows[0].active) throw new AppError(409, "DUPLICATE");
  return rows[0].n;
}
async function save(c: Client, p: Principal, generation: number, s: Settlement) {
  await c.query(
    `INSERT INTO service_settlement (tenant_id, partner_id, source_type, source_id, generation, day, order_id, task_id, state, contract_id, account_id, minutes, consumed, billed_amount, rate_id, rate_price, blocked, detail, project_id, transfer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [p.tenantId, s.partnerId, s.sourceType, s.sourceId, generation, s.day, s.orderId, s.taskId, s.state, s.contractId ?? null, s.accountId ?? null, s.minutes ?? 0, s.consumed ?? "0", s.billed ?? "0",
      s.rateId ?? null, s.ratePrice ?? null, s.blocked ?? false, JSON.stringify(s.detail ?? {}), s.projectId ?? null, s.transferId ?? null]);
}

interface PriceLine { key: string; label: string; minutes: number; percent: string; amount: string }

/** Rechnet eine freigegebene Zeitbuchung ab. Läuft in der Transaktion der Freigabe: beides gilt oder nichts. */
export async function settleTimeEntry(c: Client, p: Principal, entryId: string) {
  const e = (await c.query(
    `SELECT e.id, e.user_id, e.partner_id, e.order_id, e.task_id, e.project_id, e.activity_type_id, e.billable, e.billable_minutes, e.product_id, e.day::text AS day, e.description, t.name AS activity, n.time_zone,
            coalesce(o.number, k.number, j.number) AS number, coalesce(s.federal_state, h.federal_state, n.federal_state) AS state
     FROM time_entry e JOIN activity_type t ON t.id = e.activity_type_id JOIN tenant n ON n.id = e.tenant_id
     LEFT JOIN service_order o ON o.id = e.order_id LEFT JOIN task k ON k.id = e.task_id LEFT JOIN project j ON j.id = e.project_id
     LEFT JOIN site s ON s.id = coalesce(o.site_id, k.site_id, j.site_id) LEFT JOIN site h ON h.partner_id = e.partner_id AND h.is_primary
     WHERE e.id = $1 AND e.status = 'released'`, [entryId])).rows[0];
  if (!e?.partner_id) return; // interne Zeit
  const generation = await nextGeneration(c, "time_entry", e.id);
  const project = await projectOf(c, e);
  const common = { sourceType: "time_entry", sourceId: e.id, partnerId: e.partner_id, day: e.day, orderId: e.order_id, taskId: e.task_id, projectId: project?.id ?? null } as const;
  // Festpreis: der Kunde zahlt Raten, die Zeit zählt nur als Kosten
  if (!e.billable || !e.billable_minutes || project?.billing_type === "fixed") return save(c, p, generation, { ...common, state: "not_billable", detail: project?.billing_type === "fixed" ? { project: project.number } : {} });
  // Termin zu einer Reparatur: Sie rechnet die Zeit ab, nicht der Serviceauftrag
  const repair = e.order_id ? await bookVisitTime(c, p, e) : null;
  if (repair) return save(c, p, generation, { ...common, state: "not_billable", minutes: e.billable_minutes, detail: { repair } });
  let projectBlock = "";
  if (project?.time_item_id) {
    // Projekt aus einem Kundenauftrag: der Aufwand zählt gegen dessen Position, nicht daneben
    const done = await billTimeToOrder(c, p, project, e.billable_minutes, e.day);
    if (done) return save(c, p, generation, { ...common, state: "uncovered", minutes: e.billable_minutes, billed: done.net, transferId: done.transferId, detail: { project: project.number, order: done.order } });
    projectBlock = "Auftragsmenge überschritten: Klärung nötig";
  }
  // Aus einem angenommenen Kostenvoranschlag: berechnet wird die vereinbarte Leistung, nicht daneben die Zeit
  const agreed = !project && e.order_id ? await overAgreed(c, e.order_id, e.id, e.billable_minutes) : null;
  if (agreed && !agreed.excess) return save(c, p, generation, { ...common, state: "not_billable", detail: { order: agreed.order, agreed: true } });
  if (agreed) { e.billable_minutes = agreed.excess; projectBlock = "Mehr Zeit als im angenommenen Kostenvoranschlag: Klärung nötig"; }

  const match = decideCoverage(projectBlock ? [] : await coverageRules(c, e.partner_id, e.day), e.activity_type_id, await devicesOf(c, { orderId: e.order_id, taskId: e.task_id }));
  const contractId = match.rule?.contractId ?? null;
  const qualificationIds = (await c.query("SELECT qualification_id FROM user_qualification WHERE user_id = $1 AND (valid_until IS NULL OR valid_until >= $2)", [e.user_id, e.day])).rows.map((r) => r.qualification_id);
  const rates = await loadRates(c, e.partner_id);
  const rate = pickRate(rates, { day: e.day, contractId, partnerId: e.partner_id, qualificationIds, activityTypeId: e.activity_type_id });
  // Artikel des Stundensatzes, sonst der an der Zeit: Erlös und Zeitkosten stehen beim selben Artikel
  const productId = rates.find((r) => r.id === rate?.id)?.productId ?? e.product_id;

  const rules: SurchargeRule[] = (await c.query(
    `SELECT id, name, kind, percent, from_time AS "fromTime", to_time AS "toTime" FROM surcharge_rule WHERE valid_from <= $1 AND (valid_to IS NULL OR valid_to >= $1)`, [e.day])).rows;
  const segments = (await c.query("SELECT started_at, ended_at FROM time_segment_valid WHERE entry_id = $1 AND kind IN ('work', 'travel') AND ended_at > started_at", [e.id])).rows
    .map((s) => ({ from: s.started_at.getTime() as number, to: s.ended_at.getTime() as number }));
  const extras = surchargeMinutes(segments, rules, e.time_zone, e.state, e.billable_minutes);
  const price = rate?.price ?? "0";
  const line = (key: string, label: string, minutes: number, percent: string): PriceLine => ({ key, label, minutes, percent, amount: priceMinutes(minutes, price, percent).amount });
  const lines = (minutes: number, withBase: boolean) => [
    ...(withBase ? [line("base", e.activity, minutes, "100")] : []),
    ...extras.map((x) => line(`surcharge:${x.rule.id}`, `Zuschlag ${x.rule.name}`, minutes === e.billable_minutes ? x.minutes : Math.round((x.minutes * minutes) / e.billable_minutes), x.rule.percent)).filter((x) => x.minutes > 0),
  ];

  const mode = (await c.query("SELECT charge_surcharges FROM contract_coverage WHERE id = $1", [match.rule?.ruleId ?? null])).rows[0];
  const reference = e.order_id ? { type: "service_order", id: e.order_id, label: e.number } : e.project_id ? { type: "project", id: e.project_id, label: e.number } : { type: "ticket", id: e.task_id, label: e.number };
  const sourceKey = `g${generation}`, entryKey = `time_entry/${e.id}/${sourceKey}`;
  let state: Settlement["state"] = match.state, consumed = "0.00", charge: PriceLine[] = [], blockReason = projectBlock, accountId: string | null = null, excessMoney = "0.00";

  if (match.state === "uncovered") charge = lines(e.billable_minutes, true);
  else if (match.state === "included") charge = mode.charge_surcharges ? lines(e.billable_minutes, false) : [];
  else {
    accountId = match.rule!.accountId!;
    // Vertrag vor Konto sperren, in derselben Reihenfolge wie der Abrechnungslauf
    await c.query("SELECT 1 FROM contract WHERE id = $1 FOR UPDATE", [contractId]);
    let a = await lockAccount(c, accountId);
    const today = await todayOf(c, p), document = { type: "time_entry", id: e.id, label: `${e.number} · ${dateDe(e.day)}` };
    const wanted = a.unit === "time" ? `${e.billable_minutes}.00` : sumOf(lines(e.billable_minutes, true).map((l) => l.amount));
    if (a.unit === "money" && !rate) {
      state = "over_quota";
      charge = lines(e.billable_minutes, true); // ohne Preis lässt sich kein Geldbetrag verbrauchen
    } else {
      if (usableOn(a, e.day)) {
        await releaseFor(c, p, a, reference, wanted, `${entryKey}/release`, today, { timeEntry: e.id });
        a = await lockAccount(c, accountId);
      }
      const { covered, excess } = usableOn(a, e.day) ? splitQuota(wanted, a.free, a.overdraft_rule, a.overdraft_limit) : { covered: "0.00", excess: wanted };
      if (!isZero(covered)) {
        await postEntry(c, p, a, {
          type: "consumption", amount: negate(covered), key: `${entryKey}/use`, rule: "service_time", bookedOn: today, serviceFrom: e.day, serviceTo: e.day, document,
          detail: { activity: e.activity, minutes: e.billable_minutes, rate: a.unit === "money" ? price : null, requested: wanted },
        });
        consumed = covered;
      }
      const over = !isZero(excess);
      if (over) { state = "over_quota"; if (a.overdraft_rule === "block") blockReason = "Kontingent überschritten: Klärung nötig"; }
      if (a.unit === "money") excessMoney = excess;
      else {
        const minutes = Math.round(Number(excess)); // ganze Minuten, kein Geldbetrag
        charge = [...(over ? [line("excess", `${e.activity} über Kontingent`, minutes, "100")] : []), ...(mode.charge_surcharges ? lines(e.billable_minutes, false) : over ? lines(minutes, false) : [])];
      }
    }
  }
  if (!rate && charge.length) blockReason ||= "Kein Stundensatz hinterlegt";

  const billable = async (key: string, name: string, description: string, price: Pick<Billable, "quantity" | "unitPrice" | "unit" | "unitCode">) => addBillable(c, p, {
    partnerId: e.partner_id, source: { type: "time_entry", id: e.id, key: `${sourceKey}/${key}` }, reference, productId, name: name.slice(0, 200), description, serviceFrom: e.day, serviceTo: e.day, ...price, blockReason,
  });
  let billed = "0.00";
  for (const l of charge) {
    const x = priceMinutes(l.minutes, price, l.percent);
    billed = add(billed, x.amount);
    const rule = l.key.startsWith("surcharge:") ? `${l.minutes} Minuten × ${moneyDe(add(price))}/Stunde × ${decimalDe(l.percent)} %` : `${l.minutes} Minuten × ${moneyDe(add(price))}/Stunde`;
    await billable(l.key, l.label, [l.key.startsWith("surcharge:") ? "" : e.description, `${e.number}, ${dateDe(e.day)}: ${rule}`].filter(Boolean).join("\n"),
      { quantity: x.quantity, unitPrice: x.unitPrice, ...(x.unit === "h" ? { unit: "Stunde", unitCode: "HUR" } : { unit: "pauschal", unitCode: "C62" }) });
  }
  if (!isZero(excessMoney)) {
    billed = excessMoney;
    await billable("excess", `${e.activity} über Kontingent`, `${e.number}, ${dateDe(e.day)}: ${e.billable_minutes} Minuten, vom Guthaben nicht gedeckter Teil`, { quantity: "1", unitPrice: excessMoney, unit: "pauschal", unitCode: "C62" });
  }
  await save(c, p, generation, {
    ...common, state, contractId, accountId, minutes: e.billable_minutes, consumed, billed, rateId: rate?.id ?? null, ratePrice: rate?.price ?? null, blocked: !!blockReason,
    detail: { coverageRule: match.rule?.ruleId ?? null, blockReason, excess: excessMoney, lines: charge, surcharges: extras.map((x) => ({ name: x.rule.name, percent: x.rule.percent, minutes: x.minutes })) },
  });
}

/** Nimmt die Abrechnung zurück: offene Zeilen stornieren, Kontobuchungen gegenbuchen. Auf einer Rechnung stehende Leistung bleibt gesperrt. */
export async function reverseSettlement(c: Client, p: Principal, sourceType: Settlement["sourceType"], sourceId: string, note: string): Promise<boolean> {
  const s = (await c.query("SELECT id, generation, contract_id, transfer_id FROM service_settlement WHERE source_type = $1 AND source_id = $2 AND status = 'active'", [sourceType, sourceId])).rows[0];
  if (!s) return false;
  if (sourceType === "time_entry") await dropVisitTime(c, sourceId);
  if (s.contract_id) await c.query("SELECT 1 FROM contract WHERE id = $1 FOR UPDATE", [s.contract_id]);
  await cancelBillables(c, (await c.query("SELECT id FROM billable_item WHERE source_type = $1 AND source_id = $2 AND source_key LIKE $3 AND status <> 'cancelled'", [sourceType, sourceId, `g${s.generation}/%`])).rows.map((r) => r.id));
  if (s.transfer_id) await withdrawProjectTransfer(c, p, s.transfer_id);
  const entries = await c.query("SELECT id FROM contract_entry WHERE key LIKE $1 AND type <> 'reversal' ORDER BY seq DESC", [`${sourceType}/${sourceId}/g${s.generation}/%`]);
  const today = await todayOf(c, p);
  for (const { id } of entries.rows) await reverseEntry(c, p, id, today, note);
  await c.query("UPDATE service_settlement SET status = 'reversed' WHERE id = $1", [s.id]);
  return true;
}

const POSITION = `SELECT x.*, x.incurred_on::text AS day, o.number, o.task_id FROM service_order_position x JOIN service_order o ON o.id = x.order_id WHERE x.kind <> 'material'`;
/** Übergibt Kilometer, Spesen und Fremdleistungen eines fertiggestellten Auftrags. Material übergibt das Lager. */
export async function settleOrderPositions(c: Client, p: Principal, orderId: string) {
  for (const x of (await c.query(`${POSITION} AND x.order_id = $1 ORDER BY x.incurred_on, x.created_at`, [orderId])).rows) await settlePosition(c, p, x);
}
export async function settleOrderPosition(c: Client, p: Principal, id: string) {
  const x = (await c.query(`${POSITION} AND x.id = $1`, [id])).rows[0];
  if (x) await settlePosition(c, p, x);
}
interface PositionRow { id: string; kind: string; description: string; quantity: string; unit: string; cost: string | null; billable: boolean; partner_id: string; order_id: string; task_id: string | null; day: string; number: string }
async function settlePosition(c: Client, p: Principal, x: PositionRow) {
  const generation = await nextGeneration(c, "service_order_position", x.id);
  const common = { sourceType: "service_order_position", sourceId: x.id, partnerId: x.partner_id, day: x.day, orderId: x.order_id, taskId: x.task_id } as const;
  if (!x.billable) return save(c, p, generation, { ...common, state: "not_billable" });
  // Vorrang Vertrag vor Kunde vor allgemein, dann jüngere Gültigkeit
  const rule = (await c.query(
    `SELECT r.* FROM position_price r LEFT JOIN contract k ON k.id = r.contract_id
     WHERE r.kind = $1 AND (r.partner_id IS NULL OR r.partner_id = $2) AND r.valid_from <= $3 AND (r.valid_to IS NULL OR r.valid_to >= $3)
       AND (r.contract_id IS NULL OR (k.status NOT IN ('draft', 'cancelled') AND k.start_date <= $3 AND (k.effective_end IS NULL OR k.effective_end >= $3)))
     ORDER BY r.contract_id IS NULL, r.partner_id IS NULL, r.valid_from DESC, r.id LIMIT 1`, [x.kind, x.partner_id, x.day])).rows[0];
  const blockReason = !rule ? "Kein Preis hinterlegt" : rule.mode === "cost" && x.cost === null ? "Eigene Kosten fehlen" : "";
  const amount = blockReason || rule.mode === "included" ? "0.00" : rule.mode === "unit" ? multiply([x.quantity, rule.unit_price]) : costPlus([x.cost!], rule.markup_percent);
  if (!blockReason && isZero(amount)) return save(c, p, generation, { ...common, state: "included", contractId: rule.contract_id, detail: { priceRule: rule.id } });
  await addBillable(c, p, {
    partnerId: x.partner_id, source: { type: "service_order_position", id: x.id, key: `g${generation}/base` }, reference: { type: "service_order", id: x.order_id, label: x.number },
    name: x.description.slice(0, 200), description: `${x.number}, ${dateDe(x.day)}`, serviceFrom: x.day, serviceTo: x.day, costAmount: x.cost, blockReason,
    ...(rule?.mode === "unit" ? { quantity: x.quantity, unit: x.unit, unitPrice: rule.unit_price, unitCode: x.kind === "mileage" ? "KMT" : "C62" } : { quantity: "1", unit: "pauschal", unitPrice: amount }),
  });
  return save(c, p, generation, { ...common, state: "uncovered", contractId: rule?.contract_id ?? null, billed: amount, blocked: !!blockReason, detail: { priceRule: rule?.id ?? null, blockReason, mode: rule?.mode ?? null, markup: rule?.markup_percent ?? null } });
}
export async function reverseOrderPositions(c: Client, p: Principal, orderId: string, note: string) {
  const { rows } = await c.query("SELECT source_id FROM service_settlement WHERE order_id = $1 AND source_type = 'service_order_position' AND status = 'active'", [orderId]);
  for (const r of rows) await reverseSettlement(c, p, "service_order_position", r.source_id, note);
}

/** Deckung eines Vorgangs je Leistungsart, bevor gearbeitet wird, und das Ergebnis bereits freigegebener Zeiten. */
export async function coverageFor(c: Client, p: Principal, ref: { orderId: string | null; taskId: string | null }) {
  const subject = (await c.query(
    ref.orderId ? "SELECT id, partner_id, number FROM service_order WHERE id = $1" : "SELECT id, partner_id, number FROM task WHERE id = $1", [ref.orderId ?? ref.taskId])).rows[0];
  if (!subject) throw new AppError(404, "NOT_FOUND");
  const day = await todayOf(c, p);
  const [rules, devices, rates] = [await coverageRules(c, subject.partner_id, day), await devicesOf(c, ref), await loadRates(c, subject.partner_id)];
  const accounts = new Map((await c.query(
    `SELECT a.id, a.name, a.unit, a.overdraft_rule AS rule, a.overdraft_limit AS "limit", a.valid_from <= $2 AND (a.valid_to IS NULL OR a.valid_to >= $2) AND a.active AS usable,
            (SELECT coalesce(sum(amount - reserved), 0)::numeric(14,2) FROM contract_entry e WHERE e.account_id = a.id) AS free FROM contract_account a WHERE a.partner_id = $1`, [subject.partner_id, day])).rows.map((a) => [a.id, a]));
  const types = (await c.query("SELECT id, name FROM activity_type WHERE active AND billable ORDER BY lower(name)")).rows;
  const state = (m: CoverageMatch) => {
    const a = m.rule?.accountId ? accounts.get(m.rule.accountId) : null;
    return m.state !== "quota" ? m.state : a.usable && compare(a.free, "0") > 0 ? "quota" : "over_quota";
  };
  const activities = types.map((t) => {
    const m = decideCoverage(rules, t.id, devices), a = m.state === "quota" ? accounts.get(m.rule!.accountId!) : null;
    const rate = pickRate(rates, { day, contractId: m.rule?.contractId ?? null, partnerId: subject.partner_id, qualificationIds: [], activityTypeId: t.id });
    return {
      activityTypeId: t.id, name: t.name, state: state(m), contractId: m.state === "uncovered" ? null : m.rule!.contractId, contractNumber: m.state === "uncovered" ? null : m.rule!.contractNumber,
      account: a ? { id: a.id, name: a.name, unit: a.unit, free: a.free, overdraftRule: a.rule } : null, rate: rate?.price ?? null,
    };
  });
  const settled = (await c.query(
    `SELECT s.id, s.source_type AS "sourceType", s.day::text AS day, s.state, s.minutes, s.consumed, s.billed_amount AS "billedAmount", s.blocked, s.contract_id AS "contractId", k.number AS "contractNumber", a.unit,
            s.detail ->> 'blockReason' AS "blockReason"
     FROM service_settlement s LEFT JOIN contract k ON k.id = s.contract_id LEFT JOIN contract_account a ON a.id = s.account_id
     WHERE s.status = 'active' AND s.state <> 'not_billable' AND ($1::uuid IS NULL OR s.order_id = $1) AND ($2::uuid IS NULL OR s.task_id = $2 OR s.order_id IN (SELECT id FROM service_order WHERE task_id = $2)) ORDER BY s.day, s.created_at`,
    [ref.orderId, ref.taskId])).rows;
  const reservations = [];
  for (const a of accounts.values()) {
    const held = await reservedFor(c, a.id, subject.id);
    if (!isZero(held)) reservations.push({ accountId: a.id, name: a.name, unit: a.unit, amount: held });
  }
  const known = activities.filter((x) => x.state !== "uncovered");
  return { partnerId: subject.partner_id, number: subject.number, overall: !activities.length ? "uncovered" : known.length === 0 ? "uncovered" : new Set(activities.map((x) => x.state)).size === 1 ? activities[0]!.state : "mixed", activities, settled, reservations };
}


/** Neu abrechnen, wenn ein Vorgang einem Projekt zugeordnet oder davon gelöst wurde; die bisherige Abrechnung wird gegengebucht. */
export async function resettleTimes(c: Client, p: Principal, ref: { orderId: string | null; taskId: string | null }, note: string) {
  const { rows } = await c.query(
    `SELECT e.id FROM time_entry e LEFT JOIN service_order o ON o.id = e.order_id WHERE e.status = 'released' AND e.project_id IS NULL AND (e.order_id = $1 OR e.task_id = $2 OR o.task_id = $2) ORDER BY e.day, e.id`, [ref.orderId, ref.taskId]);
  for (const { id } of rows) { await reverseSettlement(c, p, "time_entry", id, note); await settleTimeEntry(c, p, id); }
}
