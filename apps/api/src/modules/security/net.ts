import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Config } from "../../config.ts";
import { isPrivateAddress } from "../../outbound.ts";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT = 10_000;

/** Adresse eines Anbieters: https, ohne Zugangsdaten, kein anderer Port, keine Adresse im eigenen Netz. */
export function providerUrlAllowed(value: string | URL, config: Pick<Config, "ssoPrivateHosts">): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password) return false;
  if (config.ssoPrivateHosts) return ["https:", "http:"].includes(url.protocol);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return url.protocol === "https:" && url.port === "" && !(net.isIP(host) && isPrivateAddress(host)) && (net.isIP(host) > 0 || host.includes(".")) && !/\.(local|internal|localhost)$/i.test(host);
}

/**
 * fetch-Ersatz für Adressen, die ein Mandant eingetragen hat. Geprüft wird die Adresse, zu der wirklich verbunden wird:
 * ein Name, der erst beim zweiten Nachschlagen ins eigene Netz zeigt, hilft nicht. Weiterleitungen folgt er nie.
 */
export function guardedFetch(config: Pick<Config, "ssoPrivateHosts">) {
  return async (target: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal | undefined }): Promise<Response> => {
    const url = new URL(target);
    if (!providerUrlAllowed(url, config)) throw new Error("Adresse gesperrt");
    const body = init.body === undefined || init.body === null ? undefined : init.body instanceof Uint8Array ? init.body : String(init.body);
    return new Promise<Response>((resolve, reject) => {
      const guarded: net.LookupFunction = (hostname, options, callback) => {
        lookup(hostname, { ...options, all: true }, (error, addresses) => {
          if (error) { callback(error, "", 4); return; }
          if (!config.ssoPrivateHosts && addresses.some((a) => isPrivateAddress(a.address))) { callback(new Error("Adresse gesperrt"), "", 4); return; }
          if (options.all) (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
          else callback(null, addresses[0]!.address, addresses[0]!.family);
        });
      };
      const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(init.signal ? [init.signal] : [])]);
      const request = (url.protocol === "https:" ? https : http).request(url, { method: init.method ?? "GET", headers: init.headers ?? {}, lookup: guarded, signal, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) res.destroy(new Error("Antwort zu groß")); else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
          const status = res.statusCode ?? 500;
          resolve(new Response([204, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers }));
        });
      });
      request.on("error", reject);
      request.end(body);
    });
  };
}
