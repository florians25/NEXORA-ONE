import { lookup, Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls, { type TLSSocket } from "node:tls";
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

/** Prüft die Schreibweise einer Adresse; das Netz dahinter prüft erst der Aufruf. `plain` erlaubt http auch nach außen (nur für die Überwachung, die nichts Vertrauliches sendet). */
export function parseOutboundUrl(text: string, config: Hosts, plain = false): URL | null {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return null; }
  if (url.username || url.password || url.hash) return null;
  if (trusted(url, config)) return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!(url.protocol === "https:" || (plain && url.protocol === "http:")) || (net.isIP(host) && isPrivateAddress(host)) || !(host.includes(".") || net.isIP(host))) return null;
  return url;
}
export interface OutboundRequest { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number }
export interface OutboundResponse { status: number; headers: Record<string, string>; body: string; /** Antwort im Rohzustand, für Dateien */ bytes: Buffer }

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
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v ?? ""])), body: bytes.toString("utf8"), bytes });
      });
    });
    // Gesamtzeit, nicht nur Leerlauf: ein tröpfelnder Server hält sonst den Dienst auf
    const timer = setTimeout(() => fail("Zeitüberschreitung"), timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => fail(`Verbindung fehlgeschlagen (${e.code ?? "unbekannt"})`));
    req.end(request.body);
  });
}

// ── Überwachung: nur erreichbar oder nicht. Dieselben Netzregeln, aber http, geprüfte Weiterleitungen und offene Verbindungen (TCP) sind erlaubt ──
export type ProbeFailure = "blocked" | "dns" | "refused" | "connect" | "timeout" | "redirects" | "cert_expired" | "cert_name" | "cert_untrusted" | "greeting";
export class ProbeError extends Error {
  code: ProbeFailure; detail: string;
  constructor(code: ProbeFailure, detail = "") { super(code); this.code = code; this.detail = detail; }
}
const REDIRECTS = [301, 302, 303, 307, 308], MAX_REDIRECTS = 3;
const bare = (host: string) => host.replace(/^\[|\]$/g, "");
function failure(e: NodeJS.ErrnoException): ProbeError {
  const code = e.code ?? "";
  if (code === "CERT_HAS_EXPIRED") return new ProbeError("cert_expired");
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return new ProbeError("cert_name");
  if (/CERT|SIGNATURE|ISSUER/.test(code)) return new ProbeError("cert_untrusted", code);
  return code === "ECONNREFUSED" ? new ProbeError("refused") : code === "ETIMEDOUT" ? new ProbeError("timeout") : new ProbeError("connect", code);
}
/** Löst auf und prüft jede Adresse; verbunden wird genau die geprüfte. */
async function checkedAddress(host: string, exempt: boolean) {
  const addresses = await lookup(host, { all: true }).catch(() => { throw new ProbeError("dns"); });
  if (!addresses.length) throw new ProbeError("dns");
  if (!exempt && addresses.some((a) => isPrivateAddress(a.address))) throw new ProbeError("blocked");
  return addresses[0]!;
}
/** Eine Frist für alles zusammen, auch Namensauflösung und Weiterleitungen */
async function within<T>(timeoutMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(stop.signal), new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new ProbeError("timeout")); }, timeoutMs); })]);
  } finally { clearTimeout(timer); stop.abort(); }
}
const portable = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65_535;
/** `name:port` oder `[IPv6]:port`; wie bei Webadressen nur öffentliche Ziele oder Ausnahmen des Betreibers. */
export function parseTcpTarget(text: string, config: Hosts): { host: string; port: number; exempt: boolean } | null {
  const found = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+):(\d{1,5})$/i.exec(text.trim());
  if (!found) return null;
  const host = bare(found[1]!), port = Number(found[2]);
  if (!portable(port)) return null;
  const exempt = config.outboundPrivateHosts?.has(`${host}:${port}`) ?? false;
  return exempt || (net.isIP(host) ? !isPrivateAddress(host) : host.includes(".")) ? { host, port, exempt } : null;
}
export const probeTcp = (config: Hosts, target: string, timeoutMs: number): Promise<void> => within(timeoutMs, async (signal) => {
  const t = parseTcpTarget(target, config);
  if (!t) throw new ProbeError("blocked");
  const address = await checkedAddress(t.host, t.exempt);
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) return;
    const socket = net.connect({ host: address.address, port: t.port, family: address.family }, () => { socket.destroy(); resolve(); });
    signal.addEventListener("abort", () => { socket.destroy(); });
    socket.on("error", (e) => { reject(failure(e)); });
  });
});

const ENCRYPTED_MAIL = [465, 993, 995];
/** Verschlüsselte Verbindung mit geprüftem Zertifikat; liefert dessen Ablauf. Mit `greets` wartet sie auf die Begrüßung eines Mailservers (SMTP, IMAP oder POP3) und meldet sich wieder ab. */
function connected(config: Hosts, target: string, timeoutMs: number, secure: (port: number) => boolean, greets: boolean): Promise<Date | null> {
  return within(timeoutMs, async (signal) => {
    const t = parseTcpTarget(target, config);
    if (!t) throw new ProbeError("blocked");
    const address = await checkedAddress(t.host, t.exempt);
    return new Promise<Date | null>((resolve, reject) => {
      if (signal.aborted) return;
      let until: Date | null = null, text = "";
      const ready = () => {
        if (encrypted) { const at = new Date((socket as TLSSocket).getPeerCertificate().valid_to); if (!Number.isNaN(at.getTime())) until = at; }
        if (!greets) { socket.destroy(); resolve(until); }
      };
      const encrypted = secure(t.port), to = { host: address.address, port: t.port, family: address.family };
      const socket: net.Socket = encrypted ? tls.connect({ ...to, ...(net.isIP(t.host) ? {} : { servername: t.host }), checkServerIdentity: (_name, cert) => tls.checkServerIdentity(t.host, cert) }, ready) : net.connect(to, ready);
      signal.addEventListener("abort", () => { socket.destroy(); });
      socket.on("error", (e) => { reject(failure(e)); });
      socket.on("close", () => { reject(new ProbeError(greets ? "greeting" : "connect")); });
      if (greets) socket.on("data", (chunk: Buffer) => {
        text += chunk.toString("latin1");
        if (!/\r?\n/.test(text) && text.length < 1000) return;
        const command = /^220[ -]/.test(text) ? "QUIT" : /^\* (OK|PREAUTH)\b/i.test(text) ? "a LOGOUT" : /^\+OK\b/i.test(text) ? "QUIT" : null;
        if (command) { socket.end(`${command}\r\n`); resolve(until); } else { socket.destroy(); reject(new ProbeError("greeting", text.replace(/[^ -~]/g, " ").trim().slice(0, 80))); }
      });
    });
  });
}
export const probeTls = (config: Hosts, target: string, timeoutMs: number) => connected(config, target, timeoutMs, () => true, false);
export const probeMail = (config: Hosts, target: string, timeoutMs: number) => connected(config, target, timeoutMs, (port) => ENCRYPTED_MAIL.includes(port), true);

export const DNS_RECORDS = ["A", "AAAA", "CNAME", "MX", "NS", "TXT"] as const;
export type DnsRecord = (typeof DNS_RECORDS)[number];
/** Öffentlicher Name ohne Adresse und Port */
export const isDnsName = (text: string) => text.length <= 253 && /^(?=.*[a-z])([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/i.test(text);
/** Einträge eines Namens in Textform; ohne Eintrag schlägt die Prüfung fehl. Verbunden wird dabei nichts. */
export const probeDns = (name: string, record: DnsRecord, timeoutMs: number, servers?: string[]): Promise<string[]> => within(timeoutMs, async (signal) => {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
  if (servers) resolver.setServers(servers);
  signal.addEventListener("abort", () => { resolver.cancel(); });
  try {
    if (record === "MX") return (await resolver.resolveMx(name)).sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
    if (record === "TXT") return (await resolver.resolveTxt(name)).map((parts) => parts.join(""));
    return record === "A" ? await resolver.resolve4(name) : record === "AAAA" ? await resolver.resolve6(name) : record === "NS" ? await resolver.resolveNs(name) : await resolver.resolveCname(name);
  } catch { throw new ProbeError("dns"); }
});

export interface HttpProbe { method: "GET" | "HEAD"; timeoutMs: number; /** höchstens so viel Text lesen; 0 = nur Kopfzeilen */ readBytes: number; /** Diese Antwort ist gemeint, auch wenn sie weiterleitet */ expects: (status: number) => boolean }
export interface HttpProbeResult { status: number; text: string; certExpiresAt: Date | null }
/** Ruft eine Webadresse ab. Das Zertifikat wird immer geprüft; gemeldet wird der früheste Ablauf auf dem Weg. */
export const probeHttp = (config: Hosts, address: string, probe: HttpProbe): Promise<HttpProbeResult> => within(probe.timeoutMs, async (signal) => {
  let next = address, certExpiresAt: Date | null = null;
  for (let hop = 0; ; hop++) {
    const url = parseOutboundUrl(next, config, true);
    if (!url) throw new ProbeError("blocked");
    const host = bare(url.hostname), target = await checkedAddress(host, trusted(url, config));
    const res = await new Promise<{ status: number; location: string; text: string }>((resolve, reject) => {
      if (signal.aborted) return;
      const secure = url.protocol === "https:";
      const req = (secure ? https : http).request({
        host: target.address, family: target.family, port: portOf(url), path: `${url.pathname}${url.search}`, method: probe.method, agent: false, ...(net.isIP(host) ? {} : { servername: host }),
        headers: { host: url.host, "user-agent": "NexoraOne", accept: "*/*", "accept-encoding": "identity" },
      }, (answer) => {
        if (secure) {
          const until = new Date((answer.socket as TLSSocket).getPeerCertificate().valid_to);
          if (!Number.isNaN(until.getTime()) && (!certExpiresAt || until < certExpiresAt)) certExpiresAt = until;
        }
        const status = answer.statusCode ?? 0, location = answer.headers.location ?? "", chunks: Buffer[] = [];
        let size = 0;
        const done = () => { resolve({ status, location, text: Buffer.concat(chunks).toString("utf8") }); req.destroy(); };
        if (!probe.readBytes || (location && REDIRECTS.includes(status) && !probe.expects(status))) { done(); return; }
        answer.on("data", (chunk: Buffer) => { chunks.push(chunk.subarray(0, probe.readBytes - size)); size += chunk.length; if (size >= probe.readBytes) done(); });
        answer.on("end", done);
        answer.on("error", (e) => { reject(failure(e)); });
      });
      signal.addEventListener("abort", () => { req.destroy(); });
      req.on("error", (e) => { reject(failure(e)); });
      req.end();
    });
    if (!res.location || !REDIRECTS.includes(res.status) || probe.expects(res.status)) return { status: res.status, text: res.text, certExpiresAt };
    if (hop === MAX_REDIRECTS) throw new ProbeError("redirects");
    try { next = new URL(res.location, url).href; } catch { throw new ProbeError("redirects"); }
  }
});
