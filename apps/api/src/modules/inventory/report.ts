import type { FastifyInstance } from "fastify";
import { localDay, toCsv } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { recipient, euro, sendPdf } from "../repair/papers.ts";
import { day, uuid } from "../rest.ts";
import { actorName } from "../supply/core.ts";
import { germanDay, germanNumber, paperTenant, renderPaper } from "../supply/pdf.ts";
import { internalOnly } from "./items.ts";

// Übersicht und Bericht je Kunde. Gezählt wird der Bestand (configuration_item.present).

/** Arten, die eine Person benutzt, und Arten mit Seriennummer; die Liste der Geräte filtert nach denselben Arten. */
const PERSONAL = "('workstation', 'mobile')", HARDWARE = "('workstation', 'server', 'network', 'printer', 'mobile')";
const SCOPE = "i.partner_id = $1 AND ($2::uuid IS NULL OR i.site_id = $2) AND i.present";

async function overview(c: Client, partnerId: string, siteId: string | null, until: string) {
  const partner = (await c.query("SELECT id, name FROM business_partner WHERE id = $1", [partnerId])).rows[0];
  if (!partner) throw new AppError(404, "NOT_FOUND");
  const rows = async (sql: string, args: unknown[] = [partnerId, siteId]) => (await c.query(sql, args)).rows;
  const today = "(now() AT TIME ZONE 'Europe/Berlin')::date";
  const [head] = await rows(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE i.contact_id IS NULL AND i.type IN ${PERSONAL})::int AS "noPerson", count(*) FILTER (WHERE i.site_id IS NULL AND i.type IN ${HARDWARE})::int AS "noSite", count(*) FILTER (WHERE i.serial_number = '' AND i.type IN ${HARDWARE})::int AS "noSerial",
            count(*) FILTER (WHERE i.warranty_until < ${today})::int AS "warrantyOver", count(*) FILTER (WHERE i.warranty_until BETWEEN ${today} AND $3::date)::int AS "warrantyDue", count(*) FILTER (WHERE i.replace_on <= $3::date)::int AS "replaceDue",
            count(*) FILTER (WHERE i.ownership_until <= $3::date)::int AS "ownershipDue", coalesce(sum(i.purchase_value) FILTER (WHERE i.ownership <> 'provider'), 0)::text AS value, count(*) FILTER (WHERE i.purchase_value IS NULL AND i.ownership <> 'provider' AND i.type IN ${HARDWARE})::int AS "noValue"
     FROM configuration_item i WHERE ${SCOPE}`, [partnerId, siteId, until]);
  return {
    partner: partner.name as string, ...head,
    types: await rows(`SELECT i.type AS key, count(*)::int AS count FROM configuration_item i WHERE ${SCOPE} GROUP BY 1 ORDER BY 2 DESC, 1`),
    ages: await rows(`SELECT key, count(*)::int AS count FROM (SELECT CASE WHEN i.purchased_on IS NULL THEN 'unknown' WHEN i.purchased_on > ${today} - interval '1 year' THEN 'y1' WHEN i.purchased_on > ${today} - interval '3 years' THEN 'y3' WHEN i.purchased_on > ${today} - interval '5 years' THEN 'y5' ELSE 'old' END AS key
      FROM configuration_item i WHERE ${SCOPE} AND i.type IN ${HARDWARE}) x GROUP BY 1 ORDER BY array_position(ARRAY['y1','y3','y5','old','unknown'], key)`),
    sites: await rows("SELECT id, name FROM site WHERE partner_id = $1 ORDER BY lower(name)", [partnerId]),
    rooms: (await rows(`SELECT DISTINCT i.room FROM configuration_item i WHERE ${SCOPE} AND i.room <> '' ORDER BY 1 LIMIT 500`)).map((r) => r.room as string),
    people: await rows("SELECT id, trim(first_name || ' ' || last_name) AS name FROM contact WHERE partner_id = $1 ORDER BY lower(last_name), lower(first_name)", [partnerId]),
    openCounts: await rows("SELECT id, number, site_name AS site FROM ci_count WHERE partner_id = $1 AND status = 'open' ORDER BY created_at DESC", [partnerId]),
  };
}

const TYPE: Record<string, string> = { workstation: "Arbeitsplatz", server: "Server", vm: "Virtuelle Maschine", network: "Netzwerk", printer: "Drucker", mobile: "Mobilgerät", cloud_service: "Cloud-Dienst", domain: "Domain", certificate: "Zertifikat", software: "Software", service: "Dienst", other: "Sonstiges" };
const STATUS: Record<string, string> = { planned: "Geplant", stock: "Lager/Reserve", active: "Aktiv", in_repair: "In Reparatur" };
const OWNER: Record<string, string> = { customer: "Kunde", leased: "Leasing", rented: "Miete", provider: "Dienstleister" };
/** Der Bericht ist zum Weitergeben an den Kunden gedacht: Werte nur, wenn sie freigegeben sind; Notizen, Bezugsquelle und Tresor-Verweise nie. */
const reportRows = async (c: Client, partnerId: string, siteId: string | null) => (await c.query(
  `SELECT i.number, i.name, i.type, i.status, i.manufacturer, i.model, i.serial_number AS serial, i.inventory_number AS inventory, coalesce(s.name, '') AS site, i.room, coalesce(trim(k.first_name || ' ' || k.last_name), '') AS person, i.ownership, i.ownership_until::text AS ownership_until,
          i.purchased_on::text AS purchased, i.warranty_until::text AS warranty, i.replace_on::text AS replace, CASE WHEN i.value_visible THEN i.purchase_value::text END AS value
   FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id LEFT JOIN contact k ON k.id = i.contact_id WHERE ${SCOPE} ORDER BY lower(coalesce(s.name, '')), lower(i.name), i.id LIMIT 5000`, [partnerId, siteId])).rows as Record<string, string | null>[];

async function reportPdf(c: Client, p: Principal, partnerId: string, siteId: string | null) {
  const partner = (await c.query("SELECT name, number, customer_number FROM business_partner WHERE id = $1", [partnerId])).rows[0];
  if (!partner) throw new AppError(404, "NOT_FOUND");
  const rows = await reportRows(c, partnerId, siteId), site = siteId ? (await c.query("SELECT name FROM site WHERE id = $1 AND partner_id = $2", [siteId, partnerId])).rows[0] : null;
  if (siteId && !site) throw new AppError(409, "REFERENCE_INVALID");
  const total = (await c.query(`SELECT sum(i.purchase_value)::text AS value FROM configuration_item i WHERE ${SCOPE} AND i.value_visible`, [partnerId, siteId])).rows[0].value as string | null;
  const lines = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join("\n");
  const file = await renderPaper({
    title: "Inventarbericht", number: "", draft: false, createdAt: new Date(), createdBy: await actorName(c, p), tenant: await paperTenant(c, p), recipient: await recipient(c, partnerId, null, siteId),
    facts: [["Datum", germanDay(localDay(Date.now(), "Europe/Berlin"))], ["Kunden-Nummer", partner.customer_number ?? partner.number], ["Standort", site?.name ?? "alle Standorte"], ["Geräte und Systeme", String(rows.length)]], intro: "",
    columns: [{ title: "Gerät", width: 0.28 }, { title: "Kennung", width: 0.19 }, { title: "Ort und Person", width: 0.2 }, { title: "Zeitplan", width: 0.19 }, { title: "Wert", width: 0.14, align: "right" }],
    rows: rows.map((r) => [lines(r.name, [r.manufacturer, r.model].filter(Boolean).join(" "), `${TYPE[r.type!]}, ${STATUS[r.status!]}`), lines(r.number, r.serial && `SN ${r.serial}`, r.inventory && `Inv. ${r.inventory}`), lines(r.site, r.room, r.person),
      lines(r.purchased && `Kauf ${germanDay(r.purchased)}`, r.warranty && `Garantie ${germanDay(r.warranty)}`, r.replace && `Ersatz ${germanDay(r.replace)}`, r.ownership !== "customer" && `${OWNER[r.ownership!]}${r.ownership_until ? ` bis ${germanDay(r.ownership_until)}` : ""}`), r.value ? euro(r.value) : ""]),
    totals: total ? [["Summe der ausgewiesenen Werte", euro(total)]] : [], closing: total ? ["Werte sind Anschaffungswerte der freigegebenen Geräte, keine Zeitwerte."] : [],
  });
  return { file, number: partner.number as string, count: rows.length };
}

const HEADER = ["Nummer", "Name", "Art", "Zustand", "Hersteller", "Modell", "Seriennummer", "Inventarnummer", "Standort", "Raum", "Person", "Eigentum", "Eigentum bis", "Angeschafft", "Garantie bis", "Ersatz geplant", "Anschaffungswert"];
export async function reportRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["inventory"], config = { permission: "ci.internal" };
  const query = (more: object = {}, required: string[] = []) => ({ type: "object", additionalProperties: false, required: ["partnerId", ...required], properties: { partnerId: uuid, siteId: uuid, ...more } });
  interface Query { partnerId: string; siteId?: string; until: string }

  app.get("/api/v1/inventory/overview", { config, schema: { tags, summary: "Kennzahlen zum Inventar eines Kunden; Garantie, Ersatz und Vertragsende bis zum Tag `until`", querystring: query({ until: day }, ["until"]) } }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), q = req.query as Query;
    return db.asPrincipal(p, (c) => overview(c, q.partnerId, q.siteId ?? null, q.until));
  });
  app.get("/api/v1/inventory/report", { config, schema: { tags, summary: "Inventarbericht eines Kunden als PDF, zum Weitergeben", querystring: query() } }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req)), q = req.query as Query;
    const { file, number } = await db.asPrincipal(p, async (c) => {
      const r = await reportPdf(c, p, q.partnerId, q.siteId ?? null);
      await audit(c, p.tenantId, p.userId, "export", "configuration_item", null, { rows: r.count });
      return r;
    });
    return sendPdf(reply, `Inventar-${number}`, file);
  });
  app.get("/api/v1/exports/inventory", { config, schema: { tags, summary: "Inventarbericht eines Kunden als CSV, mit denselben Angaben wie das PDF", querystring: query() } }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req)), q = req.query as Query;
    const rows = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1", [q.partnerId])).rowCount) throw new AppError(404, "NOT_FOUND");
      const list = await reportRows(c, q.partnerId, q.siteId ?? null);
      await audit(c, p.tenantId, p.userId, "export", "configuration_item", null, { rows: list.length });
      return list;
    });
    const csv = toCsv([HEADER, ...rows.map((r) => [r.number, r.name, TYPE[r.type!], STATUS[r.status!], r.manufacturer, r.model, r.serial, r.inventory, r.site, r.room, r.person, OWNER[r.ownership!], germanDay(r.ownership_until), germanDay(r.purchased), germanDay(r.warranty), germanDay(r.replace), r.value ? germanNumber(r.value, 2) : ""].map((v) => v ?? ""))]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="inventar.csv"').header("cache-control", "private, no-store").send(`\uFEFF${csv}`);
  });
}
