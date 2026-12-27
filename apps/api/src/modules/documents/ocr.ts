import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { createWorker, type Worker as Recognizer } from "tesseract.js";
import { extractText, type ExtractedText } from "./extract.ts";

// Texterkennung für Fotos und gescannte PDF. Läuft auf dem eigenen Server mit mitgelieferten Sprachdaten; es geht nichts nach außen.

const TIME_LIMIT = 60_000, MAX_INPUT = 30 * 1024 * 1024, MAX_PIXELS = 50_000_000;
const DATA = join(dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/deu/package.json")), "4.0.0_best_int");
const FAILED: ExtractedText = { state: "failed", text: "", truncated: false };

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

/** Bilder der ersten Seiten eines PDF ohne Text, in einem abgeschotteten Thread */
function scannedPages(content: Buffer, limit: number): Promise<Buffer[]> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), { workerData: { nexoraExtract: true }, env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 } });
    const end = (pages: Uint8Array[]) => { clearTimeout(timer); void worker.terminate(); resolve(pages.map((x) => Buffer.from(x))); }, timer = setTimeout(() => end([]), 30_000);
    worker.on("message", (m: { pages?: Uint8Array[] }) => end(m.pages ?? [])).on("error", () => end([])).on("exit", () => end([]));
    worker.postMessage({ content, images: limit });
  });
}

async function recognize(images: Buffer[], budget: number): Promise<ExtractedText> {
  if (images.some((i) => { const n = imagePixels(i); return n === null || n > MAX_PIXELS; })) return FAILED;
  let worker: Recognizer | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const work = async () => {
    // Ohne eigene Fehlerbehandlung würfe die Bibliothek außerhalb jeder Aufrufkette
    worker = await createWorker("deu", 1, { langPath: DATA, cacheMethod: "none", gzip: true, errorHandler: () => undefined });
    const parts: string[] = [], start = Date.now();
    for (const image of images) {
      // Lange Scans: nach der Zeitvorgabe bleibt es bei den gelesenen Seiten
      if (parts.length && Date.now() - start > budget) break;
      parts.push((await worker.recognize(image)).data.text);
    }
    return { text: parts.join("\n").toWellFormed().trim(), truncated: parts.length < images.length };
  };
  const running = work();
  running.catch(() => undefined);
  try {
    const { text, truncated } = await Promise.race([running, new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("Zeitgrenze")), TIME_LIMIT); })]);
    return { state: text ? "done" : "empty", text, truncated };
  } catch { return FAILED; } finally { clearTimeout(timer); void running.catch(() => undefined).finally(() => worker?.terminate()); await worker?.terminate(); }
}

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
    const images = mime === "application/pdf" ? await scannedPages(content, pages) : [content];
    return images.length ? recognize(images, 20_000) : { state: "empty" as const, text: "", truncated: false };
  });
  queue = next.catch(() => undefined);
  return next;
}
