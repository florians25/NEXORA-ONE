/** CSV nach RFC 4180 ohne Abhängigkeiten, mit Schutz vor Formelausführung in Tabellenprogrammen. */

export type CsvSeparator = ";" | "," | "\t";
export interface CsvRecord {
  /** Physische Zeile, in der der Datensatz beginnt (ab 1) */
  line: number;
  cells: string[];
}
export interface CsvDocument {
  separator: CsvSeparator;
  header: string[];
  rows: CsvRecord[];
}
export interface CsvLimits {
  maxRows?: number;
  maxColumns?: number;
  maxCellLength?: number;
}
export type CsvErrorCode = "CSV_EMPTY" | "CSV_QUOTE" | "CSV_TOO_MANY_ROWS" | "CSV_TOO_MANY_COLUMNS" | "CSV_CELL_TOO_LONG" | "IMPORT_COLUMN_TWICE" | "PLAN_NO_NAME";

export class CsvError extends Error {
  code: CsvErrorCode;
  line: number;
  constructor(code: CsvErrorCode, line: number) {
    super(`${code} in Zeile ${line}`);
    this.code = code;
    this.line = line;
  }
}

export type CsvEncoding = "utf-8" | "windows-1252";

/** UTF-8, sonst Windows-1252 (Excel unter Windows). Ein BOM wird entfernt. */
export function decodeCsv(bytes: Uint8Array): { text: string; encoding: CsvEncoding } {
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    // 0x80 bis 0x9F selbst abbilden: manche Laufzeiten behandeln windows-1252 wie ISO-8859-1
    const high = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ";
    let text = "";
    for (const b of bytes) text += b >= 0x80 && b <= 0x9f ? high[b - 0x80] : String.fromCharCode(b);
    return { text, encoding: "windows-1252" };
  }
}

/** Häufigstes Trennzeichen der Kopfzeile außerhalb von Anführungszeichen; Standard ist das Semikolon. */
function detectSeparator(text: string): CsvSeparator {
  const counts: Record<CsvSeparator, number> = { ";": 0, ",": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch in counts) counts[ch as CsvSeparator]++;
  }
  return (["\t", ","] as const).reduce<CsvSeparator>((best, s) => (counts[s] > counts[best] ? s : best), ";");
}

/** Liest Kopfzeile und Datensätze. Leere Zeilen werden übersprungen. */
export function parseCsv(input: string, limits: CsvLimits = {}): CsvDocument {
  const { maxRows = 10_000, maxColumns = 100, maxCellLength = 10_000 } = limits;
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const separator = detectSeparator(text);
  const records: CsvRecord[] = [];
  let cells: string[] = [], cell = "", line = 1, start = 1, quoted = false, closed = false;
  const endCell = () => {
    cells.push(cell);
    cell = "";
    closed = false;
    if (cells.length > maxColumns) throw new CsvError("CSV_TOO_MANY_COLUMNS", start);
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c.trim() !== "")) {
      records.push({ line: start, cells });
      if (records.length > maxRows + 1) throw new CsvError("CSV_TOO_MANY_ROWS", start);
    }
    cells = [];
  };
  const add = (s: string) => {
    cell += s;
    if (cell.length > maxCellLength) throw new CsvError("CSV_CELL_TOO_LONG", start);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const newline = ch === "\n" || ch === "\r";
    const crlf = ch === "\r" && text[i + 1] === "\n";
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { add('"'); i++; }
        else { quoted = false; closed = true; }
      } else {
        add(crlf ? "\r\n" : ch);
        if (newline) line++;
        if (crlf) i++;
      }
    } else if (newline) {
      if (crlf) i++;
      endRecord();
      start = ++line;
    } else if (ch === separator) endCell();
    else if (closed) throw new CsvError("CSV_QUOTE", line);
    else if (ch === '"' && cell === "") quoted = true;
    else add(ch);
  }
  if (quoted) throw new CsvError("CSV_QUOTE", start);
  if (cell !== "" || cells.length || closed) endRecord();
  const [head, ...rows] = records;
  if (!head) throw new CsvError("CSV_EMPTY", 1);
  return { separator, header: head.cells.map((h) => h.trim()), rows };
}

// Vorhandene Apostrophe zählen mit, damit Export und Import sich exakt aufheben
const FORMULA = /^'*[=+\-@\t\r]/;
export const escapeFormula = (value: string) => (FORMULA.test(value) ? `'${value}` : value);
export const unescapeFormula = (value: string) => (value.startsWith("'") && FORMULA.test(value) ? value.slice(1) : value);

/** Schreibt Zeilen mit CRLF; jede Zelle wird gegen Formelausführung entschärft. */
export function toCsv(rows: readonly (readonly string[])[], separator: CsvSeparator = ";"): string {
  const quote = (value: string) =>
    value.includes(separator) || /["\r\n]|^ | $/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return rows.map((row) => `${row.map((v) => quote(escapeFormula(v))).join(separator)}\r\n`).join("");
}
