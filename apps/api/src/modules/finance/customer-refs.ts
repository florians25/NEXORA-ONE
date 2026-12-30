import type { Client } from "../../db.ts";

// Angaben des Kunden zum Vorgang. Gelten sie für die ganze Rechnung, stehen sie im Kopf; bei einer Sammelrechnung stehen abweichende bei der ersten Position des Vorgangs.

export interface CustomerRefs { orderNo: string; user: string; costCenter: string }
const NONE: CustomerRefs = { orderNo: "", user: "", costCenter: "" };
const FIELDS = [["orderNo", "order_reference", "Ihre Bestellung"], ["user", "customer_user", "Anwender"], ["costCenter", "customer_cost_center", "Kostenstelle"]] as const;
/** Quelle je Vorgangsart; Aufträge und Verträge kennen nur die Bestellnummer */
export const REFS_SQL = `SELECT id, customer_order_no AS "orderNo", customer_user AS "user", customer_cost_center AS "costCenter" FROM repair_order WHERE id = ANY($1)
  UNION ALL SELECT id, customer_order_no, customer_user, customer_cost_center FROM service_order WHERE id = ANY($1)
  UNION ALL SELECT id, customer_reference, '', '' FROM sales_document WHERE id = ANY($1) UNION ALL SELECT id, customer_reference, '', '' FROM contract WHERE id = ANY($1)`;

export async function customerRefs(c: Client, ids: (string | null)[]): Promise<Map<string, CustomerRefs>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (!wanted.length) return new Map();
  return new Map((await c.query(REFS_SQL, [wanted])).rows.map(({ id, ...r }) => [id as string, r as CustomerRefs]));
}
export const refsText = (r: CustomerRefs, wanted: readonly string[] = FIELDS.map(([k]) => k)): string => FIELDS.filter(([k]) => r[k] && wanted.includes(k)).map(([k, , label]) => `${label}: ${r[k]}`).join(" · ");

/** Schreibt gemeinsame Angaben in den Kopf und liefert je Vorgang, was an der Position stehen muss. */
export async function placeRefs(c: Client, invoiceId: string, first: boolean, ids: (string | null)[]): Promise<Map<string, string>> {
  const known = await customerRefs(c, ids), groups = [...new Set(ids)].map((id) => (id && known.get(id)) || NONE);
  const head = (await c.query("SELECT order_reference, customer_user, customer_cost_center FROM invoice WHERE id = $1", [invoiceId])).rows[0] as Record<string, string>;
  const apart: string[] = [];
  for (const [key, column] of FIELDS) {
    const value = groups[0]?.[key].trim().slice(0, 100) ?? "", same = groups.every((g) => g[key].trim() === groups[0]![key].trim());
    if (same && (!value || head[column] === value)) continue;
    if (same && first && !head[column]) await c.query(`UPDATE invoice SET ${column} = $2 WHERE id = $1`, [invoiceId, value]);
    else apart.push(key);
  }
  return new Map([...known].map(([id, r]) => [id, refsText(r, apart)]));
}
