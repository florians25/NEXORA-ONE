/** Beträge rechnen in ganzen Cent; an der Schnittstelle sind es Zeichenketten mit zwei Stellen. */
export function cents(value: string): bigint {
  const [, sign, whole, part = ""] = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value) ?? [];
  if (whole === undefined) return 0n;
  const n = BigInt(whole) * 100n + BigInt(part.padEnd(2, "0"));
  return sign ? -n : n;
}
export function text(n: bigint): string { const a = n < 0n ? -n : n; return `${n < 0n ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`; }
export const add = (a: string, b: string) => text(cents(a) + cents(b));
/** Eingabe wie „12,5“ oder „1.234,50“; undefined, wenn es kein Betrag ist */
export function typed(input: string): string | undefined {
  const s = input.replace(/[\s€]/g, ""), plain = s.includes(",") ? s.replaceAll(".", "").replace(",", ".") : s;
  return /^\d{1,10}(\.\d{1,2})?$/.test(plain) ? text(cents(plain)) : undefined;
}
/** Naheliegende Beträge, die jemand bar gibt: der nächste volle Fünfer, Zehner, Zwanziger … */
export function likely(gross: string): string[] {
  const due = cents(gross), found = new Set<bigint>();
  for (const note of [500n, 1000n, 2000n, 5000n, 10000n, 20000n]) found.add((due + note - 1n) / note * note);
  found.delete(due);
  return [...found].sort((a, b) => (a < b ? -1 : 1)).slice(0, 4).map(text);
}
/** Scheine und Münzen in Cent */
export const COINS = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];
/** Ziffernblock: hängt die Taste an, solange es eine Zahl mit höchstens zwei Nachkommastellen bleibt */
export function pressed(entry: string, key: string): string {
  const next = key === "," ? `${entry || "0"},` : /^0?$/.test(entry) ? key.replace("00", "0") : entry + key;
  return /^\d{1,7}(,\d{0,2})?$/.test(next) ? next : entry;
}
