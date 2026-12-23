import { describe, expect, test } from "vitest";
import { CsvError, decodeCsv, escapeFormula, parseCsv, toCsv, unescapeFormula } from "../src/csv.ts";

const fail = (input: string, limits = {}) => {
  try {
    parseCsv(input, limits);
  } catch (e) {
    return [(e as CsvError).code, (e as CsvError).line];
  }
  return null;
};

describe("CSV lesen", () => {
  test("Anführungszeichen, Umbrüche im Feld, BOM, CRLF und genaue Zeilennummern", () => {
    const doc = parseCsv('\uFEFFName;Ort\r\n"Müller; ""Söhne""";"zwei\r\nZeilen"\r\n\r\nX;\r\n');
    expect(doc).toEqual({
      separator: ";", header: ["Name", "Ort"],
      rows: [{ line: 2, cells: ['Müller; "Söhne"', "zwei\r\nZeilen"] }, { line: 5, cells: ["X", ""] }],
    });
  });
  test.each([["a,b\n1,2", ","], ["a\tb\n1\t2", "\t"], ['"x,y,z";b\n1;2', ";"], ["a\n1", ";"]])("Trennzeichen in %j", (input, separator) => {
    expect(parseCsv(input).separator).toBe(separator);
  });
  test("Fehler mit Zeile und Grenzen", () => {
    expect(fail('a\nb\n"offen\nweiter')).toEqual(["CSV_QUOTE", 3]);
    expect(fail('a\n"x"y')).toEqual(["CSV_QUOTE", 2]);
    expect(fail("\n \n")).toEqual(["CSV_EMPTY", 1]);
    expect(fail("a\n1\n2", { maxRows: 1 })).toEqual(["CSV_TOO_MANY_ROWS", 3]);
    expect(fail("a;b;c", { maxColumns: 2 })).toEqual(["CSV_TOO_MANY_COLUMNS", 1]);
    expect(fail("a\nlang", { maxCellLength: 3 })).toEqual(["CSV_CELL_TOO_LONG", 2]);
  });
  test("UTF-8, sonst Windows-1252", () => {
    expect(decodeCsv(new TextEncoder().encode("Straße €"))).toEqual({ text: "Straße €", encoding: "utf-8" });
    expect(decodeCsv(Uint8Array.from([0x53, 0x74, 0x72, 0x61, 0xdf, 0x65, 0x20, 0x80]))).toEqual({ text: "Straße €", encoding: "windows-1252" });
  });
});

describe("CSV schreiben", () => {
  test("Formeln werden entschärft und beim Import exakt wiederhergestellt", () => {
    for (const value of ["=1+1", "+49 30 1234", "-5", "@cmd", "\tx", "\rx", "'=schon"]) {
      expect(escapeFormula(value)).toBe(`'${value}`);
      expect(unescapeFormula(escapeFormula(value))).toBe(value);
    }
    expect([escapeFormula("O'Hara"), unescapeFormula("'t Hof")]).toEqual(["O'Hara", "'t Hof"]);
  });
  test("Rundlauf", () => {
    const rows = [["a", "b"], ['x;"y"', "1\n2"], [" rand ", "=A1"]];
    const text = toCsv(rows);
    expect(text).toContain("'=A1\r\n");
    const doc = parseCsv(text);
    expect([doc.header, ...doc.rows.map((r) => r.cells.map(unescapeFormula))]).toEqual(rows);
  });
});
