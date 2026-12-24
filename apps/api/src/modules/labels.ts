import { createRequire } from "node:module";
import type { FastifyInstance } from "fastify";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Config } from "../config.ts";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { paperTenant } from "./supply/pdf.ts";

// Etiketten für Etikettendrucker: eine PDF-Seite je Etikett in der Größe des Materials, Codes als Vektor.

export interface Label {
  number: string;
  /** Inhalt des Strichcodes; nur Kennungen, nie Kundendaten */
  code: string;
  /** Adresse im QR-Code */
  target: string;
  title: string;
  /** Zusammengehörige Angaben teilen sich eine Zeile, wenn sie lesbar hineinpassen */
  lines: (string | [string, string])[];
  /** Freitext, füllt den übrigen Platz */
  body?: string;
  /** Nur wenn nach dem Freitext noch Platz ist */
  extra?: string[];
}
/** Breite × Höhe in Millimetern, quer gelesen. Die Größe ist frei, damit ein anderer Drucker keine neue Fassung braucht. */
const FORMAT = "^[1-9][0-9]{1,2}x[1-9][0-9]{0,2}$", WIDTH = [25, 200] as const, HEIGHT = [9, 150] as const;
export function labelSize(format: string): [number, number] | undefined {
  const [wide = 0, high = 0] = format.split("x").map(Number);
  return wide >= WIDTH[0] && wide <= WIDTH[1] && high >= HEIGHT[0] && high <= HEIGHT[1] ? [wide, high] : undefined;
}
/** Darunter ist es ein Schriftband (z. B. Brother P-touch): kein Platz für einen Strichcode, und der Druckkopf erreicht die Ränder nicht. */
const TAPE = 26;
/** Unbedruckbarer Rand quer zum Band: auf 24 mm druckt der Kopf nur etwa 18 mm, auf schmaleren fast die volle Breite */
const inset = (high: number) => (high >= TAPE ? 2 : high > 20 ? 3 : 1.2);

const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const MM = 72 / 25.4;

// Code 128 nach ISO/IEC 15417: Breiten der Striche und Lücken je Zeichenwert
const WIDTHS = ("212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211" +
  "212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131").match(/.{6}/g)!;
const START_B = "211214", STOP = "2331112";

/** Folge der Strich- und Lückenbreiten in Zeichensatz B; undefined, wenn sich der Text so nicht verschlüsseln lässt. */
export function code128(text: string): number[] | undefined {
  if (!/^[\x20-\x7e]{1,40}$/.test(text)) return undefined;
  const values = [...text].map((ch) => ch.charCodeAt(0) - 32);
  const check = values.reduce((sum, v, i) => sum + v * (i + 1), 104) % 103;
  return [...[START_B, ...[...values, check].map((v) => WIDTHS[v]!), STOP].join("")].map(Number);
}

export async function renderLabels(labels: Label[], [wide, high]: [number, number] = [62, 29], copies = 1): Promise<Buffer> {
  const size: [number, number] = [wide * MM, high * MM], margin = 2 * MM, top = inset(high) * MM, tape = high < TAPE;
  const doc = new PDFDocument({ size, margin: 0, autoFirstPage: false, lang: "de-DE", displayTitle: true, info: { Title: "Etiketten" } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const scale = tape ? Math.max(0.85, Math.min(1, (high - 2 * inset(high)) / 18)) : Math.min(1.6, high / 29, wide / 62), width = size[0] - 2 * margin;
  for (const label of labels) for (let copy = 0; copy < copies; copy++) {
    doc.addPage({ size, margin: 0 });
    // Schmaler als 0,19 mm je Modul ist auf Etikettendruckern nicht mehr verlässlich lesbar; dann bleibt der QR-Code
    const bars = code128(label.code), modules = bars?.reduce((a, b) => a + b, 0) ?? 0, module = Math.min(0.42 * MM, (width - 4 * MM) / modules), bar = bars && !tape && module >= 0.19 * MM ? 5 * MM * Math.min(1.6, high / 29) : 0;
    const bottom = size[1] - top - (bar && bar + MM);
    if (bars && bar) {
      let x = (size[0] - modules * module) / 2;
      for (const [i, n] of bars.entries()) { if (i % 2 === 0) doc.rect(x, size[1] - margin - bar, n * module, bar); x += n * module; }
    }
    const side = Math.min(bottom - top, width * (tape ? 0.35 : 0.3)), full = QRCode.create(label.target, { errorCorrectionLevel: "M" }).modules;
    // Auf schmalem Band würden die Punkte der Adresse zu fein; dann enthält der QR-Code nur die Nummer für das Scanfeld
    const qr = side / full.size >= 0.3 * MM ? full : QRCode.create(label.code, { errorCorrectionLevel: "M" }).modules, cell = side / qr.size, left = size[0] - margin - side;
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.get(x, y)) doc.rect(left + x * cell, top + y * cell, cell, cell);
    doc.fill("#000000");

    const room = left - margin - 1.5 * MM;
    let y = top;
    const line = (text: string, font: string, points: number, smallest = points) => {
      let pt = points;
      while (pt > smallest && doc.font(font).fontSize(pt).widthOfString(text) > room) pt -= 0.5;
      const height = doc.font(font).fontSize(pt).currentLineHeight();
      if (y + height > bottom + 0.5) return;
      doc.text(text, margin, y, { width: room, height, ellipsis: true });
      y += height;
    };
    // Lange Nummern verkleinern statt abschneiden: das Etikett muss auch ohne Scanner lesbar sein
    line(label.number, "bold", 10 * scale, 5);
    line(label.title, "bold", 7 * scale, 6 * scale);
    for (const part of label.lines) {
      const parts = [part].flat().filter(Boolean), joined = parts.join(" · ");
      for (const text of doc.font("regular").fontSize(5 * scale).widthOfString(joined) <= room ? [joined] : parts) if (text) line(text, "regular", 6 * scale, 5 * scale);
    }
    if (label.body) {
      doc.font("regular").fontSize(6 * scale);
      const row = doc.currentLineHeight(), rows = Math.floor((bottom - y + 0.5) / row);
      if (rows > 0) {
        const text = label.body.replace(/\s+/g, " "), height = Math.min(doc.heightOfString(text, { width: room }), Math.max(1, rows - Math.min(label.extra?.filter(Boolean).length ?? 0, Math.max(0, rows - 3))) * row);
        doc.text(text, margin, y, { width: room, height, ellipsis: true });
        y += height;
      }
    }
    for (const text of (label.extra ?? []).filter(Boolean)) line(text, "regular", 6 * scale, 5 * scale);
  }
  doc.end();
  return done;
}

const german = (day: string | null) => (day ? day.split("-").reverse().join(".") : "");
type Row = Record<string, string | null>;
type Build = (r: Row, provider: [string, string]) => Omit<Label, "target">;
/** Datenquelle und Aufbau je Art. Jede Abfrage läuft mit den Rechten des Benutzers. */
const KINDS: Record<string, { permission: string; summary: string; route: string; sql: string; build: Build }> = {
  repairs: {
    permission: "repair.read", summary: "Etiketten für angenommene Geräte: Auftrag, Kunde, Gerät, Fehler, Ticket", route: "workshop/repairs",
    sql: `SELECT o.id, o.number, b.name AS partner, t.number AS ticket, o.device_name AS device, concat_ws(' ', nullif(o.manufacturer, ''), nullif(o.model, '')) AS model, o.serial_number AS serial, o.symptom, o.accessories, o.storage_place AS place,
                 (o.received_at AT TIME ZONE 'Europe/Berlin')::date::text AS received, o.promised_on::text AS promised
          FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN task t ON t.id = o.task_id WHERE o.id = ANY($1::uuid[]) ORDER BY o.number`,
    build: (r) => ({
      number: r.number!, code: r.number!, title: r.partner!,
      lines: [[r.device!, r.serial ? `SN ${r.serial}` : ""], [r.ticket ? `Ticket ${r.ticket}` : "", r.promised ? `bis ${german(r.promised)}` : ""]],
      body: r.symptom ? `Fehler: ${r.symptom}` : "", extra: [r.received ? `Annahme ${german(r.received)}` : "", r.accessories ? `Zubehör: ${r.accessories}` : "", r.model ?? "", r.place ? `Ablage: ${r.place}` : ""],
    }),
  },
  assets: {
    permission: "ci.internal", summary: "Inventaretiketten für Geräte", route: "assets",
    sql: "SELECT id, number, name, concat_ws(' ', nullif(manufacturer, ''), nullif(model, '')) AS model, serial_number AS serial, inventory_number AS inventory FROM configuration_item WHERE id = ANY($1::uuid[]) ORDER BY number",
    build: (r, provider) => ({ number: r.number!, code: r.number!, title: r.name!, lines: [[r.model ?? "", r.serial ? `SN ${r.serial}` : ""], r.inventory ? `Inventar-Nr. ${r.inventory}` : "", provider] }),
  },
  serials: {
    permission: "stock.read", summary: "Etiketten für Exemplare mit Seriennummer", route: "stock/serials",
    sql: "SELECT id, number, product_name AS name, product_number AS product FROM stock_serial_list WHERE id = ANY($1::uuid[]) ORDER BY product_name, number",
    build: (r) => ({ number: r.number!, code: r.number!, title: r.name!, lines: [`Artikel ${r.product}`] }),
  },
  products: {
    permission: "stock.read", summary: "Regal- und Artikeletiketten; Strichcode ist die GTIN, sonst die Artikelnummer", route: "stock/products",
    sql: "SELECT id, number, name, manufacturer, manufacturer_number AS mpn, gtin, unit FROM stock_product_list WHERE id = ANY($1::uuid[]) ORDER BY number",
    build: (r) => ({ number: r.number!, code: r.gtin || r.number!, title: r.name!, lines: [[r.manufacturer, r.mpn].filter(Boolean).join(" · "), r.gtin ? `GTIN ${r.gtin}` : "", `Einheit ${r.unit}`] }),
  },
};

async function build(c: Client, p: Principal, kind: (typeof KINDS)[string], ids: string[], origin: string): Promise<Label[]> {
  const { rows } = await c.query(kind.sql, [ids]);
  if (!rows.length) throw new AppError(404, "NOT_FOUND");
  const tenant = await paperTenant(c, p), provider: [string, string] = [`Service: ${tenant.name}`, tenant.phone];
  return rows.map((r) => ({ ...kind.build(r, provider), target: `${origin}/#/${kind.route}/${r.id}` }));
}

export async function labelsPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  for (const [name, kind] of Object.entries(KINDS))
    app.get(`/api/v1/labels/${name}`, {
      config: { permission: kind.permission }, schema: { tags: ["labels"], summary: `${kind.summary}, als PDF für Etikettendrucker`, querystring: { type: "object", additionalProperties: false, required: ["ids"], properties: {
        ids: { type: "string", pattern: "^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,99}$" }, format: { type: "string", pattern: FORMAT, default: "62x29", description: `Breite x Höhe in mm, ${WIDTH.join(" bis ")} x ${HEIGHT.join(" bis ")}; unter ${TAPE} mm Höhe als Schriftband ohne Strichcode` }, copies: { type: "string", pattern: "^([1-9]|10)$", default: "1" } } } },
    }, async (req, reply) => {
      const p = requirePrincipal(req), q = req.query as { ids: string; format: string; copies: string }, size = labelSize(q.format);
      // Etiketten sind Arbeitsmittel des Betriebs, nicht des Kundenportals
      if (p.partnerId) throw new AppError(403, "FORBIDDEN");
      if (!size) throw new AppError(422, "VALIDATION", { issues: [{ field: "format", code: "INVALID_VALUE" }] });
      const labels = await db.asPrincipal(p, (c) => build(c, p, kind, q.ids.split(","), config.publicUrl.origin));
      return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="Etiketten-${labels.length === 1 ? labels[0]!.number.replace(/[^\w.-]/g, "_") : name}.pdf"`)
        // Die Oberfläche druckt aus einem eigenen, unsichtbaren Rahmen
        .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'")
        .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(await renderLabels(labels, size, Number(q.copies)));
    });
}
