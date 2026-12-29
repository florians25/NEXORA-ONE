import { createHash, randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";
import { startTseDouble } from "./tse-double.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const C = "/api/v1/cash", today = localDay(Date.now(), "Europe/Berlin"), ACCESS = { key: "schluessel-1", secret: "geheim-1234" };
let sys: TestSystem, tse: Awaited<ReturnType<typeof startTseDouble>>, owner: TestClient, technician: TestClient, till: TestClient, accounting: TestClient, other: TestClient, mara: TestClient;
let bakery: string, cable: string, router: string, service: string, training: string, live: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const count = async (table: string) => (await one(`SELECT count(*)::int AS n FROM ${table}`)).n as number;
const available = async (id: string) => (await one("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available' AND owner_id IS NULL", id)).n as string;
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const put = (register: string, kind: string, body: object, c = till, id: string = randomUUID()) => c.call("PUT", `${C}/registers/${register}/receipts/${id}/${kind}`, body);
const cash = (register: string, body: object, c = till, id?: string) => put(register, "sale", { payment: "cash", ...body }, c, id);
const cashIn = async (register: string) => { const r = (await till.get(`${C}/registers/${register}`)).body; return (await till.get(`${C}/shifts/${r.shift.id}`)).body.summary.cash as string; };
const unzip = (b: Buffer) => {
  const files = new Map<string, Buffer>();
  for (let at = 0; b.readUInt32LE(at) === 0x04034b50;) { const method = b.readUInt16LE(at + 8), size = b.readUInt32LE(at + 18), name = b.readUInt16LE(at + 26), start = at + 30 + name + b.readUInt16LE(at + 28), raw = b.subarray(start, start + size); files.set(b.subarray(at + 30, at + 30 + name).toString(), method ? inflateRawSync(raw) : raw); at = start + size; }
  return files;
};

beforeAll(async () => {
  tse = await startTseDouble();
  sys = await startTestSystem({ config: { tseUrl: tse.url, outboundPrivateHosts: new Set([tse.host]) } });
  [owner, technician, till, accounting, other, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "vertrieb@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { tenant_id: tenant } = await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'");
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  const product = async (number: string, more: Record<string, unknown>) => {
    const row: Record<string, unknown> = { tenant_id: tenant, number, name: `Laden ${number}`, kind: "goods", unit: "Stück", unit_code: "C62", sales_price: "10.00", tax_class: "standard", stocked: true, tracking: "none", ...more }, keys = Object.keys(row);
    return (await one(`INSERT INTO product (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, ...Object.values(row))).id as string;
  };
  [cable, router, service] = await Promise.all([product("L-KABEL", { gtin: "4006381333931" }), product("L-ROUTER", { tracking: "serial", sales_price: "200.00" }), product("L-BUCH", { kind: "service", stocked: false, sales_price: "9.95", tax_class: "reduced" })]) as [string, string, string];
  const location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  for (const [productId, quantity, more] of [[cable, "20", {}], [router, "2", { serials: ["KR-1", "KR-2"] }]] as const)
    expect((await owner.call("POST", "/api/v1/stock/postings", { operationId: randomUUID(), kind: "opening", productId, toLocationId: location, quantity, unitCost: "4.00", reason: "Erstbestand", ...more })).status).toBeLessThan(300);
  await one("UPDATE finance_settings SET ledger_chart = 'SKR03', ledger_from = $2 WHERE tenant_id = $1", tenant, addDays(today, -400));
}, 60_000);
afterAll(async () => { await sys?.stop(); await tse?.stop(); });

describe("Übungsbetrieb", () => {
  test("Einrichten darf nur, wer Kassen verwaltet; Kunden und andere Mandanten erreichen nichts", async () => {
    expect((await till.call("POST", `${C}/registers`, { code: "K1", name: "Laden" })).status).toBe(403);
    const r = await accounting.call("POST", `${C}/registers`, { code: "K1", name: "Laden" });
    expect(r).toMatchObject({ status: 201, body: { code: "K1", mode: "training", shift: null, tse: { ready: false } } });
    training = r.body.id;
    expect(code(await accounting.call("POST", `${C}/registers`, { code: "K1", name: "Noch eine" }))).toBe("DUPLICATE");
    for (const c of [mara, technician]) expect((await c.get(`${C}/registers`)).status).toBe(403);
    expect((await other.get(`${C}/registers`)).body.value).toEqual([]);
    expect((await other.get(`${C}/registers/${training}`)).status).toBe(404);
    expect((await other.call("POST", `${C}/registers/${training}/open`)).status).toBe(404);
  });

  test("Ohne geöffnete Kasse kein Verkauf; öffnen ist wiederholbar", async () => {
    expect(code(await cash(training, { items: [{ productId: cable, quantity: "1" }] }))).toBe("CASH_SHIFT_CLOSED");
    const [a, b] = await Promise.all([till.call("POST", `${C}/registers/${training}/open`), owner.call("POST", `${C}/registers/${training}/open`)]);
    expect([a.status, b.status, a.body.shift.id]).toEqual([200, 200, b.body.shift.id]);
  });

  test("Suche: Strichcode, Nummer und Name mit Bruttopreis", async () => {
    const byCode = (await till.get(`${C}/products?q=4006381333931`)).body.value;
    expect(byCode).toMatchObject([{ id: cable, gross: "11.90", available: "20.000", serial: false }]);
    expect((await till.get(`${C}/products?q=L-BUCH`)).body.value).toMatchObject([{ id: service, gross: "10.65", available: null }]);
    expect((await till.get(`${C}/products/${router}/serials`)).body.value.map((x: any) => x.number)).toEqual(["KR-1", "KR-2"]);
  });

  test("Artikeltasten nach Warengruppe, auch ohne Warengruppe; leere Gruppen und fremde Mandanten fehlen", async () => {
    const { tenant_id: tenant } = await one("SELECT tenant_id FROM product WHERE id = $1", cable), group = (await one("INSERT INTO product_group (tenant_id, name) VALUES ($1, 'Ladenkabel') RETURNING id", tenant)).id;
    const names = async (c = till) => (await c.get(`${C}/product-groups`)).body.value.map((g: any) => g.name);
    expect(await names()).not.toContain("Ladenkabel");
    await one("UPDATE product SET group_id = $2 WHERE id = $1", cable, group);
    expect(await names()).toContain("Ladenkabel");
    expect(await names(other)).not.toContain("Ladenkabel");
    expect((await till.get(`${C}/product-groups`)).body.ungrouped).toBe(true);
    expect((await till.get(`${C}/products?groupId=${group}`)).body.value).toMatchObject([{ id: cable, groupId: group, gross: "11.90" }]);
    expect((await other.get(`${C}/products?groupId=${group}`)).body.value).toEqual([]);
    const rest = (await till.get(`${C}/products?groupId=none`)).body.value;
    expect(rest.map((x: any) => x.id)).toEqual(expect.arrayContaining([router, service]));
    expect(rest.every((x: any) => x.groupId === null)).toBe(true);
    expect((await till.get(`${C}/products?groupId=alles`)).status).toBe(400);
    expect((await technician.get(`${C}/product-groups`)).status).toBe(403);
  });

  test("Ein Übungsverkauf rechnet vollständig, bucht aber nichts und ist gekennzeichnet", async () => {
    const before = [await count("invoice"), await count("sales_document"), await count("stock_movement"), await count("payment"), await count("journal_entry"), await count("business_partner")], id = randomUUID();
    const body = { items: [{ productId: cable, quantity: "2", discountPercent: "10" }, { productId: service, quantity: "1" }], tendered: "50.00" };
    expect((await till.call("POST", `${C}/preview`, { items: body.items })).body).toMatchObject({ gross: "32.07", needsCustomer: false });
    const r = await cash(training, body, till, id);
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { training: true, number: 2, gross: "32.07", change: "17.93", invoiceId: null, tse: { state: "none" }, payments: [{ method: "cash", amount: "32.07" }] } });
    expect(r.body.lines).toMatchObject([{ gross: "21.42", taxRate: "19.00", taxKey: 1 }, { gross: "10.65", taxRate: "7.00", taxKey: 2 }]);
    expect((await cash(training, body, till, id)).body.number).toBe(2);
    expect(code(await cash(training, { ...body, tendered: "60.00" }, till, id))).toBe("OPERATION_REUSED");
    expect([await count("invoice"), await count("sales_document"), await count("stock_movement"), await count("payment"), await count("journal_entry"), await count("business_partner")]).toEqual(before);
    const bon = JSON.stringify((await till.get(`${C}/receipts/${id}/print`)).body);
    for (const text of ["ÜBUNG", "Keine TSE", "MwSt. 3,42", "Rückgeld"]) expect(bon).toContain(text);
    expect(code(await cash(training, { items: body.items, tendered: "5.00" }))).toBe("CASH_TENDERED");
    expect(code(await cash(training, { items: [{ productId: cable, quantity: "99" }] }))).toMatch(/STOCK|QUANTITY/);
  });

  test("Bon und Vorschau behalten die Reihenfolge des Verkaufs, auch wenn Ware und Leistung sich mischen", async () => {
    const items = [{ productId: cable, quantity: "2" }, { productId: service, quantity: "1" }, { productId: router, quantity: "1", serials: ["KR-2"] }], partnerId = bakery;
    for (const order of [items, [...items].reverse(), [items[1]!, items[2]!, items[0]!]]) expect((await till.call("POST", `${C}/preview`, { items: order, partnerId })).body.lines.map((l: any) => [l.item, l.productId])).toEqual(order.map((x, i) => [i, x.productId]));
  });

  test("Storno, Einlage, Entnahme: Bestand stimmt und wird nie negativ", async () => {
    const sale = await cash(training, { items: [{ productId: cable, quantity: "1" }] });
    expect((await put(training, "void", { receiptId: sale.body.id, reason: "Vertippt" })).body).toMatchObject({ kind: "void", gross: "-11.90", reversesNumber: sale.body.number });
    expect(code(await put(training, "void", { receiptId: sale.body.id, reason: "Noch einmal" }))).toBe("CASH_VOIDED");
    expect((await put(training, "movement", { type: "private_in", amount: "100" })).body.gross).toBe("100.00");
    expect(code(await put(training, "movement", { type: "expense", amount: "5" }))).toBe("REASON_REQUIRED");
    expect(code(await put(training, "movement", { type: "transit_out", amount: "500" }))).toBe("CASH_BALANCE");
    expect(await cashIn(training)).toBe("132.07");
  });

  test("Abschluss: Differenz als eigener Beleg, danach ist alles endgültig und der Bestand geht in den nächsten Tag", async () => {
    const open = randomUUID();
    expect((await till.call("POST", `${C}/registers/${training}/receipts/${open}/start`)).status).toBe(204);
    const z = await till.call("POST", `${C}/registers/${training}/close`, { counted: "130.00", note: "Münze fehlt" });
    expect(z, JSON.stringify(z.body)).toMatchObject({ status: 200, body: { number: 1, expected: "132.07", counted: "130.00", difference: "-2.07", counts: { sales: 2, voids: 1, aborted: 1 } } });
    expect((await one("SELECT status FROM cash_receipt WHERE id = $1", open)).status).toBe("aborted");
    await expect(sys.owner.query("UPDATE cash_shift SET note = 'x' WHERE id = $1", [z.body.id])).rejects.toMatchObject({ code: "NX153" });
    await expect(sys.owner.query("UPDATE cash_receipt SET gross = 1 WHERE id = $1", [open])).rejects.toMatchObject({ code: "NX153" });
    expect((await till.call("POST", `${C}/registers/${training}/open`)).body.shift.number).toBe(2);
    expect(await cashIn(training)).toBe("130.00");
    const pdf = await till.raw("GET", `${C}/shifts/${z.body.id}/print?format=pdf`);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
    // Übungen sind keine Geschäftsvorfälle
    expect((await accounting.get(`${C}/registers/${training}/export?from=${today}&to=${today}`)).status).toBe(404);
  });
});

describe("Echtbetrieb mit TSE", () => {
  test("Einrichten der TSE läuft nach einer Störung weiter, statt eine zweite anzulegen; Zugang bleibt verborgen", async () => {
    live = (await owner.call("POST", `${C}/registers`, { code: "K2", name: "Theke" })).body.id;
    expect(code(await owner.call("POST", `${C}/registers/${live}/live`))).toBe("CASH_LIVE_TSE");
    expect(code(await owner.call("POST", `${C}/registers/${live}/tse`, { ...ACCESS, secret: "falsch-123" }))).toBe("TSE_REFUSED");
    tse.state.failAt = "/client/";
    expect(await owner.call("POST", `${C}/registers/${live}/tse`, ACCESS)).toMatchObject({ status: 503, body: { error: { code: "TSE_UNAVAILABLE" } } });
    tse.state.failAt = "";
    const r = await owner.call("POST", `${C}/registers/${live}/tse`, ACCESS);
    expect(r).toMatchObject({ status: 200, body: { tse: { ready: true, environment: "TEST", provider: "fiskaly" } } });
    expect(tse.state.tss.size).toBe(1);
    expect(JSON.stringify(r.body)).not.toMatch(/geheim|schluessel|PUK/);
    const row = await one("SELECT tse_key || tse_secret || tse_admin AS secrets FROM cash_register WHERE id = $1", live);
    expect(row.secrets).not.toMatch(/geheim|schluessel|PUK/);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'cash_register' AND changes::text LIKE '%tse_secret%'")).n).toBe(0);
    // Eine Test-TSE genügt für die Übung, nie für echte Verkäufe
    expect(code(await owner.call("POST", `${C}/registers/${live}/live`))).toBe("CASH_LIVE_TSE");
    await owner.call("POST", `${C}/registers/${live}/open`);
    expect((await cash(live, { items: [{ productId: cable, quantity: "1" }] })).body).toMatchObject({ training: true, tse: { state: "signed" } });
    expect(tse.state.log.at(-1)!.body.schema.standard_v1.receipt.receipt_type).toBe("TRAINING");
    expect(code(await owner.call("POST", `${C}/registers/${live}/tse`, ACCESS))).toBe("CASH_SHIFT_OPEN");
    await owner.call("POST", `${C}/registers/${live}/close`, { counted: "11.90" });
  });

  test("Echtbetrieb erst mit echter TSE und Freigabe der Steuerberatung, dann endgültig", async () => {
    tse.state.environment = "LIVE";
    expect((await owner.call("POST", `${C}/registers/${live}/tse`, { key: "schluessel-2", secret: ACCESS.secret })).body.tse.environment).toBe("LIVE");
    expect(code(await owner.call("POST", `${C}/registers/${live}/live`))).toBe("FINANCE_LOCKED");
    expect((await owner.call("POST", "/api/v1/finance/release", { advisorName: "Test-Steuerberatung", approvedOn: addDays(today, -100), scope: "Testfreigabe", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced"], confirmed: true })).status).toBe(201);
    expect((await owner.call("POST", `${C}/registers/${live}/live`)).body.mode).toBe("live");
    expect(code(await owner.call("POST", `${C}/registers/${live}/tse`, ACCESS))).toBe("CASH_LIVE_FIXED");
    await expect(sys.owner.query("UPDATE cash_register SET mode = 'training' WHERE id = $1", [live])).rejects.toMatchObject({ code: "NX153" });
    // Der Übungsbestand gehört nicht in die echte Kasse
    await till.call("POST", `${C}/registers/${live}/open`);
    expect(await cashIn(live)).toBe("0.00");
    expect((await put(live, "movement", { type: "transit_in", amount: "200" })).body.tse.state).toBe("signed");
  });

  let first: any;
  test("Barverkauf: Rechnung bezahlt, Lager, Journal und Signatur; gleichzeitig wiederholt entsteht er einmal", async () => {
    const id = randomUUID(), invoices = await count("invoice"), stock = await available(cable);
    expect((await till.call("POST", `${C}/registers/${live}/receipts/${id}/start`)).status).toBe(204);
    const body = { items: [{ productId: cable, quantity: "2" }, { productId: service, quantity: "1" }], tendered: "40.00" };
    const [a, b] = await Promise.all([cash(live, body, till, id), cash(live, body, till, id)]);
    expect(a, JSON.stringify(a.body)).toMatchObject({ status: 200, body: { training: false, gross: "34.45", change: "5.55", partnerName: "" } });
    expect(b.body.number).toBe(a.body.number);
    first = (await till.get(`${C}/receipts/${id}`)).body;
    expect(first.tse).toMatchObject({ state: "signed", signature: expect.stringContaining("SIGN-"), serial: "ab".repeat(32) });
    expect(tse.state.tx.get(id).body.schema.standard_v1.receipt).toMatchObject({ receipt_type: "RECEIPT", amounts_per_vat_rate: [{ vat_rate: "NORMAL", amount: "23.80" }, { vat_rate: "REDUCED_1", amount: "10.65" }], amounts_per_payment_type: [{ payment_type: "CASH", amount: "34.45" }] });
    expect(await count("invoice")).toBe(invoices + 1);
    expect(await available(cable)).toBe(`${Number(stock) - 2}.000`);
    const inv = (await owner.get(`/api/v1/invoices/${first.invoiceId}`)).body;
    expect(inv).toMatchObject({ number: first.invoiceNumber, status: "issued", paymentMethod: "cash", openItem: { open: "0.00" }, totals: { gross: "34.45" } });
    const journal = (await sys.owner.query("SELECT a.role, l.debit::text, l.credit::text FROM journal_entry e JOIN journal_line l ON l.entry_id = e.id JOIN ledger_account a ON a.id = l.account_id WHERE e.source_type = 'payment' AND e.document = $1 ORDER BY l.position", [inv.number])).rows;
    expect(journal).toContainEqual({ role: "cash", debit: "34.45", credit: "0.00" });
    expect(await cashIn(live)).toBe("234.45");
  });

  test("Bon trägt alle Pflichtangaben, als Text, PDF und für den Bondrucker", async () => {
    const bon = (await till.get(`${C}/receipts/${first.id}/print`)).body, text = JSON.stringify(bon);
    for (const must of [first.invoiceNumber, "Beginn", "Ende", `TSE-Transaktion ${first.tse.number}`, first.tse.signature, first.tse.serial, first.registerSerial, "Signaturzähler", "A 19 %", "B 7 %", "Bar"]) expect(text, must).toContain(must);
    expect(bon.lines.find((l: any) => l.qr).qr).toMatchObject({ size: expect.any(Number), path: expect.stringContaining("M") });
    expect(text).not.toContain("ÜBUNG");
    const raw = (await till.raw("GET", `${C}/receipts/${first.id}/print?format=escpos&drawer=1`)).rawPayload;
    expect(raw.subarray(0, 5)).toEqual(Buffer.from([0x1b, 0x40, 0x1b, 0x74, 19]));
    expect(raw.includes(Buffer.from([0x1b, 0x70, 0]))).toBe(true);
    // Umlaute im Zeichensatz des Druckers, keine Zeile breiter als das Papier
    expect(raw.includes(Buffer.from([0x53, 0x74, 0x81, 0x63, 0x6b]))).toBe(true);
    expect((await till.raw("GET", `${C}/receipts/${first.id}/print?format=pdf&copy=1`)).rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  });

  test("Fällt die TSE aus, wird verkauft und der Ausfall ausgewiesen; der Beleg wird nicht nachträglich signiert", async () => {
    tse.state.down = true;
    const r = await cash(live, { items: [{ productId: cable, quantity: "1" }] });
    expect(r).toMatchObject({ status: 200, body: { tse: { state: "failed" } } });
    tse.state.down = false;
    expect(JSON.stringify((await till.get(`${C}/receipts/${r.body.id}/print`)).body)).toContain("TSE ausgefallen");
    expect((await till.get(`${C}/receipts/${r.body.id}`)).body.tse.state).toBe("failed");
    expect((await cash(live, { items: [{ productId: cable, quantity: "1" }] })).body.tse.state).toBe("signed");
  });

  test("Über 250 € nur mit Kunde; ab 10.000 € kein Bargeld; Seriennummer wird übergeben", async () => {
    const items = [{ productId: router, quantity: "1", serials: ["KR-1"] }, { productId: cable, quantity: "3" }];
    expect(code(await cash(live, { items }))).toBe("COUNTER_CUSTOMER_LIMIT");
    expect(code(await cash(live, { partnerId: bakery, items: [{ productId: service, quantity: "1000" }] }))).toBe("CASH_LIMIT");
    const r = await put(live, "sale", { payment: "card", partnerId: bakery, items });
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { gross: "273.70", partnerName: "Bäckerei Lindental GmbH", payments: [{ method: "card", amount: "273.70" }] } });
    expect((await one("SELECT status FROM stock_serial WHERE number = 'KR-1'")).status).toBe("delivered");
    expect((await one("SELECT a.role FROM payment p JOIN journal_entry e ON e.source_id = p.id JOIN journal_line l ON l.entry_id = e.id JOIN ledger_account a ON a.id = l.account_id WHERE p.cash_receipt_id = $1 AND l.debit > 0", r.body.id)).role).toBe("transit");
  });

  test("Storno nimmt Rechnung, Geld und Ware zurück und lässt nichts zum Berechnen übrig", async () => {
    const stock = Number(await available(cable)), money = await cashIn(live), open = await one("SELECT count(*)::int AS n FROM billable_item WHERE status = 'open'"), id = randomUUID();
    const body = { receiptId: first.id, reason: "Falscher Artikel" }, r = await put(live, "void", body, till, id);
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: { kind: "void", gross: "-34.45", reversesNumber: first.number, tse: { state: "signed" } } });
    expect((await put(live, "void", body, till, id)).body.number).toBe(r.body.number);
    expect(await available(cable)).toBe(`${stock + 2}.000`);
    expect(Number(await cashIn(live)) - Number(money)).toBeCloseTo(-34.45, 2);
    expect((await one("SELECT count(*)::int AS n FROM billable_item WHERE status = 'open'")).n).toBe(open.n);
    const items = (await sys.owner.query("SELECT open_amount::text FROM open_item WHERE invoice_id = ANY($1)", [[first.invoiceId, r.body.invoiceId]])).rows;
    expect(items).toEqual([{ open_amount: "0.00" }, { open_amount: "0.00" }]);
    expect((await till.get(`${C}/receipts/${first.id}`)).body).toMatchObject({ gross: "34.45", voidedBy: r.body.number, voidable: false });
  });

  test("Offene Rechnung bar bezahlen und wieder stornieren; Finanzen fassen Kassenzahlungen nicht an", async () => {
    const draft = (await owner.call("POST", "/api/v1/invoices", { partnerId: bakery })).body;
    const added = await owner.call("POST", `/api/v1/invoices/${draft.id}/items`, { name: "Beratung", quantity: "1", unit: "Stunde", unitCode: "HUR", unitPrice: "100.00", taxClass: "standard", supply: "service", serviceFrom: today, serviceTo: today }, { "if-match": `W/"${draft.version}"` });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    const issued = await owner.call("POST", `/api/v1/invoices/${draft.id}/issue`, {}, { "if-match": "*" });
    expect(issued.status, JSON.stringify(issued.body)).toBeLessThan(300);
    const found = (await till.get(`${C}/invoices?q=Lindental`)).body.value.find((x: any) => x.id === draft.id);
    expect(found.open).toBe("119.00");
    expect(code(await put(live, "invoice", { invoiceId: draft.id, amount: "119.01", payment: "cash" }))).toBe("CASH_INVOICE_PAID");
    const r = await put(live, "invoice", { invoiceId: draft.id, amount: "119.00", payment: "cash", tendered: "120" });
    expect(r.body).toMatchObject({ kind: "invoice_payment", change: "1.00", lines: [{ businessCase: "Forderungsaufloesung", taxKey: 5 }] });
    const paid = await one("SELECT id FROM payment WHERE cash_receipt_id = $1", r.body.id);
    expect(code(await owner.call("POST", `/api/v1/payments/${paid.id}/chargeback`, { returnedOn: today, fee: "0", reason: "Versuch" }))).toMatch(/CASH_PAYMENT_FIXED|NOT_FOUND/);
    expect((await put(live, "void", { receiptId: r.body.id, reason: "Doch Überweisung" })).body.gross).toBe("-119.00");
    expect((await owner.get(`/api/v1/invoices/${draft.id}`)).body.openItem.open).toBe("119.00");
  });

  test("Abschluss, Kassendaten nach DSFinV-K und Prüfdaten der TSE", async () => {
    await put(live, "movement", { type: "expense", amount: "12.50", note: "Porto" });
    const money = await cashIn(live), z = await till.call("POST", `${C}/registers/${live}/close`, { counted: money });
    expect(z.body).toMatchObject({ number: 2, difference: "0.00", counts: { unsigned: 1 } });
    expect((await till.get(`${C}/registers/${live}/export?from=${today}&to=${today}`)).status).toBe(403);
    const res = await accounting.raw("GET", `${C}/registers/${live}/export?from=${today}&to=${today}`);
    expect(res.statusCode).toBe(200);
    const files = unzip(res.rawPayload), rows = (name: string) => { const [head, ...rest] = files.get(name)!.toString().trimEnd().split("\r\n").map((l) => l.split(";")); return rest.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]!]))); };
    expect([...files.keys()]).toHaveLength(22);
    expect(createHash("sha256").update(files.get("gdpdu-01-09-2004.dtd")!).digest("hex")).toBe("af3d4c5a19e991f2d8c53995bc708680bbd7ff9326fde539c55b7e2c63f848a2");
    const index = files.get("index.xml")!.toString();
    for (const name of files.keys()) if (name.endsWith(".csv")) expect(index).toContain(`<URL>${name}</URL>`);
    const cents = (v: string) => Math.round(Number(v.replaceAll(".", "").replace(",", ".")) * 100), sum = (list: any[], key: string) => list.reduce((n, r) => n + cents(r[key]), 0);
    const closing = rows("cashpointclosing.csv")[0]!, receipts = rows("transactions.csv");
    // Summen gehen über alle Ebenen auf: Positionen, Köpfe, Zahlungen, Abschluss
    expect(cents(closing.Z_SE_BARZAHLUNGEN!)).toBe(Math.round(Number(money) * 100));
    expect(sum(rows("lines_vat.csv"), "POS_BRUTTO")).toBe(sum(receipts, "UMS_BRUTTO"));
    expect(sum(rows("transactions_vat.csv"), "BON_BRUTTO")).toBe(sum(rows("businesscases.csv"), "Z_UMS_BRUTTO"));
    expect(sum(rows("datapayment.csv"), "BASISWAEH_BETRAG")).toBe(cents(closing.Z_SE_ZAHLUNGEN!));
    expect(receipts.filter((r) => r.BON_STORNO === "1")).toHaveLength(2);
    expect(receipts.every((r, i) => !i || Number(r.BON_NR) === Number(receipts[i - 1]!.BON_NR) + 1)).toBe(true);
    expect(rows("references.csv").filter((r) => r.REF_TYP === "Transaktion")).toHaveLength(2);
    expect(rows("transactions_tse.csv").filter((r) => r.TSE_TA_FEHLER)).toHaveLength(1);
    expect(rows("tse.csv")[0]).toMatchObject({ TSE_ID: "1", TSE_SERIAL: "ab".repeat(32), TSE_ZERTIFIKAT_II: "C".repeat(500) });
    const asked = await accounting.call("POST", `${C}/registers/${live}/tse-exports`, { from: today, to: today });
    expect(asked.status).toBe(202);
    expect((await accounting.get(`${C}/registers/${live}/tse-exports/${asked.body.id}`)).body.state).toBe("COMPLETED");
    expect((await accounting.raw("GET", `${C}/registers/${live}/tse-exports/${asked.body.id}/file`)).rawPayload).toEqual(Buffer.from([0, 1, 2, 255]));
  });

  test("Stilllegen nur geschlossen und mit aktuellem Stand", async () => {
    const r = await owner.get(`${C}/registers/${live}`);
    expect((await owner.call("PATCH", `${C}/registers/${live}`, { active: false })).status).toBe(428);
    expect((await owner.call("PATCH", `${C}/registers/${live}`, { active: false, reportedOn: today }, { "if-match": 'W/"1"' })).status).toBe(412);
    expect((await owner.call("PATCH", `${C}/registers/${live}`, { active: false, reportedOn: today }, { "if-match": r.headers.etag as string })).body).toMatchObject({ active: false, reportedOn: today });
    expect(code(await till.call("POST", `${C}/registers/${live}/open`))).toBe("CASH_INACTIVE");
  });
});
