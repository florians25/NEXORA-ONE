import { CsvError, decodeCsv, isIsoDate, parseCsv, unescapeFormula } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, message, type Lang } from "../../errors.ts";
import { parseAmount } from "../sales/product-import.ts";

// Gemeinsames Lesen der Übernahmedateien: Überschriften erkennen, Werte je Zeile prüfen, Meldungen sammeln.

export const MAX_ROWS = 2000, MAX_BYTES = 2 * 1024 * 1024;
export type Kind = "open_items" | "contracts" | "stock" | "quotes" | "sales_orders" | "tickets" | "balances";
/** Deutsche Überschrift, Feld, weitere akzeptierte Überschriften */
export type Column = readonly [header: string, field: string, ...aliases: string[]];
export interface Message { field: string; column: string; message: string }
export interface Reference { partnerId?: string; productId?: string; openItemId?: string; contractId?: string; stockDocumentId?: string; salesDocumentId?: string; taskId?: string; contractEntryId?: string }

/** Eine Zeile der Datei. Jede Leseart meldet ihren Fehler selbst und liefert dann null. */
export class Line {
  readonly line: number;
  readonly messages: Message[] = [];
  readonly hints: string[] = [];
  number = ""; name = "";
  ref: Reference | undefined;
  private readonly values: ReadonlyMap<string, string>;
  private readonly column: (field: string) => string;
  private readonly lang: Lang;
  constructor(line: number, values: ReadonlyMap<string, string>, column: (field: string) => string, lang: Lang) { this.line = line; this.values = values; this.column = column; this.lang = lang; }

  problem(field: string, code: string) {
    const text = message(code, this.lang);
    if (!this.messages.some((m) => m.field === field && m.message === text)) this.messages.push({ field, column: field ? this.column(field) : "", message: text });
    return null;
  }
  hint(code: string) { this.hints.push(message(code, this.lang)); }
  has(field: string) { return !!this.values.get(field); }
  text(field: string, max = 200): string {
    const value = this.values.get(field) ?? "";
    if (value.length > max) this.problem(field, "TOO_LONG");
    return value;
  }
  required(field: string, max = 200): string { if (!this.has(field)) this.problem(field, "REQUIRED"); return this.text(field, max); }
  /** JJJJ-MM-TT oder TT.MM.JJJJ */
  date(field: string, need = false): string | null {
    const value = need ? this.required(field) : this.text(field), german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
    if (!value) return null;
    const iso = german ? `${german[3]}-${german[2]!.padStart(2, "0")}-${german[1]!.padStart(2, "0")}` : value;
    return isIsoDate(iso) ? iso : this.problem(field, "INVALID_VALUE");
  }
  /** Betrag; ein Minus steht davor oder wie in Buchhaltungslisten dahinter */
  amount(field: string, { need = false, signed = false, scale = 2 } = {}): string | null {
    const value = need ? this.required(field) : this.text(field), parts = /^\s*([-−]?)\s*(.*?)\s*([-−]?)\s*$/.exec(value.replace(/€|EUR/gi, ""))!;
    if (!value) return null;
    const amount = parseAmount(parts[2]!), negative = !!(parts[1] || parts[3]);
    if (amount === null || (negative && (!signed || (parts[1] && parts[3]))) || (amount.split(".")[1]?.replace(/0+$/, "").length ?? 0) > scale || amount.split(".")[0]!.length > 10) return this.problem(field, "INVALID_VALUE");
    const [whole, fraction = ""] = amount.split(".") as [string, string?], exact = fraction.slice(0, scale);
    return `${negative ? "-" : ""}${whole}${exact ? `.${exact}` : ""}`;
  }
  /** Menge: Ein einzelnes Komma trennt immer Nachkommastellen, auch drei. */
  quantity(field: string, need = false): string | null {
    const value = need ? this.required(field) : this.text(field);
    if (/^\d{1,9},\d{1,3}$/.test(value)) return value.replace(",", ".");
    return this.amount(field, { scale: 3 });
  }
  integer(field: string, low: number, high: number): number | null {
    const value = this.text(field);
    if (!value) return null;
    return /^\d{1,4}$/.test(value) && Number(value) >= low && Number(value) <= high ? Number(value) : this.problem(field, "INVALID_VALUE");
  }
  word<T extends string>(field: string, words: Readonly<Record<T, readonly string[]>>, need = false): T | null {
    const value = (need ? this.required(field) : this.text(field)).toLowerCase();
    if (!value) return null;
    const found = (Object.entries(words) as [T, readonly string[]][]).find(([key, list]) => key === value || list.some((w) => w.toLowerCase() === value));
    return found ? found[0] : this.problem(field, "INVALID_VALUE");
  }
}

export interface Document { lines: Line[]; encoding: string; unknownColumns: string[] }

/** Liste aus JSON: ein Objekt je Zeile mit denselben Überschriften wie in der CSV-Datei. */
function fromJson(value: unknown) {
  const cell = (x: unknown) => x === null || x === undefined ? "" : typeof x === "boolean" ? (x ? "ja" : "nein") : typeof x === "number" ? (/\.\d{3}$/.test(String(x)) ? `${x}0` : String(x)) : typeof x === "string" ? x : undefined;
  if (!Array.isArray(value) || !value.length || value.some((x) => typeof x !== "object" || x === null || Array.isArray(x))) throw new AppError(422, "IMPORT_JSON");
  if (value.length > MAX_ROWS) throw new AppError(422, "CSV_TOO_MANY_ROWS");
  const header = [...new Set(value.flatMap((x) => Object.keys(x as object)))];
  if (header.length > 100) throw new AppError(422, "CSV_TOO_MANY_COLUMNS");
  const rows = value.map((x, i) => ({ line: i + 2, cells: header.map((h) => {
    const text = cell((x as Record<string, unknown>)[h]);
    if (text === undefined) throw new AppError(422, "IMPORT_JSON");
    if (text.length > 5000) throw new AppError(422, "CSV_CELL_TOO_LONG");
    return text;
  }) }));
  return { header, rows, encoding: "json" };
}
function fromCsv(bytes: Buffer) {
  const { text, encoding } = decodeCsv(bytes);
  try { return { ...parseCsv(text, { maxRows: MAX_ROWS, maxColumns: 100, maxCellLength: 5000 }), encoding }; } catch (e) {
    if (e instanceof CsvError) throw new AppError(422, e.code, { hint: `line ${e.line}` });
    throw e;
  }
}
export function readDocument(input: unknown, columns: readonly Column[], lang: Lang): Document {
  const doc = Buffer.isBuffer(input) ? fromCsv(input) : fromJson(input);
  const known = new Map(columns.flatMap(([header, field, ...aliases]) => [header, field, ...aliases].map((h) => [h.toLowerCase(), field] as const)));
  const fields = doc.header.map((h) => known.get(h.trim().toLowerCase())), used = fields.filter(Boolean);
  if (!used.length) throw new AppError(422, "IMPORT_NO_COLUMNS");
  if (new Set(used).size !== used.length) throw new AppError(422, "IMPORT_COLUMN_TWICE");
  if (!doc.rows.length) throw new AppError(422, "CSV_EMPTY");
  const column = (field: string) => doc.header[fields.indexOf(field)] ?? columns.find((x) => x[1] === field)?.[0] ?? field;
  return {
    encoding: doc.encoding, unknownColumns: doc.header.filter((h, i) => h && !fields[i]),
    lines: doc.rows.map(({ line, cells }) => {
      const values = new Map<string, string>();
      fields.forEach((field, i) => { if (field) values.set(field, unescapeFormula((cells[i] ?? "").trim()).trim()); });
      const row = new Line(line, values, column, lang);
      if (cells.slice(doc.header.length).some((x) => x.trim())) row.problem("", "IMPORT_EXTRA_CELLS");
      return row;
    }),
  };
}

export interface Partner { id: string; name: string; customer: boolean; supplier: boolean; person: boolean }
/** Sucht Geschäftspartner über Nummer, bisherige Nummer oder genauen Namen; ein mehrfach vergebener Name ist nicht eindeutig. */
export async function partnerFinder(c: Client) {
  const { rows } = await c.query("SELECT id, name, is_customer AS customer, is_supplier AS supplier, kind = 'person' AS person, lower(name) AS key, ARRAY[lower(number), lower(coalesce(customer_number, '')), lower(coalesce(supplier_number, ''))] AS numbers, lower(legacy_number) AS legacy FROM business_partner WHERE status <> 'archived'");
  const numbers = Map.groupBy(rows.flatMap((r) => (r.numbers as string[]).filter(Boolean).map((n) => ({ n, r: r as Partner }))), (x) => x.n), names = Map.groupBy(rows as (Partner & { key: string })[], (r) => r.key);
  const legacy = Map.groupBy((rows as (Partner & { legacy: string })[]).filter((r) => r.legacy), (r) => r.legacy);
  return (row: Line): Partner | null => {
    const wanted = row.required("Partner").toLowerCase();
    if (!wanted) return null;
    const list = new Map((numbers.get(wanted)?.map((x) => x.r) ?? legacy.get(wanted) ?? names.get(wanted) ?? []).map((x) => [x.id, x]));
    return list.size === 1 ? [...list.values()][0]! : row.problem("Partner", list.size ? "IMPORT_PARTNER_AMBIGUOUS" : "IMPORT_PARTNER_UNKNOWN");
  };
}

export interface Context { c: Client; p: Principal; lang: Lang; today: string; runId: string; fileName: string; activate: boolean }
/** Eine Art der Übernahme. `unit` legt an, was zusammengehört; Meldungen an einer Zeile verwerfen die ganze Einheit. */
export interface Takeover {
  kind: Kind; permission: string; columns: readonly Column[]; example: Readonly<Record<string, string>>;
  group?(line: Line): string;
  start(x: Context): Promise<(lines: Line[]) => Promise<void>>;
  /** Summen zum Abgleich mit dem Altsystem */
  totals(x: Context): Promise<Record<string, string | number>>;
}
