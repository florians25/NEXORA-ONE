import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

// Vorgangskennung nach W3C Trace Context. Sie verbindet Anfrage, Hintergrundaufgabe und ausgehenden Webhook im Log; ein Export an ein Tracing-System findet nicht statt.

export interface Trace {
  /** bleibt über den ganzen Vorgang gleich */
  traceId: string;
  /** ein Schritt darin: eine Anfrage oder eine Aufgabe */
  spanId: string;
  sampled: boolean;
  /** Datenbankabfragen in diesem Schritt */
  queries: number;
  queryMs: number;
}
const context = new AsyncLocalStorage<Trace>();
const HEADER = /^(?!ff)[0-9a-f]{2}-(?!0{32})([0-9a-f]{32})-(?!0{16})[0-9a-f]{16}-([0-9a-f]{2})(-.*)?$/;

/** Neuer Schritt: im übernommenen Vorgang, sonst in einem neuen. Ungültige Angaben werden verworfen, nie protokolliert. */
export function startTrace(parent?: string | string[] | null): Trace {
  const match = typeof parent === "string" && parent.length <= 256 ? HEADER.exec(parent) : null;
  // Version 00 kennt keine weiteren Felder
  const valid = match && !(match[3] && parent!.slice(0, 2) === "00") ? match : null;
  return { traceId: valid?.[1] ?? randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"), sampled: valid ? (Number.parseInt(valid[2]!, 16) & 1) === 1 : false, queries: 0, queryMs: 0 };
}
export const traceparent = (t: Trace) => `00-${t.traceId}-${t.spanId}-${t.sampled ? "01" : "00"}`;
export const currentTrace = () => context.getStore();
export const runInTrace = <T>(t: Trace, fn: () => T): T => context.run(t, fn);
/** Felder für Logeinträge */
export const traceFields = (t = currentTrace()) => (t ? { traceId: t.traceId, spanId: t.spanId } : {});
