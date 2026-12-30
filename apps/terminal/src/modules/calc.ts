import { compare } from "@nexora/domain";
import { dialog, Line, type App, type View } from "../app.ts";
import { amount, price } from "../format.ts";
import { calculate } from "../calculate.ts";
import type { Key } from "../keys.ts";
import { fit, S, type Screen } from "../screen.ts";

/** Rechner mit Streifen; das letzte Ergebnis lässt sich weiterrechnen */
class CalcView implements View<string> { title = "Rechner"; overlay = true; line = new Line(); tape: { input: string; result: string }[] = []; done?: (r: string | undefined) => void;
  idle() { return false; }
  keys() { return [{ key: "enter", label: "Rechnen" }, { key: "f10", label: "Ergebnis übernehmen" }, { key: "entf", label: "Streifen leeren" }, { key: "esc", label: "Schließen" }]; }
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
    if (k.name === "f10") { const open_ = this.line.value.trim() ? calculate(this.line.value) : last?.result; if (!open_) return app.say("Es gibt noch kein Ergebnis.", "bad"); return app.close(this, open_); }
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
/** F10 gibt das Ergebnis an das Feld darunter weiter */
export async function calculator(app: App) { const v = await app.open(new CalcView()); if (v !== undefined && !app.top?.accept?.(v)) app.say(`Ergebnis ${show(v)}. In einem Zahlenfeld geöffnet, übernimmt F10 es dorthin.`); }
