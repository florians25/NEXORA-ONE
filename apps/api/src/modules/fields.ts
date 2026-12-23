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
export async function nextNumber(c: Client, object: string): Promise<string> {
  const { rows } = await c.query(
    "UPDATE number_range SET next_value = next_value + 1 WHERE object = $1 AND next_value <= max_value RETURNING prefix || (next_value - 1) AS number", [object]);
  if (!rows[0]) throw new AppError(409, "NUMBER_RANGE_EXHAUSTED");
  return rows[0].number;
}
