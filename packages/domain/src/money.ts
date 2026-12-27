// Exakte Dezimalrechnung auf Zeichenketten. Beträge und Mengen kommen als Zeichenkette aus der Datenbank und gehen so zurück; nie Float.

interface Dec { v: bigint; s: number }

function parse(value: string): Dec {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m) throw new RangeError(`keine Dezimalzahl: ${value}`);
  const fraction = m[3] ?? "";
  const v = BigInt(m[2]! + fraction);
  return { v: m[1] ? -v : v, s: fraction.length };
}
/** Kaufmännisch: ab der Hälfte vom Nullpunkt weg. */
function divideRounded(n: bigint, d: bigint): bigint {
  if (d < 0n) { n = -n; d = -d; }
  const negative = n < 0n;
  const q = ((negative ? -n : n) * 2n + d) / (2n * d);
  return negative ? -q : q;
}
const POWERS = Array.from({ length: 13 }, (_, i) => 10n ** BigInt(i));
const power = (n: number): bigint => POWERS[n] ?? 10n ** BigInt(n);
function scaled({ v, s }: Dec, scale: number): bigint {
  if (s === scale) return v;
  return s < scale ? v * power(scale - s) : divideRounded(v, power(s - scale));
}
function format(v: bigint, scale: number): string {
  const digits = (v < 0n ? -v : v).toString().padStart(scale + 1, "0");
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return v < 0n ? `-${text}` : text;
}

export const isDecimal = (value: unknown): value is string => typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
export const round = (value: string, scale = 2): string => format(scaled(parse(value), scale), scale);
export function add(...values: string[]): string {
  // Ein Durchgang; Auswertungen summieren zehntausende Beträge
  let sum = 0n, scale = 2;
  for (const value of values) {
    const d = parse(value);
    if (d.s > scale) { sum *= power(d.s - scale); scale = d.s; }
    sum += scaled(d, scale);
  }
  return format(sum, scale);
}
export const negate = (value: string): string => { const d = parse(value); return format(-d.v, d.s); };
export const subtract = (a: string, b: string): string => add(a, negate(b));
/** Produkt, erst am Ende gerundet. */
export function multiply(values: string[], scale = 2): string {
  const p = values.map(parse).reduce((a, b) => ({ v: a.v * b.v, s: a.s + b.s }), { v: 1n, s: 0 });
  return format(scaled(p, scale), scale);
}
export function divide(a: string, b: string, scale = 2): string {
  const [x, y] = [parse(a), parse(b)];
  if (y.v === 0n) throw new RangeError("Division durch null");
  return format(divideRounded(x.v * 10n ** BigInt(scale + y.s), y.v * 10n ** BigInt(x.s)), scale);
}
export function compare(a: string, b: string): -1 | 0 | 1 {
  const [x, y] = [parse(a), parse(b)];
  const s = Math.max(x.s, y.s);
  const d = scaled(x, s) - scaled(y, s);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}
export const isZero = (value: string): boolean => parse(value).v === 0n;
/** Prozentsatz von einem Betrag, z. B. Steuer oder Rabatt. */
export const percentOf = (amount: string, percent: string, scale = 2): string => multiply([amount, percent, "0.01"], scale);
/** Positionsbetrag: Menge × Einzelpreis abzüglich Rabatt, eine Rundung am Ende. */
export const lineAmount = (quantity: string, unitPrice: string, discountPercent = "0"): string =>
  multiply([quantity, unitPrice, subtract("100", discountPercent), "0.01"]);

/** Verteilt einen Centbetrag nach Gewichten; Restcents gehen an die größten Reste, die Summe stimmt immer. */
export function allocate(amount: string, weights: string[]): string[] {
  const parsed = weights.map(parse);
  const scale = Math.max(0, ...parsed.map((d) => d.s));
  const w = parsed.map((d) => scaled(d, scale));
  const total = w.reduce((a, b) => a + b, 0n);
  if (!w.length || total <= 0n || w.some((x) => x < 0n)) throw new RangeError("ungültige Gewichte");
  const cents = scaled(parse(amount), 2);
  const [sign, abs] = cents < 0n ? [-1n, -cents] : [1n, cents];
  const parts = w.map((x, i) => ({ i, q: (abs * x) / total, r: (abs * x) % total }));
  let rest = abs - parts.reduce((a, x) => a + x.q, 0n);
  for (const x of [...parts].sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))) { if (rest === 0n) break; x.q++; rest--; }
  return parts.map((x) => format(sign * x.q, 2));
}
