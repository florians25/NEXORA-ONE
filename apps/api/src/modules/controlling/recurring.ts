import { addMonths, isZero, monthEnd, monthlyValue, mrrMovement, multiply, subtract, sumOf } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { runsOn, versionOn, type ItemRow } from "../contracts/store.ts";

interface Running { id: string; number: string; title: string; partnerId: string; partner: string; start: string; end: string | null; items: ItemRow[] }

/** Alle Verträge mit Positionen und Preisfassungen in zwei Abfragen; Regeln wie in loadItems und refreshContract */
async function contracts(c: Client, partnerId: string | null): Promise<Running[]> {
  const items = Map.groupBy((await c.query(
    `SELECT i.id, i.contract_id, i.price_model, i.interval_months, i.valid_from::text AS valid_from, i.valid_to::text AS valid_to,
       coalesce((SELECT jsonb_agg(v ORDER BY v."validFrom") FROM (SELECT DISTINCT ON (valid_from) valid_from::text AS "validFrom", quantity::text AS quantity, min_quantity::text AS "minQuantity", unit_price::text AS "unitPrice", discount_percent::text AS "discountPercent"
         FROM contract_item_version x WHERE x.tenant_id = i.tenant_id AND x.item_id = i.id ORDER BY valid_from, seq DESC) v), '[]') AS versions
     FROM contract_item i WHERE i.price_model = 'agreed'`)).rows as (ItemRow & { contract_id: string })[], (i) => i.contract_id);
  return (await c.query(
    `SELECT k.id, k.number, k.title, k.partner_id AS "partnerId", b.name AS partner, k.start_date::text AS start, k.effective_end::text AS "end" FROM contract k JOIN business_partner b ON b.id = k.partner_id
     WHERE k.status NOT IN ('draft', 'cancelled') AND ($1::uuid IS NULL OR k.partner_id = $1) ORDER BY k.number`, [partnerId])).rows.map((k) => ({ ...k, items: items.get(k.id) ?? [] }));
}
const valueOn = (k: Running, day: string): string => (k.start > day || (k.end && k.end < day) ? "0.00"
  : sumOf(k.items.filter((i) => runsOn(i, day) && i.versions.length).map((i) => monthlyValue(versionOn(i.versions, day)!, i.interval_months))));

/** Monatlich wiederkehrender Umsatz je Monatsende (im laufenden Monat: heute) mit Neu, Erweiterung, Minderung und Kündigung. */
export async function recurring(c: Client, today: string, months: number, partnerId: string | null) {
  const list = await contracts(c, partnerId), start = `${today.slice(0, 7)}-01`;
  const at = (day: string) => new Map(list.map((k) => [k.id, valueOn(k, day)] as const).filter(([, v]) => !isZero(v)));
  const days = Array.from({ length: months }, (_, i) => { const m = addMonths(start, i - months + 1); return { month: m.slice(0, 7), day: m === start ? today : monthEnd(m) }; });
  let before = at(monthEnd(addMonths(start, -months)));
  const about = new Map(list.map((k) => [k.id, k]));
  const changes: { month: string; contractId: string; number: string; title: string; partner: string; before: string; after: string; difference: string }[] = [];
  const rows = days.map(({ month, day }) => {
    const after = at(day), movement = mrrMovement(before, after);
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const [a, b] = [before.get(id) ?? "0.00", after.get(id) ?? "0.00"], k = about.get(id)!;
      if (a !== b) changes.push({ month, contractId: id, number: k.number, title: k.title, partner: k.partner, before: a, after: b, difference: subtract(b, a) });
    }
    before = after;
    return { month, day, contracts: after.size, ...movement };
  });
  const mrr = rows.at(-1)!.end;
  return { mrr, arr: multiply([mrr, "12"]), months: rows, changes: changes.reverse() };
}
