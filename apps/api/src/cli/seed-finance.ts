import { addDays, localDay, TAX_RULES_VERSION } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { addBillable, createSupplierInvoice, type Billable } from "../modules/erp.ts";
import { createDraft, issueInvoice } from "../modules/finance/invoices.ts";
import { importStatement, recordPayment } from "../modules/finance/payments.ts";

/**
 * Erfundene Rechnungen, Zahlungen und Eingangsrechnungen für den Demo-Mandanten.
 * Die Freigabe ist eine Demo-Eintragung und wird am Ende widerrufen: Auch im Demo-Mandanten lässt sich ohne echte Freigabe nichts festschreiben.
 */
export async function seedFinance(db: Database, p: Principal, partnerIds: string[]) {
  const [bakery, office, person, , hoster, distributor] = partnerIds as [string, string, string, string, string, string];
  const today = localDay(Date.now(), "Europe/Berlin"), ago = (days: number) => addDays(today, -days);
  const account = await db.asPrincipal(p, async (c) => {
    await c.query("UPDATE tenant SET legal_name = 'Nordlicht IT-Service GmbH', tax_number = '48/000/00000', phone = '+49 40 5550100' WHERE id = $1", [p.tenantId]);
    await c.query(`UPDATE finance_settings SET contact_name = 'Robin Sommer', contact_phone = '+49 40 5550102', contact_email = 'rechnung@nordlicht.example', legal_footer = 'Demodaten, frei erfunden', invoice_intro = 'Vielen Dank für Ihren Auftrag. Wir berechnen Ihnen folgende Leistungen:', prior_turnover = 184000`);
    await c.query("INSERT INTO tax_period (tenant_id, valid_from, scheme, accounting, note) VALUES ($1, '2025-01-01', 'regular', 'accrual', 'Demodaten')", [p.tenantId]);
    await c.query("INSERT INTO partner_bank_account (tenant_id, partner_id, holder, iban, verified_note) VALUES ($1,$2,'Serverwerk Hosting GmbH','DE89370400440532013000','Demodaten')", [p.tenantId, hoster]);
    // Übliche Test-IBAN, kein echtes Konto
    return (await c.query("INSERT INTO bank_account (tenant_id, name, holder, iban, bic, bank_name, is_default) VALUES ($1,'Geschäftskonto','Nordlicht IT-Service GmbH','DE02120300000000202051','BYLADEM1001','Demobank',true) RETURNING id", [p.tenantId])).rows[0].id as string;
  });
  const source = (n: number) => ({ type: "service_order", id: `0f000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
  const reference = (n: number, label: string) => ({ type: "project", id: `0f100000-0000-4000-8000-${String(n).padStart(12, "0")}`, label });
  let n = 0;
  const service = (partnerId: string, name: string, days: number, quantity: string, unitPrice: string, more: Partial<Billable> = {}): Billable => ({ partnerId, source: source(++n), name, serviceFrom: ago(days), serviceTo: ago(days), quantity, unit: "Std", unitCode: "HUR", unitPrice, ...more });

  await db.asPrincipal(p, (c) => c.query(
    "INSERT INTO finance_release (tenant_id, advisor_name, approved_on, scope, scheme, accounting, treatments, rules_version, entered_by, entered_by_name) VALUES ($1,'Demo-Eintrag, keine echte Kanzlei',$2,'Demodaten: nur für erfundene Beispielrechnungen dieses Mandanten.','regular','accrual','{standard,reduced}',$3,$4,'Kim Petersen')",
    [p.tenantId, ago(200), TAX_RULES_VERSION, p.userId]));
  /** Ein Schritt je Transaktion, wie im Betrieb */
  const invoice = (partnerId: string, title: string, day: number, items: Billable[]) => db.asPrincipal(p, async (c) => {
    const ids: string[] = [];
    for (const i of items) ids.push((await addBillable(c, p, i)).id);
    const id = await createDraft(c, p, { partnerId, title, billableItemIds: ids });
    await c.query("UPDATE invoice SET invoice_date = $2 WHERE id = $1", [id, ago(day)]);
    await issueInvoice(c, p, id, {});
    return (await c.query("SELECT o.id, i.number, i.gross_total AS gross, i.partner_id FROM invoice i JOIN open_item o ON o.invoice_id = i.id WHERE i.id = $1", [id])).rows[0] as { id: string; number: string; gross: string; partner_id: string };
  });
  const pay = (i: { id: string; gross: string; number: string; partner_id: string }, days: number, amount = i.gross) => db.asPrincipal(p, (c) => recordPayment(c, p, { kind: "payment", partnerId: i.partner_id, bankAccountId: account, paidOn: ago(days), amount, reference: i.number, allocations: [{ openItemId: i.id, amount }] }));
  const monthly = { quantity: "1", unit: "Monat", unitCode: "MON" };
  await pay(await invoice(bakery, "Serverwartung und Betrieb", 118, [service(bakery, "Betrieb Warenwirtschaftsserver", 120, "1", "240", monthly), service(bakery, "Serverwartung", 122, "3.5", "95")]), 104);
  await pay(await invoice(office, "WLAN-Ausleuchtung", 86, [service(office, "WLAN-Messung vor Ort", 90, "6", "105"), service(office, "Bericht und Empfehlung", 89, "2", "105")]), 71);
  const late = await invoice(office, "Arbeitsplätze eingerichtet", 58, [service(office, "Arbeitsplatz einrichten", 60, "4", "380", { unit: "Stück", unitCode: "C62", taxClass: "standard" })]);
  await pay(late, 30, "800.00");
  await invoice(person, "Notebook repariert", 40, [service(person, "Notebook gereinigt, Lüfter getauscht", 41, "1", "129", { unit: "Stück", unitCode: "C62" })]);
  const recent = await invoice(bakery, "Betrieb und Kassensupport", 12, [service(bakery, "Betrieb Warenwirtschaftsserver", 14, "1", "240", monthly), service(bakery, "Kassensupport aus der Ferne", 15, "2.25", "95"), service(bakery, "Handbuch Kassensystem (gedruckt)", 15, "1", "35", { unit: "Stück", unitCode: "C62", taxClass: "reduced" })]);
  await db.asPrincipal(p, (c) => c.query("UPDATE finance_release SET revoked_at = now(), revoked_by_name = 'Kim Petersen', revoke_reason = 'Demodaten abgeschlossen. Vor eigener Nutzung die Freigabe der eigenen Steuerberatung eintragen.' WHERE revoked_at IS NULL"));

  await db.asPrincipal(p, async (c) => {
    // Fakturavorrat und Entwurf
    const cash = reference(1, "Projekt Kassensystem Filiale"), move = reference(2, "Umzug Serverraum");
    for (const x of [
      service(bakery, "Bondrucker geprüft und eingerichtet", 3, "1.75", "95", { reference: cash }), service(bakery, "Anfahrt Zone 1", 3, "1", "39", { reference: cash, unit: "pauschal", unitCode: "LS" }),
      service(bakery, "Netzwerkkabel verlegt", 2, "12", "4.50", { reference: cash, unit: "m", unitCode: "MTR" }), service(office, "Serverschrank umgezogen", 6, "8", "105", { reference: move }),
      service(office, "Zusatzarbeiten Verkabelung", 5, "3", "105", { reference: move, blockReason: "Freigabe durch Kundin steht aus" }), service(distributor, "Beratung Lagersoftware", 4, "4", "120", { reference: reference(3, "Beratung Lagersoftware") }),
    ]) await addBillable(c, p, x);
    const draftItem = await addBillable(c, p, service(office, "Schulung Dokumentenablage", 8, "3", "110"));
    await createDraft(c, p, { partnerId: office, title: "Schulung Dokumentenablage", billableItemIds: [draftItem.id] });
    // Eingangsrechnungen; die Freigabe erzeugt den Kreditorenposten
    const buy = async (supplierNumber: string, days: number, name: string, net: string, tax: string, gross: string, approve: boolean) => {
      const { id } = await createSupplierInvoice(c, p, { supplierId: hoster, supplierNumber, invoiceDate: ago(days), receivedOn: ago(days - 1), dueOn: addDays(ago(days), 30), netTotal: net, taxTotal: tax, grossTotal: gross, channel: "manual", items: [{ name, quantity: "1", unitPrice: net, netAmount: net, taxRate: "19" }] });
      if (approve) await c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id]);
    };
    await buy("SW-2026-1044", 27, "Hosting und Datensicherung", "310.00", "58.90", "368.90", true);
    await buy("SW-2026-1101", 5, "Hosting und Datensicherung", "310.00", "58.90", "368.90", true);
    await buy("SW-2026-1102", 4, "Zusätzlicher Speicher", "45.00", "8.55", "53.55", false);
    const d = (value: string) => value.split("-").reverse().join("."), de = (value: string) => value.replace(".", ",");
    await importStatement(c, p, account, "demo-umsaetze.csv", Buffer.from([
      "Buchungstag;Valuta;Name;IBAN;Verwendungszweck;Betrag",
      `${d(ago(1))};${d(ago(1))};Baeckerei Lindental GmbH;;Rechnung ${recent.number};${de(recent.gross)}`,
      `${d(ago(2))};${d(ago(2))};Buerobedarf Hansen;;Druckerpapier;-48,90`,
      `${d(ago(4))};${d(ago(4))};Kanzlei Voss & Partner;;Restzahlung ${late.number};500,00`,
    ].join("\r\n"), "utf8"));
  });
}
