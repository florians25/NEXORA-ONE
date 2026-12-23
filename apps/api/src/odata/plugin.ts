import type { FastifyInstance } from "fastify";
import type { Database } from "../db.ts";
import { pickLang } from "../errors.ts";
import { requirePrincipal } from "../modules/auth.ts";
import { handleBatch } from "./batch.ts";
import type { Model } from "./edm.ts";
import { ODataService, SERVICE_ROOT } from "./service.ts";

export async function odataPlugin(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);
  app.addContentTypeParser("multipart/mixed", { parseAs: "string", bodyLimit: 2 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.post(`${SERVICE_ROOT}$batch`, { schema: { hide: true } }, async (req, reply) => {
    const result = await handleBatch(service, req.body as string, req.headers["content-type"],
      /odata\.continue-on-error(?!\s*=\s*false)/i.test(String(req.headers.prefer ?? "")), requirePrincipal(req), pickLang(req.headers["accept-language"]));
    return reply.header("odata-version", "4.0").header("content-type", result.contentType).send(result.body);
  });

  app.route({
    method: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
    url: `${SERVICE_ROOT}*`,
    schema: { hide: true },
    handler: async (req, reply) => {
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));
      const res = await service.handle(
        { method: req.method, url: req.url.slice(SERVICE_ROOT.length), headers, body: req.body },
        requirePrincipal(req), pickLang(req.headers["accept-language"]));
      return reply.code(res.status).headers(res.headers).send(res.body);
    },
  });
}
