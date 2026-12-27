import type { FastifyInstance } from "fastify";
import { CI_SPECS, CI_STATUSES, ciStatusIssues, cleanSpecs, DATA_CARRIERS, type CiStatusChange } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";

export interface ItemRow { id: string; version: number; number: string; partner_id: string; contact_id: string | null; name: string; type: string; status: string; present: boolean; serial_number: string; site_id: string | null; room: string }
/** Sperrt ein Gerät und prüft den Stand, den der Benutzer vor sich hatte. */
export async function lockItem(c: Client, id: string, ifMatch: string | undefined): Promise<ItemRow> {
  const row = (await c.query("SELECT * FROM configuration_item WHERE id = $1 FOR UPDATE", [id])).rows[0] as ItemRow | undefined;
  if (!row) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, row.version);
  return row;
}
export const internalOnly = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

/** Wer ein Gerät hatte, mit Protokollen */
export const HOLDERS = `SELECT h.id, h.contact_id AS "contactId", trim(k.first_name || ' ' || k.last_name) AS name, h.since, h.until, i.id AS "issueId", i.number AS "issueNumber", r.id AS "returnId", r.number AS "returnNumber", h.created_by_name AS "by"
  FROM ci_holder h JOIN contact k ON k.id = h.contact_id LEFT JOIN ci_protocol i ON i.id = h.issue_id LEFT JOIN ci_protocol r ON r.id = h.return_id WHERE h.ci_id = $1 ORDER BY h.until DESC NULLS FIRST, h.since DESC NULLS LAST, h.id LIMIT 200`;

export async function itemRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["inventory"], read = { permission: "ci.internal" }, write = { permission: "ci.write" };

  app.get("/api/v1/inventory/items/:id", { config: read, schema: { tags, summary: "Technische Daten, Zustandsverlauf und bisherige Besitzer eines Geräts", params: idParams } }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const item = (await c.query(
        `SELECT i.id, i.version, i.number, i.name, i.type, i.status, i.present, i.serial_number AS serial, i.partner_id AS "partnerId", i.contact_id AS "contactId", i.specs, i.purchase_value::text AS value, i.value_visible AS "valueVisible", u.display_name AS steward FROM configuration_item i LEFT JOIN app_user u ON u.id = i.steward_id WHERE i.id = $1`, [id])).rows[0];
      if (!item) throw new AppError(404, "NOT_FOUND");
      return {
        ...item, specKeys: CI_SPECS[item.type as keyof typeof CI_SPECS],
        lifecycle: (await c.query(`SELECT id, from_status AS "from", to_status AS "to", reason, data_carrier AS "dataCarrier", data_proof AS "dataProof", created_by_name AS "by", created_at AS at FROM ci_lifecycle WHERE ci_id = $1 ORDER BY created_at DESC, id LIMIT 200`, [id])).rows,
        holders: (await c.query(HOLDERS, [id])).rows,
        seen: (await c.query(`SELECT s.name AS source, l.last_seen_at AS at FROM device_link l JOIN device_source s ON s.id = l.source_id WHERE l.ci_id = $1 AND l.last_seen_at IS NOT NULL ORDER BY l.last_seen_at DESC LIMIT 1`, [id])).rows[0] ?? null,
      };
    });
  });

  app.put("/api/v1/inventory/items/:id/specs", {
    config: write,
    schema: { tags, summary: "Technische Daten ersetzen; erlaubt ist nur, was zur Geräteart gehört. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["specs"], properties: { specs: { type: "object", maxProperties: 20, additionalProperties: { type: "string", maxLength: 300 } } } } },
  }, async (req) => {
    const p = internalOnly(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const item = await lockItem(c, idOf(req), req.headers["if-match"]), { specs, issues } = cleanSpecs(item.type, (req.body as { specs: Record<string, string> }).specs);
      assertValid(issues);
      const { rows } = await c.query("UPDATE configuration_item SET specs = $2 WHERE id = $1 RETURNING version", [item.id, JSON.stringify(specs)]);
      return { version: rows[0].version as number, specs };
    });
  });

  app.post("/api/v1/inventory/items/:id/status", {
    config: write,
    schema: {
      tags, summary: "Zustand ändern; Verlust, Ausmusterung und Entsorgung verlangen eine Begründung, Außerbetriebnahme eine Angabe zum Datenträger. Verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["status", "reason"], properties: { status: { type: "string", enum: CI_STATUSES }, reason: { type: "string", maxLength: 2000 }, dataCarrier: { type: ["string", "null"], enum: [...DATA_CARRIERS, null] }, dataProof: { type: "string", maxLength: 500 } } },
    },
  }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), b = req.body as CiStatusChange;
    return db.asPrincipal(p, async (c) => {
      const item = await lockItem(c, idOf(req), req.headers["if-match"]);
      assertValid(ciStatusIssues(item.type, item.status, b));
      // Wer ein Gerät ins Lager legt oder außer Betrieb nimmt, beendet damit die Zuordnung; bei Verlust bleibt der letzte Besitzer sichtbar
      const ends = ["stock", "retired", "disposed"].includes(b.status);
      return withCiReason(c, { reason: b.reason, carrier: b.dataCarrier ?? null, proof: b.dataProof ?? "" }, async () => ({
        version: (await c.query("UPDATE configuration_item SET status = $2, contact_id = CASE WHEN $3 THEN NULL ELSE contact_id END WHERE id = $1 RETURNING version", [item.id, b.status, ends])).rows[0].version as number, status: b.status,
      }));
    });
  });
}
