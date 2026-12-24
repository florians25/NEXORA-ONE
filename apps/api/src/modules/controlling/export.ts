import { ctlMetric, escapeFormula } from "@nexora/domain";
import { zipFiles } from "../finance/ledger.ts";

// Tabellen für CSV und XLSX. Zahlen gehen als Zahlen hinaus, jeder Text wird gegen Formelausführung entschärft.

export type Cell = { text: string } | { number: string | null; scale: number };
export interface Sheet { name: string; notes: string[]; header: string[]; rows: Cell[][] }
/** Stunden dezimal, Beträge und Quoten wie berechnet */
export const metricCell = (metric: string, value: string | null): Cell => {
  const unit = ctlMetric(metric)?.unit;
  return { number: value === null ? null : unit === "hours" ? (Number(value) / 60).toFixed(2) : value, scale: unit === "percent" ? 1 : 2 };
};

export function toCsvFile(s: Sheet): Buffer {
  const quote = (v: string) => (/[;"\r\n]|^ | $/.test(v) ? `"${v.replaceAll('"', '""')}"` : v), text = (v: string) => quote(escapeFormula(v));
  // Zahlen haben eine feste Form (Ziffern, Komma, Vorzeichen) und brauchen keinen Schutz
  const cell = (x: Cell) => ("text" in x ? text(x.text) : x.number === null ? "" : /^-?\d+(\.\d+)?$/.test(x.number) ? x.number.replace(".", ",") : text(x.number));
  const lines = [...s.notes.map((n) => text(n)), ...(s.notes.length ? [""] : []), s.header.map(text).join(";"), ...s.rows.map((r) => r.map(cell).join(";"))];
  return Buffer.from(`\ufeff${lines.join("\r\n")}\r\n`, "utf8");
}

const xml = (v: string) => v.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd]/g, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const column = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : column(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
/** XLSX mit einem Blatt. Text steht als Inline-Text in der Zelle und kann keine Formel sein; das führende Zeichen bleibt deshalb unverändert. */
export function toXlsxFile(s: Sheet, at: Date): Buffer {
  let line = 0;
  const row = (cells: string[]) => { line++; return `<row r="${line}">${cells.map((c, i) => c.replace("<c", `<c r="${column(i)}${line}"`)).join("")}</row>`; };
  const text = (v: string, style = 0) => `<c t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const cell = (x: Cell) => ("text" in x ? text(x.text) : x.number === null || !/^-?\d+(\.\d+)?$/.test(x.number) ? "<c/>" : `<c s="${x.scale === 1 ? 3 : 2}"><v>${x.number}</v></c>`);
  const body = [...s.notes.map((n) => row([text(n)])), ...(s.notes.length ? [row([])] : [])], top = line + 1;
  body.push(row(s.header.map((h) => text(h, 1))), ...s.rows.map((r) => row(r.map(cell))));
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${xml(s.name.replace(/[[\]:*?/\\']/g, " ").trim().slice(0, 31) || "Bericht")}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${top}" topLeftCell="A${top + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${s.header.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i ? 18 : 34}" customWidth="1"/>`).join("")}</cols><sheetData>${body.join("")}</sheetData></worksheet>`,
  };
  return zipFiles(Object.entries(files).map(([name, content]) => ({ name, content: Buffer.from(HEAD + content, "utf8") })), at);
}
export const MIME = { csv: "text/csv; charset=utf-8", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf" } as const;
