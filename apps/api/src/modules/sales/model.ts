import {
  ACTIVITY_KINDS, addDays, compare, isEmail, isWebUrl, validateLead, validateOpportunity, validatePriceEntry, validateProduct, validateSalesHeader, type Issue,
} from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { paperText } from "../letterhead.ts";
import type { EdmType, Model, Property, Row } from "../../odata/edm.ts";
import { customValues, defaults, flag, id, nextNumber, prop, stamps, text } from "../fields.ts";
import { quoteRange, updateTotal } from "./documents.ts";
import { today } from "./pricing.ts";

const computed = { computed: true }, immutable = { immutable: true }, nullable = { nullable: true }, bare = { bareColumn: "manufacturer_key" };
const internal = { permission: "sales.internal" };
/** Einkaufspreise und Lieferantenangaben sehen Vertrieb und Einkauf. */
const cost = { permission: ["sales.internal", "purchase.read"] as const };
const guid = (column: string, more: Partial<Property> = {}) => prop(column, "Edm.Guid", more);
const of = (type: EdmType) => (column: string, more: Partial<Property> = {}) => prop(column, type, more);
const date = of("Edm.Date"), int = of("Edm.Int32"), at = of("Edm.DateTimeOffset");
const decimal = (column: string, scale: number, more: Partial<Property> = {}) => prop(column, "Edm.Decimal", { scale, ...more });
const one = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });
const many = (target: string, remote: string) => ({ target, collection: true, local: "ID", remote });
const required = (next: Row, ...fields: string[]): Issue[] => fields.filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));

const sales = { read: "sales.read", create: "sales.write", update: "sales.write" };
const products = { read: "product.read", create: "product.write", update: "product.write" };

/** Neue Belege und Chancen nur für Partner, mit denen noch gearbeitet wird. */
async function activePartner(c: Client, partnerId: unknown) {
  const partner = (await c.query("SELECT status FROM business_partner WHERE id = $1", [partnerId])).rows[0];
  if (!partner) throw new AppError(409, "REFERENCE_INVALID");
  if (partner.status !== "active") throw new AppError(409, "PARTNER_BLOCKED");
}
const contactFields = (v: Row): Issue[] => [
  ...(v.Email && !isEmail(String(v.Email)) ? [{ field: "Email", code: "INVALID_EMAIL" }] : []), ...(v.Website && !isWebUrl(String(v.Website)) ? [{ field: "Website", code: "INVALID_URL" }] : []),
];

/** OData-Entitäten des Vertriebs. Positionen, Versand, Annahme, Beauftragung und Übergaben laufen über REST-Befehle. */
export const salesModel: Model = {
  ProductGroups: {
    name: "ProductGroups", type: "ProductGroup", table: "product_group", versioned: true, permissions: products, search: ["Name"], defaultOrder: "Name",
    properties: { ...id, Name: text("name", 100), ParentID: guid("parent_id", nullable), Active: flag("active"), ...stamps },
    navigations: { Products: many("Products", "GroupID"), Parent: one("ProductGroups", "ParentID"), Children: many("ProductGroups", "ParentID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Active: true });
      const issues = required(next, "Name");
      // Zwei Ebenen: eine Untergruppe hat keine eigenen Untergruppen
      if (next.ParentID && (next.ParentID === before?.ID || (await c.query("SELECT 1 FROM product_group WHERE (id = $1 AND parent_id IS NOT NULL) OR parent_id = $2", [next.ParentID, before?.ID ?? null])).rowCount)) issues.push({ field: "ParentID", code: "GROUP_LEVELS" });
      return issues;
    },
  },
  Products: {
    name: "Products", type: "Product", table: "product", versioned: true, permissions: products,
    search: ["Number", "PreviousNumber", "Name", "Manufacturer", "ManufacturerNumber", "Gtin", "Plu"], defaultOrder: "Name",
    properties: {
      ...id, Number: text("number", 20, computed), PreviousNumber: text("previous_number", 50, computed), Kind: text("kind", 10), MaterialType: text("material_type", 10), Name: text("name", 200), Description: text("description", 5000), InternalNote: text("internal_note", 5000, cost),
      GroupID: guid("group_id", nullable), Unit: text("unit", 20), UnitCode: text("unit_code", 3), TaxClass: text("tax_class", 10),
      SalesPrice: decimal("sales_price", 4), PurchasePrice: decimal("purchase_price", 4, { ...nullable, ...cost }),
      Manufacturer: text("manufacturer", 100), ManufacturerNumber: text("manufacturer_number", 100, bare), ManufacturerKey: text("manufacturer_key", 100, computed), Gtin: text("gtin", 14, nullable), Plu: text("plu", 5, nullable),
      Stocked: flag("stocked"), Construction: flag("construction"), ReverseChargeGoods: flag("reverse_charge_goods"), Tracking: text("tracking", 10), Active: flag("active"), ForShop: flag("for_shop"), ForService: flag("for_service"),
      PlannedMinutes: int("planned_minutes", nullable), WarrantyMonths: int("warranty_months", nullable), PurchaseText: text("purchase_text", 2000, cost), Website: text("website", 500), NetWeight: decimal("net_weight", 3, nullable),
      OriginCountry: text("origin_country", 2, nullable), CustomsNumber: text("customs_number", 11, nullable), SuccessorID: guid("successor_id", nullable), ...stamps,
    },
    navigations: {
      Successor: one("Products", "SuccessorID"), Group: one("ProductGroups", "GroupID"), Components: many("ProductComponents", "BundleID"), Bundles: many("ProductComponents", "ProductID"),
      Prices: many("ProductPrices", "ProductID"), SalesItems: many("SalesItems", "ProductID"),
    },
    async prepare(c, _p, next, before) {
      defaults(next, { Kind: "service", MaterialType: "trade", Unit: "Stück", UnitCode: "C62", TaxClass: "standard", SalesPrice: "0", Stocked: false, Construction: false, ReverseChargeGoods: false, Tracking: "none", Active: true, ForShop: true, ForService: true });
      // Wechselt die Art, gelten Materialart und Zeitbedarf nicht weiter
      if (before && next.Kind !== before.Kind) {
        if (next.Kind !== "goods") next.MaterialType = "trade";
        if (next.Kind !== "service" && next.Kind !== "flat") next.PlannedMinutes = null;
      }
      const issues = validateProduct(next);
      if (next.ForShop === false && next.ForService === false) issues.push({ field: "ForShop", code: "PRODUCT_USAGE" });
      if (next.Plu === "") next.Plu = null;
      if (next.Plu && !/^[1-9]\d{0,4}$/.test(String(next.Plu))) issues.push({ field: "Plu", code: "PLU_INVALID" });
      else if (next.Plu && next.Plu !== before?.Plu && (await c.query("SELECT 1 FROM product WHERE plu = $1 AND id IS DISTINCT FROM $2", [next.Plu, before?.ID ?? null])).rowCount) issues.push({ field: "Plu", code: "PLU_TAKEN" });
      if (before && next.SuccessorID === before.ID) issues.push({ field: "SuccessorID", code: "INVALID_VALUE" });
      if (!issues.length && !before) next.Number = await nextNumber(c, "product");
      return issues;
    },
  },
  /** Pflegeliste: Artikel mit Marge, Hauptlieferant und fehlenden Angaben */
  ProductList: {
    name: "ProductList", type: "ProductListItem", table: "product_list", versioned: true, permissions: { read: "product.read" }, search: ["Number", "Name", "Manufacturer", "ManufacturerNumber", "Gtin", "Plu", "MainSupplier"], defaultOrder: "Name",
    properties: {
      ...id, Number: text("number", 20, computed), Kind: text("kind", 10, computed), Type: text("type", 10, computed), Name: text("name", 200, computed), Manufacturer: text("manufacturer", 100, computed), ManufacturerNumber: text("manufacturer_number", 100, { ...computed, ...bare }), ManufacturerKey: text("manufacturer_key", 100, computed),
      Gtin: text("gtin", 14, { ...nullable, ...computed }), Plu: text("plu", 5, { ...nullable, ...computed }), GroupID: guid("group_id", { ...nullable, ...computed }), GroupParentID: guid("group_parent_id", { ...nullable, ...computed }), GroupName: text("group_name", 203, { ...nullable, ...computed }), Unit: text("unit", 20, computed), TaxClass: text("tax_class", 10, computed),
      SalesPrice: decimal("sales_price", 4, computed), PurchasePrice: decimal("purchase_price", 4, { ...nullable, ...computed, ...cost }), MarginPercent: decimal("margin_percent", 1, { ...nullable, ...computed, ...cost }),
      HourlyPrice: decimal("hourly_price", 2, { ...nullable, ...computed }), PlannedMinutes: int("planned_minutes", { ...nullable, ...computed }), Stocked: prop("stocked", "Edm.Boolean", computed), Active: prop("active", "Edm.Boolean", computed), ForShop: prop("for_shop", "Edm.Boolean", computed), ForService: prop("for_service", "Edm.Boolean", computed), NoSalesPrice: prop("no_sales_price", "Edm.Boolean", computed),
      MainSupplierID: guid("main_supplier_id", { ...nullable, ...computed, permission: "purchase.read" }), MainSupplier: text("main_supplier", 200, { ...nullable, ...computed, permission: "purchase.read" }), Suppliers: int("suppliers", { ...computed, permission: "purchase.read" }),
      NoSupplier: prop("no_supplier", "Edm.Boolean", { ...computed, permission: "purchase.read" }), NoPurchasePrice: prop("no_purchase_price", "Edm.Boolean", { ...computed, ...cost }), CustomValues: customValues("item", "product.read"), CreatedAt: at("created_at", computed), UpdatedAt: at("updated_at", computed),
    },
    navigations: {},
  },
  ProductComponents: {
    name: "ProductComponents", type: "ProductComponent", table: "product_component", versioned: true, permissions: { ...products, delete: "product.write" }, search: [], defaultOrder: "Position",
    properties: { ...id, BundleID: guid("bundle_id", immutable), ProductID: guid("product_id", immutable), Position: int("position"), Quantity: decimal("quantity", 3), ...stamps },
    navigations: { Bundle: one("Products", "BundleID"), Product: one("Products", "ProductID") },
    async prepare(c, _p, next) {
      defaults(next, { Quantity: "1" });
      const issues = required(next, "BundleID", "ProductID");
      if (compare(String(next.Quantity), "0") <= 0) issues.push({ field: "Quantity", code: "INVALID_VALUE" });
      if (!issues.length) next.Position ??= (await c.query("SELECT coalesce(max(position), 0) + 1 AS n FROM product_component WHERE bundle_id = $1", [next.BundleID])).rows[0].n;
      return issues;
    },
  },
  PriceLists: {
    name: "PriceLists", type: "PriceList", table: "price_list", versioned: true, permissions: { read: "sales.internal", create: "sales.write", update: "sales.write", delete: "sales.write" }, search: ["Name", "Note"], defaultOrder: "Name",
    properties: { ...id, Name: text("name", 100), Note: text("note", 2000), IsDefault: flag("is_default"), Active: flag("active"), ValidFrom: date("valid_from", nullable), ValidTo: date("valid_to", nullable), ...stamps },
    navigations: { Prices: many("ProductPrices", "PriceListID"), Customers: many("PartnerSales", "PriceListID") },
    async prepare(c, _p, next, before) {
      defaults(next, { IsDefault: false, Active: true });
      const issues = required(next, "Name");
      if (next.ValidFrom && next.ValidTo && String(next.ValidTo) < String(next.ValidFrom)) issues.push({ field: "ValidTo", code: "INVALID_VALUE" });
      if (!issues.length && next.IsDefault && !before?.IsDefault) await c.query("UPDATE price_list SET is_default = false WHERE is_default");
      return issues;
    },
  },
  ProductPrices: {
    name: "ProductPrices", type: "ProductPrice", table: "product_price", versioned: true, permissions: { read: "sales.internal", create: "sales.write", update: "sales.write", delete: "sales.write" }, search: [], defaultOrder: "MinQuantity",
    properties: {
      ...id, ProductID: guid("product_id", immutable), PriceListID: guid("price_list_id", { ...nullable, ...immutable }), PartnerID: guid("partner_id", { ...nullable, ...immutable }),
      MinQuantity: decimal("min_quantity", 3), UnitPrice: decimal("unit_price", 4, nullable), DiscountPercent: decimal("discount_percent", 2, nullable), ValidFrom: date("valid_from", nullable), ValidTo: date("valid_to", nullable), ...stamps,
    },
    navigations: { Product: one("Products", "ProductID"), PriceList: one("PriceLists", "PriceListID"), Partner: one("BusinessPartners", "PartnerID") },
    prepare(_c, _p, next) { defaults(next, { MinQuantity: "0" }); return validatePriceEntry(next); },
  },
  PartnerSales: {
    name: "PartnerSales", type: "PartnerSalesProfile", table: "partner_sales", versioned: true, permissions: { read: "sales.internal", create: "sales.write", update: "sales.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, PartnerID: guid("partner_id", immutable), PriceListID: guid("price_list_id", nullable), DiscountPercent: decimal("discount_percent", 2), OwnerID: guid("owner_id", nullable), ...stamps },
    navigations: { Partner: one("BusinessPartners", "PartnerID"), PriceList: one("PriceLists", "PriceListID"), Owner: one("SalesPeople", "OwnerID") },
    prepare(_c, _p, next) {
      defaults(next, { DiscountPercent: "0" });
      return [...required(next, "PartnerID"), ...(compare(String(next.DiscountPercent), "0") < 0 || compare(String(next.DiscountPercent), "100") > 0 ? [{ field: "DiscountPercent", code: "INVALID_VALUE" }] : [])];
    },
  },
  // Nur Namen des eigenen Teams. product.read haben ausschließlich interne Rollen, sales.read dagegen auch Kunden.
  SalesPeople: {
    name: "SalesPeople", type: "SalesPerson", table: "agent", versioned: false, permissions: { read: "product.read" }, search: ["DisplayName"], defaultOrder: "DisplayName",
    properties: { ...id, DisplayName: text("display_name", 200, computed), Active: prop("active", "Edm.Boolean", computed) }, navigations: {},
  },
  Segments: {
    name: "Segments", type: "Segment", table: "customer_segment", versioned: true, permissions: { ...sales, delete: "sales.write" }, search: ["Name", "Description"], defaultOrder: "Name",
    properties: { ...id, Name: text("name", 100), Description: text("description", 1000), Active: flag("active"), ...stamps },
    navigations: { Members: many("PartnerSegments", "SegmentID") },
    prepare(_c, _p, next) { defaults(next, { Active: true }); return required(next, "Name"); },
  },
  PartnerSegments: {
    name: "PartnerSegments", type: "PartnerSegment", table: "partner_segment", versioned: false, permissions: { read: "sales.read", create: "sales.write", delete: "sales.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, PartnerID: guid("partner_id", immutable), SegmentID: guid("segment_id", immutable), CreatedAt: stamps.CreatedAt },
    navigations: { Partner: one("BusinessPartners", "PartnerID"), Segment: one("Segments", "SegmentID") },
    prepare: (_c, _p, next) => required(next, "PartnerID", "SegmentID"),
  },
  Leads: {
    name: "Leads", type: "Lead", table: "sales_lead", versioned: true, permissions: sales, search: ["Number", "Company", "FirstName", "LastName", "Email", "City"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, Number: text("number", 20, computed), Company: text("company", 200), FirstName: text("first_name", 100), LastName: text("last_name", 100), JobTitle: text("job_title", 100), Email: text("email", 254), Phone: text("phone", 50),
      Website: text("website", 300), City: text("city", 100), Source: text("source", 20), Status: text("status", 20), Need: text("need", 5000), ExpectedValue: decimal("expected_value", 2, { ...nullable, ...internal }),
      LostReason: text("lost_reason", 20, nullable), OwnerID: guid("owner_id", nullable), PartnerID: guid("partner_id", { ...nullable, ...computed }), OpportunityID: guid("opportunity_id", { ...nullable, ...computed }),
      ConvertedAt: at("converted_at", { ...nullable, ...computed }), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: { Owner: one("SalesPeople", "OwnerID"), Partner: one("BusinessPartners", "PartnerID"), Opportunity: one("Opportunities", "OpportunityID"), Activities: many("Activities", "LeadID") },
    async prepare(c, p, next, before) {
      defaults(next, { Source: "other", Status: "new" });
      if (!before) defaults(next, { OwnerID: p.userId });
      if (next.Status === "converted") throw new AppError(409, before?.Status === "converted" ? "SALES_LOCKED" : "TRANSITION_INVALID"); // nur über den eigenen Befehl
      if (next.Status !== "lost") next.LostReason = null;
      const issues = [...validateLead(next), ...contactFields(next)];
      if (!issues.length && !before) next.Number = await nextNumber(c, "lead");
      return issues;
    },
  },
  PipelineStages: {
    name: "PipelineStages", type: "PipelineStage", table: "pipeline_stage", versioned: true, permissions: { ...sales, delete: "sales.write" }, search: ["Name"], defaultOrder: "Position",
    properties: { ...id, Name: text("name", 60), Position: int("position"), Probability: int("probability"), Kind: text("kind", 10, computed), Active: flag("active"), ...stamps },
    navigations: { Opportunities: many("Opportunities", "StageID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Active: true, Probability: 50 });
      next.Position ??= (await c.query("SELECT coalesce(max(position), 0) + 1 AS n FROM pipeline_stage")).rows[0].n;
      const issues = required(next, "Name", "Position");
      if ((next.Probability as number) < 0 || (next.Probability as number) > 100) issues.push({ field: "Probability", code: "INVALID_VALUE" });
      if (before && before.Kind !== "open" && !next.Active) issues.push({ field: "Active", code: "INVALID_VALUE" }); // Gewonnen und verloren braucht jede Pipeline
      return issues;
    },
  },
  Opportunities: {
    name: "Opportunities", type: "Opportunity", table: "opportunity", versioned: true, permissions: sales, search: ["Number", "Title", "Description"], defaultOrder: "ExpectedOn,CreatedAt desc",
    properties: {
      ...id, Number: text("number", 20, computed), PartnerID: guid("partner_id", immutable), ContactID: guid("contact_id", nullable), Title: text("title", 200), Description: text("description", 5000), StageID: guid("stage_id"),
      Probability: int("probability"), ExpectedValue: decimal("expected_value", 2, internal), ExpectedOn: date("expected_on", nullable), OwnerID: guid("owner_id", nullable), Source: text("source", 20),
      LostReason: text("lost_reason", 20, nullable), LostNote: text("lost_note", 2000), StageSince: at("stage_since", computed), ClosedAt: at("closed_at", { ...nullable, ...computed }), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: {
      Partner: one("BusinessPartners", "PartnerID"), Contact: one("Contacts", "ContactID"), Stage: one("PipelineStages", "StageID"), Owner: one("SalesPeople", "OwnerID"),
      Activities: many("Activities", "OpportunityID"), Documents: many("SalesDocuments", "OpportunityID"),
    },
    async prepare(c, p, next, before) {
      const stages = (await c.query("SELECT id, kind, probability FROM pipeline_stage WHERE active OR id = $1 ORDER BY position", [before?.StageID ?? null])).rows;
      defaults(next, { StageID: stages.find((s) => s.kind === "open")?.id, ExpectedValue: "0", Source: "other" });
      if (!before) defaults(next, { OwnerID: p.userId });
      const stage = stages.find((s) => s.id === next.StageID);
      const moved = next.StageID !== before?.StageID;
      // Die Phase gibt die Wahrscheinlichkeit vor; ein eigener Wert in derselben Änderung geht vor
      if (stage && (stage.kind !== "open" || (moved && next.Probability === before?.Probability) || next.Probability === undefined)) next.Probability = stage.probability;
      if (stage?.kind !== "lost") Object.assign(next, { LostReason: null, LostNote: "" });
      const issues = validateOpportunity(next, stage);
      if (issues.length) return issues;
      if (moved) { next.StageSince = new Date(); next.ClosedAt = stage!.kind === "open" ? null : new Date(); }
      if (!before) { await activePartner(c, next.PartnerID); next.Number = await nextNumber(c, "opportunity"); }
      return [];
    },
  },
  Activities: {
    name: "Activities", type: "Activity", table: "crm_activity", versioned: true, permissions: { ...sales, delete: "sales.write" }, search: ["Subject", "Body", "Result"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, Kind: text("kind", 10), Subject: text("subject", 200), Body: text("body", 10_000), PartnerID: guid("partner_id", { ...nullable, ...immutable }), ContactID: guid("contact_id", nullable), LeadID: guid("lead_id", { ...nullable, ...immutable }),
      OpportunityID: guid("opportunity_id", { ...nullable, ...immutable }), DocumentID: guid("document_id", { ...nullable, ...immutable }), OwnerID: guid("owner_id", nullable), DueAt: at("due_at", nullable), DoneAt: at("done_at", nullable),
      Result: text("result", 5000), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: {
      Partner: one("BusinessPartners", "PartnerID"), Contact: one("Contacts", "ContactID"), Lead: one("Leads", "LeadID"), Opportunity: one("Opportunities", "OpportunityID"),
      Document: one("SalesDocuments", "DocumentID"), Owner: one("SalesPeople", "OwnerID"),
    },
    async prepare(c, p, next, before) {
      defaults(next, { Kind: "note" });
      // Der Kunde ergibt sich aus Chance, Beleg oder übernommenem Lead
      if (!before && !next.PartnerID)
        next.PartnerID = (await c.query(
          "SELECT partner_id FROM opportunity WHERE id = $1 UNION ALL SELECT partner_id FROM sales_document WHERE id = $2 UNION ALL SELECT partner_id FROM sales_lead WHERE id = $3 AND partner_id IS NOT NULL LIMIT 1",
          [next.OpportunityID ?? null, next.DocumentID ?? null, next.LeadID ?? null])).rows[0]?.partner_id ?? null;
      const issues = required(next, "Subject");
      if (!ACTIVITY_KINDS.includes(next.Kind as never)) issues.push({ field: "Kind", code: "INVALID_VALUE" });
      if (!next.PartnerID && !next.LeadID) issues.push({ field: "PartnerID", code: "REQUIRED" });
      if (!before) defaults(next, { OwnerID: p.userId || null, ...(next.Kind === "note" && !next.DueAt ? { DoneAt: new Date() } : {}) });
      return issues;
    },
    async after(c, _p, activityId, next, before) {
      // Eine verschobene Wiedervorlage erinnert erneut
      if (before && next.DueAt !== before.DueAt) await c.query("UPDATE crm_activity SET reminded_at = NULL WHERE id = $1 AND reminded_at IS NOT NULL", [activityId]);
    },
  },
  SalesDocuments: {
    name: "SalesDocuments", type: "SalesDocument", table: "sales_document", versioned: true, permissions: sales, search: ["Number", "PreviousNumber", "Title", "CustomerReference"], defaultOrder: "DocumentDate desc,Number desc",
    properties: {
      ...id, Kind: text("kind", 10, immutable), Number: text("number", 20, computed), PreviousNumber: text("previous_number", 50, computed), Revision: int("revision", computed), RootID: guid("root_id", { ...nullable, ...computed }), Estimate: prop("estimate", "Edm.Boolean", immutable), SourceID: guid("source_id", { ...nullable, ...computed }), PartnerID: guid("partner_id", immutable),
      ContactID: guid("contact_id", nullable), SiteID: guid("site_id", nullable), Status: text("status", 20, computed), StatusNote: text("status_note", 2000, { ...computed, ...internal }), Title: text("title", 200), Intro: text("intro", 5000),
      Closing: text("closing", 5000), InternalNote: text("internal_note", 5000, internal), CustomerReference: text("customer_reference", 200), DocumentDate: date("document_date"), ValidUntil: date("valid_until", nullable),
      DeliveryDate: date("delivery_date", nullable), PaymentTermID: guid("payment_term_id", nullable), OwnerID: guid("owner_id", nullable), OpportunityID: guid("opportunity_id", nullable), Currency: text("currency", 3, immutable),
      DiscountPercent: decimal("discount_percent", 2), NetTotal: decimal("net_total", 2, computed), SentAt: at("sent_at", { ...nullable, ...computed }), DecidedAt: at("decided_at", { ...nullable, ...computed }),
      FollowUpOn: date("follow_up_on", nullable), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: {
      Partner: one("BusinessPartners", "PartnerID"), Contact: one("Contacts", "ContactID"), Site: one("Sites", "SiteID"), Owner: one("SalesPeople", "OwnerID"), Opportunity: one("Opportunities", "OpportunityID"),
      Items: many("SalesItems", "DocumentID"),
    },
    async prepare(c, p, next, before) {
      if (!before) {
        defaults(next, { Kind: "quote", Estimate: false, DocumentDate: today(), DiscountPercent: "0", Currency: "EUR", OwnerID: p.userId });
        if (!["quote", "order"].includes(next.Kind as string)) return [{ field: "Kind", code: "INVALID_VALUE" }];
        if (next.Estimate && next.Kind !== "quote") return [{ field: "Estimate", code: "INVALID_VALUE" }];
        if (next.Kind === "quote") defaults(next, { ValidUntil: addDays(String(next.DocumentDate), 30) });
        else next.ValidUntil = null;
      }
      const issues = [...required(next, "PartnerID"), ...validateSalesHeader(next)];
      if (issues.length || before) return issues;
      await activePartner(c, next.PartnerID);
      const base = (await c.query(
        "SELECT b.payment_term_id, (SELECT id FROM contact k WHERE k.partner_id = b.id AND k.is_primary) AS contact_id FROM business_partner b WHERE b.id = $1", [next.PartnerID])).rows[0];
      const own = await paperText(c, next.Kind === "order" ? "order" : next.Estimate ? "estimate" : "quote");
      defaults(next, { Intro: own.intro, Closing: own.closing, PaymentTermID: base.payment_term_id, ContactID: base.contact_id });
      next.Status = next.Kind === "quote" ? "draft" : "open";
      next.Number = await nextNumber(c, next.Kind === "quote" ? quoteRange(Boolean(next.Estimate)) : "sales_order");
      return [];
    },
    async after(c, _p, documentId, next, before) {
      if (before && next.DiscountPercent !== before.DiscountPercent) await updateTotal(c, documentId);
    },
  },
  SalesItems: {
    name: "SalesItems", type: "SalesItem", table: "sales_item", versioned: true, permissions: { read: "sales.read" }, search: ["Name", "Description"], defaultOrder: "Position",
    properties: {
      ...id, DocumentID: guid("document_id"), PartnerID: guid("partner_id"), Position: int("position"), Kind: text("kind", 10), ProductID: guid("product_id", nullable), Name: text("name", 200), Description: text("description", 5000),
      Quantity: decimal("quantity", 3), Unit: text("unit", 20), UnitCode: text("unit_code", 3), UnitPrice: decimal("unit_price", 4), DiscountPercent: decimal("discount_percent", 2), NetAmount: decimal("net_amount", 2), TaxClass: text("tax_class", 10),
      UnitCost: decimal("unit_cost", 4, { ...nullable, ...internal }), Optional: flag("optional"), Selected: flag("selected"), BundleName: text("bundle_name", 200), PriceSource: text("price_source", 200, internal), ...stamps,
    },
    navigations: { Document: one("SalesDocuments", "DocumentID"), Product: one("Products", "ProductID"), Partner: one("BusinessPartners", "PartnerID") },
  },
};
