import { Worker } from "node:worker_threads";
import type { Extracted } from "./extract-worker.ts";

const TIME_LIMIT = 20_000, MAX_INPUT = 30 * 1024 * 1024;
const FAILED: Extracted = { state: "failed", text: "", truncated: false };

/** Dateitypen, aus denen sich Text lesen lässt. Bilder und Scans bräuchten Texterkennung (OCR); die ist nicht enthalten. */
export const readable = (mime: string) => /^(application\/(pdf|xml|json)|text\/.+)$/.test(mime) || mime.includes("wordprocessingml");

/** Liest Text aus fremden Dateien. Eigener Thread mit Speicher- und Zeitgrenze: eine bösartige Datei kann den Dienst nicht aufhalten. */
export function extractText(content: Buffer, mime: string, fileName: string, timeLimit = TIME_LIMIT): Promise<Extracted> {
  if (!readable(mime)) return Promise.resolve({ state: "unsupported", text: "", truncated: false });
  if (content.length > MAX_INPUT) return Promise.resolve(FAILED);
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { nexoraExtract: true, content, mime, fileName }, env: {}, stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    const done = (result: Extracted) => { clearTimeout(timer); void worker.terminate(); resolve(result); };
    const timer = setTimeout(() => done(FAILED), timeLimit);
    worker.once("message", done).once("error", () => done(FAILED)).once("exit", () => done(FAILED));
  });
}
