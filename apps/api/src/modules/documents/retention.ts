import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, toAppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import { nextNumber } from "../fields.ts";
import { oneOf, string } from "../finance/base.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { lease } from "./lease.ts";

const MAX_ITEMS = 1000;
const HOLDS = `SELECT h.id, h.version, h.kind, h.scope, h.reason, h.until::text AS until, h.created_by_name AS "createdByName", h.created_at AS "createdAt", h.released_at AS "releasedAt", h.released_by_name AS "releasedByName", h.release_reason AS "releaseReason",
  k.name AS "className", h.partner_id AS "partnerId", b.name AS "partnerName", h.document_id AS "documentId", r.number AS "documentNumber", r.title AS "documentTitle",
  h.released_at IS NULL AND (h.until IS NULL OR h.until >= (now() AT TIME ZONE 'Europe/Berlin')::date) AS active
  FROM doc_hold h LEFT JOIN doc_class k ON k.id = h.class_id LEFT JOIN business_partner b ON b.id = h.partner_id LEFT JOIN doc_record r ON r.id = h.document_id`;
const RUNS = `SELECT r.id, r.version, r.number, r.status, r.reason, r.created_by = current_actor() AS own, r.created_by_name AS "createdByName", r.created_at AS "createdAt", r.approved_by_name AS "approvedByName", r.approved_at AS "approvedAt", r.sole_reason AS "soleReason", r.finished_at AS "finishedAt",
  (SELECT count(*)::int FROM doc_deletion_item i WHERE i.run_id = r.id) AS items, (SELECT count(*)::int FROM doc_deletion_item i WHERE i.run_id = r.id AND i.result = 'deleted') AS deleted FROM doc_deletion_run r`;

export function retentionRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "document.read" }, admin = { permission: "document.admin" }, tags = ["documents"];
  const internal = (req: Parameters<typeof requirePrincipal>[0]) => { const p = requirePrincipal(req); if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/documents/retention", { config: read, schema: { tags, summary: "Aufbewahrungsmatrix: Klassen mit geltender und künftiger Regel, Quelle und Prüfstand" } }, async (req) =>
    db.asPrincipal(internal(req), async (c) => ({
      classes: (await c.query(`SELECT k.id, k.version, k.key, k.name, k.description, k.period_start AS "periodStart", k.system, k.active, k.years, k.basis, k.source_url AS "sourceUrl", k.verification, k.checked_on::text AS "checkedOn", k.valid_from::text AS "validFrom", k.note FROM doc_class_rule k ORDER BY k.name`)).rows,
      rules: (await c.query(`SELECT id, class_id AS "classId", valid_from::text AS "validFrom", years, basis, source_url AS "sourceUrl", verification, checked_on::text AS "checkedOn", note, created_by_name AS "createdByName", created_at AS "createdAt" FROM doc_retention_rule ORDER BY class_id, valid_from DESC`)).rows,
    })));
  app.post("/api/v1/documents/retention/classes", {
    config: admin, schema: { tags, summary: "Eigene Dokumentklasse anlegen", body: { type: "object", additionalProperties: false, required: ["key", "name", "periodStart"], properties: { key: { type: "string", pattern: "^[a-z][a-z0-9_]{1,39}$" }, name: { type: "string", minLength: 1, maxLength: 100 }, description: string(500), periodStart: oneOf(["year_end", "event"]) } } },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { key: string; name: string; description?: string; periodStart: string };
    return reply.code(201).send((await db.asPrincipal(p, (c) => c.query("INSERT INTO doc_class (tenant_id, key, name, description, period_start) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, b.key, b.name.trim(), b.description ?? "", b.periodStart]))).rows[0]);
  });
  app.patch("/api/v1/documents/retention/classes/:id", {
    config: admin, schema: { tags, summary: "Bezeichnung ändern oder eigene Klasse abschalten; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { name: { type: "string", minLength: 1, maxLength: 100 }, description: string(500), active: { type: "boolean" } } } },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { name?: string; description?: string; active?: boolean };
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version, system FROM doc_class WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (row.system && b.active === false) throw validationError([{ field: "active", code: "INVALID_VALUE" }]);
      await c.query("UPDATE doc_class SET name = coalesce($2, name), description = coalesce($3, description), active = coalesce($4, active) WHERE id = $1", [idOf(req), b.name?.trim() ?? null, b.description ?? null, b.active ?? null]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/documents/retention/rules", {
    config: admin, schema: {
      tags, summary: "Neue Aufbewahrungsregel ab einem Datum; bestehende Regeln bleiben als Nachweis. Kürzere Fristen verlangen Quelle und Begründung",
      body: { type: "object", additionalProperties: false, required: ["classId", "validFrom", "years", "basis", "verification"], properties: { classId: uuid, validFrom: day, years: { type: ["integer", "null"], minimum: 1, maximum: 100 }, basis: { type: "string", minLength: 3, maxLength: 300 }, sourceUrl: { type: "string", maxLength: 500, pattern: "^(https://\\S+)?$" }, verification: oneOf(["official", "secondary", "own", "unchecked"]), checkedOn: { ...day, type: ["string", "null"] }, note: string(500) } },
    },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { classId: string; validFrom: string; years: number | null; basis: string; sourceUrl?: string; verification: string; checkedOn?: string | null; note?: string };
    if (b.verification === "official" && (!b.checkedOn || !b.sourceUrl)) throw validationError([{ field: b.sourceUrl ? "checkedOn" : "sourceUrl", code: "REQUIRED" }]);
    try {
      return reply.code(201).send((await db.asPrincipal(p, (c) => c.query(
        "INSERT INTO doc_retention_rule (tenant_id, class_id, valid_from, years, basis, source_url, verification, checked_on, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
        [p.tenantId, b.classId, b.validFrom, b.years, b.basis.trim(), b.sourceUrl ?? "", b.verification, b.checkedOn ?? null, b.note ?? ""]))).rows[0]);
    } catch (e) { throw (e as { code?: string }).code === "NX202" ? new AppError(422, "DOC_RULE_SOURCE") : e; }
  });

  // ── Sperren ──
  app.get("/api/v1/documents/holds", { config: read, schema: { tags, summary: "Löschsperren und Fristverlängerungen, offene zuerst" } }, async (req) => {
    const p = internal(req), privacy = p.permissions.has("privacy.manage");
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(`${HOLDS} LEFT JOIN doc_class rk ON rk.id = r.class_id WHERE $1 OR rk.key IS DISTINCT FROM 'privacy' ORDER BY (h.released_at IS NULL) DESC, h.created_at DESC LIMIT 500`, [privacy])).rows }));
  });
  app.post("/api/v1/documents/holds", {
    config: admin, schema: { tags, summary: "Löschsperre (legal_hold) oder Ablaufhemmung/Verlängerung (extension) mit Begründung", body: { type: "object", additionalProperties: false, required: ["kind", "scope", "reason"], properties: { kind: oneOf(["legal_hold", "extension"]), scope: oneOf(["all", "class", "partner", "document"]), targetId: uuid, reason: { type: "string", minLength: 5, maxLength: 1000 }, until: { ...day, type: ["string", "null"] } } } },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { kind: string; scope: string; targetId?: string; reason: string; until?: string | null };
    if ((b.scope !== "all") !== Boolean(b.targetId)) throw validationError([{ field: "targetId", code: b.targetId ? "INVALID_VALUE" : "REQUIRED" }]);
    if (b.kind === "extension" && !b.until) throw validationError([{ field: "until", code: "REQUIRED" }]);
    const at = (scope: string) => (b.scope === scope ? b.targetId : null);
    return reply.code(201).send((await db.asPrincipal(p, (c) => c.query(
      "INSERT INTO doc_hold (tenant_id, kind, scope, class_id, partner_id, document_id, reason, until) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [p.tenantId, b.kind, b.scope, at("class"), at("partner"), at("document"), b.reason.trim(), b.until ?? null]))).rows[0]);
  });
  app.post("/api/v1/documents/holds/:id/release", {
    config: admin, schema: { tags, summary: "Sperre mit Begründung aufheben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 5, maxLength: 1000 } } } },
  }, async (req, reply) => {
    await db.asPrincipal(internal(req), async (c) => {
      const row = (await c.query("SELECT version FROM doc_hold WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("UPDATE doc_hold SET released_at = now(), released_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()), release_reason = $2 WHERE id = $1", [idOf(req), (req.body as { reason: string }).reason.trim()]);
    });
    return reply.code(204).send();
  });

  // ── Löschläufe ──
  app.get("/api/v1/documents/deletion-runs", { config: admin, schema: { tags, summary: "Löschläufe; zugleich Löschprotokoll" } }, async (req) =>
    db.asPrincipal(internal(req), async (c) => ({
      value: (await c.query(`${RUNS} ORDER BY r.created_at DESC LIMIT 200`)).rows,
      secondPerson: (await c.query(SECOND)).rows[0].second,
    })));
  app.get("/api/v1/documents/deletion-runs/:id", { config: admin, schema: { tags, summary: "Löschlauf mit Einträgen; der Titel erscheint nur, solange das Dokument besteht", params: idParams } }, async (req) => {
    const p = internal(req);
    return db.asPrincipal(p, async (c) => {
      const run = (await c.query(`${RUNS} WHERE r.id = $1`, [idOf(req)])).rows[0];
      if (!run) throw new AppError(404, "NOT_FOUND");
      return { ...run, secondPerson: (await c.query(SECOND)).rows[0].second, entries: (await c.query(
        `SELECT i.id, i.source, i.source_id AS "sourceId", i.number, i.class_key AS "classKey", k.name AS "className", i.basis, i.document_year AS "documentYear", i.retention_end::text AS "retentionEnd", cardinality(i.sha256) AS files, i.selected, i.result, i.detail, i.finished_at AS "finishedAt",
           CASE WHEN i.class_key = 'privacy' AND NOT $2 THEN '' ELSE coalesce(r.title, a.file_name, '') END AS title
         FROM doc_deletion_item i LEFT JOIN doc_class k ON k.key = i.class_key LEFT JOIN doc_record r ON i.source = 'document' AND r.id = i.source_id LEFT JOIN attachment a ON i.source = 'attachment' AND a.id = i.source_id AND a.deleted_at IS NULL WHERE i.run_id = $1 ORDER BY i.number, i.id`, [idOf(req), p.permissions.has("privacy.manage")])).rows };
    });
  });
  app.post("/api/v1/documents/deletion-runs", {
    config: admin, schema: { tags, summary: "Löschlauf vorschlagen: Dokumente und Ticketanhänge nach Fristende ohne Sperre, höchstens 1000", body: { type: "object", additionalProperties: false, properties: { reason: string(500) } } },
  }, async (req, reply) => {
    const p = internal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const run = (await c.query("INSERT INTO doc_deletion_run (tenant_id, number, reason) VALUES ($1,$2,$3) RETURNING id, number", [p.tenantId, await nextNumber(c, "doc_deletion"), (req.body as { reason?: string }).reason ?? ""])).rows[0];
      const { rowCount } = await c.query(
        `INSERT INTO doc_deletion_item (tenant_id, run_id, source, source_id, number, class_key, basis, document_year, retention_end, sha256)
         SELECT f.tenant_id, $1, f.source, f.id, f.number, f.class_key, f.basis, extract(year FROM f.document_date), f.retention_end,
           CASE f.source WHEN 'document' THEN ARRAY(SELECT v.sha256 FROM doc_version v WHERE v.tenant_id = f.tenant_id AND v.document_id = f.id ORDER BY v.version_no) ELSE ARRAY[f.sha256] END
         FROM doc_file_list f WHERE NOT f.protected AND NOT f.on_hold AND f.retention_end < (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY f.retention_end, f.id LIMIT ${MAX_ITEMS}`, [run.id]);
      if (!rowCount) throw new AppError(409, "DOC_NOTHING_DUE");
      return { ...run, items: rowCount };
    }));
  });
  app.post("/api/v1/documents/deletion-runs/:id/selection", {
    config: admin, schema: { tags, summary: "Einträge vor der Freigabe an- oder abwählen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["itemIds", "selected"], properties: { itemIds: { type: "array", minItems: 1, maxItems: MAX_ITEMS, items: uuid }, selected: { type: "boolean" } } } },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { itemIds: string[]; selected: boolean };
    await db.asPrincipal(p, async (c) => {
      await lockRun(c, idOf(req), req.headers["if-match"], "proposed");
      await c.query("UPDATE doc_deletion_item SET selected = $3 WHERE run_id = $1 AND id = ANY($2)", [idOf(req), b.itemIds, b.selected]);
      // Der Lauf erhält einen neuen Stand: eine gleichzeitige Freigabe sieht so nie eine andere Auswahl
      await c.query("UPDATE doc_deletion_run SET reason = reason WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/documents/deletion-runs/:id/approve", {
    config: admin, schema: { tags, summary: "Freigeben und ausführen. Verlangt eine zweite berechtigte Person; gibt es keine, eine Begründung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, properties: { soleReason: string(500) } } },
  }, async (req, reply) => {
    const p = internal(req);
    await db.asPrincipal(p, async (c) => {
      await lockRun(c, idOf(req), req.headers["if-match"], "proposed");
      await c.query("UPDATE doc_deletion_run SET status = 'approved', sole_reason = $2 WHERE id = $1", [idOf(req), (req.body as { soleReason?: string }).soleReason?.trim() ?? ""]);
      await enqueue(c, p.tenantId, "doc.delete", `doc.delete:${idOf(req)}`, idOf(req), { id: idOf(req) });
    });
    return reply.code(202).send({});
  });
  app.post("/api/v1/documents/deletion-runs/:id/discard", { config: admin, schema: { tags, summary: "Vorschlag verwerfen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(internal(req), async (c) => { await lockRun(c, idOf(req), req.headers["if-match"], "proposed"); await c.query("UPDATE doc_deletion_run SET status = 'discarded', finished_at = now() WHERE id = $1", [idOf(req)]); });
    return reply.code(204).send();
  });
}

const SECOND = `SELECT EXISTS (SELECT 1 FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.active AND m.partner_id IS NULL AND m.user_id <> current_actor() AND 'document.admin' = ANY(r.permissions)) AS second`;
async function lockRun(c: Client, id: string, ifMatch: string | undefined, status: string) {
  const row = (await c.query("SELECT version, status FROM doc_deletion_run WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, row.version);
  if (row.status !== status) throw new AppError(409, "DOC_IMMUTABLE");
}

/** Führt einen freigegebenen Lauf aus. Frist, Sperre und Freigabe prüft die Datenbank bei jedem Eintrag erneut. */
export async function runDeletion(job: Job, { db }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string, alive = lease(db, job);
  const items = (await db.asPrincipal(system, (c) => c.query("SELECT i.id, i.source, i.source_id, i.selected FROM doc_deletion_item i JOIN doc_deletion_run r ON r.id = i.run_id WHERE r.id = $1 AND r.status = 'approved' AND i.result = 'open' ORDER BY i.number, i.id", [id]))).rows;
  for (const item of items) {
    await alive();
    const finish = (c: Client, result: string, detail = "") => c.query("UPDATE doc_deletion_item SET result = $2, detail = $3, finished_at = now() WHERE id = $1 AND result = 'open'", [item.id, result, detail]);
    try {
      await db.asPrincipal(system, async (c) => {
        if (!item.selected) return void await finish(c, "kept");
        const files = item.source === "document" ? await deleteDocument(c, item.source_id) : await deleteAttachment(c, item.source_id);
        for (const f of files) await enqueue(c, job.tenant_id, "file.remove", `file.remove:${f.storage_key}`, null, { storage: f.storage, key: f.storage_key });
        await finish(c, files.length ? "deleted" : "kept", files.length ? "" : "GONE");
      });
    } catch (e) {
      const code = toAppError(e).code;
      if (!["DOC_RETENTION", "DOC_HOLD", "REFERENCE_INVALID"].includes(code)) throw e;
      await db.asPrincipal(system, (c) => finish(c, "blocked", code));
    }
  }
  await db.asPrincipal(system, (c) => c.query("UPDATE doc_deletion_run SET status = 'done', finished_at = now() WHERE id = $1 AND status = 'approved'", [id]));
}
async function deleteDocument(c: Client, id: string): Promise<{ storage: string; storage_key: string }[]> {
  if (!(await c.query("SELECT 1 FROM doc_record WHERE id = $1 FOR UPDATE", [id])).rowCount) return [];
  await c.query("SELECT assert_doc_deletable($1)", [id]);
  await c.query("DELETE FROM doc_index WHERE source = 'document' AND source_id IN (SELECT id FROM doc_version WHERE document_id = $1)", [id]);
  await c.query("DELETE FROM doc_link WHERE document_id = $1", [id]);
  await c.query("DELETE FROM doc_history WHERE document_id = $1", [id]);
  const files = (await c.query("DELETE FROM doc_version WHERE document_id = $1 RETURNING storage, storage_key", [id])).rows;
  await c.query("DELETE FROM doc_record WHERE id = $1", [id]);
  return files;
}
async function deleteAttachment(c: Client, id: string) {
  // Die Frist kann sich seit dem Vorschlag geändert haben, z. B. durch eine neue Regel
  const due = (await c.query("SELECT retention_end < (now() AT TIME ZONE 'Europe/Berlin')::date AS due FROM doc_file_list WHERE source = 'attachment' AND id = $1", [id])).rows[0];
  if (!due) return [];
  if (!due.due) throw new AppError(409, "DOC_RETENTION");
  await c.query("DELETE FROM doc_index WHERE source = 'attachment' AND source_id = $1", [id]);
  return (await c.query("UPDATE attachment SET deleted_at = now(), deleted_by_name = 'Löschlauf' WHERE id = $1 AND deleted_at IS NULL RETURNING storage, storage_key", [id])).rows;
}
