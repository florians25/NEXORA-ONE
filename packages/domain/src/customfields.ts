import { isDecimal, compare } from "./money.ts";
import { isEmail, isWebUrl, type Issue } from "./validation.ts";
import type { WfField, WfObject } from "./workflow.ts";

// Eigene Felder je Mandant. Prüfungen sind fest vorgegeben; freie Suchmuster gibt es bewusst nicht.
export const CUSTOM_OBJECTS = ["ticket", "partner", "asset", "order", "item", "contract", "project"] as const;
export type CustomObject = (typeof CUSTOM_OBJECTS)[number];
export const CUSTOM_TYPES = ["text", "area", "number", "boolean", "date", "select"] as const;
export const CUSTOM_FORMATS = ["email", "url", "phone", "digits"] as const;
export interface CustomField {
  object: CustomObject; key: string; type: (typeof CUSTOM_TYPES)[number]; labelDe: string; labelEn: string; help: string; required: boolean; options: string[]; format: (typeof CUSTOM_FORMATS)[number] | null;
  minValue: string | null; maxValue: string | null; maxLength: number | null; position: number; customerVisible: boolean; active: boolean;
}

export function validateCustomField(x: CustomField): Issue[] {
  const issues: Issue[] = [], add = (field: string, code: string) => issues.push({ field, code });
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(x.key)) add("key", "INVALID_VALUE");
  if (!x.labelDe.trim()) add("labelDe", "REQUIRED");
  const options = x.options.map((o) => o.trim());
  if (x.type === "select") {
    if (!options.length) add("options", "REQUIRED");
    else if (options.some((o) => !o || o.length > 100 || o.includes("|")) || new Set(options).size !== options.length || options.length > 100) add("options", "INVALID_VALUE");
  } else if (options.length) add("options", "INVALID_VALUE");
  if (x.format && x.type !== "text") add("format", "INVALID_VALUE");
  for (const k of ["minValue", "maxValue"] as const) if (x[k] !== null && (x.type !== "number" || !isDecimal(x[k]))) add(k, "INVALID_VALUE");
  if (!issues.length && x.minValue !== null && x.maxValue !== null && compare(x.minValue, x.maxValue) > 0) add("maxValue", "INVALID_VALUE");
  if (x.maxLength !== null && x.type !== "text" && x.type !== "area") add("maxLength", "INVALID_VALUE");
  // Artikel sind intern; das Portal zeigt Projekte ohne eigene Felder
  if ((x.object === "item" || x.object === "project") && x.customerVisible) add("customerVisible", "INVALID_VALUE");
  return issues;
}

/** Bringt eine Eingabe in die gespeicherte Form: Text ohne Rand, Dezimalpunkt, ISO-Datum, "true"/"false". Leer = kein Wert. */
export function normalizeCustomValue(type: string, raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const text = String(raw).trim();
  return type === "number" ? text.replace(",", ".") : text;
}
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
/** Prüft einen normalisierten Wert; liefert den Fehlercode oder null. */
export function checkCustomValue(x: Pick<CustomField, "type" | "required" | "options" | "format" | "minValue" | "maxValue" | "maxLength">, value: string): string | null {
  if (!value) return x.required ? "REQUIRED" : null;
  switch (x.type) {
    case "number": return !isDecimal(value) || value.length > 20 || (x.minValue !== null && compare(value, x.minValue) < 0) || (x.maxValue !== null && compare(value, x.maxValue) > 0) ? "INVALID_VALUE" : null;
    case "boolean": return value === "true" || value === "false" ? null : "INVALID_VALUE";
    case "date": return isDay(value) ? null : "INVALID_VALUE";
    case "select": return x.options.includes(value) ? null : "INVALID_VALUE";
  }
  if (value.length > (x.maxLength ?? 2000)) return "TOO_LONG";
  const formats: Record<string, (v: string) => boolean> = { email: isEmail, url: isWebUrl, phone: (v) => /^\+?[\d\s()/-]{5,30}$/.test(v), digits: (v) => /^\d+$/.test(v) };
  return x.format && !formats[x.format]!(value) ? "INVALID_VALUE" : null;
}

/** Eigene Felder in Bedingungen und Platzhaltern von Abläufen, unter custom.<schlüssel> */
export const customWorkflowFields = (object: WfObject, list: readonly CustomField[]): WfField[] => list.filter((x) => x.active && x.object === object).map((x) => ({
  key: `custom.${x.key}`, label: [x.labelDe, x.labelEn || x.labelDe], nullable: true, internal: !x.customerVisible,
  type: x.type === "select" ? "enum" : x.type === "area" ? "text" : x.type, ...(x.type === "select" ? { options: x.options.map((o) => [o, o, o] as const) } : {}),
}));
