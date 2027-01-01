import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { facturX } from "../../api/src/modules/finance/factur-x.ts";
import { asset } from "./assets.ts";
import { subset, type Font } from "./font.ts";
import { barcode, BIGGER, MODULES, parse } from "./forms.ts";

// PDF/A-3b ohne Bibliothek: eine Festbreitenschrift und Balken. Ergibt das Druckbild eines Nadeldruckers auf A4, 5 % größer als dessen 12 Zeichen und 6 Zeilen je Zoll.
export const COLUMN = 6.3;
const WIDTH = 595.28, HEIGHT = 841.89, PITCH = COLUMN, LEADING = 12.6, MODULE = PITCH / MODULES, MM = 72 / 25.4;
const LEFT = 25 * MM, TOP = HEIGHT - 36;
/** Falzmarken und Lochmarke nach DIN 5008, Form B: Abstand von oben und Länge in Millimetern */
const MARKS = [[105, 5], [148.5, 8], [210, 5]] as const;
/** WinAnsi deckt Latin-1 ab; anderes hat forms.ts schon gewandelt */
const literal = (text: string) => `(${text.replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7e\xa1-\xff]/g, "?")})`;
const n = (v: number) => v.toFixed(2), escape = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export interface PdfOptions { /** Brief für das Fensterkuvert: mit Falz- und Lochmarken */ letter?: boolean | /** Blätter, mit denen ein Brief beginnt */ number[]; /** festgeschriebene ZUGFeRD-Datei, unverändert eingebettet */ xml?: Uint8Array | undefined; now?: Date }

/** Was auf einem Blatt steht, in Punkten von oben links; y ist die Grundlinie. PDF und direkter Druck zeichnen dasselbe. */
export interface Drawing { rows: { x: number; y: number; text: string; bold: boolean; wide: boolean; big: boolean }[]; small: { x: number; y: number; text: string }[]; bars: { x: number; y: number; width: number; height: number }[]; marks: { x: number; y: number; width: number }[] }
export const startsLetter = (letter: PdfOptions["letter"], page: number) => (Array.isArray(letter) ? letter.includes(page) : Boolean(letter) && !page);
export function drawing(page: string[], letter: boolean): Drawing {
  const rows = page.map(parse), top = HEIGHT - TOP, codes = rows.flatMap((line, y) => line.codes.map((c) => ({ ...c, y, x: LEFT + c.col * PITCH })));
  return {
    rows: rows.map((r, y) => { const at = r.big ? r.text.search(/\S|$/) : 0; return { x: LEFT + at * PITCH, y: top + y * LEADING, text: r.text.slice(at), bold: r.bold || r.big, wide: r.wide, big: r.big }; }).filter((r) => r.text.trim()),
    small: codes.filter((c) => !c.rows).map((c) => ({ x: c.x, y: top + c.y * LEADING, text: c.value })),
    // Striche als gefüllte Rechtecke, oben und unten mit etwas Abstand zu den Textzeilen
    bars: codes.filter((c) => c.rows).flatMap((c) => { let { x } = c; return barcode(c.value)!.flatMap((w, k) => { const at = x; x += w * MODULE; return k % 2 ? [] : [{ x: at, y: top + c.y * LEADING - 6, width: w * MODULE, height: c.rows * LEADING - 3 }]; }); }),
    marks: letter ? MARKS.map(([y, w]) => ({ x: 4 * MM, y: y * MM, width: w * MM })) : [],
  };
}

let fonts: Font[] | null = null;
const loadFonts = () => (fonts ??= (["mono.ttf", "mono-bold.ttf", "title.ttf"] as const).map((f) => subset(asset(f), Array.from({ length: 224 }, (_, i) => i + 32))));

export function pdf(pages: string[][], title: string, o: PdfOptions = {}): Uint8Array {
  const objects: string[] = [], put = (body: string) => objects.push(body), now = (o.now ?? new Date()).toISOString().slice(0, 19), date = `D:${now.replace(/\D/g, "")}Z`;
  const stream = (dict: string, data: Uint8Array, pack = true) => { const b = pack ? deflateSync(data) : Buffer.from(data); put(`<< ${dict}${pack ? " /Filter /FlateDecode" : ""} /Length ${b.length} >>\nstream\n${b.toString("latin1")}\nendstream`); };
  const faces = loadFonts(), size = (PITCH * 1000) / faces[0]!.width, first = 16 + (o.xml ? 2 : 0), kids = pages.map((_, i) => `${first + i * 2} 0 R`).join(" ");
  put(`<< /Type /Catalog /Pages 2 0 R /Lang (de-DE) /Metadata 15 0 R /OutputIntents [13 0 R] /ViewerPreferences << /PrintScaling /None /DisplayDocTitle true >>${o.xml ? " /AF [16 0 R] /Names << /EmbeddedFiles << /Names [(factur-x.xml) 16 0 R] >> >> /PageMode /UseAttachments" : ""} >>`);
  put(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  put(`<< /Title ${literal(title)} /Producer (Nexora One) /CreationDate (${date}) /ModDate (${date}) >>`);
  for (const [i, f] of faces.entries()) {
    const name = ["NEXORA+DejaVuSansMono", "NEXORB+DejaVuSansMono-Bold", "NEXORC+CourierPrime-Bold"][i]!;
    put(`<< /Type /Font /Subtype /TrueType /BaseFont /${name} /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /Widths [${Array.from({ length: 224 }, () => f.width.toFixed(3)).join(" ")}] /FontDescriptor ${5 + i * 3} 0 R >>`);
    put(`<< /Type /FontDescriptor /FontName /${name} /Flags 33 /FontBBox [${f.box.join(" ")}] /ItalicAngle 0 /Ascent ${f.ascent} /Descent ${f.descent} /CapHeight 729 /StemV ${i ? 150 : 90} /FontFile2 ${6 + i * 3} 0 R >>`);
    stream(`/Length1 ${f.data.length}`, f.data);
  }
  put("<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /Info (sRGB IEC61966-2.1) /DestOutputProfile 14 0 R >>");
  stream("/N 3", asset("srgb.icc"));
  stream("/Type /Metadata /Subtype /XML", Buffer.from(`<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escape(title)}</rdf:li></rdf:Alt></dc:title></rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><xmp:CreateDate>${now}Z</xmp:CreateDate><xmp:ModifyDate>${now}Z</xmp:ModifyDate><pdf:Producer>Nexora One</pdf:Producer></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
${o.xml ? facturX("EN 16931") : ""}
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`, "utf8"), false);
  if (o.xml) {
    put("<< /Type /Filespec /F (factur-x.xml) /UF (factur-x.xml) /Desc (E-Rechnung nach EN 16931) /AFRelationship /Alternative /EF << /F 17 0 R /UF 17 0 R >> >>");
    stream(`/Type /EmbeddedFile /Subtype /text#2Fxml /Params << /Size ${o.xml.length} /ModDate (${date}) >>`, o.xml);
  }
  for (const [i, page] of pages.entries()) {
    let bold = false;
    const rows = page.map(parse), text = rows.map((line) => { if (line.big) return "T*"; const font = line.bold === bold ? "" : `/F${line.bold ? 2 : 1} ${size.toFixed(4)} Tf `; bold = line.bold; return `${font}${line.wide ? `200 Tz ${literal(line.text)} Tj 100 Tz` : `${literal(line.text)} Tj`} T*`; }).join("\n");
    const { rows: lines, small, bars, marks } = drawing(page, startsLetter(o.letter, i));
    const under = (y: number) => n(HEIGHT - y), notes = lines.filter((r) => r.big).map((r) => `BT /F3 ${(size * BIGGER).toFixed(4)} Tf ${n(r.x)} ${under(r.y)} Td ${literal(r.text)} Tj ET\n`).join("") + small.map((c) => `BT /F1 ${(size * 0.6).toFixed(4)} Tf ${n(c.x)} ${under(c.y)} Td ${literal(c.text)} Tj ET\n`).join("");
    const boxes = bars.map((b) => `${n(b.x)} ${under(b.y + b.height)} ${n(b.width)} ${n(b.height)} re`), folds = marks.map((m) => `${n(m.x)} ${under(m.y)} m ${n(m.x + m.width)} ${under(m.y)} l S`);
    put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << /F1 4 0 R /F2 7 0 R /F3 10 0 R >> >> /Contents ${first + i * 2 + 1} 0 R >>`);
    stream("", Buffer.from(`BT\n/F1 ${size.toFixed(4)} Tf ${LEADING} TL ${n(LEFT)} ${n(TOP)} Td\n${text}\nET\n${notes}${boxes.length ? `0 g\n${boxes.join("\n")}\nf\n` : ""}${folds.length ? `0.4 w\n${folds.join("\n")}\n` : ""}`, "latin1"), false);
  }
  let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; }), xref = out.length, id = createHash("md5").update(out, "latin1").digest("hex");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 3 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  // Ein Zeichen je Byte, deshalb stimmen auch die Längen und Sprungmarken oben
  return Uint8Array.from(Buffer.from(out, "latin1"));
}
