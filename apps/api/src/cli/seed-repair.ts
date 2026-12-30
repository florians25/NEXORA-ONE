import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { nextNumber } from "../modules/fields.ts";
import { changeStatus, lockRepair } from "../modules/repair/core.ts";
import { decideEstimate, sendEstimate } from "../modules/repair/estimates.ts";
import { handOver } from "../modules/repair/handover.ts";
import { createRepair, receiveRepair } from "../modules/repair/orders.ts";
import { issuePart, planPart } from "../modules/repair/parts.ts";
import { postStock } from "../modules/supply/stock.ts";

/** Erfundene Reparaturen, Ersatzteile und Wartungen für den Demo-Mandanten. */
export async function seedRepair(db: Database, p: Principal, technicianId: string, partnerIds: string[], create: (p: Principal, body: object, url: string) => Promise<string>) {
  const [bakery, office] = partnerIds as [string, string];
  const supplier = partnerIds[5]!;
  const today = localDay(Date.now(), "Europe/Berlin");
  const notebook = await create(p, { PartnerID: office, Name: "Notebook Empfang", Type: "workstation", Manufacturer: "Norvik", Model: "ProLine 14", SerialNumber: "NVPL-31877" }, "ConfigurationItems");
  const printer = await create(p, { PartnerID: office, Name: "Etagendrucker 1. OG", Type: "printer", Manufacturer: "Papyra", Model: "MX 450", SerialNumber: "PX-450-0912" }, "ConfigurationItems");

  await db.asPrincipal(p, async (c) => {
    await c.query("UPDATE repair_settings SET diagnosis_fee = 39, labor_rate = 92, labor_cost_rate = 46");
    const warehouse = (await c.query("SELECT id FROM stock_location WHERE code = 'HL'")).rows[0].id as string;
    const part = async (name: string, price: string, cost: string, code: string, category: string, models: [string, string][], stock: string, more: { deposit?: string; back?: boolean } = {}) => {
      const productId = (await c.query("INSERT INTO product (tenant_id, number, kind, material_type, name, unit, stocked, sales_price, purchase_price, manufacturer, manufacturer_number) VALUES ($1,$2,'goods','spare',$3,'Stück',true,$4,$5,$6,$7) RETURNING id",
        [p.tenantId, await nextNumber(c, "product"), name, price, cost, models[0]![0], code])).rows[0].id as string;
      const id = (await c.query("INSERT INTO spare_part (tenant_id, product_id, category, deposit_amount, return_required) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, productId, category, more.deposit ?? null, more.back ?? false])).rows[0].id as string;
      for (const [manufacturer, model] of models) await c.query("INSERT INTO spare_part_model (tenant_id, spare_part_id, manufacturer, model) VALUES ($1,$2,$3,$4)", [p.tenantId, id, manufacturer, model]);
      if (stock !== "0") await postStock(c, p, { operationId: randomUUID(), kind: "opening", productId, quantity: stock, toLocationId: warehouse, reason: "Anfangsbestand" });
      return { id, productId };
    };
    const display = await part("Display-Einheit 14 Zoll", "219", "128", "NV-D14", "Anzeige", [["Norvik", "ProLine 14"], ["Norvik", "ProLine 14 G2"]], "2");
    const displayMatt = await part("Display-Einheit 14 Zoll, matt", "239", "141", "NV-D14M", "Anzeige", [["Norvik", "ProLine 14 G2"]], "0");
    await c.query("INSERT INTO spare_part_alternative (tenant_id, spare_part_id, alternative_id, note) VALUES ($1,$2,$3,'baugleich, matte Oberfläche')", [p.tenantId, display.id, displayMatt.id]);
    const fuser = await part("Fixiereinheit MX 450", "164", "97.50", "PX-F450", "Druckwerk", [["Papyra", "MX 450"]], "0", { deposit: "25", back: true });
    const mainboard = await part("Hauptplatine Kassenterminal K3", "289", "176", "KT-MB3", "Elektronik", [["Kassentec", "K3"]], "1");

    const service = async (kind: string, name: string, unit: string, unitCode: string, price: string, cost: string) => (await c.query("INSERT INTO product (tenant_id, number, kind, name, unit, unit_code, sales_price, purchase_price) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [p.tenantId, await nextNumber(c, "product"), kind, name, unit, unitCode, price, cost])).rows[0].id as string;
    const labor = await service("service", "Werkstattarbeit", "Stunde", "HUR", "92", "46"), diagnosis = await service("flat", "Diagnosepauschale Werkstatt", "pauschal", "LS", "39", "23");
    await c.query("UPDATE repair_settings SET labor_product_id = $1, diagnosis_product_id = $2", [labor, diagnosis]);

    const fault = async (code: string) => (await c.query("SELECT id FROM repair_fault_code WHERE code = $1", [code])).rows[0].id as string;
    const intake = { symptom: "", condition: "Leichte Gebrauchsspuren", accessories: "Netzteil", backupDuty: "customer", accessDuty: "customer_present", assigneeId: technicianId };
    const to = async (id: string, status: "diagnosis" | "in_repair" | "quality" | "ready" | "external") => changeStatus(c, p, await lockRepair(c, id, null), { status });
    const work = (id: string, minutes: number, kind: string, description: string, partnerId: string) =>
      c.query("INSERT INTO repair_labor (tenant_id, partner_id, order_id, user_id, kind, description, work_on, minutes, hourly_rate, cost_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,92,46)", [p.tenantId, partnerId, id, technicianId, kind, description, today, minutes]);
    const check = (id: string, phase: string, title: string, result = "open") =>
      c.query("INSERT INTO repair_check (tenant_id, order_id, phase, title, result, done_at, done_by_name) VALUES ($1,$2,$3,$4,$5,CASE WHEN $5 = 'open' THEN NULL ELSE now() END,CASE WHEN $5 = 'open' THEN '' ELSE 'Alex Brandt' END)", [p.tenantId, id, phase, title, result]);

    // Fertig und abgeholt: Display getauscht, vom Kunden freigegeben
    const done = await createRepair(c, p, { ...intake, partnerId: office, ciId: notebook, deviceName: "Notebook Empfang", symptom: "Display flackert und bleibt nach dem Aufklappen dunkel.", faultCodeId: await fault("DISPLAY"), promisedOn: today });
    await receiveRepair(c, p, done.id);
    await to(done.id, "diagnosis");
    await c.query("UPDATE repair_order SET diagnosis = 'Displaykabel gebrochen, Panel mit Druckstelle.' WHERE id = $1", [done.id]);
    await work(done.id, 30, "diagnosis", "Fehlersuche", office);
    await check(done.id, "diagnosis", "Fehler nachgestellt", "passed");
    const panel = await planPart(c, p, await lockRepair(c, done.id, null), { productId: display.productId, quantity: "1" });
    const offer = await sendEstimate(c, p, await lockRepair(c, done.id, null), { items: [{ productId: labor, description: "Display-Einheit tauschen und prüfen", quantity: "1.5", unitPrice: "92" }, { productId: display.productId, quantity: "1", unitPrice: "219" }] });
    const sha = (await c.query("SELECT sha256 FROM repair_paper WHERE kind = 'estimate' AND document_id = $1", [offer.id])).rows[0].sha256;
    await decideEstimate(c, p, offer.id, { decision: "accept", name: "Helena Voss", sha256: sha, channel: "phone" });
    const line = (await c.query("SELECT id, version, order_id, product_id, name, quantity::text, reserved::text, issued::text, requested::text FROM repair_part_state WHERE id = $1", [panel.id])).rows[0];
    await issuePart(c, p, await lockRepair(c, done.id, null), line, { operationId: randomUUID(), quantity: "1", locationId: warehouse });
    await to(done.id, "in_repair");
    await work(done.id, 45, "repair", "Display-Einheit getauscht", office);
    await c.query("INSERT INTO repair_old_part (tenant_id, order_id, part_id, name, condition, disposition) VALUES ($1,$2,$3,'Defekte Display-Einheit','Kabel gebrochen','dispose')", [p.tenantId, done.id, panel.id]);
    await c.query("UPDATE repair_order SET work_summary = 'Display-Einheit samt Kabel getauscht, Helligkeit und Scharniere geprüft.' WHERE id = $1", [done.id]);
    await to(done.id, "quality");
    await check(done.id, "quality", "Anzeige, Helligkeit und Scharniere geprüft", "passed");
    await to(done.id, "ready");
    await handOver(c, p, await lockRepair(c, done.id, null), { way: "pickup", name: "Helena Voss", handedOverAt: new Date().toISOString(), note: "Unterschrift auf Papier abgelegt" });

    // Wartet auf die Freigabe im Kundenportal
    const waiting = await createRepair(c, p, { ...intake, partnerId: bakery, deviceName: "Kassenterminal K3", manufacturer: "Kassentec", model: "K3", serialNumber: "KT3-88120", symptom: "Terminal startet nur nach mehreren Versuchen.", accessories: "Netzteil, Kartenleser", priority: 2, promisedOn: addDays(today, 4), faultCodeId: await fault("STROM"), storagePlace: "Regal W1", customerOrderNo: "BL-2026-118", customerUser: "Filiale Mitte, Kasse 2", customerCostCenter: "4100" });
    await receiveRepair(c, p, waiting.id);
    await to(waiting.id, "diagnosis");
    await c.query("UPDATE repair_order SET diagnosis = 'Spannungswandler auf der Hauptplatine instabil, Austausch der Platine nötig.' WHERE id = $1", [waiting.id]);
    await work(waiting.id, 40, "diagnosis", "Spannungen gemessen", bakery);
    await planPart(c, p, await lockRepair(c, waiting.id, null), { productId: mainboard.productId, quantity: "1" });
    await sendEstimate(c, p, await lockRepair(c, waiting.id, null), { note: "Die Einstellungen des Terminals bleiben erhalten.", items: [{ productId: labor, description: "Hauptplatine tauschen, Einstellungen übernehmen", quantity: "2", unitPrice: "92" }, { productId: mainboard.productId, quantity: "1", unitPrice: "289" }] });

    // In Arbeit, das Teil fehlt noch
    const fusing = await createRepair(c, p, { ...intake, partnerId: office, ciId: printer, deviceName: "Etagendrucker 1. OG", symptom: "Toner verwischt, das Papier kommt kalt heraus.", accessories: "keines", backupDuty: "not_needed", accessDuty: "not_needed", budgetLimit: "400", promisedOn: addDays(today, 7), faultCodeId: await fault("THERMIK") });
    await receiveRepair(c, p, fusing.id);
    await to(fusing.id, "diagnosis");
    await c.query("UPDATE repair_order SET diagnosis = 'Fixiereinheit heizt nicht.' WHERE id = $1", [fusing.id]);
    await planPart(c, p, await lockRepair(c, fusing.id, null), { productId: fuser.productId, quantity: "1" });
    await changeStatus(c, p, await lockRepair(c, fusing.id, null), { status: "parts" });

    // Garantie beim Hersteller und eine frische Annahme
    const warranty = await createRepair(c, p, { ...intake, partnerId: bakery, deviceName: "Belegscanner DS-20", manufacturer: "Scanfix", model: "DS-20", serialNumber: "SF20-55102", symptom: "Scanner zieht kein Papier ein.", billing: "warranty", backupDuty: "not_needed", accessDuty: "not_needed", promisedOn: addDays(today, 10), faultCodeId: await fault("MECHANIK") });
    await receiveRepair(c, p, warranty.id);
    await to(warranty.id, "diagnosis");
    await c.query("UPDATE repair_order SET diagnosis = 'Einzugsrolle dreht nicht, Garantiefall.' WHERE id = $1", [warranty.id]);
    await c.query("INSERT INTO repair_rma (tenant_id, order_id, supplier_id, rma_number, item_name, serial_number, reason, status, carrier, tracking_number, shipped_on, expected_on, claim, wish, article_number, purchase_reference, purchased_on, warranty_until, fault_pattern, tests, accessories, condition, data_state) VALUES ($1,$2,$3,'RMA-77412','Belegscanner DS-20','SF20-55102','Einzugsrolle dreht nicht, Papier wird nicht eingezogen','shipped','Paketdienst','PD-0099123',$4,$5,'guarantee','replace','DS20-EU','Rechnung 2026-0418',$6,$7,'permanent','Rolle gereinigt, anderes Papier und zweites Netzteil geprüft','Netzteil','Leichte Gebrauchsspuren','none')", [p.tenantId, warranty.id, supplier, today, addDays(today, 8), addDays(today, -200), addDays(today, 530)]);
    await to(warranty.id, "external");
    await receiveRepair(c, p, (await createRepair(c, p, { ...intake, partnerId: bakery, deviceName: "Tablet Backstube", manufacturer: "Norvik", model: "Tab 10", serialNumber: "NT10-20931", symptom: "Glas gesprungen, Bedienung am Rand nicht möglich.", condition: "Glas gesprungen, Gehäuse mit Mehlstaub", accessories: "Schutzhülle" })).id);

    await c.query("INSERT INTO asset_meter_reading (tenant_id, partner_id, ci_id, unit, value) VALUES ($1,$2,$3,'Seiten',48210)", [p.tenantId, office, printer]);
  });
  await create(p, { PartnerID: office, CiID: printer, Title: "Druckerwartung nach Laufleistung", Description: "Walzen reinigen, Verschleißteile prüfen.", Trigger: "meter", MeterUnit: "Seiten", MeterInterval: "25000", IntervalUnit: "month", IntervalCount: 1, FirstDue: today, PlannedMinutes: 60, Automatic: true }, "MaintenancePlans");
  const plan = await create(p, { PartnerID: office, CiID: notebook, Title: "Halbjährliche Reinigung der Notebooks", Description: "Lüfter reinigen, Akku prüfen, Updates einspielen.", IntervalUnit: "month", IntervalCount: 6, FirstDue: addDays(today, 40), LeadDays: 14, PlannedMinutes: 45, Automatic: true }, "MaintenancePlans");
  await db.asPrincipal(p, async (c) => {
    const paste = (await c.query("SELECT id FROM product WHERE name = 'Wärmeleitpaste 4 g'")).rows[0]?.id;
    if (paste) await c.query("INSERT INTO maintenance_plan_part (tenant_id, plan_id, product_id, quantity) VALUES ($1,$2,$3,1)", [p.tenantId, plan, paste]);
  });
}
