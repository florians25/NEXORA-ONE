import type { Model } from "../../odata/edm.ts";
import { id, prop, stamps, text } from "../fields.ts";

const computed = { computed: true };
const none = { ...computed, nullable: true };
const guid = (column: string, more: object = none) => prop(column, "Edm.Guid", more);
const date = (column: string) => prop(column, "Edm.Date", none);
const money = (column: string) => prop(column, "Edm.Decimal", { ...computed, scale: 2 });
const one = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });

/** Nur lesend für Listen mit Filter, Suche und Seiten; jede Änderung läuft über REST-Befehle. Kunden erreichen diese Entitäten nicht. */
export const finance: Model = {
  Invoices: {
    name: "Invoices", type: "Invoice", table: "invoice", versioned: true, permissions: { read: "invoice.internal" }, search: ["Number", "Title", "ReferenceLabel", "OrderReference"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, Number: text("number", 40, none), Kind: text("kind", 20, computed), Status: text("status", 20, computed), PartnerID: guid("partner_id", computed), Title: text("title", 200, computed), InvoiceDate: date("invoice_date"), DueOn: date("due_on"),
      ReferenceLabel: text("reference_label", 200, computed), OrderReference: text("order_reference", 100, computed), Format: text("format", 20, computed), NetTotal: money("net_total"), TaxTotal: money("tax_total"), GrossTotal: money("gross_total"),
      CorrectsID: guid("corrects_id"), IssuedAt: prop("issued_at", "Edm.DateTimeOffset", none), IssuedByName: text("issued_by_name", 200, computed), ...stamps,
    },
    navigations: { Partner: one("BusinessPartners", "PartnerID"), OpenItem: { target: "OpenItems", collection: false, local: "ID", remote: "InvoiceID" } },
  },
  OpenItems: {
    name: "OpenItems", type: "OpenItem", table: "open_item", versioned: true, permissions: { read: "finance.read" }, search: ["Number"], defaultOrder: "DueOn",
    properties: {
      ...id, Side: text("side", 20, computed), Kind: text("kind", 20, computed), PartnerID: guid("partner_id", computed), InvoiceID: guid("invoice_id"), SupplierInvoiceID: guid("supplier_invoice_id"), Number: text("number", 100, computed), DocumentDate: prop("document_date", "Edm.Date", computed),
      DueOn: prop("due_on", "Edm.Date", computed), Amount: money("amount"), OpenAmount: money("open_amount"), DunningLevel: prop("dunning_level", "Edm.Int32", computed), ...stamps,
    },
    navigations: { Partner: one("BusinessPartners", "PartnerID"), Invoice: one("Invoices", "InvoiceID") },
  },
};
