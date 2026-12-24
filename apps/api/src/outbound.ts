import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Config } from "./config.ts";

// Aufrufe an Adressen, die Mandanten selbst eintragen. Schutz gegen Zugriffe auf das eigene Netz (SSRF):
// nur https, nur öffentliche Adressen, die geprüfte Adresse wird auch verbunden, keine Weiterleitungen, Grenzen für Zeit und Größe.
const PRIVATE = new net.BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const)
  PRIVATE.addSubnet(address, bits, "ipv4");
// Auch Übergangsadressen, hinter denen eine IPv4-Adresse steckt
for (const [address, bits] of [["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2001::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(address, bits, "ipv6");
export const isPrivateAddress = (address: string) => {
  const mapped = /^::ffff:([\d.]+)$/i.exec(address)?.[1];
  return mapped ? PRIVATE.check(mapped, "ipv4") : PRIVATE.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
};

export class OutboundError extends Error {
  /** Erneuter Versuch sinnlos */
  permanent: boolean;
  constructor(message: string, permanent = false) { super(message); this.permanent = permanent; }
}
type Hosts = Pick<Config, "outboundPrivateHosts">;
const portOf = (url: URL) => Number(url.port || (url.protocol === "https:" ? 443 : 80));
const trusted = (url: URL, config: Hosts) => config.outboundPrivateHosts?.has(`${url.hostname.replace(/^\[|\]$/g, "")}:${portOf(url)}`) ?? false;

/** Prüft die Schreibweise einer Adresse; das Netz dahinter prüft erst der Aufruf. */
export function parseOutboundUrl(text: string, config: Hosts): URL | null {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return null; }
  if (url.username || url.password || url.hash) return null;
  if (trusted(url, config)) return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || (net.isIP(host) && isPrivateAddress(host)) || !(host.includes(".") || net.isIP(host))) return null;
  return url;
}
export interface OutboundRequest { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number }
export interface OutboundResponse { status: number; headers: Record<string, string>; body: string }

export async function outbound(config: Hosts, address: string | URL, request: OutboundRequest = {}): Promise<OutboundResponse> {
  const url = parseOutboundUrl(String(address), config);
  if (!url) throw new OutboundError("Adresse ist nicht erlaubt", true);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true }).catch(() => { throw new OutboundError("Name konnte nicht aufgelöst werden"); });
  if (!addresses.length || (!trusted(url, config) && addresses.some((a) => isPrivateAddress(a.address)))) throw new OutboundError("Adresse liegt in einem gesperrten Netz", true);
  const target = addresses[0]!, max = request.maxBytes ?? 64 * 1024, timeoutMs = request.timeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    const fail = (message: string, permanent = false) => { clearTimeout(timer); req.destroy(); reject(new OutboundError(message, permanent)); };
    const req = (url.protocol === "https:" ? https : http).request({
      host: target.address, family: target.family, port: portOf(url), path: `${url.pathname}${url.search}`, method: request.method ?? "POST", agent: false,
      ...(net.isIP(host) ? {} : { servername: host }),
      headers: { ...request.headers, host: url.host, "user-agent": "NexoraOne", ...(request.body === undefined ? {} : { "content-length": String(Buffer.byteLength(request.body)) }) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => { size += chunk.length; if (size > max) fail("Antwort ist zu groß", true); else chunks.push(chunk); });
      res.on("error", () => fail("Verbindung abgebrochen"));
      res.on("end", () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v ?? ""])), body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    // Gesamtzeit, nicht nur Leerlauf: ein tröpfelnder Server hält sonst den Dienst auf
    const timer = setTimeout(() => fail("Zeitüberschreitung"), timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => fail(`Verbindung fehlgeschlagen (${e.code ?? "unbekannt"})`));
    req.end(request.body);
  });
}
