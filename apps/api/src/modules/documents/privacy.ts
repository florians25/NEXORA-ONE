import type { FastifyInstance } from "fastify";
import { isEmail } from "@nexora/domain";
import type { Config, StorageConfig } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, type Job } from "../communication/jobs.ts";
import type { Stores } from "../communication/storage.ts";
import { nextNumber } from "../fields.ts";
import { oneOf, string, today } from "../finance/base.ts";
import { createPdf } from "../finance/documents.ts";
import { loadSeller } from "../finance/invoices.ts";
import { assertVersion, day, idOf, idParams, instant, uuid } from "../rest.ts";
import { EXPORT } from "./export.ts";
import { notifyDocs } from "./notify.ts";
import { fileGenerated, markdownToPdf } from "./pdf.ts";
import { anonymiseAccount, erasePerson, erasurePlan, type Subject } from "./person.ts";
import { emailKey } from "./replay.ts";

const optionalDay = { ...day, type: ["string", "null"] } as const, optionalInstant = { ...instant, type: ["string", "null"] } as const, optionalUuid = { ...uuid, type: ["string", "null"] } as const;
const required = (n: number) => ({ type: "string", minLength: 1, maxLength: n }) as const;
const camel = (s: string) => s.replace(/_(\w)/g, (_, x: string) => x.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (x) => `_${x.toLowerCase()}`);

/** Einfache Register mit gleichem Verhalten: Liste, Anlegen, Ändern mit If-Match. Spaltennamen kommen nur aus dieser Datei. */
interface Register { path: string; table: string; title: string; fields: Record<string, object>; required: string[]; order: string; dates: string[]; extra?: string }
const REGISTERS: Register[] = [
  {
    path: "processing", table: "doc_processing", title: "Verarbeitungstätigkeiten (Art. 30 DSGVO)", required: ["name", "role"], order: "status = 'ended', role, lower(name)", dates: ["reviewed_on", "next_review_on"],
    fields: { name: required(200), role: oneOf(["controller", "processor"]), purpose: string(2000), legalBasis: string(1000), dataSubjects: string(1000), dataCategories: string(2000), recipients: string(1000), retention: string(1000), measures: string(2000), contact: string(500), status: oneOf(["draft", "active", "ended"]), nextReviewOn: optionalDay },
    extra: `(SELECT coalesce(json_agg(json_build_object('id', o.id, 'name', o.name) ORDER BY o.name), '[]') FROM doc_processing_processor l JOIN doc_processor o ON o.id = l.processor_id WHERE l.processing_id = x.id) AS processors`,
  },
  {
    path: "processors", table: "doc_processor", title: "Unterauftragsverarbeiter und Drittlandtransfers", required: ["name"], order: "status = 'ended', lower(name)", dates: ["contract_signed_on", "next_review_on"],
    fields: { name: required(200), service: string(500), dataCategories: string(1000), country: { type: "string", pattern: "^[A-Z]{2}$" }, thirdCountry: { type: "boolean" }, transferBasis: { type: ["string", "null"], enum: ["adequacy", "scc", "bcr", "exception", null] }, transferNote: string(1000), contractSignedOn: optionalDay, documentId: optionalUuid, status: oneOf(["planned", "active", "ended"]), nextReviewOn: optionalDay },
    extra: `(SELECT r.number FROM doc_record r WHERE r.id = x.document_id) AS "documentNumber"`,
  },
];

const REQUEST = `SELECT x.id, x.version, x.number, x.kind, x.person_name AS "personName", x.email, x.contact_id AS "contactId", x.user_id AS "userId", x.person_partner_id AS "partnerId", x.channel, x.description, x.received_on::text AS "receivedOn", x.due_on::text AS "dueOn", x.extended_on::text AS "extendedOn",
  x.extension_reason AS "extensionReason", x.identity_status AS "identityStatus", x.identity_method AS "identityMethod", x.identity_by_name AS "identityByName", x.identity_at AS "identityAt", x.status, x.assignee_id AS "assigneeId", (SELECT display_name FROM app_user u WHERE u.id = x.assignee_id) AS "assigneeName",
  x.answer, x.closed_at AS "closedAt", x.closed_by_name AS "closedByName", x.erasure, x.erased_at AS "erasedAt", x.erased_by_name AS "erasedByName", x.created_by_name AS "createdByName", x.created_at AS "createdAt",
  x.due_on - (now() AT TIME ZONE 'Europe/Berlin')::date AS "daysLeft" FROM doc_request x`;
const INCIDENT = `SELECT x.id, x.version, x.number, x.title, x.description, x.role, x.occurred_at AS "occurredAt", x.known_at AS "knownAt", x.deadline_at AS "deadlineAt", x.categories, x.affected_groups AS "affectedGroups", x.affected_count AS "affectedCount", x.data_categories AS "dataCategories", x.consequences, x.measures,
  x.risk, x.decision, x.decision_reason AS "decisionReason", x.decided_by_name AS "decidedByName", x.decided_at AS "decidedAt", x.reported_at AS "reportedAt", x.report_reference AS "reportReference", x.late_reason AS "lateReason", x.notify_subjects AS "notifySubjects", x.subjects_reason AS "subjectsReason",
  x.subjects_notified_at AS "subjectsNotifiedAt", x.status, x.assignee_id AS "assigneeId", (SELECT display_name FROM app_user u WHERE u.id = x.assignee_id) AS "assigneeName", x.closed_at AS "closedAt", x.created_by_name AS "createdByName", x.created_at AS "createdAt" FROM doc_incident x`;
const CONSENT = `SELECT x.id, x.version, x.partner_id AS "partnerId", b.name AS "partnerName", x.contact_id AS "contactId", x.person_name AS "personName", x.email, x.purpose, x.wording, x.channel, x.evidence, x.granted_on::text AS "grantedOn", x.withdrawn_on::text AS "withdrawnOn", x.withdrawn_channel AS "withdrawnChannel", x.created_by_name AS "createdByName", x.created_at AS "createdAt"
  FROM doc_consent x LEFT JOIN business_partner b ON b.id = x.partner_id`;
const PAPER = `SELECT x.id, x.version, x.key, x.kind, x.title, x.hint, x.body, x.edited, x.document_id AS "documentId", (SELECT r.number FROM doc_record r WHERE r.id = x.document_id) AS "documentNumber", x.updated_by_name AS "updatedByName", x.updated_at AS "updatedAt", (length(x.body) - length(replace(x.body, '[AUSFÜLLEN', ''))) / 10 AS gaps FROM doc_paper x`;
const CHANNELS = ["email", "letter", "phone", "portal", "personal"];

/** Ein Monat ab Eingang (Art. 12 Abs. 3); am Monatsende gilt der letzte Tag. Verlängert höchstens zwei weitere Monate. */
const DUE = "($1::date + make_interval(months => $2))::date";

async function lock(c: Client, table: "doc_request" | "doc_incident" | "doc_consent" | "doc_paper", id: string, ifMatch: string | undefined) {
  const row = (await c.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, row.version);
  if ((table === "doc_request" || table === "doc_incident") && row.status !== "open") throw new AppError(409, "DOC_CASE_CLOSED");
  return row;
}
const note = (c: Client, p: Principal, target: "request_id" | "incident_id", id: string, kind: string, body: string) =>
  c.query(`INSERT INTO doc_case_event (tenant_id, ${target}, kind, body) VALUES ($1,$2,$3,$4)`, [p.tenantId, id, kind, body]);
async function patch(c: Client, table: string, id: string, values: Record<string, unknown>) {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (entries.length) await c.query(`UPDATE ${table} SET ${entries.map(([k], i) => `${snake(k)} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
}
const subjectOf = (r: { contact_id: string | null; user_id: string | null; person_partner_id: string | null; email: string }): Subject => ({ contactId: r.contact_id, userId: r.user_id, partnerId: r.person_partner_id, email: r.email });

export function privacyRoutes(app: FastifyInstance, { db, stores, storage, config: base }: { db: Database; stores: Stores; storage: StorageConfig; config: Config }) {
  const config = { permission: "privacy.manage" }, tags = ["privacy"];

  app.get("/api/v1/privacy/overview", { config, schema: { tags, summary: "Offene Fristen und Lücken der Datenschutzzentrale" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    ...(await c.query(`SELECT (SELECT count(*)::int FROM doc_request WHERE status = 'open') AS requests, (SELECT count(*)::int FROM doc_request WHERE status = 'open' AND due_on < (now() AT TIME ZONE 'Europe/Berlin')::date) AS "requestsLate",
      (SELECT count(*)::int FROM doc_incident WHERE status = 'open') AS incidents, (SELECT min(deadline_at) FROM doc_incident WHERE status = 'open' AND reported_at IS NULL AND decision <> 'no_report') AS "nextDeadline",
      (SELECT count(*)::int FROM doc_processing WHERE status = 'draft') AS "processingDrafts", (SELECT count(*)::int FROM doc_processing WHERE status = 'active' AND next_review_on < (now() AT TIME ZONE 'Europe/Berlin')::date) AS "reviewsDue",
      (SELECT count(*)::int FROM doc_processor WHERE status = 'active' AND third_country) AS "thirdCountry", (SELECT count(*)::int FROM doc_paper WHERE kind = 'template' AND body LIKE '%[AUSFÜLLEN%') AS "papersOpen"`)).rows[0],
    people: (await c.query("SELECT u.id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND m.active ORDER BY lower(u.display_name)")).rows,
  })));

  // ── Register ──
  for (const r of REGISTERS) {
    const columns = Object.keys(r.fields), base = `/api/v1/privacy/${r.path}`;
    const select = `SELECT x.id, x.version, ${columns.map((f) => `x.${snake(f)}${r.dates.includes(snake(f)) ? "::text" : ""} AS "${f}"`).join(", ")}, x.updated_at AS "updatedAt"${r.path === "processing" ? `, x.reviewed_on::text AS "reviewedOn", x.reviewed_by_name AS "reviewedByName"` : ""}, ${r.extra} FROM ${r.table} x`;
    app.get(base, { config, schema: { tags, summary: r.title } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${select} ORDER BY ${r.order}`)).rows })));
    app.post(base, { config, schema: { tags, summary: `${r.title}: Eintrag anlegen`, body: { type: "object", additionalProperties: false, required: r.required, properties: r.fields } } }, async (req, reply) => {
      const p = requirePrincipal(req), entries = Object.entries(req.body as Record<string, unknown>);
      check(r.path, req.body as Record<string, unknown>);
      return reply.code(201).send((await db.asPrincipal(p, (c) => c.query(`INSERT INTO ${r.table} (tenant_id, ${entries.map(([k]) => snake(k)).join(", ")}) VALUES ($1, ${entries.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`, [p.tenantId, ...entries.map(([, v]) => v)]))).rows[0]);
    });
    app.patch(`${base}/:id`, { config, schema: { tags, summary: `${r.title}: Eintrag ändern; verlangt If-Match`, params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: r.fields } } }, async (req, reply) => {
      const body = req.body as Record<string, unknown>;
      await db.asPrincipal(requirePrincipal(req), async (c) => {
        const row = (await c.query(`SELECT * FROM ${r.table} WHERE id = $1 FOR UPDATE`, [idOf(req)])).rows[0];
        if (!row) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], row.version);
        check(r.path, { ...Object.fromEntries(columns.map((f) => [f, row[snake(f)]])), ...body });
        await patch(c, r.table, idOf(req), body);
      });
      return reply.code(204).send();
    });
  }
  app.post("/api/v1/privacy/processing/:id/review", { config, schema: { tags, summary: "Verarbeitungstätigkeit als geprüft kennzeichnen; nächste Prüfung in einem Jahr. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const row = (await c.query("SELECT version, purpose, legal_basis, data_categories, data_subjects, role FROM doc_processing WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      const missing = ["purpose", "data_categories", "data_subjects", ...(row.role === "controller" ? ["legal_basis"] : [])].filter((f) => !row[f].trim());
      if (missing.length) throw validationError(missing.map((f) => ({ field: camel(f), code: "REQUIRED" })));
      await c.query(`UPDATE doc_processing SET status = 'active', reviewed_on = (now() AT TIME ZONE 'Europe/Berlin')::date, next_review_on = ((now() AT TIME ZONE 'Europe/Berlin')::date + interval '1 year')::date, reviewed_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1`, [idOf(req)]);
    });
    return reply.code(204).send();
  });
  app.put("/api/v1/privacy/processing/:id/processors", { config, schema: { tags, summary: "Beteiligte Unterauftragsverarbeiter festlegen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["ids"], properties: { ids: { type: "array", maxItems: 100, items: uuid } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), ids = [...new Set((req.body as { ids: string[] }).ids)];
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version FROM doc_processing WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("DELETE FROM doc_processing_processor WHERE processing_id = $1 AND processor_id <> ALL($2)", [idOf(req), ids]);
      await c.query("INSERT INTO doc_processing_processor (tenant_id, processing_id, processor_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, idOf(req), ids]);
      await c.query("UPDATE doc_processing SET name = name WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });

  // ── Vorlagen ──
  app.get("/api/v1/privacy/papers", { config, schema: { tags, summary: "Bearbeitbare Vorlagen; keine Rechtsberatung" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${PAPER} WHERE x.kind = 'template' ORDER BY x.position`)).rows })));
  app.post("/api/v1/privacy/papers/:id/file", { config, schema: { tags, summary: "Als PDF im Dokumentenbestand ablegen; jede Ablage ist eine neue Fassung. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const paper = await lock(c, "doc_paper", idOf(req), req.headers["if-match"]);
      if (paper.kind !== "template") throw new AppError(404, "NOT_FOUND");
      const seller = await loadSeller(c, p, null), gaps = paper.body.includes("[AUSFÜLLEN"), pdf = createPdf(paper.title, seller.name, new Date());
      pdf.paragraph(seller.name, { size: 9, color: "#475569" });
      pdf.paragraph(paper.title, { bold: true, size: 16 });
      pdf.paragraph(`${paper.hint} · Stand ${today().split("-").reverse().join(".")}`, { color: "#475569" });
      pdf.paragraph("Aus einer Vorlage erstellt. Die Vorlage ersetzt keine Rechtsberatung.", { color: "#475569" });
      pdf.doc.moveDown();
      markdownToPdf(pdf, paper.body);
      const filed = await fileGenerated(c, p, stores, storage, paper.document_id, { title: paper.title, classKey: "privacy", keywords: ["Vorlage"] }, `${paper.title}.pdf`, await pdf.finish(seller, gaps ? "ENTWURF – offene Angaben" : null), gaps ? "Mit offenen Angaben" : "");
      await c.query("UPDATE doc_paper SET document_id = $2 WHERE id = $1", [paper.id, filed.id]);
      return filed;
    }));
  });

  // ── Betroffenenanfragen ──
  app.get("/api/v1/privacy/requests", { config, schema: { tags, summary: "Betroffenenanfragen, offene nach Frist zuerst" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${REQUEST} ORDER BY (x.status = 'open') DESC, CASE WHEN x.status = 'open' THEN x.due_on END, x.created_at DESC LIMIT 500`)).rows })));
  app.post("/api/v1/privacy/requests", {
    config, schema: { tags, summary: "Anfrage aufnehmen; die Frist ergibt sich aus dem Eingang", body: { type: "object", additionalProperties: false, required: ["kind", "personName", "receivedOn", "channel"], properties: { kind: oneOf(["access", "rectification", "erasure", "restriction", "portability", "objection"]), personName: required(200), email: string(200), receivedOn: day, channel: oneOf(CHANNELS), description: string(5000), assigneeId: optionalUuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { kind: string; personName: string; email?: string; receivedOn: string; channel: string; description?: string; assigneeId?: string | null };
    if (b.receivedOn > today()) throw validationError([{ field: "receivedOn", code: "INVALID_VALUE" }]);
    if (b.email && !isEmail(b.email)) throw validationError([{ field: "email", code: "INVALID_EMAIL" }]);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const row = (await c.query(
        `INSERT INTO doc_request (tenant_id, number, kind, person_name, email, channel, description, received_on, due_on, assignee_id) VALUES ($3,$4,$5,$6,$7,$8,$9,$1::date,${DUE},$10) RETURNING id, number`,
        [b.receivedOn, 1, p.tenantId, await nextNumber(c, "doc_request"), b.kind, b.personName.trim(), b.email ?? "", b.channel, b.description ?? "", b.assigneeId ?? p.userId])).rows[0];
      await note(c, p, "request_id", row.id, "status", "Anfrage aufgenommen");
      return row;
    }));
  });
  app.get("/api/v1/privacy/requests/:id", { config, schema: { tags, summary: "Anfrage mit Verlauf, Exporten und zugeordneter Person", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const row = (await c.query(`${REQUEST} WHERE x.id = $1`, [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return {
      ...row,
      person: (await c.query(
        `SELECT (SELECT trim(first_name || ' ' || last_name) FROM contact WHERE id = $1) AS contact, (SELECT display_name FROM app_user WHERE id = $2) AS "user", (SELECT name FROM business_partner WHERE id = $3) AS partner`, [row.contactId, row.userId, row.partnerId])).rows[0],
      events: (await c.query(`SELECT id, kind, body, actor_name AS "actorName", created_at AS "createdAt" FROM doc_case_event WHERE request_id = $1 ORDER BY created_at DESC, id`, [row.id])).rows,
      exports: (await c.query(`${EXPORT} WHERE e.request_id = $1 ORDER BY e.created_at DESC`, [row.id])).rows,
    };
  }));
  app.patch("/api/v1/privacy/requests/:id", {
    config, schema: { tags, summary: "Zuordnung, Beschreibung und Zuständigkeit ändern; verlangt If-Match. Eine neue Zuordnung verlangt eine neue Identitätsprüfung", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { personName: required(200), email: string(200), contactId: optionalUuid, userId: optionalUuid, partnerId: optionalUuid, description: string(5000), assigneeId: optionalUuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { partnerId, ...b } = req.body as { personName?: string; email?: string; contactId?: string | null; userId?: string | null; partnerId?: string | null; description?: string; assigneeId?: string | null };
    if (b.email && !isEmail(b.email)) throw validationError([{ field: "email", code: "INVALID_EMAIL" }]);
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_request", idOf(req), req.headers["if-match"]);
      const person = { contact_id: b.contactId, user_id: b.userId, person_partner_id: partnerId, email: b.email };
      const changed = Object.entries(person).some(([k, v]) => v !== undefined && v !== row[k]);
      if (changed && row.erased_at) throw new AppError(409, "DOC_IMMUTABLE");
      for (const [table, id] of [["contact", b.contactId], ["app_user", b.userId], ["business_partner", partnerId]] as const)
        if (id && !(await c.query(`SELECT 1 FROM ${table} WHERE id = $1 ${table === "business_partner" ? "AND kind = 'person'" : ""}`, [id])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      await patch(c, "doc_request", row.id, { ...b, personPartnerId: partnerId, ...(changed && row.identity_status === "verified" ? { identityStatus: "open", identityMethod: "", identityByName: "", identityAt: null } : {}) });
      if (changed) await note(c, p, "request_id", row.id, "identity", "Zuordnung zur Person geändert");
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/privacy/persons", { config, schema: { tags, summary: "Personen im Bestand suchen: Ansprechpartner, Benutzer und Geschäftspartner, die Personen sind", querystring: { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 2, maxLength: 200 } } } } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(
      `SELECT * FROM (
         SELECT 'contact' AS type, k.id, trim(k.first_name || ' ' || k.last_name) AS name, k.email, b.name AS info FROM contact k JOIN business_partner b ON b.id = k.partner_id
         UNION ALL SELECT 'user', u.id, u.display_name, u.email, coalesce(b.name, '') FROM app_user u JOIN membership m ON m.user_id = u.id LEFT JOIN business_partner b ON b.id = m.partner_id
         UNION ALL SELECT 'partner', id, name, email, number FROM business_partner WHERE kind = 'person') x
       WHERE position(lower($1) IN lower(name || ' ' || email)) > 0 ORDER BY name, type LIMIT 50`, [(req.query as { q: string }).q.trim()])).rows })));
  app.post("/api/v1/privacy/requests/:id/identity", {
    config, schema: { tags, summary: "Identitätsprüfung dokumentieren (Art. 12 Abs. 6); keine Ausweiskopien ablegen. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["status", "method"], properties: { status: oneOf(["verified", "doubtful"]), method: { type: "string", minLength: 5, maxLength: 500 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { status: string; method: string };
    await db.asPrincipal(p, async (c) => {
      await lock(c, "doc_request", idOf(req), req.headers["if-match"]);
      await c.query("UPDATE doc_request SET identity_status = $2, identity_method = $3, identity_at = now(), identity_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [idOf(req), b.status, b.method.trim()]);
      await note(c, p, "request_id", idOf(req), "identity", `${b.status === "verified" ? "Identität bestätigt" : "Zweifel an der Identität"}: ${b.method.trim()}`);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/privacy/requests/:id/extend", {
    config, schema: { tags, summary: "Frist um höchstens zwei Monate verlängern (Art. 12 Abs. 3); die Person ist innerhalb des ersten Monats zu unterrichten. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["months", "reason"], properties: { months: { type: "integer", minimum: 1, maximum: 2 }, reason: { type: "string", minLength: 5, maxLength: 1000 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { months: number; reason: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_request", idOf(req), req.headers["if-match"]);
      const { late, first } = (await c.query("SELECT due_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS late, extended_on IS NULL AS first FROM doc_request WHERE id = $1", [row.id])).rows[0];
      if (late || !first) throw new AppError(409, "TRANSITION_INVALID");
      await c.query(`UPDATE doc_request SET due_on = (received_on + make_interval(months => $1))::date, extended_on = (now() AT TIME ZONE 'Europe/Berlin')::date, extension_reason = $2 WHERE id = $3`, [1 + b.months, b.reason.trim(), row.id]);
      await note(c, p, "request_id", row.id, "deadline", `Frist um ${b.months} Monat(e) verlängert: ${b.reason.trim()}`);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/privacy/requests/:id/preview", { config, schema: { tags, summary: "Vorschau: was gelöscht, anonymisiert oder aufbewahrt wird, mit Grund und Frist", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const row = (await c.query("SELECT * FROM doc_request WHERE id = $1", [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return { value: await erasurePlan(c, subjectOf(row)) };
  }));
  const ready = (row: { identity_status: string; contact_id: string | null; user_id: string | null; person_partner_id: string | null; email: string }) => {
    if (row.identity_status !== "verified" || !(row.contact_id || row.user_id || row.person_partner_id || row.email)) throw new AppError(409, "DOC_IDENTITY");
  };
  app.post("/api/v1/privacy/requests/:id/export", { config: { ...config, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags, summary: "Auskunft zusammenstellen (ZIP mit Übersicht); verlangt bestätigte Identität. Vor der Herausgabe auf Daten anderer Personen prüfen", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(202).send(await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM doc_request WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      if (row.status !== "open") throw new AppError(409, "DOC_CASE_CLOSED");
      ready(row);
      const x = (await c.query("INSERT INTO doc_export (tenant_id, kind, request_id, created_by) VALUES ($1,'person',$2,$3) RETURNING id", [p.tenantId, row.id, p.userId])).rows[0];
      await enqueue(c, p.tenantId, "doc.export", `doc.export:${x.id}`, x.id, { id: x.id }, 3);
      await note(c, p, "request_id", row.id, "export", "Auskunft angefordert");
      return x;
    }));
  });
  app.post("/api/v1/privacy/requests/:id/erase", {
    config, schema: { tags, summary: "Löschen und anonymisieren wie in der Vorschau; nicht umkehrbar. Verlangt bestätigte Identität und If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["confirm"], properties: { confirm: { type: "string", description: "Nummer der Anfrage zur Bestätigung", maxLength: 40 } } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { result, id } = await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_request", idOf(req), req.headers["if-match"]);
      if (row.kind !== "erasure" || row.erased_at) throw new AppError(409, "TRANSITION_INVALID");
      ready(row);
      if ((req.body as { confirm: string }).confirm.trim() !== row.number) throw validationError([{ field: "confirm", code: "INVALID_VALUE" }]);
      const done = await erasePerson(p, c, subjectOf(row));
      await c.query("UPDATE doc_request SET erasure = $2, erased_at = now(), email_key = $3, erased_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [row.id, JSON.stringify(done.lines), emailKey(row.email, p.tenantId, base)]);
      await note(c, p, "request_id", row.id, "erasure", `Löschung ausgeführt: ${done.lines.filter((l) => l.treatment !== "keep").length} Bereiche bearbeitet, ${done.lines.filter((l) => l.treatment === "keep").length} aufbewahrt`);
      return { result: done, id: row.id as string };
    });
    // Konten gehören keinem einzelnen Mandanten; eigene Verbindung nach dem Abschluss
    if (result.account && !(await anonymiseAccount(db, p, result.account))) {
      for (const l of result.lines) if (l.key === "user") { l.treatment = "keep"; l.reason = "shared"; }
      await db.asPrincipal(p, (c) => c.query("UPDATE doc_request SET erasure = $2 WHERE id = $1", [id, JSON.stringify(result.lines)]));
    }
    return { value: result.lines };
  });
  app.post("/api/v1/privacy/requests/:id/close", {
    config, schema: { tags, summary: "Anfrage mit Ergebnis abschließen; danach unveränderlich. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["status", "answer"], properties: { status: oneOf(["answered", "rejected", "withdrawn"]), answer: { type: "string", minLength: 5, maxLength: 5000 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { status: string; answer: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_request", idOf(req), req.headers["if-match"]);
      if (b.status === "answered" && row.identity_status !== "verified") throw new AppError(409, "DOC_IDENTITY");
      await note(c, p, "request_id", row.id, "status", { answered: "Beantwortet", rejected: "Abgelehnt", withdrawn: "Zurückgezogen" }[b.status]!);
      // Der Name hat nach einer Löschung keinen Zweck mehr; Nummer und Protokoll bleiben als Nachweis
      const gone = b.status === "answered" && row.kind === "erasure" && row.erased_at;
      await c.query(`UPDATE doc_request SET status = $2, answer = $3, closed_at = now(), closed_by_name = (SELECT display_name FROM app_user WHERE id = current_actor())${gone ? ", person_name = 'Gelöschte Person', email = '', description = ''" : ""} WHERE id = $1`, [row.id, b.status, b.answer.trim()]);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/privacy/erasures", { config, schema: { tags, summary: "Löschliste nur mit Kennungen: nach dem Einspielen einer Datensicherung erneut anzuwenden", querystring: { type: "object", additionalProperties: false, properties: { since: day } } } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({
      persons: (await c.query(`SELECT number, contact_id AS "contactId", user_id AS "userId", person_partner_id AS "partnerId", erased_at AS "erasedAt" FROM erasure_list WHERE erased_at >= coalesce($1::date, '-infinity') ORDER BY erased_at`, [(req.query as { since?: string }).since ?? null])).rows,
      documents: (await c.query(`SELECT i.source, i.source_id AS "sourceId", i.number, i.finished_at AS "erasedAt" FROM doc_deletion_item i WHERE i.result = 'deleted' AND i.finished_at >= coalesce($1::date, '-infinity') ORDER BY i.finished_at`, [(req.query as { since?: string }).since ?? null])).rows,
    })));

  // ── Vorfälle ──
  const incident = {
    title: required(200), description: string(10000), role: oneOf(["controller", "processor"]), occurredAt: optionalInstant, knownAt: instant, categories: { type: "array", maxItems: 3, uniqueItems: true, items: oneOf(["confidentiality", "integrity", "availability"]) },
    affectedGroups: string(1000), affectedCount: { type: ["integer", "null"], minimum: 0 }, dataCategories: string(1000), consequences: string(5000), measures: string(5000), risk: oneOf(["unknown", "none", "risk", "high"]), assigneeId: optionalUuid,
  };
  const timeCheck = (known: string | Date | undefined, occurred: string | Date | null | undefined) => {
    if (known && Number(new Date(known)) > Date.now() + 60_000) throw validationError([{ field: "knownAt", code: "INVALID_VALUE" }]);
    if (known && occurred && new Date(occurred) > new Date(known)) throw validationError([{ field: "occurredAt", code: "INVALID_VALUE" }]);
  };
  app.get("/api/v1/privacy/incidents", { config, schema: { tags, summary: "Datenschutzvorfälle, offene nach Meldefrist zuerst" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${INCIDENT} ORDER BY (x.status = 'open') DESC, CASE WHEN x.status = 'open' THEN x.deadline_at END, x.created_at DESC LIMIT 500`)).rows })));
  app.post("/api/v1/privacy/incidents", { config, schema: { tags, summary: "Vorfall aufnehmen; ab Kenntnis laufen 72 Stunden", body: { type: "object", additionalProperties: false, required: ["title", "knownAt", "role"], properties: incident } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Record<string, unknown> & { knownAt: string; occurredAt?: string | null };
    timeCheck(b.knownAt, b.occurredAt);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const entries = Object.entries({ assigneeId: p.userId, ...b });
      const row = (await c.query(
        `INSERT INTO doc_incident (tenant_id, number, deadline_at, ${entries.map(([k]) => snake(k)).join(", ")}) VALUES ($1, $2, $3::timestamptz + interval '72 hours', ${entries.map((_, i) => `$${i + 4}`).join(", ")}) RETURNING id, number, deadline_at AS "deadlineAt"`,
        [p.tenantId, await nextNumber(c, "doc_incident"), b.knownAt, ...entries.map(([, v]) => v)])).rows[0];
      await note(c, p, "incident_id", row.id, "status", "Vorfall aufgenommen");
      await notifyDocs(c, p.tenantId, "privacy.manage", "doc_privacy", `doc-incident:${row.id}`, { number: row.number, title: String(b.title), route: `privacy-incidents/${row.id}`, reason: "incident" });
      return row;
    }));
  });
  app.get("/api/v1/privacy/incidents/:id", { config, schema: { tags, summary: "Vorfall mit Verlauf", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const row = (await c.query(`${INCIDENT} WHERE x.id = $1`, [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return { ...row, events: (await c.query(`SELECT id, kind, body, actor_name AS "actorName", created_at AS "createdAt" FROM doc_case_event WHERE incident_id = $1 ORDER BY created_at DESC, id`, [row.id])).rows };
  }));
  app.patch("/api/v1/privacy/incidents/:id", { config, schema: { tags, summary: "Angaben zum Vorfall ergänzen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: incident } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Record<string, unknown> & { knownAt?: string; occurredAt?: string | null };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_incident", idOf(req), req.headers["if-match"]);
      timeCheck(b.knownAt ?? row.known_at, b.occurredAt === undefined ? row.occurred_at : b.occurredAt);
      const moved = b.knownAt !== undefined && Number(new Date(b.knownAt)) !== Number(row.known_at);
      await patch(c, "doc_incident", row.id, moved ? { ...b, deadlineAt: new Date(Number(new Date(b.knownAt!)) + 72 * 3_600_000).toISOString() } : { ...b, knownAt: undefined });
      if (moved) await note(c, p, "incident_id", row.id, "deadline", "Zeitpunkt der Kenntnis geändert; Meldefrist neu berechnet");
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/privacy/incidents/:id/decision", {
    config, schema: {
      tags, summary: "Meldeentscheidung mit Begründung; auch die Entscheidung gegen eine Meldung ist festzuhalten (Art. 33 Abs. 5). Verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["decision", "reason", "notifySubjects", "subjectsReason"], properties: { decision: oneOf(["report", "no_report"]), reason: { type: "string", minLength: 5, maxLength: 5000 }, notifySubjects: oneOf(["yes", "no"]), subjectsReason: string(5000) } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { decision: string; reason: string; notifySubjects: string; subjectsReason: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_incident", idOf(req), req.headers["if-match"]);
      if (row.risk === "unknown") throw validationError([{ field: "risk", code: "REQUIRED" }]);
      if (row.reported_at && b.decision !== "report") throw new AppError(409, "TRANSITION_INVALID");
      if (b.notifySubjects === "no" && b.subjectsReason.trim().length < 5) throw validationError([{ field: "subjectsReason", code: "REQUIRED" }]);
      await c.query("UPDATE doc_incident SET decision = $2, decision_reason = $3, notify_subjects = $4, subjects_reason = $5, decided_at = now(), decided_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [row.id, b.decision, b.reason.trim(), b.notifySubjects, b.subjectsReason.trim()]);
      await note(c, p, "incident_id", row.id, "decision", `${b.decision === "report" ? "Meldung an die Aufsicht" : "Keine Meldung"}: ${b.reason.trim()} · Betroffene ${b.notifySubjects === "yes" ? "werden benachrichtigt" : `werden nicht benachrichtigt: ${b.subjectsReason.trim()}`}`);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/privacy/incidents/:id/reported", {
    config, schema: { tags, summary: "Erfolgte Meldung oder Benachrichtigung eintragen; das System meldet nicht selbst. Nach Fristende mit Begründung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["target", "at"], properties: { target: oneOf(["authority", "subjects"]), at: instant, reference: string(200), lateReason: string(2000) } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { target: string; at: string; reference?: string; lateReason?: string };
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_incident", idOf(req), req.headers["if-match"]), at = new Date(b.at);
      if (at < row.known_at || Number(at) > Date.now() + 60_000) throw validationError([{ field: "at", code: "INVALID_VALUE" }]);
      if (b.target === "authority") {
        if (row.decision !== "report") throw new AppError(409, "TRANSITION_INVALID");
        if (at > row.deadline_at && !b.lateReason?.trim()) throw validationError([{ field: "lateReason", code: "REQUIRED" }]);
        await c.query("UPDATE doc_incident SET reported_at = $2, report_reference = $3, late_reason = $4 WHERE id = $1", [row.id, at, b.reference ?? "", b.lateReason?.trim() ?? ""]);
      } else {
        if (row.notify_subjects !== "yes") throw new AppError(409, "TRANSITION_INVALID");
        await c.query("UPDATE doc_incident SET subjects_notified_at = $2 WHERE id = $1", [row.id, at]);
      }
      await note(c, p, "incident_id", row.id, "status", b.target === "authority" ? `Gemeldet${b.reference ? `, Aktenzeichen ${b.reference}` : ""}${b.lateReason?.trim() ? `, verspätet: ${b.lateReason.trim()}` : ""}` : "Betroffene benachrichtigt");
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/privacy/incidents/:id/close", { config, schema: { tags, summary: "Vorfall abschließen, sobald Risiko, Meldung und Benachrichtigung entschieden und ausgeführt sind; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const row = await lock(c, "doc_incident", idOf(req), req.headers["if-match"]);
      if (row.risk === "unknown" || row.decision === "open" || (row.decision === "report" && !row.reported_at) || row.notify_subjects === "open" || (row.notify_subjects === "yes" && !row.subjects_notified_at)) throw new AppError(409, "DOC_INCIDENT_OPEN");
      await note(c, p, "incident_id", row.id, "status", "Vorfall abgeschlossen");
      await c.query("UPDATE doc_incident SET status = 'closed', closed_at = now() WHERE id = $1", [row.id]);
    });
    return reply.code(204).send();
  });
  for (const [path, target, table] of [["requests", "request_id", "doc_request"], ["incidents", "incident_id", "doc_incident"]] as const)
    app.post(`/api/v1/privacy/${path}/:id/notes`, { config, schema: { tags, summary: "Vermerk anfügen; bleibt unveränderlich", params: idParams, body: { type: "object", additionalProperties: false, required: ["body"], properties: { body: required(5000) } } } }, async (req, reply) => {
      const p = requirePrincipal(req);
      await db.asPrincipal(p, async (c) => {
        if (!(await c.query(`SELECT 1 FROM ${table} WHERE id = $1`, [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
        await note(c, p, target, idOf(req), "note", (req.body as { body: string }).body);
      });
      return reply.code(201).send({});
    });

  // ── Einwilligungen ──
  app.get("/api/v1/privacy/consents", { config, schema: { tags, summary: "Einwilligungen mit Wortlaut und Nachweis" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${CONSENT} ORDER BY x.withdrawn_on IS NOT NULL, x.granted_on DESC, x.id LIMIT 1000`)).rows })));
  app.post("/api/v1/privacy/consents", {
    config, schema: { tags, summary: "Einwilligung festhalten (Art. 7 Abs. 1)", body: { type: "object", additionalProperties: false, required: ["personName", "purpose", "wording", "channel", "grantedOn"], properties: { partnerId: optionalUuid, contactId: optionalUuid, personName: required(200), email: string(200), purpose: required(300), wording: required(5000), channel: oneOf([...CHANNELS, "web"]), evidence: string(1000), grantedOn: day } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Record<string, string | null>;
    if (b.grantedOn! > today()) throw validationError([{ field: "grantedOn", code: "INVALID_VALUE" }]);
    if (b.email && !isEmail(b.email)) throw validationError([{ field: "email", code: "INVALID_EMAIL" }]);
    const entries = Object.entries(b);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      if (b.contactId && !(await c.query("SELECT 1 FROM contact WHERE id = $1 AND partner_id = $2", [b.contactId, b.partnerId ?? null])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
      return (await c.query(`INSERT INTO doc_consent (tenant_id, ${entries.map(([k]) => snake(k)).join(", ")}) VALUES ($1, ${entries.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`, [p.tenantId, ...entries.map(([, v]) => v)])).rows[0];
    }));
  });
  app.post("/api/v1/privacy/consents/:id/withdraw", { config, schema: { tags, summary: "Widerruf eintragen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["on", "channel"], properties: { on: day, channel: oneOf([...CHANNELS, "web"]) } } } }, async (req, reply) => {
    const b = req.body as { on: string; channel: string };
    if (b.on > today()) throw validationError([{ field: "on", code: "INVALID_VALUE" }]);
    await db.asPrincipal(requirePrincipal(req), async (c) => { await lock(c, "doc_consent", idOf(req), req.headers["if-match"]); await c.query("UPDATE doc_consent SET withdrawn_on = $2, withdrawn_channel = $3 WHERE id = $1", [idOf(req), b.on, b.channel]); });
    return reply.code(204).send();
  });
}

/** Eine Übermittlung ins Drittland braucht eine Grundlage, ein aktiver Dienstleister einen Vertrag. */
function check(path: string, x: Record<string, unknown>) {
  if (path !== "processors" || x.status !== "active") return;
  const issues = [];
  if (x.thirdCountry && !x.transferBasis) issues.push({ field: "transferBasis", code: "REQUIRED" });
  if (!x.contractSignedOn) issues.push({ field: "contractSignedOn", code: "REQUIRED" });
  if (issues.length) throw validationError(issues);
}

/** Erinnert an ablaufende Fristen: Anfragen 7 und 2 Tage vorher und danach, Vorfälle 24 und 6 Stunden vorher und danach. */
export async function remindPrivacy(c: Client, job: Job) {
  for (const r of (await c.query(`SELECT id, number, due_on - (now() AT TIME ZONE 'Europe/Berlin')::date AS left, due_on::text AS due FROM doc_request WHERE status = 'open'`)).rows) {
    const step = r.left < 0 ? "late" : r.left <= 2 ? "2" : r.left <= 7 ? "7" : "";
    if (step) await notifyDocs(c, job.tenant_id, "privacy.manage", "doc_privacy", `doc-request:${r.id}:${r.due}:${step}`, { number: r.number, title: "", route: `privacy-requests/${r.id}`, reason: step === "late" ? "request_late" : "request_due" });
  }
  for (const i of (await c.query(`SELECT id, number, title, extract(epoch FROM deadline_at - now()) / 3600 AS left FROM doc_incident WHERE status = 'open' AND reported_at IS NULL AND decision <> 'no_report'`)).rows) {
    const left = Number(i.left), step = left < 0 ? "late" : left <= 6 ? "6" : left <= 24 ? "24" : "";
    if (step) await notifyDocs(c, job.tenant_id, "privacy.manage", "doc_privacy", `doc-incident:${i.id}:${step}`, { number: i.number, title: i.title, route: `privacy-incidents/${i.id}`, reason: step === "late" ? "incident_late" : "incident_due" });
  }
}
export { PAPER };
