import { add, compare, isZero } from "@nexora/domain";
import { Line, type App, type Field, type View } from "../app.ts";
import { ServerError } from "../api.ts";
import { amount, money, price, str, typed } from "../format.ts";
import type { Key } from "../keys.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { calculate } from "../calculate.ts";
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
  /** Trotz `articles` freie Positionen ohne Artikel, immer mit Preis 0: Garantie, Vertrag, Kulanz */
  free?: boolean;
  /** Nur Menge und Text, ohne Preis: Bedarf und Materialanforderung */
  wish?: boolean;
  /** Zusatz zum Artikel für die Infozeile: Bestand, Lieferant */
  info?: (productId: string) => Promise<string>;
  /** Darf eine neue Position ersetzen, bevor sie in die Liste kommt */
  added?: (line: GridLine, lines: GridLine[]) => Promise<GridLine[]>;
  /** Unbekannte Nummer: Artikel gleich anlegen; liefert seine Kennung */
  create?: (text: string) => Promise<string | undefined>;
  /** Positionen aus einer anderen Quelle, mit F12 */
  source?: { label: string; run: (lines: GridLine[]) => Promise<GridLine[]> };
}
export const blank = (kind: "item" | "text"): GridLine => ({ kind, number: "", name: "", description: "", quantity: "1", unit: "Stück", unitPrice: "0", discountPercent: "0", taxClass: "standard", rest: {} });
/** Netto-Einzelpreis mit bis zu vier Nachkommastellen, wie ihn der Server speichert */
const checked = (v: unknown): string => { const t = str(v); if (!/^\d{1,8}(\.\d{1,4})?$/.test(t)) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "unitPrice", code: "PRICE", message: "Bitte einen Preis mit höchstens vier Nachkommastellen eingeben." }]); return t; };

type Cell = "quantity" | "unitPrice" | "discountPercent";
/** Positionserfassung wie im alten ERP: Artikelnummer, Enter, Menge, Enter, Preis, Enter, nächste Zeile. Die Schnellzeile unten steht in den Spalten der Tabelle. */
class GridView implements View<boolean> {
  title: string; o: GridOptions; lines: GridLine[]; at: number; line = new Line(); done?: (r: boolean | undefined) => void;
  /** Zeile in Arbeit: neu (dann `made`) oder eine vorhandene */
  private work: { line: GridLine; made: GridLine[] | null; cell: Cell; entry: Line; next: Partial<Record<Cell, string>> } | null = null;
  private totals: Totals | null = null; private dirty = false;
  /** Einfg: Neues kommt vor die markierte Zeile */
  private above = false;
  private infos = new Map<string, string>();
  private note(l: GridLine, app: App): string {
    const id = str(l.rest.productId), known = this.infos.get(id);
    if (id && this.o.info && known === undefined) { this.infos.set(id, ""); void this.o.info(id).then((t) => { this.infos.set(id, t); app.draw(); }).catch(() => undefined); }
    return [l.name, known, l.description].filter(Boolean).join(" - ").replaceAll("\n", " ");
  }
  constructor(o: GridOptions) { this.o = o; this.title = o.title; this.lines = [...o.lines]; this.at = this.lines.length - 1; }
  idle() { return !this.work && !this.line.value; }
  accept(value: string) { if (!this.work) return false; this.work.entry.set(value.replace(".", ",")); this.work.entry.fresh = true; return true; }
  keys() {
    if (this.work) return [{ key: "enter", label: "Weiter" }, { key: "tab", label: "Nächste Spalte" }, { key: "esc", label: "Zurück" }];
    return [{ key: "f10", label: this.o.action ?? "Speichern" }, { key: "f2", label: "Ändern" }, { key: "f3", label: "Raus" }, { key: "f4", label: "Artikel" }, ...(this.o.articles && !this.o.free ? [] : [{ key: "f5", label: "Frei" }]), ...(this.o.texts ? [{ key: "f6", label: "Text" }] : []), { key: "f7", label: "Hoch" }, { key: "f8", label: "Runter" }, { key: "f9", label: "Kopie" }, ...(this.o.source ? [{ key: "f12", label: this.o.source.label }] : []), { key: "+/-", label: "Menge", minor: true }, { key: "einfg", label: "Davor", minor: true }, { key: "esc", label: "Zurück" }];
  }
  draw(s: Screen, app: App) {
    const h = s.height - 3, slim = s.width < 90, wide = s.width >= 120, cols = [{ t: "Pos", w: 3 }, { t: "Artikel", w: wide ? 12 : 8 }, { t: "Bezeichnung", w: 0 }, { t: "Menge", w: slim ? 7 : 9 }, { t: "Einh.", w: slim ? 6 : wide ? 10 : 8 }, { t: "Preis", w: slim ? 9 : 11 }, { t: "Rab.%", w: 5 }, { t: "Betrag", w: slim ? 10 : 12 }].slice(0, this.o.wish ? 5 : 8), right = (i: number) => [0, 3, 5, 6, 7].includes(i), bottom = 7;
    cols[2]!.w = s.width - 2 - cols.reduce((n, c) => n + c.w + 1, -1);
    const xs: number[] = []; { let x = 1; for (const c of cols) { xs.push(x); x += c.w + 1; } }
    s.box(0, 1, s.width, h, S.frame, this.title);
    const row = (y: number, texts: string[], style: Style) => { texts.slice(0, cols.length).forEach((t, i) => { s.put(xs[i]!, y, fit(t, cols[i]!.w, right(i) ? "right" : "left"), style); }); };
    row(2, cols.map((c) => c.t), S.head); s.rule(0, 3, s.width, S.frame);
    const room = h - 3 - bottom, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), this.lines.length - room));
    this.lines.slice(from, from + room).forEach((l, n) => {
      const i = from + n, focus = i === this.at, style = focus ? S.select : l.kind === "text" ? S.dim : S.text, text = l.kind === "text";
      if (focus) s.fill(1, 4 + n, s.width - 2, 1, S.select);
      row(4 + n, [String(i + 1), l.number, l.name || l.description, text ? "" : amount(l.quantity), text ? "" : l.unit, text ? "" : price(l.unitPrice), text || isZero(l.discountPercent) ? "" : amount(l.discountPercent), text ? "" : money(this.totals?.nets[i])], style);
    });
    const y = h - bottom + 1, m = this.lines[this.at], w = this.work;
    // Senkrechte Linien bis in die Schnellzeile
    s.rule(0, y, s.width, S.frame);
    for (const x of xs.slice(1)) { s.put(x - 1, 3, "┼", S.frame); s.put(x - 1, 2, "│", S.frame); for (let r = 4; r < y; r++) s.put(x - 1, r, "│", r === 4 + this.at - from && m ? S.select : S.frame); s.put(x - 1, y, "┼", S.frame); s.put(x - 1, y + 1, "│", S.frame); s.put(x - 1, y + 2, "┴", S.frame); if (x > this.title.length + 6) s.put(x - 1, 1, "╤", S.frame); }
    s.put(0, y + 2, "╟", S.frame);
    for (let x = 1; x < s.width - 1; x++) if (!xs.includes(x + 1)) s.put(x, y + 2, "─", S.frame);
    s.put(s.width - 1, y + 2, "╢", S.frame);
    const fresh = w ? w.made !== null : true, no = fresh ? (this.above && m ? this.at + 1 : this.at + 2) : this.at + 1;
    s.put(xs[0]!, y + 1, fit(String(no), 3, "right"), S.strong);
    if (w) {
      const l = w.line, v = { quantity: l.quantity, unitPrice: l.unitPrice, discountPercent: l.discountPercent, ...w.next }, shown: Record<Cell, string> = { quantity: amount(v.quantity), unitPrice: price(v.unitPrice), discountPercent: isZero(v.discountPercent) ? "" : amount(v.discountPercent) };
      row(y + 1, [String(no), l.number, l.name, shown.quantity, l.unit, shown.unitPrice, shown.discountPercent, ""], S.text);
      const i = { quantity: 3, unitPrice: 5, discountPercent: 6 }[w.cell]; w.entry.draw(s, xs[i]!, y + 1, cols[i]!.w, S.focus, true);
    } else { this.line.draw(s, xs[1]!, y + 1, cols[1]!.w + 1 + cols[2]!.w, S.field, true); if (!this.line.value) s.put(xs[2]!, y + 1, fit(this.above && m ? "Einfügen davor: Nummer oder Name" : "Nummer oder Name, auch 3*Nummer", cols[2]!.w), S.field); }
    s.put(2, y + 3, fit(w || m ? this.note(w?.line ?? m!, app) : "Noch leer: Artikelnummer tippen oder scannen, Enter. Leer lassen und F4 sucht.", s.width - 4), S.dim); s.rule(0, y + 4, s.width, S.frame);
    const sums = this.totals && this.lines.length ? `Netto ${money(this.totals.net)}   MwSt. ${money(this.totals.tax)}   SUMME EUR ${money(this.totals.gross)}` : "", hint = w ? { quantity: "Menge", unitPrice: this.o.articles ? "Einzelpreis netto" : "Einzelpreis netto, 10% gibt Rabatt", discountPercent: "Rabatt in %" }[w.cell] : `${this.lines.length} Positionen`;
    s.put(2, y + 5, fit(hint, s.width - sums.length - 6), w ? S.strong : S.label); s.put(s.width - 2 - sums.length, y + 5, sums, S.strong);
  }
  async calculate(app: App, undo?: GridLine[]) {
    if (!this.lines.length || this.o.wish) { this.totals = null; return; }
    const r = await app.run(() => this.o.calculate(this.lines));
    if (r) this.totals = r; else if (undo) { this.lines = undo; this.at = Math.min(this.at, undo.length - 1); }
  }
  private async insert(app: App, lines: GridLine[]) { const before = this.lines, at = this.above ? Math.max(0, this.at) : this.at + 1; this.lines = [...before.slice(0, at), ...lines, ...before.slice(at)]; this.at = at + lines.length - 1; this.above = false; this.dirty = true; await this.calculate(app, before); }
  /** Neue Positionen: vorher kann das Modul noch etwas dazu fragen */
  private async bring(app: App, lines: GridLine[]) { const out: GridLine[] = []; for (const l of lines) out.push(...(this.o.added ? await this.o.added(l, [...this.lines, ...out]) : [l])); return this.insert(app, out); }
  private async change(app: App, line: GridLine | undefined, kind: "item" | "text") {
    const l = line ?? blank(kind), own = Boolean(this.o.free) && !l.number && kind === "item", fields: Field[] = kind === "text" ? [{ key: "name", label: "Überschrift", required: true, max: 200, value: l.name }, { key: "description", label: "Text", kind: "long", value: l.description }] : [
      ...(this.o.articles && !own ? [] : [{ key: "name", label: "Bezeichnung", required: true, max: 200, value: l.name }]), { key: "description", label: "Beschreibung", kind: "long", value: l.description },
      { key: "quantity", label: "Menge", kind: "number", required: true, value: typed(l.quantity) }, ...(this.o.articles && !own ? [] : [{ key: "unit", label: "Einheit", required: true, max: 20, value: l.unit }]),
      ...(this.o.wish || own ? [] : [{ key: "unitPrice", label: "Einzelpreis netto", kind: "number" as const, required: true, value: typed(l.unitPrice) }]), ...(this.o.articles || this.o.wish ? [] : [{ key: "discountPercent", label: "Rabatt in %", kind: "number" as const, value: isZero(l.discountPercent) ? "" : typed(l.discountPercent) }]),
      ...(l.number || this.o.articles || this.o.wish ? [] : [{ key: "taxClass", label: "Steuersatz", kind: "select" as const, required: true, value: l.taxClass, options: [{ id: "standard", name: "Voller Steuersatz" }, { id: "reduced", name: "Ermäßigter Steuersatz" }, { id: "exempt", name: "Steuerfrei" }] }]),
    ];
    const v = await app.form(line ? "Position ändern" : kind === "text" ? "Textzeile" : "Freie Position", fields, async (x) => ({ ...x, ...(kind === "item" ? { unitPrice: this.o.wish || own ? "0" : checked(x.unitPrice) } : {}) }) as Record<string, unknown>, "Übernehmen");
    if (!v) return;
    const next: GridLine = { ...l, name: this.o.articles && !own ? l.name : str(v.name), description: str(v.description), ...(kind === "item" ? { quantity: str(v.quantity), unit: str(v.unit) || l.unit, unitPrice: str(v.unitPrice), discountPercent: str(v.discountPercent) || "0", taxClass: str(v.taxClass) || l.taxClass, rest: compare(str(v.unitPrice), l.unitPrice) === 0 || !("priceSource" in l.rest) ? l.rest : { ...l.rest, priceSource: "manual" } } : {}) };
    if (!line) return this.insert(app, [next]);
    return this.replace(app, line, next);
  }
  async key(k: Key, app: App) {
    if (this.work) return this.cell(k, app, this.work);
    const l = this.lines[this.at];
    switch (k.name) {
      case "enter": {
        const { text, quantity } = entry(this.line.value), given = this.line.value.trim() !== text;
        if (!text) return l ? (l.kind === "text" ? this.change(app, l, l.kind) : this.start(l, null)) : undefined;
        const made = await app.run(() => this.o.article(text, quantity));
        if (made === undefined) { if (app.status.tone !== "bad") await this.find(app, text, given ? quantity : ""); return; }
        return this.take(app, made, given);
      }
      case "f4": return this.find(app, this.line.value.trim(), "");
      case "f2": return l ? this.change(app, l, l.kind) : undefined;
      case "f9": return l ? this.insert(app, [{ ...l, rest: Object.fromEntries(Object.entries(l.rest).filter(([f]) => !["id", "requestIds", "salesItemId"].includes(f))) }]) : undefined;
      case "f12": if (this.o.source) { const more = await this.o.source.run(this.lines); if (more.length) await this.insert(app, more); } return;
      case "insert": this.above = !this.above; return;
      case "+": case "-": if (this.line.value || !l || l.kind === "text") break; return this.count(app, l, k.name === "+" ? "1" : "-1");
      case "delete": if (this.line.value) break; // sonst wie F3
      // falls through
      case "f3": if (l) { const before = this.lines; this.lines = before.filter((x) => x !== l); this.at = Math.min(this.at, this.lines.length - 1); this.dirty = true; await this.calculate(app, before); } return;
      case "f5": return this.o.articles && !this.o.free ? undefined : this.change(app, undefined, "item");
      case "f6": return this.o.texts ? this.change(app, undefined, "text") : undefined;
      case "f7": case "f8": { const to = this.at + (k.name === "f7" ? -1 : 1); if (l && this.lines[to]) { const next = [...this.lines]; next[this.at] = next[to]!; next[to] = l; this.lines = next; this.at = to; this.dirty = true; await this.calculate(app); } return; }
      case "home": case "end": if (this.line.value) break; this.at = k.name === "home" ? Math.min(0, this.lines.length - 1) : this.lines.length - 1; return;
      case "pageup": case "pagedown": this.at = Math.max(Math.min(0, this.lines.length - 1), Math.min(this.lines.length - 1, this.at + (k.name === "pageup" ? -10 : 10))); return;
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
    const make = this.o.create;
    if (this.o.wish && q) {
      const id = await app.choose(hits.length ? "Artikel" : `Kein Artikel zu „${q}“`, [...hits.map((h) => ({ label: h.name, hint: h.hint ?? "", value: h.id })), { label: `„${q}“ als freier Text`, hint: "Artikel später zuordnen", value: "" }, ...(make ? [{ label: "Neuer Artikel ...", hint: "", value: "neu" }] : [])]), known = id === "neu" ? await make!(q) : id;
      const made = known === undefined ? undefined : known === "" ? [{ ...blank("item"), name: q.slice(0, 200), quantity: quantity || "1" }] : await app.run(() => this.o.pick(known, quantity || "1"));
      if (made) await this.take(app, made, Boolean(quantity));
      return;
    }
    if (!hits.length && !(make && q && (await app.confirm(`Zu „${q}“ gibt es keinen Artikel.\n\nJetzt anlegen und gleich in den Beleg übernehmen?${this.o.articles && !this.o.free ? "" : "\nEine Position ohne Artikel erfasst F5."}`, "Artikel anlegen")))) return app.say(`Kein Artikel zu „${q}“.${this.o.articles && !this.o.free ? "" : " F5 erfasst eine freie Position."}`, "bad");
    const pick = !hits.length ? "" : hits.length === 1 ? hits[0]!.id : await app.choose("Artikel", [...hits.map((h) => ({ label: h.name, hint: h.hint ?? "", value: h.id })), ...(make ? [{ label: "Neuer Artikel ...", hint: "", value: "" }] : [])]), id = pick === "" ? await make!(q) : pick, made = id && (await app.run(() => this.o.pick(id, quantity || "1")));
    if (made) await this.take(app, made, Boolean(quantity));
  }
  private async take(app: App, made: GridLine[], ready: boolean) { this.line.set(""); if (ready) return this.bring(app, made); this.start(made[0]!, made); }
  private start(line: GridLine, made: GridLine[] | null) { this.work = { line, made, cell: "quantity", entry: new Line(), next: {} }; this.show(this.work, "quantity"); }
  private show(w: NonNullable<typeof this.work>, cell: Cell) { w.cell = cell; w.entry.set(typed(w.next[cell] ?? w.line[cell]).replace(".", ",")); w.entry.fresh = true; }
  private count(app: App, l: GridLine, by: string) { const quantity = add(l.quantity, by); return compare(quantity, "0") > 0 ? this.replace(app, l, { ...l, quantity }) : undefined; }
  private async replace(app: App, line: GridLine, next: GridLine) { const before = this.lines; this.lines = before.map((x) => (x === line ? next : x)); this.dirty = true; await this.calculate(app, before); }
  /** Schnellzeile: Enter geht Menge, Preis, fertig; Tab erreicht auch den Rabatt */
  private async cell(k: Key, app: App, w: NonNullable<typeof this.work>) {
    if (k.name === "esc") { this.work = null; return; }
    if (!["enter", "tab", "shift-tab", "up", "down"].includes(k.name)) { w.entry.key(k, /^[\d.,+\-*/x()%]$/i); return; }
    const raw = w.entry.value.trim(), off = w.cell === "unitPrice" && !this.o.articles ? /^(\d{1,3}(?:[.,]\d{1,2})?)\s*%$/.exec(raw) : null, value = off ? off[1]!.replace(",", ".") : raw ? calculate(raw) : w.cell === "discountPercent" ? "0" : null;
    const wrong = value === null ? "Bitte eine Zahl eingeben." : off || w.cell === "discountPercent" ? (compare(value, "0") < 0 || compare(value, "100") > 0 ? "Rabatt von 0 bis 100 Prozent." : "") : w.cell === "quantity" ? (/^\d{1,8}(\.\d{1,3})?$/.test(value) && !isZero(value) ? "" : "Bitte eine Menge über 0 mit höchstens drei Nachkommastellen eingeben.") : /^\d{1,8}(\.\d{1,4})?$/.test(value) ? "" : "Bitte einen Preis mit höchstens vier Nachkommastellen eingeben.";
    if (wrong) { app.say(wrong, "bad"); return; }
    if (off) { w.next.discountPercent = value!; return this.show(w, "unitPrice"); }
    if (w.cell === "quantity" && w.made && !this.o.wish && compare(value!, w.made[0]!.quantity) !== 0) {
      // Andere Menge, vielleicht anderer Staffelpreis: noch einmal fragen
      const made = await app.run(() => this.o.pick(str(w.line.rest.productId), value!));
      if (!made?.length) return;
      w.made = made; w.line = made[0]!;
    } else w.next[w.cell] = value!;
    const order: Cell[] = ["quantity", ...(this.o.wish ? [] : ["unitPrice" as const]), ...(this.o.articles || this.o.wish ? [] : ["discountPercent" as const])], at = order.indexOf(w.cell);
    if (k.name === "shift-tab" || k.name === "up") return this.show(w, order[Math.max(0, at - 1)]!);
    if (k.name === "tab") return this.show(w, order[(at + 1) % order.length]!);
    if (w.cell === "quantity" && !this.o.wish) return this.show(w, "unitPrice");
    const l = w.line, next: GridLine = { ...l, ...w.next, ...(w.next.unitPrice && compare(w.next.unitPrice, l.unitPrice) !== 0 && "priceSource" in l.rest ? { rest: { ...l.rest, priceSource: "manual" } } : {}) };
    this.work = null;
    return w.made ? this.bring(app, [next, ...w.made.slice(1)]) : this.replace(app, l, next);
  }
}
export async function editLines(app: App, o: GridOptions): Promise<boolean> { const v = new GridView(o), closed = app.open(v); if (v.lines.length) await v.calculate(app); return (await closed) === true; }
