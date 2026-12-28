import { fork, type ChildProcess } from "node:child_process";
import type { Extracted, ReaderTask } from "./extract-worker.ts";

export type ExtractedText = Extracted;

const TIME_LIMIT = 20_000, MAX_INPUT = 30 * 1024 * 1024;
export const FAILED: Extracted = { state: "failed", text: "", truncated: false };

/** Dateitypen, aus denen sich Text lesen lässt. Bilder und Scans brauchen Texterkennung (ocr.ts). */
export const readable = (mime: string) => /^(application\/(pdf|xml|json)|text\/.+)$/.test(mime) || mime.includes("wordprocessingml");

/**
 * Eigener Prozess für fremde Dateien, mit Speicher- und Zeitgrenze und ohne Zugangsdaten in der Umgebung: weder eine bösartige Datei noch ein Absturz darin kann den Dienst aufhalten.
 * Bewusst kein Thread: V8 gibt WebAssembly-Code zwischen Threads eines Prozesses gelegentlich zu früh frei, und das riss den ganzen Dienst mit.
 * Aufgaben nacheinander übergeben und am Ende `close` aufrufen. Bei Fehler, Absturz oder Zeitüberschreitung ist die Antwort `undefined`; die nächste Aufgabe beginnt dann mit einem neuen Prozess.
 */
export class Reader {
  private child: ChildProcess | undefined;
  private answer: (result: unknown) => void = () => undefined;
  private readonly heapMb: number;
  constructor(heapMb: number) { this.heapMb = heapMb; }

  private start() {
    const child = fork(new URL("./extract-worker.ts", import.meta.url), ["nexora-reader"], { execArgv: [`--max-old-space-size=${this.heapMb}`], env: {}, stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced" });
    // Ein abgelöster Prozess darf keine Antwort mehr geben
    const answer = (r?: unknown) => { if (this.child === child) this.answer(r); };
    child.on("message", answer).on("error", () => answer()).on("exit", () => { answer(); if (this.child === child) this.child = undefined; });
    return child;
  }
  run<T>(task: ReaderTask, timeLimit: number): Promise<T | undefined> {
    const child = this.child ??= this.start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(undefined), timeLimit);
      this.answer = (result) => {
        clearTimeout(timer);
        this.answer = () => undefined;
        if (result === undefined) this.close();
        resolve(result as T | undefined);
      };
      child.send(task, (e) => { if (e && this.child === child) this.answer(undefined); });
    });
  }
  close() { this.child?.kill("SIGKILL"); this.child = undefined; }
}

/** Liest Text aus Dateien. Der Prozess bleibt für weitere Dateien bestehen, weil sein Start den größten Teil der Zeit kostet. */
export class Extractor {
  private readonly reader = new Reader(256);

  async read(content: Buffer, mime: string, fileName: string, timeLimit = TIME_LIMIT): Promise<Extracted> {
    if (!readable(mime)) return { state: "unsupported", text: "", truncated: false };
    if (content.length > MAX_INPUT) return FAILED;
    return await this.reader.run<Extracted>({ kind: "text", content, mime, fileName }, timeLimit) ?? FAILED;
  }
  close() { this.reader.close(); }
}

export async function extractText(content: Buffer, mime: string, fileName: string, timeLimit?: number): Promise<Extracted> {
  const extractor = new Extractor();
  try { return await extractor.read(content, mime, fileName, timeLimit); } finally { extractor.close(); }
}
