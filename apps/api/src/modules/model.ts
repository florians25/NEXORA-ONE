import { normalizeVatId, validateContact, validatePartner, validateSite } from "@nexora/domain";
import type { Client } from "../db.ts";
import { AppError } from "../errors.ts";
import type { EdmType, Model, Property, Row } from "../odata/edm.ts";

const prop = (column: string, type: EdmType, more: Partial<Property> = {}): Property => ({ column, type, ...more });
const text = (column: string, maxLength: number, more: Partial<Property> = {}) => prop(column, "Edm.String", { maxLength, ...more });
const flag = (column: string) => prop(column, "Edm.Boolean");
const id = { ID: prop("id", "Edm.Guid", { computed: true }) };
const stamps = {
  CreatedAt: prop("created_at", "Edm.DateTimeOffset", { computed: true }),
  UpdatedAt: prop("updated_at", "Edm.DateTimeOffset", { computed: true }),
};

/** Vergibt transaktional die nächste Nummer; die Zeilensperre verhindert Dubletten. */
export async function nextNumber(c: Client, object: string): Promise<string> {
  const { rows } = await c.query(
    "UPDATE number_range SET next_value = next_value + 1 WHERE object = $1 AND next_value <= max_value RETURNING prefix || (next_value - 1) AS number", [object]);
  if (!rows[0]) throw new AppError(409, "NUMBER_RANGE_EXHAUSTED");
  return rows[0].number;
}

const defaults = (next: Row, values: Row) => { for (const [k, v] of Object.entries(values)) next[k] ??= v; };

/** Höchstens ein Haupteintrag je Partner: der neue löst den bisherigen ab. */
async function replacePrimary(c: Client, table: "site" | "contact", next: Row, before: Row | null) {
  if (next.IsPrimary && !before?.IsPrimary)
    await c.query(`UPDATE ${table} SET is_primary = false WHERE partner_id = $1 AND is_primary`, [next.PartnerID]);
}

export const model: Model = {
  BusinessPartners: {
    name: "BusinessPartners",
    type: "BusinessPartner",
    table: "business_partner",
    versioned: true,
    permissions: { read: "partner.read", create: "partner.write", update: "partner.write" },
    search: ["Name", "NameAddition", "Number", "CustomerNumber", "SupplierNumber", "Email"],
    defaultOrder: "Name",
    properties: {
      ...id,
      Number: text("number", 20, { computed: true }),
      Kind: text("kind", 10),
      IsCustomer: flag("is_customer"),
      IsSupplier: flag("is_supplier"),
      IsProspect: flag("is_prospect"),
      CustomerNumber: text("customer_number", 20, { computed: true, nullable: true }),
      SupplierNumber: text("supplier_number", 20, { computed: true, nullable: true }),
      Name: text("name", 200),
      NameAddition: text("name_addition", 200),
      FirstName: text("first_name", 100),
      LastName: text("last_name", 100),
      Email: text("email", 254),
      Phone: text("phone", 50),
      Website: text("website", 300),
      VatID: text("vat_id", 20, { nullable: true }),
      TaxNumber: text("tax_number", 30, { nullable: true, permission: "partner.internal" }),
      BuyerReference: text("buyer_reference", 100, { nullable: true }),
      PaymentTermID: prop("payment_term_id", "Edm.Guid", { nullable: true, permission: "partner.internal" }),
      Status: text("status", 10),
      InternalNote: text("internal_note", 5000, { permission: "partner.internal" }),
      ...stamps,
    },
    navigations: {
      Sites: { target: "Sites", collection: true, local: "ID", remote: "PartnerID" },
      Contacts: { target: "Contacts", collection: true, local: "ID", remote: "PartnerID" },
      PaymentTerm: { target: "PaymentTerms", collection: false, local: "PaymentTermID", remote: "ID" },
    },
    async prepare(c, _p, next, before) {
      defaults(next, { Kind: "company", Status: "active", IsCustomer: false, IsSupplier: false, IsProspect: false, Name: "" });
      if (typeof next.VatID === "string") next.VatID = normalizeVatId(next.VatID);
      if (next.Kind === "person") next.Name = [next.FirstName, next.LastName].filter(Boolean).join(" ");
      const issues = validatePartner(next);
      if (issues.length) return issues;
      // Nummern bleiben nach der Vergabe dauerhaft bestehen, auch wenn die Rolle entfällt
      if (!before) next.Number = await nextNumber(c, "partner");
      if (next.IsCustomer && !next.CustomerNumber) next.CustomerNumber = await nextNumber(c, "customer");
      if (next.IsSupplier && !next.SupplierNumber) next.SupplierNumber = await nextNumber(c, "supplier");
      return [];
    },
  },
  Sites: {
    name: "Sites",
    type: "Site",
    table: "site",
    versioned: true,
    permissions: { read: "partner.read", create: "partner.write", update: "partner.write", delete: "partner.write" },
    search: ["Name", "Street", "PostalCode", "City"],
    defaultOrder: "IsPrimary desc,Name",
    properties: {
      ...id,
      PartnerID: prop("partner_id", "Edm.Guid", { immutable: true }),
      Name: text("name", 200),
      Street: text("street", 200),
      AddressAddition: text("address_addition", 200),
      PostalCode: text("postal_code", 20),
      City: text("city", 100),
      Country: text("country", 2),
      FederalState: text("federal_state", 5, { nullable: true }),
      Phone: text("phone", 50),
      AccessNote: text("access_note", 2000),
      IsPrimary: flag("is_primary"),
      IsBilling: flag("is_billing"),
      IsDelivery: flag("is_delivery"),
      ...stamps,
    },
    navigations: { Partner: { target: "BusinessPartners", collection: false, local: "PartnerID", remote: "ID" } },
    async prepare(c, _p, next, before) {
      defaults(next, { Country: "DE" });
      next.Country = String(next.Country).toUpperCase();
      const issues = validateSite(next);
      if (!issues.length) await replacePrimary(c, "site", next, before);
      return issues;
    },
  },
  Contacts: {
    name: "Contacts",
    type: "Contact",
    table: "contact",
    versioned: true,
    permissions: { read: "partner.read", create: "partner.write", update: "partner.write", delete: "partner.write" },
    search: ["FirstName", "LastName", "Email", "Phone", "Mobile"],
    defaultOrder: "IsPrimary desc,LastName,FirstName",
    properties: {
      ...id,
      PartnerID: prop("partner_id", "Edm.Guid", { immutable: true }),
      SiteID: prop("site_id", "Edm.Guid", { nullable: true }),
      Salutation: text("salutation", 50),
      FirstName: text("first_name", 100),
      LastName: text("last_name", 100),
      JobTitle: text("job_title", 100),
      Email: text("email", 254),
      Phone: text("phone", 50),
      Mobile: text("mobile", 50),
      IsPrimary: flag("is_primary"),
      ...stamps,
    },
    navigations: {
      Partner: { target: "BusinessPartners", collection: false, local: "PartnerID", remote: "ID" },
      Site: { target: "Sites", collection: false, local: "SiteID", remote: "ID" },
    },
    async prepare(c, _p, next, before) {
      const issues = validateContact(next);
      if (!issues.length) await replacePrimary(c, "contact", next, before);
      return issues;
    },
  },
  PaymentTerms: {
    name: "PaymentTerms",
    type: "PaymentTerm",
    table: "payment_term",
    versioned: true,
    permissions: { read: "partner.internal" },
    search: ["Code", "Name"],
    defaultOrder: "NetDays,Name",
    properties: {
      ...id,
      Code: text("code", 20),
      Name: text("name", 100),
      NetDays: prop("net_days", "Edm.Int32"),
      DiscountDays: prop("discount_days", "Edm.Int32"),
      DiscountPercent: prop("discount_percent", "Edm.Decimal", { scale: 2 }),
      Active: flag("active"),
    },
    navigations: {},
  },
  AuditEvents: {
    name: "AuditEvents",
    type: "AuditEvent",
    table: "audit_event",
    versioned: false,
    permissions: { read: "audit.read" },
    search: ["ActorName", "Action", "Entity"],
    defaultOrder: "Sequence desc",
    properties: {
      ...id,
      Sequence: prop("seq", "Edm.Int64"),
      At: prop("at", "Edm.DateTimeOffset"),
      ActorID: prop("actor_id", "Edm.Guid", { nullable: true }),
      ActorName: text("actor_name", 200),
      Action: text("action", 50),
      Entity: text("entity", 50),
      EntityID: prop("entity_id", "Edm.Guid", { nullable: true }),
      PartnerID: prop("partner_id", "Edm.Guid", { nullable: true }),
      Changes: prop("changes", "Edm.String"),
    },
    navigations: {},
  },
};
