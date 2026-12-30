import { compare, isZero } from "@nexora/domain";
import { Line, type App, type Field, type View } from "../app.ts";
import { ServerError } from "../api.ts";
import { amount, money, price, str, typed } from "../format.ts";
import type { Key } from "../keys.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { entry } from "./cash.ts";

/** Eine Belegzeile. `rest` trägt mit, was der Server zu ihr weiß und was hier niemand ändert. */
export interface GridLine { kind: "item" | "text"; number: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; taxClass: string; rest: Record<string, unknown> }
export interface Totals { nets: string[]; net: string; tax: string; gross: string }
export interface GridOptions {
  title: string; lines: GridLine[];
  /** Artikel zur Eingabe; der Server nennt Preis und Text */
  article: (text: string, quantity: string) => Promise<GridLine[] | undefined>;
  search: (q: string) => Promise<{ id: string; name: string; hint?: string }[]>;
  pick: (id: string, quantity: string) => Promise<GridLine[]>;
  calculate: (lines: GridLine[]) => Promise<Totals>; save: (lines: GridLine[]) => Promise<unknown>; texts: boolean;
  /** Nur Artikel: Bezeichnung, Einheit und Steuer kommen aus ihnen */
  articles?: boolean; action?: string;
}
export const blank = (kind: "item" | "text"): GridLine => ({ kind, number: "", name: "", description: "", quantity: "1", unit: "Stück", unitPrice: "0", discountPercent: "0", taxClass: "standard", rest: {} });
/** Netto-Einzelpreis mit bis zu vier Nachkommastellen, wie ihn der Server speichert */
const checked = (v: unknown): string => { const t = str(v); if (!/^\d{1,8}(\.\d{1,4})?$/.test(t)) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "unitPrice", code: "PRICE", message: "Bitte einen Preis mit höchstens vier Nachkommastellen eingeben." }]); return t; };

/** Positionserfassung wie im alten ERP: Artikelnummer, Enter, Menge, Enter, nächste Zeile */
class GridView implements View<boolean> {
  title: string; o: GridOptions; lines: GridLine[]; at: number; line = new Line(); done?: (r: boolean | undefined) => void;
  private quantity = new Line("1"); private pending: GridLine[] | null = null; private totals: Totals | null = null; private dirty = false;
  constructor(o: GridOptions) { this.o = o; this.title = o.title; this.lines = [...o.lines]; this.at = this.lines.length - 1; }
  keys() {
    if (this.pending) return [{ key: "enter", label: "Übernehmen" }, { key: "esc", label: "Zurück" }];
    return [{ key: "f10", label: this.o.action ?? "Speichern" }, { key: "f2", label: "Ändern" }, { key: "f3", label: "Raus" }, { key: "f4", label: "Artikel" }, ...(this.o.articles ? [] : [{ key: "f5", label: "Frei" }]), ...(this.o.texts ? [{ key: "f6", label: "Text" }] : []), { key: "f7", label: "Hoch" }, { key: "f8", label: "Runter" }, { key: "esc", label: "Zurück" }];
  }
  draw(s: Screen) {
    const h = s.height - 3, slim = s.width < 90, cols = [{ t: "Pos", w: 3 }, { t: "Artikel", w: 8 }, { t: "Bezeichnung", w: 0 }, { t: "Menge", w: slim ? 7 : 9 }, { t: "Einh.", w: slim ? 6 : 8 }, { t: "Preis", w: slim ? 9 : 11 }, { t: "Rab.", w: 5 }, { t: "Betrag", w: slim ? 10 : 12 }], right = (i: number) => [0, 3, 5, 6, 7].includes(i), bottom = 6;
    cols[2]!.w = s.width - 2 - cols.reduce((n, c) => n + c.w + 1, -1);
    s.box(0, 1, s.width, h, S.frame, this.title);
    const row = (y: number, texts: string[], style: Style) => { let x = 1; texts.forEach((t, i) => { s.put(x, y, fit(t, cols[i]!.w, right(i) ? "right" : "left"), style); x += cols[i]!.w + 1; }); };
    row(2, cols.map((c) => c.t), S.head); s.rule(0, 3, s.width, S.frame);
    const room = h - 3 - bottom, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), this.lines.length - room));
    this.lines.slice(from, from + room).forEach((l, n) => {
      const i = from + n, focus = i === this.at, style = focus ? S.select : l.kind === "text" ? S.dim : S.text, text = l.kind === "text";
      if (focus) s.fill(1, 4 + n, s.width - 2, 1, S.select);
      row(4 + n, [String(i + 1), l.number, l.name || l.description, text ? "" : amount(l.quantity), text ? "" : l.unit, text ? "" : price(l.unitPrice), text || isZero(l.discountPercent) ? "" : amount(l.discountPercent), text ? "" : money(this.totals?.nets[i])], style);
    });
    const y = h - bottom + 1, m = this.lines[this.at];
    s.rule(0, y, s.width, S.frame);
    if (m) s.put(2, y + 1, fit([m.name, m.description].filter(Boolean).join(" - ").replaceAll("\n", " "), s.width - 4), S.dim);
    const sums = this.totals ? `Netto ${money(this.totals.net)}   MwSt. ${money(this.totals.tax)}   SUMME EUR ${money(this.totals.gross)}` : "";
    s.put(s.width - 2 - sums.length, y + 2, sums, S.strong); s.rule(0, y + 3, s.width, S.frame);
    if (this.pending) { const text = fit(`${this.pending[0]!.number}  ${this.pending[0]!.name}`, s.width - 30); s.put(2, y + 4, text.trimEnd(), S.text); s.put(s.width - 25, y + 4, "Menge:", S.strong); this.quantity.draw(s, s.width - 18, y + 4, 10, S.focus, true); }
    else { s.put(2, y + 4, "Artikel:", S.strong); this.line.draw(s, 11, y + 4, 30, S.field, true); s.put(43, y + 4, fit("Nummer oder Name, dann die Menge", s.width - 45), S.dim); }
  }
  async calculate(app: App, undo?: GridLine[]) {
    if (!this.lines.length) { this.totals = null; return; }
    const r = await app.run(() => this.o.calculate(this.lines));
    if (r) this.totals = r; else if (undo) { this.lines = undo; this.at = Math.min(this.at, undo.length - 1); }
  }
  private async insert(app: App, lines: GridLine[]) { const before = this.lines; this.lines = [...before.slice(0, this.at + 1), ...lines, ...before.slice(this.at + 1)]; this.at += lines.length; this.dirty = true; await this.calculate(app, before); }
  private async change(app: App, line: GridLine | undefined, kind: "item" | "text") {
    const l = line ?? blank(kind), fields: Field[] = kind === "text" ? [{ key: "name", label: "Überschrift", required: true, max: 200, value: l.name }, { key: "description", label: "Text", kind: "long", value: l.description }] : [
      ...(this.o.articles ? [] : [{ key: "name", label: "Bezeichnung", required: true, max: 200, value: l.name }]), { key: "description", label: "Beschreibung", kind: "long", value: l.description },
      { key: "quantity", label: "Menge", kind: "number", required: true, value: typed(l.quantity) }, ...(this.o.articles ? [] : [{ key: "unit", label: "Einheit", required: true, max: 20, value: l.unit }]),
      { key: "unitPrice", label: "Einzelpreis netto", kind: "number", required: true, value: typed(l.unitPrice) }, ...(this.o.articles ? [] : [{ key: "discountPercent", label: "Rabatt in %", kind: "number" as const, value: isZero(l.discountPercent) ? "" : typed(l.discountPercent) }]),
      ...(l.number || this.o.articles ? [] : [{ key: "taxClass", label: "Steuersatz", kind: "select" as const, required: true, value: l.taxClass, options: [{ id: "standard", name: "Voller Steuersatz" }, { id: "reduced", name: "Ermäßigter Steuersatz" }, { id: "exempt", name: "Steuerfrei" }] }]),
    ];
    const v = await app.form(line ? "Position ändern" : kind === "text" ? "Textzeile" : "Freie Position", fields, async (x) => ({ ...x, ...(kind === "item" ? { unitPrice: checked(x.unitPrice) } : {}) }) as Record<string, unknown>, "Übernehmen");
    if (!v) return;
    const next: GridLine = { ...l, name: this.o.articles ? l.name : str(v.name), description: str(v.description), ...(kind === "item" ? { quantity: str(v.quantity), unit: str(v.unit) || l.unit, unitPrice: str(v.unitPrice), discountPercent: str(v.discountPercent) || "0", taxClass: str(v.taxClass) || l.taxClass, rest: compare(str(v.unitPrice), l.unitPrice) === 0 || !("priceSource" in l.rest) ? l.rest : { ...l.rest, priceSource: "manual" } } : {}) };
    if (!line) return this.insert(app, [next]);
    const before = this.lines; this.lines = before.map((x) => (x === line ? next : x)); this.dirty = true; await this.calculate(app, before);
  }
  async key(k: Key, app: App) {
    if (this.pending) {
      if (k.name === "esc") { this.pending = null; return; }
      if (k.name === "enter") {
        const q = this.quantity.value.trim().replace(",", "."), lines = this.pending;
        if (!/^\d{1,8}(\.\d{1,3})?$/.test(q) || isZero(q)) return app.say("Bitte eine Menge eingeben.", "bad");
        // Andere Menge, vielleicht anderer Staffelpreis: noch einmal fragen
        const made = compare(q, lines[0]!.quantity) === 0 ? lines : await app.run(() => this.o.pick(str(lines[0]!.rest.productId), q));
        if (made) { this.pending = null; await this.insert(app, made); }
        return;
      }
      this.quantity.key(k, /^[\d.,]$/); return;
    }
    const l = this.lines[this.at];
    switch (k.name) {
      case "enter": {
        const { text, quantity } = entry(this.line.value), given = this.line.value.trim() !== text;
        if (!text) return l ? this.change(app, l, l.kind) : undefined;
        const made = await app.run(() => this.o.article(text, quantity));
        if (made === undefined) { if (app.status.tone !== "bad") await this.find(app, text, given ? quantity : ""); return; }
        return this.take(app, made, given);
      }
      case "f4": return this.find(app, this.line.value.trim(), "");
      case "f2": return l ? this.change(app, l, l.kind) : undefined;
      case "f3": if (l) { const before = this.lines; this.lines = before.filter((x) => x !== l); this.at = Math.min(this.at, this.lines.length - 1); this.dirty = true; await this.calculate(app, before); } return;
      case "f5": return this.o.articles ? undefined : this.change(app, undefined, "item");
      case "f6": return this.o.texts ? this.change(app, undefined, "text") : undefined;
      case "f7": case "f8": { const to = this.at + (k.name === "f7" ? -1 : 1); if (l && this.lines[to]) { const next = [...this.lines]; next[this.at] = next[to]!; next[to] = l; this.lines = next; this.at = to; this.dirty = true; await this.calculate(app); } return; }
      case "up": this.at = Math.max(0, this.at - 1); return;
      case "down": this.at = Math.min(this.lines.length - 1, this.at + 1); return;
      case "f10": if (await app.run(async () => { await this.o.save(this.lines); return true; })) app.close(this, true); return;
      case "esc": if (this.line.value) return this.line.set(""); if (!this.dirty || (await app.confirm("Die Änderungen an den Positionen verwerfen?", "Verwerfen"))) app.close(this); return;
    }
    this.line.key(k);
  }
  private async find(app: App, q: string, quantity: string) {
    const hits = await app.run(() => this.o.search(q));
    if (!hits) return;
    if (!hits.length) return app.say(`Kein Artikel zu „${q}“.${this.o.articles ? "" : " F5 erfasst eine freie Position."}`, "bad");
    const id = hits.length === 1 ? hits[0]!.id : await app.choose("Artikel", hits.map((h) => ({ label: h.name, hint: h.hint ?? "", value: h.id }))), made = id && (await app.run(() => this.o.pick(id, quantity || "1")));
    if (made) await this.take(app, made, Boolean(quantity));
  }
  private async take(app: App, made: GridLine[], ready: boolean) { this.line.set(""); if (ready) return this.insert(app, made); this.pending = made; this.quantity.set(typed(made[0]?.quantity ?? "1").replace(".", ",")); this.quantity.fresh = true; }
}
export async function editLines(app: App, o: GridOptions): Promise<boolean> { const v = new GridView(o), closed = app.open(v); if (v.lines.length) await v.calculate(app); return (await closed) === true; }
