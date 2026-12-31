import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FormView, today } from "../src/app.ts";
import { guess } from "../src/modules/article.ts";
import { refill } from "../src/modules/demand.ts";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person;
beforeAll(async () => { s = await startSystem(); p = new Person(s.url, 116, 44); await p.signIn("inhaber@nordlicht.example"); });
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const go = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };
const first = async (set: string, filter: string, order = "") => (await p.app.api.list(set, { filter, top: 1, ...(order ? { orderby: order } : {}) })).rows[0]!;
/** Mit Enter bis zu einem Feld der offenen Maske, dann tippen */
const field = async (label: string, ...keys: string[]) => { for (let i = 0; i < 40 && !p.focus.includes(label); i++) await p.press(p.app.top instanceof FormView ? "ENTER" : "ESC"); expect(p.focus, p.text).toContain(label); await p.press(...keys); };

describe("Artikel", () => {
  it("errät, was getippt wurde, und rechnet die Bestellmenge aus", () => {
    expect(guess("4006381333931")).toEqual({ gtin: "4006381333931" }); expect(guess("AX-300")).toEqual({ code: "AX-300" }); expect(guess("Netzteil lang")).toEqual({ name: "Netzteil lang" }); expect(guess("")).toEqual({});
    expect(refill({ available: "2.000", onOrder: "3.000", targetStock: "10.000" })).toMatch(/^5(\.0+)?$/); expect(Number(refill({ available: "9", onOrder: "3", targetStock: "10" }))).toBe(1);
  });
  it("legt einen Artikel mit Lieferant und Mindestbestand an, ändert und kopiert ihn", async () => {
    await go("aa"); p.see("Artikel anlegen"); await p.press("Netzteil lang 65 W"); await field("Verkaufspreis", "49,90"); await field("Einkaufspreis", "31,20"); await field("Herstellernummer", "NT-65L"); await field("Mindestbestand", "4"); await field("Auffüllen bis", "10");
    await field("Lieferant", "Alpen", "ENTER"); await field("Bestellnummer dort", "A-6500"); await field("Lieferzeit", "3", "F10");
    expect(p.status, p.text).toMatch(/^Artikel \d+ angelegt/); p.see("Netzteil lang 65 W", "NT-65L", "Alpen Distribution");
    const made = await first("Products", "Name eq 'Netzteil lang 65 W'"), offers = await p.app.api.get<{ value: object[] }>(`/api/v1/products/${String(made.ID)}/suppliers`), level = await p.app.api.get<object>(`/api/v1/stock/products/${String(made.ID)}`);
    expect(made).toMatchObject({ Kind: "goods", MaterialType: "trade", Unit: "Stück", Stocked: true, Tracking: "none", TaxClass: "standard" }); expect(Number(made.SalesPrice)).toBe(49.9);
    expect(offers.value).toHaveLength(1); expect(offers.value[0]).toMatchObject({ supplierNumber: "A-6500", leadDays: 3, preferred: true }); expect(Number((offers.value[0] as { price: string }).price)).toBe(31.2);
    expect(level).toMatchObject({ minimumStock: expect.stringMatching(/^4(\.0+)?$/), targetStock: expect.stringMatching(/^10(\.0+)?$/) });
    await p.press("F2"); p.see("ändern"); await field("Verkaufspreis", "54,90", "F10"); expect(p.status).toBe("Artikel gespeichert."); p.see("54,90");
    // Nichts anderes hat sich dabei bewegt
    const again = await first("Products", "Name eq 'Netzteil lang 65 W'"); expect(again).toMatchObject({ ManufacturerNumber: "NT-65L", Tracking: "none", UnitCode: made.UnitCode });
    expect((await p.app.api.get<{ value: object[] }>(`/api/v1/products/${String(made.ID)}/suppliers`)).value[0]).toMatchObject({ supplierNumber: "A-6500", leadDays: 3 });
    await p.press("F9"); await p.choose("Als Vorlage kopieren"); p.see("Neuer Artikel nach Vorlage"); await p.press("Netzteil kurz 65 W", "F10"); expect(p.status, p.text).toMatch(/angelegt/); p.see("Netzteil kurz 65 W", "54,90");
    expect((await first("Products", "Name eq 'Netzteil kurz 65 W'")).Number).not.toBe(made.Number);
  });
  it("legt einen unbekannten Artikel aus der Bestellung heraus an", async () => {
    await go("bn"); await p.press("Alpen", "ENTER", "F10"); if (p.text.includes("Bestellvorschläge übernehmen")) await p.press("ESC");
    await p.press("ZX-9000", "ENTER"); p.see("gibt es keinen Artikel", "J = Artikel anlegen"); await p.press("j"); p.see("Artikel anlegen", "ZX-9000", "Alpen Distribution");
    await p.press("Klemmschiene"); await field("Verkaufspreis", "12"); await field("Einkaufspreis", "7,5", "F10"); p.see("Klemmschiene"); await p.press("3", "ENTER", "ENTER", "F10"); p.see("Bestellung"); await p.press("2"); p.see("Klemmschiene");
    const made = await first("Products", "Name eq 'Klemmschiene'"); expect(made.ManufacturerNumber).toBe("ZX-9000");
  });
});

describe("Nachbestellen", () => {
  it("führt vom Artikel mit einer Taste zur Bestellung über die fehlende Menge", async () => {
    const a = await first("ProductList", "Name eq 'Netzteil lang 65 W'"); await go("ar"); await p.press(String(a.Number), "ENTER"); if (!p.text.includes(`Artikel ${String(a.Number)}`)) await p.press("ENTER");
    await p.press("n"); p.see("Nachbestellen: Netzteil lang 65 W"); expect(p.app.top).toBeInstanceOf(FormView); expect(p.text).toMatch(/\b10\b/); await p.press("F10");
    if (!/^Bestellung/.test(p.status)) await p.press("F10");
    expect(p.status, p.text).toMatch(/^Bestellung \d{7}/); expect(p.text).toMatch(/Bestellt\.+: 10/);
  });
  it("bestellt eine Bestellung noch einmal", async () => {
    const o = await first("PurchaseOrders", "Status ne 'draft'"); await go(`be ${String(o.Number)}`); await p.press("n"); p.see("noch einmal bei"); await p.press("j"); p.see("Entwurf"); expect(p.app.top!.title).not.toContain(String(o.Number));
  });
});

describe("Reklamation", () => {
  const start = async (delivery: string, quantity: string) => {
    await go(`lf ${delivery}`); await p.press("r"); p.see("Grund", "Gewünscht"); await field("Menge", quantity); await field("Grund", "F4"); await p.choose("Defekt"); await field("Gewünscht", "F4"); await p.choose("Ersatz"); await p.press("F10");
    for (let i = 0; i < 4 && p.app.top!.title === "Seriennummern"; i++) await p.press("F4", "ENTER");
    expect(p.status, p.text).toMatch(/angelegt/); expect(p.app.top!.title).toMatch(/^Reklamation/);
  };
  const accept = async () => {
    await p.press("F2"); p.see("Ware des Kunden annehmen"); await field("Lagerort", "Haupt", "ENTER", "F10"); expect(p.status, p.text).toBe("Ware angenommen.");
    await p.press("F2"); p.see("Entscheidung"); await p.press("F10"); expect(p.status, p.text).toBe("Entschieden.");
  };
  it("lehnt eine zu große Menge ab und fragt die Seriennummern", async () => {
    const d = await first("Deliveries", "Number eq '3500001'"); await go(`lf ${String(d.Number)}`); await p.press("r"); await field("Menge", "9", "F10"); p.see("Bitte eine Menge über 0 bis"); await p.press("ESC", "j");
    await start("3500001", "2"); await p.press("2"); p.see("NVPL-40021, NVPL-40022");
  });
  it("führt von der Lieferung über die Entscheidung zum Lieferanten und mit einer Taste zur Ersatzbestellung", async () => {
    const { api } = p.app, any = { "if-match": "*" }, op = () => ({ operationId: crypto.randomUUID() }), product = await first("Products", "Name eq 'Netzteil kurz 65 W'"), supplier = (await api.get<{ value: { supplierId: string }[] }>(`/api/v1/products/${String(product.ID)}/suppliers`)).value[0]!.supplierId, partner = await first("BusinessPartners", "Name eq 'Bäckerei Lindental GmbH'"), store = await first("StockLocations", "Code eq 'HL'");
    // Eingekauft, eingelagert, geliefert: danach ist keins mehr da
    const { id: order } = await api.call<{ id: string }>("POST", "/api/v1/purchase/orders", { supplierId: supplier, items: [{ productId: product.ID, quantity: "1", unitPrice: "31.20" }] });
    await api.call("POST", `/api/v1/purchase/orders/${order}/submit`, {}, any); await api.call("POST", `/api/v1/purchase/orders/${order}/order`, {}, any);
    const { items } = await api.get<{ items: { id: string; open: string }[] }>(`/api/v1/purchase/receivable/${order}`);
    await api.call("POST", `/api/v1/purchase/orders/${order}/receipts`, { ...op(), deliveredOn: today(), items: items.map((i) => ({ orderItemId: i.id, quantity: i.open, locationId: store.ID })) });
    const { id: sent } = await api.call<{ id: string }>("POST", "/api/v1/deliveries/direct", { ...op(), partnerId: partner.ID, items: [{ productId: product.ID, quantity: "1" }] }); await api.call("POST", `/api/v1/deliveries/${sent}/post`, {}, any);
    await start(String((await first("Deliveries", `ID eq ${sent}`)).Number), "1"); const own = p.app.top!.title; await accept();
    // Grund, Menge und Ware sind für den Lieferanten schon eingetragen
    p.see(/F2 ?An Lieferanten/); await p.press("F2"); p.see("Grund", "Defekt", "Netzteil kurz 65 W"); await field("Gewünscht", "F4"); await p.choose("Gutschrift"); await p.press("F10"); expect(p.status, p.text).toMatch(/angelegt/); expect(p.app.top!.title).not.toBe(own); p.see("Alpen Distribution");
    await p.press("ESC"); expect(p.app.top!.title).toBe(own); p.see(/F2 ?[A-Z].*N ?Neu|F2 ?Ersatz/); await p.press("F2"); p.see("Jetzt bestellen", "1 Stück Netzteil kurz 65 W"); await p.press("F10"); expect(p.status, p.text).toMatch(/^Bestellung \d{7}/);
    const [r] = (await api.list("PurchaseRequests", { filter: `ProductNumber eq '${String(product.Number)}'`, top: 1 })).rows; expect(r).toMatchObject({ Status: "ordered" }); expect(p.status).toContain(String(r!.OrderNumber)); expect(r!.SalesDocumentID).not.toBeNull();
    await p.press("n"); p.see("schon da, bestellt oder gemeldet"); await p.press("ESC");
  });
  it("ist aus Auftrag, Bestellung, Wareneingang, Rechnung und Menü erreichbar", async () => {
    for (const [code, set, filter] of [["au", "SalesDocuments", "Kind eq 'order'"], ["be", "PurchaseOrders", (await first("GoodsReceipts", "")).OrderID ? `ID eq ${String((await first("GoodsReceipts", "OrderID ne null")).OrderID)}` : ""], ["we", "GoodsReceipts", ""], ["rg", "Invoices", "Status eq 'issued'"]] as const) {
      const d = await first(set, filter); await go(`${code} ${String(d.Number)}`); expect(p.app.top!.title, p.text).toContain(String(d.Number)); const title = p.app.top!.title;
      if (/ R Reklamation/.test(p.text)) await p.press("r"); else { await p.press("F9"); await p.choose("Reklamation anlegen"); }
      expect(p.app.top!.title !== title || /reklamieren lässt/.test(p.status), p.text).toBe(true);
    }
    await go("ra"); p.see("Kunde reklamiert bei uns", "Wir reklamieren beim Lieferanten");
  });
});
