import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError, validationError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { lockOrder } from "./orders.ts";
import { renderReport, type ReportContent } from "./report-pdf.ts";
import { assertVersion, idOf, idParams } from "./rest.ts";
import { loadTenant } from "./scheduling.ts";
import { orderMaterial } from "./supply/deliveries.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Inhalt des Nachweises: ausschließlich Angaben, die der Kunde sehen darf. Keine Notizen, Kosten, Sätze oder abrechenbaren Minuten. */
async function collect(c: Client, p: Principal, orderId: string): Promise<Omit<ReportContent, "version" | "createdAt" | "createdBy">> {
  const tenant = await loadTenant(c, p);
  const order = (await c.query(
    `SELECT o.number, o.type, o.title, o.description, o.work_summary, o.completed_at, b.name AS partner, b.customer_number, k.number AS ticket,
            s.name AS site, concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS address, trim(x.first_name || ' ' || x.last_name) AS contact
     FROM service_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN task k ON k.id = o.task_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact x ON x.id = o.contact_id
     WHERE o.id = $1`, [orderId])).rows[0];
  if (!order) throw new AppError(404, "NOT_FOUND");
  const list = async <T>(sql: string) => (await c.query(sql, [orderId])).rows as T[];
  return {
    tenant: { name: tenant.legal_name || tenant.name, address: [tenant.street, `${tenant.postal_code} ${tenant.city}`.trim()].filter(Boolean).join(", "), phone: tenant.phone, email: tenant.email, timeZone: tenant.time_zone },
    order: {
      number: order.number, type: order.type, title: order.title, description: order.description, workSummary: order.work_summary, partner: order.partner, customerNumber: order.customer_number,
      ticket: order.ticket, site: order.site, address: order.address, contact: order.contact, completedAt: order.completed_at,
    },
    assets: await list("SELECT i.number, i.name, i.serial_number AS serial FROM service_order_ci x JOIN configuration_item i ON i.id = x.ci_id WHERE x.order_id = $1 ORDER BY lower(i.name)"),
    items: await list("SELECT title, state, result FROM service_order_item WHERE order_id = $1 ORDER BY position, created_at"),
    times: await list(
      `SELECT e.day::text AS day, u.display_name AS person, y.name AS activity, e.description, e.work_seconds AS work, e.travel_seconds AS travel
       FROM time_entry e JOIN app_user u ON u.id = e.user_id JOIN activity_type y ON y.id = e.activity_type_id
       WHERE e.order_id = $1 AND e.status <> 'rejected' AND e.work_seconds + e.travel_seconds > 0 ORDER BY e.day, lower(u.display_name), e.created_at`),
    positions: [
      ...await list<ReportContent["positions"][number]>(
        `SELECT kind, description, quantity::text AS quantity, unit, incurred_on::text AS day FROM service_order_position WHERE order_id = $1 AND billable ORDER BY incurred_on, created_at`),
      ...(await orderMaterial(c, orderId)).map((m) => ({ kind: "material", ...m })), // Entnahmen aus dem Lager
    ],
  };
}

/** Schreibt den Nachweis als neue Version fest. */
export async function createReport(c: Client, p: Principal, orderId: string, ifMatch: string | undefined) {
  const order = await lockOrder(c, orderId);
  assertVersion(ifMatch, order.version);
  if (!["completed", "closed"].includes(order.status)) throw new AppError(409, "ORDER_NOT_COMPLETED");
  const version = (await c.query("SELECT coalesce(max(report_version), 0)::int + 1 AS n FROM service_report WHERE order_id = $1", [order.id])).rows[0].n as number;
  const createdBy = (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0].display_name as string;
  const content = await collect(c, p, order.id);
  const file = await renderReport({ ...content, version, createdAt: new Date(), createdBy });
  const sha256 = createHash("sha256").update(file).digest("hex");
  const { rows } = await c.query("INSERT INTO service_report (tenant_id, partner_id, order_id, number, report_version, file, size, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [p.tenantId, order.partner_id, order.id, `${content.order.number}-LN${version}`, version, file, file.length, sha256]);
  return { id: rows[0].id, version, sha256 };
}

export const confirmationBody = {
  type: "object", additionalProperties: false, required: ["name", "sha256"],
  properties: { name: { type: "string", maxLength: 200 }, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, note: { type: "string", maxLength: 2000 }, signature: { type: "string", maxLength: 400_000, description: "optional: PNG, Base64" } },
} as const;
export interface Confirmation { name: string; sha256: string; note?: string; signature?: string }
/** Bestätigt genau die angesehene Fassung; die Unterschrift ist freiwillig. */
export async function confirmReport(c: Client, p: Principal, reportId: string, body: Confirmation) {
  if (!p.permissions.has(p.partnerId ? "order.confirm" : "order.write")) throw new AppError(403, "FORBIDDEN");
  if (!body.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
  const signature = body.signature ? Buffer.from(body.signature, "base64") : null;
  if (signature && !signature.subarray(0, 8).equals(PNG)) throw validationError([{ field: "signature", code: "INVALID_VALUE" }]);
  const report = (await c.query("SELECT id, partner_id, order_id, report_version, sha256 FROM service_report WHERE id = $1", [reportId])).rows[0];
  if (!report) throw new AppError(404, "NOT_FOUND");
  await elevated(c, p, async () => {
    await lockOrder(c, report.order_id);
    const latest = (await c.query("SELECT max(report_version)::int AS n FROM service_report WHERE order_id = $1", [report.order_id])).rows[0].n;
    if (report.sha256 !== body.sha256 || latest !== report.report_version) throw new AppError(409, "REPORT_OUTDATED");
    await c.query("INSERT INTO service_report_confirmation (tenant_id, partner_id, report_id, sha256, name, channel, note, signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [p.tenantId, report.partner_id, report.id, report.sha256, body.name.trim(), p.partnerId ? "portal" : "on_site", body.note?.trim() ?? "", signature]);
  });
}

export async function reportsPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const pdf = (reply: import("fastify").FastifyReply, name: string, file: Buffer) =>
    reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").send(file);

  app.get("/api/v1/service-orders/:id/report-preview", {
    config: { permission: "order.write" }, schema: { tags: ["reports"], summary: "Leistungsnachweis als Entwurf ansehen, ohne ihn zu speichern", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const content = await db.asPrincipal(p, (c) => collect(c, p, idOf(req)));
    return pdf(reply, `${content.order.number}-Entwurf`, await renderReport({ ...content, version: null, createdAt: new Date(), createdBy: "" }));
  });

  app.post("/api/v1/service-orders/:id/reports", {
    config: { permission: "order.write" },
    schema: { tags: ["reports"], summary: "Leistungsnachweis festschreiben; verlangt If-Match und einen fertiggestellten Auftrag. Jeder weitere Aufruf erzeugt eine neue Version.", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const created = await db.asPrincipal(p, (c) => createReport(c, p, idOf(req), req.headers["if-match"]));
    return reply.code(201).send(created);
  });

  app.get("/api/v1/service-reports/:id/pdf", {
    config: { permission: "order.read" }, schema: { tags: ["reports"], summary: "Festgeschriebener Leistungsnachweis", params: idParams },
  }, async (req, reply) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT number, file FROM service_report WHERE id = $1", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return pdf(reply, rows[0].number, rows[0].file);
  });

  app.get("/api/v1/service-reports/:id/signature", {
    config: { permission: "order.read" }, schema: { tags: ["reports"], summary: "Gezeichnete Unterschrift zur Bestätigung", params: idParams },
  }, async (req, reply) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT signature FROM service_report_confirmation WHERE report_id = $1 AND signature IS NOT NULL", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return reply.header("content-type", "image/png").send(rows[0].signature);
  });

  app.post("/api/v1/service-reports/:id/confirmation", {
    config: { permission: "order.read" }, // Kunden brauchen order.confirm, das Team order.write; siehe unten
    schema: {
      tags: ["reports"], summary: "Leistungsnachweis bestätigen",
      description: "Hält Name, Zeitpunkt und Belegversion fest. sha256 bindet die Bestätigung an genau das angesehene Dokument und ersetzt If-Match. Das ist keine qualifizierte elektronische Signatur.", params: idParams,
      body: confirmationBody,
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => confirmReport(c, p, idOf(req), req.body as Confirmation));
    return reply.code(204).send();
  });
}
