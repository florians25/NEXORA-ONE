import { add, countedCash, divide, germanNumber, isTaxedCase, isZero, multiply, negate, round } from "@nexora/domain";
import PDFDocument from "pdfkit";
import { PNG } from "pngjs";
import QRCode from "qrcode";
import type { Client, Principal } from "../../db.ts";
import { code128 } from "../code128.ts";
import { FONTS } from "../form.ts";
import { AppError } from "../../errors.ts";
import { loadIssuer, loadStyle } from "../letterhead.ts";
import type { ReceiptView } from "./core.ts";
import { couponPrint, couponsOf, type CouponPrint } from "./coupons.ts";
import type { ShopOrder } from "./orders.ts";
import type { PickupView, SlipView } from "./slips.ts";
import type { Master, ShiftView } from "./shift.ts";

// Bon und Kassenabschluss: ein gemeinsamer Aufbau aus Zeilen, ausgegeben als Text für die Oberfläche, als PDF (80 mm) und als ESC/POS für Bondrucker.
// Pflichtangaben nach § 6 KassenSichV; bei Verkäufen zugleich die der Rechnung, deren Nummer der Bon trägt.

export type BonLine = { text: string; right?: string; bold?: boolean; big?: boolean; center?: boolean } | { rule: true; double?: boolean } | { space: true } | { /** Papier schneiden: Danach beginnt ein eigener Zettel */ cut: true } | { qr: string; caption?: string }
  | { barcode: string } | { logo: Buffer } | { /** Spalten einer Tabelle; ab der zweiten rechtsbündig */ cells: string[]; bold?: boolean };
export interface Bon { title: string; lines: BonLine[] }

const RULE: BonLine = { rule: true }, DOUBLE: BonLine = { rule: true, double: true }, SPACE: BonLine = { space: true };
const euro = (v: string) => germanNumber(round(v), 2);
const stamp = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const at = (v: Date | string | null) => (v ? stamp.format(new Date(v)).replace(", ", " ") : "");
const percent = (v: string) => `${germanNumber(v)} %`;
const amount = (v: string) => germanNumber(v);
const TRAINING: BonLine[] = [{ text: "*** ÜBUNG ***", bold: true, center: true, big: true }, { text: "Kein gültiger Beleg", center: true }, SPACE];
const METHOD: Record<string, string> = { cash: "Bar", card: "Karte" };
const HEAD: Record<ReceiptView["kind"], string> = { sale: "", invoice_payment: "Zahlung einer Rechnung", void: "STORNO", return: "RÜCKGABE", opening: "Anfangsbestand", deposit: "Einlage", withdrawal: "Entnahme", difference: "Kassendifferenz" };

/** Nachgedruckte Belege abgeschlossener Tage zeigen den Betrieb, wie er am Tag des Abschlusses eingetragen war. */
async function heading(c: Client, p: Principal, shiftId: string): Promise<BonLine[]> {
  const kept = (await c.query("SELECT master -> 'company' AS company FROM cash_shift WHERE id = $1", [shiftId || null])).rows[0]?.company as Master["company"] | null, i = { ...await loadIssuer(c, p), ...kept };
  const { logo, website } = await loadStyle(c), contact = [i.phone && `Tel. ${i.phone}`, website.replace(/^https?:\/\//, "")].filter(Boolean);
  return [
    ...(logo ? [{ logo }] : []), { text: i.name, bold: true, center: true, big: true }, { text: [i.street, `${i.postalCode} ${i.city}`.trim()].filter(Boolean).join(" · "), center: true }, ...contact.map((text) => ({ text, center: true })),
    ...(i.vatId ? [{ text: `USt-IdNr. ${i.vatId}`, center: true }] : i.taxNumber ? [{ text: `Steuernummer ${i.taxNumber}`, center: true }] : []), SPACE,
  ];
}

export async function receiptBon(c: Client, p: Principal, r: ReceiptView, copy = false, gift = false): Promise<Bon> {
  if (gift) return giftBon(c, p, r);
  const { footer, link, hint, apart } = (await c.query("SELECT receipt_footer AS footer, receipt_link AS link, receipt_link_text AS hint, coupon_cut AS apart FROM cash_register WHERE id = $1", [r.registerId])).rows[0] as { footer: string; link: string; hint: string; apart: boolean };
  const goods = ["sale", "void", "return"].includes(r.kind), back = r.kind === "void" || r.kind === "return", number = `${r.registerCode}-${r.number ?? ""}`;
  const buyer = r.partnerName && r.invoiceId ? (await c.query("SELECT buyer FROM invoice WHERE id = $1", [r.invoiceId])).rows[0]?.buyer as { street: string; postalCode: string; city: string } | null : null;
  const lines: BonLine[] = [...await heading(c, p, r.shiftId), ...(r.training ? TRAINING : []), ...(copy ? [{ text: "KOPIE", bold: true, center: true }] : []), ...(HEAD[r.kind] ? [{ text: HEAD[r.kind], bold: true, center: true, big: back }] : [])];
  if (r.status === "aborted") lines.push({ text: "Vorgang abgebrochen", bold: true, center: true });
  lines.push({ text: `Beleg ${number}`, right: at(r.finishedAt), bold: true });
  if (r.invoiceNumber) lines.push({ text: r.kind === "invoice_payment" ? "Rechnung" : r.kind === "void" ? "Stornorechnung" : r.kind === "return" ? "Rechnungskorrektur" : "Rechnungsnummer", right: r.invoiceNumber });
  if (r.orderNumber) lines.push({ text: "Auftrag", right: r.orderNumber });
  if (back) lines.push({ text: r.kind === "void" ? "Storno zu Beleg" : "Rückgabe zu Beleg", right: `${r.registerCode}-${r.reversesNumber}` });
  if (r.partnerName) lines.push({ text: `Kunde: ${r.partnerName}` }, ...(buyer?.street ? [{ text: `${buyer.street}, ${buyer.postalCode} ${buyer.city}` }] : []));
  lines.push(RULE, ...(goods ? [{ text: "Artikel", right: "EUR", bold: true }] : []));
  // Eingelöste Gutscheine stehen unter der Summe wie eine Zahlung
  const redeemed = r.lines.filter((l) => l.businessCase === "MehrzweckgutscheinEinloesung"), sold = r.lines.filter((l) => !redeemed.includes(l)), voucherAt = (position: number) => r.vouchers.find((v) => v.position === position);
  for (const l of sold) {
    // Mit Nachlass stehen erst der volle Betrag und darunter, was abgeht
    const less = !isZero(l.discount), full = add(l.gross, l.discount), sign = goods ? ` ${LETTER[l.taxKey] ?? ""}` : "";
    lines.push({ text: l.name, right: `${euro(full)}${sign}` });
    if (l.businessCase === "Umsatz") lines.push({ text: `  ${amount(l.quantity)} ${l.unit} x ${euro(less ? divide(full, l.quantity, 2) : l.unitGross)}${l.article ? `  Art. ${l.article}` : ""}` });
    for (const n of l.serials) lines.push({ text: `  S/N ${n}` });
    if (l.businessCase === "MehrzweckgutscheinKauf") lines.push({ text: `  Nr. ${voucherAt(l.position)?.hint ?? ""}, gültig bis ${date(voucherAt(l.position)?.expiresOn ?? null)}` });
    if (less) lines.push({ text: "  Rabatt", right: `-${euro(l.discount)}${sign}` });
  }
  if (!isZero(r.discount)) lines.push(RULE, { text: "Zwischensumme", right: euro(add(r.total, r.discount)) }, { text: "Rabatt gesamt", right: `-${euro(r.discount)}` }, ...(r.coupon && !isZero(r.coupon.amount) ? [{ text: `  davon Coupon ${r.coupon.title}`, right: `-${euro(r.coupon.amount)}` }] : []));
  lines.push(DOUBLE, { text: goods ? "Summe EUR" : "Betrag EUR", right: euro(r.total), bold: true, big: true }, DOUBLE);
  for (const l of redeemed) { const v = voucherAt(l.position); lines.push({ text: `Gutschein ${v?.hint ?? ""}`, right: euro(negate(l.gross)) }, ...(r.status === "finished" && v && !back ? [{ text: `  Restguthaben ${euro(v.balance)}` }] : [])); }
  for (const m of r.payments) lines.push({ text: METHOD[m.method]!, right: euro(r.tendered && m.method === "cash" ? r.tendered : m.amount) });
  if (r.change !== null && !isZero(r.change)) lines.push({ text: "Rückgeld", right: euro(r.change) });
  const taxed = new Map<number, { rate: string; net: string; tax: string; gross: string }>();
  for (const l of r.lines) if (isTaxedCase(l.businessCase)) { const k = taxed.get(l.taxKey); taxed.set(l.taxKey, { rate: l.taxRate, net: add(k?.net ?? "0", l.net), tax: add(k?.tax ?? "0", l.tax), gross: add(k?.gross ?? "0", l.gross) }); }
  if (taxed.size) {
    lines.push(SPACE, { cells: ["MwSt.", "Netto", "Steuer", "Brutto"], bold: true });
    for (const [key, t] of taxed) lines.push({ cells: [`${LETTER[key] ?? ""} ${key <= 2 ? percent(t.rate) : "ohne"}`, euro(t.net), euro(t.tax), euro(t.gross)] });
    if (taxed.has(6)) lines.push({ text: await exemption(c, r.invoiceId) });
  }
  if (r.note && r.kind !== "sale") lines.push(SPACE, { text: `Grund: ${r.note}` });
  if (r.slip) lines.push({ text: `Kaufzettel ${r.slip.number}`, right: `Verkauf: ${r.slip.seller}` });
  if (goods) lines.push({ text: sold.length === 1 ? "1 Position" : `${sold.length} Positionen`, right: `Bediener: ${r.operator}` });
  else lines.push({ text: `Kasse ${r.registerCode}`, right: `Bediener: ${r.operator}` });
  if (r.pickup) lines.push(SPACE, { text: r.pickup.status === "cancelled" ? `Abholschein ${r.pickup.number} ist ungültig` : `Ware gegen Abholschein ${r.pickup.number}`, bold: true, center: true });
  if (footer.trim() && r.kind === "sale") lines.push(SPACE, ...footer.trim().split("\n").map((text) => ({ text, center: true })));
  // Wer den Einkauf storniert, bekommt auch keinen Coupon dafür
  const extras = r.kind === "sale" && r.status === "finished" && r.voidedBy === null ? await couponsOf(c, r.id) : [];
  for (const x of extras) if (x.kind === "advert") lines.push(SPACE, { text: x.title, bold: true, center: true, big: true }, ...centred(x.text));
  // Der Strichcode trägt die Belegnummer: An der Kasse gescannt, öffnet er den Beleg für Rückgabe oder Storno
  if (r.number && code128(number)) lines.push(SPACE, { barcode: number });
  if (link && r.kind === "sale") lines.push({ qr: link, caption: hint || link.replace(/^https?:\/\//, "") });
  lines.push(RULE, ...tseLines(r));
  if (r.training) lines.push(SPACE, ...TRAINING.slice(0, 2));
  const shop = lines.find((l) => "text" in l && l.big);
  for (const x of extras) if (x.kind === "coupon") {
    // Ein einzelner Zettel braucht den ganzen Kopf, unter dem Bon genügt der Name
    if (apart) lines.push({ cut: true }, ...await heading(c, p, r.shiftId)); else lines.push(SPACE, { text: TEAR, center: true }, SPACE, ...(shop ? [{ ...shop, big: false }] : []));
    lines.push(...couponLines(x));
  }
  return { title: `Kassenbeleg_${r.registerCode}-${r.number ?? "offen"}`, lines };
}
/** Trennzeile vor einem Coupon unter dem Bon; die DOS-Kasse erkennt daran, wo der Beleg endet */
const TEAR = "- - - - hier abtrennen - - - -";
const centred = (text: string): BonLine[] => (text.trim() ? text.trim().split("\n").map((t) => ({ text: t, center: true })) : []);
const couponLines = (x: CouponPrint): BonLine[] => [
  DOUBLE, { text: "COUPON", bold: true, center: true }, { text: x.value, bold: true, center: true, big: true }, DOUBLE, { text: x.title, bold: true, center: true }, ...centred(x.text), ...x.terms.map((text) => ({ text, center: true })),
  { text: `Gültig bis ${date(x.validTo)}`, bold: true, center: true }, ...(x.training ? [{ text: "*** ÜBUNG ***", bold: true, center: true }] : []), SPACE, { barcode: x.code! }, ...(/^97\d{14}$/.test(x.code!) ? [{ text: x.code!.replace(/(.{4})(?=.)/g, "$1 "), center: true }] : []),
];
/** Einzeln ausgegebener Coupon */
export async function couponBon(c: Client, p: Principal, id: string): Promise<Bon> {
  const x = await couponPrint(c, id);
  return { title: `Coupon_${(x.code ?? "").slice(-4)}`, lines: [...await heading(c, p, ""), ...couponLines(x)] };
}
const date = (day: string | null) => (day ? day.split("-").reverse().join(".") : "");

/** Umtauschbeleg zum Verschenken: dieselbe Belegnummer, keine Preise */
async function giftBon(c: Client, p: Principal, r: ReceiptView): Promise<Bon> {
  const number = `${r.registerCode}-${r.number ?? ""}`, lines = [...await heading(c, p, r.shiftId), ...(r.training ? TRAINING : []), { text: "GESCHENKBON", bold: true, center: true, big: true }, { text: `Beleg ${number}`, right: at(r.finishedAt), bold: true }, RULE];
  for (const l of r.lines) if (l.businessCase === "Umsatz") lines.push({ text: l.name, right: `${amount(l.quantity)} ${l.unit}` }, ...(l.article ? [{ text: `  Art. ${l.article}` }] : []), ...l.serials.map((n) => ({ text: `  S/N ${n}` })));
  lines.push(RULE, { text: "Zum Umtausch bitte mitbringen.", center: true }, SPACE, { barcode: number });
  return { title: `Geschenkbon_${number}`, lines };
}

/** Der Gutschein selbst. Sein Strichcode ist bares Geld wert; er steht deshalb nirgends sonst vollständig. */
export async function voucherBon(c: Client, p: Principal, id: string): Promise<Bon> {
  const v = (await c.query("SELECT v.code, v.amount::text, v.balance::text, v.expires_on::text AS expires, v.training, v.created_at, r.shift_id FROM cash_voucher v JOIN cash_receipt r ON r.id = v.receipt_id WHERE v.id = $1", [id])).rows[0];
  if (!v) throw new AppError(404, "NOT_FOUND");
  return { title: `Gutschein_${(v.code as string).slice(-4)}`, lines: [
    ...await heading(c, p, v.shift_id), ...(v.training ? TRAINING : []), DOUBLE, { text: "GUTSCHEIN", bold: true, center: true, big: true }, { text: `${euro(v.amount)} EUR`, bold: true, center: true, big: true }, DOUBLE,
    ...(v.balance === v.amount ? [] : [{ text: "Guthaben jetzt", right: `${euro(v.balance)} EUR`, bold: true }]), { text: "Ausgestellt am", right: at(v.created_at).slice(0, 10) }, { text: "Gültig bis", right: date(v.expires) }, SPACE,
    { barcode: v.code }, { text: (v.code as string).replace(/(.{4})(?=.)/g, "$1 "), center: true }, SPACE, { text: "Auch in Teilbeträgen einlösbar. Keine Barauszahlung. Bitte wie Bargeld aufbewahren.", center: true },
  ] };
}

/** Kaufzettel vom Verkäuferplatz; bezahlt wird mit dem Strichcode an der Kasse */
export async function slipBon(c: Client, p: Principal, s: SlipView): Promise<Bon> {
  const lines: BonLine[] = [...await heading(c, p, ""), { text: "KAUFZETTEL", bold: true, center: true, big: true }, ...(s.status === "open" ? [{ text: "Bitte an der Kasse bezahlen", center: true }] : []), SPACE, { text: `Nr. ${s.number}`, right: at(s.createdAt), bold: true }, { text: "Verkauf", right: s.seller }];
  if (s.customerName) lines.push({ text: "Kunde", right: s.customerName });
  if (s.status !== "open") lines.push({ text: s.status === "paid" ? `ABGEGOLTEN, Beleg ${s.receipt}` : "VERWORFEN", bold: true, center: true });
  lines.push(RULE, { text: "Artikel", right: "EUR", bold: true });
  for (const i of s.items) lines.push({ text: i.name, right: euro(i.gross) }, { text: `  ${amount(i.quantity)} ${i.unit} x ${euro(i.unitGross)}${i.number ? `  Art. ${i.number}` : ""}` }, ...i.serials.map((n) => ({ text: `  S/N ${n}` })), ...(s.pickup && i.location ? [{ text: `  Lagerplatz ${i.location}` }] : []));
  lines.push(DOUBLE, { text: "Summe EUR", right: euro(s.gross), bold: true, big: true }, DOUBLE);
  if (s.pickup) lines.push({ text: "Ausgabe im Lager nach Bezahlung", bold: true, center: true });
  if (s.note) lines.push({ text: s.note });
  return { title: `Kaufzettel_${s.number}`, lines: [...lines, SPACE, { barcode: s.number }, { text: "Kein Beleg. Preise gültig am Ausstellungstag.", center: true }] };
}

/** Abholschein für Kunde und Warenausgabe */
export async function pickupBon(c: Client, p: Principal, a: PickupView): Promise<Bon> {
  const lines: BonLine[] = [...await heading(c, p, ""), ...(a.training ? TRAINING : []), { text: "ABHOLSCHEIN", bold: true, center: true, big: true }, SPACE, { text: `Nr. ${a.number}`, right: at(a.createdAt), bold: true }, { text: "Bezahlt mit Beleg", right: a.receipt }];
  if (a.customerName) lines.push({ text: "Kunde", right: a.customerName });
  if (a.status !== "open") lines.push({ text: a.status === "done" ? `AUSGEGEBEN ${at(a.doneAt)}` : "UNGÜLTIG, VERKAUF STORNIERT", bold: true, center: true });
  lines.push(RULE, { text: "Artikel", right: "Menge", bold: true });
  for (const i of a.items) lines.push({ text: i.name, right: `${amount(i.quantity)} ${i.unit}`, bold: true }, { text: [i.number && `  Art. ${i.number}`, i.location && `Platz ${i.location}`].filter(Boolean).join("  ") || "  Platz nicht hinterlegt" }, ...i.serials.map((n) => ({ text: `  S/N ${n}` })));
  if (a.note) lines.push(RULE, { text: a.note });
  return { title: `Abholschein_${a.number}`, lines: [...lines, RULE, { barcode: a.number }, ...(a.status === "done" ? [{ text: "Abgeholt von", right: a.collectedBy }, { text: "Ausgegeben von", right: a.doneBy }] : [SPACE, SPACE, { text: "____________________________", center: true }, { text: "Ware vollständig erhalten", center: true }])] };
}

/** Bestellschein für den Kunden: Mit der Nummer bezahlt er an der Kasse an und holt ab. */
export async function orderBon(c: Client, p: Principal, o: ShopOrder): Promise<Bon> {
  const lines: BonLine[] = [...await heading(c, p, ""), { text: "BESTELLSCHEIN", bold: true, center: true, big: true }, SPACE, { text: `Auftrag ${o.number}`, right: date(o.date), bold: true }, { text: "Kunde", right: o.partnerName }];
  if (o.deliveryDate) lines.push({ text: "Voraussichtlich da", right: date(o.deliveryDate) });
  lines.push(RULE, { text: "Artikel", right: "Menge", bold: true });
  for (const i of o.items) lines.push({ text: i.name, right: `${amount(i.quantity)} ${i.unit}` }, ...(i.number ? [{ text: `  Art. ${i.number}` }] : []));
  const paid = add("0.00", ...o.advances.map((a) => add(a.gross, negate(a.open))));
  lines.push(DOUBLE, { text: "Summe EUR", right: euro(o.gross), bold: true, big: true }, DOUBLE, ...(isZero(paid) ? [] : [{ text: "Angezahlt", right: euro(paid) }, { text: "Rest bei Abholung", right: euro(add(o.gross, negate(paid))), bold: true }]));
  return { title: `Bestellschein_${o.number}`, lines: [...lines, SPACE, { barcode: o.number }, { text: "Bitte zur Abholung mitbringen.", center: true }] };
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
    ...(t.qr ? [{ qr: t.qr, caption: "TSE-Prüfcode" }] : []),
  ];
}

const CASES: Record<string, string> = { Anfangsbestand: "Anfangsbestand", Umsatz: "Umsatz", Forderungsaufloesung: "Bezahlte Rechnungen", Privateinlage: "Privateinlagen", Privatentnahme: "Privatentnahmen", Geldtransit: "Geldtransit Bank", DifferenzSollIst: "Kassendifferenz", Auszahlung: "Barausgaben",
  MehrzweckgutscheinKauf: "Gutscheine ausgegeben", MehrzweckgutscheinEinloesung: "Gutscheine eingelöst", Anzahlungseinstellung: "Anzahlungen", Anzahlungsaufloesung: "Verrechnete Anzahlungen" };
export async function shiftBon(c: Client, p: Principal, s: ShiftView): Promise<Bon> {
  const closed = s.closedAt !== null, lines: BonLine[] = [
    ...await heading(c, p, s.id), ...(s.training ? TRAINING : []), { text: closed ? `Kassenabschluss Z ${s.number}` : `Zwischenstand Tag ${s.number}`, bold: true, center: true, big: true }, { text: `Kasse ${s.registerCode}`, right: s.registerName }, { text: "Geöffnet", right: at(s.openedAt) },
    ...(closed ? [{ text: "Abgeschlossen", right: at(s.closedAt) }] : [{ text: "Stand", right: at(new Date()) }]), ...(s.counts.first ? [{ text: "Belege", right: `${s.counts.first} bis ${s.counts.last}` }] : []), RULE,
  ];
  const cases = new Map<string, string>();
  for (const x of s.summary.cases) cases.set(x.businessCase, add(cases.get(x.businessCase) ?? "0", x.gross));
  for (const [name, gross] of cases) lines.push({ text: CASES[name] ?? name, right: euro(gross), bold: name === "Umsatz" });
  const byRate = new Map<string, { taxKey: number; taxRate: string; net: string; tax: string; gross: string }>();
  for (const x of s.summary.cases) if (isTaxedCase(x.businessCase)) { const key = `${x.taxKey}|${x.taxRate}`, k = byRate.get(key); byRate.set(key, { ...x, net: add(k?.net ?? "0", x.net), tax: add(k?.tax ?? "0", x.tax), gross: add(k?.gross ?? "0", x.gross) }); }
  const taxed = [...byRate.values()];
  if (taxed.length) lines.push(RULE, { text: "Umsatz nach Steuersatz", bold: true });
  for (const t of taxed) lines.push({ text: t.taxKey <= 2 ? percent(t.taxRate) : "ohne Umsatzsteuer", right: euro(t.gross), bold: true }, ...(t.taxKey <= 2 ? [{ text: `  Netto ${euro(t.net)}`, right: `MwSt. ${euro(t.tax)}` }] : []));
  lines.push(RULE, { text: "Zahlungsarten", bold: true }, { text: "Bar", right: euro(s.summary.cash) }, { text: "Karte", right: euro(s.summary.card) });
  if (closed) lines.push(RULE, { text: "Bargeld laut Kasse", right: euro(s.expected) }, { text: "Bargeld gezählt", right: euro(s.counted!), bold: true }, { text: "Differenz", right: euro(s.difference!) });
  const counted = Object.entries(s.denominations ?? {}).filter(([, n]) => n).sort(([a], [b]) => Number(b) - Number(a));
  if (counted.length) lines.push(RULE, { text: "Zählprotokoll", bold: true }, ...counted.map(([value, n]) => ({ cells: [`${n} x`, euro(countedCash({ [value]: 1 })), euro(multiply([countedCash({ [value]: 1 }), String(n)]))] })));
  lines.push(RULE, { text: "Verkäufe", right: String(s.counts.sales) }, { text: "Stornos und Rückgaben", right: String(s.counts.voids) }, { text: "Abgebrochene Vorgänge", right: String(s.counts.aborted) });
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
const isPng = (file: Buffer) => file[0] === 0x89;
export const bonView = (b: Bon) => ({ title: b.title, lines: b.lines.map((l) => ("qr" in l ? { ...l, qr: qrPath(l.qr) } : "logo" in l ? { logo: `data:image/${isPng(l.logo) ? "png" : "jpeg"};base64,${l.logo.toString("base64")}` } : "barcode" in l ? { barcode: { text: l.barcode, widths: code128(l.barcode)! } } : l)) });

// ── PDF, 80 mm breit und so hoch wie der Inhalt; jeder Schnitt beginnt eine neue Seite ──
const MM = 72 / 25.4, WIDTH = 80 * MM, SIDE = 4 * MM, ROOM = WIDTH - 2 * SIDE;
export async function bonPdf(b: Bon): Promise<Buffer> {
  const parts = b.lines.reduce<BonLine[][]>((all, l) => { if ("cut" in l) all.push([]); else all.at(-1)!.push(l); return all; }, [[]]);
  const draw = (doc: PDFKit.PDFDocument, lines: BonLine[], paint: boolean): number => {
    let y = 5 * MM;
    for (const [at, l] of lines.entries()) {
      if ("cut" in l) continue;
      if ("rule" in l) { if (paint) for (const d of l.double ? [2, 4] : [3]) doc.moveTo(SIDE, y + d).lineTo(WIDTH - SIDE, y + d).lineWidth(0.5).stroke("#000000"); y += 6; continue; }
      if ("logo" in l) { const box: [number, number] = [ROOM * 0.7, 20 * MM]; if (paint) doc.image(l.logo, SIDE + ROOM * 0.15, y, { fit: box, align: "center", valign: "center" }); y += box[1] + 6; continue; }
      if ("barcode" in l) {
        const bars = code128(l.barcode)!, unit = Math.min(1.1, (ROOM - 20) / bars.reduce((a, n) => a + n, 0)), width = bars.reduce((a, n) => a + n, 0) * unit;
        if (paint) { let left = (WIDTH - width) / 2; bars.forEach((n, i) => { if (i % 2 === 0) doc.rect(left, y + 2, n * unit, 11 * MM); left += n * unit; }); doc.fill("#000000"); const next = lines[at + 1]; if (!(next && "text" in next && next.text.replaceAll(" ", "") === l.barcode)) doc.font("regular").fontSize(8.5).text(l.barcode, SIDE, y + 11 * MM + 4, { width: ROOM, align: "center" }); }
        y += 11 * MM + 18;
        continue;
      }
      if ("cells" in l) {
        const width = ROOM / l.cells.length;
        if (paint) { doc.font(l.bold ? "bold" : "regular").fontSize(8.5).fillColor("#000000"); l.cells.forEach((text, i) => doc.text(text, SIDE + i * width, y, { width, align: i ? "right" : "left", lineBreak: false })); }
        y += 11.5;
        continue;
      }
      if ("space" in l) { y += 5; continue; }
      if ("qr" in l) {
        const q = QRCode.create(l.qr, { errorCorrectionLevel: "M" }).modules, side = (l.qr.length > 200 ? 42 : 28) * MM, cell = side / q.size, left = (WIDTH - side) / 2;
        if (paint) { for (let i = 0; i < q.size; i++) for (let j = 0; j < q.size; j++) if (q.get(i, j)) doc.rect(left + i * cell, y + 4 + j * cell, cell, cell); doc.fill("#000000"); if (l.caption) doc.font("regular").fontSize(8.5).text(l.caption, SIDE, y + side + 7, { width: ROOM, align: "center", height: 11, ellipsis: true }); }
        y += side + (l.caption ? 21 : 8);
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
  const probe = make(1000), heights = parts.map((lines) => Math.max(draw(probe, lines, false), 60 * MM)), doc = make(heights[0]!), chunks: Buffer[] = [];
  const ready = new Promise<Buffer>((resolve, reject) => { doc.on("data", (x: Buffer) => chunks.push(x)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  parts.forEach((lines, i) => { if (i) doc.addPage({ size: [WIDTH, heights[i]!], margin: 0 }); draw(doc, lines, true); });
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
/** Logo als Rasterbild für den Druckkopf: schwarz oder weiß je Punkt. JPEG und beschädigte Dateien lässt der Bondrucker weg, der Name steht darunter. */
function raster(file: Buffer, dots: number): Buffer | null {
  if (!isPng(file)) return null;
  let image: { width: number; height: number; data: Buffer };
  try { image = PNG.sync.read(file); } catch { return null; }
  const scale = Math.min(dots * 0.7 / image.width, 160 / image.height, 1), width = Math.max(8, Math.floor(image.width * scale / 8) * 8), height = Math.max(1, Math.round(image.height * scale)), out = Buffer.alloc(width / 8 * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (Math.min(image.height - 1, Math.floor(y / scale)) * image.width + Math.min(image.width - 1, Math.floor(x / scale))) * 4, [r, g, b, a] = image.data.subarray(at, at + 4) as unknown as [number, number, number, number];
    // Durchsichtiges ist Papier
    if (255 - (255 - (0.299 * r + 0.587 * g + 0.114 * b)) * a / 255 < 150) out[y * width / 8 + (x >> 3)]! |= 0x80 >> (x & 7);
  }
  return Buffer.concat([Buffer.from([0x1b, 0x61, 1, 0x1d, 0x76, 0x30, 0, width / 8, 0, height & 255, height >> 8]), out, Buffer.from([0x0a, 0x1b, 0x61, 0])]);
}
/** 48 Zeichen je Zeile bei 80 mm Papier, 32 bei 58 mm */
export function escPos(b: Bon, columns: 48 | 32, drawer: boolean): Buffer {
  const out: Buffer[] = [Buffer.from([0x1b, 0x40, 0x1b, 0x74, 19])];
  if (drawer) out.push(Buffer.from([0x1b, 0x70, 0, 25, 250]));
  const cut = Buffer.from([0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 66, 0]);
  for (const l of b.lines) {
    if ("cut" in l) { out.push(cut); continue; }
    if ("rule" in l) { out.push(Buffer.from(`${(l.double ? "=" : "-").repeat(columns)}\n`)); continue; }
    if ("logo" in l) { const image = raster(l.logo, columns * 12); if (image) out.push(image); continue; }
    if ("barcode" in l) {
      const data = Buffer.from(`{B${l.barcode}`, "latin1"), modules = code128(l.barcode)!.reduce((a, n) => a + n, 0);
      out.push(Buffer.from([0x1b, 0x61, 1, 0x1d, 0x68, 80, 0x1d, 0x77, Math.max(1, Math.min(3, Math.floor(columns * 12 / modules))), 0x1d, 0x48, 2, 0x1d, 0x6b, 73, data.length]), data, Buffer.from([0x0a, 0x1b, 0x61, 0]));
      continue;
    }
    if ("cells" in l) {
      const width = Math.floor(columns / l.cells.length);
      out.push(Buffer.from([0x1b, 0x45, l.bold ? 1 : 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0]), cp858(l.cells.map((x, i) => (i ? x.padStart(width) : x.padEnd(width))).join("").slice(0, columns)), Buffer.from("\n"));
      continue;
    }
    if ("space" in l) { out.push(Buffer.from("\n")); continue; }
    if ("qr" in l) {
      const data = Buffer.from(l.qr, "utf8"), n = data.length + 3;
      out.push(Buffer.from([0x1b, 0x61, 1, 0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 50, 0, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, columns === 48 ? 4 : 3, 0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 49, 0x1d, 0x28, 0x6b, n & 255, n >> 8, 0x31, 0x50, 0x30]), data, Buffer.from([0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30, 0x0a]), ...(l.caption ? [Buffer.from([0x1b, 0x45, 0, 0x1d, 0x21, 0]), cp858(l.caption.slice(0, columns)), Buffer.from("\n")] : []), Buffer.from([0x1b, 0x61, 0]));
      continue;
    }
    // Große Zeilen sind doppelt hoch, nicht doppelt breit: So passt der Betrag immer daneben
    out.push(Buffer.from([0x1b, 0x45, l.bold ? 1 : 0, 0x1d, 0x21, l.big ? 1 : 0, 0x1b, 0x61, l.center ? 1 : 0]));
    const right = (l.right ?? "").slice(0, columns - 8), parts = wrap(l.text, right ? columns - right.length - 1 : columns);
    parts.forEach((text, i) => out.push(cp858(i || !right ? text : text.padEnd(columns - right.length) + right), Buffer.from("\n")));
  }
  return Buffer.concat([...out, cut]);
}
