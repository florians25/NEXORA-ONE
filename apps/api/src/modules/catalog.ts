import { askForDecision, orderReady } from "./communication/decisions.ts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { add, percentOf, taxRateOn, validateAnswers, validateForm, type Answers, type FormField, type Issue } from "@nexora/domain";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid, pickLang, validationError, type Lang } from "../errors.ts";
import { ODataService } from "../odata/service.ts";
import { requirePrincipal } from "./auth.ts";
import { today } from "./finance/base.ts";
import { smallBusinessOn } from "./finance/invoices.ts";
import { assertOnlineContract, isConsumer } from "./consumer.ts";
import { assertMay, assertVersion, found, idParams } from "./knowledge.ts";
import { model } from "./model.ts";
import { paged, pageQuery, pageSql } from "./rest.ts";
import { syncClocks } from "./sla.ts";

const uuid = { type: "string", format: "uuid" } as const;
const text = (maxLength: number) => ({ type: "string", maxLength }) as const;

export interface ServiceInput {
  name: string; summary?: string; description?: string; icon?: string; categoryId?: string | null; active?: boolean;
  visibility?: "internal" | "customers" | "selected"; partnerIds?: string[]; durationDays?: number | null;
  price?: string | null; priceNote?: string; pricePublic?: boolean; approvalCustomer?: boolean; approvalInternal?: boolean;
  form?: FormField[]; fulfillment?: { title: string; description?: string; assigneeId?: string | null }[];
}
const serviceBody = {
  type: "object", additionalProperties: false, required: ["name"],
  properties: {
    name: text(150), summary: text(300), description: text(10_000), icon: { type: "string", maxLength: 60, pattern: "^sap-icon://[a-z0-9-]+$" },
    categoryId: { type: ["string", "null"], format: "uuid" }, active: { type: "boolean" }, visibility: { type: "string", enum: ["internal", "customers", "selected"] },
    partnerIds: { type: "array", maxItems: 500, uniqueItems: true, items: uuid }, durationDays: { type: ["integer", "null"], minimum: 0, maximum: 3650 },
    // Geld nur als Zeichenkette, nie als Fließkommazahl
    price: { type: ["string", "null"], pattern: "^\\d{1,10}(\\.\\d{1,2})?$" }, priceNote: text(200), pricePublic: { type: "boolean" },
    approvalCustomer: { type: "boolean" }, approvalInternal: { type: "boolean" },
    form: { type: "array", maxItems: 40, items: { type: "object", additionalProperties: false, required: ["key", "label", "type"], properties: {
      key: text(40), label: text(150), type: text(20), required: { type: "boolean" }, help: text(300), options: { type: "array", maxItems: 50, items: text(100) },
      showIf: { type: ["object", "null"], additionalProperties: false, required: ["field", "equals"], properties: { field: text(40), equals: text(100) } } } } },
    fulfillment: { type: "array", maxItems: 30, items: { type: "object", additionalProperties: false, required: ["title"], properties: {
      title: text(200), description: text(1000), assigneeId: { type: ["string", "null"], format: "uuid" } } } },
  },
} as const;

export async function saveService(c: Client, p: Principal, input: ServiceInput, id: string | null, ifMatch?: string): Promise<string> {
  const current = id ? found((await c.query("SELECT version, form::text AS form, form_version FROM catalog_service WHERE id = $1 FOR UPDATE", [id])).rows[0]) : null;
  if (current) assertVersion(ifMatch, current.version);
  const form: FormField[] = (input.form ?? []).map((f) => ({
    key: f.key, label: f.label.trim(), type: f.type, required: f.required ?? false, help: (f.help ?? "").trim(),
    options: f.type === "select" ? (f.options ?? []).map((o) => o.trim()) : [], showIf: f.showIf ?? null,
  }));
  const tasks = (input.fulfillment ?? []).map((t) => ({ title: t.title.trim(), description: (t.description ?? "").trim(), assigneeId: t.assigneeId || null }));
  const issues: Issue[] = [...(input.name.trim() ? [] : [{ field: "name", code: "REQUIRED" } as Issue]), ...validateForm(form)];
  tasks.forEach((t, i) => { if (!t.title) issues.push({ field: `fulfillment/${i}/title`, code: "REQUIRED" }); });
  assertValid(issues);
  const assignees = [...new Set(tasks.map((t) => t.assigneeId).filter(Boolean))];
  if (assignees.length && (await c.query("SELECT count(*)::int AS n FROM agent WHERE id = ANY($1::uuid[]) AND active", [assignees])).rows[0].n !== assignees.length)
    throw new AppError(409, "REFERENCE_INVALID");
  // Neue Formularfassung nur bei inhaltlicher Änderung; jsonb ordnet Schlüssel um, daher kanonisch vergleichen
  const changedForm = current && !(await c.query("SELECT $1::jsonb = $2::jsonb AS same", [current.form, JSON.stringify(form)])).rows[0].same;
  const values = [
    input.categoryId ?? null, input.name.trim(), (input.summary ?? "").trim(), (input.description ?? "").trim(), input.icon || "sap-icon://product", input.active ?? false,
    input.visibility ?? "internal", input.durationDays ?? null, input.price ?? null, (input.priceNote ?? "").trim(), input.pricePublic ?? false,
    input.approvalCustomer ?? false, input.approvalInternal ?? false, JSON.stringify(form), (current?.form_version ?? 1) + (changedForm ? 1 : 0), JSON.stringify(tasks),
  ];
  const columns = ["category_id", "name", "summary", "description", "icon", "active", "visibility", "duration_days", "price", "price_note", "price_public",
    "approval_customer", "approval_internal", "form", "form_version", "fulfillment"];
  if (id) await c.query(`UPDATE catalog_service SET ${columns.map((n, i) => `${n} = $${i + 1}`).join(", ")} WHERE id = $${columns.length + 1}`, [...values, id]);
  else id = (await c.query(`INSERT INTO catalog_service (${columns.join(", ")}, tenant_id) VALUES (${[...columns, "t"].map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    [...values, p.tenantId])).rows[0].id as string;
  const partnerIds = input.partnerIds ?? [];
  await c.query("DELETE FROM catalog_audience WHERE service_id = $1 AND NOT partner_id = ANY($2::uuid[])", [id, partnerIds]);
  await c.query(`INSERT INTO catalog_audience (tenant_id, service_id, partner_id) SELECT $1, $2, x FROM unnest($3::uuid[]) x ON CONFLICT (tenant_id, service_id, partner_id) DO NOTHING`,
    [p.tenantId, id, partnerIds]);
  return id;
}

/** Spalten, die auch Kunden sehen dürfen. Preise nur, wenn ausdrücklich freigegeben. */
const serviceColumns = (p: Principal) => `s.id, s.category_id AS "categoryId", k.name AS category, s.name, s.summary, s.icon, s.duration_days AS "durationDays",
  ${p.partnerId ? "CASE WHEN s.price_public THEN s.price::text END" : "s.price::text"} AS price,
  ${p.partnerId ? "CASE WHEN s.price_public THEN s.price_note ELSE '' END" : "s.price_note"} AS "priceNote",
  s.approval_customer AS "approvalCustomer", s.approval_internal AS "approvalInternal"${p.partnerId ? "" : ', s.active, s.visibility'}`;
/** Verbraucher sehen Endpreise mit Umsatzsteuer (§ 3 PAngV), Unternehmer und das eigene Team Nettopreise. */
async function priced<T extends { price: string | null }>(c: Client, p: Principal, rows: T[]): Promise<(T & { priceBasis: "net" | "gross" | "final" })[]> {
  const day = today(), [small, consumer] = await elevated(c, p, async () => [await smallBusinessOn(c, day), p.partnerId ? await isConsumer(c, p.partnerId) : false] as const);
  return rows.map((r) => ({ ...r, priceBasis: small ? "final" : consumer ? "gross" : "net", price: r.price && consumer && !small ? add(r.price, percentOf(r.price, taxRateOn("standard", day))) : r.price }));
}
const FROM_SERVICE = "FROM catalog_service s LEFT JOIN catalog_category k ON k.id = s.category_id";

interface OrderInput { partnerId?: string; formVersion: number; answers: Answers; siteId?: string | null; note?: string }

export async function catalogPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const base = "/api/v1/catalog";
  const read = { permission: "catalog.read" }, manage = { permission: "catalog.manage" };
  const tags = ["catalog"];
  const tickets = new ODataService(model, db);
  const run = <T>(req: FastifyRequest, fn: (c: Client, p: Principal) => Promise<T>) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => fn(c, p));
  };
  const param = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get(base, { config: read, schema: { tags, summary: "Bestellbare Leistungen" } }, (req) => run(req, async (c, p) => ({
    categories: (await c.query("SELECT id, name, description, icon, position, version FROM catalog_category ORDER BY position, lower(name)")).rows,
    services: await priced(c, p, (await c.query(`SELECT ${serviceColumns(p)} ${FROM_SERVICE} WHERE s.active ORDER BY k.position NULLS LAST, lower(s.name)`)).rows),
  })));

  app.get(`${base}/services/:id`, { config: read, schema: { tags, summary: "Leistung mit Bestellformular", params: idParams } }, (req) => run(req, async (c, p) => {
    const s = found((await c.query(`SELECT ${serviceColumns(p)}, s.description, s.form, s.form_version AS "formVersion" ${FROM_SERVICE} WHERE s.id = $1 AND s.active`, [param(req)])).rows[0]);
    // Kostenpflichtiges bestellen Verbraucher nicht online
    const orderable = !p.partnerId || (await elevated(c, p, async () => !(await isConsumer(c, p.partnerId!)) || !(await c.query("SELECT 1 FROM catalog_service WHERE id = $1 AND price > 0", [s.id])).rowCount));
    return { ...(await priced(c, p, [s]))[0], orderable };
  }));

  /** Kunde und auswählbare Standorte und Geräte; Externe immer nur der eigene. */
  app.get(`${base}/choices`, {
    config: { permission: "catalog.order" }, schema: { tags, summary: "Standorte und Geräte zur Auswahl", querystring: { type: "object", additionalProperties: false, properties: { partnerId: uuid } } },
  }, (req) => run(req, async (c, p) => {
    const partnerId = p.partnerId ?? (req.query as { partnerId?: string }).partnerId ?? null;
    const partners = p.partnerId ? [] : (await c.query("SELECT id, name FROM business_partner WHERE is_customer AND status <> 'archived' ORDER BY lower(name) LIMIT 1000")).rows;
    const sites = (await c.query("SELECT id, name FROM site WHERE partner_id = $1 ORDER BY lower(name)", [partnerId])).rows;
    const devices = p.permissions.has("ci.read")
      ? (await c.query("SELECT id, name, number FROM configuration_item WHERE partner_id = $1 AND present ORDER BY lower(name) LIMIT 1000", [partnerId])).rows : [];
    return { partnerId, partners, sites, devices };
  }));

  /** Bestellung, Ticket, Aufgaben und Genehmigung in einer Transaktion. */
  async function order(c: Client, p: Principal, serviceId: string, b: OrderInput, lang: Lang) {
    assertMay(p, "ticket.create");
    // Mit den Rechten des Aufrufers lesen: unsichtbare Leistungen gibt es für ihn nicht
    const visible = found((await c.query("SELECT id, name, visibility FROM catalog_service WHERE id = $1 AND active", [serviceId])).rows[0]);
    const partnerId = p.partnerId ?? b.partnerId;
    if (!partnerId) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
    if (!p.partnerId) {
      found((await c.query("SELECT 1 FROM business_partner WHERE id = $1", [partnerId])).rows[0]);
      if (visible.visibility === "selected" && !(await c.query("SELECT 1 FROM catalog_audience WHERE service_id = $1 AND partner_id = $2", [serviceId, partnerId])).rowCount)
        throw validationError([{ field: "partnerId", code: "INVALID_VALUE" }]);
    }
    const s = await elevated(c, p, async () => (await c.query("SELECT *, price::text AS price_text FROM catalog_service WHERE id = $1 FOR SHARE", [serviceId])).rows[0]);
    if (p.partnerId && Number(s.price_text) > 0) await elevated(c, p, () => assertOnlineContract(c, partnerId));
    if (s.form_version !== b.formVersion) throw new AppError(409, "FORM_CHANGED");
    const { issues, values } = validateAnswers(s.form, b.answers);
    const answers: { key: string; label: string; type: string; value: string; display: string }[] = [];
    let siteId = b.siteId ?? null;
    for (const { field, value } of values) {
      let display = field.type === "boolean" ? (value === "true" ? "Ja" : "Nein") : field.type === "date" ? value.split("-").reverse().join(".") : value;
      if (field.type === "ci" || field.type === "site") {
        const table = field.type === "ci" ? "configuration_item" : "site";
        const row = (await c.query(`SELECT name FROM ${table} WHERE id = $1 AND partner_id = $2`, [value, partnerId])).rows[0];
        if (!row) { issues.push({ field: field.key, code: "INVALID_VALUE" }); continue; }
        display = row.name;
        if (field.type === "site") siteId ??= value;
      }
      answers.push({ key: field.key, label: field.label, type: field.type, value, display });
    }
    assertValid(issues);
    const note = (b.note ?? "").trim();
    const description = [`Bestellung aus dem Servicekatalog: ${s.name}`, "", ...answers.map((a) => `${a.label}: ${a.display}`), ...(note ? ["", note] : [])].join("\n").slice(0, 10_000);
    // Über den vorhandenen Weg: Prüfung, Nummernkreis, service_request und SLA-Uhr
    const res = await tickets.handle({ method: "POST", url: "Tickets", headers: {}, body: { Type: "request", PartnerID: partnerId, Title: s.name, Description: description, SiteID: siteId } }, p, lang, c);
    if (res.status !== 201) {
      const error = (JSON.parse(res.body!) as { error: { code: string } }).error;
      throw new AppError(res.status, error.code);
    }
    const ticket = JSON.parse(res.body!) as { ID: string; Number: string };
    await elevated(c, p, async () => {
      const orderId = (await c.query(
        `INSERT INTO catalog_order (tenant_id, partner_id, task_id, service_id, service_name, form_version, form, answers, price, price_note, price_public, duration_days, approval_customer)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [p.tenantId, partnerId, ticket.ID, s.id, s.name, s.form_version, JSON.stringify(s.form), JSON.stringify(answers), s.price_text, s.price_note, s.price_public, s.duration_days, s.approval_customer])).rows[0].id;
      // Nicht mehr aktive Zuständige werden nicht übernommen
      await c.query(
        `INSERT INTO fulfillment_task (tenant_id, partner_id, order_id, position, title, description, assignee_id)
         SELECT $1, $2, $3, x.n, x.t->>'title', coalesce(x.t->>'description', ''), a.id
         FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY x(t, n) LEFT JOIN agent a ON a.id = (x.t->>'assigneeId')::uuid AND a.active`,
        [p.tenantId, partnerId, orderId, JSON.stringify(s.fulfillment)]);
      // Erst intern, dann beim Kunden: so kann niemand genehmigen, was intern noch offen ist
      if (s.approval_internal) {
        await c.query("UPDATE catalog_order SET internal_approval = 'pending' WHERE id = $1", [orderId]);
        const { name } = (await c.query("SELECT name FROM business_partner WHERE id = $1", [partnerId])).rows[0];
        await askForDecision(c, p, `order:${orderId}`, { permission: "ticket.approve", type: "order", number: ticket.Number, title: s.name, route: `tickets/${ticket.ID}`, partner: name });
      }
      else if (s.approval_customer) await askCustomer(c, ticket.ID);
      else await orderReady(c, p.tenantId, ticket.ID);
    });
    return { ticketId: ticket.ID, number: ticket.Number };
  }

  /** Wie der Statuswechsel "approval" am Ticket; die Uhr steht solange. */
  async function askCustomer(c: Client, taskId: string) {
    await c.query("UPDATE task SET status = 'approval' WHERE id = $1", [taskId]);
    await c.query("UPDATE service_request SET approval = 'pending' WHERE id = $1", [taskId]);
    await syncClocks(c, taskId);
  }

  app.post(`${base}/services/:id/orders`, {
    config: { permission: "catalog.order" }, schema: { tags, summary: "Leistung bestellen; erzeugt ein Ticket vom Typ request", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["formVersion", "answers"], properties: {
        partnerId: uuid, formVersion: { type: "integer" }, answers: { type: "object", maxProperties: 40 }, siteId: { type: ["string", "null"], format: "uuid" }, note: text(2000) } } },
  }, async (req, reply) => {
    const lang = pickLang(req.headers["accept-language"]);
    return reply.code(201).send(await run(req, (c, p) => order(c, p, param(req), req.body as OrderInput, lang)));
  });

  const ORDER = (p: Principal) => `SELECT o.id, o.task_id AS "ticketId", t.number, o.service_id AS "serviceId", o.service_name AS "serviceName", b.name AS partner,
    t.status, o.internal_approval AS "internalApproval", o.approval_customer AS "approvalCustomer", r.approval AS "customerApproval", o.created_at AS "createdAt",
    t.created_by_name AS "orderedBy", o.duration_days AS "durationDays", o.version,
    ${p.partnerId ? "CASE WHEN o.price_public THEN o.price::text END" : "o.price::text"} AS price
    ${p.partnerId ? "" : `, (SELECT count(*)::int FROM fulfillment_task f WHERE f.order_id = o.id) AS steps,
    (SELECT count(*)::int FROM fulfillment_task f WHERE f.order_id = o.id AND f.done_at IS NOT NULL) AS done`}
    FROM catalog_order o JOIN task t ON t.id = o.task_id JOIN business_partner b ON b.id = o.partner_id JOIN service_request r ON r.id = o.task_id`;

  app.get(`${base}/orders`, { config: read, schema: { tags, summary: "Bestellungen; Externe sehen die ihres Unternehmens", querystring: pageQuery } }, (req) => run(req, async (c, p) => paged((await c.query(`${ORDER(p)} ORDER BY o.created_at DESC, o.id ${pageSql(req, p.partnerId ? undefined : 500)}`)).rows, p.partnerId ? undefined : 500)));

  app.post(`${base}/orders/:id/approval`, {
    config: { permission: "ticket.approve" }, schema: { tags, summary: "Interne Genehmigung; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["approve"], properties: { approve: { type: "boolean" }, note: text(2000) } } },
  }, async (req, reply) => {
    const b = req.body as { approve: boolean; note?: string };
    await run(req, async (c, p) => {
      if (p.partnerId) throw new AppError(403, "FORBIDDEN");
      const o = found((await c.query("SELECT * FROM catalog_order WHERE id = $1 FOR UPDATE", [param(req)])).rows[0]);
      assertVersion(req.headers["if-match"], o.version);
      const t = (await c.query("SELECT status FROM task WHERE id = $1 FOR UPDATE", [o.task_id])).rows[0];
      if (o.internal_approval !== "pending" || t.status !== "new") throw new AppError(409, "STATE_INVALID");
      if (!b.approve) assertValid(b.note?.trim() ? [] : [{ field: "note", code: "REQUIRED" }]);
      await c.query("UPDATE catalog_order SET internal_approval = $2, internal_at = now(), internal_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1",
        [o.id, b.approve ? "approved" : "rejected"]);
      if (b.note?.trim())
        await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, body) VALUES ($1,$2,$3,$4)", [p.tenantId, o.partner_id, o.task_id, b.note.trim()]);
      if (!b.approve) {
        await c.query("UPDATE task SET status = 'rejected', closed_at = now() WHERE id = $1", [o.task_id]);
        await c.query("UPDATE service_request SET approval = 'rejected', approval_by = current_actor(), approval_at = now(), approval_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [o.task_id]);
        await syncClocks(c, o.task_id);
      } else if (o.approval_customer) await askCustomer(c, o.task_id);
      else {
        await c.query("UPDATE service_request SET approval = 'approved', approval_by = current_actor(), approval_at = now(), approval_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [o.task_id]);
        await orderReady(c, p.tenantId, o.task_id);
      }
    });
    return reply.code(204).send();
  });

  /** Abschnitt am Ticket: Bestellung, Aufgaben (nur intern) und verknüpfte Artikel – je nach Recht. */
  app.get("/api/v1/tickets/:id/catalog", { config: { permission: "ticket.read" }, schema: { tags, summary: "Bestellung, Aufgaben und Artikel zum Ticket", params: idParams } },
    (req) => run(req, async (c, p) => {
      found((await c.query("SELECT 1 FROM task WHERE id = $1", [param(req)])).rows[0]);
      const may = (x: string) => p.permissions.has(x);
      const order = may("catalog.read") ? (await c.query(`${ORDER(p)} WHERE o.task_id = $1`, [param(req)])).rows[0] ?? null : null;
      const answers = order ? (await c.query("SELECT answers, internal_by_name AS by, internal_at AS at FROM catalog_order WHERE id = $1", [order.id])).rows[0] : null;
      const tasks = order && !p.partnerId && may("ticket.internal") ? (await c.query(
        `SELECT f.id, f.position, f.title, f.description, f.assignee_id AS "assigneeId", f.done_at AS "doneAt", f.done_by_name AS "doneByName", f.version
         FROM fulfillment_task f WHERE f.order_id = $1 ORDER BY f.position`, [order.id])).rows : [];
      const agents = tasks.length && may("ticket.write") ? (await c.query("SELECT id, display_name AS name FROM agent WHERE active ORDER BY lower(display_name)")).rows : [];
      const articles = may("knowledge.read") ? (await c.query(
        `SELECT a.article_id AS id, coalesce(pub.title, v.title) AS title, pub.id IS NOT NULL AS published, coalesce(pub.number, k.number) AS number
         FROM task_article a LEFT JOIN kb_publication pub ON pub.id = a.article_id
         LEFT JOIN kb_article k ON k.id = a.article_id LEFT JOIN kb_version v ON v.article_id = k.id AND v.no = k.latest_no
         WHERE a.task_id = $1 ORDER BY lower(coalesce(pub.title, v.title))`, [param(req)])).rows : [];
      return { order: order && { ...order, ...answers }, tasks, agents, articles };
    }));

  app.patch(`${base}/fulfillment/:id`, {
    config: { permission: "ticket.write" }, schema: { tags, summary: "Aufgabe erledigen oder zuweisen; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, minProperties: 1, properties: { done: { type: "boolean" }, assigneeId: { type: ["string", "null"], format: "uuid" } } } },
  }, async (req, reply) => {
    const b = req.body as { done?: boolean; assigneeId?: string | null };
    await run(req, async (c, p) => {
      if (p.partnerId) throw new AppError(403, "FORBIDDEN");
      const f = found((await c.query(
        `SELECT f.version, o.internal_approval, t.status FROM fulfillment_task f JOIN catalog_order o ON o.id = f.order_id JOIN task t ON t.id = o.task_id
         WHERE f.id = $1 FOR UPDATE OF f`, [param(req)])).rows[0]);
      assertVersion(req.headers["if-match"], f.version);
      if (["closed", "rejected", "cancelled"].includes(f.status)) throw new AppError(409, "TICKET_CLOSED");
      if (b.done && (f.internal_approval === "pending" || f.status === "approval")) throw new AppError(409, "APPROVAL_PENDING");
      if (b.assigneeId !== undefined) await c.query("UPDATE fulfillment_task SET assignee_id = $2 WHERE id = $1", [param(req), b.assigneeId]);
      if (b.done !== undefined)
        await c.query(
          `UPDATE fulfillment_task SET done_at = CASE WHEN $2 THEN now() END,
                  done_by_name = CASE WHEN $2 THEN (SELECT display_name FROM app_user WHERE id = current_actor()) ELSE '' END WHERE id = $1`, [param(req), b.done]);
    });
    return reply.code(204).send();
  });

  // ── Pflege ──
  app.get(`${base}/manage/services`, { config: manage, schema: { tags, summary: "Alle Leistungen" } }, (req) => run(req, async (c, p) => ({
    value: (await c.query(`SELECT ${serviceColumns(p)}, jsonb_array_length(s.form) AS fields, jsonb_array_length(s.fulfillment) AS steps,
      (SELECT count(*)::int FROM catalog_order o WHERE o.service_id = s.id) AS orders, s.updated_at AS "updatedAt" ${FROM_SERVICE} ORDER BY lower(s.name)`)).rows,
  })));
  app.get(`${base}/manage/services/:id`, { config: manage, schema: { tags, summary: "Leistung zum Bearbeiten", params: idParams } }, (req) => run(req, async (c) => {
    const s = found((await c.query(
      `SELECT id, name, summary, description, icon, category_id AS "categoryId", active, visibility, duration_days AS "durationDays", price::text AS price,
              price_note AS "priceNote", price_public AS "pricePublic", approval_customer AS "approvalCustomer", approval_internal AS "approvalInternal",
              form, fulfillment, version FROM catalog_service WHERE id = $1`, [param(req)])).rows[0]);
    const partnerIds = (await c.query("SELECT partner_id FROM catalog_audience WHERE service_id = $1", [s.id])).rows.map((r) => r.partner_id);
    return { ...s, partnerIds };
  }));
  app.post(`${base}/manage/services`, { config: manage, schema: { tags, summary: "Leistung anlegen", body: serviceBody } }, async (req, reply) =>
    reply.code(201).send({ id: await run(req, (c, p) => saveService(c, p, req.body as ServiceInput, null)) }));
  app.put(`${base}/manage/services/:id`, { config: manage, schema: { tags, summary: "Leistung ändern; verlangt If-Match", params: idParams, body: serviceBody } }, async (req, reply) => {
    await run(req, (c, p) => saveService(c, p, req.body as ServiceInput, param(req), req.headers["if-match"] ?? ""));
    return reply.code(204).send();
  });

  const category = {
    type: "object", additionalProperties: false, required: ["name"],
    properties: { name: text(100), description: text(500), icon: serviceBody.properties.icon, position: { type: "integer", minimum: 0, maximum: 999 } },
  } as const;
  for (const method of ["POST", "PUT"] as const)
    app.route({
      method, url: method === "POST" ? `${base}/categories` : `${base}/categories/:id`, config: manage,
      schema: { tags, summary: "Katalogkategorie speichern", body: category, ...(method === "PUT" ? { params: idParams } : {}) },
      handler: async (req, reply) => {
        const b = req.body as { name: string; description?: string; icon?: string; position?: number };
        assertValid(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" }]);
        await run(req, async (c, p) => {
          const values = [b.name.trim(), (b.description ?? "").trim(), b.icon || "sap-icon://product", b.position ?? 0];
          if (method === "POST") await c.query("INSERT INTO catalog_category (name, description, icon, position, tenant_id) VALUES ($1,$2,$3,$4,$5)", [...values, p.tenantId]);
          else {
            const current = found((await c.query("SELECT version FROM catalog_category WHERE id = $1 FOR UPDATE", [param(req)])).rows[0]);
            assertVersion(req.headers["if-match"], current.version);
            await c.query("UPDATE catalog_category SET name = $1, description = $2, icon = $3, position = $4 WHERE id = $5", [...values, param(req)]);
          }
        });
        return reply.code(204).send();
      },
    });
}
