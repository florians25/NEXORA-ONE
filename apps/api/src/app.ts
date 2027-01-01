import { ODataService } from "./odata/service.ts";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import staticFiles from "@fastify/static";
import { webPages } from "./web-files.ts";
import swagger from "@fastify/swagger";
import Fastify from "fastify";
import { portalUrl, siteUrl, type Config } from "./config.ts";
import { helmetOptions } from "./security-headers.ts";
import type { Database } from "./db.ts";
import { AppError, errorBody, pickLang, toAppError } from "./errors.ts";
import { adminPlugin } from "./modules/admin.ts";
import { letterheadRoutes } from "./modules/letterhead.ts";
import { authPlugin } from "./modules/auth.ts";
import { cashPlugin } from "./modules/cash/index.ts";
import { catalogPlugin } from "./modules/catalog.ts";
import { cmdbPlugin } from "./modules/cmdb.ts";
import { contractsPlugin } from "./modules/contracts/index.ts";
import { controllingPlugin } from "./modules/controlling/index.ts";
import { cockpitPlugin } from "./modules/cockpit.ts";
import { communicationPlugin, storageOf } from "./modules/communication/index.ts";
import { Stores } from "./modules/communication/storage.ts";
import { financePlugin } from "./modules/finance/index.ts";
import { documentsPlugin } from "./modules/documents/index.ts";
import { documentFlowPlugin } from "./modules/document-flow.ts";
import { importPlugin } from "./modules/import.ts";
import { takeoverPlugin } from "./modules/takeover/index.ts";
import { inventoryPlugin } from "./modules/inventory/index.ts";
import { deskPlugin } from "./modules/desk/index.ts";
import { itsmPlugin } from "./modules/itsm/index.ts";
import { knowledgePlugin } from "./modules/knowledge.ts";
import { mobilePlugin } from "./modules/mobile/index.ts";
import { model } from "./modules/model.ts";
import { operationsPlugin } from "./modules/operations/index.ts";
import { orderFunctionsPlugin } from "./modules/order-functions.ts";
import { ordersPlugin } from "./modules/orders.ts";
import { portalPlugin } from "./modules/portal.ts";
import { labelsPlugin } from "./modules/labels.ts";
import { repairPlugin } from "./modules/repair/index.ts";
import { orderPhotosPlugin } from "./modules/order-photos.ts";
import { reportsPlugin } from "./modules/reports.ts";
import { timeSheetPlugin } from "./modules/time-sheet.ts";
import { signingPlugin } from "./modules/signing.ts";
import { projectsPlugin } from "./modules/projects/index.ts";
import { salesPlugin } from "./modules/sales/index.ts";
import { navigationPlugin } from "./modules/navigation.ts";
import { schedulingPlugin } from "./modules/scheduling.ts";
import { securityPlugin } from "./modules/security/index.ts";
import { serviceDeskPlugin } from "./modules/service-desk.ts";
import { homeTilesPlugin } from "./modules/home-tiles.ts";
import { viewsPlugin } from "./modules/views.ts";
import { supplyPlugin } from "./modules/supply/index.ts";
import { timePlugin } from "./modules/time.ts";
import { worktimePlugin } from "./modules/worktime.ts";
import { workflowPlugin } from "./modules/workflow/index.ts";
import { partnerMergePlugin } from "./modules/partners/merge.ts";
import { scanPlugin } from "./modules/scan.ts";
import { searchPlugin } from "./modules/search.ts";
import { workspacePlugin } from "./modules/workspace.ts";
import { errorPage, wantsPage } from "./error-page.ts";
import { observe, traceOptions } from "./observability.ts";
import { odataPlugin } from "./odata/plugin.ts";
import { buildInfo } from "./version.ts";

export async function buildApp(config: Config, db: Database) {
  const app = Fastify({
    trustProxy: config.trustProxy,
    ...traceOptions,
    bodyLimit: 1024 * 1024,
    logger: {
      level: config.logLevel,
      // Nur Methode, Pfad ohne Query und Status: keine Tokens, Suchbegriffe oder Cookies im Log
      serializers: { req: (req) => ({ method: req.method, path: req.url?.split("?")[0], ip: req.ip }) },
    },
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  observe(app, db, config);

  app.setErrorHandler((raw, req, reply) => {
    const error = toAppError(raw);
    // Ohne Absender hat der Browser schon aufgelegt, bevor die Anfrage begann: nichts ausgeführt, kein Fehler des Systems
    if (error.status >= 500 && (req.ip as string | undefined) === undefined) req.log.info("Verbindung vor Beginn getrennt");
    else if (error.status >= 500) req.log.error({ err: raw }, "unerwarteter Fehler");
    const lang = pickLang(req.headers["accept-language"]);
    if (wantsPage(req)) return reply.code(error.status).type("text/html; charset=utf-8").send(errorPage(error, lang, req));
    return reply.code(error.status).send(errorBody(error, lang));
  });

  await app.register(helmet, helmetOptions(siteUrl(config).protocol === "https:"));
  await app.register(rateLimit, { max: config.requestsPerMinute ?? 1200, timeWindow: "1 minute" });
  await app.register(cookie);
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Nexora One REST API", version: "1", description: "Anmeldung, Verwaltung und Arbeitsplatz. Fachdaten liefert der OData-V4-Dienst unter /odata/v4/." },
      components: { securitySchemes: { session: { type: "apiKey", in: "cookie", name: "__Host-nexora" }, csrf: { type: "apiKey", in: "header", name: "X-CSRF-Token" }, app: { type: "http", scheme: "bearer" } } },
      security: [{ session: [], csrf: [] }, { app: [] }],
    },
  });

  app.addHook("onSend", async (req, reply) => {
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", req.url.startsWith("/resources/") ? "no-cache" : "no-store");
  });

  await app.register(authPlugin, { db, config });

  const probe = { config: { public: true, rateLimit: false as const }, logLevel: "warn" as const, schema: { hide: true } };
  app.get("/healthz", probe, async () => ({ status: "ok" }));
  app.get("/readyz", probe, async (_req, reply) => {
    try {
      await db.pool.query("SELECT 1 FROM schema_migration LIMIT 1");
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable" });
    }
  });

  // Bewusst nur angemeldet: die genaue Version hilft sonst Angreifern. Kein Abruf nach außen.
  app.get("/api/v1/version", { schema: { tags: ["me"], summary: "Version und Commit der laufenden Anwendung" } }, async () => buildInfo);

  await app.register(adminPlugin, { db, config });
  await app.register(letterheadRoutes, { db });
  await app.register(securityPlugin, { db, config });
  await app.register(workspacePlugin, { db });
  await app.register(searchPlugin, { db });
  await app.register(scanPlugin, { db });
  await app.register(partnerMergePlugin, { db, model });
  await app.register(cockpitPlugin, { db });
  await app.register(viewsPlugin, { db });
  await app.register(homeTilesPlugin, { db });
  await app.register(serviceDeskPlugin, { db });
  await app.register(cmdbPlugin, { db });
  await app.register(catalogPlugin, { db });
  await app.register(ordersPlugin, { db });
  await app.register(orderFunctionsPlugin, { db, odata: new ODataService(model, db) });
  await app.register(navigationPlugin, { db });
  await app.register(schedulingPlugin, { db, config });
  await app.register(timePlugin, { db });
  await app.register(worktimePlugin, { db });
  await app.register(contractsPlugin, { db });
  const stores = new Stores(storageOf(config));
  await app.register(knowledgePlugin, { db, stores, storage: storageOf(config) });
  await app.register(orderPhotosPlugin, { db, stores, storage: storageOf(config) });
  await app.register(reportsPlugin, { db, config, stores });
  await app.register(timeSheetPlugin, { db, config });
  await app.register(itsmPlugin, { db, config, model });
  await app.register(deskPlugin, { db, config, odata: new ODataService(model, db) });
  await app.register(workflowPlugin, { db, config, model });
  await app.register(cashPlugin, { db, config, odata: new ODataService(model, db) });
  await app.register(financePlugin, { db, config, stores });
  await app.register(supplyPlugin, { db, config, model });
  await app.register(repairPlugin, { db, config, odata: new ODataService(model, db) });
  await app.register(inventoryPlugin, { db });
  await app.register(labelsPlugin, { db, config });
  await app.register(documentFlowPlugin, { db });
  await app.register(salesPlugin, { db, config, model });
  await app.register(signingPlugin, { db, config });
  await app.register(projectsPlugin, { db });
  await app.register(controllingPlugin, { db });
  await app.register(odataPlugin, { db, model });
  await app.register(importPlugin, { db, model });
  await app.register(takeoverPlugin, { db, model });
  await app.register(communicationPlugin, { db, config, model });
  await app.register(portalPlugin, { db, config });
  await app.register(documentsPlugin, { db, stores, storage: storageOf(config), config });
  await app.register(operationsPlugin, { db, config });
  await app.register(mobilePlugin, { db, config, model });

  if (config.webDist) {
    await app.register(staticFiles, { root: config.webDist, serve: false, cacheControl: false, preCompressed: true });
    const page = { config: { public: true, rateLimit: false as const }, logLevel: "warn" as const, schema: { hide: true } };
    const file = (req: { params: unknown }) => (req.params as { "*": string })["*"] || "index.html";
    const web = webPages(config.webDist), KEEP = "public, max-age=31536000, immutable";
    for (const at of ["/", "/index.html"]) app.get(at, page, async (_req, reply) => reply.header("cache-control", "no-cache").type("text/html; charset=utf-8").send(await web.start()));
    // Ein noch offenes Fenster fragt nach dem alten Stand: Es erhält die heutige Datei, die sich aber niemand merken darf
    app.get("/v/:build/*", page, async (req, reply) => reply.header("cache-control", (req.params as { build: string }).build === await web.build() ? KEEP : "no-store").sendFile(file(req)));
    app.get("/*", page, (req, reply) => reply.header("cache-control", "no-cache").sendFile(file(req)));
    const { portalDist, posDist } = config;
    // Namen unter assets/ enthalten eine Prüfsumme des Inhalts und ändern sich mit ihm
    const part = (at: string, root: string) => {
      app.get(at, page, (_req, reply) => reply.redirect(`${at}/`, 308));
      app.get(`${at}/*`, page, (req, reply) => reply.header("cache-control", file(req).startsWith("assets/") ? KEEP : "no-cache").sendFile(file(req), root));
    };
    if (config.posAddress) {
      for (const at of ["/kasse", "/kasse/*"]) app.get(at, page, (_req, reply) => reply.redirect(new URL("/", config.posAddress).href, 302));
    } else if (posDist) part("/kasse", posDist);
    if (config.portalAddress) {
      // Alte Links führen ins getrennte Portal; was hinter # steht, nimmt der Browser mit
      const away = portalUrl(config, "").split("#")[0]!;
      app.get("/portal", page, (_req, reply) => reply.redirect(away, 302));
      app.get("/portal/*", page, (_req, reply) => reply.redirect(away, 302));
    } else if (portalDist) {
      part("/portal", portalDist);
      app.get("/portal/status", page, (_req, reply) => reply.header("cache-control", "no-cache").sendFile("index.html", portalDist));
    }
    for (const at of ["/status", "/status/"]) app.get(at, page, (_req, reply) => reply.redirect(config.portalAddress ? new URL("/status", config.portalAddress).href : "/portal/status", 302));
  }
  app.setNotFoundHandler(() => { throw new AppError(404, "NOT_FOUND"); });
  return app;
}
