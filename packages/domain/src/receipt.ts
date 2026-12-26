import { add, compare, isZero, round, subtract } from "./money.ts";

// Beleg lesen: schlägt aus erkanntem Text Betrag, Datum, Aussteller, Nummer und Steuersätze vor. Alles bleibt Vorschlag; im Zweifel bleibt ein Feld leer.

export interface ReceiptTax { rate: "19" | "7" | "0"; gross: string }
export interface ReceiptValues { amount: string | null; date: string | null; seller: string; documentNo: string; taxes: ReceiptTax[] }

// Texterkennung setzt gern Leerzeichen neben Komma und Tausenderpunkt
const AMOUNT = /(?<![\d.,/-])(\d{1,3}(?:[. ]\d{3})+|\d{1,7}) ?([.,]) ?(\d{2})(?![\d%]|[.,/-]\d| ?%)/g;
const amountsIn = (line: string): string[] => [...line.matchAll(AMOUNT)].map((m) => round(`${m[1]!.replace(/\D/g, "")}.${m[3]}`)).filter((v) => !isZero(v));

/** Je höher, desto wahrscheinlicher steht dort der zu zahlende Betrag */
const TOTALS: [RegExp, number][] = [
  [/zu zahlen|zahlbetrag|endbetrag|gesamtbetrag|rechnungsbetrag|gesamtsumme|amount due|total due|grand total/i, 5],
  [/brutto/i, 4], [/\b(summe|gesamt|total|betrag)\b/i, 3], [/\b(visa|mastercard|girocard|ec-?karte|kartenzahlung|bar)\b/i, 1],
];
const NOT_TOTAL = /zwischensumme|subtotal|netto|r(ü|u|ue)ckgeld|wechselgeld|zur(ü|u)ck|gegeben|rabatt|ersparnis|skonto|guthaben|bonus|punkte/i;
const TAX_LINE = /mwst|ust|mehrwertsteuer|umsatzsteuer|steuer|\bvat\b/i;

function total(lines: string[]): string | null {
  let best: { score: number; value: string } | null = null;
  for (const [i, line] of lines.entries()) {
    if (NOT_TOTAL.test(line)) continue;
    const score = Math.max(0, ...TOTALS.filter(([r]) => r.test(line)).map(([, n]) => n)) - (TAX_LINE.test(line) && !/inkl|incl|brutto/i.test(line) ? 4 : 0);
    if (score <= 0) continue;
    // In Rechnungen steht der Betrag mitunter erst in der Zeile darunter
    const found = amountsIn(line), below = amountsIn(lines[i + 1] ?? ""), value = found.length ? found.reduce((a, b) => (compare(a, b) > 0 ? a : b)) : lines[i + 1]?.replace(AMOUNT, "").replace(/EUR|€|\s/gi, "") === "" ? below[0] : undefined;
    // Bei gleichem Rang gilt der höhere Betrag: Teilsummen stehen vor der Endsumme
    if (value && (!best || score > best.score || (score === best.score && compare(value, best.value) > 0))) best = { score, value };
  }
  return best?.value ?? null;
}

const MONTHS = ["jan", "feb", "mär", "apr", "mai", "jun", "jul", "aug", "sep", "okt", "nov", "dez"], ENGLISH: Record<string, string> = { mar: "mär", mrz: "mär", may: "mai", oct: "okt", dec: "dez" };
const iso = (y: string, m: number, d: string): string | null => {
  const year = y.length === 2 ? 2000 + Number(y) : Number(y), day = Number(d), at = new Date(Date.UTC(year, m - 1, day));
  return at.getUTCMonth() === m - 1 && at.getUTCDate() === day ? at.toISOString().slice(0, 10) : null;
};
function datesIn(line: string): string[] {
  const month = (name: string) => { const k = name.toLowerCase().slice(0, 3).replace("mae", "mär"); return MONTHS.indexOf(ENGLISH[k] ?? k) + 1; };
  return [
    ...[...line.matchAll(/(?<!\d)(\d{1,2})[./-] ?(\d{1,2})[./-] ?(\d{4}|\d{2})(?![\d.])/g)].map((m) => iso(m[3]!, Number(m[2]), m[1]!)),
    ...[...line.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)].map((m) => iso(m[1]!, Number(m[2]), m[3]!)),
    ...[...line.matchAll(/(?<!\d)(\d{1,2})\.? ?(jan|feb|mär|mae|mrz|mar|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)[a-zä]*\.? (\d{4})/gi)].map((m) => iso(m[3]!, month(m[2]!), m[1]!)),
  ].filter((d): d is string => d !== null);
}
/** Jüngstes glaubhaftes Datum; ein ausdrücklich so benanntes geht vor. Fälligkeit und Lieferzeitraum zählen nicht. */
function dateOf(lines: string[], today: string): string | null {
  const from = `${Number(today.slice(0, 4)) - 3}${today.slice(4)}`, fits = (d: string) => d <= today && d >= from;
  const pool = lines.filter((l) => !/f(ä|ae)llig|zahlbar|g(ü|ue)ltig|geburt|liefer|leistung|due/i.test(l));
  const named = pool.filter((l) => /datum|\bdate\b|\bvom\b/i.test(l)).flatMap(datesIn).filter(fits);
  return named[0] ?? pool.flatMap(datesIn).filter(fits)[0] ?? null;
}

const NUMBER = /(?:rechnungs?|beleg|bon|quittungs?|kassenbon|invoice|receipt)[ -]?(?:nr\b|nummer|no\b|number)\.? ?[:#]? ?([a-z0-9][a-z0-9/_.-]{2,39})/i;
function numberOf(lines: string[]): string {
  for (const l of lines) { const m = NUMBER.exec(l); if (m && /\d/.test(m[1]!)) return m[1]!.replace(/[._/-]+$/, ""); }
  return "";
}

const plain = (v: string) => v.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const LEGAL = /\b(gmbh|ag|kg|ohg|ug|se|e\. ?k\.|gbr|mbh|ltd|inc|b\. ?v\.|s\. ?a\.)(?![a-z])/i;
const NOISE = /rechnung|quittung|kassenbon|beleg|kunde|datum|seite|tel\b|telefon|www\.|@|ust-?id|steuer|iban|willkommen|vielen dank|invoice|receipt|^an\b|^(herr|frau|firma)\b/i;
/** Aussteller: erste Zeile mit Rechtsform, sonst die erste sprechende Zeile. Der eigene Name ist der Empfänger. */
function sellerOf(lines: string[], own: readonly string[]): string {
  const mine = own.map(plain).filter((n) => n.length > 3);
  const top = lines.slice(0, 15).map((l) => l.replace(/^[^\p{L}\d]+|[^\p{L}\d.)]+$/gu, "")).filter((l) => (l.match(/\p{L}/gu)?.length ?? 0) >= 3 && !mine.some((n) => plain(l).includes(n)));
  // Absenderzeilen im Anschriftenfeld: nur der Name vor der Straße
  const name = (l: string) => l.split(/ [·•|] | - |, /)[0]!.trim().slice(0, 200);
  const legal = top.find((l) => LEGAL.test(l) && !NOISE.test(name(l)));
  return name(legal ?? top.find((l) => !NOISE.test(l) && !amountsIn(l).length && !datesIn(l).length && !/\d{5}/.test(l)) ?? "");
}

/** Steuersätze mit Bruttoanteil. Mehrere Sätze gelten nur, wenn die Anteile den Gesamtbetrag ergeben. */
function taxesOf(lines: string[], amount: string | null): ReceiptTax[] {
  if (!amount) return [];
  const found = new Map<string, string>();
  const cents = (v: string) => Number(v.replace(".", "")), named = new Set<"19" | "7">();
  for (const line of lines) for (const rate of ["19", "7"] as const) {
    if (!new RegExp(`(?<![\\d.,])${rate}(?:[.,]0{1,2})? ?%`).test(line)) continue;
    named.add(rate);
    const values = amountsIn(line), fits = (gross: string, tax: string) => Math.abs(cents(gross) * Number(rate) / (100 + Number(rate)) - cents(tax)) <= 1.5;
    for (const tax of values) {
      const gross = values.find((g) => g !== tax && fits(g, tax)) ?? values.filter((n) => n !== tax).map((n) => add(n, tax)).find((g) => fits(g, tax)) ?? (fits(amount, tax) ? amount : undefined);
      if (gross && !found.has(rate)) found.set(rate, gross);
    }
  }
  const list = [...found].map(([rate, gross]) => ({ rate: rate as "19" | "7", gross }));
  if (list.length === 1 && list[0]!.gross === amount) return list;
  if (list.length === 2 && add(list[0]!.gross, list[1]!.gross) === amount) return list;
  // Rest ohne Steuer, etwa Pfand oder Trinkgeld, nur wenn alle genannten Sätze aufgelöst sind
  if (list.length && list.length === named.size && compare(add(...list.map((t) => t.gross)), amount) < 0) return [...list, { rate: "0", gross: subtract(amount, add(...list.map((t) => t.gross))) }];
  return named.size === 1 && !list.length ? [{ rate: [...named][0]!, gross: amount }] : [];
}

export function readReceipt(text: string, { today, own = [] }: { today: string; own?: readonly string[] }): ReceiptValues {
  const lines = text.split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean).slice(0, 400), amount = total(lines);
  const date = dateOf(lines, today), documentNo = numberOf(lines);
  // Ohne Betrag, Datum und Nummer ist es kaum ein Beleg; Buchstabensalat aus einem Foto ist kein Aussteller
  return { amount, date, seller: amount || date || documentNo ? sellerOf(lines, own) : "", documentNo, taxes: taxesOf(lines, amount) };
}

/** Passt ein Kontoumsatz zum Beleg? Karten und Überweisungen folgen dem Beleg um Tage bis Wochen. */
export function receiptFits(r: { direction: string; amount: string | null; receiptDate: string | null }, e: { amount: string; bookedOn: string }): boolean {
  if (!r.amount || compare(r.direction === "out" ? `-${r.amount}` : r.amount, e.amount) !== 0) return false;
  if (!r.receiptDate) return true;
  const days = (Date.parse(e.bookedOn) - Date.parse(r.receiptDate)) / 86_400_000;
  return days >= -3 && days <= 60;
}
