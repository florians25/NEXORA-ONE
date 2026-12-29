import { add, germanNumber, isZero, round } from "@nexora/domain";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Client, Principal } from "../../db.ts";
import { FONTS } from "../form.ts";
import { loadIssuer } from "../letterhead.ts";
import type { ReceiptView } from "./core.ts";
import type { Master, ShiftView } from "./shift.ts";

// Bon und Kassenabschluss: ein gemeinsamer Aufbau aus Zeilen, ausgegeben als Text für die Oberfläche, als PDF (80 mm) und als ESC/POS für Bondrucker.
// Pflichtangaben nach § 6 KassenSichV; bei Verkäufen zugleich die der Rechnung, deren Nummer der Bon trägt.

export type BonLine = { text: string; right?: string; bold?: boolean; big?: boolean; center?: boolean } | { rule: true } | { space: true } | { qr: string };
export interface Bon { title: string; lines: BonLine[] }

const RULE: BonLine = { rule: true }, SPACE: BonLine = { space: true };
const euro = (v: string) => germanNumber(round(v), 2);
const stamp = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const at = (v: Date | string | null) => (v ? stamp.format(new Date(v)).replace(", ", " ") : "");
const percent = (v: string) => `${germanNumber(v)} %`;
const amount = (v: string) => germanNumber(v);
const TRAINING: BonLine[] = [{ text: "*** ÜBUNG ***", bold: true, center: true, big: true }, { text: "Kein gültiger Beleg", center: true }, SPACE];
const METHOD: Record<string, string> = { cash: "Bar", card: "Karte" };
const HEAD: Record<ReceiptView["kind"], string> = { sale: "", invoice_payment: "Zahlung einer Rechnung", void: "STORNO", opening: "Anfangsbestand", deposit: "Einlage", withdrawal: "Entnahme", difference: "Kassendifferenz" };

/** Nachgedruckte Belege abgeschlossener Tage zeigen den Betrieb, wie er am Tag des Abschlusses eingetragen war. */
async function heading(c: Client, p: Principal, shiftId: string): Promise<BonLine[]> {
  const kept = (await c.query("SELECT master -> 'company' AS company FROM cash_shift WHERE id = $1", [shiftId])).rows[0]?.company as Master["company"] | null, i = { ...await loadIssuer(c, p), ...kept };
  return [
    { text: i.name, bold: true, center: true, big: true }, { text: i.street, center: true }, { text: `${i.postalCode} ${i.city}`, center: true }, ...(i.phone ? [{ text: `Tel. ${i.phone}`, center: true }] : []),
    ...(i.vatId ? [{ text: `USt-IdNr. ${i.vatId}`, center: true }] : i.taxNumber ? [{ text: `Steuernummer ${i.taxNumber}`, center: true }] : []), SPACE,
  ];
}

export async function receiptBon(c: Client, p: Principal, r: ReceiptView, copy = false): Promise<Bon> {
  const footer = (await c.query("SELECT receipt_footer FROM cash_register WHERE id = $1", [r.registerId])).rows[0].receipt_footer as string;
  const buyer = r.partnerName && r.invoiceId ? (await c.query("SELECT buyer FROM invoice WHERE id = $1", [r.invoiceId])).rows[0]?.buyer as { street: string; postalCode: string; city: string } | null : null;
  const lines: BonLine[] = [...await heading(c, p, r.shiftId), ...(r.training ? TRAINING : []), ...(copy ? [{ text: "KOPIE", bold: true, center: true }] : []), ...(HEAD[r.kind] ? [{ text: HEAD[r.kind], bold: true, center: true, big: r.kind === "void" }] : [])];
  if (r.status === "aborted") lines.push({ text: "Vorgang abgebrochen", bold: true, center: true });
  lines.push({ text: `Beleg ${r.registerCode}-${r.number ?? ""}`, right: at(r.finishedAt) });
  if (r.invoiceNumber) lines.push({ text: r.kind === "invoice_payment" ? "Rechnung" : r.kind === "void" ? "Stornorechnung" : "Rechnungsnummer", right: r.invoiceNumber });
  if (r.kind === "void") lines.push({ text: "Storno zu Beleg", right: `${r.registerCode}-${r.reversesNumber}` });
  if (r.partnerName) lines.push({ text: `Kunde: ${r.partnerName}` }, ...(buyer?.street ? [{ text: `${buyer.street}, ${buyer.postalCode} ${buyer.city}` }] : []));
  lines.push(RULE);
  for (const l of r.lines) {
    lines.push({ text: l.name, right: `${euro(l.gross)}${r.kind === "sale" || r.kind === "void" ? ` ${LETTER[l.taxKey] ?? ""}` : ""}` });
    if (l.businessCase === "Umsatz") lines.push({ text: `  ${amount(l.quantity)} ${l.unit} x ${euro(l.unitGross)}` });
  }
  lines.push(RULE, { text: r.kind === "sale" || r.kind === "void" ? "Summe EUR" : "Betrag EUR", right: euro(r.gross), bold: true, big: true });
  for (const m of r.payments) lines.push({ text: METHOD[m.method]!, right: euro(r.tendered && m.method === "cash" ? r.tendered : m.amount) });
  if (r.change !== null && !isZero(r.change)) lines.push({ text: "Rückgeld", right: euro(r.change) });
  const taxed = new Map<number, { rate: string; net: string; tax: string; gross: string }>();
  for (const l of r.lines) if (l.businessCase === "Umsatz") { const k = taxed.get(l.taxKey); taxed.set(l.taxKey, { rate: l.taxRate, net: add(k?.net ?? "0", l.net), tax: add(k?.tax ?? "0", l.tax), gross: add(k?.gross ?? "0", l.gross) }); }
  if (taxed.size) {
    lines.push(SPACE);
    for (const [key, t] of taxed) lines.push(key <= 2 ? { text: `${LETTER[key]} ${percent(t.rate)}  Netto ${euro(t.net)}`, right: `MwSt. ${euro(t.tax)}` } : { text: `${LETTER[key] ?? ""} ohne Umsatzsteuer`, right: euro(t.gross) });
    if (taxed.has(6)) lines.push({ text: await exemption(c, r.invoiceId) });
  }
  if (r.note && r.kind !== "sale") lines.push(SPACE, { text: `Grund: ${r.note}` });
  lines.push(RULE, { text: `Kasse ${r.registerCode}`, right: `Bediener: ${r.operator}` }, ...tseLines(r));
  if (footer.trim() && r.kind === "sale") lines.push(SPACE, ...footer.trim().split("\n").map((text) => ({ text, center: true })));
  if (r.training) lines.push(SPACE, ...TRAINING.slice(0, 2));
  return { title: `Kassenbeleg_${r.registerCode}-${r.number ?? "offen"}`, lines };
}
const LETTER: Record<number, string> = { 1: "A", 2: "B", 5: "C", 6: "D" };
/** Bei Kleinunternehmern und Befreiungen gehört der Grund auf den Beleg; er steht schon in der Rechnung. */
const exemption = async (c: Client, invoiceId: string | null): Promise<string> => (invoiceId && (await c.query("SELECT tax_note FROM invoice_item WHERE invoice_id = $1 AND tax_note <> '' LIMIT 1", [invoiceId])).rows[0]?.tax_note) || "Umsatzsteuerfrei";

function tseLines(r: ReceiptView): BonLine[] {
  const t = r.tse, serial = { text: `Seriennr. Kasse: ${r.registerSerial}` };
  if (t.state === "none") return [serial, { text: "Keine TSE angebunden (nur Übung)" }];
  if (t.state !== "signed") return [serial, ...(t.serial ? [{ text: `Seriennr. TSE: ${t.serial}` }] : []), { text: `Beginn ${at(r.startedAt)}` }, { text: `Ende ${at(r.finishedAt)}` }, { text: "TSE ausgefallen", bold: true }];
  return [
    { text: `Beginn ${at(t.startedAt)}` }, { text: `Ende ${at(t.finishedAt)}` }, { text: `TSE-Transaktion ${t.number}`, right: `Signaturzähler ${t.counter}` }, serial, { text: `Seriennr. TSE: ${t.serial}` }, { text: `Prüfwert: ${t.signature}` },
    ...(t.qr ? [{ qr: t.qr }] : []),
  ];
}

const CASES: Record<string, string> = { Anfangsbestand: "Anfangsbestand", Umsatz: "Umsatz", Forderungsaufloesung: "Bezahlte Rechnungen", Privateinlage: "Privateinlagen", Privatentnahme: "Privatentnahmen", Geldtransit: "Geldtransit Bank", DifferenzSollIst: "Kassendifferenz", Auszahlung: "Barausgaben" };
export async function shiftBon(c: Client, p: Principal, s: ShiftView): Promise<Bon> {
  const closed = s.closedAt !== null, lines: BonLine[] = [
    ...await heading(c, p, s.id), ...(s.training ? TRAINING : []), { text: closed ? `Kassenabschluss Z ${s.number}` : `Zwischenstand Tag ${s.number}`, bold: true, center: true, big: true }, { text: `Kasse ${s.registerCode}`, right: s.registerName }, { text: "Geöffnet", right: at(s.openedAt) },
    ...(closed ? [{ text: "Abgeschlossen", right: at(s.closedAt) }] : [{ text: "Stand", right: at(new Date()) }]), ...(s.counts.first ? [{ text: "Belege", right: `${s.counts.first} bis ${s.counts.last}` }] : []), RULE,
  ];
  const cases = new Map<string, string>();
  for (const x of s.summary.cases) cases.set(x.businessCase, add(cases.get(x.businessCase) ?? "0", x.gross));
  for (const [name, gross] of cases) lines.push({ text: CASES[name] ?? name, right: euro(gross), bold: name === "Umsatz" });
  const taxed = s.summary.cases.filter((x) => x.businessCase === "Umsatz");
  if (taxed.length) lines.push(RULE, { text: "Umsatz nach Steuersatz", bold: true });
  for (const t of taxed) lines.push({ text: t.taxKey <= 2 ? percent(t.taxRate) : "ohne Umsatzsteuer", right: euro(t.gross), bold: true }, ...(t.taxKey <= 2 ? [{ text: `  Netto ${euro(t.net)}`, right: `MwSt. ${euro(t.tax)}` }] : []));
  lines.push(RULE, { text: "Zahlungsarten", bold: true }, { text: "Bar", right: euro(s.summary.cash) }, { text: "Karte", right: euro(s.summary.card) });
  if (closed) lines.push(RULE, { text: "Bargeld laut Kasse", right: euro(s.expected) }, { text: "Bargeld gezählt", right: euro(s.counted!), bold: true }, { text: "Differenz", right: euro(s.difference!) });
  lines.push(RULE, { text: "Verkäufe", right: String(s.counts.sales) }, { text: "Stornos", right: String(s.counts.voids) }, { text: "Abgebrochene Vorgänge", right: String(s.counts.aborted) });
  if (s.counts.unsigned) lines.push({ text: "Belege ohne TSE-Signatur", right: String(s.counts.unsigned), bold: true });
  if (s.note) lines.push(SPACE, { text: s.note });
  lines.push(SPACE, { text: closed ? `Abgeschlossen von ${s.closedBy}` : "Kein Abschluss", center: true }, { text: `Seriennr. Kasse: ${s.registerSerial}` });
  return { title: closed ? `Kassenabschluss_${s.registerCode}_Z${s.number}` : `Zwischenstand_${s.registerCode}`, lines };
}

/** QR-Code als Pfad für die Anzeige im Browser */
export function qrPath(value: string): { size: number; path: string } {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: "M" });
  let path = "";
  for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) if (modules.get(x, y)) path += `M${x} ${y}h1v1h-1z`;
  return { size: modules.size, path };
}
export const bonView = (b: Bon) => ({ title: b.title, lines: b.lines.map((l) => ("qr" in l ? { qr: qrPath(l.qr) } : l)) });

// ── PDF, 80 mm breit und so hoch wie der Inhalt ──
const MM = 72 / 25.4, WIDTH = 80 * MM, SIDE = 4 * MM, ROOM = WIDTH - 2 * SIDE;
export async function bonPdf(b: Bon): Promise<Buffer> {
  const draw = (doc: PDFKit.PDFDocument, paint: boolean): number => {
    let y = 5 * MM;
    for (const l of b.lines) {
      if ("rule" in l) { if (paint) doc.moveTo(SIDE, y + 3).lineTo(WIDTH - SIDE, y + 3).lineWidth(0.5).stroke("#000000"); y += 6; continue; }
      if ("space" in l) { y += 5; continue; }
      if ("qr" in l) {
        const q = QRCode.create(l.qr, { errorCorrectionLevel: "M" }).modules, side = 42 * MM, cell = side / q.size, left = (WIDTH - side) / 2;
        if (paint) { for (let i = 0; i < q.size; i++) for (let j = 0; j < q.size; j++) if (q.get(i, j)) doc.rect(left + i * cell, y + 4 + j * cell, cell, cell); doc.fill("#000000"); }
        y += side + 8;
        continue;
      }
      doc.font(l.bold ? "bold" : "regular").fontSize(l.big ? 11 : 8.5).fillColor("#000000");
      const right = l.right ? doc.widthOfString(l.right) + 6 : 0, options = { width: ROOM - right, align: l.center ? "center" as const : "left" as const }, height = doc.heightOfString(l.text || " ", options);
      if (paint) { doc.text(l.text, SIDE, y, options); if (l.right) doc.text(l.right, WIDTH - SIDE - right, y, { width: right, align: "right", lineBreak: false }); }
      y += height + 1.5;
    }
    return y + 6 * MM;
  };
  const make = (height: number) => { const doc = new PDFDocument({ size: [WIDTH, height], margin: 0, info: { Title: b.title } }); doc.registerFont("regular", FONTS.regular); doc.registerFont("bold", FONTS.bold); return doc; };
  const probe = make(1000), height = draw(probe, false), doc = make(Math.max(height, 60 * MM)), chunks: Buffer[] = [];
  const ready = new Promise<Buffer>((resolve, reject) => { doc.on("data", (x: Buffer) => chunks.push(x)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  draw(doc, true);
  doc.end();
  return ready;
}

// ── ESC/POS ──
/** Zeichensatz 858 (Westeuropa mit Eurozeichen); was er nicht kennt, wird umschrieben */
const CP858: Record<string, number> = { ä: 0x84, ö: 0x94, ü: 0x81, Ä: 0x8e, Ö: 0x99, Ü: 0x9a, ß: 0xe1, "€": 0xd5, é: 0x82, è: 0x8a, ê: 0x88, à: 0x85, á: 0xa0, â: 0x83, ç: 0x87, ñ: 0xa4, ó: 0xa2, ô: 0x93, í: 0xa1, ú: 0xa3, "§": 0xf5, "°": 0xf8, "·": 0xfa, "²": 0xfd, "³": 0xfc, "½": 0xab, "¼": 0xac, "×": 0x9e, "®": 0xa9 };
const PLAIN: Record<string, string> = { "–": "-", "—": "-", "„": '"', "“": '"', "”": '"', "‚": "'", "‘": "'", "’": "'", "…": "...", "\u00a0": " ", "\u202f": " " };
export function cp858(text: string): Buffer {
  const out: number[] = [];
  for (const raw of text.normalize("NFC")) for (const ch of PLAIN[raw] ?? raw) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code < 0x7f) out.push(code);
    else if (CP858[ch]) out.push(CP858[ch]);
    else { const base = ch.normalize("NFKD").charCodeAt(0); out.push(base >= 0x20 && base < 0x7f ? base : 0x3f); }
  }
  return Buffer.from(out);
}
function wrap(text: string, width: number): string[] {
  const out = [""];
  for (const word of text.split(" ")) {
    const last = out.at(-1)!;
    if (last && last.length + 1 + word.length <= width) { out[out.length - 1] = `${last} ${word}`; continue; }
    const pieces = Array.from({ length: Math.max(1, Math.ceil(word.length / width)) }, (_, i) => word.slice(i * width, (i + 1) * width));
    if (last) out.push(...pieces); else out.splice(-1, 1, ...pieces);
  }
  return out;
}
/** 48 Zeichen je Zeile bei 80 mm Papier, 32 bei 58 mm */
export function escPos(b: Bon, columns: 48 | 32, drawer: boolean): Buffer {
  const out: Buffer[] = [Buffer.from([0x1b, 0x40, 0x1b, 0x74, 19])];
  if (drawer) out.push(Buffer.from([0x1b, 0x70, 0, 25, 250]));
  for (const l of b.lines) {
    if ("rule" in l) { out.push(Buffer.from(`${"-".repeat(columns)}\n`)); continue; }
    if ("space" in l) { out.push(Buffer.from("\n")); continue; }
    if ("qr" in l) {
      const data = Buffer.from(l.qr, "utf8"), n = data.length + 3;
      out.push(Buffer.from([0x1b, 0x61, 1, 0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 50, 0, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, columns === 48 ? 4 : 3, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 49, 0x1d, 0x28, 0x6b, n & 255, n >> 8, 0x31, 0x50, 0x30]), data, Buffer.from([0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30, 0x0a, 0x1b, 0x61, 0]));
      continue;
    }
    // Große Zeilen sind doppelt hoch, nicht doppelt breit: So passt der Betrag immer daneben
    out.push(Buffer.from([0x1b, 0x45, l.bold ? 1 : 0, 0x1d, 0x21, l.big ? 1 : 0, 0x1b, 0x61, l.center ? 1 : 0]));
    const right = (l.right ?? "").slice(0, columns - 8), parts = wrap(l.text, right ? columns - right.length - 1 : columns);
    parts.forEach((text, i) => out.push(cp858(i || !right ? text : text.padEnd(columns - right.length) + right), Buffer.from("\n")));
  }
  return Buffer.concat([...out, Buffer.from([0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 66, 0])]);
}
