import { createHash } from "node:crypto";
import type { Client, Principal } from "../../db.ts";
import { createForm, germanDate, MUTED, type Column, type Fact } from "../form.ts";
import { paperTenant, type PaperTenant, type TextKind } from "../letterhead.ts";

export { paperTenant };

/** Abschnitt eines Formulars: Felder, Ankreuzfelder, eigene Unterschriftszeile. optional entfällt, bevor onePage eine zweite Seite braucht */
export interface Block { title: string; optional?: boolean; pairs?: Fact[]; rows?: Fact[]; choices?: [label: string, options: [text: string, chosen: boolean][]][]; after?: Fact[]; sign?: { intro: string; labels: string[] } }
/** Geschäftsbeleg mit Anschrift, Eckdaten, Positionstabelle und Schlusstext */
export interface PaperContent {
  title: string;
  /** Belegart, deren eigener Schlusstext mitgedruckt wird */
  kind?: TextKind;
  number: string;
  draft: boolean;
  createdAt: Date;
  createdBy: string;
  tenant: PaperTenant;
  recipient: string;
  facts: Fact[];
  side?: Fact;
  /** Strichcodes am Rand; ohne Angabe die eigene Nummer */
  codes?: Fact[];
  intro: string;
  columns: Column[];
  rows: string[][];
  /** fields: zweispaltige Formularfelder statt einer Tabelle */
  layout?: "fields";
  /** Beträge je Zeile für den Übertrag am Seitenwechsel */
  carry?: string[];
  net?: string[];
  /** Leere Unterschriftsfelder, solange kein Nachweis vorliegt */
  sign?: { intro: string; labels: string[] };
  /** Weitere Abschnitte nach der Tabelle */
  blocks?: Block[];
  /** Enger Satz; lange Texte werden kleiner, bis alles auf eine Seite passt */
  onePage?: boolean;
  totals: [string, string][];
  closing: string[];
  signature?: { name: string; at: string; note: string; image: Buffer | null; caption?: string; heading?: string; remark?: string } | undefined;
}
export const germanDay = germanDate;
/** Zeichenkettenformat ohne Umweg über Gleitkommazahlen */
export function germanNumber(value: string, minimum = 0): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const rest = fraction.replace(/0+$/, "").padEnd(minimum, "0");
  return whole.replace(/\B(?=(\d{3})+$)/g, ".") + (rest ? `,${rest}` : "");
}

export function renderPaper(r: PaperContent): Promise<Buffer> {
  if (!r.onePage) return compose(r).finish();
  let last = compose(r, 8.5);
  for (const [size, all] of [[7.5, true], [6.5, true], [7.5, false], [6, false], [5, false]] as const) {
    if (last.pages === 1) break;
    last = compose(all ? r : { ...r, blocks: (r.blocks ?? []).filter((b) => !b.optional) }, size);
  }
  return last.finish();
}
function compose(r: PaperContent, dense = 0): { pages: number; finish: () => Promise<Buffer> } {
  const form = createForm({ title: r.draft ? `${r.title} – Entwurf` : r.title, number: r.number, issuer: r.tenant.issuer, style: r.tenant.style, created: r.createdAt }), { doc } = form;
  form.letterhead({ recipient: r.recipient, facts: r.facts.filter(([, value]) => value !== r.number), ...(r.side ? { side: r.side } : {}), ...(r.draft ? { codes: [] } : r.codes ? { codes: r.codes } : {}) });
  if (dense) form.compact(dense);
  if (r.intro) { form.paragraph(r.intro); form.gap(10); }
  if (r.layout === "fields" && r.blocks && !r.rows.length) form.gap(dense ? -4 : -12);
  else if (r.layout === "fields") { form.fields(r.rows as [string, string][]); form.gap(12); }
  else {
    // Die Hauptspalte hebt die Bezeichnung hervor und setzt Nummern und Zusätze klein darunter
    const main = r.columns.findIndex((x) => !x.align && x.width > 0.2);
    form.table(r.columns.map((x, i) => (i === main ? { stack: true, ...x } : x)), r.rows.map((cells, i) => ({ cells, ...(r.carry ? { carry: r.carry[i]! } : {}), ...(r.net ? { net: r.net[i]! } : {}) })));
    if (!r.totals.length) form.gap(12);
  }
  if (r.totals.length) form.totals(r.totals);
  for (const b of r.blocks ?? []) {
    form.section(b.title);
    // Felder ziehen die obere Linie, auch wenn nur Ankreuzfelder folgen
    if (b.pairs) form.pairs(b.pairs);
    if (b.rows?.length || !b.pairs) form.fields(b.rows ?? []);
    form.choices(b.choices ?? []);
    if (b.after?.length) form.fields(b.after);
    if (b.sign) { if (!dense) form.gap(8); form.signatures(b.sign.intro, b.sign.labels); }
  }
  for (const text of [...r.closing, (r.kind && r.tenant.closings[r.kind]) ?? ""].filter(Boolean)) { form.room(30); form.paragraph(text); form.gap(8); }
  if (r.signature) {
    form.room(140);
    form.section(r.signature.heading ?? "Übergabenachweis");
    form.fields([[r.signature.caption ?? "Entgegengenommen von", r.signature.name], ["Zeitpunkt", r.signature.at], ...(r.signature.note ? [["Bemerkung", r.signature.note] as [string, string]] : [])]);
    if (r.signature.image) { const y = doc.y + 6; doc.image(r.signature.image, form.left, y, { fit: [200, 56] }); doc.y = y + 60; }
    form.gap(4);
    form.paragraph(r.signature.remark ?? "Einfacher Nachweis der Übergabe, keine qualifizierte elektronische Signatur.", { size: 7.5, color: MUTED });
  } else if (r.sign && !r.draft && r.tenant.style.signatureFields) form.signatures(r.sign.intro, r.sign.labels);
  const at = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(r.createdAt);
  return { pages: doc.bufferedPageRange().count, finish: () => form.finish(r.draft ? "ENTWURF – nicht gebucht" : null, `Erstellt am ${at}${r.createdBy ? ` von ${r.createdBy}` : ""}`) };
}

type PaperType = "purchase_order" | "delivery" | "supplier_inquiry" | "purchase_agreement" | "claim";
/** Schreibt den Beleg fest; ein vorhandener bleibt unverändert. */
export async function storePaper(c: Client, p: Principal, type: PaperType, documentId: string, revision: number, content: PaperContent): Promise<void> {
  const file = await renderPaper(content);
  await c.query("INSERT INTO supply_pdf (tenant_id, document_type, document_id, revision, number, file, size, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
    [p.tenantId, type, documentId, revision, content.number, file, file.length, createHash("sha256").update(file).digest("hex")]);
}
export async function storedPaper(c: Client, type: PaperType, documentId: string): Promise<{ number: string; file: Buffer } | undefined> {
  return (await c.query("SELECT number, file FROM supply_pdf WHERE document_type = $1 AND document_id = $2 ORDER BY revision DESC LIMIT 1", [type, documentId])).rows[0];
}
