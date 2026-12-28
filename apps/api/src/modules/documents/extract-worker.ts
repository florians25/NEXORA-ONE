import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { decodeXml, parseXml, type XmlNode } from "@nexora/domain";

// Läuft als eigener Prozess mit Speicher- und Zeitgrenze (extract.ts). Kein Netz, keine Datenbank.

export const MAX_TEXT = 300_000; // darunter bleibt ein tsvector sicher unter seiner Grenze von 1 MB
const MAX_PART = 20 * 1024 * 1024, MAX_ENTRIES = 5000, MAX_PAGES = 300;

/** Liest eine Datei aus einem ZIP über das Inhaltsverzeichnis; Größenangaben des Archivs gelten nie als Zusage. */
export function readZipEntry(zip: Buffer, wanted: string): Buffer | null {
  const from = Math.max(0, zip.length - 65_557), end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < from || end + 22 > zip.length) throw new Error("ZIP");
  const count = Math.min(zip.readUInt16LE(end + 10), MAX_ENTRIES);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new Error("ZIP");
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength), local = zip.readUInt32LE(at + 42);
    if (name === wanted) {
      if (flags & 1 || local + 30 > zip.length) throw new Error("ZIP");
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), data = zip.subarray(start, start + size);
      if (method === 0) return data.length > MAX_PART ? null : Buffer.from(data);
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART });
      throw new Error("ZIP");
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}

/** Text aus einem XML-Baum; Absätze und Tabulatoren von Word bleiben als Zwischenraum erhalten. */
function collect(root: XmlNode, only?: string): string {
  const out: string[] = [];
  let length = 0;
  const walk = (node: XmlNode) => {
    if (length > MAX_TEXT) return;
    if (node.text && (!only || node.name === only)) { out.push(node.text); length += node.text.length; }
    for (const child of node.children) walk(child);
    if (!only || node.name === "p" || node.name === "tab" || node.name === "br") { out.push(only && node.name === "p" ? "\n" : " "); length++; }
  };
  walk(root);
  return out.join("");
}

export type Extracted = { state: "done" | "empty" | "unsupported" | "failed"; text: string; truncated: boolean };
export async function extract(content: Buffer, mime: string, fileName: string): Promise<Extracted> {
  let text: string, truncated = false;
  if (mime === "application/pdf") {
    const { getDocumentProxy } = await import("unpdf");
    // Keine Schriften laden, nichts nachladen
    const pdf = await getDocumentProxy(new Uint8Array(content), { disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
    const parts: string[] = [];
    let length = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      if (n > MAX_PAGES || length > MAX_TEXT) { truncated = true; break; }
      const page = (await (await pdf.getPage(n)).getTextContent()).items.map((x) => ("str" in x ? x.str + (x.hasEOL ? "\n" : " ") : "")).join("");
      parts.push(page);
      length += page.length;
    }
    text = parts.join("\n");
  } else if (mime.includes("wordprocessingml") || /\.docx$/i.test(fileName)) {
    const part = readZipEntry(content, "word/document.xml");
    if (!part) return { state: "failed", text: "", truncated: false };
    text = collect(parseXml(decodeXml(part)), "t");
  } else if (mime === "application/xml") text = collect(parseXml(decodeXml(content)));
  else if (/^text\/|^application\/json$/.test(mime)) {
    const encoding = content[0] === 0xff && content[1] === 0xfe ? "utf-16le" : content[0] === 0xfe && content[1] === 0xff ? "utf-16be" : "utf-8";
    truncated = content.length > MAX_TEXT * 4;
    const head = content.subarray(0, MAX_TEXT * 4);
    try { text = new TextDecoder(encoding, { fatal: !truncated }).decode(head); } catch { text = new TextDecoder("windows-1252").decode(head); }
  } else return { state: "unsupported", text: "", truncated: false };
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); truncated = true; }
  // Halbe Ersatzzeichen am Schnitt nimmt PostgreSQL nicht an
  text = text.toWellFormed();
  return { state: text ? "done" : "empty", text, truncated };
}

/** Größtes Bild der ersten Seiten als PNG: Scan-Programme legen jede Seite als ein Bild ab. */
export async function scannedPages(content: Buffer, limit: number): Promise<Uint8Array[]> {
  const { extractImages, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(content), { disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0, maxImageSize: 50_000_000 });
  const pages: Uint8Array[] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, limit); n++) {
    const best = (await extractImages(pdf, n, { format: "png" })).filter((x) => x.width >= 200 && x.height >= 200).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (best) pages.push(best.data);
  }
  return pages;
}

/** Texterkennung mit mitgelieferten Sprachdaten; nach der Zeitvorgabe bleibt es bei den gelesenen Seiten. */
async function recognize(images: Uint8Array[], budget: number): Promise<Extracted> {
  const { createWorker } = await import("tesseract.js");
  const langPath = join(dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/deu/package.json")), "4.0.0_best_int");
  const worker = await createWorker("deu", 1, { langPath, cacheMethod: "none", gzip: true, errorHandler: () => undefined });
  const parts: string[] = [], start = Date.now();
  for (const image of images) {
    if (parts.length && Date.now() - start > budget) break;
    parts.push((await worker.recognize(Buffer.from(image))).data.text);
  }
  const text = parts.join("\n").toWellFormed().trim();
  return { state: text ? "done" : "empty", text, truncated: parts.length < images.length };
}

export type ReaderTask = { kind: "text"; content: Buffer; mime: string; fileName: string } | { kind: "pages"; content: Buffer; limit: number } | { kind: "recognize"; images: Uint8Array[]; budget: number };
const perform = (t: ReaderTask) => t.kind === "text" ? extract(t.content, t.mime, t.fileName) : t.kind === "pages" ? scannedPages(t.content, t.limit) : recognize(t.images, t.budget);

if (process.argv[2] === "nexora-reader" && process.send) {
  const send = process.send.bind(process);
  // Ohne Antwort endet der Prozess; der Dienst wertet das als unlesbare Datei
  process.on("message", (task: ReaderTask) => { perform(task).then((r) => send(r), () => process.exit(1)); });
}
