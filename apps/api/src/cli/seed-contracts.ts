import { addDays, addMonths, localDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { creditAccount } from "../modules/contracts/accounts.ts";
import { createRun, executeContract } from "../modules/contracts/billing.ts";
import { approveAllocation, draftAllocation, type SplitLine } from "../modules/contracts/costs.ts";
import { activateContract, addItem, type ItemInput } from "../modules/contracts/index.ts";
import { lockContract, recordVersion, refreshContract } from "../modules/contracts/store.ts";
import { createSupplierInvoice } from "../modules/erp.ts";
import { nextNumber } from "../modules/fields.ts";

/** Erfundene Verträge, Konten, Preise und Fremdkosten für den Demo-Mandanten; läuft durch dieselbe Logik wie im Betrieb. */
export async function seedContracts(db: Database, p: Principal, partnerIds: string[], create: (p: Principal, body: object, url: string) => Promise<string>) {
  const [bakery, office, consumer, , supplier] = partnerIds as [string, string, string, string, string];
  const today = localDay(Date.now(), "Europe/Berlin");
  const first = `${today.slice(0, 8)}01`, monthEnd = (from: string) => addDays(addMonths(from, 1), -1);
  const year = addMonths(first, -8);
  const types = await db.asPrincipal(p, async (c) => Object.fromEntries((await c.query("SELECT name, id FROM activity_type")).rows.map((r) => [r.name, r.id])) as Record<string, string>);
  const byName = (part: string) => Object.entries(types).find(([name]) => name.toLowerCase().includes(part))?.[1] ?? null;

  // Preise: allgemein, je Leistungsart, Zuschläge, Auftragspositionen
  await create(p, { Name: "Standardsatz", Price: 98, ValidFrom: addMonths(year, -4) }, "HourlyRates");
  if (byName("vor ort")) await create(p, { Name: "Service vor Ort", Price: 115, ActivityTypeID: byName("vor ort"), ValidFrom: addMonths(year, -4) }, "HourlyRates");
  await create(p, { Name: "Kanzlei Voss, vereinbart", Price: 92, PartnerID: office, ValidFrom: year }, "HourlyRates");
  await create(p, { Name: "Abend und Nacht", Kind: "time", Percent: 25, FromTime: "18:00", ToTime: "07:00", ValidFrom: year }, "SurchargeRules");
  await create(p, { Name: "Samstag", Kind: "saturday", Percent: 25, ValidFrom: year }, "SurchargeRules");
  await create(p, { Name: "Sonntag", Kind: "sunday", Percent: 50, ValidFrom: year }, "SurchargeRules");
  await create(p, { Name: "Feiertag", Kind: "holiday", Percent: 100, ValidFrom: year }, "SurchargeRules");
  await create(p, { Kind: "mileage", Mode: "unit", UnitPrice: 0.65, ValidFrom: year }, "PositionPrices");
  await create(p, { Kind: "expense", Mode: "cost", MarkupPercent: 0, ValidFrom: year }, "PositionPrices");
  await create(p, { Kind: "external", Mode: "cost", MarkupPercent: 12, ValidFrom: year }, "PositionPrices");

  const items = (contractId: string, list: ItemInput[]) => db.asPrincipal(p, async (c) => {
    const k = await lockContract(c, contractId, null), ids: string[] = [];
    for (const i of list) ids.push((await addItem(c, p, k, i)).id);
    await refreshContract(c, contractId, today);
    return ids;
  });
  const activate = (contractId: string) => db.asPrincipal(p, async (c) => {
    await activateContract(c, p, await lockContract(c, contractId, null), true);
    await refreshContract(c, contractId, today);
  });

  const managed = await create(p, { PartnerID: bakery, Kind: "managed_services", Title: "Managed Services Bäckerei Lindental", Description: "Betreuung von Server und Arbeitsplätzen, Fernwartung inbegriffen, vier Stunden Vor-Ort-Service im Monat.", StartDate: year, MinTermMonths: 12, RenewalMonths: 12, NoticeCount: 3, OwnerID: p.userId }, "Contracts");
  const budget = await create(p, { ContractID: managed, Name: "Jahresbudget Server", Unit: "money", PlannedAmount: 1200, LowBalance: 300, ValidTo: addDays(addMonths(year, 12), -1) }, "ContractAccounts");
  const hours = await create(p, { ContractID: managed, Name: "Vor-Ort-Stunden", Unit: "time", GrantAmount: 240, RolloverRule: "limit", RolloverLimit: 120, RolloverClause: "§ 4 Abs. 2 Leistungsschein", LowBalance: 60 }, "ContractAccounts");
  const [serverItem, seats] = await items(managed, [
    { name: "Managed Server", description: "Überwachung, Aktualisierung und Betrieb des Warenwirtschaftsservers", proration: "daily", unit: "Monat", unitCode: "MON", quantity: "1", unitPrice: "100", settlement: "account", accountId: budget, plannedCost: "80", supplierId: supplier },
    { name: "Betreuter Arbeitsplatz", proration: "daily", unit: "Platz", quantity: "8", minQuantity: "5", unitPrice: "39" },
  ]) as [string, string];
  await create(p, { ContractID: managed, ActivityTypeID: byName("fern"), Mode: "included" }, "ContractCoverages");
  if (byName("vor ort")) await create(p, { ContractID: managed, ActivityTypeID: byName("vor ort"), Mode: "quota", AccountID: hours, ChargeSurcharges: true }, "ContractCoverages");
  await activate(managed);

  const hosting = await create(p, { PartnerID: office, Kind: "hosting", Title: "Hosting und Datensicherung Kanzlei Voss", StartDate: addMonths(addDays(today, 30), -21), BillingFrom: addMonths(first, -5), MinTermMonths: 24, RenewalMonths: 12, NoticeCount: 3, OwnerID: p.userId }, "Contracts");
  const [vps, licenses] = await items(hosting, [
    { name: "Virtueller Server", proration: "daily", unit: "Server", quantity: "2", unitPrice: "59", plannedCost: "78", supplierId: supplier },
    { name: "Cloud-Speicher nach Verbrauch", proration: "daily", priceModel: "cost_plus", markupPercent: "20" },
    { name: "Datensicherung", proration: "thirtieth", unit: "Monat", unitCode: "MON", intervalMonths: 3, timing: "advance", unitPrice: "147" },
  ]) as [string, string, string];
  await activate(hosting);

  const home = await create(p, { PartnerID: consumer, Kind: "support", Title: "Heimarbeitsplatz-Betreuung", StartDate: addMonths(first, -3), MinTermMonths: 12, NoticeCount: 1 }, "Contracts");
  await items(home, [{ name: "Fernunterstützung", proration: "daily", unit: "Monat", unitCode: "MON", unitPrice: "19.90" }]);
  await create(p, { ContractID: home, ActivityTypeID: byName("fern"), Mode: "included" }, "ContractCoverages");
  await activate(home);

  const draft = await create(p, { PartnerID: office, Kind: "cloud_license", Title: "Office-Lizenzen Kanzlei Voss", StartDate: addMonths(first, 1), MinTermMonths: 12, RenewalMonths: 12, NoticeCount: 1 }, "Contracts");
  await items(draft, [{ name: "Office-Lizenz je Benutzer", proration: "full", unit: "Benutzer", quantity: "12", unitPrice: "23.50" }]);

  await db.asPrincipal(p, async (c) => {
    // Budget in zwei Teilzahlungen; der Zahlungseingang selbst liegt in der Buchhaltung
    for (const [n, month] of [[1, 0], [2, 3]] as const)
      await creditAccount(c, p, { accountId: budget, amount: "600.00", grossAmount: "714.00", taxAmount: "114.00", key: `demo/${n}`, bookedOn: addMonths(year, month), document: { type: "", id: null, label: `Zahlungseingang Rate ${n} von 2` }, note: "Demodaten" });
    // Zwei weitere Arbeitsplätze ab dem 16. des Vormonats
    const change = addDays(addMonths(first, -1), 15), k = await lockContract(c, managed, null);
    await c.query("INSERT INTO contract_item_version (tenant_id, partner_id, contract_id, item_id, valid_from, quantity, min_quantity, unit_price, reason) VALUES ($1,$2,$3,$4,$5,10,5,39,'Zwei neue Mitarbeitende')", [p.tenantId, bakery, managed, seats, change]);
    await recordVersion(c, p, k, "item_changed", change, "Betreuter Arbeitsplatz: 8 × 39 → 10 × 39");
    await refreshContract(c, managed, today);

    // Monatliche Anbieterrechnungen, nach Servern verteilt; die jüngste wartet noch auf die Aufteilung
    let template: string | null = null;
    for (let back = 4; back >= 1; back--) {
      const from = addMonths(first, -back), to = monthEnd(from);
      const invoice = await createSupplierInvoice(c, p, {
        supplierId: supplier, supplierNumber: `SH-${from.slice(0, 7)}`, invoiceDate: to, receivedOn: to, serviceFrom: from, serviceTo: to, netTotal: "196.00", taxTotal: "37.24", grossTotal: "233.24", channel: "manual",
        items: [
          { name: "Serverbetrieb", quantity: "3", unitPrice: "52", netAmount: "156.00", taxRate: "19", serviceFrom: from, serviceTo: to }, { name: "Cloud-Speicher", quantity: "1", unitPrice: "40", netAmount: "40.00", taxRate: "19", serviceFrom: from, serviceTo: to },
        ],
      });
      if (back === 1) break;
      await c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [invoice.id]);
      const [servers, storage] = (await c.query("SELECT id FROM supplier_invoice_item WHERE invoice_id = $1 ORDER BY position", [invoice.id])).rows.map((r) => r.id) as [string, string];
      const split = async (itemId: string, method: "count" | "manual", basis: string, lines: SplitLine[], templateId: string | null = null) => {
        const id = await draftAllocation(c, p, { itemId, method, basis, lines, templateId });
        await approveAllocation(c, p, id, null);
        return id;
      };
      template = await split(servers, "count", "Anzahl betriebener Server", [{ partnerId: bakery, contractId: managed, contractItemId: serverItem, weight: "1" }, { partnerId: office, contractId: hosting, contractItemId: vps, weight: "2" }], template);
      await split(storage, "manual", "Alleinige Nutzung durch die Kanzlei", [{ partnerId: office, contractId: hosting, contractItemId: licenses, amount: "40.00", rechargeable: true }]);
    }

    // Abgeschlossener Lauf bis zum Ende des Vormonats
    const asOf = addDays(first, -1), runId = await createRun(c, p, await nextNumber(c, "billing_run"), asOf, { partnerId: null, contractId: null });
    await c.query("UPDATE billing_run SET status = 'running', approved_by_name = 'Kim Petersen', approved_at = now(), started_at = now() WHERE id = $1", [runId]);
    for (const { contract_id } of (await c.query("SELECT DISTINCT contract_id FROM billing_run_line WHERE run_id = $1", [runId])).rows) await executeContract(c, p, runId, contract_id, asOf);
    await c.query("UPDATE billing_run SET status = 'done', finished_at = now() WHERE id = $1", [runId]);
  });
}
