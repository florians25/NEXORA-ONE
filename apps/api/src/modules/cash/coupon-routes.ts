import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { oneOf, percent, string } from "../finance/base.ts";
import { day, idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { addCoupon, changeCoupon, dropCoupon, handOutCoupon, listCoupons, lookupCoupon, setCouponStatus, viewCoupon, type Coupon, type CouponInput } from "./coupons.ts";
import { couponBon, type Bon } from "./print.ts";

interface Options { db: Database; staff: (req: never) => Principal; format: object; output: (reply: never, bon: Bon, f: never) => unknown }
/** Werbetexte und Coupons. Ansehen und prüfen darf, wer verkauft; pflegen und einzeln ausgeben, wer die Kasse verwaltet. */
export function couponRoutes(app: FastifyInstance, { db, staff: who, format, output }: Options) {
  const sell = { permission: "cash.sell" } as const, manage = { permission: "cash.manage" } as const, tags = ["cash"], staff = who as (req: unknown) => Principal, A = "/api/v1/cash/coupons";
  const match = (req: { headers: Record<string, unknown> }) => req.headers["if-match"] as string | undefined, orNull = (schema: object, description?: string) => ({ anyOf: [schema, { type: "null" }], ...(description ? { description } : {}) });
  const money = { type: "string", pattern: "^\\d{1,8}(\\.\\d{1,2})?$" } as const, tagged = (reply: { header: (k: string, v: string) => { send: (x: Coupon) => unknown } }, v: Coupon) => reply.header("etag", `W/"${v.version}"`).send(v);
  const fields = {
    kind: { ...oneOf(["advert", "coupon"]), description: "advert = Werbetext, coupon = Nachlass beim nächsten Einkauf" }, title: string(60), text: string(500), percent: orNull(percent, "Nachlass in Prozent; entweder percent oder amount"), amount: orNull(money, "Nachlass als Betrag mit Steuer"),
    minimum: { ...money, description: "Mindestwert der passenden Ware mit Steuer; bei einem Betrag mindestens so hoch wie dieser" }, groupId: orNull(uuid, "gilt nur für diese Warengruppe samt Untergruppen"), excludesReduced: { type: "boolean", description: "gilt nicht für Ware mit Aktionspreis" },
    singleUse: { type: "boolean", description: "true = jeder Ausdruck hat einen eigenen Code und gilt einmal; false = gemeinsamer Code für alle" }, code: orNull({ type: "string", minLength: 1, maxLength: 20 }, "gemeinsamer Code, 4 bis 16 Zeichen, beginnt mit einem Buchstaben"),
    validDays: orNull({ type: "integer", minimum: 1, maximum: 1095 }, "gültig so viele Tage ab Ausgabe; entweder validDays oder validTo"), validTo: orNull(day), printFrom: orNull(day, "Zeitraum, in dem Verkaufsbons ihn tragen; leer = nicht auf Bons"), printTo: orNull(day), printMinimum: { ...money, description: "nur auf Bons ab diesem Warenwert" },
  };
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });

  app.get(A, { config: sell, schema: { tags, summary: "Werbetexte und Coupons: laufende zuerst", querystring: { ...pageQuery, properties: { ...pageQuery.properties, q: string(100), status: oneOf(["active", "planned", "ended", "blocked"]), kind: oneOf(["advert", "coupon"]) } } } }, async (req) => db.asPrincipal(staff(req), async (c) => {
    const q = req.query as { q?: string; status?: string; kind?: string };
    return paged(await listCoupons(c, { q: (q.q ?? "").trim(), status: q.status ?? null, kind: q.kind ?? null }, pageSql(req)));
  }));
  app.post(`${A}/lookup`, { config: { ...sell, rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { tags, summary: "Coupon prüfen, ohne ihn einzulösen", body: body(["code"], { code: { type: "string", minLength: 1, maxLength: 40 } }) } }, async (req) => db.asPrincipal(staff(req), (c) => lookupCoupon(c, (req.body as { code: string }).code)));
  app.get(`${A}/:id`, { config: sell, schema: { tags, summary: "Ein Werbetext oder Coupon mit Auswertung", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => viewCoupon(c, idOf(req)))));
  app.post(A, { config: manage, schema: { tags, summary: "Werbetext oder Coupon anlegen", body: body(["kind", "title"], fields) } }, async (req, reply) => { const p = staff(req); return tagged(reply.code(201), await db.asPrincipal(p, (c) => addCoupon(c, p, req.body as CouponInput))); });
  app.patch(`${A}/:id`, { config: manage, schema: { tags, summary: "Ändern. Nach der ersten Ausgabe nur noch Texte, Druckzeitraum und eine längere Gültigkeit. Verlangt If-Match", params: idParams, body: { ...body([], fields), minProperties: 1 } } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => changeCoupon(c, idOf(req), match(req), req.body as CouponInput))));
  app.post(`${A}/:id/status`, { config: manage, schema: { tags, summary: "Druck beenden, Annahme sperren oder wieder einschalten. Verlangt If-Match", description: "ended = wird nicht mehr gedruckt, Ausgegebenes gilt weiter. blocked = wird auch an der Kasse nicht mehr angenommen.", params: idParams, body: body(["status"], { status: oneOf(["active", "ended", "blocked"]) }) } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => setCouponStatus(c, idOf(req), match(req), (req.body as { status: Coupon["status"] }).status))));
  app.delete(`${A}/:id`, { config: manage, schema: { tags, summary: "Löschen, solange nichts ausgegeben ist. Verlangt If-Match", params: idParams } }, async (req, reply) => { await db.asPrincipal(staff(req), (c) => dropCoupon(c, idOf(req), match(req))); return reply.code(204).send(); });
  app.post(`${A}/:id/hand-out`, { config: manage, schema: { tags, summary: "Einzelnen Coupon ohne Einkauf ausgeben; gedruckt wird er mit der zurückgegebenen Kennung", params: idParams } }, async (req, reply) => { const p = staff(req); return reply.code(201).send(await db.asPrincipal(p, (c) => handOutCoupon(c, p, idOf(req)))); });
  app.get("/api/v1/cash/coupon-prints/:id/print", { config: manage, schema: { tags, summary: "Einzeln ausgegebenen Coupon drucken", params: idParams, querystring: format } }, async (req, reply) => {
    const p = staff(req);
    return output(reply as never, await db.asPrincipal(p, (c: Client) => couponBon(c, p, idOf(req))), req.query as never);
  });
}
