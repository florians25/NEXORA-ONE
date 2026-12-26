import { add, compare, isZero } from "@nexora/domain";
import { taxPeriodOn } from "../finance/invoices.ts";
import { ledgerStart } from "../finance/ledger.ts";
import { partnerFinder, type Takeover } from "./read.ts";

const SIDE = { receivable: ["Forderung", "Debitor", "Kunde", "Kundenrechnung", "receivable", "customer"], payable: ["Verbindlichkeit", "Kreditor", "Lieferant", "Lieferantenrechnung", "payable", "supplier"] } as const;

/** Offene Forderungen und Verbindlichkeiten. Es entsteht nur der Posten: keine Rechnung, keine Buchung und kein Umsatz. */
export const openItems: Takeover = {
  kind: "open_items", permission: "finance.write",
  columns: [
    ["Art", "Side", "Type"], ["Partner", "Partner", "Kunde", "Lieferant", "Debitor", "Kreditor", "Customer", "Supplier"], ["Belegnummer", "Number", "Rechnungsnummer", "Beleg", "Invoice number"],
    ["Belegdatum", "Date", "Rechnungsdatum", "Invoice date"], ["Fällig am", "DueOn", "Fälligkeit", "Due date"], ["Offener Betrag", "Open", "Offen", "Open amount"], ["Rechnungsbetrag", "Original", "Betrag", "Original amount"],
    ["Steuersatz", "TaxRate", "USt-Satz", "Tax rate"], ["Skonto bis", "DiscountOn", "Discount until"], ["Skonto %", "Discount", "Skonto", "Discount %"], ["Mahnstufe", "Level", "Dunning level"], ["Zuletzt gemahnt am", "DunnedOn", "Letzte Mahnung", "Last dunned on"],
  ],
  example: { Side: "Forderung", Partner: "Beispiel GmbH", Number: "RE-2025-0815", Date: "15.11.2025", DueOn: "29.11.2025", Open: "1190,00", Original: "2380,00", TaxRate: "19", DiscountOn: "", Discount: "", Level: "1", DunnedOn: "10.12.2025" },
  async start({ c, p, today, runId }) {
    const find = await partnerFinder(c), start = await ledgerStart(c), levels = (await c.query("SELECT coalesce(max(level), 0)::int AS n FROM dunning_level")).rows[0].n as number;
    return async ([row]) => {
      const x = row!, partner = find(x), number = x.required("Number", 100), date = x.date("Date", true), due = x.date("DueOn", true), open = x.amount("Open", { need: true, signed: true }), original = x.amount("Original", { signed: true });
      const discountOn = x.date("DiscountOn"), discount = x.amount("Discount"), level = x.integer("Level", 0, levels) ?? 0, dunned = x.date("DunnedOn"), rate = x.amount("TaxRate");
      let side = x.word("Side", SIDE);
      x.number = number; x.name = partner?.name ?? x.text("Partner");
      if (partner && !x.has("Side")) { if (partner.customer !== partner.supplier) side = partner.customer ? "receivable" : "payable"; else x.problem("Side", "REQUIRED"); }
      if (partner && side && !(side === "receivable" ? partner.customer : partner.supplier)) x.problem("Partner", side === "receivable" ? "NOT_A_CUSTOMER" : "NOT_A_SUPPLIER");
      if (date && date > today) x.problem("Date", "INVALID_VALUE");
      if (date && due && due < date) x.problem("DueOn", "INVALID_VALUE");
      if (open && isZero(open)) x.problem("Open", "INVALID_VALUE");
      const size = (v: string) => v.replace("-", "");
      if (open && original && (open.startsWith("-") !== original.startsWith("-") || compare(size(original), size(open)) < 0)) x.problem("Original", "INVALID_VALUE");
      if (x.has("DiscountOn") !== x.has("Discount")) x.problem(x.has("Discount") ? "DiscountOn" : "Discount", "REQUIRED");
      if ((discount && compare(discount, "50") > 0) || (discount && open?.startsWith("-"))) x.problem("Discount", "INVALID_VALUE");
      if (discountOn && date && discountOn < date) x.problem("DiscountOn", "INVALID_VALUE");
      if (rate && compare(rate, "50") > 0) x.problem("TaxRate", "INVALID_VALUE");
      if ((level || dunned) && (side === "payable" || open?.startsWith("-"))) x.problem(level ? "Level" : "DunnedOn", "INVALID_VALUE");
      if (dunned && (dunned > today || (due && dunned < due))) x.problem("DunnedOn", "INVALID_VALUE");
      // Ab Beginn der Buchführung verlangt ein Beleg eine richtige Buchung mit Erlös oder Aufwand und Steuer
      if (start && date && date >= start) x.problem("Date", "IMPORT_IN_LEDGER");
      if (x.messages.length || !partner || !side || !date) return;
      // Kleinunternehmer führen keine Steuer; bei Istversteuerung wird sie erst mit der Zahlung fällig
      const period = await taxPeriodOn(c, date) ?? (await c.query("SELECT scheme, accounting FROM tax_period ORDER BY valid_from LIMIT 1")).rows[0] ?? { scheme: "regular", accounting: "accrual" };
      const taxed = period.scheme === "regular", onPayment = taxed && side === "receivable" && period.accounting === "cash";
      if (onPayment && rate === null) { x.problem("TaxRate", "IMPORT_TAX_RATE"); return; }
      const twin = side === "receivable" && (await c.query("SELECT 1 FROM invoice WHERE partner_id = $1 AND number = $2", [partner.id, number])).rowCount
        || side === "payable" && (await c.query("SELECT 1 FROM supplier_invoice WHERE supplier_id = $1 AND supplier_number = $2 AND status NOT IN ('rejected', 'cancelled')", [partner.id, number])).rowCount
        || (await c.query("SELECT 1 FROM open_item WHERE import_id IS NOT NULL AND amount <> 0 AND side = $1 AND partner_id = $2 AND number = $3 AND tax_rate IS NOT DISTINCT FROM $4::numeric", [side, partner.id, number, taxed ? rate : null])).rowCount;
      if (twin) { x.problem("Number", "IMPORT_ITEM_KNOWN"); return; }
      const id = (await c.query(
        `INSERT INTO open_item (tenant_id, side, partner_id, import_id, number, document_date, due_on, discount_on, discount_percent, amount, open_amount, original_amount, tax_rate, tax_on_payment, dunning_level, first_dunned_on, last_dunned_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
        [p.tenantId, side, partner.id, runId, number, date, due, discountOn, discount ?? "0", open, original ?? open, taxed ? rate : null, onPayment, level, dunned])).rows[0].id as string;
      x.ref = { partnerId: partner.id, openItemId: id };
    };
  },
  async totals({ c, runId }) {
    const rows = (await c.query("SELECT side, sum(open_amount)::text AS total FROM open_item WHERE import_id = $1 GROUP BY side", [runId])).rows, of = (side: string) => add("0.00", rows.find((r) => r.side === side)?.total ?? "0");
    return { receivable: of("receivable"), payable: of("payable") };
  },
};
