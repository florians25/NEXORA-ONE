import { add, compare, isZero, percentOf, round, subtract } from "./money.ts";
import { parseCsv } from "./csv.ts";
import { el, xmlAll, xmlFind, xmlText, type XmlNode } from "./xml.ts";

// Bankkonten, Kontoauszüge (CAMT.053, CSV) und SEPA-Dateien (pain.001, pain.008)

export const normalizeIban = (value: string) => value.replace(/\s/g, "").toUpperCase();
const IBAN_LENGTH: Record<string, number> = { AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27 };
const mod97 = (value: string) => {
  const digits = [...value].map((c) => (c >= "A" ? String(c.charCodeAt(0) - 55) : c)).join("");
  return BigInt(digits) % 97n;
};
/** Länge und Prüfziffer nach ISO 13616; ob das Konto existiert, weiß nur die Bank. */
export function isIban(value: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(value)) return false;
  return IBAN_LENGTH[value.slice(0, 2)] === value.length && mod97(value.slice(4) + value.slice(0, 4)) === 1n;
}
export const isBic = (value: string) => /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value);
/** Gläubiger-Identifikationsnummer; die dreistellige Geschäftsbereichskennung zählt nicht zur Prüfziffer. */
export const isCreditorId = (value: string) => /^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/.test(value) && mod97(value.slice(7) + value.slice(0, 4)) === 1n;

export interface BankEntry {
  bookedOn: string; valueOn: string; amount: string; currency: string;
  counterparty: string; iban: string; purpose: string; endToEndId: string; bankReference: string;
}
export interface BankStatement { iban: string; statementId: string; opening: string | null; closing: string | null; entries: BankEntry[] }
export type BankErrorCode = "BANK_FORMAT" | "BANK_AMOUNT" | "BANK_DATE" | "BANK_BALANCE" | "BANK_COLUMNS";
export class BankError extends Error {
  code: BankErrorCode; line: number;
  constructor(code: BankErrorCode, line = 0) { super(code); this.code = code; this.line = line; }
}
const amountOf = (n: XmlNode | undefined, credit: string) => {
  const raw = xmlText(n);
  if (!/^\d+(\.\d+)?$/.test(raw) || raw.length > 20) throw new BankError("BANK_AMOUNT");
  if (credit !== "CRDT" && credit !== "DBIT") throw new BankError("BANK_FORMAT");
  return round(credit === "DBIT" && !isZero(raw) ? `-${raw}` : raw);
};
const dayOf = (n: XmlNode | undefined) => {
  const day = (xmlText(n, "Dt") || xmlText(n, "DtTm")).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BankError("BANK_DATE");
  return day;
};

/** CAMT.053 ab Version 02. Sammelbuchungen mit Einzelbeträgen werden aufgelöst, wenn ihre Summe stimmt. */
export function readCamt053(root: XmlNode): BankStatement[] {
  if (root.name !== "Document" || !root.ns.startsWith("urn:iso:std:iso:20022:tech:xsd:camt.053.001.")) throw new BankError("BANK_FORMAT");
  const statements = xmlAll(root, "BkToCstmrStmt/Stmt");
  if (!statements.length) throw new BankError("BANK_FORMAT");
  return statements.map((s) => {
    const balance = (...codes: string[]) => { const b = xmlAll(s, "Bal").find((x) => codes.includes(xmlText(x, "Tp/CdOrPrtry/Cd"))); return b ? amountOf(xmlFind(b, "Amt"), xmlText(b, "CdtDbtInd")) : null; };
    const entries: BankEntry[] = [];
    let total = "0";
    for (const n of xmlAll(s, "Ntry")) {
      // Vorgemerkte Umsätze sind noch nicht gebucht
      const status = xmlText(n, "Sts/Cd") || xmlText(n, "Sts");
      if (status && status !== "BOOK") continue;
      const credit = xmlText(n, "CdtDbtInd"), amount = amountOf(xmlFind(n, "Amt"), credit), currency = xmlFind(n, "Amt")!.attributes.Ccy ?? "EUR";
      total = add(total, amount);
      const details = xmlAll(n, "NtryDtls/TxDtls");
      const base = { bookedOn: dayOf(xmlFind(n, "BookgDt")), valueOn: xmlFind(n, "ValDt") ? dayOf(xmlFind(n, "ValDt")) : dayOf(xmlFind(n, "BookgDt")), currency };
      const reference = xmlText(n, "AcctSvcrRef");
      const read = (d: XmlNode | undefined, value: string, part: string): BankEntry => {
        const incoming = !value.startsWith("-");
        // Name steht je nach Version direkt oder unter Pty
        const role = incoming ? "Dbtr" : "Cdtr", other = xmlFind(d, `RltdPties/${role}`), account = xmlFind(d, `RltdPties/${role}Acct/Id`);
        const e2e = xmlText(d, "Refs/EndToEndId");
        const structured = xmlAll(d, "RmtInf/Strd/CdtrRefInf/Ref").map((x) => x.text.trim());
        return { ...base, amount: value, counterparty: (xmlText(other, "Nm") || xmlText(other, "Pty/Nm")).slice(0, 200), iban: xmlText(account, "IBAN"),
          purpose: ([...xmlAll(d, "RmtInf/Ustrd").map((x) => x.text.trim()), ...structured].join(" ") || xmlText(n, "AddtlNtryInf")).slice(0, 1000),
          endToEndId: e2e === "NOTPROVIDED" ? "" : e2e.slice(0, 100), bankReference: (reference || xmlText(d, "Refs/AcctSvcrRef")) + part };
      };
      const amounts = details.map((d) => xmlFind(d, "AmtDtls/TxAmt/Amt") ?? xmlFind(d, "Amt"));
      const split = details.length > 1 && amounts.every(Boolean) ? amounts.map((a) => amountOf(a, credit)) : null;
      if (split && compare(add("0", ...split), amount) === 0) details.forEach((d, i) => entries.push(read(d, split[i]!, `/${i + 1}`)));
      else entries.push(read(details[0], amount, ""));
    }
    const opening = balance("OPBD", "PRCD"), closing = balance("CLBD");
    if (opening !== null && closing !== null && compare(add(opening, total), closing) !== 0) throw new BankError("BANK_BALANCE");
    return { iban: normalizeIban(xmlText(s, "Acct/Id/IBAN")), statementId: xmlText(s, "Id").slice(0, 100), opening, closing, entries };
  });
}

const CSV_COLUMNS: Record<keyof Omit<BankEntry, "currency">, RegExp> = {
  bookedOn: /^(buchungstag|buchungsdatum|booking date|datum)$/i, valueOn: /^(valuta(datum)?|wertstellung(sdatum)?|value date)$/i, amount: /^(betrag|umsatz|amount)( \(?€\)?| \(?eur\)?)?$/i,
  counterparty: /^(beguenstigter\/zahlungspflichtiger|begünstigter ?\/ ?(zahlungspflichtiger|auftraggeber)|name zahlungsbeteiligter|zahlungsempfänger\*?in|name|auftraggeber|counterparty)$/i,
  iban: /^(kontonummer\/iban|iban( zahlungsbeteiligter)?|gegenkonto|kontonummer)$/i, purpose: /^(verwendungszweck|purpose|vwz)$/i,
  endToEndId: /^(kundenreferenz \(end-to-end\)|end-to-end-?(id|referenz)|kundenreferenz)$/i, bankReference: /^(bankreferenz|referenz|sammlerreferenz)$/i,
};
/** Deutsche und englische Schreibweise; mehrdeutige Angaben werden abgelehnt statt geraten. */
export function parseAmount(raw: string): string | null {
  const v = raw.replace(/[\s\u00a0€]|EUR/g, "").replace(/^\+/, "");
  if (/^-?\d{1,3}(\.\d{3})*,\d{1,2}$|^-?\d+,\d{1,2}$/.test(v)) return round(v.replaceAll(".", "").replace(",", "."));
  if (/^-?\d+(\.\d{1,2})?$/.test(v)) return round(v);
  if (/^-?\d{1,3}(,\d{3})+\.\d{2}$/.test(v)) return round(v.replaceAll(",", ""));
  return null;
}
function csvDay(raw: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(raw.trim());
  const day = m ? `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}` : raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(day) ? day : null;
}
export function readBankCsv(text: string): BankEntry[] {
  const doc = parseCsv(text, { maxRows: 5000 });
  const index = Object.fromEntries(Object.entries(CSV_COLUMNS).map(([k, r]) => [k, doc.header.findIndex((h) => r.test(h))])) as Record<keyof typeof CSV_COLUMNS, number>;
  if (index.bookedOn < 0 || index.amount < 0) throw new BankError("BANK_COLUMNS", 1);
  return doc.rows.map(({ line, cells }) => {
    const cell = (k: keyof typeof CSV_COLUMNS) => (index[k] < 0 ? "" : (cells[index[k]] ?? "").trim());
    const bookedOn = csvDay(cell("bookedOn")), amount = parseAmount(cell("amount"));
    if (!bookedOn) throw new BankError("BANK_DATE", line);
    if (amount === null) throw new BankError("BANK_AMOUNT", line);
    return { bookedOn, valueOn: csvDay(cell("valueOn")) ?? bookedOn, amount, currency: "EUR", counterparty: cell("counterparty").slice(0, 200), iban: isIban(normalizeIban(cell("iban"))) ? normalizeIban(cell("iban")) : "",
      purpose: cell("purpose").slice(0, 1000), endToEndId: cell("endToEndId").slice(0, 100), bankReference: cell("bankReference").slice(0, 100) };
  });
}
/** Merkmale eines Umsatzes für die Dublettenprüfung; gleiche Umsätze desselben Tages trennt die laufende Nummer. */
export function entryKeys(entries: readonly BankEntry[]): string[] {
  const seen = new Map<string, number>();
  return entries.map((e) => {
    // Verwendungszwecke umbrechen Banken je Format unterschiedlich: Leerzeichen zählen nicht
    const key = [e.bookedOn, e.amount, e.currency, e.iban, e.purpose.replace(/\s/g, "").toLowerCase(), e.endToEndId].join("|");
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return `${key}|${n}`;
  });
}

// ── Zuordnungsvorschläge ──

export interface OpenItemInfo { id: string; side: "receivable" | "payable"; number: string; /** Belegnummer des Lieferanten */ externalNumber: string; partnerName: string; ibans: string[]; open: string; discountOn: string | null; discountPercent: string; amount: string; endToEndIds: string[] }
export interface MatchSuggestion { itemId: string; score: number; reasons: ("end_to_end" | "number" | "iban" | "amount" | "amount_discount" | "name")[]; amount: string; discount: string }
const words = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
const tight = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Skonto, das am Buchungstag noch gilt. */
export function allowedDiscount(item: Pick<OpenItemInfo, "amount" | "open" | "discountOn" | "discountPercent">, day: string): string {
  if (!item.discountOn || day > item.discountOn || compare(item.amount, item.open) !== 0) return "0.00";
  return percentOf(item.amount, item.discountPercent);
}
/** Vorschläge, beste zuerst. Selbsttätig zugeordnet wird nur, was `sureMatch` als eindeutig erkennt und der Mandant dafür freigibt. */
export function suggestMatches(e: BankEntry, items: readonly OpenItemInfo[]): MatchSuggestion[] {
  const text = tight(`${e.purpose} ${e.endToEndId}`), name = words(e.counterparty);
  // Eine Forderung sinkt durch Zahlungseingang, eine Verbindlichkeit durch Zahlungsausgang
  return items.map((i): MatchSuggestion => {
    const value = i.side === "receivable" ? e.amount : e.amount.startsWith("-") ? e.amount.slice(1) : `-${e.amount}`;
    const reasons: MatchSuggestion["reasons"] = [];
    let score = 0;
    const hit = (points: number, reason: MatchSuggestion["reasons"][number]) => { score += points; reasons.push(reason); };
    if (e.endToEndId && i.endToEndIds.includes(e.endToEndId)) hit(100, "end_to_end");
    else if ([i.number, i.externalNumber].some((n) => tight(n).length >= 4 && text.includes(tight(n)))) hit(60, "number");
    if (e.iban && i.ibans.includes(e.iban)) hit(20, "iban");
    const partner = words(i.partnerName);
    if (name && partner && (name.includes(partner) || partner.includes(name))) hit(10, "name");
    const discount = allowedDiscount(i, e.valueOn);
    let applied = "0.00";
    if (compare(value, i.open) === 0) hit(25, "amount");
    else if (!isZero(discount) && compare(value, subtract(i.open, discount)) === 0) { hit(25, "amount_discount"); applied = discount; }
    const sameSign = !isZero(value) && value.startsWith("-") === i.open.startsWith("-");
    const magnitude = (v: string) => v.replace("-", "");
    const amount = !sameSign ? "0.00" : applied !== "0.00" ? value : compare(magnitude(value), magnitude(i.open)) > 0 ? i.open : value;
    return { itemId: i.id, score: sameSign ? score : 0, reasons, amount: round(amount), discount: applied };
  }).filter((s) => s.score >= 25).sort((a, b) => b.score - a.score || a.itemId.localeCompare(b.itemId)).slice(0, 5);
}

// ── SEPA-Dateien ──

export interface SepaParty { name: string; iban: string; bic?: string }
export interface SepaTransfer extends SepaParty { endToEndId: string; amount: string; purpose: string }
export interface SepaDebit extends SepaTransfer { mandateReference: string; mandateSignedOn: string; sequence: "FRST" | "RCUR" | "OOFF" }
const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss", "&": "+", "€": "EUR" };
/** Zeichenvorrat des SEPA-Zahlungsverkehrs */
export const sepaText = (value: string, max: number) => value.replace(/[äöüÄÖÜß&€]/g, (c) => UMLAUTS[c]!).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const agent = (tag: string, bic?: string) => el(tag, [el("FinInstnId", bic ? [el("BICFI", bic)] : [el("Othr", [el("Id", "NOTPROVIDED")])])]);
const account = (tag: string, iban: string) => el(tag, [el("Id", [el("IBAN", iban)])]);
const header = (tag: string, id: string, createdAt: string, count: number, sum: string, name: string) =>
  el(tag, [el("MsgId", id), el("CreDtTm", createdAt), el("NbOfTxs", String(count)), el("CtrlSum", sum), el("InitgPty", [el("Nm", sepaText(name, 70))])]);
const wrap = (schema: string, tag: string, content: string[]) => `<?xml version="1.0" encoding="UTF-8"?>\n${el("Document", [el(tag, content)], { xmlns: `urn:iso:std:iso:20022:tech:xsd:${schema}` })}`;
const total = (list: readonly { amount: string }[]) => add("0", ...list.map((t) => t.amount));

export interface SepaFile { messageId: string; createdAt: string; executionOn: string; own: SepaParty; creditorId?: string }
/** Überweisungen als pain.001.001.09. Die Datei wird nur erzeugt; übertragen und freigegeben wird sie bei der Bank. */
export function writePain001(f: SepaFile, transfers: readonly SepaTransfer[]): string {
  return wrap("pain.001.001.09", "CstmrCdtTrfInitn", [
    header("GrpHdr", f.messageId, f.createdAt, transfers.length, total(transfers), f.own.name),
    el("PmtInf", [
      el("PmtInfId", f.messageId), el("PmtMtd", "TRF"), el("BtchBookg", "false"), el("NbOfTxs", String(transfers.length)), el("CtrlSum", total(transfers)),
      el("PmtTpInf", [el("SvcLvl", [el("Cd", "SEPA")])]), el("ReqdExctnDt", [el("Dt", f.executionOn)]),
      el("Dbtr", [el("Nm", sepaText(f.own.name, 70))]), account("DbtrAcct", f.own.iban), agent("DbtrAgt", f.own.bic), el("ChrgBr", "SLEV"),
      ...transfers.map((t) => el("CdtTrfTxInf", [
        el("PmtId", [el("EndToEndId", t.endToEndId)]), el("Amt", [el("InstdAmt", t.amount, { Ccy: "EUR" })]), t.bic ? agent("CdtrAgt", t.bic) : "",
        el("Cdtr", [el("Nm", sepaText(t.name, 70))]), account("CdtrAcct", t.iban), el("RmtInf", [el("Ustrd", sepaText(t.purpose, 140))])])),
    ]),
  ]);
}
/** Lastschriften als pain.008.001.08, je Sequenz ein Block. */
export function writePain008(f: SepaFile, scheme: "CORE" | "B2B", debits: readonly SepaDebit[]): string {
  const sequences = [...new Set(debits.map((d) => d.sequence))].sort();
  return wrap("pain.008.001.08", "CstmrDrctDbtInitn", [
    header("GrpHdr", f.messageId, f.createdAt, debits.length, total(debits), f.own.name),
    ...sequences.map((sequence) => {
      const list = debits.filter((d) => d.sequence === sequence);
      return el("PmtInf", [
        el("PmtInfId", `${f.messageId.slice(0, 30)}-${sequence}`), el("PmtMtd", "DD"), el("BtchBookg", "false"), el("NbOfTxs", String(list.length)), el("CtrlSum", total(list)),
        el("PmtTpInf", [el("SvcLvl", [el("Cd", "SEPA")]), el("LclInstrm", [el("Cd", scheme)]), el("SeqTp", sequence)]), el("ReqdColltnDt", f.executionOn),
        el("Cdtr", [el("Nm", sepaText(f.own.name, 70))]), account("CdtrAcct", f.own.iban), agent("CdtrAgt", f.own.bic), el("ChrgBr", "SLEV"),
        el("CdtrSchmeId", [el("Id", [el("PrvtId", [el("Othr", [el("Id", f.creditorId), el("SchmeNm", [el("Prtry", "SEPA")])])])])]),
        ...list.map((d) => el("DrctDbtTxInf", [
          el("PmtId", [el("EndToEndId", d.endToEndId)]), el("InstdAmt", d.amount, { Ccy: "EUR" }),
          el("DrctDbtTx", [el("MndtRltdInf", [el("MndtId", d.mandateReference), el("DtOfSgntr", d.mandateSignedOn)])]),
          agent("DbtrAgt", d.bic), el("Dbtr", [el("Nm", sepaText(d.name, 70))]), account("DbtrAcct", d.iban), el("RmtInf", [el("Ustrd", sepaText(d.purpose, 140))])])),
      ]);
    }),
  ]);
}
