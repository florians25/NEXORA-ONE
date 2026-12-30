import { createRequire } from "node:module";
import type { FastifyInstance } from "fastify";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Config } from "../config.ts";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { idList } from "./rest.ts";
import { code128 } from "./code128.ts";
import { paperTenant } from "./supply/pdf.ts";
import { shopPrice } from "./cash/price.ts";
import { germanNumber, localDay } from "@nexora/domain";
import { smallBusinessOn } from "./finance/invoices.ts";
import { renderPriceLabels, SHEETS } from "./price-labels.ts";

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
/** Aufkleber für ein Teil: oben der Vorgang, zu dem es gehört; der Strichcode öffnet ihn beim Scannen */
const partLabel: Build = (r) => ({
  number: r.number!, code: r.number!, title: r.ticket ? `Ticket ${r.ticket}` : r.partner!,
  lines: [r.ticket ? r.partner! : "", [`Teil: ${r.part}`, r.part_serial ? `SN ${r.part_serial}` : ""], [r.device ? `für ${r.device}` : "", r.serial ? `SN ${r.serial}` : ""]],
  extra: [r.warranty ? "Garantie" : "", r.rma ? `RMA ${r.rma}` : "", r.amount ?? "", [r.source, german(r.arrived ?? null)].filter(Boolean).join(" · ")],
});
/** Ganze Stücke bis zehn erhalten je einen Aufkleber, alles andere einen gemeinsamen mit der Menge */
const pieces = (quantity: string) => `CROSS JOIN LATERAL generate_series(1, CASE WHEN ${quantity} = trunc(${quantity}) AND ${quantity} <= 10 THEN ${quantity}::int ELSE 1 END) AS n`;
const amount = (quantity: string, unit: string) => `CASE WHEN ${quantity} = 1 THEN '' WHEN ${quantity} = trunc(${quantity}) AND ${quantity} <= 10 THEN n || ' von ' || ${quantity}::int ELSE replace(trim_scale(${quantity})::text, '.', ',') || ' ' || ${unit} END`;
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
  receipts: {
    permission: "stock.read", summary: "Aufkleber für eingetroffene Teile, die zu einer Reparatur oder einem Serviceauftrag gehören; Kennungen sind Wareneingänge", route: "workshop/repairs",
    sql: `SELECT h.document_id AS id, CASE h.kind WHEN 'service_order' THEN 'orders' END AS route, h.number, b.name AS partner, t.number AS ticket, p.name AS part, o.device_name AS device, o.serial_number AS serial, CASE WHEN o.billing = 'warranty' THEN '1' END AS warranty,
                 ${amount("h.quantity", "p.unit")} AS amount, r.number AS source, r.delivered_on::text AS arrived,
                 (ARRAY(SELECT s.number FROM stock_movement m JOIN stock_serial s ON s.id = m.serial_id JOIN stock_reservation v ON v.serial_id = s.id AND h.document_id IN (v.repair_order_id, v.service_order_id)
                        WHERE m.document_type = 'goods_receipt' AND m.document_item_id = i.id AND m.kind = 'receipt' ORDER BY s.number))[n] AS part_serial
          FROM goods_receipt_share h JOIN goods_receipt r ON r.id = h.receipt_id JOIN goods_receipt_item i ON i.id = h.receipt_item_id JOIN purchase_order_item p ON p.id = i.order_item_id
            LEFT JOIN repair_order o ON h.kind = 'repair' AND o.id = h.document_id LEFT JOIN service_order w ON h.kind = 'service_order' AND w.id = h.document_id
            JOIN business_partner b ON b.id = coalesce(o.partner_id, w.partner_id) LEFT JOIN task t ON t.id = coalesce(o.task_id, w.task_id) ${pieces("h.quantity")}
          WHERE h.receipt_id = ANY($1::uuid[]) AND coalesce(o.status, w.status) NOT IN ('closed', 'cancelled') ORDER BY i.position, h.number, n`,
    build: partLabel,
  },
  "repair-parts": {
    permission: "repair.read", summary: "Aufkleber für Teile einer Reparatur, auch aus dem eigenen Lager", route: "workshop/repairs",
    sql: `SELECT o.id, o.number, b.name AS partner, t.number AS ticket, x.name AS part, o.device_name AS device, o.serial_number AS serial, CASE WHEN o.billing = 'warranty' THEN '1' END AS warranty, ${amount("x.quantity", "x.unit")} AS amount, a.number AS source
          FROM repair_part x JOIN repair_order o ON o.id = x.order_id JOIN product a ON a.id = x.product_id JOIN business_partner b ON b.id = o.partner_id LEFT JOIN task t ON t.id = o.task_id ${pieces("x.quantity")}
          WHERE x.id = ANY($1::uuid[]) ORDER BY o.number, x.name, n`,
    build: partLabel,
  },
  "repair-rmas": {
    permission: "repair.read", summary: "Aufkleber für Garantie- und Austauschteile vom Hersteller (RMA)", route: "workshop/repairs",
    sql: `SELECT o.id, o.number, b.name AS partner, t.number AS ticket, m.item_name AS part, coalesce(nullif(m.replacement_serial, ''), m.serial_number) AS part_serial, o.device_name AS device, o.serial_number AS serial, m.rma_number AS rma, s.name AS source, m.received_on::text AS arrived
          FROM repair_rma m JOIN repair_order o ON o.id = m.order_id JOIN business_partner b ON b.id = o.partner_id JOIN business_partner s ON s.id = m.supplier_id LEFT JOIN task t ON t.id = o.task_id WHERE m.id = ANY($1::uuid[]) ORDER BY o.number, m.item_name`,
    build: partLabel,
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
  return rows.map((r) => ({ ...kind.build(r, provider), target: `${origin}/#/${r.route ?? kind.route}/${r.id}` }));
}

export async function labelsPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  for (const [name, kind] of Object.entries(KINDS))
    app.get(`/api/v1/labels/${name}`, {
      config: { permission: kind.permission }, schema: { tags: ["labels"], summary: `${kind.summary}, als PDF für Etikettendrucker`, querystring: { type: "object", additionalProperties: false, required: ["ids"], properties: {
        ids: idList.properties.ids, format: { type: "string", pattern: FORMAT, default: "62x29", description: `Breite x Höhe in mm, ${WIDTH.join(" bis ")} x ${HEIGHT.join(" bis ")}; unter ${TAPE} mm Höhe als Schriftband ohne Strichcode` }, copies: { type: "string", pattern: "^([1-9]|10)$", default: "1" } } } },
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

  app.get("/api/v1/labels/prices", {
    config: { permission: "product.read" }, schema: { tags: ["labels"], summary: "Preisetiketten für den Laden: Bezeichnung, Endpreis mit Steuer und Strichcode für die Kasse, als PDF", querystring: { type: "object", additionalProperties: false, required: ["ids"], properties: {
      ids: idList.properties.ids, format: { type: "string", pattern: `${FORMAT}|^(${Object.keys(SHEETS).join("|")})$`, default: "62x29", description: `Breite x Höhe in mm oder ein A4-Bogen: ${Object.keys(SHEETS).join(", ")}` }, copies: { type: "string", pattern: "^([1-9][0-9]?|100)$", default: "1" }, start: { type: "string", pattern: "^([1-9]|[1-5][0-9]|6[0-5])$", default: "1", description: "erster freier Platz auf dem Bogen" } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), q = req.query as { ids: string; format: string; copies: string; start: string }, sheet = SHEETS[q.format], size = labelSize(q.format);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!sheet && !size) throw new AppError(422, "VALIDATION", { issues: [{ field: "format", code: "INVALID_VALUE" }] });
    if (sheet && Number(q.start) > sheet.columns * sheet.rows) throw new AppError(422, "VALIDATION", { issues: [{ field: "start", code: "INVALID_VALUE" }] });
    const labels = await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("SELECT id, number, name, gtin, unit, tax_class, sales_price::text FROM product WHERE id = ANY($1::uuid[]) ORDER BY number", [q.ids.split(",")]), day = localDay(Date.now(), "Europe/Berlin"), small = await smallBusinessOn(c, day), tenant = await paperTenant(c, p), out = [];
      if (!rows.length) throw new AppError(404, "NOT_FOUND");
      for (const r of rows) {
        const gross = await shopPrice(c, r, day, small);
        // Ein Etikett mit 0,00 € wäre eine falsche Auszeichnung
        if (Number(gross) <= 0) throw new AppError(422, "LABEL_NO_PRICE", { hint: r.number });
        out.push({ shop: tenant.name, name: r.name as string, number: r.number as string, code: (r.gtin || r.number) as string, price: `${germanNumber(gross, 2)} €`, note: `${small ? "Endpreis" : "inkl. MwSt."}${r.unit === "Stück" ? "" : ` je ${r.unit}`}` });
      }
      return out;
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", 'inline; filename="Preisetiketten.pdf"')
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'")
      .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(await renderPriceLabels(labels, sheet ? { sheet, start: Number(q.start) - 1 } : { size: size! }, Number(q.copies), { regular: FONT, bold: BOLD }));
  });
}
