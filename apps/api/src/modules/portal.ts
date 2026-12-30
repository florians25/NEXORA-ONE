import { refreshSla } from "./sla.ts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { isEmail, isQuantity, type Issue } from "@nexora/domain";
import { portalUrl, type Config } from "../config.ts";
import { audit, elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid, pickLang, validationError, type Lang } from "../errors.ts";
import { ODataService } from "../odata/service.ts";
import { requirePrincipal } from "./auth.ts";
import { queueAccountLink } from "./communication/mail.ts";
import { customerOpenItems } from "./finance/portal.ts";
import { OPEN_APPROVALS } from "./desk/ticket-team.ts";
import { model } from "./model.ts";
import { addMembership, issueInvite } from "./provisioning.ts";
import { homeExtras, portalOverviewRoutes } from "./portal-overview.ts";
import { runningRepairs, waitingRepairs } from "./repair/portal.ts";
import { assertVersion, idOf, idParams, uuid } from "./rest.ts";

/** Wer Portalbenutzer verwaltet. Bewusst nicht `user.manage`: dieses Recht gilt für den ganzen Mandanten. */
const ADMIN_ROLE = "customer_admin";
const MAX_USERS = 200;
const PER_KIND = 20;
/** Ist die Arbeit erledigt, braucht ein übrig gebliebener Termin keine Antwort mehr */
const ACTIVE = "o.status NOT IN ('completed', 'closed', 'cancelled')";
const OPEN = "t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')";

/** Rollen für interne Benutzer sind über das Portal nicht erreichbar, auch nicht mit passenden Rechten. */
export type Customer = Principal & { partnerId: string };
export function requireCustomer(req: FastifyRequest): Customer {
  const p = requirePrincipal(req);
  if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
  return p as Customer;
}

/**
 * Was auf den Kunden wartet. Ein weiteres Modul ergänzt hier einen Eintrag; die Startseite im Portal braucht dazu nur
 * Ziel, Symbol und Text (apps/portal/webapp/model/areas.ts). Die Abfragen laufen unter Row Level Security mit den Rechten des Kunden
 * und liefern id (Ziel im Portal), number, title, at und optional startsAt (Termin) oder until (Frist, Kalendertag); höchstens PER_KIND Zeilen.
 * Tabellen mit internen Spalten sind für Kunden gesperrt: mit `locked` läuft die Abfrage intern und bindet dafür das Unternehmen des Kunden selbst als $1.
 */
export const WAITING: { kind: string; permission: string; sql: string; locked?: true }[] = [
  { kind: "answer", permission: "ticket.create", sql: `SELECT t.id, t.number, t.title, t.updated_at AS at FROM task t WHERE t.wait_reason = 'customer' ORDER BY t.updated_at DESC` },
  { kind: "ticket_approval", permission: "ticket.approve", locked: true, sql: OPEN_APPROVALS },
  { kind: "approval", permission: "ticket.approve", sql: `SELECT t.id, t.number, t.title, t.updated_at AS at FROM task t WHERE t.status = 'approval' ORDER BY t.updated_at DESC` },
  { kind: "confirm", permission: "ticket.create", sql: `SELECT t.id, t.number, t.title, t.resolved_at AS at FROM task t WHERE t.status = 'resolved' ORDER BY t.resolved_at DESC` },
  { kind: "appointment", permission: "order.confirm", sql: `SELECT o.id, o.number, o.title, a.updated_at AS at, a.starts_at AS "startsAt" FROM appointment a JOIN service_order o ON o.id = a.order_id
      WHERE a.status = 'planned' AND a.customer_state = 'open' AND a.ends_at > now() AND ${ACTIVE} ORDER BY a.starts_at` },
  { kind: "report", permission: "order.confirm", sql: `SELECT o.id, r.number, o.title, r.created_at AS at FROM service_report r JOIN service_order o ON o.id = r.order_id
      WHERE r.report_version = (SELECT max(x.report_version) FROM service_report x WHERE x.order_id = r.order_id)
        AND NOT EXISTS (SELECT 1 FROM service_report_confirmation k WHERE k.report_id = r.id) ORDER BY r.created_at DESC` },
  { kind: "quote", permission: "sales.accept", locked: true, sql: `SELECT d.id, d.number || CASE WHEN d.revision > 1 THEN '-F' || d.revision ELSE '' END AS number, d.title, d.sent_at AS at, d.valid_until::text AS until FROM sales_document d
      WHERE d.kind = 'quote' AND NOT d.estimate AND d.partner_id = $1 AND d.status = 'sent' AND d.sent_at IS NOT NULL AND d.valid_until >= (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY d.valid_until, d.sent_at` },
  { kind: "cost_estimate", permission: "sales.accept", locked: true, sql: `SELECT d.id, d.number || CASE WHEN d.revision > 1 THEN '-F' || d.revision ELSE '' END AS number, d.title, d.sent_at AS at, d.valid_until::text AS until FROM sales_document d
      WHERE d.estimate AND d.partner_id = $1 AND d.status = 'sent' AND d.sent_at IS NOT NULL AND d.valid_until >= (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY d.valid_until, d.sent_at` },
];

const MEMBERS = `
  SELECT m.id, m.user_id = $3 AS self, u.email, u.display_name AS "displayName", has_second_factor(u.id) AS "mfaEnabled", u.password_hash IS NULL AS pending, m.active, m.version, m.created_at AS "createdAt",
         ARRAY(SELECT r.key FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id ORDER BY r.key) AS roles
  FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.partner_id = $2`;

export interface PortalReport { type: string; title: string; description: string; siteId?: string | null; deviceIds?: string[]; impact?: number; urgency?: number; materials?: { name: string; quantity: string; deviceId?: string | null }[] }
/** Legt ein Anliegen mit den Rechten des Kunden an; auch für Änderungsmeldungen zum Inventar. */
export async function createPortalTicket(c: Client, p: Customer, service: ODataService, lang: Lang, b: PortalReport): Promise<{ id: string; number: string }> {
  // Bezüge mit den Rechten des Kunden prüfen: Fremdes gibt es für ihn nicht
  const devices = [...(b.deviceIds ?? [])];
  if (b.siteId && !(await c.query("SELECT 1 FROM site WHERE id = $1", [b.siteId])).rowCount) throw validationError([{ field: "siteId", code: "REFERENCE_INVALID" }]);
  const materials = b.materials ?? [];
  if (b.type === "material" ? !materials.length : materials.length > 0) throw validationError([{ field: "materials", code: b.type === "material" ? "REQUIRED" : "INVALID_VALUE" }]);
  for (const [i, m] of materials.entries()) {
    if (!m.name.trim()) throw validationError([{ field: `materials/${i}/name`, code: "REQUIRED" }]);
    if (!isQuantity(m.quantity)) throw validationError([{ field: `materials/${i}/quantity`, code: "INVALID_VALUE" }]);
    if (m.deviceId && !devices.includes(m.deviceId)) devices.push(m.deviceId);
  }
  if (devices.length) {
    if (!p.permissions.has("ci.read")) throw new AppError(403, "FORBIDDEN");
    if ((await c.query("SELECT 1 FROM configuration_item WHERE id = ANY($1::uuid[])", [devices])).rowCount !== devices.length) throw validationError([{ field: "deviceIds", code: "REFERENCE_INVALID" }]);
  }
  const res = await service.handle({
    method: "POST", url: "Tickets", headers: {},
    body: { Type: b.type, Title: b.title.trim(), Description: b.description.trim(), SiteID: b.siteId ?? null, Impact: b.impact ?? 3, Urgency: b.urgency ?? 3 },
  }, p, lang, c);
  const body = JSON.parse(res.body!) as { ID: string; Number: string; error?: { code: string; details?: { code: string; target: string }[] } };
  if (res.status !== 201) throw new AppError(res.status, body.error!.code, { issues: (body.error!.details ?? []).map((d) => ({ field: d.target.toLowerCase(), code: d.code })) });
  if (devices.length)
    await elevated(c, p, () => c.query("INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id) SELECT $1, $2, $3, unnest($4::uuid[])", [p.tenantId, p.partnerId, body.ID, devices]));
  for (const m of materials)
    await elevated(c, p, () => c.query("INSERT INTO task_material (tenant_id, partner_id, task_id, name, quantity, ci_id) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, p.partnerId, body.ID, m.name.trim(), m.quantity, m.deviceId ?? null]));
  if (devices.length) await refreshSla(c, p, body.ID);
  return { id: body.ID, number: body.Number };
}

export async function portalPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const tags = ["portal"];

  // ── Startseite ──
  app.get("/api/v1/portal/home", { schema: { tags, summary: "Startseite des Kundenportals: was wartet, nächste Termine, laufende Anliegen" } }, async (req) => {
    const p = requireCustomer(req);
    const may = (x: string) => p.permissions.has(x);
    return db.asPrincipal(p, async (c) => {
      const rows = async (sql: string) => (await c.query(sql)).rows;
      const waiting: { kind: string; id?: string }[] = [], repairs: object[] = [];
      for (const w of WAITING.filter((x) => may(x.permission))) {
        const sql = `${w.sql} LIMIT ${PER_KIND}`;
        const found = w.locked ? await elevated(c, p, async () => (await c.query(sql, [p.partnerId])).rows) : await rows(sql);
        waiting.push(...found.map((r) => ({ kind: w.kind, ...r })));
      }
      // Dieselbe Sache nur einmal: Die Bitte um Freigabe sagt mehr als „Wir brauchen Ihre Antwort“
      const asked = new Set(waiting.filter((w) => w.kind === "ticket_approval").map((w) => w.id));
      waiting.splice(0, waiting.length, ...waiting.filter((w) => w.kind !== "answer" || !asked.has(w.id)));
      if (may("repair.read")) repairs.push(...await waitingRepairs(c, p, PER_KIND));
      const tickets = may("ticket.read") ? {
        openTickets: (await rows(`SELECT count(*)::int AS n FROM task t WHERE ${OPEN}`))[0].n as number,
        tickets: await rows(`SELECT t.id, t.number, t.title, t.type, t.status, t.wait_reason AS "waitReason", t.updated_at AS "updatedAt" FROM task t WHERE ${OPEN} ORDER BY t.updated_at DESC LIMIT 5`),
      } : {};
      const running = may("repair.read") ? { repairs: await runningRepairs(c, p, 5) } : {};
      const appointments = may("order.read") ? {
        appointments: await rows(`SELECT o.id, o.number, o.title, a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.customer_state AS "customerState", s.name AS site
          FROM appointment a JOIN service_order o ON o.id = a.order_id LEFT JOIN site s ON s.id = o.site_id
          WHERE a.status = 'planned' AND a.ends_at > now() AND ${ACTIVE} ORDER BY a.starts_at LIMIT 5`),
      } : {};
      const devices = may("ci.read") ? { devices: (await rows("SELECT count(*)::int AS n FROM configuration_item WHERE present"))[0].n as number } : {};
      const invoices = may("invoice.read") ? { invoices: await elevated(c, p, () => customerOpenItems(c, p.partnerId, 5)) } : {};
      return { waiting: [...waiting, ...repairs], ...tickets, ...running, ...appointments, ...devices, ...invoices, ...await homeExtras(c, p) };
    });
  });

  portalOverviewRoutes(app, db);

  // ── Melden ──
  const tickets = new ODataService(model, db);
  app.post("/api/v1/portal/tickets", {
    config: { permission: "ticket.create" },
    schema: {
      tags, summary: "Anliegen melden, auf Wunsch mit Standort und betroffenen Geräten",
      body: {
        type: "object", additionalProperties: false, required: ["type", "title", "description"],
        properties: {
          type: { type: "string", enum: ["incident", "request", "material"] }, title: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 10_000 },
          siteId: { type: ["string", "null"], format: "uuid" }, deviceIds: { type: "array", maxItems: 20, uniqueItems: true, items: uuid },
          materials: { type: "array", maxItems: 20, items: { type: "object", additionalProperties: false, required: ["name", "quantity"], properties: { name: { type: "string", maxLength: 200 }, quantity: { type: "string", maxLength: 16 }, deviceId: { type: ["string", "null"], format: "uuid" } } } },
          impact: { type: "integer", minimum: 1, maximum: 3 }, urgency: { type: "integer", minimum: 1, maximum: 3 },
        },
      },
    },
  }, async (req, reply) => {
    const p = requireCustomer(req);
    const b = req.body as PortalReport;
    const created = await db.asPrincipal(p, (c) => createPortalTicket(c, p, tickets, pickLang(req.headers["accept-language"]), b));
    return reply.code(201).send(created);
  });

  // ── Portalbenutzer des eigenen Unternehmens ──
  /**
   * Sperrt die Zugänge des Unternehmens und prüft danach erneut, ob der Handelnde noch Kunden-Admin ist.
   * Damit können sich zwei Kunden-Admins nicht gleichzeitig gegenseitig entfernen, und ein eben entzogenes Recht wirkt sofort.
   * Der Anmeldekontext kennt keine Kundentrennung: jede Abfrage hier nennt Mandant und Partner ausdrücklich.
   */
  const asCustomerAdmin = <T>(p: Customer, fn: (c: Client) => Promise<T>) => db.asAuth(async (c) => {
    await c.query("SELECT id FROM membership WHERE tenant_id = $1 AND partner_id = $2 ORDER BY id FOR UPDATE", [p.tenantId, p.partnerId]);
    const { rows } = await c.query(
      `SELECT 1 FROM membership m JOIN membership_role mr ON mr.membership_id = m.id JOIN role r ON r.id = mr.role_id
       WHERE m.id = $1 AND m.tenant_id = $2 AND m.partner_id = $3 AND m.active AND r.key = $4`, [p.membershipId, p.tenantId, p.partnerId, ADMIN_ROLE]);
    if (!rows[0]) throw new AppError(403, "FORBIDDEN");
    return fn(c);
  }, p);

  /** Nur Kundenrollen und nur solche, deren Rechte der Handelnde selbst vollständig besitzt. */
  async function assignableRoles(c: Client, p: Customer) {
    const { rows } = await c.query("SELECT id, key, name, description, permissions FROM role WHERE tenant_id = $1 AND external ORDER BY system DESC, key", [p.tenantId]);
    return (rows as { id: string; key: string; name: string; description: string; permissions: string[] }[]).filter((r) => r.permissions.every((x) => p.permissions.has(x)));
  }
  async function resolveRoles(c: Client, p: Customer, keys: string[]) {
    const allowed = await assignableRoles(c, p);
    const ids = keys.map((k) => allowed.find((r) => r.key === k)?.id);
    if (ids.some((id) => !id)) throw new AppError(403, "ROLE_ESCALATION");
    return ids as string[];
  }
  interface Member { id: string; user_id: string; active: boolean; version: number }
  /** Fremde Zugänge und interne Benutzer sind nicht vorhanden; wer mehr darf als der Handelnde, ist für ihn unantastbar. */
  async function loadMember(c: Client, p: Customer, id: string): Promise<Member> {
    const member = (await c.query("SELECT id, user_id, active, version FROM membership WHERE id = $1 AND tenant_id = $2 AND partner_id = $3", [id, p.tenantId, p.partnerId])).rows[0] as Member | undefined;
    if (!member) throw new AppError(404, "NOT_FOUND");
    const { rows } = await c.query("SELECT r.permissions FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1", [id]);
    if (rows.some((r) => r.permissions.some((x: string) => !p.permissions.has(x)))) throw new AppError(403, "ROLE_ESCALATION");
    return member;
  }
  const inviteUrl = (token: string) => portalUrl(config, `invite/${token}`);
  const roles = { type: "array", minItems: 1, maxItems: 10, uniqueItems: true, items: { type: "string", maxLength: 50 } } as const;
  const strict = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  app.get("/api/v1/portal/users", { schema: { tags, summary: "Portalbenutzer des eigenen Unternehmens und vergebbare Rollen; nur Kunden-Admin" } }, async (req) => {
    const p = requireCustomer(req);
    return asCustomerAdmin(p, async (c) => {
      const assignable = await assignableRoles(c, p);
      return {
        roles: assignable.map((r) => r.key),
        // Eigene Rollen des Dienstleisters haben keinen übersetzten Text
        custom: assignable.filter((r) => r.name).map(({ key, name, description }) => ({ key, name, description })),
        value: (await c.query(`${MEMBERS} ORDER BY lower(u.display_name), m.id`, [p.tenantId, p.partnerId, p.userId])).rows,
      };
    });
  });

  app.post("/api/v1/portal/users", {
    config: strict,
    schema: {
      tags, summary: "Portalbenutzer einladen; liefert den Einmal-Link",
      body: { type: "object", additionalProperties: false, required: ["email", "displayName", "roles"], properties: { email: { type: "string", maxLength: 254 }, displayName: { type: "string", maxLength: 200 }, roles } },
    },
  }, async (req, reply) => {
    const p = requireCustomer(req);
    const b = req.body as { email: string; displayName: string; roles: string[] };
    const email = b.email.trim().toLowerCase();
    const issues: Issue[] = [];
    if (!isEmail(email)) issues.push({ field: "email", code: "INVALID_EMAIL" });
    if (!b.displayName.trim()) issues.push({ field: "displayName", code: "REQUIRED" });
    const result = await asCustomerAdmin(p, async (c) => {
      assertValid(issues);
      const roleIds = await resolveRoles(c, p, b.roles);
      if ((await c.query("SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND partner_id = $2", [p.tenantId, p.partnerId])).rows[0].n >= MAX_USERS) throw new AppError(409, "USER_LIMIT");
      // Vorhandene Konten werden nie übernommen; die Meldung sagt nicht, wo die Adresse schon verwendet wird
      const { rows } = await c.query("INSERT INTO app_user (email, display_name) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id", [email, b.displayName.trim()]);
      if (!rows[0]) throw validationError([{ field: "email", code: "EMAIL_UNAVAILABLE" }]);
      const id = await addMembership(c, p.tenantId, rows[0].id, roleIds, p.partnerId);
      const url = inviteUrl(await issueInvite(c, rows[0].id, p.tenantId));
      return { id, inviteUrl: url, emailed: await queueAccountLink(c, config, p.tenantId, rows[0].id, url) };
    });
    return reply.code(201).send(result);
  });

  app.patch("/api/v1/portal/users/:id", {
    schema: {
      tags, summary: "Rollen ändern, Zugang sperren oder wieder freigeben; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, minProperties: 1, properties: { active: { type: "boolean" }, roles } },
    },
  }, async (req, reply) => {
    const p = requireCustomer(req);
    const b = req.body as { active?: boolean; roles?: string[] };
    await asCustomerAdmin(p, async (c) => {
      const member = await loadMember(c, p, idOf(req));
      assertVersion(req.headers["if-match"], member.version);
      if (b.active === false && member.id === p.membershipId) throw new AppError(409, "SELF_LOCKOUT");
      // Schreibt immer, damit auch eine reine Rollenänderung die Version erhöht
      await c.query("UPDATE membership SET active = coalesce($2, active) WHERE id = $1", [member.id, b.active ?? null]);
      if (b.roles) {
        const ids = await resolveRoles(c, p, b.roles);
        await c.query("DELETE FROM membership_role WHERE membership_id = $1 AND role_id <> ALL($2::uuid[])", [member.id, ids]);
        await c.query("INSERT INTO membership_role (tenant_id, membership_id, role_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, member.id, ids]);
      }
      if (b.active === false) {
        await c.query("DELETE FROM app_session WHERE membership_id = $1", [member.id]);
        await c.query("DELETE FROM auth_token WHERE user_id = $1 AND tenant_id = $2", [member.user_id, p.tenantId]);
      }
      // Eine offene Einladung zählt nicht: sonst bliebe das Unternehmen ohne handlungsfähigen Kunden-Admin
      const admins = await c.query(
        `SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id JOIN membership_role mr ON mr.membership_id = m.id JOIN role r ON r.id = mr.role_id
         WHERE m.tenant_id = $1 AND m.partner_id = $2 AND m.active AND u.password_hash IS NOT NULL AND r.key = $3`, [p.tenantId, p.partnerId, ADMIN_ROLE]);
      if (!admins.rowCount) throw new AppError(409, "LAST_CUSTOMER_ADMIN");
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/portal/users/:id/invite", {
    config: strict, schema: { tags, summary: "Neuen Einmal-Link zum Setzen des Passworts erzeugen; der alte verfällt", params: idParams },
  }, async (req) => {
    const p = requireCustomer(req);
    return asCustomerAdmin(p, async (c) => {
      const member = await loadMember(c, p, idOf(req));
      // Für das eigene Konto gibt es den Passwortwechsel, der das bisherige Passwort verlangt
      if (member.id === p.membershipId || !member.active) throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND id <> $2", [member.user_id, member.id])).rowCount) throw new AppError(409, "USER_SHARED");
      await audit(c, p.tenantId, p.userId, "invite_issued", "app_user", member.user_id);
      const url = inviteUrl(await issueInvite(c, member.user_id, p.tenantId));
      return { inviteUrl: url, emailed: await queueAccountLink(c, config, p.tenantId, member.user_id, url) };
    });
  });
}
