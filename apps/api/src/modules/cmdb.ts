import { refreshSla } from "./sla.ts";
import type { FastifyInstance } from "fastify";
import { CI_GONE, containsSecret, validateCi } from "@nexora/domain";
import { elevated, type Client, type Database } from "../db.ts";
import { AppError } from "../errors.ts";
import type { Model, Row } from "../odata/edm.ts";
import { customValues, defaults, flag, id, nextNumber, prop, stamps, text } from "./fields.ts";
import { requirePrincipal } from "./auth.ts";

const computed = { computed: true };
const immutable = { immutable: true };
const internal = { permission: "ci.internal" };

/** Führt eine Änderung an Geräten mit Begründung aus; den Verlauf schreibt der Trigger configuration_item_history. */
export async function withCiReason<T>(c: Client, why: { reason?: string; carrier?: string | null; proof?: string; protocol?: string }, run: () => Promise<T>): Promise<T> {
  const set = (reason: string, carrier: string, proof: string, protocol: string) =>
    c.query("SELECT set_config('app.ci_reason', $1, true), set_config('app.ci_carrier', $2, true), set_config('app.ci_proof', $3, true), set_config('app.ci_protocol', $4, true)", [reason, carrier, proof, protocol]);
  await set(why.reason?.trim() ?? "", why.carrier ?? "", why.proof?.trim() ?? "", why.protocol ?? "");
  const result = await run();
  await set("", "", "", "");
  return result;
}

/** Der Kunde einer Verknüpfung folgt aus dem Gerät; dass die Gegenseite dazu passt, erzwingen die Fremdschlüssel. */
async function partnerOf(c: Client, ciId: unknown): Promise<unknown> {
  const { rows } = await c.query("SELECT partner_id FROM configuration_item WHERE id = $1", [ciId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  // Vorgänge und Beziehungen gehören immer zu einem Kunden
  if (!rows[0].partner_id) throw new AppError(409, "CI_OWN");
  return rows[0].partner_id;
}
const required = (next: Row, ...fields: string[]) => fields.filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));

/** OData-Entitäten der CMDB. */
export const cmdb: Model = {
  ConfigurationItems: {
    name: "ConfigurationItems",
    type: "ConfigurationItem",
    table: "configuration_item",
    versioned: true,
    permissions: { read: "ci.read", create: "ci.write", update: "ci.write" },
    search: ["Number", "Name", "Manufacturer", "Model", "SerialNumber", "InventoryNumber"],
    defaultOrder: "Name",
    properties: {
      ...id,
      Number: text("number", 20, computed),
      // null = eigenes Gerät des Betriebs
      PartnerID: prop("partner_id", "Edm.Guid", { nullable: true, ...immutable }),
      SiteID: prop("site_id", "Edm.Guid", { nullable: true }),
      ContactID: prop("contact_id", "Edm.Guid", { nullable: true }),
      Name: text("name", 200),
      Type: text("type", 20),
      Status: text("status", 20),
      Manufacturer: text("manufacturer", 100),
      Model: text("model", 100),
      SerialNumber: text("serial_number", 100),
      InventoryNumber: text("inventory_number", 100),
      Criticality: prop("criticality", "Edm.Int32"),
      WarrantyUntil: prop("warranty_until", "Edm.Date", { nullable: true }),
      ExpiresOn: prop("expires_on", "Edm.Date", { nullable: true }),
      Notes: text("notes", 5000, internal),
      SecretReference: text("secret_reference", 300, internal),
      Present: prop("present", "Edm.Boolean", computed),
      // false = Fremdgerät: nur eine Akte mit Vorgängen, zählt nicht zum Inventar
      Managed: flag("managed"),
      Room: text("room", 100),
      Ownership: text("ownership", 20),
      OwnershipUntil: prop("ownership_until", "Edm.Date", { nullable: true }),
      PurchasedOn: prop("purchased_on", "Edm.Date", { nullable: true }),
      ReplaceOn: prop("replace_on", "Edm.Date", { nullable: true }),
      // Wert, Bezugsquelle und Zuständigkeit sind intern; einen freigegebenen Wert liefert dem Kunden nur modules/inventory/portal.ts
      PurchaseValue: prop("purchase_value", "Edm.Decimal", { scale: 2, nullable: true, ...internal }),
      ValueVisible: prop("value_visible", "Edm.Boolean", internal),
      Supplier: text("supplier", 200, internal),
      ReceiptReference: text("receipt_reference", 200, internal),
      StewardID: prop("steward_id", "Edm.Guid", { nullable: true, ...internal }),
      CustomValues: customValues("asset", "ci.internal"),
      ...stamps,
    },
    navigations: {
      Partner: { target: "BusinessPartners", collection: false, local: "PartnerID", remote: "ID" },
      Site: { target: "Sites", collection: false, local: "SiteID", remote: "ID" },
      Contact: { target: "Contacts", collection: false, local: "ContactID", remote: "ID" },
      Relations: { target: "CiRelations", collection: true, local: "ID", remote: "SourceID" },
      Dependents: { target: "CiRelations", collection: true, local: "ID", remote: "TargetID" },
      TicketLinks: { target: "TicketItems", collection: true, local: "ID", remote: "CiID" },
    },
    async prepare(c, p, next, before) {
      const own = next.PartnerID === null;
      defaults(next, { Name: "", Type: "other", Status: "active", Criticality: 2, Ownership: own ? "provider" : "customer", ValueVisible: false, Managed: true });
      const issues = validateCi(next);
      // Eigene Geräte führt ausdrücklich PartnerID null; ein vergessener Kunde ist ein Fehler
      if (next.PartnerID === undefined) issues.push({ field: "PartnerID", code: "REQUIRED" });
      if (own) for (const [field, wrong] of [["SiteID", !!next.SiteID], ["ContactID", !!next.ContactID], ["Ownership", next.Ownership === "customer"], ["Managed", next.Managed === false]] as const) if (wrong) issues.push({ field, code: "CI_OWN" });
      // Begründungspflichtige Wechsel laufen über POST …/status, damit der Verlauf vollständig bleibt
      if (before && next.Status !== before.Status && (CI_GONE.includes(String(next.Status)) || CI_GONE.includes(String(before.Status)))) issues.push({ field: "Status", code: "CI_STATUS_COMMAND" });
      for (const field of ["Room", "Supplier", "ReceiptReference"]) if (containsSecret(String(next[field] ?? ""))) issues.push({ field, code: "SECRET_IN_TEXT" });
      if (next.StewardID && next.StewardID !== before?.StewardID && !(await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", [next.StewardID])).rowCount) issues.push({ field: "StewardID", code: "REFERENCE_INVALID" });
      if (issues.length) return issues;
      if (!before) next.Number = await elevated(c, p, () => nextNumber(c, "ci"));
      return [];
    },
  },
  CiRelations: {
    name: "CiRelations",
    type: "CiRelation",
    table: "ci_relation",
    versioned: true,
    permissions: { read: "ci.read", create: "ci.write", delete: "ci.write" },
    search: [],
    defaultOrder: "CreatedAt",
    properties: {
      ...id,
      PartnerID: prop("partner_id", "Edm.Guid", computed),
      SourceID: prop("source_id", "Edm.Guid", immutable),
      TargetID: prop("target_id", "Edm.Guid", immutable),
      Kind: text("kind", 20, immutable),
      CreatedAt: stamps.CreatedAt,
    },
    navigations: {
      Source: { target: "ConfigurationItems", collection: false, local: "SourceID", remote: "ID" },
      Target: { target: "ConfigurationItems", collection: false, local: "TargetID", remote: "ID" },
    },
    async prepare(c, _p, next) {
      const issues = required(next, "SourceID", "TargetID", "Kind");
      if (issues.length) return issues;
      if (next.SourceID === next.TargetID) return [{ field: "TargetID", code: "INVALID_VALUE" }];
      next.PartnerID = await partnerOf(c, next.SourceID);
      return [];
    },
  },
  TicketItems: {
    name: "TicketItems",
    type: "TicketItem",
    table: "task_ci",
    versioned: true,
    permissions: { read: "ci.read", create: "ci.write", delete: "ci.write" },
    search: [],
    defaultOrder: "CreatedAt desc",
    properties: {
      ...id,
      PartnerID: prop("partner_id", "Edm.Guid", computed),
      TicketID: prop("task_id", "Edm.Guid", immutable),
      CiID: prop("ci_id", "Edm.Guid", immutable),
      CreatedAt: stamps.CreatedAt,
    },
    navigations: {
      Ticket: { target: "Tickets", collection: false, local: "TicketID", remote: "ID" },
      Ci: { target: "ConfigurationItems", collection: false, local: "CiID", remote: "ID" },
    },
    async prepare(c, _p, next) {
      const issues = required(next, "TicketID", "CiID");
      if (!issues.length) next.PartnerID = await partnerOf(c, next.CiID);
      return issues;
    },
    // Ein Gerätevertrag kann andere Fristen zusagen
    after: (c, p, _id, next) => refreshSla(c, p, next.TicketID as string),
  },
};

const IMPACT_DEPTH = 10;
/** Alles, was direkt oder indirekt von $1 abhängt. UNION je (Gerät, Tiefe) plus Tiefengrenze beendet auch Zyklen. */
const IMPACT = `
  WITH RECURSIVE hit (id, depth) AS (
    SELECT $1::uuid, 0
    UNION
    SELECT r.source_id, h.depth + 1 FROM hit h JOIN ci_relation r ON r.target_id = h.id AND r.kind IN ('depends_on', 'runs_on')
    WHERE h.depth < ${IMPACT_DEPTH}
  )
  SELECT i.id, i.number, i.name, i.type, i.status, i.criticality, min(h.depth) AS depth
  FROM hit h JOIN configuration_item i ON i.id = h.id
  WHERE i.id <> $1
  GROUP BY i.id
  ORDER BY depth, lower(i.name), i.id`;

export async function cmdbPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/configuration-items/:id/impact", {
    config: { permission: "ci.read" },
    schema: {
      tags: ["cmdb"], summary: "Direkt und indirekt abhängige Geräte",
      params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
    },
  }, async (req) => {
    const { id: ciId } = req.params as { id: string };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      if (!(await c.query("SELECT 1 FROM configuration_item WHERE id = $1", [ciId])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { value: (await c.query(IMPACT, [ciId])).rows };
    });
  });

  app.get("/api/v1/configuration-items/duplicates", {
    config: { permission: "ci.write" },
    schema: {
      tags: ["cmdb"], summary: "Hinweis auf Geräte mit gleicher Seriennummer (keine Sperre)",
      querystring: {
        type: "object", additionalProperties: false, required: ["serialNumber"],
        properties: { serialNumber: { type: "string", maxLength: 100 }, manufacturer: { type: "string", maxLength: 100 }, excludeId: { type: "string", format: "uuid" } },
      },
    },
  }, async (req) => {
    const q = req.query as { serialNumber: string; manufacturer?: string; excludeId?: string };
    if (!q.serialNumber.trim()) return { value: [] };
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT id, number, name FROM configuration_item
       WHERE lower(serial_number) = lower($1) AND lower(manufacturer) = lower($2) AND id IS DISTINCT FROM $3::uuid ORDER BY number LIMIT 10`,
      [q.serialNumber.trim(), (q.manufacturer ?? "").trim(), q.excludeId ?? null]));
    return { value: rows };
  });
}
