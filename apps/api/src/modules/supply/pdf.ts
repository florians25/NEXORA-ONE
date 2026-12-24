import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import PDFDocument from "pdfkit";
import type { Client, Principal } from "../../db.ts";
import { loadTenant } from "../scheduling.ts";

/** Geschäftsbeleg mit Anschrift, Eckdaten, Positionstabelle und Schlusstext */
export interface PaperContent {
  title: string;
  number: string;
  draft: boolean;
  createdAt: Date;
  createdBy: string;
  tenant: { name: string; address: string; phone: string; email: string; timeZone: string };
  recipient: string;
  facts: [string, string][];
  intro: string;
  columns: { title: string; width: number; align?: "right" }[];
  rows: string[][];
  totals: [string, string][];
  closing: string[];
  signature?: { name: string; at: string; note: string; image: Buffer | null; caption?: string } | undefined;
}
const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const INK = "#111827", MUTED = "#475569";

export const germanDay = (day: string | null | undefined) => (day ? day.split("-").reverse().join(".") : "");
/** Zeichenkettenformat ohne Umweg über Gleitkommazahlen */
export function germanNumber(value: string, minimum = 0): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const rest = fraction.replace(/0+$/, "").padEnd(minimum, "0");
  return whole.replace(/\B(?=(\d{3})+$)/g, ".") + (rest ? `,${rest}` : "");
}

export function renderPaper(r: PaperContent): Promise<Buffer> {
  const number = r.draft ? `${r.number} · Entwurf` : r.number;
  const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: 70, left: 56, right: 56 }, bufferPages: true, lang: "de-DE", displayTitle: true, info: { Title: `${r.title} ${number}`, Author: r.tenant.name, CreationDate: r.createdAt } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const width = doc.page.width - 112, limit = doc.page.height - 70;
  const room = (height: number) => { if (doc.y + height > limit) doc.addPage(); };

  doc.font("bold").fontSize(11).fillColor(INK).text(r.tenant.name).font("regular").fontSize(8).fillColor(MUTED).text([r.tenant.address, r.tenant.phone, r.tenant.email].filter(Boolean).join(" · "));
  const top = doc.y + 34;
  doc.font("regular").fontSize(10).fillColor(INK).text(r.recipient, 56, top, { width: width * 0.5 });
  let bottom = doc.y;
  doc.y = top;
  for (const [label, value] of r.facts.filter(([, v]) => v)) {
    const y = doc.y, x = 56 + width * 0.55;
    doc.font("regular").fontSize(8).fillColor(MUTED).text(label, x, y, { width: width * 0.18 });
    const left = doc.y;
    doc.fillColor(INK).text(value, x + width * 0.19, y, { width: width * 0.26 });
    doc.y = Math.max(left, doc.y) + 3;
  }
  bottom = Math.max(bottom, doc.y);
  doc.font("bold").fontSize(17).fillColor(INK).text(r.title, 56, bottom + 26, { width }).fontSize(11).text(number).moveDown(0.8);
  if (r.intro) doc.font("regular").fontSize(9).text(r.intro, { width }).moveDown(0.8);

  const line = (cells: string[], head: boolean) => {
    doc.font(head ? "bold" : "regular").fontSize(8);
    const heights = cells.map((cell, i) => doc.heightOfString(cell || " ", { width: r.columns[i]!.width * width - 8 }));
    const height = Math.min(Math.max(...heights) + 8, limit - 110);
    if (doc.y + height > limit) { doc.addPage(); if (!head) line(r.columns.map((x) => x.title), true); doc.font(head ? "bold" : "regular").fontSize(8); }
    const y = doc.y;
    let x = 56;
    cells.forEach((cell, i) => {
      const w = r.columns[i]!.width * width;
      doc.fillColor(INK).text(cell, x + 4, y + 4, { width: w - 8, height: height - 6, ellipsis: true, align: r.columns[i]!.align ?? "left" });
      x += w;
    });
    doc.y = y + height;
    doc.moveTo(56, doc.y).lineTo(56 + width, doc.y).lineWidth(head ? 1 : 0.4).strokeColor(head ? INK : "#94a3b8").stroke();
  };
  line(r.columns.map((x) => x.title), true);
  r.rows.forEach((row) => line(row, false));
  for (const [index, [label, value]] of r.totals.entries()) {
    room(18);
    const y = doc.y + (index ? 2 : 8);
    doc.font(index === r.totals.length - 1 ? "bold" : "regular").fontSize(9).fillColor(INK).text(label, 56 + width * 0.5, y, { width: width * 0.28 }).text(value, 56 + width * 0.78, y, { width: width * 0.22 - 4, align: "right" });
  }
  doc.x = 56;
  for (const text of r.closing.filter(Boolean)) { room(30); doc.moveDown(1).font("regular").fontSize(9).fillColor(INK).text(text, 56, doc.y, { width }); }
  if (r.signature) {
    room(130);
    doc.moveDown(1.2).font("bold").fontSize(10).text("Übergabenachweis", 56, doc.y).font("regular").fontSize(9).text(`${r.signature.caption ?? "Entgegengenommen von"} ${r.signature.name} am ${r.signature.at}`, { width });
    if (r.signature.note) doc.text(r.signature.note, { width });
    if (r.signature.image) { const y = doc.y + 4; doc.image(r.signature.image, 56, y, { fit: [200, 60] }); doc.y = y + 64; }
    doc.fontSize(7.5).fillColor(MUTED).text("Einfacher Nachweis der Übergabe, keine qualifizierte elektronische Signatur.", 56, doc.y, { width });
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    const at = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(r.createdAt);
    doc.font("regular").fontSize(7.5).fillColor(MUTED).text([number, `erstellt ${at}${r.createdBy ? ` von ${r.createdBy}` : ""}`, `Seite ${i + 1} von ${count}`].join(" · "), 56, doc.page.height - 44, { width, align: "center" });
  }
  doc.end();
  return done;
}

export async function paperTenant(c: Client, p: Principal): Promise<PaperContent["tenant"]> {
  const t = await loadTenant(c, p);
  return { name: t.legal_name || t.name, address: [t.street, `${t.postal_code} ${t.city}`.trim()].filter(Boolean).join(", "), phone: t.phone, email: t.email, timeZone: t.time_zone };
}

/** Schreibt den Beleg fest; ein vorhandener bleibt unverändert. */
export async function storePaper(c: Client, p: Principal, type: "purchase_order" | "delivery", documentId: string, revision: number, content: PaperContent): Promise<void> {
  const file = await renderPaper(content);
  await c.query("INSERT INTO supply_pdf (tenant_id, document_type, document_id, revision, number, file, size, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
    [p.tenantId, type, documentId, revision, content.number, file, file.length, createHash("sha256").update(file).digest("hex")]);
}
export async function storedPaper(c: Client, type: "purchase_order" | "delivery", documentId: string): Promise<{ number: string; file: Buffer } | undefined> {
  return (await c.query("SELECT number, file FROM supply_pdf WHERE document_type = $1 AND document_id = $2 ORDER BY revision DESC LIMIT 1", [type, documentId])).rows[0];
}
