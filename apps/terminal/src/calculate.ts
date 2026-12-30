import { add, divide, isZero, multiply, subtract } from "@nexora/domain";

const SCALE = 8, clean = (v: string) => (v.includes(".") ? v.replace(/\.?0+$/, "") || "0" : v);
/** Rechnet mit Dezimalzahlen, nie mit Gleitkomma: Punkt vor Strich, Klammern, und `100+19%` meint 19 % von 100 */
export function calculate(input: string): string | null {
  const parts = input.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replaceAll(",", ".").replaceAll(":", "/").replace(/x/gi, "*").match(/\d+(?:\.\d+)?|[-+*/()%]|./g) ?? [];
  let i = 0;
  interface Value { v: string; percent?: boolean }
  const factor = (): Value => {
    const t = parts[i++];
    if (t === "-") { const f = factor(); return { ...f, v: subtract("0", f.v) }; }
    let v: string;
    if (t === "(") { v = sum(); if (parts[i++] !== ")") throw new Error(); } else if (t && /^\d/.test(t)) v = t; else throw new Error();
    if (parts[i] === "%") { i++; return { v, percent: true }; }
    return { v };
  };
  const plain = (f: Value) => (f.percent ? divide(f.v, "100", SCALE) : f.v);
  const term = (): Value => { let a = factor(); while (parts[i] === "*" || parts[i] === "/") { const op = parts[i++], b = plain(factor()); if (op === "/" && isZero(b)) throw new Error(); a = { v: op === "*" ? multiply([plain(a), b], SCALE) : divide(plain(a), b, SCALE) }; } return a; };
  function sum(): string { let a = plain(term()); while (parts[i] === "+" || parts[i] === "-") { const op = parts[i++], t = term(), b = t.percent ? divide(multiply([a, t.v], SCALE), "100", SCALE) : t.v; a = op === "+" ? add(a, b) : subtract(a, b); } return a; }
  try { const v = sum(); return i === parts.length ? clean(v) : null; } catch { return null; }
}
