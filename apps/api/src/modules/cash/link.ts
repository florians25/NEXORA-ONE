import { createHash, createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { portalUrl, type Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { sendBlob } from "../finance/base.ts";
import { loadIssuer } from "../letterhead.ts";
import { idOf, idParams } from "../rest.ts";
import { strict } from "../security/context.ts";
import { viewReceipt } from "./core.ts";
import { bonPdf, qrPath, receiptBon } from "./print.ts";

// Bon aufs Handy: Die Kundenanzeige zeigt einen QR-Code, der ohne Anmeldung genau diesen einen Bon öffnet.
// Der Code gibt das Geheimnis hinter dem # weiter; an den Server geht es nur im Rumpf und steht damit in keinem Protokoll.

/** Lange genug zum Herunterladen, kurz genug für einen verlorenen Link */
const DAYS = 30;
const secretOf = (config: Config, id: string) => createHmac("sha256", config.encryptionKey).update(`cash-receipt-link:${id}`).digest("base64url");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export async function receiptLink(c: Client, p: Principal, config: Config, receiptId: string) {
  const r = (await c.query("SELECT x.status, x.kind, g.receipt_download AS on FROM cash_receipt x JOIN cash_register g ON g.id = x.register_id WHERE x.id = $1", [receiptId])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  if (r.status !== "finished") throw new AppError(409, "CASH_RECEIPT_OPEN");
  if (!r.on || !["sale", "invoice_payment", "void", "return"].includes(r.kind)) throw new AppError(409, "CASH_LINK_OFF");
  const token = secretOf(config, receiptId);
  await c.query("INSERT INTO cash_receipt_link (tenant_id, receipt_id, token_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4)) ON CONFLICT (tenant_id, receipt_id) DO NOTHING", [p.tenantId, receiptId, hashOf(token), DAYS]);
  const { day, over } = (await c.query("SELECT (expires_at AT TIME ZONE 'Europe/Berlin')::date::text AS day, expires_at <= now() AS over FROM cash_receipt_link WHERE receipt_id = $1", [receiptId])).rows[0];
  if (over) throw new AppError(409, "CASH_LINK_OFF");
  const url = portalUrl(config, `receipt/${token}`);
  return { url, qr: qrPath(url), expiresOn: day as string };
}

export function receiptLinkRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const tags = ["cash"], str = { type: "string" } as const;
  app.post("/api/v1/cash/receipts/:id/link", {
    config: { permission: "cash.sell" }, schema: { tags, summary: "Link und QR-Code, mit dem der Kunde seinen Bon ohne Anmeldung lädt", description: `Gilt ${DAYS} Tage ab dem ersten Aufruf und öffnet nur diesen Bon.`, params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, (c) => receiptLink(c, p, config, idOf(req)));
  });

  const body = { type: "object", additionalProperties: false, required: ["token"], properties: { token: { type: "string", pattern: "^[\\w-]{43}$" } } } as const, open = { public: true, ...strict };
  async function viaLink<T>(value: string, fn: (c: Client, p: Principal, id: string) => Promise<T>): Promise<T> {
    const hash = hashOf(value), tenantId: string | null = (await db.pool.query("SELECT cash_receipt_link_tenant($1) AS id", [hash])).rows[0].id;
    if (!tenantId) throw new AppError(404, "LINK_INVALID");
    const p = systemPrincipal(tenantId);
    return db.asPrincipal(p, async (c) => {
      const id = (await c.query("SELECT receipt_id FROM cash_receipt_link WHERE token_hash = $1 AND expires_at > now()", [hash])).rows[0]?.receipt_id as string | undefined;
      if (!id) throw new AppError(404, "LINK_INVALID");
      return fn(c, p, id);
    });
  }
  app.post("/api/v1/receipt-link/open", {
    config: open, schema: { tags, security: [], summary: "Kassenbon zum Link des Kunden", body, response: { 200: { type: "object", properties: {
      company: str, number: str, finishedAt: str, gross: str, discount: str, training: { type: "boolean" }, lines: { type: "array", items: { type: "object", properties: { name: str, quantity: str, unit: str, gross: str } } },
    } } } },
  }, async (req) => viaLink((req.body as { token: string }).token, async (c, p, id) => {
    const r = await viewReceipt(c, id);
    return { company: (await loadIssuer(c, p)).name, number: `${r.registerCode}-${r.number}`, finishedAt: r.finishedAt!.toISOString(), gross: r.gross, discount: r.discount, training: r.training, lines: r.lines };
  }));
  app.post("/api/v1/receipt-link/file", { config: open, schema: { tags, security: [], summary: "Derselbe Bon als PDF", body } }, async (req, reply) => {
    const bon = await viaLink((req.body as { token: string }).token, async (c, p, id) => receiptBon(c, p, await viewReceipt(c, id)));
    return sendBlob(reply, { name: `${bon.title}.pdf`, mime: "application/pdf", content: await bonPdf(bon) });
  });
}
