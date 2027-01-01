import { readFile } from "node:fs/promises";
import { add, CASH_TAXES, cashSummary, isTaxedCase, isZero, round } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { zipFiles } from "../finance/ledger.ts";
import { shiftData } from "./core.ts";
import type { Master } from "./shift.ts";

// Kassenexport nach der Digitalen Schnittstelle der Finanzverwaltung für Kassensysteme (DSFinV-K 2.4) mit index.xml nach dem Beschreibungsstandard.
// Aufbau, Dateinamen, Spalten und Formate sind getestet; ob ein Prüfer den Export ohne Rückfrage einliest, zeigt erst eine echte Prüfsoftware.

export const DTD = "gdpdu-01-09-2004.dtd";
/** Datei, Tabelle, Spalten nach den drei gemeinsamen (Kasse, Zeitpunkt, Nummer des Abschlusses). a = Text mit Höchstlänge, n = Zahl mit Nachkommastellen, b = 0/1, d = Ortszeit */
export const TABLES: readonly [string, string, string][] = [
  ["lines.csv", "Bonpos", "BON_ID:a40 POS_ZEILE:a50 GUTSCHEIN_NR:a50 ARTIKELTEXT:a255 POS_TERMINAL_ID:a50 GV_TYP:a30 GV_NAME:a40 INHAUS:b P_STORNO:b AGENTUR_ID:n0 ART_NR:a50 GTIN:a50 WARENGR_ID:a40 WARENGR:a50 MENGE:n3 FAKTOR:n3 EINHEIT:a50 STK_BR:n5"],
  ["lines_vat.csv", "Bonpos_USt", "BON_ID:a40 POS_ZEILE:a50 UST_SCHLUESSEL:n0 POS_BRUTTO:n5 POS_NETTO:n5 POS_UST:n5"],
  ["itemamounts.csv", "Bonpos_Preisfindung", "BON_ID:a40 POS_ZEILE:a50 TYP:a20 UST_SCHLUESSEL:n0 PF_BRUTTO:n5 PF_NETTO:n5 PF_UST:n5"],
  ["subitems.csv", "Bonpos_Zusatzinfo", "BON_ID:a40 POS_ZEILE:a50 ZI_ART_NR:a50 ZI_GTIN:a50 ZI_NAME:a50 ZI_WARENGR_ID:a40 ZI_WARENGR:a50 ZI_MENGE:n3 ZI_FAKTOR:n3 ZI_EINHEIT:a50 ZI_UST_SCHLUESSEL:n0 ZI_BASISPREIS_BRUTTO:n5 ZI_BASISPREIS_NETTO:n5 ZI_BASISPREIS_UST:n5"],
  ["transactions.csv", "Bonkopf", "BON_ID:a40 BON_NR:n0 BON_TYP:a30 BON_NAME:a60 TERMINAL_ID:a50 BON_STORNO:b BON_START:d BON_ENDE:d BEDIENER_ID:a50 BEDIENER_NAME:a50 UMS_BRUTTO:n2 KUNDE_NAME:a50 KUNDE_ID:a50 KUNDE_TYP:a50 KUNDE_STRASSE:a60 KUNDE_PLZ:a10 KUNDE_ORT:a62 KUNDE_LAND:a3 KUNDE_USTID:a15 BON_NOTIZ:a255"],
  ["transactions_vat.csv", "Bonkopf_USt", "BON_ID:a40 UST_SCHLUESSEL:n0 BON_BRUTTO:n5 BON_NETTO:n5 BON_UST:n5"],
  ["allocation_groups.csv", "Bonkopf_AbrKreis", "BON_ID:a40 ABRECHNUNGSKREIS:a50"],
  ["datapayment.csv", "Bonkopf_Zahlarten", "BON_ID:a40 ZAHLART_TYP:a25 ZAHLART_NAME:a60 ZAHLWAEH_CODE:a3 ZAHLWAEH_BETRAG:n2 BASISWAEH_BETRAG:n2"],
  ["references.csv", "Bon_Referenzen", "BON_ID:a40 POS_ZEILE:a REF_TYP:a20 REF_NAME:a40 REF_DATUM:d REF_Z_KASSE_ID:a50 REF_Z_NR:n0 REF_BON_ID:a40"],
  ["transactions_tse.csv", "TSE_Transaktionen", "BON_ID:a40 TSE_ID:n0 TSE_TANR:n0 TSE_TA_START:a TSE_TA_ENDE:a TSE_TA_VORGANGSART:a30 TSE_TA_SIGZ:n0 TSE_TA_SIG:a512 TSE_TA_FEHLER:a200 TSE_VORGANGSDATEN:a"],
  ["cashpointclosing.csv", "Stamm_Abschluss", "Z_BUCHUNGSTAG:a TAXONOMIE_VERSION:a10 Z_START_ID:a40 Z_ENDE_ID:a40 NAME:a60 STRASSE:a60 PLZ:a10 ORT:a62 LAND:a3 STNR:a20 USTID:a15 Z_SE_ZAHLUNGEN:n2 Z_SE_BARZAHLUNGEN:n2"],
  ["location.csv", "Stamm_Orte", "LOC_NAME:a60 LOC_STRASSE:a60 LOC_PLZ:a10 LOC_ORT:a62 LOC_LAND:a3 LOC_USTID:a15"],
  ["cashregister.csv", "Stamm_Kassen", "KASSE_BRAND:a50 KASSE_MODELL:a50 KASSE_SERIENNR:a70 KASSE_SW_BRAND:a50 KASSE_SW_VERSION:a50 KASSE_BASISWAEH_CODE:a3 KEINE_UST_ZUORDNUNG:b"],
  ["slaves.csv", "Stamm_Terminals", "TERMINAL_ID:a50 TERMINAL_BRAND:a50 TERMINAL_MODELL:a50 TERMINAL_SERIENNR:a70 TERMINAL_SW_BRAND:a50 TERMINAL_SW_VERSION:a50"],
  ["pa.csv", "Stamm_Agenturen", "AGENTUR_ID:n0 AGENTUR_NAME:a60 AGENTUR_STRASSE:a60 AGENTUR_PLZ:a10 AGENTUR_ORT:a62 AGENTUR_LAND:a3 AGENTUR_STNR:a20 AGENTUR_USTID:a15"],
  ["vat.csv", "Stamm_USt", "UST_SCHLUESSEL:n0 UST_SATZ:n2 UST_BESCHR:a55"],
  ["tse.csv", "Stamm_TSE", "TSE_ID:n0 TSE_SERIAL:a68 TSE_SIG_ALGO:a30 TSE_ZEITFORMAT:a TSE_PD_ENCODING:a5 TSE_PUBLIC_KEY:a512 TSE_ZERTIFIKAT_I:a1000 TSE_ZERTIFIKAT_II:a1000 TSE_ZERTIFIKAT_III:a1000 TSE_ZERTIFIKAT_IV:a1000 TSE_ZERTIFIKAT_V:a1000 TSE_ZERTIFIKAT_VI:a1000 TSE_ZERTIFIKAT_VII:a1000"],
  ["businesscases.csv", "Z_GV_Typ", "GV_TYP:a30 GV_NAME:a40 AGENTUR_ID:n0 UST_SCHLUESSEL:n0 Z_UMS_BRUTTO:n5 Z_UMS_NETTO:n5 Z_UST:n5"],
  ["payment.csv", "Z_Zahlart", "ZAHLART_TYP:a25 ZAHLART_NAME:a60 Z_ZAHLART_BETRAG:n2"],
  ["cash_per_currency.csv", "Z_Waehrungen", "ZAHLART_WAEH:a3 ZAHLART_BETRAG_WAEH:n2"],
];
const COMMON = "Z_KASSE_ID:a50 Z_ERSTELLUNG:d Z_NR:n0";
interface Column { name: string; type: string; size: number | null }
const columnsOf = (spec: string): Column[] => `${COMMON} ${spec}`.split(" ").map((x) => { const [name, t] = x.split(":") as [string, string]; return { name, type: t[0]!, size: t.length > 1 ? Number(t.slice(1)) : null }; });

const localTime = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const local = (d: Date) => localTime.format(d).replace(" ", "T");
/** 1.234,50000: Punkt je Tausend, Komma für die Nachkommastellen */
const numeric = (v: string, places: number) => { const [whole = "0", fraction] = round(v, places).replace("-", "").split("."); return `${v.startsWith("-") && !isZero(round(v, places)) ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}${fraction ? `,${fraction}` : ""}`; };
type Value = string | number | boolean | Date | null | undefined;
type Row = Record<string, Value>;
function cell(c: Column, v: Value): string {
  if (v === null || v === undefined || v === "") return "";
  if (c.type === "b") return v ? "1" : "0";
  if (c.type === "d") return local(v as Date);
  if (c.type === "n") return numeric(String(v), c.size ?? 0);
  const text = String(v).replace(/[\r\n\t]+/g, " ");
  return c.size ? [...text].slice(0, c.size).join("") : text;
}
const quoted = (v: string) => (/[";]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const csv = (columns: Column[], rows: Row[]) => Buffer.from([columns.map((c) => c.name), ...rows.map((r) => columns.map((c) => quoted(cell(c, r[c.name]))))].map((x) => `${x.join(";")}\r\n`).join(""), "utf8");

const xml = (v: string) => v.replace(/[&<>]/g, (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[x]!).replace(/[^\t\n\r -\uD7FF\uE000-\uFFFD]/g, "");
const KEYS = new Set(["Z_KASSE_ID", "Z_ERSTELLUNG", "Z_NR", "BON_ID", "POS_ZEILE"]);
function indexXml(company: Master["company"], tables: readonly [string, string, string][]): Buffer {
  const table = ([file, name, spec]: [string, string, string]) => {
    // Schlüssel stehen am Anfang jeder Datei und im Beschreibungsstandard vor allen anderen Spalten
    const columns = columnsOf(spec), column = (c: Column) => {
      const tag = KEYS.has(c.name) ? "VariablePrimaryKey" : "VariableColumn";
      const type = c.type === "n" ? `<Numeric>${c.size ? `<Accuracy>${c.size}</Accuracy>` : ""}</Numeric>`.replace("<Numeric></Numeric>", "<Numeric/>") : c.type === "b" ? "<Numeric/>" : `<AlphaNumeric/>${c.type === "a" && c.size ? `<MaxLength>${c.size}</MaxLength>` : ""}`;
      return `<${tag}><Name>${c.name}</Name>${type}</${tag}>`;
    };
    return `<Table><URL>${file}</URL><Name>${name}</Name><Description>${name}</Description><UTF8/><DecimalSymbol>,</DecimalSymbol><DigitGroupingSymbol>.</DigitGroupingSymbol><Range><From>2</From></Range><VariableLength><ColumnDelimiter>;</ColumnDelimiter><RecordDelimiter>&#13;&#10;</RecordDelimiter><TextEncapsulator>"</TextEncapsulator>${columns.map(column).join("")}</VariableLength></Table>`;
  };
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE DataSet SYSTEM "${DTD}">\n<DataSet><Version>1.0</Version><DataSupplier><Name>${xml(company.name)}</Name><Location>${xml(company.city)}</Location><Comment>Kassendaten nach DSFinV-K 2.4</Comment></DataSupplier><Media><Name>Kassendaten</Name>${tables.map(table).join("\n")}</Media></DataSet>\n`, "utf8");
}

const PAY: Record<string, [string, string]> = { cash: ["Bar", "Bar"], card: ["Unbar", "Kartenzahlung"] };
const MAX_RECEIPTS = 50_000;
/** Alle abgeschlossenen Kassentage einer Kasse im Zeitraum. Übungen sind keine Geschäftsvorfälle und stehen nicht darin. */
export async function cashExport(c: Client, registerId: string, from: string, to: string): Promise<{ name: string; content: Buffer }> {
  const register = (await c.query("SELECT code FROM cash_register WHERE id = $1", [registerId])).rows[0];
  if (!register) throw new AppError(404, "NOT_FOUND");
  const shifts = (await c.query(
    `SELECT id, number, opened_at, closed_at, master FROM cash_shift WHERE register_id = $1 AND NOT training AND closed_at IS NOT NULL AND (closed_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $2 AND $3 ORDER BY number`, [registerId, from, to])).rows as { id: string; number: number; opened_at: Date; closed_at: Date; master: Master }[];
  if (!shifts.length) throw new AppError(404, "NOT_FOUND");
  const count = (await c.query("SELECT count(*)::int AS n FROM cash_receipt WHERE shift_id = ANY($1)", [shifts.map((s) => s.id)])).rows[0].n;
  if (count > MAX_RECEIPTS) throw new AppError(422, "RANGE_INVALID");
  const files = new Map<string, Row[]>(TABLES.map(([file]) => [file, []]));
  for (const s of shifts) await addShift(c, s, (file, row) => files.get(file)!.push({ Z_KASSE_ID: s.master.register.code, Z_ERSTELLUNG: s.closed_at, Z_NR: s.number, ...row }));
  const at = new Date(), content = TABLES.map(([file, , spec]) => ({ name: file, content: csv(columnsOf(spec), files.get(file)!) }));
  const dtd = await readFile(new URL(`../../../assets/${DTD}`, import.meta.url));
  return { name: `Kassendaten_${register.code}_${from}_${to}.zip`, content: zipFiles([...content, { name: "index.xml", content: indexXml(shifts.at(-1)!.master.company, TABLES) }, { name: DTD, content: dtd }], at) };
}

async function addShift(c: Client, s: { id: string; number: number; master: Master }, put: (file: string, row: Row) => void) {
  const { company, register, tse } = s.master, address = { STRASSE: company.street, PLZ: company.postalCode, ORT: company.city, LAND: COUNTRY[company.country] ?? company.country };
  const receipts = (await c.query(
    `SELECT x.*, x.gross::text AS gross, o.id AS ref_id, z.number AS ref_shift, z.closed_at AS ref_closed, b.number AS partner_number, i.buyer FROM cash_receipt x LEFT JOIN cash_receipt o ON o.id = coalesce(x.reverses_id, x.returns_id) LEFT JOIN cash_shift z ON z.id = o.shift_id
     LEFT JOIN business_partner b ON b.id = x.partner_id LEFT JOIN invoice i ON i.id = x.invoice_id WHERE x.shift_id = $1 ORDER BY x.number`, [s.id])).rows;
  const lines = Map.groupBy((await c.query("SELECT l.*, l.quantity::text, l.unit_gross::text, l.net::text, l.tax::text, l.gross::text, coalesce(p.gtin, '') AS gtin, coalesce(g.name, '') AS product_group, (SELECT v.code FROM cash_voucher v WHERE v.id = l.voucher_id) AS voucher_code FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id LEFT JOIN product p ON p.id = l.product_id LEFT JOIN product_group g ON g.id = p.group_id WHERE r.shift_id = $1 ORDER BY r.number, l.position", [s.id])).rows, (l) => l.receipt_id as string);
  const payments = Map.groupBy((await c.query("SELECT m.receipt_id, m.method, m.amount::text FROM cash_receipt_payment m JOIN cash_receipt r ON r.id = m.receipt_id WHERE r.shift_id = $1 ORDER BY r.number, m.method", [s.id])).rows, (m) => m.receipt_id as string);
  const data = await shiftData(c, s.id), sums = cashSummary(data.lines, data.payments);

  for (const r of receipts) {
    const aborted = r.status === "aborted", id = { BON_ID: r.id }, own = lines.get(r.id) ?? [], buyer = r.partner_name ? r.buyer as { street?: string; postalCode?: string; city?: string; country?: string; vatId?: string } | null : null;
    put("transactions.csv", {
      ...id, BON_NR: r.number, BON_TYP: aborted ? "AVBelegabbruch" : "Beleg", TERMINAL_ID: register.code, BON_STORNO: r.kind === "void", BON_START: r.started_at, BON_ENDE: r.finished_at, BEDIENER_ID: r.operator_id, BEDIENER_NAME: r.operator_name, UMS_BRUTTO: r.gross,
      KUNDE_NAME: r.partner_name, KUNDE_ID: r.partner_name ? r.partner_number : "", KUNDE_STRASSE: buyer?.street, KUNDE_PLZ: buyer?.postalCode, KUNDE_ORT: buyer?.city, KUNDE_LAND: buyer?.country ? COUNTRY[buyer.country] ?? buyer.country : "", KUNDE_USTID: buyer?.vatId, BON_NOTIZ: r.note,
    });
    const taxes = new Map<number, { net: string; tax: string; gross: string }>();
    for (const l of own) {
      const line = { ...id, POS_ZEILE: l.position };
      put("lines.csv", { ...line, ARTIKELTEXT: l.name, POS_TERMINAL_ID: register.code, GV_TYP: l.business_case, GV_NAME: isTaxedCase(l.business_case) ? "" : l.name, GUTSCHEIN_NR: l.voucher_code, INHAUS: false, P_STORNO: false, AGENTUR_ID: 0, ART_NR: l.article, GTIN: l.gtin, WARENGR: l.product_group, MENGE: l.quantity, FAKTOR: 1, EINHEIT: l.unit, STK_BR: l.unit_gross });
      put("lines_vat.csv", { ...line, UST_SCHLUESSEL: l.tax_key, POS_BRUTTO: l.gross, POS_NETTO: l.net, POS_UST: l.tax });
      const t = taxes.get(l.tax_key);
      taxes.set(l.tax_key, { net: add(t?.net ?? "0", l.net), tax: add(t?.tax ?? "0", l.tax), gross: add(t?.gross ?? "0", l.gross) });
    }
    for (const [key, t] of taxes) put("transactions_vat.csv", { ...id, UST_SCHLUESSEL: key, BON_BRUTTO: t.gross, BON_NETTO: t.net, BON_UST: t.tax });
    for (const m of payments.get(r.id) ?? []) put("datapayment.csv", { ...id, ZAHLART_TYP: PAY[m.method]![0], ZAHLART_NAME: PAY[m.method]![1], ZAHLWAEH_CODE: "EUR", ZAHLWAEH_BETRAG: m.amount, BASISWAEH_BETRAG: m.amount });
    // Ganz mit Gutschein bezahlt oder statt Geld ein Gutschein: Der Beleg nennt ausdrücklich keine Zahlung
    if (!aborted && !payments.has(r.id)) put("datapayment.csv", { ...id, ZAHLART_TYP: "Keine", ZAHLART_NAME: "Keine", ZAHLWAEH_CODE: "EUR", ZAHLWAEH_BETRAG: "0.00", BASISWAEH_BETRAG: "0.00" });
    if (r.ref_id) put("references.csv", { ...id, REF_TYP: "Transaktion", REF_DATUM: r.ref_closed ?? r.finished_at, REF_Z_KASSE_ID: register.code, REF_Z_NR: r.ref_shift, REF_BON_ID: r.ref_id });
    if (r.invoice_number) put("references.csv", { ...id, REF_TYP: "ExterneRechnung", REF_DATUM: r.finished_at, REF_BON_ID: r.invoice_number });
    put("transactions_tse.csv", {
      ...id, TSE_ID: tse ? 1 : null, TSE_TANR: r.tse_number, TSE_TA_START: r.tse_started_at?.toISOString(), TSE_TA_ENDE: r.tse_finished_at?.toISOString(), TSE_TA_VORGANGSART: r.tse_state === "signed" ? "Kassenbeleg-V1" : "", TSE_TA_SIGZ: r.tse_counter, TSE_TA_SIG: r.tse_signature,
      TSE_TA_FEHLER: r.tse_state === "signed" ? "" : r.tse_error || "TSE ausgefallen",
    });
  }
  put("cashpointclosing.csv", { TAXONOMIE_VERSION: "2.4", Z_START_ID: receipts[0]?.id, Z_ENDE_ID: receipts.at(-1)?.id, NAME: company.name, ...address, STNR: company.taxNumber, USTID: company.vatId, Z_SE_ZAHLUNGEN: add(sums.cash, sums.card), Z_SE_BARZAHLUNGEN: sums.cash });
  put("location.csv", { LOC_NAME: company.name, LOC_STRASSE: company.street, LOC_PLZ: company.postalCode, LOC_ORT: company.city, LOC_LAND: address.LAND, LOC_USTID: company.vatId });
  put("cashregister.csv", { KASSE_BRAND: "Nexora One", KASSE_MODELL: "Kasse", KASSE_SERIENNR: register.serial, KASSE_SW_BRAND: "Nexora One", KASSE_SW_VERSION: register.software, KASSE_BASISWAEH_CODE: "EUR", KEINE_UST_ZUORDNUNG: false });
  for (const t of CASH_TAXES) put("vat.csv", { UST_SCHLUESSEL: t.key, UST_SATZ: t.rate, UST_BESCHR: t.name });
  if (tse) {
    const certificate = (tse.certificate ?? "").replace(/-----[^-]+-----|\s/g, "");
    put("tse.csv", { TSE_ID: 1, TSE_SERIAL: tse.serial, TSE_SIG_ALGO: tse.algorithm, TSE_ZEITFORMAT: tse.timeFormat, TSE_PD_ENCODING: tse.encoding, TSE_PUBLIC_KEY: tse.publicKey, ...Object.fromEntries(["I", "II", "III", "IV", "V", "VI", "VII"].map((n, i) => [`TSE_ZERTIFIKAT_${n}`, certificate.slice(i * 1000, (i + 1) * 1000)])) });
  }
  const named = new Map<string, Row & { gross: string; net: string; tax: string }>();
  for (const l of data.lines) { const key = `${l.businessCase}|${l.name}|${l.taxKey}`, k = named.get(key); named.set(key, { GV_TYP: l.businessCase, GV_NAME: l.name, UST_SCHLUESSEL: l.taxKey, gross: add(k?.gross ?? "0", l.gross), net: add(k?.net ?? "0", l.net), tax: add(k?.tax ?? "0", l.tax) }); }
  for (const { gross, net, tax, ...x } of named.values()) put("businesscases.csv", { ...x, AGENTUR_ID: 0, Z_UMS_BRUTTO: gross, Z_UMS_NETTO: net, Z_UST: tax });
  for (const m of sums.payments) put("payment.csv", { ZAHLART_TYP: PAY[m.method]![0], ZAHLART_NAME: PAY[m.method]![1], Z_ZAHLART_BETRAG: m.amount });
  put("cash_per_currency.csv", { ZAHLART_WAEH: "EUR", ZAHLART_BETRAG_WAEH: sums.cash });
}
/** Länder nach ISO 3166-1 alpha-3; die Nachbarländer genügen für die Laufkundschaft, sonst bleibt die eingetragene Kennung */
const COUNTRY: Record<string, string> = { DE: "DEU", AT: "AUT", CH: "CHE", NL: "NLD", BE: "BEL", LU: "LUX", FR: "FRA", PL: "POL", CZ: "CZE", DK: "DNK", IT: "ITA", ES: "ESP", GB: "GBR", SE: "SWE" };
