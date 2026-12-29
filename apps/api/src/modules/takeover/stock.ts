import { add } from "@nexora/domain";
import { AppError } from "../../errors.ts";
import { postStock } from "../supply/stock.ts";
import type { Takeover } from "./read.ts";

/** Anfangsbestände: je Zeile ein Lagerbeleg der Art „Anfangsbestand“. */
export const stock: Takeover = {
  kind: "stock", permission: "stock.write",
  columns: [
    ["Artikelnummer", "Product", "Artikel", "Product number"], ["Lagerort", "Location", "Lagerplatz", "Lager", "Location"], ["Menge", "Quantity", "Bestand", "Quantity"], ["Wert je Stück", "Cost", "Einstandspreis", "Einkaufspreis", "Unit cost"],
    ["Seriennummern", "Serials", "Seriennummer", "Serial numbers"], ["Charge", "Batch", "Batch"], ["Haltbar bis", "ExpiresOn", "Ablaufdatum", "Expires on"],
  ],
  example: { Product: "ART-BEISPIEL", Location: "HL", Quantity: "10", Cost: "12,50", Serials: "", Batch: "", ExpiresOn: "" },
  async start({ c, p, fileName }) {
    const locations = (await c.query("SELECT id, lower(code) AS code, lower(name) AS name FROM stock_location WHERE active")).rows as { id: string; code: string; name: string }[];
    // Stand vor dem Import: Was schon Bestand hat, würde sonst doppelt gezählt
    const filled = new Set((await c.query("SELECT DISTINCT product_id || '/' || location_id AS key FROM stock_balance WHERE quantity > 0 AND owner_id IS NULL")).rows.map((r) => r.key as string)), seen = new Set<string>();
    return async ([row]) => {
      const x = row!, number = x.required("Product"), place = x.required("Location").toLowerCase(), serials = x.text("Serials", 5000).split(/[,|\n]/).map((s) => s.trim()).filter(Boolean), batch = x.text("Batch", 100), expiresOn = x.date("ExpiresOn");
      const quantity = x.has("Quantity") || !serials.length ? x.quantity("Quantity", true) : String(serials.length), cost = x.amount("Cost", { scale: 4 });
      const product = number ? (await c.query("SELECT id, name, tracking, stocked FROM product WHERE lower($1) IN (lower(number), nullif(lower(previous_number), '')) ORDER BY lower(number) = lower($1) DESC LIMIT 1", [number])).rows[0] : undefined;
      x.number = number; x.name = product?.name ?? "";
      if (number && !product) x.problem("Product", "NOT_FOUND");
      else if (product && !product.stocked) x.problem("Product", "PRODUCT_NOT_STOCKED");
      const codes = locations.filter((l) => l.code === place), found = codes.length ? codes : locations.filter((l) => l.name === place);
      if (place && found.length !== 1) x.problem("Location", found.length ? "IMPORT_LOCATION_AMBIGUOUS" : "NOT_FOUND");
      if (quantity !== null && !/[1-9]/.test(quantity)) x.problem("Quantity", "INVALID_VALUE");
      if (cost !== null && !p.permissions.has("purchase.read")) x.problem("Cost", "FORBIDDEN");
      if (product && product.tracking !== "serial" && serials.length) x.problem("Serials", "INVALID_VALUE");
      if (product && product.tracking !== "batch" && (batch || expiresOn)) x.problem(batch ? "Batch" : "ExpiresOn", "INVALID_VALUE");
      if (product?.tracking === "batch" && !batch) x.problem("Batch", "REQUIRED");
      if (product?.tracking === "serial" && !serials.length) x.problem("Serials", "REQUIRED");
      if (product && found.length === 1) {
        const key = `${product.id}/${found[0]!.id}`, own = `${key}/${batch.toLowerCase()}`;
        if (filled.has(key)) x.problem("Quantity", "IMPORT_STOCK_KNOWN");
        else if (product.tracking !== "serial" && seen.has(own)) x.problem("Product", "IMPORT_STOCK_TWICE");
        seen.add(own);
      }
      if (x.messages.length) return;
      if (cost === null) x.hint("IMPORT_NO_COST");
      try {
        const doc = await postStock(c, p, {
          operationId: "", kind: "opening", productId: product.id, quantity: quantity!, toLocationId: found[0]!.id, reason: `Übernahme aus ${fileName}`.slice(0, 200),
          ...(cost === null ? {} : { unitCost: cost }), ...(serials.length ? { serials } : {}), ...(batch ? { batch: { number: batch, expiresOn } } : {}),
        });
        x.ref = { productId: product.id, stockDocumentId: doc.id };
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const field = e.code.startsWith("SERIAL") || e.issues[0]?.field === "serials" ? "Serials" : e.issues[0]?.field === "quantity" ? "Quantity" : e.issues[0]?.field === "batch" ? "Batch" : "";
        x.problem(field, e.issues[0]?.code ?? e.code);
      }
    };
  },
  async totals({ c, p, runId }) {
    const r = (await c.query("SELECT coalesce(sum(m.quantity), 0)::float8::text AS pieces, coalesce(sum(round(m.quantity * m.unit_cost, 2)), 0)::text AS value FROM stock_movement m WHERE m.document_type = 'stock_document' AND m.document_id IN (SELECT stock_document_id FROM import_row WHERE run_id = $1)", [runId])).rows[0];
    return { pieces: r.pieces, ...(p.permissions.has("purchase.read") ? { value: add("0.00", r.value) } : {}) };
  },
};
