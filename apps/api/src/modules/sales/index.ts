import type { FastifyInstance } from "fastify";
import { germanNumber, lineNet, salesTotals, type SalesOrderStatus } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { assertDeliverable } from "../communication/bounce.ts";
import { loadSettings, queueMail } from "../communication/mail.ts";
import { linkDocuments } from "../erp.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { day, idOf, idParams, uuid } from "../rest.ts";
import { crmRoutes, createVia, requireInternal } from "./crm.ts";
import {
  changeOrderStatus, complete, confirmOrder, copyToQuote, DATES, decideQuote, deleteDraft, documentNumber, documentView, lineIssues, lockVersion, orderFromQuote, pdfContent, planService, reviseQuote, saveItems, sendQuote, touch, transferItems, withdrawTransfer,
  type Decision, type DocumentRow, type ItemInput, type TransferInput,
} from "./documents.ts";
import { renderSalesDocument } from "./pdf.ts";
import { informSales } from "../repair/overrun.ts";
import { dropOrder } from "../supply/core.ts";
import { portalQuoteRoutes } from "./portal.ts";
import { loadProduct, priceFor, productLines, today } from "./pricing.ts";
import { productImportPlugin } from "./product-import.ts";
import { productPlugin } from "./products.ts";

const decimal = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,6})?$", description: "Dezimalzahl als Zeichenkette" } as const;
const nullableId = { type: ["string", "null"], format: "uuid" } as const;
const itemSchema = {
  type: "object", additionalProperties: false, required: ["kind", "name"],
  properties: {
    id: uuid, kind: { type: "string", enum: ["item", "text"] }, productId: nullableId, name: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 5000 }, quantity: decimal, unit: { type: "string", maxLength: 20 }, unitCode: { type: "string", maxLength: 3 },
    unitPrice: decimal, discountPercent: decimal, taxClass: { type: "string", enum: ["standard", "reduced", "exempt"] }, unitCost: { type: ["string", "null"], pattern: decimal.pattern }, optional: { type: "boolean" },
    priceSource: { type: "string", maxLength: 200 }, bundleName: { type: "string", maxLength: 200 },
    costFixed: { type: "boolean", description: "Einkaufspreis gilt für diese Position; sonst zählen die Konditionen des Lieferanten" }, supplierId: { ...nullableId, description: "Lieferant dieser Position; aus einem Auftrag entsteht je Lieferant eine Bestellung" },
    sourcing: { type: "string", enum: ["stock", "order"], description: "stock: erst aus dem Bestand, order: immer bestellen" }, neededOn: { type: ["string", "null"], format: "date" }, internalNote: { type: "string", maxLength: 2000 },
  },
} as const;
const items = { type: "array", maxItems: 500, items: itemSchema } as const;
const picked = { type: "array", minItems: 1, maxItems: 500, items: { type: "object", additionalProperties: false, required: ["id", "quantity"], properties: { id: uuid, quantity: decimal } } } as const;

/** Vertrieb: Artikelpreise, Angebote, Kundenaufträge, Übergaben, CRM, Kundensicht, Artikelimport. */
export async function salesPlugin(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const service = new ODataService(model, db);
  const read = { permission: "sales.read" }, write = { permission: "sales.write" };
  const tags = ["sales"];
  /** Interner Schreibbefehl auf einem gesperrten Beleg mit geprüfter Version; liefert anschließend den neuen Stand. */
  const command = <T extends object>(kind: "quote" | "order" | undefined, run: (c: Client, p: Principal, d: DocumentRow, body: never) => Promise<T | void>) => async (req: import("fastify").FastifyRequest) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    return db.asPrincipal(p, async (c) => {
      const d = await lockVersion(c, idOf(req), req.headers["if-match"], kind);
      const extra = await run(c, p, d, (req.body ?? {}) as never);
      return { ...extra, document: await documentView(c, p, d.id) };
    });
  };
  /** Stellt die Nachricht über das Kommunikationsmodul ein. Ob sie hinausgeht, entscheiden dessen Einstellungen. */
  async function mailDocument(c: Client, d: DocumentRow, fileId: string, template: "customer_quote" | "customer_quote_reminder" | "customer_estimate" | "customer_estimate_reminder" | "customer_order", key: string, confirmed?: boolean) {
    const to = (await c.query(
      `SELECT coalesce(nullif(k.email, ''), b.email) AS address, CASE WHEN k.email <> '' THEN trim(k.first_name || ' ' || k.last_name) ELSE b.name END AS name, b.name AS customer, t.name AS company
       FROM business_partner b JOIN tenant t ON t.id = b.tenant_id LEFT JOIN contact k ON k.id = $2 WHERE b.id = $1`, [d.partner_id, d.contact_id])).rows[0];
    if (!to.address) throw new AppError(409, "RECIPIENT_MISSING");
    await assertDeliverable(c, to.address, confirmed);
    const totals = (await documentView(c, { permissions: new Set<string>() } as unknown as Principal, d.id)).totals;
    return queueMail(c, await loadSettings(c), config, {
      template, eventKey: key, recipient: { address: to.address, name: to.name, language: null }, sales: { partnerId: d.partner_id, fileId },
      values: {
        "company.name": to.company, "customer.name": to.customer, "document.number": documentNumber(d), "document.title": d.title, "document.total": `${germanNumber(totals.gross, 2)} €`, "document.valid": d.valid_until?.split("-").reverse().join(".") ?? "",
        "portal.url": (config.portalAddress ?? config.publicUrl).href,
      },
    });
  }

  // ── Preise und Berechnung ──
  app.get("/api/v1/sales/price", {
    config: { permission: "sales.internal" },
    schema: {
      tags, summary: "Preis eines Artikels für Kunde, Menge und Tag, mit allen geprüften Quellen",
      querystring: { type: "object", additionalProperties: false, required: ["productId"], properties: { productId: uuid, partnerId: uuid, quantity: decimal, day } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const q = req.query as { productId: string; partnerId?: string; quantity?: string; day?: string };
    return db.asPrincipal(p, async (c) => priceFor(c, await loadProduct(c, q.productId), q.partnerId ?? null, q.quantity ?? "1", q.day ?? today()));
  });
  app.get("/api/v1/sales/products/:id/lines", {
    config: write,
    schema: {
      tags, summary: "Fertige Belegzeilen für einen Artikel; Bundles auf Wunsch aufgelöst", params: idParams,
      querystring: { type: "object", additionalProperties: false, properties: { partnerId: uuid, quantity: decimal, day, resolve: { type: "string", enum: ["true", "false"] } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const q = req.query as { partnerId?: string; quantity?: string; day?: string; resolve?: string };
    return db.asPrincipal(p, async (c) => {
      const { lines, ...rest } = await productLines(c, idOf(req), q.partnerId ?? null, q.quantity ?? "1", q.day ?? today(), q.resolve === "true");
      return { ...rest, lines: p.permissions.has("sales.internal") ? lines : lines.map(({ unitCost: _cost, priceSource: _source, ...x }) => x) };
    });
  });
  app.get("/api/v1/sales/products/:id/facts", {
    config: read,
    schema: { tags, summary: "Bestand, Lieferanten und letzte Verkäufe eines Artikels für die Position eines Belegs. Einkaufspreise nur mit purchase.read", params: idParams, querystring: { type: "object", additionalProperties: false, properties: { partnerId: uuid, quantity: decimal } } },
  }, async (req) => {
    const p = requirePrincipal(req), { partnerId, quantity = "1" } = req.query as { partnerId?: string; quantity?: string };
    requireInternal(p);
    return db.asPrincipal(p, async (c) => {
      const product = await loadProduct(c, idOf(req));
      const stock = product.stocked ? (await c.query('SELECT available::text, reserved::text, on_order::text AS "onOrder" FROM stock_product_list WHERE id = $1', [product.id])).rows[0] ?? null : null;
      const suppliers = p.permissions.has("purchase.read") ? (await c.query(
        `SELECT s.supplier_id AS "supplierId", b.name, s.supplier_number AS "supplierNumber", supplier_price(s.id, $2)::text AS price, s.minimum_quantity::text AS "minimumQuantity", s.lead_days AS "leadDays", s.preferred, s.blocked,
                coalesce(s.valid_to < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS expired
         FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = $1 AND b.status = 'active' ORDER BY s.blocked, s.preferred DESC, supplier_price(s.id, $2), b.name`, [product.id, quantity])).rows : [];
      const sold = partnerId ? (await c.query(
        `SELECT d.id, d.number, d.document_date::text AS "on", i.quantity::text, i.unit, i.unit_price::text AS "unitPrice", i.discount_percent::text AS "discountPercent" FROM sales_item i JOIN sales_document d ON d.id = i.document_id
         WHERE i.product_id = $1 AND d.partner_id = $2 AND d.kind = 'order' AND d.status <> 'cancelled' ORDER BY d.document_date DESC, d.number DESC LIMIT 5`, [product.id, partnerId])).rows : [];
      return { id: product.id, number: product.number, name: product.name, unit: product.unit, stocked: product.stocked, active: product.active, stock, suppliers, sold };
    });
  });
  app.post("/api/v1/sales/calculate", {
    config: write,
    schema: { tags, summary: "Beträge und Summen für noch nicht gesicherte Positionen; speichert nichts", body: { type: "object", additionalProperties: false, required: ["items"], properties: { items, discountPercent: decimal, day } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { items: ItemInput[]; discountPercent?: string; day?: string };
    const issues = lineIssues(b.items);
    assertValid(issues);
    const lines = b.items.map((x) => ({ ...complete(x), unitCost: x.unitCost ?? null, selected: false }));
    const { cost, margin, marginPercent, withoutCost, ...totals } = await db.asPrincipal(p, async (c) => salesTotals(lines, b.discountPercent ?? "0", b.day ?? today(), await smallBusinessOn(c, b.day ?? today())));
    return { nets: lines.map(lineNet), totals: p.permissions.has("sales.internal") ? { ...totals, cost, margin, marginPercent, withoutCost } : totals };
  });

  // ── Belege ──
  app.get("/api/v1/sales/documents/:id", { config: read, schema: { tags, summary: "Angebot, Kostenvoranschlag oder Kundenauftrag mit Positionen, Summen, Fortschritt, Fassungen, Dokumenten und Übergaben", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const view = await db.asPrincipal(p, (c) => documentView(c, p, idOf(req)));
    return reply.header("etag", `W/"${view.version}"`).send(view);
  });
  app.put("/api/v1/sales/documents/:id/items", {
    config: write, bodyLimit: 2 * 1024 * 1024,
    schema: { tags, summary: "Alle Positionen in der übergebenen Reihenfolge sichern; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items } } },
  }, command(undefined, async (c, p, d, body: { items: ItemInput[] }) => saveItems(c, p, d, body.items)));

  app.get("/api/v1/sales/documents/:id/preview", { config: read, schema: { tags, summary: "PDF im aktuellen Stand als Entwurf, ohne ihn zu speichern", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const content = await db.asPrincipal(p, async (c) => {
      const d = (await c.query(`SELECT d.*, ${DATES} FROM sales_document d WHERE d.id = $1`, [idOf(req)])).rows[0] as DocumentRow | undefined;
      if (!d) throw new AppError(404, "NOT_FOUND");
      return pdfContent(c, p, d, documentNumber(d), null);
    });
    return sendPdf(reply, `${content.number}-Entwurf`, await renderSalesDocument(content));
  });
  app.get("/api/v1/sales/files/:id/pdf", { config: read, schema: { tags, summary: "Festgeschriebenes Dokument", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    const { rows } = await db.asPrincipal(p, (c) => c.query("SELECT number, file FROM sales_file WHERE id = $1", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, rows[0].number, rows[0].file);
  });

  // ── Angebot ──
  const confirmUndeliverable = { type: "boolean", description: "trotz früherem Rückläufer an diese Adresse senden; ohne die Angabe antwortet der Server mit 409 MAIL_UNDELIVERABLE" } as const;
  const mailBody = { type: "object", additionalProperties: false, properties: { mail: { type: "boolean", description: "zusätzlich per E-Mail an den Ansprechpartner; sonst nur festschreiben" }, confirmUndeliverable } } as const;
  app.post("/api/v1/sales/documents/:id/send", { config: write, schema: { tags, summary: "Angebot festschreiben und als versendet führen; löst frühere Fassungen ab. Verlangt If-Match.", params: idParams, body: mailBody } },
    command("quote", async (c, p, d, body: { mail?: boolean; confirmUndeliverable?: boolean }) => {
      const file = await sendQuote(c, p, d);
      return { fileId: file.id, sha256: file.sha256, mailed: body.mail ? await mailDocument(c, d, file.id, d.estimate ? "customer_estimate" : "customer_quote", `quote:${file.id}`, body.confirmUndeliverable) : false };
    }));
  app.post("/api/v1/sales/documents/:id/remind", { config: write, schema: { tags, summary: "Beim Kunden per E-Mail nachfassen; höchstens einmal je Tag. Verlangt If-Match.", params: idParams, body: { type: "object", additionalProperties: false, properties: { confirmUndeliverable } } } },
    command("quote", async (c, _p, d, body: { confirmUndeliverable?: boolean }) => {
      if (d.status !== "sent") throw new AppError(409, "STATE_INVALID");
      const file = (await c.query("SELECT id FROM sales_file WHERE document_id = $1 AND kind = 'quote' ORDER BY sequence DESC LIMIT 1", [d.id])).rows[0];
      return { mailed: await mailDocument(c, d, file.id, d.estimate ? "customer_estimate_reminder" : "customer_quote_reminder", `quote-reminder:${file.id}:${today()}`, body.confirmUndeliverable) };
    }));
  app.post("/api/v1/sales/documents/:id/revisions", { config: write, schema: { tags, summary: "Neue Fassung als Entwurf; die bisherige gilt bis zum Versand der neuen. Verlangt If-Match.", params: idParams } },
    command("quote", async (c, _p, d) => ({ id: await reviseQuote(c, d) })));
  app.post("/api/v1/sales/documents/:id/copy", { config: write, schema: { tags, summary: "Neues Angebot oder neuer Kostenvoranschlag mit denselben Positionen; verlangt If-Match", params: idParams,
    body: { type: ["object", "null"], additionalProperties: false, properties: { estimate: { type: "boolean", description: "true: Kostenvoranschlag, false: Angebot; ohne Angabe wie die Vorlage" } } } } },
    command(undefined, async (c, _p, d, body: { estimate?: boolean }) => ({ id: await copyToQuote(c, d, body.estimate) })));
  app.delete("/api/v1/sales/documents/:id", { config: write, schema: { tags, summary: "Nie versendeten Angebotsentwurf löschen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    await db.asPrincipal(p, async (c) => deleteDraft(c, await lockVersion(c, idOf(req), req.headers["if-match"], "quote")));
    return reply.code(204).send();
  });
  app.post("/api/v1/sales/documents/:id/decision", {
    config: write,
    schema: {
      tags, summary: "Mündlich oder schriftlich erklärte Annahme oder Ablehnung erfassen; verlangt If-Match", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["decision", "name", "channel"],
        properties: { decision: { type: "string", enum: ["accept", "reject"] }, name: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 2000 }, channel: { type: "string", enum: ["phone", "email", "letter", "on_site"] }, selectedItemIds: { type: "array", maxItems: 200, uniqueItems: true, items: uuid } },
      },
    },
  }, command("quote", async (c, p, d, body: Decision) => decideQuote(c, p, d, body)));
  app.post("/api/v1/sales/documents/:id/order", {
    config: write,
    schema: {
      tags, summary: "Kundenauftrag aus dem angenommenen Angebot, ganz oder in Teilmengen; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, properties: { items: picked, customerReference: { type: "string", maxLength: 200 }, deliveryDate: { type: ["string", "null"], format: "date" } } },
    },
  }, command("quote", async (c, p, d, body: { items?: { id: string; quantity: string }[]; customerReference?: string; deliveryDate?: string | null }) => ({ id: await orderFromQuote(c, p, d, body) })));

  app.post("/api/v1/sales/documents/:id/estimate-overrun/informed", {
    config: write,
    schema: {
      tags, summary: "Festhalten, dass der Kunde über den Mehraufwand gegenüber dem angenommenen Kostenvoranschlag informiert ist; mit Zeitpunkt, Person und Betrag. Verschickt nichts. Verlangt If-Match", params: idParams,
      body: { type: ["object", "null"], additionalProperties: false, properties: { note: { type: "string", maxLength: 2000 } } },
    },
  }, command(undefined, async (c, p, d, body: { note?: string }) => { await informSales(c, p, d.id, body.note ?? ""); await touch(c, d.id); }));

  // ── Kundenauftrag ──
  app.post("/api/v1/sales/documents/:id/confirmation", { config: write, schema: { tags, summary: "Auftragsbestätigung festschreiben; jeder Aufruf erzeugt eine neue. Verlangt If-Match.", params: idParams, body: mailBody } },
    command("order", async (c, p, d, body: { mail?: boolean; confirmUndeliverable?: boolean }) => {
      const file = await confirmOrder(c, p, d);
      return { fileId: file.id, mailed: body.mail ? await mailDocument(c, d, file.id, "customer_order", `order-confirmation:${file.id}`, body.confirmUndeliverable) : false };
    }));
  app.post("/api/v1/sales/documents/:id/status", {
    config: write,
    schema: {
      tags, summary: "Auftrag abschließen, stornieren oder wieder öffnen; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string", enum: ["open", "completed", "cancelled"] }, reason: { type: "string", maxLength: 2000 } } },
    },
  }, command("order", async (c, p, d, body: { status: SalesOrderStatus; reason?: string }) => {
    await changeOrderStatus(c, d, body.status, body.reason ?? "");
    if (body.status === "cancelled") await dropOrder(c, p, d.id);
  }));
  app.post("/api/v1/sales/documents/:id/service-orders", {
    config: { permission: "order.write" },
    schema: {
      tags, summary: "Serviceauftrag aus Leistungspositionen; verlangt If-Match und zusätzlich sales.read", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["items", "title"],
        properties: { items: picked, title: { type: "string", maxLength: 200 }, type: { type: "string", enum: ["remote", "onsite", "installation", "maintenance", "project"] }, dueOn: { type: ["string", "null"], format: "date" } },
      },
    },
  }, command("order", async (c, p, d, body: { items: { id: string; quantity: string }[]; title: string; type?: string; dueOn?: string | null }) => {
    if (!p.permissions.has("sales.read")) throw new AppError(403, "FORBIDDEN");
    const plan = await planService(c, d, body.items);
    const id = (await createVia(service, c, p, "ServiceOrders", {
      PartnerID: d.partner_id, SiteID: d.site_id, ContactID: d.contact_id, Type: body.type ?? "onsite", Title: body.title, Description: plan.description, DueOn: body.dueOn ?? d.delivery_date, ...(p.permissions.has("order.internal") ? { PlannedMinutes: plan.minutes } : {}),
    })).ID as string;
    for (const { item, quantity } of plan.chosen) await linkDocuments(c, p, { type: "order", id: d.id, itemId: item.id }, { type: "service_order", id }, quantity);
    await c.query("UPDATE sales_document SET updated_at = now() WHERE id = $1", [d.id]);
    return { id };
  }));

  // Übergabe an den Fakturavorrat: Vertrieb oder Rechnungswesen
  const billing = (p: Principal) => { if (!p.permissions.has("sales.write") && !p.permissions.has("billing.run")) throw new AppError(403, "FORBIDDEN"); };
  app.post("/api/v1/sales/documents/:id/transfers", {
    config: read,
    schema: {
      tags, summary: "Leistungen nach Menge oder Prozent an den Fakturavorrat übergeben; verlangt If-Match und sales.write oder billing.run", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["serviceFrom", "serviceTo"],
        properties: {
          items: { type: "array", minItems: 1, maxItems: 500, items: { type: "object", additionalProperties: false, required: ["id"], properties: { id: uuid, quantity: decimal, percent: decimal } } },
          rest: { type: "boolean", description: "Schlussübergabe: alles noch Offene" }, serviceFrom: day, serviceTo: day,
        },
      },
    },
  }, command("order", async (c, p, d, body: { items?: TransferInput[]; rest?: boolean; serviceFrom: string; serviceTo: string }) => {
    billing(p);
    if (Boolean(body.rest) === Boolean(body.items)) throw new AppError(400, "BAD_REQUEST", { hint: "items oder rest" });
    if (body.items && new Set(body.items.map((x) => x.id)).size !== body.items.length) throw new AppError(400, "BAD_REQUEST", { hint: "doppelte Position" });
    return { transferIds: await transferItems(c, p, d, body.items ?? "rest", body.serviceFrom, body.serviceTo) };
  }));
  app.post("/api/v1/sales/transfers/:id/withdraw", {
    config: read, schema: { tags, summary: "Übergabe zurücknehmen, solange sie auf keiner Rechnung steht; If-Match trägt die Version des Auftrags", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    billing(p);
    await db.asPrincipal(p, (c) => withdrawTransfer(c, p, idOf(req), req.headers["if-match"]));
    return reply.code(204).send();
  });

  crmRoutes(app, { db, model });
  portalQuoteRoutes(app, { db });
  await app.register(productImportPlugin, { db, model });
  await app.register(productPlugin, { db });
}
const sendPdf = (reply: import("fastify").FastifyReply, name: string, file: Buffer) =>
  reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").send(file);
