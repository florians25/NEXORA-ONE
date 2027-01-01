import { FRAMES, type FrameKind } from "./frame.ts";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ServerError } from "./api.ts";
import type { App, Choice, View } from "./app.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { barcode, layout, parse, TITLED, type Barcode, type House, type PageLine, type Paper } from "./forms.ts";
import { str } from "./format.ts";
import type { Key } from "./keys.ts";
import { pdf } from "./pdf.ts";
import { printerAddress, sendToPrinter } from "./print.ts";
import { printDirect, printers } from "./direct.ts";
import { fit, S, type Screen } from "./screen.ts";

// ── Drucker ──
/** Codeseite 850: die oberen 128 Zeichen */
const CP850 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0";
export const encode850 = (text: string): number[] => [...text].map((ch) => { const c = ch.codePointAt(0)!, at = CP850.indexOf(ch); return c < 0x80 ? c : at < 0 ? 0x3f : 0x80 + at; });
const E = 0x1b;
/** Striche als Punktgrafik. 24 Nadeln: 180 Punkte je Zoll und 1/180 Zoll Vorschub; 9 Nadeln: 120 Punkte und 1/216 Zoll. */
const PINS = { escp: { mode: 39, dots: 3, bytes: 3, short: 6, rest: 24 }, escp9: { mode: 1, dots: 2, bytes: 1, short: 12, rest: 24 } };
export type PrinterMode = "escp" | "escp9" | "text";
/** Ein Band der Striche an fester Stelle der Zeile */
function band(c: Barcode, mode: "escp" | "escp9"): number[] {
  const p = PINS[mode], dots = barcode(c.value)!.flatMap((n, i) => Array.from({ length: n * p.dots * p.bytes }, () => (i % 2 ? 0 : 0xff))), count = dots.length / p.bytes, x = c.col * 5;
  return [13, E, 0x24, x & 255, x >> 8, E, 0x2a, p.mode, count & 255, count >> 8, ...dots];
}
/** Seiten für einen Nadeldrucker: ESC/P schaltet Zeichensatz, 12 Zeichen und 6 Zeilen je Zoll. Reiner Text mit Seitenvorschub kennt keine Striche; dort bleibt die Nummer. */
export function printerData(pages: string[][], mode: PrinterMode = "escp", form = 66): Uint8Array {
  const out: number[] = mode === "escp" ? [E, 0x40, E, 0x28, 0x74, 3, 0, 1, 3, 0, E, 0x74, 1, E, 0x4d, E, 0x32, E, 0x43, form] : mode === "escp9" ? [E, 0x40, E, 0x74, 1, E, 0x4d, E, 0x32, E, 0x43, form] : [];
  for (const page of pages) {
    const rows = page.map(parse), last = rows.findLastIndex((l) => l.text.trim() || l.codes.length);
    rows.slice(0, last + 1).forEach((line, y) => {
      const text = encode850(line.text.trimEnd());
      out.push(...((line.bold || line.big === TITLED) && mode !== "text" ? [E, 0x45, ...text, E, 0x46] : line.big && mode !== "text" ? [...text.slice(0, line.text.search(/\S|$/)), E, 0x45, E, 0x57, 1, ...text.slice(line.text.search(/\S|$/)), E, 0x57, 0, E, 0x46] : line.wide && mode !== "text" ? [E, 0x57, 1, ...text, E, 0x57, 0] : text));
      for (const c of line.codes) if (!c.rows) { if (mode !== "text") out.push(13, E, 0x24, (c.col * 5) & 255, (c.col * 5) >> 8, 0x0f, ...encode850(c.value), 0x12); else if (!text.length) out.push(...encode850(c.value)); }
      const codes = mode === "text" ? [] : rows.flatMap((l, from) => (from <= y ? l.codes.filter((c) => y < from + c.rows) : []));
      if (mode === "text" || !codes.length) { out.push(13, 10); return; }
      // Die Nadeln decken keine ganze Zeile: zweimal drucken, dazwischen ein kurzer Vorschub, damit senkrecht keine Lücke bleibt
      const p = PINS[mode];
      out.push(...codes.flatMap((c) => band(c, mode)), 13, E, 0x4a, p.short, ...codes.flatMap((c) => band(c, mode)), 13, E, 0x4a, p.rest);
    });
    out.push(12);
  }
  if (mode !== "text") out.push(E, 0x40);
  return Uint8Array.from(out);
}
const NETWORK = Symbol("Nadeldrucker"), STANDARD = Symbol("Standarddrucker");
/** Wohin „Drucken“ geht */
const target = () => { const c = loadConfig(); return c.useDotMatrix && c.formPrinter ? `Nadeldrucker ${c.formPrinter}` : c.paperPrinter ?? "Standarddrucker"; };
/** Drucker wählen: jeder am Rechner eingerichtete, dazu ein Nadeldrucker im Netz */
export async function setupPrinter(app: App) {
  const found = await app.run(() => printers());
  if (!found) return;
  const to = await app.choose<string | typeof NETWORK | typeof STANDARD>("Drucker für Belege", [
    { label: "Immer der Standarddrucker", hint: found.standard, value: STANDARD }, ...found.names.map((name) => ({ label: name, value: name })), { label: "Nadeldrucker im Netz (ESC/P)", hint: loadConfig().formPrinter ?? "", value: NETWORK },
  ], `Jetzt: ${target()}`);
  if (to === undefined) return;
  if (to === NETWORK) return setupDotMatrix(app);
  saveConfig({ paperPrinter: typeof to === "string" ? to : undefined, useDotMatrix: false });
  app.say(`Gedruckt wird auf: ${target()}`, "good");
}
async function setupDotMatrix(app: App) {
  const c = loadConfig(), r = await app.form("Nadeldrucker", [
    { key: "formPrinter", label: "Adresse im Netz", value: c.formPrinter ?? "", required: true, max: 200, help: "Etwa 192.168.0.60 oder drucker:9100 - Nadel- oder Textdrucker mit Netzwerkanschluss" },
    { key: "formMode", label: "Sprache", kind: "select", required: true, value: c.formMode ?? "escp", options: [{ id: "escp", name: "ESC/P mit 24 Nadeln" }, { id: "escp9", name: "ESC/P mit 9 Nadeln" }, { id: "text", name: "Reiner Text, ohne Strichcode" }] },
    { key: "formLines", label: "Papier", kind: "select", required: true, value: String(c.formLines ?? 66), options: [{ id: "66", name: "Einzelblatt oder 11 Zoll endlos" }, { id: "72", name: "12 Zoll endlos" }] },
  ], async (v) => {
    if (!printerAddress(str(v.formPrinter))) throw new ServerError(0, "PRINTER", "Diese Adresse passt nicht.", [{ field: "formPrinter", code: "PRINTER", message: "Diese Adresse passt nicht." }]);
    saveConfig({ formPrinter: str(v.formPrinter), formMode: v.formMode as PrinterMode, formLines: Number(v.formLines), useDotMatrix: true });
    return true;
  });
  if (r) app.say("Gespeichert.", "good");
}

// ── Dateien ──
const folder = () => process.env.NEXORA_DOCUMENTS_DIR ?? join(homedir(), "Documents", "Nexora");
const UMLAUT: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };
/** Dateiname nur aus unbedenklichen Zeichen, gleich was im Datensatz steht */
export const fileName = (name: string, now = new Date()): string => `${name.replace(/[äöüÄÖÜß]/g, (c) => UMLAUT[c]!).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "Druck"}-${now.toISOString().replace(/\D/g, "").slice(0, 17)}.pdf`;
/** Öffnet mit dem Programm, das der Rechner dafür vorsieht. Ohne Befehlszeile: der Pfad ist immer nur ein Argument. */
function show(path: string): Promise<boolean> {
  if (process.env.NEXORA_NO_VIEWER) return Promise.resolve(false);
  const [program, args] = process.platform === "win32" ? ["rundll32.exe", ["url.dll,FileProtocolHandler", path]] as const : process.platform === "darwin" ? ["open", [path]] as const : ["xdg-open", [path]] as const;
  return new Promise((resolve) => { execFile(program, args, { timeout: 15_000, windowsHide: true }, (e) => { resolve(!e); }); });
}
export async function openPdf(app: App, name: string, data: Uint8Array): Promise<void> {
  const path = join(folder(), fileName(name));
  try { mkdirSync(folder(), { recursive: true }); writeFileSync(path, data, { flag: "wx" }); } catch { app.say(`Die Datei ließ sich nicht speichern: ${path}`, "bad"); return; }
  const opened = await app.run(() => show(path));
  app.say(opened ? `Geöffnet: ${path}` : `Gespeichert, aber kein Anzeigeprogramm gestartet: ${path}`, "good");
}
/** Fertiges PDF vom Server: der festgeschriebene Beleg oder Etiketten */
export async function openFile(app: App, name: string, path: string): Promise<void> { const data = await app.run(() => app.api.file(path)); if (data) await openPdf(app, name, data); }

// ── Ausgabe ──
const houses = new WeakMap<object, House>();
/** Briefkopf aus den Firmendaten; ohne Leserecht bleibt der Name */
async function house(app: App): Promise<House> {
  const known = houses.get(app.api);
  if (known) return known;
  const t = app.api.may("tenant.read") ? await app.api.get<Record<string, string | null>>("/api/v1/tenant") : null;
  const h = t ? { name: str(t.legalName) || str(t.name), street: str(t.street), city: `${str(t.postalCode)} ${str(t.city)}`.trim(), phone: str(t.phone), email: str(t.email) } : { name: app.api.session?.tenant.name ?? "", street: "", city: "", phone: "", email: "" };
  houses.set(app.api, h);
  return h;
}
const NOW = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" });
export interface Printable { name: string; paper: () => Paper | Promise<Paper> }
export interface Original { name: string; path: string }

interface Sheets { pages: string[][]; /** Seiten, auf denen ein Brief beginnt */ starts?: number[] }
const frame = (): FrameKind => { const f = loadConfig().form; return FRAMES.some((x) => x.id === f) ? f! : "e"; };
/** Druckauswahl: gleich drucken, ansehen, als PDF; dazu das festgeschriebene Original */
export async function printOut(app: App, forms: Printable[], originals: Original[] = []): Promise<void> {
  const form = forms.length > 1 ? await app.choose("Was drucken?", forms.map((f) => ({ label: f.name, value: f }))) : forms[0];
  if (!form) return;
  const made = await app.run(async () => { const paper = await form.paper(); const h = await house(app), at = NOW.format(app.now()).replace(",", ""), make = (): Sheets => ({ pages: layout(paper, h, at, frame()) }); return { paper, make, pages: make().pages }; });
  if (!made) return;
  const name = `${made.paper.title}${made.paper.number ? ` ${made.paper.number}` : ""}`;
  type What = "view" | "pdf" | "print" | "setup" | Original;
  const what = await app.choose<What>(`${name} (${made.pages.length} Blatt)`, [
    { label: "Drucken", hint: target(), value: "print" }, { label: "Am Bildschirm ansehen", value: "view" }, { label: "Als PDF öffnen", value: "pdf" },
    ...originals.map((o): Choice<What> => ({ label: o.name, hint: "PDF", value: o })), { label: "Drucker wählen", value: "setup" },
  ]);
  if (what === "view") await app.open(new PaperView(name, made.make, made.paper));
  else if (what) await send(app, name, made.pages, made.paper, what);
}
async function send(app: App, name: string, pages: string[][], paper: Paper, what: "pdf" | "print" | "setup" | Original, starts?: number[]) {
  if (what === "setup") return setupPrinter(app);
  if (what === "pdf") { const made = await app.run(async () => pdf(pages, name, { letter: starts ?? Boolean(paper.address?.length), xml: paper.xml ? await app.api.file(paper.xml) : undefined })); return made && openPdf(app, name, made); }
  if (what !== "print") return openFile(app, `${name} ${what.name}`, what.path);
  const { formPrinter, formMode, formLines, paperPrinter, useDotMatrix } = loadConfig();
  const sent = await app.run(async () => {
    if (useDotMatrix && formPrinter) { try { await sendToPrinter(formPrinter, printerData(pages, formMode ?? "escp", formLines ?? 66)); } catch { throw new ServerError(0, "PRINTER", "Der Nadeldrucker antwortet nicht."); } return true; }
    const r = await printDirect(pages, name, { printer: paperPrinter, letter: starts ?? Boolean(paper.address?.length) });
    if (r !== "ok") throw new ServerError(0, "PRINTER", r === "fehlt" ? `Den Drucker „${target()}“ gibt es auf diesem Rechner nicht. Menü 92 wählt einen anderen.` : "Der Druck hat nicht geklappt. Menü 92 wählt einen anderen Drucker.");
    return true;
  });
  if (sent) app.say(`Gedruckt auf ${target()}: ${name}`, "good");
}

/** Mehrere Vorgänge in einem Zug: hintereinander drucken oder in eine Datei */
export async function printMany(app: App, name: string, papers: () => Promise<Paper[]>): Promise<void> {
  const made = await app.run(async () => { const list = await papers(), h = await house(app), at = NOW.format(app.now()).replace(",", ""), make = (): Sheets => { const starts: number[] = [], pages: string[][] = []; for (const p of list) { if (p.address?.length) starts.push(pages.length); pages.push(...layout(p, h, at, frame())); } return { pages, starts }; }; return { ...make(), make, count: list.length }; });
  if (!made?.count) return;
  const what = await app.choose<"view" | "pdf" | "print">(`${made.count} Vorgänge (${made.pages.length} Blatt)`, [{ label: "Drucken", hint: target(), value: "print" }, { label: "Am Bildschirm ansehen", value: "view" }, { label: "Als ein PDF öffnen", value: "pdf" }]);
  const paper: Paper = { title: name, refs: [], blocks: [] };
  if (what === "view") await app.open(new PaperView(name, made.make, paper));
  else if (what) await send(app, name, made.pages, paper, what, made.starts);
}

/** Druckvorschau: das Formular Zeile für Zeile */
class PaperView implements View {
  title: string; at = 0; done?: (r: unknown) => void;
  private pages: string[][] = []; private paper: Paper; private starts: number[] | undefined; private make: () => Sheets; private room = 20; private rows: (PageLine & { page: number })[] = [];
  constructor(title: string, make: () => Sheets, paper: Paper) { this.title = title; this.make = make; this.paper = paper; this.lay(); }
  private lay() { const { pages, starts } = this.make(); this.pages = pages; this.starts = starts; this.rows = pages.flatMap((p, page) => p.map((line) => ({ ...parse(line), page }))); }
  keys() { return [{ key: "f2", label: "Drucken" }, { key: "f3", label: "PDF" }, { key: "f6", label: "Gestaltung" }, { key: "enter", label: "Blättern" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    this.room = s.height - 3; this.at = Math.max(0, Math.min(this.at, this.rows.length - this.room));
    const x = Math.floor((s.width - 80) / 2), page = this.rows[Math.min(this.at + this.room, this.rows.length) - 1]?.page ?? 0;
    this.rows.slice(this.at, this.at + this.room).forEach((r, i) => { s.put(x, 1 + i, fit(r.wide ? [...r.text].join(" ") : r.text, 80), r.bold || r.big ? S.strong : S.text); for (const c of r.codes) s.put(x + c.col, 1 + i, c.rows ? "[ Strichcode ]" : fit(c.value, 40), S.dim); });
    s.put(0, s.height - 2, fit(` Blatt ${page + 1} von ${this.pages.length}`, s.width), S.strong);
  }
  key(k: Key, app: App) {
    if (k.name === "esc") return app.close(this);
    if (k.name === "f2") return send(app, this.title, this.pages, this.paper, "print", this.starts);
    if (k.name === "f3") return send(app, this.title, this.pages, this.paper, "pdf", this.starts);
    if (k.name === "f6") { const next = FRAMES[(FRAMES.findIndex((x) => x.id === frame()) + 1) % FRAMES.length]!; saveConfig({ form: next.id }); this.lay(); return app.say(`Gestaltung: ${next.name}. Gilt für alle Ausdrucke.`); }
    this.at += ({ down: 1, up: -1, pagedown: this.room, pageup: -this.room, enter: this.room, home: -this.rows.length, end: this.rows.length } as Record<string, number>)[k.name] ?? 0;
  }
}
