import { add, compare, isZero } from "@nexora/domain";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { lockDocument, saveItems, type ItemInput } from "../sales/documents.ts";
import { TAX } from "./contracts.ts";
import { partnerFinder, type Column, type Takeover } from "./read.ts";

/** Angaben zum Beleg; stehen sie in mehreren Zeilen, müssen sie gleich sein. */
const HEAD = ["Partner", "Title", "Date", "ValidUntil", "DeliveryDate", "Reference", "Total"] as const;
/** Feld der Belegprüfung → Spalte der Datei */
const TARGET: Record<string, string> = {
  PartnerID: "Partner", DocumentDate: "Date", ValidUntil: "ValidUntil", DeliveryDate: "DeliveryDate", CustomerReference: "Reference", name: "Item", description: "Text", quantity: "Quantity", unit: "Unit", unitPrice: "Price", discountPercent: "Discount", productId: "Product",
};

/**
 * Offene Angebote und Kundenaufträge: eine Zeile je Position, gleiche Nummer beim selben Kunden ist ein Beleg.
 * Ein Angebot kommt als Entwurf, damit es weder abläuft noch im Kundenportal steht; ein Auftrag kommt offen, nur mit der Restmenge.
 */
const documents = (service: ODataService, order: boolean): Takeover => ({
  kind: order ? "sales_orders" : "quotes", permission: "sales.write",
  columns: [
    order ? ["Auftragsnummer", "Number", "Auftrag", "Belegnummer", "Order number"] : ["Angebotsnummer", "Number", "Angebot", "Belegnummer", "Quote number"],
    ["Kunde", "Partner", "Customer", "Kundennummer"], ["Titel", "Title", "Betreff", "Title"], [order ? "Auftragsdatum" : "Angebotsdatum", "Date", "Belegdatum", "Datum", "Date"],
    order ? ["Liefertermin", "DeliveryDate", "Lieferdatum", "Delivery date"] : ["Gültig bis", "ValidUntil", "Valid until"], ["Kundenreferenz", "Reference", "Bestellnummer", "Customer reference"],
    ["Position", "Item", "Bezeichnung", "Leistung", "Item"], ["Beschreibung", "Text", "Description"], ["Artikelnummer", "Product", "Artikel", "Product number"],
    // Beim Auftrag heißt die Spalte mit Absicht nicht nur „Menge“: Gebraucht wird, was noch fehlt
    order ? ["Offene Menge", "Quantity", "Restmenge", "Offen", "Open quantity"] : ["Menge", "Quantity", "Quantity"], ["Einheit", "Unit", "Unit"], ["Einzelpreis netto", "Price", "Einzelpreis", "Preis", "Unit price"], ["Rabatt %", "Discount", "Rabatt", "Discount %"],
    ["Steuersatz", "Tax", "Steuerklasse", "USt-Satz", "Tax rate"], ["Nettosumme offen", "Total", "Nettosumme", "Net total"],
  ] satisfies Column[],
  example: {
    Number: order ? "AB-2026-118" : "AN-2026-241", Partner: "Beispiel GmbH", Title: "Neue Arbeitsplätze", Date: "02.03.2026", [order ? "DeliveryDate" : "ValidUntil"]: "30.04.2026", Reference: "", Item: "Notebook 14 Zoll", Text: "", Product: "", Quantity: "3", Unit: "Stück", Price: "899,00", Discount: "", Tax: "19", Total: "2697,00",
  },
  group: (x) => `${x.text("Partner").toLowerCase()}\n${x.text("Number").toLowerCase() || `line ${x.line}`}`,
  async start({ c, p, lang, today, runId }) {
    const find = await partnerFinder(c);
    return async (rows) => {
      const x = rows[0]!, partner = find(x), number = x.required("Number", 50), title = x.text("Title"), date = x.date("Date", true), until = x.date(order ? "DeliveryDate" : "ValidUntil"), reference = x.text("Reference"), total = x.amount("Total");
      const items: ItemInput[] = [];
      for (const row of rows) {
        row.number = number; row.name = [title, row.text("Item") || row.text("Product")].filter(Boolean).join(" · ");
        for (const field of HEAD) if (row !== x && row.has(field) && row.text(field) !== x.text(field)) row.problem(field, "IMPORT_DOCUMENT_DIFFERS");
        const product = row.has("Product") ? (await c.query("SELECT id, name, description, unit, unit_code FROM product WHERE lower($1) IN (lower(number), nullif(lower(previous_number), '')) ORDER BY lower(number) = lower($1) DESC LIMIT 1", [row.text("Product")])).rows[0] : undefined;
        if (row.has("Product") && !product) row.problem("Product", "NOT_FOUND");
        if (!row.has("Product")) row.required("Item");
        const quantity = row.quantity("Quantity", true), price = row.amount("Price", { need: true, scale: 4 }), discount = row.amount("Discount"), tax = row.word("Tax", TAX, true), unit = row.text("Unit", 20);
        if (order && quantity && isZero(quantity)) row.problem("Quantity", "IMPORT_NOTHING_OPEN");
        items.push({
          kind: "item", productId: product?.id ?? null, name: row.text("Item") || product?.name || "", description: row.text("Text", 5000) || product?.description || "", quantity: quantity ?? "1", unit: unit || product?.unit || "Stück", ...(product ? { unitCode: product.unit_code } : {}),
          unitPrice: price ?? "0", discountPercent: discount ?? "0", taxClass: tax ?? "standard",
        });
      }
      if (date && date > today) x.problem("Date", "INVALID_VALUE");
      if (!order && date && until && until < date) x.problem("ValidUntil", "INVALID_VALUE");
      if (rows.some((r) => r.messages.length) || !partner) return;
      if (!partner.customer) { x.problem("Partner", "NOT_A_CUSTOMER"); return; }
      // Auch ein inzwischen erledigter Beleg gilt als übernommen, nur ein zurückgenommener Lauf nicht
      if ((await c.query("SELECT 1 FROM sales_document d WHERE d.partner_id = $1 AND d.kind = $2 AND lower(d.previous_number) = lower($3) AND d.import_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM import_withdrawal w WHERE w.run_id = d.import_id)", [partner.id, order ? "order" : "quote", number])).rowCount) { x.problem("Number", "IMPORT_DOCUMENT_KNOWN"); return; }
      const body = { Kind: order ? "order" : "quote", PartnerID: partner.id, Title: title || `${order ? "Auftrag" : "Angebot"} ${number}`, DocumentDate: date, ...(until ? { [order ? "DeliveryDate" : "ValidUntil"]: until } : {}), CustomerReference: reference };
      const res = await service.handle({ method: "POST", url: "SalesDocuments", headers: {}, body }, p, lang, c), data = JSON.parse(res.body!) as { ID: string; ValidUntil: string | null; error?: { message: string; details?: { target: string; code: string }[] } };
      if (data.error) { if (data.error.details?.length) for (const d of data.error.details) x.problem(TARGET[d.target] ?? d.target, d.code); else x.messages.push({ field: "", column: "", message: data.error.message }); return; }
      await c.query("UPDATE sales_document SET previous_number = $2, import_id = $3 WHERE id = $1", [data.ID, number, runId]);
      try { await saveItems(c, p, await lockDocument(c, data.ID), items); } catch (e) {
        if (!(e instanceof AppError) || !e.issues.length) throw e;
        for (const i of e.issues) { const [, index, field] = i.field.split("/"); rows[Number(index)]!.problem(TARGET[field!] ?? "Item", i.code); }
        return;
      }
      if (total) {
        const net = (await c.query("SELECT net_total::text AS net FROM sales_document WHERE id = $1", [data.ID])).rows[0].net as string;
        if (compare(net, total)) { x.problem("Total", "IMPORT_TOTAL_DIFFERS"); return; }
      }
      if (!order && data.ValidUntil && data.ValidUntil < today) x.hint("IMPORT_QUOTE_LAPSED");
      for (const row of rows) row.ref = { partnerId: partner.id, salesDocumentId: data.ID };
    };
  },
  async totals({ c, runId }) {
    const r = (await c.query("SELECT count(*)::int AS n, coalesce(sum(net_total), 0)::text AS net FROM sales_document WHERE import_id = $1", [runId])).rows[0];
    return { [order ? "orders" : "quotes"]: r.n, net: add("0.00", r.net) };
  },
});
export const quotes = (service: ODataService) => documents(service, false);
export const salesOrders = (service: ODataService) => documents(service, true);
