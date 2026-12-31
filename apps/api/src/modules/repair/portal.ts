import type { FastifyInstance } from "fastify";
import { repairProgress } from "@nexora/domain";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue } from "../communication/jobs.ts";
import type { Stores } from "../communication/storage.ts";
import { idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { today } from "../supply/core.ts";
import { isConsumer } from "../consumer.ts";
import { decideEstimate, type Decision } from "./estimates.ts";
import { sendFile } from "./handover.ts";
import { readPaper, sendPdf } from "./papers.ts";
import { sign, signatureSchema } from "../signing.ts";
import { decideErasure } from "./rma.ts";

// Kundensicht: Status, Voranschlag und Freigaben. Die Tabellen sind für Kunden gesperrt; hier verlässt nur diese feste Spaltenliste den Dienst.
const str = { type: "string" } as const, maybe = { type: ["string", "null"] } as const, amount = { type: "string", description: "Dezimalzahl als Zeichenkette" } as const;
const summary = { id: str, number: str, device: str, serialNumber: str, status: str, outcome: maybe, progress: { type: "integer" }, receivedAt: maybe, promisedOn: maybe, finishedAt: maybe, updatedAt: str, waiting: { type: "boolean", description: "ein Voranschlag oder eine Löschung wartet auf Ihre Entscheidung" } } as const;
const estimateSchema = {
  type: ["object", "null"], properties: {
    id: str, revision: { type: "integer" }, status: str, note: str, validUntil: str, net: amount, tax: amount, gross: amount, createdAt: str, sha256: { type: "string", description: "Prüfsumme des PDF; für die Entscheidung unverändert zurücksenden" }, decidable: { type: "boolean" }, consumer: { type: "boolean", description: "Verbraucher: Die Schaltfläche muss die Zahlungspflicht nennen" }, signed: { type: "boolean", description: "unterschriebene Fassung vorhanden" }, acceptable: { type: "boolean", description: "false: Verbraucher; annehmen nur außerhalb des Portals" },
    decidedBy: maybe, decidedAt: maybe, decisionNote: maybe, covered: { type: "boolean", description: "Automatisch angenommen: Der Betrag liegt innerhalb der Freigabe bei der Annahme" }, items: { type: "array", items: { type: "object", properties: { name: str, description: str, quantity: amount, unit: str, unitPrice: amount, net: amount } } },
  },
} as const;
const detailSchema = {
  type: "object", properties: {
    ...summary, symptom: str, accessories: str, condition: str, diagnosis: str, workSummary: str, backupDuty: maybe, hasIntake: { type: "boolean" }, hasReport: { type: "boolean" }, estimate: estimateSchema,
    steps: { type: "array", items: { type: "object", properties: { status: str, at: str } } },
    erasures: { type: "array", items: { type: "object", properties: { id: str, action: str, subject: str, method: str, status: str, decidable: { type: "boolean" }, decidedBy: str, decidedAt: maybe, executedAt: maybe } } },
    files: { type: "array", items: { type: "object", properties: { id: str, fileName: str, phase: str, size: { type: "integer" } } } },
    ticket: { type: ["object", "null"], description: "Anliegen, aus dem die Reparatur entstand", properties: { id: str, number: str, title: str } },
    loan: { type: ["object", "null"], properties: { product: str, serial: str, dueOn: str } },
  },
} as const;
const HEAD = `SELECT o.id, o.number, o.device_name AS device, o.serial_number AS "serialNumber", o.status, o.outcome, o.received_at AS "receivedAt", o.promised_on::text AS "promisedOn", o.finished_at AS "finishedAt", o.updated_at AS "updatedAt",
  EXISTS (SELECT 1 FROM repair_estimate e WHERE e.order_id = o.id AND e.status = 'sent') OR EXISTS (SELECT 1 FROM repair_erasure x WHERE x.order_id = o.id AND x.status = 'requested') AS waiting FROM repair_order o WHERE o.partner_id = $1`;
const iso = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
const present = (row: Record<string, unknown>) => ({ ...iso(row), progress: repairProgress(row.status as "ready") });

const ownPartner = (p: Principal) => { if (!p.partnerId) throw new AppError(403, "FORBIDDEN"); return p.partnerId; };
async function own(c: Client, partnerId: string, id: string) {
  if (!(await c.query("SELECT 1 FROM repair_order WHERE id = $1 AND partner_id = $2", [id, partnerId])).rowCount) throw new AppError(404, "NOT_FOUND");
}
/** Zeilen für „Wartet auf Sie“ auf der Startseite des Portals */
export const waitingRepairs = (c: Client, p: Principal, limit: number): Promise<object[]> => elevated(c, p, async () => (await c.query(
  `SELECT 'repair' AS kind, o.id, o.number, o.device_name AS title, coalesce(e.created_at, x.created_at) AS at FROM repair_order o LEFT JOIN repair_estimate e ON e.order_id = o.id AND e.status = 'sent'
   LEFT JOIN LATERAL (SELECT min(created_at) AS created_at FROM repair_erasure WHERE order_id = o.id AND status = 'requested') x ON true
   WHERE o.partner_id = $1 AND (e.id IS NOT NULL OR x.created_at IS NOT NULL) ORDER BY 5 DESC LIMIT $2`, [ownPartner(p), limit])).rows);

/** Laufende Reparaturen für die Startseite des Portals, abholbereite zuerst */
export const runningRepairs = (c: Client, p: Principal, limit: number) => elevated(c, p, async () => {
  const { rows } = await c.query(`SELECT x.*, count(*) OVER ()::int AS total FROM (${HEAD} AND o.status NOT IN ('handed_over', 'closed', 'cancelled')) x ORDER BY x.status = 'ready' DESC, x."updatedAt" DESC, x.id LIMIT $2`, [ownPartner(p), limit]);
  return { count: (rows[0]?.total as number | undefined) ?? 0, value: rows.map(({ total: _, ...r }) => present(r)) };
});

export async function portalRepairRoutes(app: FastifyInstance, { db, stores }: { db: Database; stores: Stores }) {
  const read = { permission: "repair.read" }, accept = { permission: "repair.accept" };
  const meta = (summaryText: string, more: object = {}) => ({ tags: ["portal"], summary: summaryText, ...more });
  const decisionBody = (more: object = {}, required: string[] = []) => ({ type: "object", additionalProperties: false, required: ["decision", "name", ...required], properties: { decision: { type: "string", enum: ["accept", "reject"] }, name: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 2000 }, ...more } });

  app.get("/api/v1/portal/repairs", { config: read, schema: meta("Eigene Reparaturen, laufende zuerst, dann neueste", { querystring: pageQuery, response: { 200: { type: "object", properties: { value: { type: "array", items: { type: "object", properties: summary } }, more: { type: "boolean" } } } } }) }, async (req) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p);
    const page = paged(await db.asPrincipal(p, (c) => elevated(c, p, async () => (await c.query(`${HEAD} ORDER BY o.status IN ('handed_over', 'closed', 'cancelled'), o.created_at DESC, o.id ${pageSql(req)}`, [partnerId])).rows)));
    return { ...page, value: page.value.map(present) };
  });
  app.get("/api/v1/portal/repairs/:id", { config: read, schema: meta("Eigene Reparatur mit Verlauf, aktuellem Voranschlag und offenen Freigaben", { params: idParams, response: { 200: detailSchema } }) }, async (req) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p), id = idOf(req), may = p.permissions.has("repair.accept");
    return db.asPrincipal(p, async (c) => {
      const view = await elevated(c, p, async () => {
      const head = (await c.query(`${HEAD} AND o.id = $2`, [partnerId, id])).rows[0];
      if (!head) throw new AppError(404, "NOT_FOUND");
      const rows = async (sql: string) => (await c.query(sql, [id])).rows;
      const day = await today(c);
      const [more] = await rows(`SELECT task_id AS "taskId", symptom, accessories, condition, diagnosis, work_summary AS "workSummary", backup_duty AS "backupDuty", EXISTS (SELECT 1 FROM repair_paper WHERE order_id = $1 AND kind = 'intake') AS "hasIntake", EXISTS (SELECT 1 FROM repair_paper WHERE order_id = $1 AND kind = 'report') AS "hasReport" FROM repair_order WHERE id = $1`);
      const [estimate] = await rows(
        `SELECT e.id, e.revision, e.status, e.note, e.valid_until::text AS "validUntil", e.net_total::text AS net, e.tax_total::text AS tax, e.gross_total::text AS gross, e.created_at AS "createdAt", r.sha256, d.name AS "decidedBy", d.created_at AS "decidedAt", d.note AS "decisionNote", coalesce(d.channel = 'limit', false) AS covered,
                ARRAY(SELECT json_build_object('name', i.name, 'description', i.description, 'quantity', i.quantity::text, 'unit', i.unit, 'unitPrice', i.unit_price::text, 'net', i.net_amount::text) FROM repair_estimate_item i WHERE i.estimate_id = e.id ORDER BY i.position) AS items
         FROM repair_estimate e JOIN repair_paper r ON r.kind = 'estimate' AND r.document_id = e.id LEFT JOIN repair_estimate_decision d ON d.estimate_id = e.id WHERE e.order_id = $1 ORDER BY e.revision DESC LIMIT 1`);
      const steps = await rows("SELECT to_status AS status, created_at AS at FROM repair_event WHERE order_id = $1 AND kind = 'status' ORDER BY created_at, id");
      const erasures = await rows(`SELECT id, action, subject, method, status, decided_by AS "decidedBy", decided_at AS "decidedAt", executed_at AS "executedAt" FROM repair_erasure WHERE order_id = $1 AND status <> 'withdrawn' ORDER BY created_at DESC`);
      const [loan] = await rows(`SELECT p.name AS product, s.number AS serial, l.due_on::text AS "dueOn" FROM repair_loan l JOIN stock_serial s ON s.id = l.serial_id JOIN product p ON p.id = s.product_id WHERE l.order_id = $1 AND l.returned_on IS NULL ORDER BY l.created_at DESC LIMIT 1`);
      return {
        ...present(head), ...more, loan: loan ?? null, steps: steps.map(iso), erasures: erasures.map((x) => ({ ...iso(x), decidable: may && x.status === "requested" })),
        estimate: estimate ? { ...iso(estimate), decidable: may && estimate.status === "sent" && estimate.validUntil >= day, consumer: await isConsumer(c, partnerId), signed: Boolean((await c.query("SELECT 1 FROM signature_proof WHERE estimate_id = $1", [estimate.id])).rowCount) } : null,
        files: await rows(`SELECT id, file_name AS "fileName", phase, size_bytes::int AS size FROM repair_file WHERE order_id = $1 AND customer_visible AND scan_status IN ('clean', 'unscanned') ORDER BY created_at`),
      };
      });
      // Das Anliegen liest der Kunde mit seinen eigenen Rechten: Was er dort nicht sieht, wird auch hier nicht genannt
      const ticket = p.permissions.has("ticket.read") ? (await c.query("SELECT t.id, t.number, t.title FROM task t WHERE t.id = $1", [view.taskId])).rows[0] : null;
      return { ...view, ticket: ticket ?? null };
    });
  });
  app.get("/api/v1/portal/tickets/:id/repairs", { config: read, schema: meta("Reparaturen zu einem eigenen Anliegen, neueste zuerst", { params: idParams, response: { 200: { type: "object", properties: { value: { type: "array", items: { type: "object", properties: summary } } } } } }) }, async (req) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      if (!p.permissions.has("ticket.read") || !(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { value: (await elevated(c, p, async () => (await c.query(`${HEAD} AND o.task_id = $2 ORDER BY o.created_at DESC, o.id`, [partnerId, id])).rows)).map(present) };
    });
  });
  for (const [path, kind] of [["intake", "intake"], ["report", "report"]] as const)
    app.get(`/api/v1/portal/repairs/:id/${path}.pdf`, { config: read, schema: meta(kind === "intake" ? "Annahmebeleg" : "Reparaturbericht", { params: idParams }) }, async (req, reply) => {
      const p = requirePrincipal(req), partnerId = ownPartner(p);
      const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => { await own(c, partnerId, idOf(req)); return readPaper(c, kind, idOf(req)); }));
      if (!file) throw new AppError(404, "NOT_FOUND");
      return sendPdf(reply, file.number, file.file);
    });
  app.get("/api/v1/portal/repair-estimates/:id/pdf", { config: read, schema: meta("Kostenvoranschlag, genau das ausgestellte Dokument", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => ((await c.query("SELECT 1 FROM repair_estimate e JOIN repair_order o ON o.id = e.order_id WHERE e.id = $1 AND o.partner_id = $2", [idOf(req), partnerId])).rowCount ? readPaper(c, "estimate", idOf(req)) : undefined)));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, file.number, file.file);
  });
  app.get("/api/v1/portal/repair-files/:id/content", { config: read, schema: meta("Freigegebenes Foto oder Dokument", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => (await c.query("SELECT f.file_name, f.mime_type, f.size_bytes, f.storage, f.storage_key, f.scan_status FROM repair_file f JOIN repair_order o ON o.id = f.order_id WHERE f.id = $1 AND o.partner_id = $2 AND f.customer_visible", [idOf(req), partnerId])).rows[0]));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendFile(stores, file, reply);
  });

  app.post("/api/v1/portal/repairs/:id/estimate-decision", {
    config: accept, schema: meta("Voranschlag annehmen oder ablehnen", {
      description: "estimateId und sha256 binden die Entscheidung an genau das angesehene PDF und ersetzen If-Match. Das ist keine qualifizierte elektronische Signatur. Fehler: 409 ESTIMATE_FINAL, ESTIMATE_EXPIRED, ESTIMATE_OUTDATED.",
      params: idParams, body: decisionBody({ estimateId: uuid, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, signature: signatureSchema }, ["estimateId", "sha256"]), response: { 200: { type: "object", properties: { status: str } } } }),
  }, async (req) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p), b = req.body as Omit<Decision, "channel"> & { estimateId: string; signature?: string };
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      await own(c, partnerId, idOf(req));
      if (!(await c.query("SELECT 1 FROM repair_estimate WHERE id = $1 AND order_id = $2", [b.estimateId, idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const { status } = b.signature && b.decision === "accept" ? await sign(c, p, "estimate", b.estimateId, { ...b, signature: b.signature, note: b.note ?? "" }, "portal") : await decideEstimate(c, p, b.estimateId, { ...b, channel: "portal" });
      await enqueue(c, p.tenantId, "repair.decision", `repair.decision:${b.estimateId}`, idOf(req), { accepted: b.decision === "accept", subject: "estimate" });
      return { status };
    }));
  });
  app.post("/api/v1/portal/repair-erasures/:id/decision", { config: accept, schema: meta("Datenlöschung oder Entsorgung freigeben oder ablehnen", { params: idParams, body: decisionBody(), response: { 200: { type: "object", properties: { status: str } } } }) }, async (req) => {
    const p = requirePrincipal(req), partnerId = ownPartner(p), b = req.body as { decision: "accept" | "reject"; name: string; note?: string };
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const x = (await c.query("SELECT e.order_id FROM repair_erasure e JOIN repair_order o ON o.id = e.order_id WHERE e.id = $1 AND o.partner_id = $2 AND e.status <> 'withdrawn'", [idOf(req), partnerId])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      const done = await decideErasure(c, p, idOf(req), { ...b, channel: "portal" });
      await enqueue(c, p.tenantId, "repair.decision", `repair.decision:${idOf(req)}`, x.order_id, { accepted: b.decision === "accept", subject: "erasure" });
      return done;
    }));
  });
}
