import { isConsumer } from "../consumer.ts";
import type { FastifyInstance } from "fastify";
import { CI_GONE, serialKey } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { invalid } from "../supply/core.ts";

/** Was ohne laufende Betreuung in die Werkstatt kommt */
export const FOREIGN_TYPES = ["workstation", "server", "network", "printer", "mobile", "other"] as const;
const line = (max: number) => ({ type: "string", maxLength: max }) as const;
export const CUSTOMER_BODY = {
  type: "object", additionalProperties: false, required: ["kind"], description: "Laufkundschaft: legt Kunde, Ansprechpartner und bei Angaben die Anschrift an. `separate` bestätigt, dass ein ähnlicher Kunde nicht gemeint ist",
  properties: {
    kind: { type: "string", enum: ["person", "company"] }, name: line(200), firstName: line(100), lastName: line(100), email: line(254), phone: line(50),
    street: line(200), postalCode: line(20), city: line(100), country: { type: "string", pattern: "^[A-Za-z]{2}$" }, separate: { type: "boolean" },
  },
} as const;
export interface NewCustomer { kind: "person" | "company"; name?: string; firstName?: string; lastName?: string; email?: string; phone?: string; street?: string; postalCode?: string; city?: string; country?: string; separate?: boolean }
export const DEVICE_BODY = {
  type: "object", additionalProperties: false, required: ["type"], description: "Legt eine Geräteakte an oder findet die vorhandene über die Seriennummer. `managed: false` ist ein Fremdgerät, das nicht zum Inventar zählt",
  properties: { type: { type: "string", enum: FOREIGN_TYPES }, managed: { type: "boolean" } },
} as const;
export interface NewDevice { type: (typeof FOREIGN_TYPES)[number]; managed?: boolean }

const SERIAL = (column: string) => `upper(regexp_replace(${column}, '\\s', '', 'g'))`;
const DIGITS = (column: string) => `phone_key(${column})`;
/** Dieselbe Form wie phone_key() in der Datenbank */
export const phoneKey = (phone: string) => phone.replace(/\D/g, "").replace(/^(0049|49|0)/, "");
/** Kunden mit gleicher E-Mail-Adresse oder Telefonnummer, auch über ihre Ansprechpartner */
const SAME_CUSTOMER = `SELECT DISTINCT b.id, b.number, b.name, b.email, b.phone, b.walk_in AS "walkIn" FROM business_partner b LEFT JOIN contact k ON k.partner_id = b.id
  WHERE b.merged_into_id IS NULL AND b.status <> 'archived' AND (($1 <> '' AND $1 IN (lower(b.email), lower(k.email))) OR (length($2) > 5 AND $2 IN (${DIGITS("b.phone")}, ${DIGITS("k.phone")}, ${DIGITS("k.mobile")}))) ORDER BY b.name LIMIT 10`;

/** Anlegen über den OData-Dienst: dieselben Prüfungen und Nummern wie in den Stammdaten. Feldnamen der Meldungen folgen der Eingabe. */
export async function create(odata: ODataService, c: Client, p: Principal, set: string, body: object, prefix: string): Promise<string> {
  try { return (JSON.parse((await odata.execute({ method: "POST", url: set, headers: {}, body }, p, c)).body!) as { ID: string }).ID; }
  catch (e) {
    if (e instanceof AppError && e.issues.length) throw validationError(e.issues.map((i) => ({ ...i, field: `${prefix}${i.field.charAt(0).toLowerCase()}${i.field.slice(1)}` })));
    throw e;
  }
}
/** Legt nur an, was die Annahme braucht. Das Recht partner.walkin öffnet deshalb die Stammdaten nicht. */
export async function createWalkIn(odata: ODataService, c: Client, p: Principal, b: NewCustomer): Promise<{ partnerId: string; contactId: string | null; siteId: string | null }> {
  if (!p.permissions.has("partner.walkin") && !p.permissions.has("partner.write")) throw new AppError(403, "FORBIDDEN");
  const v = Object.fromEntries(Object.entries(b).map(([k, x]) => [k, typeof x === "string" ? x.trim() : x])) as unknown as NewCustomer;
  if (!v.email && !v.phone) throw invalid("customer.phone", "CONTACT_REQUIRED");
  if (!v.separate) {
    const known = (await c.query(SAME_CUSTOMER, [v.email?.toLowerCase() ?? "", phoneKey(v.phone ?? "")])).rows[0];
    if (known) throw new AppError(409, "CUSTOMER_KNOWN", { hint: `${known.number} ${known.name}` });
  }
  const own: Principal = { ...p, permissions: new Set([...p.permissions, "partner.read", "partner.write", "partner.internal"]) };
  const partnerId = await create(odata, c, own, "BusinessPartners", {
    Kind: v.kind, IsCustomer: true, WalkIn: true, Email: v.email ?? "", Phone: v.phone ?? "", ...(v.kind === "company" ? { Name: v.name ?? "" } : { FirstName: v.firstName ?? "", LastName: v.lastName ?? "" }),
  }, "customer.");
  const siteId = v.street || v.postalCode || v.city
    ? await create(odata, c, own, "Sites", { PartnerID: partnerId, Name: "Hauptanschrift", Street: v.street ?? "", PostalCode: v.postalCode ?? "", City: v.city ?? "", Country: v.country ?? "DE", IsPrimary: true, IsBilling: true, IsDelivery: true }, "customer.") : null;
  const contactId = v.lastName ? await create(odata, c, own, "Contacts", { PartnerID: partnerId, FirstName: v.firstName ?? "", LastName: v.lastName, Email: v.email ?? "", Phone: v.phone ?? "", IsPrimary: true }, "customer.") : null;
  return { partnerId, contactId, siteId };
}

export interface DeviceFacts { partnerId: string; name: string; manufacturer: string; model: string; serial: string; siteId: string | null; contactId: string | null }
/** Findet die Akte über die Seriennummer oder legt sie an. Ein betreutes Gerät bleibt betreut. */
export async function registerDevice(odata: ODataService, c: Client, p: Principal, d: DeviceFacts, b: NewDevice): Promise<string> {
  const key = serialKey(d.serial);
  if (key) {
    const { rows } = await c.query(`SELECT id, status FROM configuration_item WHERE partner_id = $1 AND serial_number <> '' AND ${SERIAL("serial_number")} = $2 ORDER BY managed DESC, created_at`, [d.partnerId, key]);
    const usable = rows.find((r) => !CI_GONE.includes(r.status));
    if (usable) return usable.id as string;
  }
  return create(odata, c, p, "ConfigurationItems", { PartnerID: d.partnerId, Name: d.name.trim(), Type: b.type, Status: "active", Managed: b.managed ?? false, Manufacturer: d.manufacturer.trim(), Model: d.model.trim(), SerialNumber: d.serial.trim(), SiteID: d.siteId, ContactID: d.contactId }, "device.");
}

export type OpenTicket = boolean | "auto";
export const OPEN_TICKET = { enum: [true, false, "auto"], description: "Legt ein Ticket zur Reparatur an; `auto` entscheidet nach der Einstellung der Werkstatt, zunächst nur bei Firmenkunden" } as const;
/** Firmen haben Fristen und Schriftverkehr am Ticket; für Laufkundschaft genügt die Reparatur. Ohne Recht auf Tickets entsteht bei `auto` keins. */
export async function wantsTicket(c: Client, p: Principal, partnerId: string, wish: OpenTicket | undefined): Promise<boolean> {
  if (wish !== "auto") return !!wish;
  if (!p.permissions.has("ticket.create")) return false;
  const rule = (await c.query("SELECT intake_ticket AS rule FROM repair_settings")).rows[0]?.rule;
  return rule === "always" || (rule === "company" && !(await isConsumer(c, partnerId)));
}
/** Vorgang am Service Desk zur Annahme; Kunde und Team verfolgen die Reparatur dort. */
export async function openTicket(odata: ODataService, c: Client, p: Principal, d: { partnerId: string; siteId: string | null; contactId: string | null; name: string; symptom: string }): Promise<string> {
  return create(odata, c, p, "Tickets", { Type: "incident", PartnerID: d.partnerId, SiteID: d.siteId, ...(p.permissions.has("ticket.internal") ? { ContactID: d.contactId } : {}), Title: `Reparatur: ${d.name}`.slice(0, 200), Description: d.symptom, Impact: 3, Urgency: 3 }, "ticket.");
}

export async function repairIntakeRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/repair-intake/lookup", {
    config: { permission: "repair.write" },
    schema: {
      tags: ["repair"], summary: "Bekannte Geräte und Kunden zu Seriennummer, Geräte- oder Inventarnummer, Name, E-Mail-Adresse oder Telefonnummer; mit früheren Reparaturen",
      querystring: { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 1, maxLength: 200 } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), q = (req.query as { q: string }).q.trim(), key = serialKey(q);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (key.length < 3) return { devices: [], repairs: [], customers: [] };
    return db.asPrincipal(p, async (c) => ({
      devices: p.permissions.has("ci.read") ? (await c.query(
        `SELECT i.id, i.number, i.name, i.type, i.status, i.managed, i.manufacturer, i.model, i.serial_number AS serial, i.partner_id AS "partnerId", b.name AS "partnerName", i.contact_id AS "contactId", i.site_id AS "siteId",
                (SELECT count(*)::int FROM repair_order o WHERE o.ci_id = i.id) AS repairs, (SELECT max(o.created_at) FROM repair_order o WHERE o.ci_id = i.id) AS "lastAt",
                (SELECT json_build_object('id', o.id, 'number', o.number) FROM repair_order o WHERE o.ci_id = i.id AND o.status NOT IN ('handed_over', 'closed', 'cancelled')) AS open
         FROM configuration_item i JOIN business_partner b ON b.id = i.partner_id
         WHERE (i.serial_number <> '' AND ${SERIAL("i.serial_number")} = $1) OR upper(i.number) = $1 OR (i.inventory_number <> '' AND upper(i.inventory_number) = $1) ORDER BY i.managed DESC, i.name LIMIT 10`, [key])).rows : [],
      // Reparaturen ohne Geräteakte, zum Beispiel aus der Zeit vor den Fremdgeräten
      repairs: (await c.query(`SELECT o.id, o.number, o.device_name AS name, o.partner_id AS "partnerId", b.name AS "partnerName", o.status, o.created_at AS at FROM repair_order o JOIN business_partner b ON b.id = o.partner_id
         WHERE o.ci_id IS NULL AND o.serial_number <> '' AND ${SERIAL("o.serial_number")} = $1 ORDER BY o.created_at DESC LIMIT 10`, [key])).rows,
      customers: p.permissions.has("partner.read") ? (await c.query(
        `SELECT DISTINCT b.id, b.number, b.name, b.email, b.phone, b.walk_in AS "walkIn" FROM business_partner b LEFT JOIN contact k ON k.partner_id = b.id
         WHERE b.is_customer AND b.merged_into_id IS NULL AND b.status = 'active' AND (strpos(lower(b.name), $1) > 0 OR strpos(lower(trim(k.first_name || ' ' || k.last_name)), $1) > 0 OR upper(b.number) = upper($1) OR upper(b.customer_number) = upper($1)
           OR $1 IN (lower(b.email), lower(k.email)) OR (length($2) > 5 AND $2 IN (${DIGITS("b.phone")}, ${DIGITS("k.phone")}, ${DIGITS("k.mobile")}))) ORDER BY b.name LIMIT 10`, [q.toLowerCase(), phoneKey(q)])).rows : [],
    }));
  });
}
