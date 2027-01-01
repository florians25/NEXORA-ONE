import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import helmet from "@fastify/helmet";
import staticFiles from "@fastify/static";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { AppError, errorBody, pickLang, toAppError } from "../errors.ts";
import { helmetOptions } from "../security-headers.ts";

export interface GatewayConfig {
  /** Schnittstelle der Anwendung für diesen Dienst, nur im internen Netz erreichbar */
  apiUrl: URL;
  /** Was dieser Dienst weiterreicht: Freigaben aus routes.ts des Portals oder der Kasse */
  allowed: (method: string, url: string) => boolean;
  /** Seiten, die er ausliefert */
  dist: string;
  /** Hier hinterlegt ./nexora Ankündigung, Stand und Seite einer Wartung */
  maintenanceDir?: string | undefined;
  isSecure: boolean;
  logLevel: string;
}

/** Nur diese Kopfzeilen gehen an die Anwendung. Authorization fehlt mit Absicht: Zugänge der App gelten hier nicht. */
const FORWARDED = ["accept", "accept-language", "content-type", "content-length", "cookie", "if-match", "if-none-match", "origin", "range", "sec-fetch-site", "traceparent", "user-agent", "x-csrf-token"];
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const TIMEOUT_MS = 120_000;
/** Wie in infra/wartung.caddy: Die Wartungsseite bringt Stil und Skript selbst mit */
const MAINTENANCE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";

/**
 * Kundenportal oder Kasse als eigener Dienst: liefert die Seiten aus und reicht freigegebene API-Aufrufe weiter.
 * Er kennt weder Datenbank noch Schlüssel. Wer ihn übernimmt, kann nicht mehr als ein Browser auf dieser Seite.
 */
export async function buildGateway(config: GatewayConfig) {
  const client = config.apiUrl.protocol === "https:" ? https : http;
  const agent = new client.Agent({ keepAlive: true, maxSockets: 200 });
  const app = Fastify({
    logger: { level: config.logLevel, serializers: { req: (req) => ({ method: req.method, path: req.url?.split("?")[0], ip: req.ip }) } },
  });
  app.setErrorHandler((raw, req, reply) => {
    const error = toAppError(raw);
    if (error !== raw && error.status >= 500) req.log.error({ err: raw }, "unerwarteter Fehler");
    return reply.code(error.status).send(errorBody(error, pickLang(req.headers["accept-language"])));
  });
  // Inhalte laufen ungelesen durch; Größe und Aufbau prüft die Anwendung
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", (_req, payload, done) => { done(null, payload); });
  app.addHook("onClose", () => { agent.destroy(); });

  /** Hinter diesem Dienst: steht die Anwendung? Fragt nur, wenn jemand die Seite neu öffnet oder auf das Ende einer Wartung wartet. */
  const isUp = () => new Promise<boolean>((done) => {
    client.get(new URL("/readyz", config.apiUrl), { agent, timeout: 3000 }, (res) => { res.resume(); done(res.statusCode === 200); })
      .on("timeout", function (this: http.ClientRequest) { this.destroy(new Error("Zeitüberschreitung")); }).on("error", () => { done(false); });
  });
  const isMaintained = () => !!config.maintenanceDir && existsSync(join(config.maintenanceDir, "aktiv"));
  const outage = () => new AppError(503, isMaintained() ? "MAINTENANCE" : "UNAVAILABLE");

  function forward(req: FastifyRequest, reply: FastifyReply) {
    if (!config.allowed(req.method, req.raw.url!)) throw new AppError(404, "NOT_FOUND");
    const headers: http.OutgoingHttpHeaders = { host: config.apiUrl.host };
    for (const name of FORWARDED) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    const before = req.headers["x-forwarded-for"];
    headers["x-forwarded-for"] = [before, req.raw.socket.remoteAddress].flat().filter(Boolean).join(", ");
    reply.hijack();
    const out = reply.raw;
    const up = client.request({ agent, protocol: config.apiUrl.protocol, hostname: config.apiUrl.hostname, port: config.apiUrl.port, method: req.method, path: req.raw.url!, headers, timeout: TIMEOUT_MS }, (res) => {
      out.writeHead(res.statusCode!, Object.fromEntries(Object.entries(res.headers).filter(([name]) => !HOP_BY_HOP.has(name))));
      res.pipe(out);
      res.on("error", () => out.destroy());
    });
    up.on("timeout", () => up.destroy(new Error("Zeitüberschreitung")));
    up.on("error", (err) => {
      if (out.headersSent || out.destroyed) { out.destroy(); return; }
      req.log.warn({ reason: err.message }, "Anwendung nicht erreichbar");
      out.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "retry-after": "30" });
      out.end(JSON.stringify(errorBody(outage(), pickLang(req.headers["accept-language"]))));
    });
    out.on("close", () => { if (!out.writableFinished) up.destroy(); });
    req.raw.pipe(up);
    return reply;
  }
  app.all("/api/*", { logLevel: "warn" }, forward);
  app.all("/odata/*", { logLevel: "warn" }, forward);

  await app.register(async (pages) => {
    await pages.register(helmet, helmetOptions(config.isSecure));
    await pages.register(staticFiles, { root: config.dist, serve: false, cacheControl: false, preCompressed: true });
    pages.get("/healthz", { logLevel: "warn" }, async (_req, reply) => { reply.header("cache-control", "no-store"); return { status: "ok" }; });
    pages.get("/readyz", { logLevel: "warn" }, async (_req, reply) => {
      if (isMaintained() || !(await isUp())) throw outage();
      reply.header("cache-control", "no-store");
      return { status: "ok" };
    });
    if (config.maintenanceDir) pages.get("/wartung/status.json", { logLevel: "warn" }, (_req, reply) => reply.header("cache-control", "no-store").sendFile("status.json", config.maintenanceDir!));
    // Adressen aus der Zeit, als das Portal unter /portal/ lag. Was hinter # steht, nimmt der Browser mit.
    pages.get("/portal", (_req, reply) => reply.redirect("/", 308));
    pages.get("/portal/status", (_req, reply) => reply.redirect("/status", 308));
    pages.get("/portal/*", (_req, reply) => reply.redirect("/", 308));
    // Feste Adresse der öffentlichen Statusseite; ohne Schrägstrich am Ende, weil die Seite ihre Dateien daneben sucht
    pages.get("/status/", (_req, reply) => reply.redirect("/status", 308));
    pages.get("/*", { logLevel: "warn" }, async (req, reply) => {
      const asked = (req.params as { "*": string })["*"], file = !asked || asked === "status" ? "index.html" : asked;
      if (file === "index.html" && config.maintenanceDir && (isMaintained() || !(await isUp()))) {
        const page = await readFile(join(config.maintenanceDir, "index.html"), "utf8");
        return reply.code(503).headers({ "cache-control": "no-store", "retry-after": "30", "content-security-policy": MAINTENANCE_CSP }).type("text/html; charset=utf-8").send(page);
      }
      return reply.header("cache-control", file.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache").sendFile(file);
    });
    pages.setNotFoundHandler(() => { throw new AppError(404, "NOT_FOUND"); });
  });
  return app;
}
