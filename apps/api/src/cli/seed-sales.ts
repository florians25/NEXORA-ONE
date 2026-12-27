import { addDays, localDay, startOfDay } from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { confirmOrder, decideQuote, documentView, lockDocument, orderFromQuote, saveItems, sendQuote, transferItems, type ItemInput } from "../modules/sales/documents.ts";
import { productLines } from "../modules/sales/pricing.ts";

/** Erfundene Artikel, Preise, Anfragen, Chancen, Angebote und ein laufender Kundenauftrag. */
export async function seedSales(db: Database, p: Principal, partners: string[], create: (p: Principal, body: object, set?: string) => Promise<string>) {
  const [bakery, office, yilmaz, farm] = partners as [string, string, string, string];
  const tz = "Europe/Berlin", today = localDay(Date.now(), tz);
  const at = (days: number, hour: number) => new Date(startOfDay(addDays(today, days), tz) + hour * 3_600_000).toISOString();

  // ── Artikel und Preise ──
  const group = (Name: string) => create(p, { Name }, "ProductGroups");
  const [services, hardware, licenses, packages] = [await group("Dienstleistungen"), await group("Hardware"), await group("Lizenzen"), await group("Servicepakete")];
  const product = (body: object) => create(p, body, "Products");
  const hour = { Unit: "Stunde", UnitCode: "HUR", GroupID: services }, month = { Unit: "Monat", UnitCode: "MON" };
  const consulting = await product({ ...hour, Name: "IT-Beratung", Description: "Beratung und Konzeption durch Senior Consultant.", SalesPrice: "129", PurchasePrice: "68" });
  const technician = await product({ ...hour, Name: "Technikerstunde", Description: "Arbeiten vor Ort oder per Fernwartung.", SalesPrice: "98", PurchasePrice: "52" });
  // Zeiten zählen in der Ergebnisrechnung nach Artikel zu diesen Leistungen
  await db.asPrincipal(p, async (c) => { for (const [id, names] of [[consulting, ["Beratung"]], [technician, ["Service vor Ort", "Fernwartung", "Installation", "Wartung"]]] as const) await c.query("UPDATE activity_type SET product_id = $1 WHERE name = ANY($2)", [id, names]); });
  await product({ Name: "Einrichtung je Arbeitsplatz", Kind: "flat", PlannedMinutes: 90, Description: "Gerät auspacken, einrichten, Daten übernehmen und einweisen.", Unit: "pauschal", UnitCode: "LS", GroupID: services, SalesPrice: "149", PurchasePrice: "72" });
  const travel = await product({ Name: "Anfahrt Stadtgebiet", Kind: "flat", PlannedMinutes: 25, Unit: "pauschal", UnitCode: "LS", GroupID: services, SalesPrice: "39", PurchasePrice: "18" });
  const notebook = await product({ Kind: "goods", Name: "Notebook Business 14\"", Description: "16 GB RAM, 512 GB SSD, drei Jahre Vor-Ort-Service.", GroupID: hardware, SalesPrice: "1249", PurchasePrice: "985.50", Manufacturer: "Nordgerät", ManufacturerNumber: "NG-B14-512", Stocked: true, Tracking: "serial" });
  const dock = await product({ Kind: "goods", Name: "Dockingstation USB-C", GroupID: hardware, SalesPrice: "189", PurchasePrice: "131.20", Manufacturer: "Nordgerät", ManufacturerNumber: "NG-DOCK-C", Stocked: true });
  const monitor = await product({ Kind: "goods", Name: "Monitor 27\" höhenverstellbar", GroupID: hardware, SalesPrice: "279", PurchasePrice: "204", Manufacturer: "Bildwerk", ManufacturerNumber: "BW-27H", Stocked: true, Tracking: "serial" });
  const office365 = await product({ ...month, Kind: "license", Name: "Office-Paket Business", Description: "Lizenz je Benutzer und Monat.", GroupID: licenses, SalesPrice: "12.90", PurchasePrice: "9.75" });
  const backup = await product({ ...month, Name: "Datensicherung Cloud 500 GB", Description: "Tägliche Sicherung, Aufbewahrung 30 Tage, monatlicher Wiederherstellungstest.", GroupID: services, SalesPrice: "79", PurchasePrice: "31.40" });
  const monitoring = await product({ ...month, Name: "Server-Überwachung", GroupID: services, SalesPrice: "45", PurchasePrice: "12" });
  const workplace = await product({ Kind: "bundle", Name: "Arbeitsplatz komplett", Description: "Fertig eingerichteter Arbeitsplatz.", GroupID: packages, SalesPrice: "1799" });
  const managed = await product({ ...month, Kind: "bundle", Name: "Managed Server Basis", Description: "Überwachung und Sicherung zum Festpreis.", GroupID: packages, SalesPrice: "109" });
  for (const [BundleID, ProductID, Quantity] of [[workplace, notebook, "1"], [workplace, dock, "1"], [workplace, monitor, "1"], [workplace, technician, "1.5"], [managed, backup, "1"], [managed, monitoring, "1"]])
    await create(p, { BundleID, ProductID, Quantity }, "ProductComponents");
  await product({ Kind: "goods", Name: "Drucker Auslaufmodell", GroupID: hardware, SalesPrice: "199", PurchasePrice: "160", Active: false });

  const list = await create(p, { Name: "Rahmenvertrag", Note: "Für Kunden mit laufendem Servicevertrag." }, "PriceLists");
  const price = (body: object) => create(p, body, "ProductPrices");
  await price({ PriceListID: list, ProductID: technician, UnitPrice: "92" });
  await price({ PriceListID: list, ProductID: technician, MinQuantity: "20", UnitPrice: "86" });
  await price({ PriceListID: list, ProductID: consulting, DiscountPercent: "5" });
  await price({ PriceListID: list, ProductID: notebook, MinQuantity: "5", DiscountPercent: "4" });
  await price({ PartnerID: office, ProductID: consulting, UnitPrice: "115", ValidFrom: addDays(today, -60), ValidTo: addDays(today, 305) });
  await create(p, { PartnerID: bakery, PriceListID: list, OwnerID: p.userId }, "PartnerSales");
  await create(p, { PartnerID: yilmaz, DiscountPercent: "3" }, "PartnerSales");
  const [trade, professions] = [await create(p, { Name: "Handel und Handwerk" }, "Segments"), await create(p, { Name: "Freie Berufe" }, "Segments")];
  for (const [PartnerID, SegmentID] of [[bakery, trade], [farm, trade], [office, professions]]) await create(p, { PartnerID, SegmentID }, "PartnerSegments");

  // ── CRM ──
  const stages = await db.asPrincipal(p, async (c) => Object.fromEntries((await c.query("SELECT position, id FROM pipeline_stage")).rows.map((s) => [s.position, s.id as string])));
  const lead = (body: object) => create(p, body, "Leads");
  const school = await lead({ Company: "Musikschule Klangraum", FirstName: "Nele", LastName: "Arndt", JobTitle: "Leitung", Email: "arndt@klangraum.example", Phone: "+49 40 5550170", City: "Hamburg", Source: "website", Need: "WLAN für vier Unterrichtsräume und gemeinsame Ablage.", ExpectedValue: "4200" });
  await lead({ Company: "Tischlerei Holzmann", FirstName: "Peer", LastName: "Holzmann", Email: "peer@holzmann.example", City: "Lübeck", Source: "referral", Status: "contacted", Need: "Neuer Server, bisheriger Dienstleister hört auf.", ExpectedValue: "9800" });
  await lead({ FirstName: "Ruth", LastName: "Kaminski", Phone: "+49 451 5550133", Source: "phone", Status: "qualified", Need: "Zwei Notebooks mit Einrichtung." });
  const opportunity = (body: object) => create(p, body, "Opportunities");
  const cashier = await opportunity({ PartnerID: bakery, Title: "Arbeitsplätze Filiale Potsdam", StageID: stages[4], ExpectedValue: "8600", ExpectedOn: addDays(today, 14), Source: "referral" });
  await opportunity({ PartnerID: office, Title: "Umzug in die Cloud", StageID: stages[2], ExpectedValue: "18500", ExpectedOn: addDays(today, 45), Source: "event" });
  await opportunity({ PartnerID: farm, Title: "Netzwerk Ferienwohnungen", StageID: stages[1], ExpectedValue: "6400", ExpectedOn: addDays(today, 60), Source: "website" });
  const archive = await opportunity({ PartnerID: office, Title: "Digitale Aktenablage", StageID: stages[3], ExpectedValue: "5200", ExpectedOn: addDays(today, -5) });
  await opportunity({ PartnerID: yilmaz, Title: "Heimnetz erneuern", StageID: stages[6], ExpectedValue: "900", LostReason: "price", LostNote: "Hat sich für ein Fertiggerät entschieden." });
  const activity = (body: object) => create(p, body, "Activities");
  await activity({ Kind: "call", Subject: "Rückfrage zur Anzahl der Arbeitsplätze", OpportunityID: cashier, DueAt: at(0, 15) });
  await activity({ Kind: "meeting", Subject: "Bestandsaufnahme vor Ort", PartnerID: farm, DueAt: at(3, 10) });
  await activity({ Kind: "task", Subject: "Referenzen zusenden", LeadID: school, DueAt: at(-1, 9) });
  await activity({ Kind: "call", Subject: "Erstgespräch", PartnerID: office, DoneAt: at(-12, 11), Result: "Interesse an Cloud-Ablage, Entscheidung nach dem Jahreswechsel." });

  // ── Belege ──
  const quote = (body: object) => create(p, body, "SalesDocuments");
  const line = async (c: Client, productId: string, partnerId: string, quantity: string, more: Partial<ItemInput> = {}, resolve = false): Promise<ItemInput[]> =>
    (await productLines(c, productId, partnerId, quantity, today, resolve)).lines.map(({ productNumber: _number, stocked: _stocked, ...x }) => ({ ...x, ...more }));
  const running = await quote({ PartnerID: bakery, Title: "Wartung und Umbau Backstube", Intro: "Vielen Dank für das Gespräch. Gerne bieten wir Ihnen folgende Leistungen an.", Closing: "Wir freuen uns auf Ihren Auftrag.", CustomerReference: "Umbau 2027" });
  const waiting = await quote({ PartnerID: bakery, Title: "Arbeitsplätze Filiale Potsdam", OpportunityID: cashier, DiscountPercent: "2", Intro: "Für die Filiale in Potsdam schlagen wir zwei komplette Arbeitsplätze vor." });
  await db.asPrincipal(p, async (c) => {
    await saveItems(c, p, await lockDocument(c, running), [
      ...await line(c, consulting, bakery, "4", { description: "Planung des neuen Netzwerks mit Begehung." }), ...await line(c, technician, bakery, "24"), { kind: "item", name: "Montage Netzwerkschrank", description: "Festpreis inklusive Kleinmaterial.", quantity: "1", unit: "pauschal", unitCode: "LS", unitPrice: "1450", unitCost: "890" },
      ...await line(c, travel, bakery, "3"),
    ]);
    await sendQuote(c, p, await lockDocument(c, running));
    await decideQuote(c, p, await lockDocument(c, running), { decision: "accept", name: "Mara Lindental", channel: "email", note: "Freigabe per E-Mail." });
    const orderId = await orderFromQuote(c, p, await lockDocument(c, running), {});
    await confirmOrder(c, p, await lockDocument(c, orderId));
    const view = await documentView(c, p, orderId);
    await transferItems(c, p, await lockDocument(c, orderId), [{ id: view.items[0]!.id, quantity: "4" }, { id: view.items[2]!.id, percent: "30" }], today, today);

    await saveItems(c, p, await lockDocument(c, waiting), [
      ...await line(c, workplace, bakery, "2", {}, true), ...await line(c, office365, bakery, "2", { description: "Lizenz je Benutzer, erster Monat." }), { kind: "text", name: "Zusätzliche Möglichkeiten", description: "Diese Leistungen können Sie bei der Annahme hinzuwählen." },
      ...await line(c, managed, bakery, "12", { optional: true }), ...await line(c, travel, bakery, "1", { optional: true }),
    ]);
    await sendQuote(c, p, await lockDocument(c, waiting));
  });
  const estimate = await quote({ PartnerID: bakery, Estimate: true, Title: "Umzug der Telefonanlage", Intro: "Den Aufwand schätzen wir nach der Begehung wie folgt ein." });
  await db.asPrincipal(p, async (c) => {
    await saveItems(c, p, await lockDocument(c, estimate), [...await line(c, consulting, bakery, "2"), ...await line(c, technician, bakery, "6"), { kind: "item", name: "Kleinmaterial", description: "Geschätzt, Abrechnung nach Verbrauch.", quantity: "1", unit: "pauschal", unitCode: "LS", unitPrice: "120", unitCost: "70" }]);
    await sendQuote(c, p, await lockDocument(c, estimate));
  });
  const draft = await quote({ PartnerID: office, Title: "Digitale Aktenablage", OpportunityID: archive });
  await db.asPrincipal(p, async (c) => saveItems(c, p, await lockDocument(c, draft), [...await line(c, consulting, office, "10"), ...await line(c, backup, office, "12")]));
}
