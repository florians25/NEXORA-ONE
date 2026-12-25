import type { FastifyInstance } from "fastify";
import { CI_SPECS } from "@nexora/domain";
import { elevated, type Client, type Database } from "../../db.ts";
import { AppError, pickLang } from "../../errors.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { model } from "../model.ts";
import { createPortalTicket, requireCustomer } from "../portal.ts";
import { sendPdf } from "../repair/papers.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { invalid } from "../supply/core.ts";

// Kundensicht auf das eigene Inventar. Nur diese feste Spaltenliste verlässt den Dienst: keine Notizen, Tresor-Verweise, Bezugsquellen oder Einkaufspreise.
const str = { type: "string" } as const, maybe = { type: ["string", "null"] } as const;
const itemSchema = {
  id: str, number: str, name: str, type: str, status: str, manufacturer: str, model: str, serial: str, inventory: str, siteId: maybe, site: maybe, room: str, personId: maybe, person: maybe, ownership: str, ownershipUntil: maybe, purchasedOn: maybe, warrantyUntil: maybe, expiresOn: maybe, replaceOn: maybe,
  value: { ...maybe, description: "Anschaffungswert, nur wenn der Dienstleister ihn freigegeben hat" },
} as const;
const ITEM = `SELECT i.id, i.number, i.name, i.type, i.status, i.manufacturer, i.model, i.serial_number AS serial, i.inventory_number AS inventory, i.site_id AS "siteId", s.name AS site, i.room, i.contact_id AS "personId", nullif(trim(k.first_name || ' ' || k.last_name), '') AS person, i.ownership,
  i.ownership_until::text AS "ownershipUntil", i.purchased_on::text AS "purchasedOn", i.warranty_until::text AS "warrantyUntil", i.expires_on::text AS "expiresOn", i.replace_on::text AS "replaceOn", CASE WHEN i.value_visible AND i.ownership <> 'provider' THEN i.purchase_value::text END AS value, i.specs
  FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id LEFT JOIN contact k ON k.id = i.contact_id`;

export async function portalInventoryRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["portal"], read = { permission: "ci.read" };
  const own = async (c: Client, id: string) => {
    const row = (await c.query(`${ITEM} WHERE i.id = $1`, [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    // jsonb sortiert Schlüssel um; gezeigt wird die fachliche Reihenfolge
    return { ...row, specs: Object.fromEntries(CI_SPECS[row.type as keyof typeof CI_SPECS].filter((k) => row.specs[k]).map((k) => [k, row.specs[k]])) };
  };

  app.get("/api/v1/portal/inventory", { config: read, schema: { tags, summary: "Eigenes Inventar mit den freigegebenen Angaben", response: { 200: { type: "object", properties: { value: { type: "array", items: { type: "object", properties: itemSchema } } } } } } }, async (req) =>
    ({ value: (await db.asPrincipal(requireCustomer(req), (c) => c.query(`${ITEM} WHERE i.managed ORDER BY lower(i.name), i.id LIMIT 5000`))).rows }));

  app.get("/api/v1/portal/inventory/:id", {
    config: read, schema: { tags, summary: "Eigenes Gerät mit technischen Daten und, für Benutzer mit Zugriff auf Dokumente, Übergabeprotokollen", params: idParams, response: { 200: { type: "object", properties: {
      ...itemSchema, specs: { type: "object", additionalProperties: str }, protocols: { type: "array", items: { type: "object", properties: { id: str, number: str, kind: str, person: str, at: str } } } } } } },
  }, async (req) => {
    const p = requireCustomer(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => ({
      ...await own(c, id),
      // Protokolle nennen Personen und tragen Unterschriften
      protocols: p.permissions.has("document.read") ? (await elevated(c, p, () => c.query(
        "SELECT t.id, t.number, t.kind, t.contact_name AS person, to_char(t.handed_over_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS at FROM ci_protocol t WHERE t.partner_id = $1 AND EXISTS (SELECT 1 FROM ci_protocol_item x WHERE x.protocol_id = t.id AND x.ci_id = $2) ORDER BY t.handed_over_at DESC LIMIT 100", [p.partnerId, id]))).rows : [],
    }));
  });

  app.get("/api/v1/portal/inventory-protocols/:id/pdf", { config: { permission: "document.read" }, schema: { tags, summary: "Eigenes Übergabeprotokoll als PDF", params: idParams } }, async (req, reply) => {
    const p = requireCustomer(req);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => (await c.query("SELECT number, file FROM ci_protocol WHERE id = $1 AND partner_id = $2", [idOf(req), p.partnerId])).rows[0]));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, `Uebergabe-${file.number}`, file.file);
  });

  const TEXTS: Record<string, [title: string, intro: string]> = { holder: ["Neuer Besitzer", "Das Gerät hat einen neuen Besitzer"], lost: ["Verloren oder gestohlen", "Das Gerät ist verloren oder gestohlen"], returned: ["Zurückgegeben", "Das Gerät wurde zurückgegeben"], other: ["Angaben falsch", "Die Angaben zum Gerät stimmen nicht"] };
  const tickets = new ODataService(model, db);
  app.post("/api/v1/portal/inventory/:id/report", {
    config: { permission: "ticket.create" },
    schema: { tags, summary: "Änderung zu einem eigenen Gerät melden; erzeugt ein Ticket und ändert das Gerät nicht", params: idParams, body: { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { type: "string", enum: Object.keys(TEXTS) }, personId: { ...uuid, type: ["string", "null"] }, person: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 5000 } } } },
  }, async (req, reply) => {
    const p = requireCustomer(req), b = req.body as { kind: string; personId?: string | null; person?: string; note?: string };
    if (!requirePrincipal(req).permissions.has("ci.read")) throw new AppError(403, "FORBIDDEN");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const item = await own(c, idOf(req)), [title, intro] = TEXTS[b.kind]!, note = b.note?.trim() ?? "";
      const known = b.personId ? (await c.query("SELECT trim(first_name || ' ' || last_name) AS name FROM contact WHERE id = $1", [b.personId])).rows[0] : null;
      if (b.personId && !known) throw invalid("personId", "REFERENCE_INVALID");
      const person = known?.name ?? b.person?.trim() ?? "";
      if (b.kind === "holder" && !person) throw invalid("person", "REQUIRED");
      if (b.kind === "other" && !note) throw invalid("note", "REQUIRED");
      return createPortalTicket(c, p, tickets, pickLang(req.headers["accept-language"]), {
        type: "request", title: `${title}: ${item.name}`.slice(0, 200), siteId: item.siteId, deviceIds: [item.id], ...(b.kind === "lost" ? { impact: 2, urgency: 1 } : {}),
        description: [`${intro}: ${item.name} (${item.number}${item.serial ? `, SN ${item.serial}` : ""}).`, b.kind === "holder" ? `Neu bei: ${person}` : "", note].filter(Boolean).join("\n\n"),
      });
    }));
  });
}
