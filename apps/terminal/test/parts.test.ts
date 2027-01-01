import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ListView } from "../src/list.ts";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person;
beforeAll(async () => { s = await startSystem(); p = new Person(s.url, 110, 40); await p.signIn("inhaber@nordlicht.example"); });
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const go = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };
interface Requests { value: { ID: string; Status: string; Quantity: string; OrderNumber: string; Reference: string }[] }
const requests = async (product: string) => (await p.app.api.get<Requests>(`/odata/v4/PurchaseRequests?$filter=ProductNumber eq '${product}'&$orderby=CreatedAt desc`)).value;

describe("Vom Voranschlag bis zum reservierten Teil", () => {
  let order = "";
  it("legt nach der Zusage das Teil an, macht einen Bestellvorschlag und bestellt ihn", async () => {
    await go("7000005"); p.see("Reparatur 7000005"); await p.press("F2"); await p.choose("In Diagnose");
    await p.press("F9"); await p.choose("Kostenvoranschlag erstellen"); p.see("Kostenvoranschlag 7000005");
    await p.press("412021", "ENTER"); await p.until("Fixiereinheit MX 450 - frei 0 Stück, ohne Lieferant"); await p.press("2", "ENTER", "ENTER"); p.see("328,00");
    // Ohne Diagnose fragt dasselbe Fenster danach
    await p.press("F10"); p.see("Diagnose *", "Gültig bis"); await p.press("Heizt nicht mehr, Einheit tauschen", "F10"); p.see("Voranschlag ausgestellt");
    await p.press("F3"); p.see("Voranschlag über", "Angenommen"); for (let i = 0; i < 8 && !p.focus.includes("Wer hat"); i++) await p.press("ENTER");
    await p.press("Frau Beispiel", "F10");
    p.see("Voranschlag angenommen", "Bestellvorschlag erstellt:", "2 Stück Fixiereinheit MX 450", "J = Jetzt bestellen");
    const [r] = await requests("412021"); expect(r).toMatchObject({ Status: "open", Reference: "7000005" });
    await p.press("j"); p.see("2 Stück Fixiereinheit MX 450", "Gleich als bestellt", "noch kein Lieferant"); await p.press("Alpen", "F10");
    order = /Bestellung (\d{7}) als bestellt/.exec(p.status)?.[1] ?? ""; expect(order, p.text).not.toBe("");
    expect((await requests("412021"))[0]).toMatchObject({ Status: "ordered", OrderNumber: order });
  });
  it("bucht einen Kostenvoranschlag im Verkauf direkt aus dem Entwurf als angenommen", async () => {
    const partner = (await p.app.api.list("BusinessPartners", { filter: "IsCustomer eq true", top: 1 })).rows[0]!.ID!, made = await p.app.api.call<{ id: string; ID?: string }>("POST", "/odata/v4/SalesDocuments", { Kind: "quote", Estimate: true, PartnerID: partner, Title: "Überspannungsschaden" });
    const id = String(made.ID ?? made.id), doc = async () => p.app.api.get<{ number: string; version: number; status: string; decision: { decision: string; name: string } | null; orders: { status: string }[] }>(`/api/v1/sales/documents/${id}`), product = (await p.app.api.list("Products", { filter: "Number eq '412021'" })).rows[0]!;
    await p.app.api.call("PUT", `/api/v1/sales/documents/${id}/items`, { items: [{ kind: "item", productId: product.ID, name: "Fixiereinheit MX 450", quantity: "1", unit: "Stück", unitPrice: "164", taxClass: "standard" }] }, { "if-match": `W/"${(await doc()).version}"` });
    await go((await doc()).number); p.see("Kostenvoranschlag", "Entwurf"); await p.press("F6"); p.see("ist angenommen", "Wer hat entschieden?");
    await p.press("\x15", "Frau Beispiel", "F10"); p.see("Kundenauftrag", "angelegt", "Fixiereinheit MX 450"); await p.press("ESC");
    expect(await doc()).toMatchObject({ status: "accepted", decision: { decision: "accept", name: "Frau Beispiel" }, orders: [{ status: "open" }] }); p.see("Angenommen");
  });
  it("nimmt bei der Annahme eine Freigabe bis zu einem Betrag auf", async () => {
    await p.app.api.call("POST", "/api/v1/repairs", { partnerId: (await p.app.api.list("BusinessPartners", { filter: "IsCustomer eq true", top: 1 })).rows[0]!.ID, deviceName: "Prüfdrucker", symptom: "zieht nicht ein", condition: "gut", accessories: "keins", serialMissingReason: "unleserlich", backupDuty: "not_needed", accessDuty: "not_needed", budgetLimit: "150.00", receive: true });
    const row = (await p.app.api.list("Repairs", { search: "Prüfdrucker", top: 1 })).rows[0]!;
    await go(String(row.Number)); p.see("Freigabe", "bis 150,00 EUR netto"); await p.home();
    await p.press("rp", "ENTER", "F2"); p.see("Geräteannahme", "Freigabe bis EUR netto", "Ticket dazu");
  });
  it("nimmt einen Voranschlag bis zur Freigabe sofort an und plant den Vor-Ort-Termin", async () => {
    const row = (await p.app.api.list("Repairs", { search: "Prüfdrucker", top: 1 })).rows[0]!, url = `/api/v1/repairs/${row.ID!}`;
    const detail = () => p.app.api.get<{ status: string; estimates: { status: string; channel: string }[]; visits: { number: string }[] }>(url);
    for (const status of ["received", "diagnosis"]) if ((await detail()).status !== status) await p.app.api.call("POST", `${url}/status`, { status }, { "if-match": "*" });
    await go(String(row.Number)); await p.press("F9"); await p.choose("Kostenvoranschlag erstellen");
    p.see("Werkstattarbeit", "98,00"); await p.press("F10"); await p.press("Einzug verschmutzt", "F10"); p.see("automatisch angenommen");
    expect((await detail()).estimates[0]).toMatchObject({ status: "accepted", channel: "limit" });
    if (!p.text.includes(`Reparatur ${String(row.Number)}`)) await go(String(row.Number));
    await p.press("F9"); await p.choose("Vor-Ort-Termin"); p.see("Serviceauftrag für den Termin angelegt", "Reparatur vor Ort: Prüfdrucker");
    expect((await detail()).visits).toHaveLength(1);
  });
  it("nimmt bei Garantie freie Positionen ohne Artikel auf, immer mit Preis 0", async () => {
    const partner = (await p.app.api.list("BusinessPartners", { filter: "IsCustomer eq true", top: 1 })).rows[0]!.ID;
    await p.app.api.call("POST", "/api/v1/repairs", { partnerId: partner, deviceName: "Garantiegerät", symptom: "aus", serialMissingReason: "unleserlich", billing: "warranty", backupDuty: "not_needed", accessDuty: "not_needed", receive: true });
    const row = (await p.app.api.list("Repairs", { search: "Garantiegerät", top: 1 })).rows[0]!, url = `/api/v1/repairs/${row.ID!}`;
    await p.app.api.call("POST", `${url}/status`, { status: "diagnosis" }, { "if-match": "*" });
    await go(String(row.Number)); await p.press("F9"); await p.choose("Kostenvoranschlag erstellen"); p.see("F5 Frei");
    await p.press("F5"); p.see("Freie Position"); expect(p.text).not.toContain("Einzelpreis"); await p.press("Kleinteile und Reinigung", "F10"); p.see("Kleinteile und Reinigung", "0,00");
    await p.press("F10"); await p.press("Netzteil defekt", "F10"); p.see("Voranschlag ausgestellt");
    const { estimates } = await p.app.api.get<{ estimates: { net: string; items: { productId: string | null; name: string }[] }[] }>(url);
    expect(estimates[0]!.net).toBe("0.00"); expect(estimates[0]!.items.find((x) => !x.productId)?.name).toBe("Kleinteile und Reinigung");
    await p.home();
  });
  it("reserviert die gelieferte Ware für die Reparatur", async () => {
    await go(order); await p.press("F3"); p.see(`Wareneingang ${order}`);
    if (/Lagerort \* +▼|Lagerort \*\s+$/m.test(p.text)) { for (let i = 0; i < 4 && !p.focus.includes("Lagerort"); i++) await p.press("ENTER"); await p.press("Haupt", "ENTER"); }
    await p.press("F10"); p.see("Wareneingang gebucht");
    await go("7000005"); p.see("[In Reparatur]", "Nächster Schritt: Endprüfung", "Positionen", "Kunden-Nr.....:", "Netto EUR"); expect(p.text).not.toContain("Lagerplatz"); await p.press("2"); expect(p.text).toMatch(/412021\s+Fixiereinheit MX 450\s+2 Stück bereit/); expect(p.text).not.toMatch(/[█░]{4}/); await p.press("3"); expect(p.text).toMatch(/412021\s+Fixiereinheit MX 450\s+2\s+2\s+0\s+0/);
  });
  it("setzt ein Teil auf verwendet und das andere mit Begründung auf nicht verwendet", async () => {
    await p.press("ENTER"); p.see("Verwendet", "Nicht verwendet", "Anderer Lagerort oder Teilmenge"); await p.choose("Nicht verwendet");
    p.see("Nicht verwendet: Fixiereinheit MX 450", "Ersatzteillager"); await p.press("zu kurz", "F10"); p.see("ausführlicher begründen");
    await p.press("\x15", "Zweite Einheit war noch in Ordnung", "ENTER");
    await p.press("\x15", "1", "F10"); p.see("gebucht auf", "Ersatzteillager"); p.see("Nicht verwendet: 1 Stück Fixiereinheit MX 450. Zweite Einheit war noch in Ordnung");
    expect(p.text).toMatch(/412021\s+Fixiereinheit MX 450\s+1\s+1\s+0\s+0/);
    await p.press("ENTER"); await p.choose("Verwendet"); expect(p.text).toMatch(/412021\s+Fixiereinheit MX 450\s+1\s+0\s+1\s+0/);
  });
});

describe("Bestellung erfassen", () => {
  it("fragt bei einem Artikel mit offenem Vorschlag nach und erledigt ihn", async () => {
    const product = (await p.app.api.list("ProductList", { filter: "Number eq '412005'", top: 1 })).rows[0]!, { ids } = await p.app.api.call<{ ids: string[] }>("POST", "/api/v1/purchase/requests", { items: [{ productId: product.ID, quantity: "3" }] });
    const supplier = (await p.app.api.list("PurchaseRequests", { filter: `ID eq ${ids[0]!}`, top: 1 })).rows[0]!.SupplierName as string;
    await go("62"); await p.press(supplier, "ENTER", "F10");
    // Der Vorschlag dieses Lieferanten kommt zuerst; hier bewusst übergangen
    p.see("Bestellvorschläge übernehmen", "Wärmeleitpaste"); await p.press("ESC");
    await p.press("412005", "ENTER", "ENTER", "ENTER"); p.see("ist schon ein Bestellvorschlag offen", "3 Stück"); await p.press("j");
    expect(p.text).toMatch(/412005.*Wärmeleitpaste.*3│Stück/); await p.press("F10"); p.see("Bestellung");
    expect((await requests("412005")).find((r) => r.ID === ids[0])).toMatchObject({ Status: "ordered" });
  });
  it("übernimmt markierte Vorschläge als Positionen", async () => {
    const product = (await p.app.api.list("ProductList", { filter: "Number eq '412005'", top: 1 })).rows[0]!, { ids } = await p.app.api.call<{ ids: string[] }>("POST", "/api/v1/purchase/requests", { items: [{ productId: product.ID, quantity: "4" }] });
    const supplier = (await p.app.api.list("PurchaseRequests", { filter: `ID eq ${ids[0]!}`, top: 1 })).rows[0]!.SupplierName as string;
    await go("62"); await p.press(supplier, "ENTER", "F10"); p.see("Bestellvorschläge übernehmen"); for (let i = 0; i < 9 && !/412005/.test(p.app.top instanceof ListView ? String((p.app.top.row as { ProductNumber: string }).ProductNumber) : ""); i++) await p.press("DOWN");
    await p.press("F10");
    expect(p.text).toMatch(/1│412005.*4│Stück/); await p.press("F12"); p.see("Bestellvorschläge übernehmen"); expect(p.text).not.toContain("412005"); await p.press("ESC", "F10");
    expect((await requests("412005")).find((r) => r.ID === ids[0])).toMatchObject({ Status: "ordered" });
  });
});

describe("Kundenauftrag", () => {
  it("sichert nach dem Erfassen die Ware und führt zur Bestellung", async () => {
    await go("34"); await p.press("Voss", "ENTER"); if (/Kanzlei Voss[\s\S]*Kanzlei Voss/.test(p.text)) await p.press("ENTER");
    for (let i = 0; i < 8 && !p.focus.includes("Titel"); i++) await p.press("ENTER");
    await p.press("Monitor nachliefern", "F10", "412012", "ENTER", "ENTER", "ENTER", "F10"); p.see("sichern?", "1 Stück Monitor 27", "J = Ware sichern");
    await p.press("j"); p.see("Bestellvorschlag erstellt:", "1 Stück Monitor 27", "J = Jetzt bestellen"); await p.press("j", "Alpen", "F10");
    expect(p.status, p.text).toMatch(/^Bestellung \d{7}/); expect((await requests("412012"))[0]).toMatchObject({ Status: "ordered" });
    await go("63"); p.see("Bestellvorschläge", "Offene");
  });
});
