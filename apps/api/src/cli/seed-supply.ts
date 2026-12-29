import { randomUUID } from "node:crypto";
import { addDays, lineAmount, localDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { createSupplierInvoice } from "../modules/erp.ts";
import { nextNumber } from "../modules/fields.ts";
import { activateAgreement, callOff, createAgreement } from "../modules/supply/agreements.ts";
import { announce } from "../modules/supply/inbound.ts";
import { createInquiry, sendInquiry, writeQuote } from "../modules/supply/inquiries.ts";
import { createClaim } from "../modules/supply/claims.ts";
import { completeDelivery, withdraw } from "../modules/supply/deliveries.ts";
import { loadProduct, reserveStock } from "../modules/supply/core.ts";
import { createPurchaseOrder, placePurchaseOrder, receive, submitPurchaseOrder } from "../modules/supply/purchasing.ts";
import { postStock } from "../modules/supply/stock.ts";

/** Erfundene Artikel, Bestände und Belege für Einkauf und Lager. */
export async function seedSupply(db: Database, p: Principal, technicianId: string, partnerIds: string[], create: (p: Principal, body: object, url: string) => Promise<string>) {
  const [bakery, office, , , hosting, distributor] = partnerIds as [string, string, string, string, string, string];
  const today = localDay(Date.now(), "Europe/Berlin");
  const warehouse = await db.asPrincipal(p, async (c) => (await c.query("SELECT id FROM stock_location WHERE code = 'HL'")).rows[0].id as string);
  await create(p, { Code: "HL-A1", Name: "Regal A, Fach 1", Kind: "bin", ParentID: warehouse }, "StockLocations");
  await create(p, { Code: "HL-B2", Name: "Regal B, Fach 2", Kind: "bin", ParentID: warehouse }, "StockLocations");
  const van = await create(p, { Code: "FZG-01", Name: "Servicefahrzeug Alex Brandt", Kind: "vehicle", UserID: technicianId }, "StockLocations");
  const products = await db.asPrincipal(p, async (c) => {
    const out: string[] = [];
    for (const [name, tracking, price, cost, maker, code] of [
      ["Notebook ProLine 14", "serial", "1190", "890", "Norvik", "NV-PL14"], ["Access Point AX-300", "serial", "189", "118.50", "Norvik", "NV-AX300"], ["Patchkabel Cat 6a, 2 m", "none", "7.90", "2.35", "Kabelwerk", "KW-6A-2"],
      ["SSD 1 TB, 2,5 Zoll", "none", "129", "78", "Datenfels", "DF-S1T"], ["Wärmeleitpaste 4 g", "batch", "8.50", "3.10", "Datenfels", "DF-WLP4"],
    ]) out.push((await c.query(
      "INSERT INTO product (tenant_id, number, kind, name, unit, stocked, tracking, sales_price, purchase_price, manufacturer, manufacturer_number) VALUES ($1,$2,'goods',$3,'Stück',true,$4,$5,$6,$7,$8) RETURNING id",
      [p.tenantId, await nextNumber(c, "product"), name, tracking, price, cost, maker, code])).rows[0].id);
    return out;
  });
  const [notebook, accessPoint, cable, ssd, paste] = products as [string, string, string, string, string];
  for (const [ProductID, SupplierNumber, Price, PackSize] of [[notebook, "AD-10014", "890", "1"], [accessPoint, "AD-20300", "118.5", "1"], [cable, "AD-55002", "2.35", "10"], [ssd, "AD-31001", "78", "1"], [paste, "AD-60004", "3.1", "5"]])
    await create(p, { ProductID, SupplierID: distributor, SupplierNumber, Price, PackSize, LeadDays: 3, Preferred: true }, "ProductSuppliers");

  await db.asPrincipal(p, async (c) => {
    for (const [product, type] of [[cable, "accessory"], [paste, "consumable"]]) await c.query("UPDATE product SET material_type = $2 WHERE id = $1", [product, type]);
    // Staffelpreise des Lieferanten für Kabel
    for (const [quantity, price] of [["50", "2.05"], ["200", "1.79"]])
      await c.query("INSERT INTO product_supplier_price (tenant_id, offer_id, min_quantity, price) SELECT tenant_id, id, $2, $3 FROM product_supplier WHERE product_id = $1", [cable, quantity, price]);
    for (const [product, minimum, target] of [[cable, "20", "50"], [ssd, "2", "6"], [accessPoint, "2", "4"]]) await c.query("INSERT INTO product_planning (tenant_id, product_id, minimum_stock, target_stock) VALUES ($1,$2,$3,$4)", [p.tenantId, product, minimum, target]);
    const opening = (productId: string, quantity: string, toLocationId: string, more: object = {}) => postStock(c, p, { operationId: randomUUID(), kind: "opening", productId, quantity, toLocationId, reason: "Anfangsbestand", ...more });
    await opening(cable, "8", warehouse);
    await opening(cable, "6", van);
    await opening(ssd, "4", warehouse);
    await opening(accessPoint, "2", van, { serials: ["AX3-70011", "AX3-70012"] });
    await opening(paste, "10", warehouse, { batch: { number: "WLP-2601", expiresOn: addDays(today, 500) } });

    const sale = async (partnerId: string, title: string, product: string, quantity: string, price: string) => {
      const doc = (await c.query("INSERT INTO sales_document (tenant_id, kind, number, partner_id, status, title, document_date, delivery_date, net_total) VALUES ($1,'order',$2,$3,'open',$4,$5,$6,$7) RETURNING id",
        [p.tenantId, await nextNumber(c, "sales_order"), partnerId, title, today, addDays(today, 10), lineAmount(quantity, price)])).rows[0].id as string;
      const item = (await c.query("INSERT INTO sales_item (tenant_id, partner_id, document_id, position, product_id, name, quantity, unit_price, net_amount) SELECT $1,$2,$3,1,id,name,$5,$6,$7 FROM product WHERE id = $4 RETURNING id",
        [p.tenantId, partnerId, doc, product, quantity, price, lineAmount(quantity, price)])).rows[0].id as string;
      return { doc, item };
    };
    // Fünf Notebooks: zwei geliefert, eines reserviert, zwei im Rückstand
    const notebooks = await sale(bakery, "Notebooks für die Verwaltung", notebook, "5", "1190");
    const order = await createPurchaseOrder(c, p, { supplierId: distributor, expectedOn: addDays(today, 3), note: "Bitte Teillieferungen ankündigen.", items: [{ productId: notebook, quantity: "5", salesItemId: notebooks.item }] });
    await submitPurchaseOrder(c, order.id);
    await c.query("UPDATE purchase_order SET status = 'approved', approval_kind = 'self', approved_at = now(), approved_by_name = 'Kim Petersen', approval_note = 'Kundenauftrag liegt vor' WHERE id = $1", [order.id]);
    await placePurchaseOrder(c, p, order.id);
    const line = (await c.query("SELECT id FROM purchase_order_item WHERE order_id = $1", [order.id])).rows[0].id as string;
    await receive(c, p, order.id, { operationId: randomUUID(), supplierNote: "AD-LS-8841", items: [{ orderItemId: line, quantity: "3", serials: ["NVPL-40021", "NVPL-40022", "NVPL-40023"], warrantyUntil: addDays(today, 1095) }] });
    const serial = async (number: string) => (await c.query("SELECT id FROM stock_serial WHERE number = $1", [number])).rows[0].id as string;
    const sent = [await serial("NVPL-40021"), await serial("NVPL-40022")];
    await completeDelivery(c, p, { partnerId: bakery, siteId: null, salesDocumentId: notebooks.doc, deliveredOn: today, shipping: "own", items: [{ salesItemId: notebooks.item, product: await loadProduct(c, notebook), quantity: "2", locationId: warehouse, batchId: null, serialIds: sent }] });

    // Der Lieferant schickt den Rückstand in zwei Paketen; angekündigt ist bisher das erste
    await announce(c, p, order.id, { expectedOn: addDays(today, 3), supplierNote: "AD-LS-8902", carrier: "DHL", trackingNumber: "00340434161094000001", packages: 1, items: [{ orderItemId: line, quantity: "1" }] });

    // Auftrag, für den noch bestellt werden muss, und einer, der lieferbereit ist
    await sale(office, "Access Points für das Obergeschoss", accessPoint, "3", "189");
    const drives = await sale(office, "SSD-Aufrüstung", ssd, "2", "129");
    await reserveStock(c, p, await loadProduct(c, ssd), "2", { salesItemId: drives.item }, office, { type: "order", id: drives.doc, itemId: drives.item });

    // Bestellung vor der Freigabe und ein Eingang in der Prüfung
    const large = await createPurchaseOrder(c, p, { supplierId: distributor, items: [{ productId: accessPoint, quantity: "10" }] });
    await submitPurchaseOrder(c, large.id);
    const small = await createPurchaseOrder(c, p, { supplierId: distributor, items: [{ productId: ssd, quantity: "2" }] });
    await submitPurchaseOrder(c, small.id);
    await placePurchaseOrder(c, p, small.id);
    const drive = (await c.query("SELECT id FROM purchase_order_item WHERE order_id = $1", [small.id])).rows[0].id as string;
    await receive(c, p, small.id, { operationId: randomUUID(), supplierNote: "AD-LS-8850", items: [{ orderItemId: drive, quantity: "2", condition: "damaged", reason: "Verpackung eingedrückt" }] });

    // Die beschädigten Laufwerke sind beim Lieferanten reklamiert, aber noch nicht zurückgeschickt
    await createClaim(c, p, { operationId: randomUUID(), side: "supplier", reason: "damaged_in_transit", description: "Verpackung eingedrückt, Laufwerke mit Kratzern", wish: "replacement", dueOn: addDays(today, 7), items: [{ itemId: drive, quantity: "2" }] });

    // Eine Anfrage bei zwei Lieferanten; beide haben geantwortet
    const inquiry = await createInquiry(c, p, { supplierIds: [distributor, hosting], dueOn: addDays(today, 5), neededOn: addDays(today, 14), items: [{ productId: ssd, quantity: "6" }, { productId: cable, quantity: "50" }] });
    await sendInquiry(c, p, inquiry.id);
    for (const [supplierId, quoteNumber, valid, shippingCost, days, prices] of [[distributor, "AD-ANG-4471", 30, "9.90", 3, ["78", "2.35"]], [hosting, "SH-A-207", 14, "0", 7, ["74.5", "2.6"]]] as [string, string, number, string, number, string[]][]) {
      const lines = (await c.query("SELECT i.id, s.id AS invitation FROM supplier_inquiry_item i JOIN supplier_inquiry_supplier s ON s.inquiry_id = i.inquiry_id AND s.supplier_id = $2 WHERE i.inquiry_id = $1 ORDER BY i.position", [inquiry.id, supplierId])).rows;
      await writeQuote(c, p, inquiry.id, lines[0].invitation, { quoteNumber, validUntil: addDays(today, valid), shippingCost, prices: lines.map((x, k) => ({ itemId: x.id, unitPrice: prices[k]!, availableOn: addDays(today, days) })) });
    }

    // Eine Rahmenvereinbarung mit einem ersten Abruf
    const frame = await createAgreement(c, p, { supplierId: distributor, validFrom: today, validTo: addDays(today, 365), supplierReference: "AD-RV-118", internalNote: "Preise gelten bis zum Laufzeitende.", items: [{ productId: paste, quantity: "60", unitPrice: "2.80" }, { name: "Druckerpapier A4, 500 Blatt", quantity: "200", unit: "Paket", unitPrice: "3.95" }] });
    await activateAgreement(c, p, frame.id);
    const [first, second] = (await c.query("SELECT id FROM purchase_agreement_item WHERE agreement_id = $1 ORDER BY position", [frame.id])).rows.map((r) => r.id as string);
    await callOff(c, p, frame.id, { expectedOn: addDays(today, 7), items: [{ itemId: first!, quantity: "10" }, { itemId: second!, quantity: "40" }] });

    const wifi = (await c.query("SELECT id FROM service_order WHERE title LIKE 'WLAN im Besprechungsraum%'")).rows[0]?.id as string | undefined;
    if (wifi) await withdraw(c, p, wifi, { operationId: randomUUID(), kind: "issue_service", productId: accessPoint, quantity: "1", locationId: van, serials: ["AX3-70011"] });

    const invoice = (supplierId: string, supplierNumber: string, net: string, tax: string, gross: string, item: Parameters<typeof createSupplierInvoice>[2]["items"][number]) => createSupplierInvoice(c, p, {
      supplierId, supplierNumber, invoiceDate: today, receivedOn: today, dueOn: addDays(today, 14), netTotal: net, taxTotal: tax, grossTotal: gross, channel: "manual", items: [item] });
    await invoice(distributor, "AD-RE-20931", "2760.00", "524.40", "3284.40", { name: "Notebook ProLine 14", category: "goods", productId: notebook, orderItemId: line, quantity: "3", unitPrice: "920", netAmount: "2760.00", taxRate: "19" });
    await invoice(hosting, "SH-2026-118", "49.00", "9.31", "58.31", { name: "Serverhosting", category: "service", quantity: "1", unitPrice: "49", netAmount: "49.00", taxRate: "19", serviceFrom: today, serviceTo: addDays(today, 29) });
  });
}
