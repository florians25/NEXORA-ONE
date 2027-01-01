import type { Client } from "../db.ts";
import { AppError } from "../errors.ts";
import type { EdmType, Property, Row } from "../odata/edm.ts";

// Bausteine für Entitäten in model.ts und den Fachmodulen
export const prop = (column: string, type: EdmType, more: Partial<Property> = {}): Property => ({ column, type, ...more });
export const text = (column: string, maxLength: number, more: Partial<Property> = {}) => prop(column, "Edm.String", { maxLength, ...more });
export const flag = (column: string) => prop(column, "Edm.Boolean");
export const id = { ID: prop("id", "Edm.Guid", { computed: true }) };
export const stamps = {
  CreatedAt: prop("created_at", "Edm.DateTimeOffset", { computed: true }),
  UpdatedAt: prop("updated_at", "Edm.DateTimeOffset", { computed: true }),
};
export const defaults = (next: Row, values: Row) => { for (const [k, v] of Object.entries(values)) next[k] ??= v; };

/** Vergibt transaktional die nächste Nummer; die Zeilensperre verhindert Dubletten. */
const reserved = new WeakMap<Client, Map<string, string[]>>();
/** Für große Importe: refillNumbers holt Nummern blockweise, nextNumber verbraucht sie. Nicht verbrauchte gibt das Ende zurück. */
export async function reserveNumbers<T>(c: Client, objects: string[], run: () => Promise<T>): Promise<T> {
  reserved.set(c, new Map(objects.map((o) => [o, []])));
  try {
    const result = await run();
    // Die Zeile ist bis zum Ende der Transaktion gesperrt, niemand hat inzwischen weitergezählt
    for (const [object, left] of reserved.get(c)!) if (left.length) await c.query("UPDATE number_range SET next_value = next_value - $2 WHERE object = $1", [object, left.length]);
    return result;
  } finally { reserved.delete(c); }
}
const BLOCK = 200;
/** Vorrat auffüllen. Nur außerhalb eines Sicherungspunkts: Dessen Zurücknahme holte auch den Zähler zurück, und Nummern kämen doppelt. */
export async function refillNumbers(c: Client): Promise<void> {
  for (const [object, stock] of reserved.get(c) ?? []) if (!stock.length) {
    const { rows } = await c.query("UPDATE number_range SET next_value = next_value + $2 WHERE object = $1 AND next_value + $2 - 1 <= max_value RETURNING prefix, next_value - $2 AS first", [object, BLOCK]);
    // Kurz vor dem Ende des Bereichs geht es einzeln weiter
    if (rows[0]) stock.push(...Array.from({ length: BLOCK }, (_, i) => `${rows[0].prefix}${BigInt(rows[0].first) + BigInt(i)}`));
  }
}
export async function nextNumber(c: Client, object: string): Promise<string> {
  const stock = reserved.get(c)?.get(object);
  for (;;) {
    const ready = stock?.shift();
    if (ready) { if (object !== "product" || !(await c.query("SELECT 1 FROM product WHERE number = $1", [ready])).rowCount) return ready; continue; }
    const { rows } = await c.query(
      "UPDATE number_range SET next_value = next_value + 1 WHERE object = $1 AND next_value <= max_value RETURNING prefix || (next_value - 1) AS number", [object]);
    if (!rows[0]) throw new AppError(409, "NUMBER_RANGE_EXHAUSTED");
    // Artikel dürfen aus einem Import eine eigene Nummer mitbringen, die im Bereich liegt
    if (object !== "product" || !(await c.query("SELECT 1 FROM product WHERE number = $1", [rows[0].number])).rowCount) return rows[0].number;
  }
}

/** Eigene Felder als |schlüssel=wert|, nur für Filter. Tickets halten denselben Text in einer Spalte vor. */
export const customValues = (object: "partner" | "asset" | "order" | "item" | "contract" | "project", permission: string): Property => text("custom_values", 100_000, {
  computed: true, permission,
  expression: `coalesce((SELECT '|' || string_agg(cf.key || '=' || translate(cv.value, E'|\\n\\r', '   '), '|' ORDER BY cf.key) || '|' FROM custom_value cv JOIN custom_field cf ON cf.id = cv.field_id WHERE cv.object = '${object}' AND cv.record_id = t.id AND cf.active), '')`,
});
