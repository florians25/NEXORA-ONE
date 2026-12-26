import { Worker } from "node:worker_threads";
import type { Extracted } from "./extract-worker.ts";

export type ExtractedText = Extracted;

const TIME_LIMIT = 20_000, MAX_INPUT = 30 * 1024 * 1024;
const FAILED: Extracted = { state: "failed", text: "", truncated: false };

/** Dateitypen, aus denen sich Text lesen lässt. Bilder und Scans brauchen Texterkennung; die gibt es nur für den Belegeingang (ocr.ts). */
export const readable = (mime: string) => /^(application\/(pdf|xml|json)|text\/.+)$/.test(mime) || mime.includes("wordprocessingml");

/**
 * Liest Text aus fremden Dateien in einem eigenen Thread mit Speicher- und Zeitgrenze: eine bösartige Datei kann den Dienst nicht aufhalten.
 * Der Thread bleibt für weitere Dateien bestehen, weil sein Start den größten Teil der Zeit kostet; nach Fehler oder Zeitüberschreitung beginnt ein neuer.
 * Dateien nacheinander übergeben und am Ende `close` aufrufen.
 */
export class Extractor {
  private worker: Worker | undefined;
  private answer: (result: Extracted) => void = () => undefined;

  private start() {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { nexoraExtract: true }, env: {}, stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    // Ein abgelöster Thread darf keine Antwort mehr geben
    const answer = (r: Extracted) => { if (this.worker === worker) this.answer(r); };
    worker.on("message", answer).on("error", () => answer(FAILED)).on("exit", () => answer(FAILED));
    return worker;
  }
  read(content: Buffer, mime: string, fileName: string, timeLimit = TIME_LIMIT): Promise<Extracted> {
    if (!readable(mime)) return Promise.resolve({ state: "unsupported", text: "", truncated: false });
    if (content.length > MAX_INPUT) return Promise.resolve(FAILED);
    const worker = this.worker ??= this.start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(FAILED), timeLimit);
      this.answer = (result) => {
        clearTimeout(timer);
        this.answer = () => undefined;
        if (result.state === "failed") { this.worker = undefined; void worker.terminate(); }
        resolve(result);
      };
      worker.postMessage({ content, mime, fileName });
    });
  }
  async close() { await this.worker?.terminate(); this.worker = undefined; }
}

export async function extractText(content: Buffer, mime: string, fileName: string, timeLimit?: number): Promise<Extracted> {
  const extractor = new Extractor();
  try { return await extractor.read(content, mime, fileName, timeLimit); } finally { await extractor.close(); }
}
