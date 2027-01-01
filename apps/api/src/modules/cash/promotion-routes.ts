import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { actorName, oneOf, percent, sendBlob, string } from "../finance/base.ts";
import { paperTenant } from "../letterhead.ts";
import { day, idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { reportPdf, scanListPdf } from "./promotion-print.ts";
import {
  addItems, addPromotion, assignPlu, changeItem, changePromotion, dropItem, dropPromotion, endPromotion, listPromotions, promotionReport, releasePromotion, reportCsv, scanList, viewPromotion, type ItemsInput, type Promotion, type PromotionInput, type PromotionReport, type ScanListInput,
} from "./promotions.ts";

const ID = "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/** Aktionen, Angebotsbericht, Scanliste und Kurznummern. Ansehen darf, wer verkauft; pflegen, wer die Kasse verwaltet. */
export function promotionRoutes(app: FastifyInstance, { db, staff: who }: { db: Database; staff: (req: never) => Principal }) {
  const sell = { permission: "cash.sell" } as const, manage = { permission: "cash.manage" } as const, tags = ["cash"], staff = who as (req: unknown) => Principal, A = "/api/v1/cash/promotions";
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties }), match = (req: { headers: Record<string, unknown> }) => req.headers["if-match"] as string | undefined;
  const gross = { type: "string", pattern: "^\\d{1,8}(\\.\\d{1,2})?$", description: "Endpreis je Einheit mit Steuer" } as const, planned = { anyOf: [{ type: "string", pattern: "^\\d{1,8}(\\.\\d{1,3})?$" }, { type: "null" }], description: "geplante Menge" };
  const tagged = (reply: { header: (k: string, v: string) => { send: (x: Promotion) => unknown } }, v: Promotion) => reply.header("etag", `W/"${v.version}"`).send(v);
  const format = (values: string[]) => ({ ...oneOf(values), default: "json" });
  const file = async (c: Client, p: Principal) => ({ tenant: await paperTenant(c, p), by: await actorName(c, p) });
  const printed = (reply: never, name: string, content: Buffer) => sendBlob(reply, { name, mime: "application/pdf", content });
  /** Bericht als Daten, PDF oder Tabelle */
  const report = async (req: unknown, reply: never, scope: Parameters<typeof promotionReport>[2]): Promise<unknown> => {
    const p = staff(req), as = ((req as { query: unknown }).query as { format: string }).format;
    const { r, paper } = await db.asPrincipal(p, async (c) => { const r: PromotionReport = await promotionReport(c, p, scope); return { r, paper: as === "pdf" ? await file(c, p) : null }; }), name = `Angebotsbericht ${r.title || `${r.from} bis ${r.to}`}`.replace(/[\\/:*?"<>|]/g, " ");
    if (paper) return printed(reply, `${name}.pdf`, await reportPdf(r, paper.tenant, paper.by));
    return as === "csv" ? sendBlob(reply, { name: `${name}.csv`, mime: "text/csv; charset=utf-8", content: Buffer.from(reportCsv(r)) }) : r;
  };

  app.get(A, { config: sell, schema: { tags, summary: "Aktionen: laufende zuerst, dann geplante, Entwürfe und beendete", querystring: { ...pageQuery, properties: { ...pageQuery.properties, q: string(100), status: oneOf(["draft", "planned", "active", "ended"]) } } } }, async (req) => db.asPrincipal(staff(req), async (c) => {
    const q = req.query as { q?: string; status?: string };
    return paged(await listPromotions(c, { q: (q.q ?? "").trim(), status: q.status ?? null }, pageSql(req)));
  }));
  app.get(`${A}/report`, { config: sell, schema: { tags, summary: "Angebotsbericht über alle Aktionen eines Zeitraums", querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: day, to: day, format: format(["json", "pdf", "csv"]) } } } }, async (req, reply) => {
    const { from, to } = req.query as { from: string; to: string };
    return report(req, reply as never, { from, to });
  });
  app.get(`${A}/:id`, { config: sell, schema: { tags, summary: "Eine Aktion mit Artikeln, Normalpreis und niedrigstem Preis der 30 Tage davor", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => viewPromotion(c, idOf(req)))));
  app.get(`${A}/:id/report`, { config: sell, schema: { tags, summary: "Angebotsbericht einer Aktion", description: "Verglichen wird mit ebenso vielen Tagen direkt davor. Wareneinsatz und Rohertrag nur mit dem Recht sales.internal.", params: idParams, querystring: { type: "object", additionalProperties: false, properties: { format: format(["json", "pdf", "csv"]) } } } }, async (req, reply) => report(req, reply as never, { id: idOf(req) }));

  const span = { validFrom: day, validTo: day, note: string(500) };
  app.post(A, { config: manage, schema: { tags, summary: "Aktion als Entwurf anlegen, auf Wunsch mit den Artikeln einer früheren", body: body(["title", "validFrom", "validTo"], { title: string(100), ...span, copyOf: uuid }) } }, async (req, reply) => {
    const p = staff(req), { copyOf, ...b } = req.body as Parameters<typeof addPromotion>[2] & { copyOf?: string };
    return tagged(reply.code(201), await db.asPrincipal(p, (c) => addPromotion(c, p, b, copyOf)));
  });
  app.patch(`${A}/:id`, { config: manage, schema: { tags, summary: "Titel, Notiz oder Zeitraum ändern; der Zeitraum nur im Entwurf. Verlangt If-Match", params: idParams, body: { ...body([], { title: string(100), ...span }), minProperties: 1 } } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => changePromotion(c, idOf(req), match(req), req.body as PromotionInput))));
  app.delete(`${A}/:id`, { config: manage, schema: { tags, summary: "Entwurf löschen. Verlangt If-Match", params: idParams } }, async (req, reply) => { await db.asPrincipal(staff(req), (c) => dropPromotion(c, idOf(req), match(req))); return reply.code(204).send(); });
  app.post(`${A}/:id/items`, {
    config: manage, schema: {
      tags, summary: "Artikel aufnehmen: einzeln, per Code oder eine ganze Warengruppe. Verlangt If-Match", description: "Genau eines von productIds, code (Strichcode, PLU, Artikelnummer) und groupId; dazu entweder gross oder percent. Mit ending endet der errechnete Preis auf diese Cent. Ein Artikel, der schon dabei ist, bekommt den neuen Preis.", params: idParams,
      body: body([], { productIds: { type: "array", minItems: 1, maxItems: 500, uniqueItems: true, items: uuid }, code: { type: "string", minLength: 1, maxLength: 60 }, groupId: uuid, gross, percent, ending: { anyOf: [{ type: "string", pattern: "^\\d{2}$" }, { type: "null" }] }, planned }),
    },
  }, async (req, reply) => { const p = staff(req); return tagged(reply, await db.asPrincipal(p, (c) => addItems(c, p, idOf(req), match(req), req.body as ItemsInput))); });
  const both = { type: "object", required: ["id", "itemId"], properties: { id: uuid, itemId: uuid } } as const, item = (req: { params: unknown }) => (req.params as { itemId: string }).itemId;
  app.patch(`${A}/:id/items/:itemId`, { config: manage, schema: { tags, summary: "Preis oder geplante Menge ändern. Verlangt If-Match", params: both, body: { ...body([], { gross, planned }), minProperties: 1 } } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => changeItem(c, idOf(req), item(req), match(req), req.body as { gross?: string }))));
  app.delete(`${A}/:id/items/:itemId`, { config: manage, schema: { tags, summary: "Artikel aus dem Entwurf nehmen. Verlangt If-Match", params: both } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => dropItem(c, idOf(req), item(req), match(req)))));
  app.post(`${A}/:id/release`, { config: manage, schema: { tags, summary: "Freigeben: Die Preise gelten im Zeitraum an Kasse, Verkäuferplatz und Etikett. Verlangt If-Match", params: idParams } }, async (req, reply) => { const p = staff(req); return tagged(reply, await db.asPrincipal(p, (c) => releasePromotion(c, p, idOf(req), match(req)))); });
  app.post(`${A}/:id/end`, { config: manage, schema: { tags, summary: "Laufende Aktion mit dem heutigen Tag beenden; eine geplante wird wieder Entwurf. Verlangt If-Match", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => endPromotion(c, idOf(req), match(req)))));

  app.get("/api/v1/cash/scan-list", {
    config: sell, schema: {
      tags, summary: "Scanliste: PLU, Artikelnummer, Endpreis und Strichcode, nach Warengruppe", querystring: { type: "object", additionalProperties: false, properties: {
        groupId: { type: "string", pattern: `^(none|${ID})$`, description: "nur diese Warengruppe; none = ohne" }, promotionId: uuid, ids: { type: "string", pattern: `^${ID}(,${ID}){0,499}$` }, withoutGtin: { type: "string", enum: ["true"], description: "nur Artikel ohne GTIN/EAN" }, format: format(["json", "pdf"]),
      } },
    },
  }, async (req, reply) => {
    const p = staff(req), q = req.query as ScanListInput & { format: string };
    const { list, group, paper } = await db.asPrincipal(p, async (c) => {
      const named = q.groupId && q.groupId !== "none" ? (await c.query("SELECT name FROM product_group WHERE id = $1", [q.groupId])).rows[0] : null;
      if (named === undefined) throw new AppError(404, "NOT_FOUND");
      return { list: await scanList(c, q), group: (named?.name ?? "") as string, paper: q.format === "pdf" ? await file(c, p) : null };
    });
    return paper ? printed(reply as never, "Scanliste.pdf", await scanListPdf(list, group, paper.tenant, paper.by)) : { title: list.title || group, day: list.day, value: list.rows };
  });
  app.post("/api/v1/cash/plu", { config: manage, schema: { tags, summary: "Freie PLU-Nummern vergeben", description: "Für die genannten Artikel oder alle Kassenartikel ohne PLU. Vorhandene Nummern bleiben.", body: body([], { productIds: { type: "array", minItems: 1, maxItems: 500, uniqueItems: true, items: uuid }, start: { type: "integer", minimum: 1, maximum: 99999 } }) } }, async (req) => {
    const p = staff(req);
    return { value: await db.asPrincipal(p, (c) => assignPlu(c, p, req.body as { productIds?: string[] })) };
  });
}
