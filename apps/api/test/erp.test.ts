import { afterAll, beforeAll, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { addBillable, createSupplierInvoice, linkDocuments, type Billable } from "../src/modules/erp.ts";
import { startTestSystem } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let owner: Principal, customer: Principal, partnerId: string;
beforeAll(async () => {
  sys = await startTestSystem();
  const { rows } = await sys.owner.query("SELECT m.tenant_id, m.user_id, m.partner_id, u.email FROM membership m JOIN app_user u ON u.id = m.user_id");
  const of = (email: string) => { const m = rows.find((r) => r.email === email); return { tenantId: m.tenant_id, userId: m.user_id, partnerId: m.partner_id } as unknown as Principal; };
  owner = of("inhaber@nordlicht.example");
  customer = of("mara@lindental.example");
  partnerId = customer.partnerId!;
});
afterAll(() => sys.stop());

const billable = (more: Partial<Billable> = {}): Billable => ({
  partnerId, source: { type: "contract", id: "11111111-1111-4111-8111-111111111111", key: "2026-12" }, name: "Managed Server", serviceFrom: "2026-12-01", serviceTo: "2026-12-31",
  quantity: "3", unit: "Monat", unitCode: "MON", unitPrice: "33.3350", ...more,
});

test("Fakturavorrat: gleichzeitige und wiederholte Übergabe erzeugt genau eine Zeile", async () => {
  const results = await Promise.all(Array.from({ length: 5 }, () => sys.db.asPrincipal(owner, (c) => addBillable(c, owner, billable()))));
  expect(results.filter((r) => r.created)).toHaveLength(1);
  expect(new Set(results.map((r) => r.id)).size).toBe(1);
  const next = await sys.db.asPrincipal(owner, (c) => addBillable(c, owner, billable({ source: { ...billable().source, key: "2027-01" }, blockReason: "Freigabe fehlt" })));
  const { rows } = await sys.owner.query("SELECT net_amount, status FROM billable_item WHERE id = ANY($1) ORDER BY source_key", [[results[0]!.id, next.id]]);
  expect(rows).toEqual([{ net_amount: "100.01", status: "open" }, { net_amount: "100.01", status: "blocked" }]);
});

test("Eingangsrechnung: dieselbe Lieferantennummer nur einmal, auch in anderer Schreibweise", async () => {
  const supplierId = (await sys.owner.query("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier LIMIT 1", [owner.tenantId])).rows[0].id;
  const create = (supplierNumber: string) => sys.db.asPrincipal(owner, (c) => createSupplierInvoice(c, owner, {
    supplierId, supplierNumber, invoiceDate: "2026-12-01", receivedOn: "2026-12-02", netTotal: "80.00", taxTotal: "15.20", grossTotal: "95.20", channel: "manual",
    items: [{ name: "Server", quantity: "1", unitPrice: "80", netAmount: "80.00", taxRate: "19" }],
  }));
  expect((await create("R 2026-77")).number).toMatch(/^34\d{5}$/);
  await expect(create("r2026-77")).rejects.toThrow();
  await expect(sys.db.asPrincipal(owner, (c) => createSupplierInvoice(c, owner, {
    supplierId: partnerId, supplierNumber: "X", invoiceDate: "2026-12-01", receivedOn: "2026-12-02", netTotal: "0", taxTotal: "0", grossTotal: "0", channel: "manual", items: [],
  }))).rejects.toThrow("REFERENCE_INVALID");
});

test("Belegfluss ist wiederholbar; Kunden sehen das Fundament nicht", async () => {
  const [a, b] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  await sys.db.asPrincipal(owner, async (c) => {
    for (let i = 0; i < 2; i++) await linkDocuments(c, owner, { type: "quote", id: a }, { type: "order", id: b }, "2");
    expect((await c.query("SELECT 1 FROM document_flow WHERE from_id = $1", [a])).rowCount).toBe(1);
  });
  await sys.db.asPrincipal(customer, async (c) => {
    for (const t of ["product", "sales_document", "sales_item", "billable_item", "document_flow", "supplier_invoice", "supplier_invoice_item", "cost_center"])
      expect((await c.query(`SELECT 1 FROM ${t}`)).rowCount).toBe(0);
  });
});
