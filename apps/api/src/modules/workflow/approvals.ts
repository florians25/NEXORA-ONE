import type { FastifyInstance } from "fastify";
import { canDecideChange, isDecimal } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";

const tags = ["approvals"], staff = { permission: "tenant.read" };
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
const DOCUMENTS = ["quote", "purchase_order", "supplier_invoice"] as const;
type Document = (typeof DOCUMENTS)[number];
const RIGHTS: Record<Document, { read: string; write: string }> = { quote: { read: "sales.read", write: "sales.write" }, purchase_order: { read: "purchase.read", write: "purchase.write" }, supplier_invoice: { read: "purchase.read", write: "purchase.write" } };

const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
const REQUEST = `SELECT r.id, r.version, r.object, r.record_id AS "recordId", r.number, r.title, r.value::text AS value, r.measure, r.requester_id AS "requesterId", r.requester_name AS "requesterName", r.status, r.created_at AS "createdAt", r.decided_at AS "decidedAt", r.run_id AS "runId", p.name AS "policyName",
    s.id AS "stageId", s.name AS "stageName", s.position AS "stagePosition", s.due_at AS "dueAt", s.escalated_at AS "escalatedAt", (SELECT count(*)::int FROM approval_request_stage x WHERE x.request_id = r.id) AS stages,
    s.id IS NOT NULL AND EXISTS (SELECT 1 FROM approval_deciders(s.id) d WHERE d.user_id = current_actor()) AS "canDecide"
  FROM approval_request r JOIN approval_policy p ON p.id = r.policy_id LEFT JOIN approval_request_stage s ON s.request_id = r.id AND s.status = 'active'`;

/** Verlauf einer Anfrage: Stufen, Berechtigte, Entscheidungen */
async function details(c: Client, id: string) {
  return {
    stages: (await c.query(
      `SELECT s.id, s.position, s.name, s.status, s.approver, s.due_at AS "dueAt", s.escalated_at AS "escalatedAt", CASE WHEN s.status = 'active' THEN ARRAY(SELECT u.display_name FROM approval_deciders(s.id) d JOIN app_user u ON u.id = d.user_id ORDER BY 1) ELSE '{}' END AS deciders,
        d.approved, d.user_name AS "userName", d.on_behalf_name AS "onBehalfName", d.note, d.created_at AS "decidedAt"
       FROM approval_request_stage s LEFT JOIN approval_decision d ON d.stage_id = s.id WHERE s.request_id = $1 ORDER BY s.position`, [id])).rows,
  };
}
/** Fordert die Kette eines Belegs an, wenn sie gilt und noch nichts Gültiges vorliegt. Liefert die Kennung oder null. */
export async function requestDocumentApproval(c: Client, object: Document, id: string, requesterId: string | null): Promise<string | null> {
  const { policy, granted } = (await c.query("SELECT approval_required($1, $2) AS policy, approval_granted($1, $2) AS granted", [object, id])).rows[0];
  if (!policy || granted) return null;
  const open = (await c.query("SELECT id FROM approval_request WHERE record_id = $1 AND status = 'pending' AND run_id IS NULL", [id])).rows[0];
  // Nach einer Änderung am Beleg ersetzt die neue Anfrage die alte
  if (open) await c.query("SELECT cancel_approval($1)", [open.id]);
  return (await c.query("SELECT open_approval($1,$2,$3,'',$4,NULL,'',NULL) AS id", [policy, object, id, requesterId])).rows[0].id;
}

/** Was auf die Entscheidung dieser Person wartet: Genehmigungsketten und Belege mit eigener Freigabe */
export async function pendingDecisions(c: Client, p: Principal): Promise<{ chain: Record<string, unknown>[]; documents: Record<string, unknown>[] }> {
  const chain = (await c.query(`${REQUEST} WHERE r.status = 'pending' AND s.id IS NOT NULL AND EXISTS (SELECT 1 FROM approval_deciders(s.id) d WHERE d.user_id = current_actor()) ORDER BY s.due_at NULLS LAST, r.created_at`)).rows;
  // Vorhandene Genehmigungen bleiben an ihrem Beleg; hier stehen nur Verweise
  const documents: Record<string, unknown>[] = [], add = (kind: string, rows: Record<string, unknown>[]) => documents.push(...rows.map((r) => ({ kind, ...r })));
  const may = (right: string) => p.permissions.has(right);
  if (may("ticket.approve") && may("ticket.internal")) add("ticket", (await c.query(`SELECT t.id, t.number, t.title, b.name AS partner, t.created_by_name AS "requesterName", t.created_at AS "createdAt", NULL AS value FROM task t JOIN business_partner b ON b.id = t.partner_id WHERE t.status = 'approval' ORDER BY t.created_at LIMIT 100`)).rows);
  if (may("change.approve")) {
    const rows = (await c.query(`SELECT x.id, x.number, x.title, x.type, x.status, x.approval, x.created_by_name AS "requesterName", x.created_at AS "createdAt", NULL AS value FROM change_request x WHERE x.approval = 'pending' ORDER BY x.created_at LIMIT 100`)).rows;
    add("change", rows.filter((r) => canDecideChange(r, p)).map(({ id, number, title, requesterName, createdAt, value }) => ({ id, number, title, requesterName, createdAt, value, partner: "" })));
  }
  if (may("purchase.approve")) {
    // Erst wenn eine eingerichtete Kette durchlaufen ist, wartet der Beleg auf die Freigabe im Einkauf
    add("purchase_order", (await c.query(`SELECT o.id, o.number, b.name AS title, b.name AS partner, o.created_by_name AS "requesterName", o.created_at AS "createdAt", o.net_total::text AS value FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id WHERE o.status = 'approval' AND approval_granted('purchase_order', o.id) ORDER BY o.created_at LIMIT 100`)).rows);
    add("supplier_invoice", (await c.query(`SELECT v.id, v.number, v.supplier_number AS title, b.name AS partner, v.created_by_name AS "requesterName", v.created_at AS "createdAt", v.net_total::text AS value FROM supplier_invoice v JOIN business_partner b ON b.id = v.supplier_id WHERE v.status IN ('received', 'review') AND approval_granted('supplier_invoice', v.id) ORDER BY v.created_at LIMIT 100`)).rows);
  }
  return { chain, documents };
}

export function approvalRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/approvals", { config: staff, schema: { tags, summary: "Zentrale Genehmigungen: eigene Aufgaben, eigene Anfragen oder alle", querystring: body({ view: { type: "string", enum: ["mine", "requested", "all"], default: "mine" }, status: { type: "string", enum: ["pending", "approved", "rejected", "cancelled"] } }) } }, async (req) => {
    const p = internal(requirePrincipal(req)), q = req.query as { view: "mine" | "requested" | "all"; status?: string };
    if (q.view === "all" && !p.permissions.has("workflow.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      if (q.view === "mine") return pendingDecisions(c, p);
      return { chain: (await c.query(`${REQUEST} WHERE ($1::uuid IS NULL OR r.requester_id = $1) AND ($2::text IS NULL OR r.status = $2) ORDER BY r.created_at DESC LIMIT 200`, [q.view === "requested" ? p.userId : null, q.status ?? null])).rows, documents: [] };
    });
  });
  const visible = async (c: Client, p: Principal, id: string) => {
    const r = (await c.query(`${REQUEST} WHERE r.id = $1`, [id])).rows[0];
    const involved = r && (r.canDecide || r.requesterId === p.userId || p.permissions.has("workflow.read") || (await c.query("SELECT 1 FROM approval_decision WHERE request_id = $1 AND user_id = $2", [id, p.userId])).rowCount);
    if (!involved) throw new AppError(404, "NOT_FOUND");
    return r;
  };
  app.get("/api/v1/approvals/:id", { config: staff, schema: { tags, summary: "Anfrage mit Stufen und Entscheidungen", params: idParams } }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => ({ ...(await visible(c, p, idOf(req))), ...(await details(c, idOf(req))) }));
  });
  app.post("/api/v1/approvals/:id/decision", { config: staff, schema: { tags, summary: "Aktive Stufe genehmigen oder ablehnen. Verlangt If-Match", params: idParams, body: body({ approved: { type: "boolean" }, note: { type: "string", maxLength: 2000 } }, ["approved"]) } }, async (req) => {
    const p = internal(requirePrincipal(req)), b = req.body as { approved: boolean; note?: string };
    if (!b.approved && !b.note?.trim()) throw validationError([{ field: "note", code: "REASON_REQUIRED" }]);
    return db.asPrincipal(p, async (c) => {
      const r = await visible(c, p, idOf(req));
      assertVersion(req.headers["if-match"], r.version);
      if (r.status !== "pending") throw new AppError(409, "STATE_INVALID");
      return { status: (await c.query("SELECT decide_approval($1,$2,$3,$4) AS s", [r.id, r.version, b.approved, b.note?.trim() ?? ""])).rows[0].s };
    });
  });
  app.post("/api/v1/approvals/:id/cancel", { config: staff, schema: { tags, summary: "Offene Anfrage zurückziehen: anfordernde Person oder Verwaltung der Abläufe", params: idParams } }, async (req, reply) => {
    const p = internal(requirePrincipal(req));
    await db.asPrincipal(p, async (c) => {
      const r = await visible(c, p, idOf(req));
      if (r.requesterId !== p.userId && !p.permissions.has("workflow.write")) throw new AppError(403, "FORBIDDEN");
      if (!(await c.query("SELECT cancel_approval($1) AS ok", [r.id])).rows[0].ok) throw new AppError(409, "STATE_INVALID");
    });
    return reply.code(204).send();
  });

  // ── Stand am Fachbeleg ──
  const target = { type: "object", required: ["object", "id"], properties: { object: { type: "string", enum: DOCUMENTS }, id: uuid } } as const;
  const access = (p: Principal, object: Document, right: "read" | "write") => { if (!internal(p).permissions.has(RIGHTS[object][right])) throw new AppError(403, "FORBIDDEN"); };
  app.get("/api/v1/approvals/document/:object/:id", { config: staff, schema: { tags, summary: "Genehmigungsstand eines Belegs", params: target } }, async (req) => {
    const p = requirePrincipal(req), t = req.params as { object: Document; id: string };
    access(p, t.object, "read");
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT approval_required($1, $2) IS NOT NULL AS required, approval_granted($1, $2) AS granted, (SELECT status FROM wf_record($1, $2)) AS status", [t.object, t.id])).rows[0];
      const last = (await c.query(`${REQUEST} WHERE r.record_id = $1 AND r.run_id IS NULL ORDER BY r.created_at DESC LIMIT 1`, [t.id])).rows[0];
      const settled = !{ quote: ["draft"], purchase_order: ["draft", "approval"], supplier_invoice: ["received", "review"] }[t.object].includes(s.status);
      return { required: s.required && !settled, granted: s.granted, canRequest: !settled && s.required && !s.granted && last?.status !== "pending" && (t.object !== "purchase_order" || s.status === "approval") && p.permissions.has(RIGHTS[t.object].write), request: last ? { ...last, ...(await details(c, last.id)) } : null };
    });
  });
  app.post("/api/v1/approvals/document/:object/:id", { config: staff, schema: { tags, summary: "Genehmigung eines Belegs anfordern", params: target } }, async (req, reply) => {
    const p = requirePrincipal(req), t = req.params as { object: Document; id: string };
    access(p, t.object, "write");
    const id = await db.asPrincipal(p, async (c) => {
      const r = (await c.query("SELECT status FROM wf_record($1, $2)", [t.object, t.id])).rows[0];
      if (!r) throw new AppError(404, "NOT_FOUND");
      if (!{ quote: ["draft"], purchase_order: ["approval"], supplier_invoice: ["received", "review"] }[t.object].includes(r.status)) throw new AppError(409, "STATE_INVALID");
      return requestDocumentApproval(c, t.object, t.id, p.userId);
    });
    if (!id) throw new AppError(409, "APPROVAL_NOT_NEEDED");
    return reply.code(201).send({ id });
  });

  // ── Ketten ──
  const nullable = { type: ["string", "null"], format: "uuid" } as const;
  const policyBody = body({
    name: { type: "string", minLength: 1, maxLength: 100 }, binding: { type: "string", enum: ["document", "workflow"] }, object: { type: ["string", "null"], enum: [...DOCUMENTS, null] }, measure: { type: "string", enum: ["amount", "discount"] }, active: { type: "boolean" },
    stages: { type: "array", minItems: 1, maxItems: 10, items: body({ name: { type: "string", minLength: 1, maxLength: 100 }, approver: { type: "string", enum: ["user", "role", "manager"] }, userId: nullable, roleId: nullable, minValue: { type: ["string", "null"], maxLength: 16 }, dueHours: { type: ["integer", "null"], minimum: 1, maximum: 8760 }, escalateUserId: nullable }, ["name", "approver"]) },
  }, ["name", "binding", "stages"]);
  interface Policy { name: string; binding: "document" | "workflow"; object?: Document | null; measure?: "amount" | "discount"; active?: boolean; stages: { name: string; approver: string; userId?: string | null; roleId?: string | null; minValue?: string | null; dueHours?: number | null; escalateUserId?: string | null }[] }
  const read = { permission: "workflow.read" }, write = { permission: "workflow.write" };
  app.get("/api/v1/approval-policies", { config: read, schema: { tags, summary: "Genehmigungsketten mit Stufen" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT p.id, p.version, p.name, p.binding, p.object, p.measure, p.active, (SELECT count(*)::int FROM approval_request r WHERE r.policy_id = p.id AND r.status = 'pending') AS pending,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'approver', s.approver, 'userId', s.user_id, 'roleId', s.role_id, 'minValue', s.min_value::text, 'dueHours', s.due_hours, 'escalateUserId', s.escalate_user_id,
        'who', coalesce((SELECT display_name FROM app_user u WHERE u.id = s.user_id), (SELECT key FROM role o WHERE o.id = s.role_id), ''), 'escalateTo', coalesce((SELECT display_name FROM app_user u WHERE u.id = s.escalate_user_id), '')) ORDER BY s.position), '[]') FROM approval_stage s WHERE s.policy_id = p.id) AS stages
      FROM approval_policy p ORDER BY NOT p.active, lower(p.name)`)).rows,
  })));
  const save = async (c: Client, p: Principal, b: Policy, id: string | null) => {
    const issues = [];
    if (!b.name.trim()) issues.push({ field: "name", code: "REQUIRED" });
    if (b.binding === "document" && !b.object) issues.push({ field: "object", code: "REQUIRED" });
    if (b.measure === "discount" && b.object !== "quote") issues.push({ field: "measure", code: "INVALID_VALUE" });
    for (const [i, s] of b.stages.entries()) {
      const at = (f: string) => `stages/${i}/${f}`;
      if (!s.name.trim()) issues.push({ field: at("name"), code: "REQUIRED" });
      if (s.approver === "user" && !s.userId) issues.push({ field: at("userId"), code: "REQUIRED" });
      if (s.approver === "role" && !s.roleId) issues.push({ field: at("roleId"), code: "REQUIRED" });
      if (s.minValue && (!isDecimal(s.minValue) || !/^\d{1,12}(\.\d{1,2})?$/.test(s.minValue))) issues.push({ field: at("minValue"), code: "INVALID_VALUE" });
      for (const [f, u] of [["userId", s.approver === "user" ? s.userId : null], ["escalateUserId", s.escalateUserId]] as const)
        if (u && !(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", [u])).rowCount) issues.push({ field: at(f), code: "INVALID_VALUE" });
      if (s.approver === "role" && s.roleId && !(await c.query("SELECT 1 FROM role WHERE id = $1 AND NOT external", [s.roleId])).rowCount) issues.push({ field: at("roleId"), code: "INVALID_VALUE" });
    }
    assertValid(issues);
    const values = [b.name.trim(), b.binding, b.binding === "document" ? b.object : null, b.measure ?? "amount", b.active ?? true];
    const row = id ? (await c.query("UPDATE approval_policy SET name = $2, binding = $3, object = $4, measure = $5, active = $6 WHERE id = $1 RETURNING id, version", [id, ...values])).rows[0]
      : (await c.query("INSERT INTO approval_policy (tenant_id, name, binding, object, measure, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, version", [p.tenantId, ...values])).rows[0];
    // Laufende Anfragen behalten ihre Stufen; geändert wird nur die Vorgabe für neue
    await c.query("DELETE FROM approval_stage WHERE policy_id = $1", [row.id]);
    for (const [i, s] of b.stages.entries())
      await c.query("INSERT INTO approval_stage (tenant_id, policy_id, position, name, approver, user_id, role_id, min_value, due_hours, escalate_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [p.tenantId, row.id, i + 1, s.name.trim(), s.approver, s.approver === "user" ? s.userId : null, s.approver === "role" ? s.roleId : null, s.minValue || null, s.dueHours ?? null, s.escalateUserId ?? null]);
    return row;
  };
  app.post("/api/v1/approval-policies", { config: write, schema: { tags, summary: "Genehmigungskette anlegen", body: policyBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => save(c, p, req.body as Policy, null)));
  });
  app.put("/api/v1/approval-policies/:id", { config: write, schema: { tags, summary: "Genehmigungskette ändern. Verlangt If-Match", params: idParams, body: policyBody } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version FROM approval_policy WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      return save(c, p, req.body as Policy, idOf(req));
    });
  });

  // ── Vertretung und Vorgesetzte ──
  app.get("/api/v1/approval-delegates", { config: staff, schema: { tags, summary: "Eigene Vertretungen; mit Verwaltungsrecht alle. Dazu die vorgesetzten Stellen" } }, async (req) => {
    const p = internal(requirePrincipal(req)), all = p.permissions.has("workflow.write");
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(`SELECT d.id, d.version, d.user_id AS "userId", a.display_name AS "userName", d.delegate_id AS "delegateId", b.display_name AS "delegateName", d.from_day::text AS "fromDay", d.to_day::text AS "toDay" FROM approval_delegate d JOIN app_user a ON a.id = d.user_id JOIN app_user b ON b.id = d.delegate_id
        WHERE $1 OR d.user_id = $2 OR d.delegate_id = $2 ORDER BY d.from_day DESC`, [all, p.userId])).rows,
      people: (await c.query(`SELECT a.id, a.display_name AS name, s.manager_id AS "managerId", m.display_name AS "managerName", coalesce(s.version, 0) AS version FROM agent a LEFT JOIN staff_manager s ON s.user_id = a.id LEFT JOIN app_user m ON m.id = s.manager_id WHERE a.active ORDER BY a.display_name`)).rows,
    }));
  });
  app.post("/api/v1/approval-delegates", { config: staff, schema: { tags, summary: "Vertretung eintragen: für sich selbst, mit Verwaltungsrecht auch für andere", body: body({ userId: uuid, delegateId: uuid, fromDay: day, toDay: day }, ["delegateId", "fromDay", "toDay"]) } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as { userId?: string; delegateId: string; fromDay: string; toDay: string }, user = b.userId ?? p.userId;
    if (user !== p.userId && !p.permissions.has("workflow.write")) throw new AppError(403, "FORBIDDEN");
    if (b.toDay < b.fromDay) throw validationError([{ field: "toDay", code: "INVALID_VALUE" }]);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      if (b.delegateId === user || (await c.query("SELECT 1 FROM agent WHERE id = ANY($1) AND active", [[user, b.delegateId]])).rowCount !== 2) throw validationError([{ field: "delegateId", code: "INVALID_VALUE" }]);
      return (await c.query("INSERT INTO approval_delegate (tenant_id, user_id, delegate_id, from_day, to_day) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, user, b.delegateId, b.fromDay, b.toDay])).rows[0];
    }));
  });
  app.delete("/api/v1/approval-delegates/:id", { config: staff, schema: { tags, summary: "Vertretung beenden", params: idParams } }, async (req, reply) => {
    const p = internal(requirePrincipal(req));
    await db.asPrincipal(p, async (c) => { if (!(await c.query("DELETE FROM approval_delegate WHERE id = $1 AND (user_id = $2 OR $3)", [idOf(req), p.userId, p.permissions.has("workflow.write")])).rowCount) throw new AppError(404, "NOT_FOUND"); });
    return reply.code(204).send();
  });
  app.put("/api/v1/staff-managers/:id", { config: { permission: "user.manage" }, schema: { tags, summary: "Vorgesetzte Stelle einer Person setzen oder entfernen. Verlangt If-Match", params: idParams, body: body({ managerId: nullable }, ["managerId"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), manager = (req.body as { managerId: string | null }).managerId, id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM staff_manager WHERE user_id = $1 FOR UPDATE", [id])).rows[0]?.version ?? 0);
      if (!manager) { await c.query("DELETE FROM staff_manager WHERE user_id = $1", [id]); return; }
      if (manager === id || (await c.query("SELECT 1 FROM agent WHERE id = ANY($1) AND active", [[id, manager]])).rowCount !== 2) throw validationError([{ field: "managerId", code: "INVALID_VALUE" }]);
      await c.query("INSERT INTO staff_manager (tenant_id, user_id, manager_id) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET manager_id = excluded.manager_id", [p.tenantId, id, manager]);
    });
    return reply.code(204).send();
  });
}
