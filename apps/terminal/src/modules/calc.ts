import { add, compare, divide, isZero, multiply, subtract } from "@nexora/domain";
import { dialog, Line, type App, type View } from "../app.ts";
import { amount, price } from "../format.ts";
import type { Key } from "../keys.ts";
import { fit, S, type Screen } from "../screen.ts";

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
/** Rechner mit Streifen; das letzte Ergebnis lässt sich weiterrechnen */
class CalcView implements View { title = "Rechner"; overlay = true; line = new Line(); tape: { input: string; result: string }[] = []; done?: (r: unknown) => void;
  keys() { return [{ key: "enter", label: "Rechnen" }, { key: "entf", label: "Streifen leeren" }, { key: "esc", label: "Schließen" }]; }
  draw(s: Screen) {
    const d = dialog(s, this.title, 50, 16);
    this.tape.slice(-9).forEach((t, i) => { s.put(d.x, d.y + 1 + i, fit(t.input, 26), S.dialog); s.put(d.x + 27, d.y + 1 + i, fit(`= ${show(t.result)}`, d.width - 27, "right"), S.dialogStrong); });
    this.line.draw(s, d.x, d.y + 11, d.width, S.dialogSelect, true);
    s.put(d.x, d.y + 13, fit("Beispiele: 3*12,50   100+19%   119/1,19", d.width), S.dialog);
  }
  key(k: Key, app: App) {
    const last = this.tape[this.tape.length - 1];
    if (k.name === "esc") return app.close(this);
    if (k.name === "delete" && !this.line.value) { this.tape = []; return; }
    if (k.name === "enter" || k.text === "=") {
      if (!this.line.value.trim()) return;
      const result = calculate(this.line.value);
      if (result === null) return app.say("Das lässt sich nicht rechnen.", "bad");
      this.tape.push({ input: this.line.value.trim(), result }); this.line.set(""); return;
    }
    // Ein Rechenzeichen am Anfang rechnet mit dem letzten Ergebnis weiter
    if (k.text && /[-+*/x:]/i.test(k.text) && !this.line.value && last) this.line.set(show(last.result).replace(/\./g, ""));
    this.line.key(k, /^[\d.,+\-*/x:()% ]$/i);
  }
}
const show = (v: string) => { const places = v.split(".")[1]?.length ?? 0; return compare(v, "0") && places > 2 ? (places > 3 ? price(v) : amount(v)) : price(v); };
export const calculator = (app: App) => app.open(new CalcView());
