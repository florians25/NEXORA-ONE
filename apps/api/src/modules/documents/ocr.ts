import { FAILED, extractText, Reader, type ExtractedText } from "./extract.ts";

// Texterkennung für Fotos und gescannte PDF. Läuft auf dem eigenen Server mit mitgelieferten Sprachdaten; es geht nichts nach außen.

const TIME_LIMIT = 60_000, MAX_INPUT = 30 * 1024 * 1024, MAX_PIXELS = 50_000_000;

/** Bildgröße aus dem Dateikopf. Ein kleines Bild kann entpackt Gigabytes belegen, daher vor dem Lesen prüfen. */
export function imagePixels(b: Buffer): number | null {
  if (b.length < 30) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return b.readUInt32BE(16) * b.readUInt32BE(20);
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const kind = b.toString("latin1", 12, 16);
    if (kind === "VP8X") return (b.readUIntLE(24, 3) + 1) * (b.readUIntLE(27, 3) + 1);
    if (kind === "VP8L") { const v = b.readUInt32LE(21); return ((v & 0x3fff) + 1) * (((v >>> 14) & 0x3fff) + 1); }
    return kind === "VP8 " ? (b.readUInt16LE(26) & 0x3fff) * (b.readUInt16LE(28) & 0x3fff) : null;
  }
  if (b.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < b.length;) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return b.readUInt16BE(at + 5) * b.readUInt16BE(at + 7);
    if (marker === 0xda) return null;
    at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

/** Eine Aufgabe in einem eigenen Prozess, der danach endet und seinen Speicher freigibt */
async function once<T>(task: Parameters<Reader["run"]>[0], timeLimit: number): Promise<T | undefined> {
  const reader = new Reader(384);
  try { return await reader.run<T>(task, timeLimit); } finally { reader.close(); }
}
const tooLarge = (image: Uint8Array) => { const n = imagePixels(Buffer.from(image)); return n === null || n > MAX_PIXELS; };

// Texterkennung lastet einen Kern aus und belegt viel Speicher: immer nur eine zugleich
let queue: Promise<unknown> = Promise.resolve();
/** Text aus Foto oder PDF; Schrift im PDF geht der Erkennung vor. */
export async function readText(content: Buffer, mime: string, fileName: string, pages = 2): Promise<ExtractedText> {
  if (content.length > MAX_INPUT) return FAILED;
  if (mime === "application/pdf") {
    const direct = await extractText(content, mime, fileName);
    if (direct.state !== "empty") return direct;
  }
  const next = queue.then(async () => {
    const images = mime === "application/pdf" ? await once<Uint8Array[]>({ kind: "pages", content, limit: pages }, 30_000) ?? [] : [content];
    if (!images.length) return { state: "empty" as const, text: "", truncated: false };
    return images.some(tooLarge) ? FAILED : await once<ExtractedText>({ kind: "recognize", images, budget: 20_000 }, TIME_LIMIT) ?? FAILED;
  });
  queue = next.catch(() => undefined);
  return next;
}
