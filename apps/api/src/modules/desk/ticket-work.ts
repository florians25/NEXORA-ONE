import { allowedTransitions, TICKET_OUTCOMES, type TicketOutcome, type TicketStatus, type TicketType } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { lockOpen, TICKET_REF } from "../itsm/tickets.ts";
import { create } from "../repair/intake.ts";
import { idOf, idParams, instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { invalid } from "../supply/core.ts";
import { recordTime } from "../time.ts";
import { addFollowUp } from "./follow-ups.ts";
import { STARTER_TEMPLATES } from "./starter-templates.ts";

const object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties }) as const;
const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
const need = (p: Principal, permission: string) => { if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN"); };

/** Mit der Antwort kommt nur eine Dauer. Ist die Zeit bis jetzt schon belegt, etwa durch die Antwort davor, liegt sie in der letzten freien Lücke davor, höchstens einen Tag zurück. */
async function freeEnd(c: Client, userId: string, minutes: number): Promise<Date> {
  const now = new Date(), length = minutes * 60_000;
  let end = now;
  const { rows } = await c.query(
    `SELECT s.started_at, s.ended_at FROM time_segment s WHERE s.user_id = $1 AND NOT s.void AND s.started_at < $2 AND coalesce(s.ended_at, $2) > $2 - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM time_segment n WHERE n.corrects_id = s.id) ORDER BY s.started_at DESC`, [userId, now]);
  for (const s of rows as { started_at: Date; ended_at: Date | null }[]) {
    if (s.ended_at && s.ended_at.getTime() <= end.getTime() - length) break;
    if (s.started_at < end) end = s.started_at;
  }
  return end;
}
export interface ReplyInput { outcome?: TicketOutcome; body: string; visibility?: "public" | "internal"; status?: "waiting" | "resolved" | "in_progress"; waitReason?: "customer" | "supplier" | "appointment"; until?: string; informUserIds?: string[]; minutes?: number; activityTypeId?: string; billable?: boolean }

/** Antwort, Statuswechsel und Arbeitszeit gelten zusammen oder gar nicht. */
export async function reply(odata: ODataService, c: Client, p: Principal, id: string, ifMatch: string | undefined, b: ReplyInput) {
  const text = b.body.trim(), visibility = b.visibility ?? "public";
  if (!text) throw invalid("body", "REQUIRED");
  // Die Lösung liest der Kunde; eine interne Notiz kann sie nicht ersetzen
  if (b.status === "resolved" && visibility === "internal") throw invalid("visibility", "INVALID_VALUE");
  if (!!b.minutes !== !!b.activityTypeId) throw invalid(b.minutes ? "activityTypeId" : "minutes", "REQUIRED");
  if (b.outcome && b.status !== "resolved") throw invalid("outcome", "INVALID_VALUE");
  if (b.until && b.status !== "waiting") throw invalid("until", "INVALID_VALUE");
  if (b.informUserIds?.length && visibility !== "internal") throw invalid("informUserIds", "INVALID_VALUE");
  const task = await lockOpen(c, id);
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== `W/"${task.version}"`) throw new AppError(412, "CONFLICT_VERSION");
  if (b.informUserIds?.length) {
    // Als Beobachter: Der Hinweis auf diese Notiz und alles Weitere erreicht sie wie die zuständige Person
    if ((await c.query("SELECT count(*)::int AS n FROM agent WHERE id = ANY($1) AND active", [b.informUserIds])).rows[0].n !== b.informUserIds.length) throw invalid("informUserIds", "REFERENCE_INVALID");
    await c.query("INSERT INTO task_watcher (tenant_id, partner_id, task_id, user_id) SELECT $1,$2,$3, x FROM unnest($4::uuid[]) x ON CONFLICT (tenant_id, task_id, user_id) DO NOTHING", [p.tenantId, task.partner_id, id, b.informUserIds]);
  }
  let messageId: string | null = null;
  // Beim Lösen trägt die Lösung den Text; eine zweite Nachricht mit demselben Inhalt wäre doppelt
  if (b.status !== "resolved") messageId = await create(odata, c, p, "TicketMessages", { TicketID: id, Body: text, Visibility: visibility }, "");
  if (b.status) {
    const now = (await c.query("SELECT type, status FROM task WHERE id = $1", [id])).rows[0] as { type: TicketType; status: TicketStatus };
    const allowed = allowedTransitions(now.type, now.status, { external: false, permissions: p.permissions });
    if (now.status !== b.status) {
      // Ein neues Ticket ist mit der Antwort begonnen
      if (!allowed.includes(b.status) && now.status === "new") await changeTicketStatus(c, p, id, "*", { status: "in_progress" });
      await changeTicketStatus(c, p, id, "*", { status: b.status, ...(b.status === "waiting" ? { waitReason: b.waitReason ?? "customer" } : b.status === "resolved" ? { resolution: text, ...(b.outcome ? { outcome: b.outcome } : {}) } : {}) });
    }
  }
  if (b.until) {
    if (new Date(b.until) <= new Date()) throw invalid("until", "DATE_PAST");
    await addFollowUp(c, p, { kind: "reminder", subject: `Zurückgestellt: ${task.title as string}`.slice(0, 200), dueAt: b.until, assigneeId: (await c.query("SELECT assignee_id FROM task WHERE id = $1", [id])).rows[0].assignee_id, partnerId: task.partner_id as string, taskId: id, resumes: true });
  }
  if (b.minutes && b.activityTypeId) {
    need(p, "time.track");
    const end = await freeEnd(c, p.userId!, b.minutes);
    await recordTime(c, p, { taskId: id, activityTypeId: b.activityTypeId, description: task.title as string, ...(b.billable === undefined ? {} : { billable: b.billable }) }, [{ kind: "work", startedAt: new Date(end.getTime() - b.minutes * 60_000), endedAt: end }]);
  }
  return { messageId };
}

/** Was bei diesem Thema schon geholfen hat, zuerst beim selben Kunden, und was dieselbe Person zuletzt gemeldet hat. */
async function solutions(c: Client, id: string) {
  const t = (await c.query("SELECT id, title, partner_id, contact_id, category_id FROM task WHERE id = $1", [id])).rows[0];
  if (!t) throw new AppError(404, "NOT_FOUND");
  const words = [...new Set((t.title as string).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3))].slice(0, 20);
  const ref = `${TICKET_REF("t")}::jsonb || jsonb_build_object('resolution', t.resolution, 'resolvedAt', t.resolved_at, 'createdAt', t.created_at, 'own', t.partner_id = $2::uuid)`;
  // Anteil der Wörter aus dem Betreff, die auch dort vorkommen: nachvollziehbar, keine Schätzung
  const match = `jsonb_build_object('match', (SELECT round(100.0 * count(*) FILTER (WHERE position(w IN lower(t.title || ' ' || t.description)) > 0) / count(*))::int FROM unnest($5::text[]) w))`;
  const solved = words.length ? (await c.query(
    `SELECT ${ref} || ${match} AS r FROM task t, to_tsquery('german', $3) q
     WHERE t.id <> $1 AND t.status IN ('resolved', 'closed') AND t.duplicate_of IS NULL AND trim(t.resolution) <> '' AND to_tsvector('german', t.title || ' ' || t.description) @@ q
     ORDER BY t.partner_id = $2 DESC, t.category_id IS NOT DISTINCT FROM $4::uuid DESC, ts_rank(to_tsvector('german', t.title), q) DESC, t.resolved_at DESC LIMIT 5`,
    [id, t.partner_id, words.map((w) => `'${w}':*`).join(" | "), t.category_id, words])).rows.map((r) => r.r) : [];
  const person = t.contact_id ? (await c.query(`SELECT ${ref} AS r FROM task t WHERE t.id <> $1 AND t.partner_id = $2 AND t.contact_id = $3 ORDER BY t.created_at DESC LIMIT 5`, [id, t.partner_id, t.contact_id])).rows.map((r) => r.r) : [];
  return { solved, person };
}

const PEOPLE = `SELECT x.contact_id AS id, trim(k.first_name || ' ' || k.last_name) AS name, k.job_title AS "jobTitle", k.phone, k.mobile, k.email, x.in_copy AS "inCopy" FROM task_contact x JOIN contact k ON k.id = x.contact_id WHERE x.task_id = $1 ORDER BY lower(k.last_name), lower(k.first_name)`;

export function ticketWorkRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  const tags = ["tickets"], read = { permission: "ticket.internal" }, write = { permission: "ticket.write" };

  app.post("/api/v1/tickets/:id/reply", {
    config: write, schema: { tags, summary: "Antworten und dabei auf Wunsch den Status wechseln und Arbeitszeit buchen; verlangt If-Match. Beim Lösen wird der Text zur Lösung", params: idParams,
      body: object({ body: { type: "string", minLength: 1, maxLength: 10_000 }, visibility: { type: "string", enum: ["public", "internal"] }, status: { type: "string", enum: ["in_progress", "waiting", "resolved"] }, waitReason: { type: "string", enum: ["customer", "supplier", "appointment"] },
        until: { ...instant, description: "nur beim Warten: ab dann läuft das Ticket von selbst weiter" }, informUserIds: { type: "array", maxItems: 20, uniqueItems: true, items: uuid, description: "nur bei interner Notiz: diese Personen werden Beobachter und erhalten den Hinweis" },
        outcome: { type: "string", enum: TICKET_OUTCOMES, description: "nur beim Lösen: Abschlussart" }, minutes: { type: "integer", minimum: 1, maximum: 720 }, activityTypeId: uuid, billable: { type: "boolean" } }, ["body"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req));
    return res.code(201).send(await db.asPrincipal(p, (c) => reply(odata, c, p, idOf(req), req.headers["if-match"], req.body as ReplyInput)));
  });

  app.get("/api/v1/tickets/:id/solutions", { config: read, schema: { tags, summary: "Gelöste Tickets zum selben Thema mit ihrer Lösung und frühere Anliegen derselben Person", params: idParams } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), (c) => solutions(c, idOf(req))));

  app.get("/api/v1/tickets/:id/people", { config: read, schema: { tags, summary: "Betroffene Personen und wer Nachrichten in Kopie erhält", params: idParams } }, async (req) =>
    db.asPrincipal(internal(requirePrincipal(req)), async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { value: (await c.query(PEOPLE, [idOf(req)])).rows };
    }));
  app.post("/api/v1/tickets/:id/people", {
    config: write, schema: { tags, summary: "Person eintragen oder ihre Kopie umschalten; legt auf Wunsch den Ansprechpartner neu an", params: idParams,
      body: object({ contactId: uuid, contact: object({ firstName: { type: "string", maxLength: 100 }, lastName: { type: "string", minLength: 1, maxLength: 100 }, email: { type: "string", maxLength: 254 }, phone: { type: "string", maxLength: 50 } }, ["lastName"]), inCopy: { type: "boolean" } }, ["inCopy"]) },
  }, async (req, res) => {
    const p = internal(requirePrincipal(req)), b = req.body as { contactId?: string; contact?: { firstName?: string; lastName: string; email?: string; phone?: string }; inCopy: boolean };
    if (!!b.contactId === !!b.contact) throw invalid("contactId", b.contactId ? "INVALID_VALUE" : "REQUIRED");
    await db.asPrincipal(p, async (c) => {
      const task = await lockOpen(c, idOf(req));
      let id = b.contactId;
      if (b.contact) {
        need(p, "partner.write");
        id = await create(odata, c, p, "Contacts", { PartnerID: task.partner_id, FirstName: b.contact.firstName ?? "", LastName: b.contact.lastName, Email: b.contact.email ?? "", Phone: b.contact.phone ?? "" }, "contact.");
      }
      const contact = (await c.query("SELECT email FROM contact WHERE id = $1 AND partner_id = $2", [id, task.partner_id])).rows[0];
      if (!contact) throw invalid("contactId", "REFERENCE_INVALID");
      if (b.inCopy && !contact.email) throw invalid("inCopy", "CONTACT_NO_EMAIL");
      await c.query("INSERT INTO task_contact (tenant_id, partner_id, task_id, contact_id, in_copy) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, task_id, contact_id) DO UPDATE SET in_copy = excluded.in_copy WHERE task_contact.in_copy <> excluded.in_copy", [p.tenantId, task.partner_id, task.id, id, b.inCopy]);
    });
    return res.code(204).send();
  });
  app.delete("/api/v1/tickets/:id/people/:contactId", { config: write, schema: { tags, summary: "Person vom Ticket nehmen", params: { type: "object", required: ["id", "contactId"], properties: { id: uuid, contactId: uuid } } } }, async (req, res) => {
    const p = internal(requirePrincipal(req)), { id, contactId } = req.params as { id: string; contactId: string };
    await db.asPrincipal(p, async (c) => { await lockOpen(c, id); await c.query("DELETE FROM task_contact WHERE task_id = $1 AND contact_id = $2", [id, contactId]); });
    return res.code(204).send();
  });

  app.post("/api/v1/tickets/:id/quote", { config: write, schema: { tags, summary: "Angebot, Kostenvoranschlag oder mit order gleich den Kundenauftrag für den Kunden des Tickets beginnen und mit dem Ticket verknüpfen", params: idParams, body: object({ estimate: { type: "boolean" }, order: { type: "boolean" } }) } }, async (req, res) => {
    const p = internal(requirePrincipal(req));
    need(p, "sales.write");
    const id = await db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT id, number, title, partner_id, contact_id, site_id, (SELECT payment_term_id FROM business_partner b WHERE b.id = t.partner_id) AS term FROM task t WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      const { estimate, order } = (req.body ?? {}) as { estimate?: boolean; order?: boolean };
      const made = await create(odata, c, p, "SalesDocuments", { PartnerID: t.partner_id, ContactID: t.contact_id, SiteID: t.site_id, Title: t.title, CustomerReference: t.number, ...(t.term ? { PaymentTermID: t.term } : {}), ...(order ? { Kind: "order" } : estimate ? { Estimate: true } : {}) }, "");
      await linkDocuments(c, p, { type: "ticket", id: t.id }, { type: order ? "order" : "quote", id: made });
      return made;
    });
    return res.code(201).send({ id });
  });

  app.post("/api/v1/itsm/ticket-templates/starter", { config: { permission: "tenant.write" }, schema: { tags: ["itsm"], summary: "Vorlagen für übliche Serviceanliegen samt Checklisten übernehmen; vorhandene gleichen Namens bleiben unverändert" } }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('ticket-templates' || current_tenant()::text, 0))");
      const names = async (sql: string) => new Map((await c.query(sql)).rows.map((r) => [(r.name as string).toLowerCase(), r.id as string]));
      const [known, categories, steps] = [await names("SELECT name, id FROM ticket_template"), await names("SELECT name, id FROM ticket_category WHERE active"), await names("SELECT name, id FROM step_template")];
      let created = 0;
      for (const t of STARTER_TEMPLATES) {
        if (known.has(t.name.toLowerCase())) continue;
        const step = t.steps && (steps.get(t.name.toLowerCase()) ?? await create(odata, c, p, "StepTemplates", { Name: t.name, Items: t.steps.join("\n") }, ""));
        await create(odata, c, p, "TicketTemplates", { Name: t.name, Type: t.type, Title: t.title, Questions: t.questions.join("\n"), Solution: t.solution ?? "", Impact: t.impact ?? 3, Urgency: t.urgency ?? 3, CategoryID: categories.get((t.category ?? "").toLowerCase()) ?? null, StepTemplateID: step ?? null }, "");
        created++;
      }
      return { created, skipped: STARTER_TEMPLATES.length - created };
    });
  });
}
