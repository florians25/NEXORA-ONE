import { isIsoDate } from "./cmdb.ts";
import type { Issue } from "./validation.ts";

export const FIELD_TYPES = ["text", "textarea", "number", "date", "select", "boolean", "ci", "site"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export interface FormField {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  help: string;
  /** nur bei "select" */
  options: string[];
  /** Feld erscheint nur, wenn ein früheres Feld diesen Wert hat ("true"/"false" bei Ja/Nein) */
  showIf: { field: string; equals: string } | null;
}

export function validateForm(fields: FormField[]): Issue[] {
  const issues: Issue[] = [];
  const seen = new Map<string, FormField>();
  fields.forEach((f, i) => {
    const at = (name: string, code: string) => issues.push({ field: `form/${i}/${name}`, code });
    if (!/^[a-z0-9_]{1,40}$/i.test(f.key) || seen.has(f.key)) at("key", "INVALID_VALUE");
    if (!f.label.trim()) at("label", "REQUIRED");
    if (!FIELD_TYPES.includes(f.type)) at("type", "INVALID_VALUE");
    const options = f.options.map((o) => o.trim());
    if (f.type === "select" && (!options.length || options.some((o) => !o) || new Set(options).size !== options.length)) at("options", "INVALID_VALUE");
    if (f.showIf) {
      const source = seen.get(f.showIf.field);
      const fits = source && (source.type === "boolean" ? ["true", "false"].includes(f.showIf.equals) : source.type === "select" && source.options.includes(f.showIf.equals));
      if (!fits) at("showIf", "INVALID_VALUE");
    }
    seen.set(f.key, f);
  });
  return issues;
}

export type Answers = Record<string, unknown>;

/** Nur sichtbare Felder werden verlangt und übernommen; unbekannte Angaben sind ein Fehler. */
export function validateAnswers(fields: FormField[], answers: Answers): { issues: Issue[]; values: { field: FormField; value: string }[] } {
  const issues: Issue[] = [];
  const values: { field: FormField; value: string }[] = [];
  const given = new Map<string, string>();
  for (const f of fields) {
    if (f.showIf && given.get(f.showIf.field) !== f.showIf.equals) continue;
    const raw = Object.hasOwn(answers, f.key) ? answers[f.key] : undefined;
    const fail = (code: string) => issues.push({ field: f.key, code });
    if (raw !== undefined && raw !== null && typeof raw !== "string" && typeof raw !== "boolean") { fail("INVALID_VALUE"); continue; }
    let value = String(raw ?? "").trim();
    if (f.type === "boolean") value = value === "true" ? "true" : value === "false" || !value ? "false" : value;
    if (f.type === "number") value = value.replace(",", ".");
    given.set(f.key, value);
    // Bei Ja/Nein heißt "Pflicht": Zustimmung erforderlich
    if (!value || (f.type === "boolean" && f.required && value === "false")) { if (f.required) fail("REQUIRED"); continue; }
    const ok = f.type === "boolean" ? value === "true" || value === "false"
      : f.type === "number" ? /^-?\d{1,12}(\.\d{1,4})?$/.test(value)
      : f.type === "date" ? isIsoDate(value)
      : f.type === "select" ? f.options.includes(value)
      : f.type === "ci" || f.type === "site" ? /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
      : value.length <= (f.type === "text" ? 200 : 4000) && !value.includes("\0");
    if (!ok) fail(typeof raw === "string" && raw.length > 200 && (f.type === "text" || f.type === "textarea") ? "TOO_LONG" : "INVALID_VALUE");
    else values.push({ field: f, value });
  }
  for (const key of Object.keys(answers)) if (!fields.some((f) => f.key === key)) issues.push({ field: key, code: "INVALID_VALUE" });
  return { issues, values };
}
