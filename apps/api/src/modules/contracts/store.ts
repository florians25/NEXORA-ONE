import { billedQuantity, contractTerm, monthlyValue, sumOf, type BillingAlignment, type BillingTiming, type ContractStatus, type PriceVersion, type Proration, type TermRule } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion } from "../rest.ts";

// Laden, Sperren und Fortschreiben von Verträgen. Datumswerte kommen als Text, Beträge als Zeichenkette.

export interface ContractRow {
  id: string; partner_id: string; number: string; title: string; kind: string; status: ContractStatus; version: number;
  start_date: string; end_date: string | null; billing_from: string; effective_end: string | null; termination_end: string | null; terminated_on: string | null;
  min_term_months: number; renewal_months: number; notice_count: number; notice_unit: "day" | "month"; notice_to: "term_end" | "month_end"; consumer: boolean; devices_only: boolean;
  monthly_value: string;
}
export interface ItemRow {
  id: string; contract_id: string; partner_id: string; position: number; name: string; description: string; unit: string; unit_code: string; tax_class: "standard" | "reduced" | "exempt";
  product_id: string | null; cost_center_id: string | null; addon: boolean; valid_from: string; valid_to: string | null; interval_months: number; timing: BillingTiming; alignment: BillingAlignment; proration: Proration;
  price_model: "agreed" | "cost_plus"; markup_percent: string; settlement: "invoice" | "account"; account_id: string | null; supplier_id: string | null; planned_cost: string | null; version: number;
  versions: (PriceVersion & { reason: string; createdByName: string; createdAt: string })[];
}
export interface PauseRow { id: string; from: string; to: string | null; suspend: boolean; reason: string }

/** Verträge sind intern; Kunden lesen ausschließlich über das Portal. */
export function internalPrincipal(req: Parameters<typeof requirePrincipal>[0]): Principal {
  const p = requirePrincipal(req);
  if (p.partnerId) throw new AppError(403, "FORBIDDEN");
  return p;
}
export const userName = async (c: Client, p: Principal): Promise<string> =>
  (p.userId ? (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name : null) ?? "System";
export const todayOf = async (c: Client, p: Principal): Promise<string> =>
  (await c.query("SELECT (now() AT TIME ZONE time_zone)::date::text AS day FROM tenant WHERE id = $1", [p.tenantId])).rows[0].day;

export const COLUMNS = `k.*, k.start_date::text AS start_date, k.end_date::text AS end_date, k.billing_from::text AS billing_from, k.effective_end::text AS effective_end,
  k.termination_end::text AS termination_end, k.terminated_on::text AS terminated_on, k.term_end::text AS term_end, k.notice_by::text AS notice_by`;

/** Sperrt den Vertrag; alle Änderungen an ihm und seinen Teilen laufen nacheinander. */
export async function lockContract(c: Client, id: string, ifMatch?: string | undefined | null): Promise<ContractRow> {
  const row = (await c.query(`SELECT ${COLUMNS} FROM contract k WHERE k.id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (ifMatch !== null) assertVersion(ifMatch, row.version);
  return row;
}
export const loadItems = async (c: Client, contractId: string): Promise<ItemRow[]> => (await loadItemsOf(c, [contractId])).get(contractId) ?? [];
/** Positionen mehrerer Verträge mit zwei Abfragen */
export async function loadItemsOf(c: Client, contractIds: string[]): Promise<Map<string, ItemRow[]>> {
  const items = (await c.query("SELECT i.*, i.valid_from::text AS valid_from, i.valid_to::text AS valid_to FROM contract_item i WHERE contract_id = ANY($1::uuid[]) ORDER BY position, created_at", [contractIds])).rows as ItemRow[];
  // Je Stichtag gilt die jüngste Fassung
  const versions = (await c.query(
    `SELECT DISTINCT ON (item_id, valid_from) item_id, id, valid_from::text AS "validFrom", quantity, min_quantity AS "minQuantity", unit_price AS "unitPrice", discount_percent AS "discountPercent",
            reason, created_by_name AS "createdByName", created_at AS "createdAt"
     FROM contract_item_version v WHERE contract_id = ANY($1::uuid[]) ORDER BY item_id, valid_from, seq DESC`, [contractIds])).rows;
  const byItem = Map.groupBy(versions, (v) => v.item_id as string);
  return Map.groupBy(items.map((i) => ({ ...i, versions: (byItem.get(i.id) ?? []).map(({ item_id: _, ...v }) => v as ItemRow["versions"][number]) })), (i) => i.contract_id);
}
export const loadPauses = async (c: Client, contractId: string): Promise<PauseRow[]> =>
  (await c.query(`SELECT id, first_day::text AS "from", last_day::text AS "to", suspend_billing AS suspend, reason FROM contract_pause WHERE contract_id = $1 ORDER BY first_day`, [contractId])).rows;

export const termRule = (k: ContractRow): TermRule => ({
  start: k.start_date, end: k.effective_end, minTermMonths: k.min_term_months, renewalMonths: k.renewal_months, noticeCount: k.notice_count, noticeUnit: k.notice_unit, noticeTo: k.notice_to, consumer: k.consumer,
});
/** Fassung am Stichtag; vor dem Beginn die erste. */
export const versionOn = (versions: PriceVersion[], day: string): PriceVersion | undefined => versions.filter((v) => v.validFrom <= day).at(-1) ?? versions[0];
export const runsOn = (i: ItemRow, day: string) => i.valid_from <= day && (!i.valid_to || i.valid_to >= day);

/** Erneuert abgeleitete Werte und den Status; eine unveränderte Zeile bleibt unberührt, damit ETags gültig bleiben. */
export async function refreshContract(c: Client, id: string, today: string, touch = false) {
  const k = await lockContract(c, id, null);
  const items = await loadItems(c, id);
  const day = today < k.start_date ? k.start_date : today;
  const value = sumOf(items.filter((i) => i.price_model === "agreed" && runsOn(i, day) && i.versions.length).map((i) => monthlyValue(versionOn(i.versions, day)!, i.interval_months)));
  const term = contractTerm(termRule(k), today);
  let status = k.status;
  if (!["draft", "cancelled"].includes(status)) {
    const paused = (await loadPauses(c, id)).some((x) => x.from <= today && (!x.to || x.to >= today));
    status = k.effective_end && k.effective_end < today ? "ended" : paused ? "paused" : k.terminated_on ? "terminated" : "active";
  }
  const monthly = status === "ended" ? "0.00" : value;
  await c.query(
    `UPDATE contract SET monthly_value = $2, term_end = $3, notice_by = $4, status = $5
     WHERE id = $1 AND ($6 OR (monthly_value, term_end, notice_by, status) IS DISTINCT FROM ($2::numeric, $3::date, $4::date, $5::text))`,
    [id, monthly, term.termEnd, term.noticeBy, status, touch]);
}

/** Schreibt die Vertragsgeschichte fort: was sich ab wann geändert hat, mit dem Stand aller Positionen. */
export async function recordVersion(c: Client, p: Principal, k: ContractRow, change: string, validFrom: string, summary: string) {
  const now = (await c.query(`SELECT ${COLUMNS} FROM contract k WHERE k.id = $1`, [k.id])).rows[0] as ContractRow;
  const snapshot = {
    terms: { ...termRule(now), billingFrom: now.billing_from },
    items: (await loadItems(c, k.id)).map((i) => ({
      id: i.id, name: i.name, validFrom: i.valid_from, validTo: i.valid_to, intervalMonths: i.interval_months, timing: i.timing, proration: i.proration, settlement: i.settlement, priceModel: i.price_model,
      versions: i.versions.map((v) => ({ validFrom: v.validFrom, quantity: v.quantity, billedQuantity: billedQuantity(v), unitPrice: v.unitPrice, discountPercent: v.discountPercent })),
    })),
  };
  await c.query(
    `INSERT INTO contract_version (tenant_id, partner_id, contract_id, number, valid_from, change, summary, snapshot)
     SELECT $1,$2,$3, coalesce(max(number), 0) + 1, $4,$5,$6,$7 FROM contract_version WHERE contract_id = $3`,
    [p.tenantId, k.partner_id, k.id, validFrom, change, summary, JSON.stringify(snapshot)]);
}

// Belegtexte erscheinen auf deutschen Rechnungen
export const dateDe = (day: string) => day.split("-").reverse().join(".");
export const moneyDe = (amount: string) => {
  const [whole, fraction = "00"] = amount.replace("-", "").split(".") as [string, string?];
  return `${amount.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ".")},${fraction} €`;
};
export const decimalDe = (value: string) => value.replace(/\.?0+$/, (m) => (value.includes(".") ? "" : m)).replace(".", ",");
