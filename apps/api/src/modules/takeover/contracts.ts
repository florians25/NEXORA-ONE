import { add, type Proration } from "@nexora/domain";
import { AppError } from "../../errors.ts";
import type { Row } from "../../odata/edm.ts";
import type { ODataService } from "../../odata/service.ts";
import { activateContract, addItem, type ItemInput } from "../contracts/index.ts";
import { lockContract, refreshContract } from "../contracts/store.ts";
import { partnerFinder, type Line, type Takeover } from "./read.ts";

const KIND = {
  managed_services: ["Managed Services", "Betreuung"], support: ["Support"], maintenance: ["Wartung", "Wartungsvertrag"], hosting: ["Hosting"], cloud_license: ["Cloud-Lizenzen", "Lizenz", "Lizenzen"], backup: ["Datensicherung", "Backup"],
  device_rental: ["Gerätemiete", "Miete"], retainer: ["Pauschale"], hour_quota: ["Stundenkontingent"], sla: ["Servicevereinbarung", "SLA"],
} as const;
const TIMING = { advance: ["im Voraus", "voraus", "vorschüssig"], arrears: ["nachträglich", "nachschüssig"] } as const;
const PRORATION: Record<Proration, readonly string[]> = { daily: ["taggenau", "tagegenau"], thirtieth: ["30 Tage je Monat", "Dreißigstel"], full: ["volle Periode", "voll"], free: ["angebrochene Periode frei", "frei"] };
export const TAX = { standard: ["Regelsatz", "19", "19 %"], reduced: ["Ermäßigt", "7", "7 %"], exempt: ["Steuerfrei", "0", "0 %"] } as const;
/** Angaben zum Vertrag; stehen sie in mehreren Zeilen, müssen sie gleich sein. */
const HEAD = ["Partner", "Kind", "Title", "Start", "End", "BillingFrom", "MinTerm", "Renewal", "Notice"] as const;
/** Feld der Vertragsprüfung → Spalte der Datei */
const TARGET: Record<string, string> = {
  PartnerID: "Partner", StartDate: "Start", EndDate: "End", MinTermMonths: "MinTerm", RenewalMonths: "Renewal", NoticeCount: "Notice", name: "Item", quantity: "Quantity", unitPrice: "Price", discountPercent: "Discount", validFrom: "Start",
};

/** Laufende Verträge: eine Zeile je Position, gleiche Vertragsnummer beim selben Kunden ist ein Vertrag. */
export const contracts = (service: ODataService): Takeover => ({
  kind: "contracts", permission: "contract.write",
  columns: [
    ["Vertragsnummer", "Number", "Vertrag", "Contract number"], ["Kunde", "Partner", "Customer", "Kundennummer"], ["Bezeichnung", "Title", "Titel", "Title"], ["Art", "Kind", "Vertragsart", "Type"], ["Beginn", "Start", "Vertragsbeginn", "Start date"], ["Ende", "End", "Vertragsende", "End date"],
    ["Abrechnen ab", "BillingFrom", "Abrechnung ab", "Bill from"], ["Mindestlaufzeit (Monate)", "MinTerm", "Mindestlaufzeit", "Minimum term"], ["Verlängerung (Monate)", "Renewal", "Verlängerung", "Renewal"], ["Kündigungsfrist (Monate)", "Notice", "Kündigungsfrist", "Notice period"],
    ["Position", "Item", "Leistung", "Item"], ["Artikelnummer", "Product", "Artikel", "Product number"], ["Menge", "Quantity", "Quantity"], ["Einheit", "Unit", "Unit"], ["Einzelpreis", "Price", "Preis", "Unit price"], ["Rabatt %", "Discount", "Rabatt", "Discount %"],
    ["Steuerklasse", "Tax", "Steuersatz", "Tax class"], ["Intervall (Monate)", "Interval", "Intervall", "Interval"], ["Zahlweise", "Timing", "Fälligkeit", "Billing timing"], ["Angebrochene Perioden", "Proration", "Proration"],
  ],
  example: {
    Number: "V-4711", Partner: "Beispiel GmbH", Title: "Serverbetreuung", Kind: "Managed Services", Start: "01.03.2024", End: "", BillingFrom: "01.01.2027", MinTerm: "12", Renewal: "12", Notice: "3", Item: "Betreuung je Server", Product: "", Quantity: "2", Unit: "Stück", Price: "89,00", Discount: "",
    Tax: "Regelsatz", Interval: "1", Timing: "im Voraus", Proration: "taggenau",
  },
  group: (x) => `${x.text("Partner").toLowerCase()}\n${x.text("Number").toLowerCase() || `line ${x.line}`}`,
  async start({ c, p, lang, today, activate }) {
    const find = await partnerFinder(c);
    const run = async (x: Line, field: string, fn: () => Promise<unknown>) => {
      try { await fn(); } catch (e) {
        if (!(e instanceof AppError)) throw e;
        if (e.issues.length) for (const i of e.issues) x.problem(TARGET[i.field] ?? field, i.code); else x.problem(field, e.code);
      }
    };
    return async (rows) => {
      const x = rows[0]!, partner = find(x), number = x.required("Number", 50), title = x.required("Title"), kind = x.word("Kind", KIND, true), start = x.date("Start", true), end = x.date("End"), from = x.date("BillingFrom", true);
      const minTerm = x.integer("MinTerm", 0, 120) ?? 0, renewal = x.integer("Renewal", 0, 60) ?? 0, notice = x.integer("Notice", 0, 365) ?? 1;
      for (const row of rows) {
        row.number = number; row.name = [title, row.text("Item") || row.text("Product")].filter(Boolean).join(" · ");
        for (const field of HEAD) if (row !== x && row.has(field) && row.text(field) !== x.text(field)) row.problem(field, "IMPORT_CONTRACT_DIFFERS");
      }
      if (x.messages.length || !partner) return;
      if (!partner.customer) { x.problem("Partner", "NOT_A_CUSTOMER"); return; }
      if ((await c.query("SELECT 1 FROM contract WHERE partner_id = $1 AND lower(previous_number) = lower($2) AND status <> 'cancelled'", [partner.id, number])).rowCount) { x.problem("Number", "IMPORT_CONTRACT_KNOWN"); return; }
      const body: Row = { PartnerID: partner.id, Title: title, Kind: kind, StartDate: start, EndDate: end, BillingFrom: from, MinTermMonths: minTerm, RenewalMonths: renewal, NoticeCount: notice };
      const res = await service.handle({ method: "POST", url: "Contracts", headers: {}, body }, p, lang, c), data = JSON.parse(res.body!) as { ID: string; Number: string; error?: { message: string; details?: { target: string; code: string }[] } };
      if (data.error) { if (data.error.details?.length) for (const d of data.error.details) x.problem(TARGET[d.target] ?? d.target, d.code); else x.messages.push({ field: "", column: "", message: data.error.message }); return; }
      await c.query("UPDATE contract SET previous_number = $2 WHERE id = $1", [data.ID, number]);
      for (const row of rows) {
        const product = row.has("Product") ? (await c.query("SELECT id FROM product WHERE lower($1) IN (lower(number), nullif(lower(previous_number), '')) ORDER BY lower(number) = lower($1) DESC LIMIT 1", [row.text("Product")])).rows[0] : undefined;
        if (row.has("Product") && !product) row.problem("Product", "NOT_FOUND");
        const quantity = row.quantity("Quantity", true), price = row.amount("Price", { scale: 4 }), discount = row.amount("Discount"), interval = row.integer("Interval", 1, 60), timing = row.word("Timing", TIMING, true), proration = row.word("Proration", PRORATION, true), tax = row.word("Tax", TAX);
        if (!row.has("Interval")) row.problem("Interval", "REQUIRED");
        if (row.messages.length) continue;
        const item: ItemInput = {
          ...(row.has("Item") ? { name: row.text("Item") } : {}), productId: product?.id ?? null, ...(row.has("Unit") ? { unit: row.text("Unit", 20) } : {}), quantity: quantity!, ...(price === null ? {} : { unitPrice: price }), discountPercent: discount ?? "0",
          ...(tax ? { taxClass: tax } : {}), intervalMonths: interval!, timing: timing!, proration: proration!,
        };
        if (!row.messages.length) await run(row, "Item", async () => addItem(c, p, await lockContract(c, data.ID, null), item));
      }
      if (rows.some((r) => r.messages.length)) return;
      if (activate) await run(x, "", async () => {
        try { await activateContract(c, p, await lockContract(c, data.ID, null), false); } catch (e) {
          // Hinweise zu Verbraucherverträgen bestätigt ein Mensch am Vertrag
          if (!(e instanceof AppError) || e.code !== "CONSUMER_REVIEW") throw e;
          x.hint("IMPORT_CONTRACT_DRAFT");
        }
      });
      await refreshContract(c, data.ID, today);
      for (const row of rows) row.ref = { partnerId: partner.id, contractId: data.ID };
    };
  },
  async totals({ c, runId }) {
    const r = (await c.query("SELECT count(*)::int AS contracts, coalesce(sum(monthly_value), 0)::text AS monthly FROM contract WHERE id IN (SELECT contract_id FROM import_row WHERE run_id = $1)", [runId])).rows[0];
    return { contracts: r.contracts, monthly: add("0.00", r.monthly) };
  },
});
