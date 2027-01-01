import { localDay } from "@nexora/domain";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadStorage, type StorageConfig } from "../config.ts";
import { hashPassword } from "../crypto.ts";
import { seedInventory } from "./seed-inventory.ts";
import { seedItsm } from "./seed-itsm.ts";
import { seedWorkflow } from "./seed-workflow.ts";
import { seedKnowledge } from "./seed-knowledge.ts";
import { seedPortal } from "./seed-portal.ts";
import { model } from "../modules/model.ts";
import { addMembership, createTenant } from "../modules/provisioning.ts";
import type { Principal } from "../db.ts";
import { Database } from "../db.ts";
import { ODataService } from "../odata/service.ts";
import { asOwner } from "./owner.ts";
import { seedControlling } from "./seed-controlling.ts";
import { seedContracts } from "./seed-contracts.ts";
import { seedDocuments } from "./seed-documents.ts";
import { seedFinance } from "./seed-finance.ts";
import { seedOrders } from "./seed-orders.ts";
import { seedRepair } from "./seed-repair.ts";
import { seedProjects } from "./seed-projects.ts";
import { seedSales } from "./seed-sales.ts";
import { seedSupply } from "./seed-supply.ts";
import { seedWorktime } from "./seed-worktime.ts";

export const DEMO_PASSWORD = "Demo-Zugang-2026!";

const site = (street: string, postalCode: string, city: string, state: string | null, country = "DE") =>
  ({ Name: "Hauptsitz", Street: street, PostalCode: postalCode, City: city, FederalState: state, Country: country, IsPrimary: true, IsBilling: true, IsDelivery: true });

const PARTNERS = [
  { Name: "Bäckerei Lindental GmbH", IsCustomer: true, Email: "info@lindental.example", Phone: "+49 30 5550101", VatID: "DE136695976",
    InternalNote: "Backstube ab 3 Uhr besetzt, Wartung nur nachmittags.",
    Sites: [site("Lindenallee 12", "10115", "Berlin", "DE-BE"), { Name: "Filiale Potsdam", Street: "Am Kanal 3", PostalCode: "14467", City: "Potsdam", FederalState: "DE-BB" }],
    Contacts: [{ FirstName: "Mara", LastName: "Lindental", JobTitle: "Geschäftsführung", Email: "mara@lindental.example", IsPrimary: true }, { FirstName: "Jonas", LastName: "Kern", JobTitle: "Filialleitung", Phone: "+49 331 5550102" }] },
  { Name: "Kanzlei Voss & Partner", IsCustomer: true, Email: "office@voss-partner.example", Sites: [site("Marktplatz 5", "80331", "München", "DE-BY")],
    Contacts: [{ FirstName: "Helena", LastName: "Voss", JobTitle: "Partnerin", Email: "h.voss@voss-partner.example", IsPrimary: true }] },
  { Kind: "person", FirstName: "Tarek", LastName: "Yilmaz", IsCustomer: true, Email: "tarek@yilmaz.example", Sites: [{ ...site("Rosenweg 8", "50667", "Köln", "DE-NW"), Name: "Privatadresse" }] },
  { Name: "Hofgut Seeblick KG", IsProspect: true, Phone: "+49 7531 555010", Sites: [site("Uferstraße 1", "78462", "Konstanz", "DE-BW")] },
  { Name: "Serverwerk Hosting GmbH", IsSupplier: true, Email: "vertrieb@serverwerk.example", Website: "https://serverwerk.example", Sites: [site("Rechenzentrumsweg 2", "60326", "Frankfurt am Main", "DE-HE")] },
  { Name: "Alpen Distribution GmbH", IsSupplier: true, IsCustomer: true, Email: "bestellung@alpen-distribution.example", VatID: "ATU12345678", Sites: [site("Ringstraße 44", "1010", "Wien", null, "AT")] },
];

/** Zwei getrennte Mandanten mit erfundenen Daten. Bricht ab, sobald bereits ein Mandant existiert. */
/** Dateien entstehen nur mit Ablage; Tests legen ihre eigenen an. */
export async function seed(ownerUrl: string | undefined, appUrl: string, storage?: StorageConfig): Promise<boolean> {
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const principals = await asOwner(ownerUrl, async (c) => {
    if ((await c.query("SELECT 1 FROM tenant LIMIT 1")).rowCount) return null;
    const user = async (tenantId: string, email: string, name: string, role: string): Promise<Principal> => {
      const userId = (await c.query("INSERT INTO app_user (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id", [email, name, passwordHash])).rows[0].id;
      const r = (await c.query("SELECT id, permissions FROM role WHERE tenant_id = $1 AND key = $2", [tenantId, role])).rows[0];
      return { tenantId, userId, membershipId: await addMembership(c, tenantId, userId, [r.id], null), partnerId: null, permissions: new Set(r.permissions) };
    };
    const nord = await createTenant(c, "Nordlicht IT-Service");
    await c.query("UPDATE tenant SET street='Hafenstraße 7', postal_code='20457', city='Hamburg', federal_state='DE-HH', email='kontakt@nordlicht.example' WHERE id=$1", [nord]);
    // Erfundenes Logo, damit die Demobelege wie gedruckt aussehen
    const logo = readFileSync(new URL("../../assets/demo-logo.png", import.meta.url));
    await c.query("INSERT INTO letterhead (tenant_id, accent, fax, website, logo, logo_type, logo_sha256) VALUES ($1, '#0f4c81', '040 5550199', 'www.nordlicht.example', $2, 'image/png', encode(sha256($2), 'hex'))", [nord, logo]);
    const sued = await createTenant(c, "Südwind Systemhaus");
    // In der Demo entscheidet weiterhin eine Person, damit Freigabe und Vorrat etwas zu zeigen haben
    await c.query("UPDATE time_settings SET auto_release = false, auto_draft = false WHERE tenant_id IN ($1, $2)", [nord, sued]);
    const owner = await user(nord, "inhaber@nordlicht.example", "Kim Petersen", "owner");
    const technician = await user(nord, "technik@nordlicht.example", "Alex Brandt", "technician");
    await user(nord, "buchhaltung@nordlicht.example", "Robin Sommer", "accounting");
    await user(nord, "vertrieb@nordlicht.example", "Jule Hansen", "sales");
    return { nord: owner, technician: technician.userId, sued: await user(sued, "inhaber@suedwind.example", "Sascha Huber", "owner") };
  });
  if (!principals) return false;

  // Fachdaten laufen durch dieselbe Schreiblogik wie im Betrieb (Validierung, Nummernkreise, Audit)
  const db = new Database(appUrl);
  const service = new ODataService(model, db);
  const create = async (p: Principal, body: object, url = "BusinessPartners") => {
    const res = await service.handle({ method: "POST", url, headers: {}, body }, p, "de");
    if (res.status !== 201) throw new Error(res.body);
    return JSON.parse(res.body!).ID as string;
  };
  const ids: string[] = [];
  for (const p of PARTNERS) ids.push(await create(principals.nord, p));
  const other = await create(principals.sued, { Name: "Autohaus Bergblick GmbH", IsCustomer: true, Sites: [site("Talstraße 9", "87435", "Kempten", "DE-BY")] });
  const ticket = (body: object) => create(principals.nord, body, "Tickets");
  const cashRegister = await ticket({ Type: "incident", PartnerID: ids[0], Title: "Kasse in der Filiale druckt keine Bons", Description: "Seit heute Morgen bleibt der Bondrucker stumm.", Impact: 2, Urgency: 1 });
  await ticket({ Type: "request", PartnerID: ids[0], Title: "Notebook für neue Mitarbeiterin", Description: "Arbeitsbeginn zum Monatsersten, bitte mit Office einrichten." });
  await ticket({ Type: "incident", PartnerID: ids[1], Title: "Zugriff auf Aktenordner langsam", Description: "Das Öffnen großer Akten dauert mehrere Minuten.", Impact: 2, Urgency: 2 });
  const ci = (body: object) => create(principals.nord, { PartnerID: ids[0], ...body }, "ConfigurationItems");
  const inDays = (days: number) => localDay(Date.now() + days * 86_400_000, "Europe/Berlin");
  const server = await ci({ Name: "Warenwirtschaftsserver", Type: "server", Manufacturer: "Dell", Model: "PowerEdge T150", SerialNumber: "DL-7Q2K9", Criticality: 1, WarrantyUntil: inDays(400), Notes: "Steht im Büro hinter der Backstube.", SecretReference: "Tresor: Lindental / Server / Administrator" });
  const vm = await ci({ Name: "Kassen-VM", Type: "vm", Criticality: 1 });
  const till = await ci({ Name: "Kasse Filiale Potsdam", Type: "workstation", InventoryNumber: "BL-0007" });
  const router = await ci({ Name: "Router Hauptsitz", Type: "network", Manufacturer: "AVM", Model: "FRITZ!Box 7590", Criticality: 1 });
  await ci({ Name: "lindental.example", Type: "domain", ExpiresOn: inDays(30) });
  const relate = (SourceID: string, TargetID: string, Kind: string) => create(principals.nord, { SourceID, TargetID, Kind }, "CiRelations");
  await relate(vm, server, "runs_on");
  await relate(till, vm, "depends_on");
  await create(principals.nord, { TicketID: cashRegister, CiID: till }, "TicketItems");
  await create(principals.sued, { Type: "incident", PartnerID: other, Title: "WLAN in der Werkstatt fällt aus", Description: "Mehrmals täglich keine Verbindung." }, "Tickets");
  await db.asPrincipal(principals.nord, (c) => seedKnowledge(c, principals.nord, ids[0]!));
  await seedOrders(db, principals.nord, principals.technician, ids, cashRegister, create);
  await seedItsm(db, principals.nord, principals.technician, { bakery: ids[0]!, ticketId: cashRegister, server, till, router }, create);
  await seedContracts(db, principals.nord, ids, create);
  await seedFinance(db, principals.nord, ids);
  await seedSupply(db, principals.nord, principals.technician, ids, create);
  await seedSales(db, principals.nord, ids, create);
  await seedRepair(db, principals.nord, principals.technician, ids, create);
  await seedInventory(db, principals.nord, ids, create);
  if (storage) await seedDocuments(db, principals.nord, ids, storage);
  await seedProjects(db, principals.nord, principals.technician, ids, create);
  await seedControlling(db, principals.nord, principals.technician, ids, create);
  await seedWorkflow(db, principals.nord, principals.technician, cashRegister);
  // Warengruppen für die Artikeltasten der Kasse
  await db.asPrincipal(principals.nord, async (c) => {
    for (const [name, filter] of [["Ersatzteile", "material_type = 'spare'"], ["Werkstatt", "(kind <> 'goods' OR material_type = 'consumable')"], ["Netzwerk und Zubehör", "name ~ '^(Access Point|Patchkabel|SSD)'"]] as const)
      await c.query(`WITH g AS (INSERT INTO product_group (tenant_id, name) VALUES ($1, $2) RETURNING id) UPDATE product SET group_id = g.id FROM g WHERE group_id IS NULL AND ${filter}`, [principals.nord.tenantId, name]);
  });
  // Kurznummern für die Ware im Laden und ein Aktionsentwurf; Entwürfe ändern keinen Preis
  await db.asPrincipal(principals.nord, async (c) => {
    await c.query("UPDATE product SET plu = n.plu::text FROM (SELECT id, 100 + row_number() OVER (ORDER BY number) AS plu FROM product WHERE kind = 'goods' AND active AND for_shop) n WHERE n.id = product.id");
    await c.query(
      `WITH a AS (INSERT INTO shop_promotion (tenant_id, title, valid_from, valid_to, note, created_by_name) VALUES ($1, 'Frühjahrsaktion', $2, $3, 'Plakat und Regalstopper vorbereiten', 'Kim Petersen') RETURNING id)
       INSERT INTO shop_promotion_item (tenant_id, promotion_id, product_id, gross, planned) SELECT $1, a.id, p.id, round(p.sales_price * 1.19 * 0.9, 2), 10 FROM a, product p WHERE p.name ~ '^(Monitor 27|Dockingstation|Patchkabel)' AND p.active AND p.for_shop AND p.kind <> 'bundle'`, [principals.nord.tenantId, inDays(30), inDays(44)]);
    // Werbetext und Coupon für die Bons, ab dem Zeitraum der Aktion
    await c.query(`INSERT INTO cash_coupon (tenant_id, kind, title, text, percent, minimum_gross, valid_days, print_from, print_to, print_minimum, created_by_name) VALUES ($1, 'advert', 'Werkstatt im Haus', 'Wir reparieren Notebooks, PCs und Drucker.\nFragen Sie uns an der Theke.', NULL, 0, NULL, $2, $3, 0, 'Kim Petersen'),
      ($1, 'coupon', 'Danke für Ihren Einkauf', 'Für Ihren nächsten Besuch bei uns.', 10, 20, 60, $2, $3, 25, 'Kim Petersen')`, [principals.nord.tenantId, inDays(30), inDays(44)]);
  });
  // Registrierkasse im Übungsbetrieb; für den Echtbetrieb fehlt mit Absicht die TSE
  await db.asPrincipal(principals.nord, (c) => c.query("INSERT INTO cash_register (tenant_id, code, name, serial_number) VALUES ($1, 'DEMO', 'Ladentheke', 'NX-DEMO-0000000000A1')", [principals.nord.tenantId]));
  await db.pool.end();

  // Externe Benutzer zweier Kunden desselben Mandanten
  await asOwner(ownerUrl, async (c) => {
    const role = (await c.query("SELECT id FROM role WHERE tenant_id = $1 AND key = 'customer_admin'", [principals.nord.tenantId])).rows[0].id;
    for (const [i, email, name] of [[0, "mara@lindental.example", "Mara Lindental"], [1, "h.voss@voss-partner.example", "Helena Voss"]] as const) {
      const { rows } = await c.query("INSERT INTO app_user (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id", [email, name, passwordHash]);
      await addMembership(c, principals.nord.tenantId, rows[0].id, [role], ids[i]!);
    }
    await seedWorktime(c, principals.nord.tenantId, principals.technician);
    await seedPortal(c, principals.nord.tenantId, ids[0]!, passwordHash);
  });
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.env.NODE_ENV === "production") throw new Error("Demodaten sind in Produktion gesperrt (bekanntes Passwort).");
  const created = await seed(process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL ?? "", loadStorage());
  console.log(created
    ? `Demodaten angelegt. Passwort für alle Konten: ${DEMO_PASSWORD}\n  inhaber@nordlicht.example (Inhaber)\n  technik@nordlicht.example (Technik)\n  buchhaltung@nordlicht.example (Buchhaltung)\n  vertrieb@nordlicht.example (Vertrieb)\n  inhaber@suedwind.example (anderer Mandant)\n  mara@lindental.example (Kundenportal, Kunden-Admin)\n  jonas@lindental.example (Kundenportal, Ansprechpartner)\n  rechnung@lindental.example (Kundenportal, Buchhaltung)`
    : "Es existiert bereits ein Mandant – nichts geändert.");
}
