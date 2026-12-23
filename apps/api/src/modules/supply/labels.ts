import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export interface Label { title: string; number: string; extra: string; target: string }
const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const MM = 72 / 25.4;

/** Ein Etikett je Seite, 62 × 29 mm; QR-Code als Vektor, damit er in jeder Druckauflösung lesbar bleibt. */
export async function renderLabels(labels: Label[]): Promise<Buffer> {
  const size: [number, number] = [62 * MM, 29 * MM], side = 24 * MM, margin = 2.5 * MM;
  const doc = new PDFDocument({ size, margin: 0, autoFirstPage: false, lang: "de-DE", displayTitle: true, info: { Title: "Etiketten" } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  for (const label of labels) {
    doc.addPage({ size, margin: 0 });
    const code = QRCode.create(label.target, { errorCorrectionLevel: "M" }).modules, cell = side / code.size;
    for (let y = 0; y < code.size; y++) for (let x = 0; x < code.size; x++) if (code.get(x, y)) doc.rect(margin + x * cell, margin + y * cell, cell, cell);
    doc.fill("#000000");
    const left = margin * 2 + side, width = size[0] - left - margin;
    doc.font("bold").fontSize(7).text(label.title, left, margin, { width, height: 26, ellipsis: true });
    // Lange Nummern verkleinern statt abschneiden: das Etikett muss auch ohne Scanner lesbar sein
    let font = 9;
    while (font > 4 && doc.font("bold").fontSize(font).widthOfString(label.number) > width) font -= 0.5;
    doc.text(label.number, left, margin + 34, { width }).font("regular").fontSize(6).text(label.extra || " ", left, margin + 56, { width, height: 9, ellipsis: true });
  }
  doc.end();
  return done;
}
