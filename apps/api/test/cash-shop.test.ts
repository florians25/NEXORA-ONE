import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";
import { startTseDouble } from "./tse-double.ts";

// Ladenalltag: Gutscheine, Kaufzettel, Abholschein, Kundenbestellung mit Anzahlung, Zählprotokoll

/* eslint-disable @typescript-eslint/no-explicit-any */
const C = "/api/v1/cash", today = localDay(Date.now(), "Europe/Berlin");
let sys: TestSystem, tse: Awaited<ReturnType<typeof startTseDouble>>, owner: TestClient, till: TestClient, other: TestClient, mara: TestClient, technician: TestClient, tenant: string;
let bakery: string, cable: string, router: string, rare: string, live: string, training: string, location: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const put = (register: string, kind: string, body: object, id: string = randomUUID()) => till.call("PUT", `${C}/registers/${register}/receipts/${id}/${kind}`, body);
const sale = async (body: object, register = live, id?: string) => { const r = await put(register, "sale", { payment: "cash", ...body }, id); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const cashIn = async () => (await till.get(`${C}/shifts/${(await till.get(`${C}/registers/${live}`)).body.shift.id}`)).body.summary.cash as string;
const available = async (id: string) => Number((await one("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available' AND owner_id IS NULL", id)).n);
const codeOf = async (id: string) => (await one("SELECT code FROM cash_voucher WHERE id = $1", id)).code as string;
const balances = async () => (await sys.owner.query("SELECT a.role, sum(l.debit - l.credit)::text AS n FROM journal_line l JOIN ledger_account a ON a.id = l.account_id WHERE l.tenant_id = $1 AND a.role IN ('voucher', 'cash', 'transit') GROUP BY a.role", [tenant])).rows.reduce((o, r) => ({ ...o, [r.role]: r.n }), {}) as Record<string, string>;
const print = async (path: string) => (await till.get(`${C}/${path}`)).body.lines.map((l: any) => l.text ?? l.barcode?.text ?? (l.cells ?? []).join(" ")).join("\n") as string;
const cableItem = { items: [] as { productId: string; quantity: string }[] };
const receive = (productId: string, quantity: string) => owner.call("POST", "/api/v1/stock/postings", { operationId: randomUUID(), kind: "opening", productId, toLocationId: location, quantity, unitCost: "4.00", reason: "Bestand" });

beforeAll(async () => {
  tse = await startTseDouble();
  sys = await startTestSystem({ config: { tseUrl: tse.url, outboundPrivateHosts: new Set([tse.host]) } });
  [owner, till, other, mara, technician] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  const product = async (number: string, more: Record<string, unknown>) => {
    const row: Record<string, unknown> = { tenant_id: tenant, number, name: `Laden ${number}`, kind: "goods", unit: "Stück", unit_code: "C62", sales_price: "10.00", tax_class: "standard", stocked: true, tracking: "none", ...more }, keys = Object.keys(row);
    return (await one(`INSERT INTO product (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, ...Object.values(row))).id as string;
  };
  [cable, router, rare] = await Promise.all([product("F-KABEL", { gtin: "4006381333931" }), product("F-ROUTER", { tracking: "serial", sales_price: "200.00" }), product("F-SELTEN", { sales_price: "100.00", purchase_price: "60.00" })]) as [string, string, string];
  cableItem.items = [{ productId: cable, quantity: "1" }];
  location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  await receive(cable, "50");
  expect((await owner.call("POST", "/api/v1/stock/postings", { operationId: randomUUID(), kind: "opening", productId: router, toLocationId: location, quantity: "2", unitCost: "90.00", reason: "Bestand", serials: ["FR-1", "FR-2"] })).status).toBeLessThan(300);
  await one("UPDATE finance_settings SET ledger_chart = 'SKR03', ledger_from = $2 WHERE tenant_id = $1", tenant, addDays(today, -400));
  tse.state.environment = "LIVE";
  live = (await owner.call("POST", `${C}/registers`, { code: "K1", name: "Theke" })).body.id;
  training = (await owner.call("POST", `${C}/registers`, { code: "K9", name: "Übung" })).body.id;
  await owner.call("POST", `${C}/registers/${live}/tse`, { key: "schluessel-1", secret: "geheim-1234" });
  expect((await owner.call("POST", `${C}/registers/${live}/live`)).body.mode).toBe("live");
  for (const r of [live, training]) { await till.call("POST", `${C}/registers/${r}/open`); await put(r, "movement", { type: "transit_in", amount: "300" }); }
}, 60_000);
afterAll(async () => { await sys?.stop(); await tse?.stop(); });

describe("Gutscheine", () => {
  let voucher: any, sold: any;
  test("Verkauf: nicht steuerbar, als Verbindlichkeit gebucht, Code nur auf dem Gutschein", async () => {
    const before = await balances();
    sold = await sale({ voucherSales: ["50"], tendered: "100" });
    expect(sold).toMatchObject({ gross: "50.00", change: "50.00", invoiceId: null, voidable: true, returnable: false, lines: [{ businessCase: "MehrzweckgutscheinKauf", taxKey: 5, tax: "0.00" }], vouchers: [{ sold: true, amount: "50.00", balance: "50.00", expiresOn: `${Number(today.slice(0, 4)) + 3}-12-31` }] });
    voucher = sold.vouchers[0];
    const full = await codeOf(voucher.id), after = await balances();
    expect([Number(after.cash) - Number(before.cash ?? 0), Number(after.voucher)]).toEqual([50, -50]);
    expect(tse.state.tx.get(sold.id).body.schema.standard_v1.receipt).toMatchObject({ amounts_per_vat_rate: [{ vat_rate: "NULL", amount: "50.00" }] });
    expect(JSON.stringify([sold, (await till.get(`${C}/vouchers`)).body, (await till.get(`${C}/vouchers/${voucher.id}`)).body])).not.toContain(full);
    expect(await print(`receipts/${sold.id}/print`)).not.toContain(full);
    const paper = await print(`vouchers/${voucher.id}/print`);
    expect(paper).toContain(full);
    expect(paper).toContain("50,00 EUR");
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE changes::text LIKE '%' || $1 || '%'", full)).n).toBe(0);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'cash_voucher' AND entity_id = $1 AND action = 'print'", voucher.id)).n).toBe(1);
    expect((await till.get(`${C}/scan?code=${full.replace(/(.{4})(?=.)/g, "$1%20")}`)).body).toEqual({ type: "voucher", id: voucher.id });
    expect((await till.call("POST", `${C}/vouchers/lookup`, { code: full })).body).toMatchObject({ balance: "50.00", status: "active" });
  });

  test("Einlösen: Steuer entsteht mit der Ware, Rest bar, Restguthaben bleibt; doppelt und falsch geht nicht", async () => {
    const full = await codeOf(voucher.id), cash = Number(await cashIn());
    const first = await sale({ ...cableItem, vouchers: [full] });
    expect(first).toMatchObject({ gross: "0.00", total: "11.90", payments: [], vouchers: [{ sold: false, amount: "-11.90", balance: "38.10" }] });
    expect((await owner.get(`/api/v1/invoices/${first.invoiceId}`)).body.openItem.open).toBe("0.00");
    const big = { items: [{ productId: cable, quantity: "5" }], vouchers: [full] }, look = (await till.call("POST", `${C}/preview`, { ...big, registerId: live })).body;
    expect(look).toMatchObject({ gross: "59.50", due: "21.40", redeemed: [{ balance: "38.10", amount: "38.10", left: "0.00" }] });
    const second = await sale({ ...big, tendered: "30" });
    expect(second).toMatchObject({ gross: "21.40", total: "59.50", change: "8.60" });
    expect(Number(await cashIn())).toBeCloseTo(cash + 21.4, 2);
    expect(await print(`receipts/${second.id}/print`)).toMatch(/Gutschein … \d{4}\n {2}Restguthaben 0,00/);
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, vouchers: [full] }))).toBe("CASH_VOUCHER_EMPTY");
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, vouchers: ["9800000000000000"] }))).toBe("CASH_VOUCHER_UNKNOWN");
    expect(Number((await balances()).voucher)).toBe(0);
    expect(code(await put(live, "void", { receiptId: sold.id, reason: "Irrtum" }))).toBe("CASH_VOUCHER_USED");
    // Storno der Einlösung bringt Ware, Bargeld und Guthaben zurück
    const back = await put(live, "void", { receiptId: second.id, reason: "Falscher Artikel" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.gross).toBe("-21.40");
    expect((await till.get(`${C}/vouchers/${voucher.id}`)).body).toMatchObject({ balance: "38.10", entries: [{ amount: "50.00" }, { amount: "-11.90" }, { amount: "-38.10" }, { amount: "38.10" }] });
    expect(Number((await balances()).voucher)).toBe(-38.1);
  });

  test("Verkauf und Einlösung zusammen, geteilte Zahlung: Geld landet richtig auf Rechnung und Gutschein", async () => {
    const before = await balances(), x = await sale({ ...cableItem, voucherSales: ["20", "10.50"], card: "30" }), after = await balances();
    expect(x).toMatchObject({ gross: "42.40", payments: [{ method: "card", amount: "30.00" }, { method: "cash", amount: "12.40" }] });
    expect([Number(after.voucher) - Number(before.voucher), Number(after.transit) - Number(before.transit ?? 0), Number(after.cash) - Number(before.cash)].map((n) => n.toFixed(2))).toEqual(["-30.50", "30.00", "12.40"]);
    // Ein Gutschein bezahlt keinen Gutschein
    expect(code(await put(live, "sale", { payment: "cash", voucherSales: ["10"], vouchers: [await codeOf(x.vouchers[0].id)] }))).toBe("CASH_VOUCHER_UNUSED");
    const back = await put(live, "void", { receiptId: x.id, reason: "Kunde tritt zurück" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await balances()).toEqual(before);
    expect((await till.get(`${C}/vouchers/${x.vouchers[0].id}`)).body.status).toBe("empty");
  });

  test("Zwei Kassen lösen denselben Gutschein nicht doppelt ein", async () => {
    const v = (await sale({ voucherSales: ["11.90"] })).vouchers[0], full = await codeOf(v.id);
    const both = await Promise.all([1, 2].map(() => put(live, "sale", { payment: "cash", ...cableItem, vouchers: [full] })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
    await expect(sys.owner.query("UPDATE cash_voucher_entry SET amount = 1 WHERE voucher_id = $1", [v.id])).rejects.toMatchObject({ code: expect.any(String) });
  });

  test("Rückgabe als Gutschein statt Geld", async () => {
    const x = await sale({ items: [{ productId: cable, quantity: "2" }] }), cash = await cashIn();
    const r = await put(live, "return", { receiptId: x.id, reason: "Gefällt nicht", payment: "voucher", items: [{ position: 1, quantity: "1" }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ gross: "0.00", payments: [], vouchers: [{ sold: true, amount: "11.90", balance: "11.90" }] });
    expect(await cashIn()).toBe(cash);
    expect((await till.get(`${C}/vouchers/${r.body.vouchers[0].id}`)).body.origin).toBe("refund");
  });

  test("Sperren, Ablauf, Rechnung mit Gutschein und Trennung von Übung und Betrieb", async () => {
    const v = (await sale({ voucherSales: ["25"] })).vouchers[0], full = await codeOf(v.id), view = await till.get(`${C}/vouchers/${v.id}`);
    expect((await till.call("PATCH", `${C}/vouchers/${v.id}`, { blocked: true }, { "if-match": `W/"${view.body.version}"` })).status).toBe(403);
    expect((await owner.call("PATCH", `${C}/vouchers/${v.id}`, { blocked: true })).status).toBe(428);
    const blocked = await owner.call("PATCH", `${C}/vouchers/${v.id}`, { blocked: true, note: "Verloren" }, { "if-match": `W/"${view.body.version}"` });
    expect(blocked.body).toMatchObject({ status: "blocked", note: "Verloren" });
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, vouchers: [full] }))).toBe("CASH_VOUCHER_BLOCKED");
    await owner.call("PATCH", `${C}/vouchers/${v.id}`, { blocked: false }, { "if-match": `W/"${blocked.body.version}"` });
    await sys.owner.query("UPDATE cash_voucher SET expires_on = $2 WHERE id = $1", [v.id, addDays(today, -1)]);
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, vouchers: [full] }))).toBe("CASH_VOUCHER_EXPIRED");
    await sys.owner.query("UPDATE cash_voucher SET expires_on = $2 WHERE id = $1", [v.id, addDays(today, 1)]);
    // Übungsgutschein gilt nicht im Betrieb und umgekehrt
    const practice = (await sale({ voucherSales: ["25"] }, training)).vouchers[0];
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, vouchers: [await codeOf(practice.id)] }))).toBe("CASH_VOUCHER_UNKNOWN");
    expect(code(await put(training, "sale", { payment: "cash", ...cableItem, vouchers: [full] }))).toBe("CASH_VOUCHER_UNKNOWN");
    expect((await sale({ ...cableItem, vouchers: [await codeOf(practice.id)] }, training)).vouchers[0].balance).toBe("13.10");
    const inv = (await one("SELECT i.id, o.open_amount::text AS open FROM invoice i JOIN open_item o ON o.invoice_id = i.id WHERE i.status = 'issued' AND o.side = 'receivable' AND o.open_amount > 30 AND i.tenant_id = $1 LIMIT 1", tenant));
    const paid = await put(live, "invoice", { invoiceId: inv.id, amount: "30", payment: "cash", vouchers: [full] });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body).toMatchObject({ gross: "5.00", total: "30.00" });
    expect((await put(live, "void", { receiptId: paid.body.id, reason: "Falsche Rechnung" })).status).toBe(200);
    expect((await one("SELECT open_amount::text AS open FROM open_item WHERE invoice_id = $1", inv.id)).open).toBe(inv.open);
    expect((await till.get(`${C}/vouchers/${v.id}`)).body.balance).toBe("25.00");
  });
});

describe("Kaufzettel und Abholung", () => {
  let slip: any, receipt: any;
  test("Verkäufer schreibt den Zettel; Kunde, Technik und andere Mandanten erreichen nichts", async () => {
    const body = { items: [{ productId: cable, quantity: "3", discountPercent: "10" }, { productId: router, quantity: "1" }, { name: "Verlegung", gross: "20.00", taxClass: "standard", quantity: "1" }], partnerId: bakery, pickup: true, note: "Lieferwagen" };
    const quote = (await till.call("POST", `${C}/quote`, body.items.length ? { items: body.items, partnerId: bakery } : {})).body, r = await till.call("POST", `${C}/slips`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    slip = r.body;
    expect(slip).toMatchObject({ number: expect.stringMatching(/^(KZ-)?\d+$/), status: "open", customerName: "Bäckerei Lindental GmbH", pickup: true, gross: quote.gross, items: [{ quantity: "3.000", discountPercent: "10.00" }, { serial: true }, { productId: null, unitGross: "20.00" }] });
    const paper = await print(`slips/${slip.id}/print`);
    for (const t of ["KAUFZETTEL", slip.number, "Bitte an der Kasse bezahlen", "Ausgabe im Lager"]) expect(paper).toContain(t);
    expect((await till.get(`${C}/scan?code=${slip.number.toLowerCase()}`)).body).toEqual({ type: "slip", id: slip.id });
    for (const c of [technician, mara]) expect((await c.get(`${C}/slips/${slip.id}`)).status).toBe(403);
    expect((await other.get(`${C}/slips/${slip.id}`)).status).toBe(404);
    expect((await other.get(`${C}/slips`)).body.value).toEqual([]);
    const changed = await till.call("PUT", `${C}/slips/${slip.id}`, { ...body, note: "Anhänger" }, { "if-match": `W/"${slip.version}"` });
    expect(changed.body).toMatchObject({ note: "Anhänger", items: [{}, {}, {}] });
    expect((await till.call("PUT", `${C}/slips/${slip.id}`, body, { "if-match": `W/"${slip.version}"` })).status).toBe(412);
  });

  test("Kasse kassiert den Zettel einmal; der Beleg nennt Verkäufer und Abholschein", async () => {
    const body = { partnerId: bakery, items: [{ productId: cable, quantity: "3", discountPercent: "10" }, { productId: router, quantity: "1", serials: ["FR-1"] }, { name: "Verlegung", gross: "20.00", taxClass: "standard", quantity: "1" }], slipId: slip.id };
    receipt = await sale(body);
    expect(receipt).toMatchObject({ gross: slip.gross, slip: { number: slip.number }, pickup: { status: "open" } });
    expect((await till.get(`${C}/slips/${slip.id}`)).body).toMatchObject({ status: "paid", receiptId: receipt.id });
    expect(code(await put(live, "sale", { payment: "cash", ...body, items: cableItem.items }))).toBe("CASH_SLIP_SETTLED");
    const paper = await print(`receipts/${receipt.id}/print`);
    for (const t of [`Kaufzettel ${slip.number}`, "S/N FR-1", "Ware gegen Abholschein"]) expect(paper).toContain(t);
    const gift = await print(`receipts/${receipt.id}/print?gift=1`);
    expect(gift).toContain("GESCHENKBON");
    expect(gift).not.toMatch(/\d,\d\d|EUR/);
    await expect(sys.owner.query("UPDATE cash_slip SET note = 'x' WHERE id = $1", [slip.id])).rejects.toMatchObject({ code: "NX158" });
  });

  test("Warenausgabe: genau einmal, mit Lagerplatz; ein Storno macht den Schein ungültig", async () => {
    const a = (await till.get(`${C}/pickups/${receipt.pickup.id}`)).body;
    expect(a).toMatchObject({ status: "open", customerName: "Bäckerei Lindental GmbH", items: [{ quantity: "3.000", location: expect.stringMatching(/.+/) }, { serials: ["FR-1"] }, {}] });
    expect((await till.get(`${C}/scan?code=${a.number}`)).body.type).toBe("pickup");
    expect(await print(`pickups/${a.id}/print`)).toContain("ABHOLSCHEIN");
    const out = () => till.call("POST", `${C}/pickups/${a.id}/hand-out`, { collectedBy: "M. Brot" }, { "if-match": `W/"${a.version}"` });
    expect((await out()).body).toMatchObject({ status: "done", collectedBy: "M. Brot" });
    expect((await out()).status).toBe(412);
    const next = await sale({ ...cableItem, pickup: true });
    await put(live, "void", { receiptId: next.id, reason: "Doch nicht" });
    const gone = (await till.get(`${C}/pickups/${next.pickup.id}`)).body;
    expect(gone.status).toBe("cancelled");
    expect(code(await till.call("POST", `${C}/pickups/${gone.id}/hand-out`, { collectedBy: "x" }, { "if-match": `W/"${gone.version}"` }))).toBe("CASH_PICKUP_DONE");
  });

  test("Zettel auch für Ware, die nicht da ist; verwerfen; eine Übung verbraucht ihn nicht", async () => {
    const s = (await till.call("POST", `${C}/slips`, { items: [{ productId: rare, quantity: "1" }], customerName: "Frau Sommer" })).body;
    expect(s.items[0]).toMatchObject({ available: "0", unitGross: "119.00" });
    const x = (await till.call("POST", `${C}/slips`, cableItem)).body;
    await sale({ ...cableItem, slipId: x.id }, training);
    expect((await till.get(`${C}/slips/${x.id}`)).body.status).toBe("open");
    expect((await till.call("POST", `${C}/slips/${s.id}/cancel`, {}, { "if-match": `W/"${s.version}"` })).body.status).toBe("cancelled");
    expect(code(await put(live, "sale", { payment: "cash", ...cableItem, slipId: s.id }))).toBe("CASH_SLIP_SETTLED");
  });

  test("Artikelauskunft ohne Einkaufspreise", async () => {
    const a = (await till.get(`${C}/products/${cable}`)).body;
    expect(a).toMatchObject({ number: "F-KABEL", gtin: "4006381333931", gross: "11.90", locations: [{ quantity: expect.any(String) }], incoming: [] });
    expect(JSON.stringify(a)).not.toMatch(/purchase|cost|margin|internal/i);
    expect((await other.get(`${C}/products/${cable}`)).status).toBe(404);
  });
});

test("Artikel nur für Dienstleistung fehlen an der Kasse; mindestens eine Verwendung ist Pflicht", async () => {
  const O = "/odata/v4/Products", made = (await owner.call("POST", O, { Name: "Servicepauschale intern", Kind: "goods", SalesPrice: "10", ForShop: false })).body;
  expect(made).toMatchObject({ ForShop: false, ForService: true });
  expect((await till.get(`${C}/products?q=Servicepauschale%20intern`)).body.value).toEqual([]);
  expect(code(await put(live, "sale", { payment: "cash", items: [{ productId: made.ID, quantity: "1" }] }))).toBe("PRODUCT_NOT_SHOP");
  expect(code(await owner.call("POST", O, { Name: "Ohne Verwendung", ForShop: false, ForService: false }))).toBe("PRODUCT_USAGE");
  expect((await owner.get(`/odata/v4/ProductList?$filter=ForShop eq false`)).body.value).toMatchObject([{ Name: "Servicepauschale intern", ForService: true }]);
  // Mehrfachänderung: erst für beides, dann nur noch für die Kasse
  const bulk = (version: number, usage: string) => owner.call("POST", "/api/v1/products/bulk", { items: [{ id: made.ID, version }], usage });
  expect((await bulk(1, "both")).status).toBe(200);
  const found = (await till.get(`${C}/products?q=Servicepauschale%20intern`)).body.value;
  expect(found).toMatchObject([{ gross: "11.90" }]);
  expect((await bulk(2, "shop")).status).toBe(200);
  expect((await owner.get(`${O}(${made.ID})`)).body).toMatchObject({ ForShop: true, ForService: false });
});

describe("Kundenbestellung mit Anzahlung", () => {
  let order: any, deposit: any;
  test("Bestellen: Auftrag mit Bestellvorschlag, Bestellschein mit Strichcode", async () => {
    expect(code(await till.call("POST", `${C}/orders`, { items: [{ productId: rare, quantity: "2" }] }))).toBe("REQUIRED");
    const r = await till.call("POST", `${C}/orders`, { partnerId: bakery, items: [{ productId: rare, quantity: "2" }], deliveryDate: addDays(today, 5) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    order = r.body;
    expect(order).toMatchObject({ gross: "238.00", goods: true, ready: false, items: [{ open: "2.000", ready: "0" }] });
    expect((await one("SELECT count(*)::int AS n FROM purchase_request q JOIN sales_item i ON i.id = q.sales_item_id WHERE i.document_id = $1 AND q.status = 'open'", order.id)).n).toBe(1);
    expect(await print(`orders/${order.id}/print`)).toContain(order.number);
    expect((await till.get(`${C}/scan?code=${order.number}`)).body).toEqual({ type: "order", id: order.id });
    expect(code(await put(live, "sale", { payment: "cash", order: { orderId: order.id } }))).toBe("CASH_ORDER_EMPTY");
  });

  test("Anzahlung: sofort versteuert, nie höher als der Auftrag", async () => {
    expect(code(await put(live, "sale", { payment: "cash", deposit: { orderId: order.id, gross: "500" } }))).toBe("CASH_DEPOSIT_HIGH");
    deposit = await sale({ deposit: { orderId: order.id, gross: "100" } });
    expect(deposit).toMatchObject({ gross: "100.00", orderNumber: order.number, returnable: false, lines: [{ businessCase: "Anzahlungseinstellung", taxKey: 1, tax: "15.97" }] });
    expect((await till.get(`${C}/orders/${order.id}`)).body.advances).toMatchObject([{ gross: "100.00", open: "0.00" }]);
    expect(await print(`orders/${order.id}/print`)).toContain("Rest bei Abholung");
  });

  test("Abholung: Ware raus, Anzahlung verrechnet, Rest bezahlt", async () => {
    await receive(rare, "2");
    expect((await till.get(`${C}/orders/${order.id}`)).body).toMatchObject({ items: [{ ready: "2.000" }] });
    const look = (await till.call("POST", `${C}/preview`, { order: { orderId: order.id }, registerId: live })).body;
    expect(look.due).toBe("138.00");
    const r = await sale({ order: { orderId: order.id } });
    expect(r).toMatchObject({ gross: "138.00", orderNumber: order.number, lines: [{ businessCase: "Umsatz", gross: "238.00" }, { businessCase: "Anzahlungsaufloesung", gross: "-100.00", tax: "-15.97" }] });
    expect(await available(rare)).toBe(0);
    expect((await one("SELECT status FROM sales_document WHERE id = $1", order.id)).status).toBe("completed");
    // Die verrechnete Anzahlung lässt sich nicht mehr einzeln stornieren, die Abholung schon
    expect((await put(live, "void", { receiptId: deposit.id, reason: "x" })).status).toBe(409);
    const back = await put(live, "void", { receiptId: r.id, reason: "Defekt" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.gross).toBe("-138.00");
    expect(await available(rare)).toBe(2);
    const money = await put(live, "void", { receiptId: deposit.id, reason: "Kunde tritt zurück" });
    expect(money.status, JSON.stringify(money.body)).toBe(200);
    expect(money.body.gross).toBe("-100.00");
  });

  test("Teilabholung, Anzahlung über den ganzen Betrag und Seriennummern", async () => {
    const o = (await till.call("POST", `${C}/orders`, { partnerId: bakery, items: [{ productId: cable, quantity: "4" }, { productId: router, quantity: "1" }] })).body;
    await sale({ deposit: { orderId: o.id, gross: o.gross }, payment: "card" });
    const [a, b] = o.items;
    expect(code(await put(live, "sale", { payment: "cash", order: { orderId: o.id } }))).toBe("SERIAL_REQUIRED");
    const serial = await sale({ order: { orderId: o.id, items: [{ salesItemId: a.id, quantity: "4" }, { salesItemId: b.id, quantity: "1", serials: ["FR-2"] }] } });
    expect(serial).toMatchObject({ gross: "0.00", payments: [] });
    expect(serial.lines.map((l: any) => l.taxKey)).toEqual([1, 1, 1]);
    const p = (await till.call("POST", `${C}/orders`, { partnerId: bakery, items: [{ productId: cable, quantity: "4" }] })).body, stock = await available(cable);
    const part = await sale({ order: { orderId: p.id, items: [{ salesItemId: p.items[0].id, quantity: "1" }] } });
    expect(part.gross).toBe("11.90");
    const rest = await sale({ order: { orderId: p.id, items: [{ salesItemId: p.items[0].id, quantity: "3" }] } });
    expect(rest.gross).toBe("35.70");
    // Storno der ersten Teilabholung holt nur deren Ware zurück
    await put(live, "void", { receiptId: part.id, reason: "x" });
    expect(await available(cable)).toBe(stock + 1);
  });
});

describe("Ladenpreise und Kaufnachweis", () => {
  test("Aktion gilt an Kasse, Auskunft und Kaufzettel, endet sauber und steht dem Normalpreis gegenüber", async () => {
    const info = async () => (await till.get(`${C}/products/${rare}`)).body, quote = async (more = {}) => (await till.call("POST", `${C}/quote`, { items: [{ productId: rare, quantity: "2" }], ...more })).body.gross;
    expect(await info()).toMatchObject({ gross: "119.00", regular: null, until: null });
    const body = { productId: rare, gross: "99.99", validFrom: today, validTo: addDays(today, 7), note: "Neujahr" };
    expect((await technician.call("POST", `${C}/prices`, body)).status).toBe(403);
    expect(code(await owner.call("POST", `${C}/prices`, { ...body, validFrom: addDays(today, -1) }))).toBe("SHOP_PRICE_PAST");
    const lasting = (await owner.call("POST", `${C}/prices`, { productId: rare, gross: "109.99", validFrom: today })).body, offer = (await owner.call("POST", `${C}/prices`, body)).body;
    // 99,99 EUR lassen sich netto nicht auf den Cent darstellen: gezeigt wird, was die Kasse berechnet
    expect(offer).toMatchObject({ status: "active", regular: "119.00", note: "Neujahr" }); expect(Math.abs(Number(offer.gross) - 99.99)).toBeLessThan(0.011);
    const now = await info(); expect(now).toMatchObject({ gross: offer.gross, until: body.validTo, regular: lasting.gross });
    expect(Math.abs(Number(await quote()) - 199.98)).toBeLessThan(0.011);
    // Ein besserer eigener Preis des Kunden geht vor, ein schlechterer nicht
    const list = await one("INSERT INTO product_price (tenant_id, product_id, partner_id, unit_price) VALUES ($1,$2,$3,50) RETURNING id", tenant, rare, bakery);
    expect(await quote({ partnerId: bakery })).toBe("119.00"); await one("UPDATE product_price SET unit_price = 150 WHERE id = $1", list.id); expect(Number(await quote({ partnerId: bakery }))).toBeLessThan(200);
    await one("DELETE FROM product_price WHERE id = $1", list.id);
    expect((await other.get(`${C}/prices`)).body.value).toEqual([]);
    expect((await owner.call("POST", `${C}/prices/${offer.id}/end`)).status).toBe(428);
    const plan = (await owner.call("POST", `${C}/prices`, { ...body, validFrom: addDays(today, 3) })).body; expect(plan.status).toBe("planned");
    expect((await owner.call("POST", `${C}/prices/${plan.id}/end`, undefined, { "if-match": `W/"${plan.version}"` })).status).toBe(204);
    expect((await owner.call("POST", `${C}/prices/${offer.id}/end`, undefined, { "if-match": `W/"${offer.version}"` })).status).toBe(204);
    expect((await till.get(`${C}/prices?status=active&q=F-SELTEN`)).body.value.map((x: any) => [x.gross, x.validTo])).toEqual([[offer.gross, today], [lasting.gross, null]]);
    await expect(one("UPDATE shop_price SET gross = 1 WHERE id = $1", offer.id)).rejects.toThrow();
  });
  test("findet den Kauf ohne Bon über Seriennummer, Artikel, Kunde und Betrag", async () => {
    await one("UPDATE product SET warranty_months = 24 WHERE id = $1", cable);
    const r = await sale({ items: [{ productId: cable, quantity: "3" }], partnerId: bakery, tendered: "100" }), find = async (q: string) => (await till.get(`${C}/purchases?q=${encodeURIComponent(q)}`)).body.value as any[];
    const [hit] = await find(`${r.total.replace(".", ",")} F-KABEL Lindental`);
    expect(hit).toMatchObject({ receiptId: r.id, number: "F-KABEL", quantity: "3.000", left: "3.000", voided: false }); expect(hit.warrantyUntil.slice(0, 4)).toBe(String(Number(today.slice(0, 4)) + 2));
    const sold = (await one("SELECT number FROM stock_serial WHERE product_id = $1 AND status = 'delivered' LIMIT 1", router))?.number;
    if (sold) expect((await find(sold)).every((x) => x.serials.includes(sold))).toBe(true);
    expect(await find("gibtesnicht F-KABEL")).toEqual([]); expect((await mara.get(`${C}/purchases?q=kabel`)).status).toBe(403);
  });
});

test("Abschluss: Zählprotokoll geht auf, Kassendaten stimmen auch mit Gutscheinen und Anzahlungen", async () => {
  const money = await cashIn(), close = (denominations: object) => till.call("POST", `${C}/registers/${live}/close`, { counted: money, denominations });
  const cents = Math.round(Number(money) * 100);
  expect(code(await close({ 5000: 1 }))).toBe("CASH_COUNT_SUM");
  const z = await close({ 100: Math.floor(cents / 100), 1: cents % 100 });
  expect(z.status, JSON.stringify(z.body)).toBe(200);
  const paper = await print(`shifts/${z.body.id}/print`);
  for (const t of ["Zählprotokoll", "Gutscheine ausgegeben", "Gutscheine eingelöst", "Anzahlungen", "Verrechnete Anzahlungen"]) expect(paper).toContain(t);
  const res = await owner.raw("GET", `${C}/registers/${live}/export?from=${today}&to=${today}`), zip = res.rawPayload, files = new Map<string, string>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) { const m = zip.readUInt16LE(at + 8), size = zip.readUInt32LE(at + 18), n = zip.readUInt16LE(at + 26), start = at + 30 + n + zip.readUInt16LE(at + 28), raw = zip.subarray(start, start + size); files.set(zip.subarray(at + 30, at + 30 + n).toString(), (m ? inflateRawSync(raw) : raw).toString()); at = start + size; }
  const rows = (name: string) => { const [head, ...rest] = files.get(name)!.trimEnd().split("\r\n").map((l) => l.split(";")); return rest.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]!]))); };
  const n = (v: string) => Math.round(Number(v.replaceAll(".", "").replace(",", ".")) * 100), sum = (list: any[], key: string) => list.reduce((s, r) => s + n(r[key]), 0);
  expect(sum(rows("lines_vat.csv"), "POS_BRUTTO")).toBe(sum(rows("transactions.csv"), "UMS_BRUTTO"));
  expect(sum(rows("transactions_vat.csv"), "BON_BRUTTO")).toBe(sum(rows("businesscases.csv"), "Z_UMS_BRUTTO"));
  expect(sum(rows("datapayment.csv"), "BASISWAEH_BETRAG")).toBe(n(rows("cashpointclosing.csv")[0]!.Z_SE_ZAHLUNGEN!));
  expect(rows("lines.csv").filter((l) => l.GV_TYP!.startsWith("Mehrzweck")).every((l) => /^98\d{14}$/.test(l.GUTSCHEIN_NR!))).toBe(true);
  // Jeder Beleg hat eine Zahlungszeile, auch der ganz mit Gutschein bezahlte
  expect(new Set(rows("datapayment.csv").map((r) => r.BON_ID)).size).toBe(rows("transactions.csv").length);
  const report = (await till.get(`${C}/registers/${live}/report?from=${today}&to=${today}`)).body;
  expect(report).toMatchObject({ sellers: [{ sales: 1 }], vouchers: { count: expect.any(Number) } });
  // Das Journal kennt dieselbe Schuld aus Gutscheinen wie die Gutscheine selbst
  expect(Number((await balances()).voucher)).toBe(-Number(report.vouchers.balance));
});
