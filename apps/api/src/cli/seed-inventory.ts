import { addDays, localDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { withCiReason } from "../modules/cmdb.ts";

/** Erfundene Inventardaten: Anschaffung, Orte, Personen und Zustände für zwei Kunden des Demo-Mandanten. */
export async function seedInventory(db: Database, p: Principal, partnerIds: string[], create: (p: Principal, body: object, url: string) => Promise<string>) {
  const [bakery, office] = partnerIds as [string, string], today = localDay(Date.now(), "Europe/Berlin"), day = (days: number) => addDays(today, days);
  await db.asPrincipal(p, async (c) => {
    // Vorhandene Geräte ergänzen; Stammdaten und Personen bleiben unberührt
    await c.query("UPDATE configuration_item SET purchased_on = $2, purchase_value = 2890, value_visible = true, supplier = 'Hardwarehandel Elbe', receipt_reference = 'RE 2024-118', room = 'Büro', replace_on = $3, specs = $4 WHERE partner_id = $1 AND name = 'Warenwirtschaftsserver'",
      [bakery, day(-700), day(1100), JSON.stringify({ os: "Windows Server 2022", cpu: "Intel Xeon E-2314", ram: "32 GB", storage: "2 × 960 GB SSD", hostname: "SRV-WAWI", ip: "192.168.20.10" })]);
    await c.query("UPDATE configuration_item SET purchased_on = $2, purchase_value = 249, supplier = 'Hardwarehandel Elbe', room = 'Technikraum', replace_on = $3 WHERE partner_id = $1 AND name = 'Router Hauptsitz'", [bakery, day(-1900), day(45)]);
  });
  const sites = (await db.asPrincipal(p, (c) => c.query("SELECT id FROM site WHERE partner_id = $1 ORDER BY name", [office]))).rows.map((s) => s.id as string);
  const staff = { tarek: await create(p, { FirstName: "Tarek", LastName: "Demir", JobTitle: "Sachbearbeitung", PartnerID: office }, "Contacts"), lea: await create(p, { FirstName: "Lea", LastName: "Brinkmann", JobTitle: "Empfang", PartnerID: office }, "Contacts") };
  const ci = (Name: string, more: object) => create(p, { PartnerID: office, Name, Type: "workstation", Manufacturer: "Norvik", Model: "ProLine 14", SiteID: sites[0] ?? null, ...more }, "ConfigurationItems");
  await ci("Notebook Sachbearbeitung", { SerialNumber: "NVPL-40112", Room: "Büro 2", ContactID: staff.tarek, PurchasedOn: day(-420), PurchaseValue: "1190.00", ValueVisible: true, WarrantyUntil: day(310), ReplaceOn: day(1040) });
  await ci("Notebook Reserve", { SerialNumber: "NVPL-40113", Room: "Schrank Empfang", Status: "stock", PurchasedOn: day(-420), PurchaseValue: "1190.00", ValueVisible: true, WarrantyUntil: day(310) });
  await ci("Arbeitsplatz Kanzlei 1", { Model: "Desk 7", Room: "Büro 1", PurchasedOn: day(-2100), WarrantyUntil: day(-1000), ReplaceOn: day(60) });
  await ci("Diensthandy Empfang", { Type: "mobile", Manufacturer: "Kivo", Model: "K9", SerialNumber: "KV-882190", ContactID: staff.lea, Ownership: "leased", OwnershipUntil: day(120), PurchasedOn: day(-600) });
  await ci("Leihmonitor", { Type: "other", Manufacturer: "Visora", Model: "V27", Room: "Besprechung", Ownership: "provider", OwnershipUntil: day(30) });
  const old = await ci("Altes Notebook", { SerialNumber: "NVPL-11804", PurchasedOn: day(-2600) });
  await db.asPrincipal(p, (c) => withCiReason(c, { reason: "Akku defekt, Reparatur unwirtschaftlich", carrier: "destroyed", proof: "Vernichtungsprotokoll 2026-07" }, () => c.query("UPDATE configuration_item SET status = 'retired' WHERE id = $1", [old])));
}
