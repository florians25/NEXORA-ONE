import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FormView } from "../src/app.ts";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person;
beforeAll(async () => { s = await startSystem(); p = new Person(s.url, 116, 40); await p.signIn("inhaber@nordlicht.example"); });
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const go = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };
const first = async (set: string, filter: string, order = "", expand = "") => (await p.app.api.list(set, { filter, top: 1, ...(order ? { orderby: order } : {}), ...(expand ? { expand } : {}) })).rows[0]!;
const field = async (label: string, ...keys: string[]) => { for (let i = 0; i < 40 && !p.focus.includes(label); i++) await p.press(p.app.top instanceof FormView ? "ENTER" : "ESC"); expect(p.focus, p.text).toContain(label); await p.press(...keys); };
let toner = "";

describe("Materialanforderung", () => {
  it("erfasst Kunde, Gerät und Positionen mit Artikelnummer und als freien Text", async () => {
    await go("aa"); await p.press("Toner schwarz TX-1"); await field("Verkaufspreis", "89"); await field("Einkaufspreis", "61,50"); await field("Lieferant", "Alpen", "ENTER", "F10"); expect(p.status, p.text).toMatch(/angelegt/);
    toner = String((await first("Products", "Name eq 'Toner schwarz TX-1'")).Number);
    await go("mn"); p.see("Materialanforderung", "Kunde"); await p.press("Bäckerei Lindental", "ENTER"); await field("Gerät", "F4"); const device = p.text; await p.press("ENTER"); expect(device).not.toBe(p.text); await p.press("F10");
    p.see("Was wird gebraucht?", "Menge"); expect(p.text).not.toMatch(/Preis|SUMME/);
    await p.press("F10"); expect(p.status).toBe("Es ist noch keine Position erfasst.");
    await p.press(toner, "ENTER", "2", "ENTER"); p.see("Toner schwarz TX-1"); await p.press("Bildtrommel, ist leer", "ENTER"); p.see("Kein Artikel zu"); await p.choose("„Bildtrommel, ist leer“ als freier"); await p.press("ENTER"); p.see("2 Positionen");
    await p.press("F5"); expect(p.text).not.toContain("Einzelpreis"); await p.press("ESC"); await p.press("F10");
    expect(p.status, p.text).toMatch(/^Materialanforderung 84\d{5} angelegt/); p.see("Zu besorgen", "Artikel wählen", "Bäckerei Lindental");
    const t = await first("Tickets", "Type eq 'material'", "CreatedAt desc", "Items,Materials"); expect(t.Items).toHaveLength(1); expect(t.Materials).toHaveLength(2); expect((t.Materials as { CiID: string }[]).every((m) => m.CiID)).toBe(true);
    await go(String(t.Number)); expect(p.app.top!.title).toBe(`Ticket ${String(t.Number)}`);
    await go("mf"); p.see(String(t.Number), "Artikel wählen", "2 Toner schwarz TX-1"); await p.press("ENTER"); p.see("Nächster Schritt: Besorgen");
  });
  it("ordnet den Artikel zu und führt mit einer Taste bis zur Übergabe und Lösung", async () => {
    await p.press("DOWN", "ENTER"); await p.choose("Artikel zuordnen"); await p.press(toner, "ENTER"); expect(p.status, p.text).toBe("Artikel zugeordnet."); expect(p.text).not.toContain("Artikel wählen");
    // Zweimal derselbe Artikel gäbe zwei Auftragszeilen: hier wieder heraus
    await p.press("DOWN", "ENTER"); await p.choose("Entfernen"); await p.press("j"); expect(p.status).toBe("Position entfernt."); expect(p.text).not.toContain("Bildtrommel");
    await p.press("F10"); expect(p.status, p.text).toMatch(/^Kundenauftrag \d+ angelegt/); p.see("Zu bestellen", "Nächster Schritt: Bestellen");
    await p.press("F10"); p.see("Jetzt bestellen", "Alpen"); await p.press("F10"); expect(p.status, p.text).toMatch(/^Bestellung \d+ als bestellt/); p.see("Nächster Schritt: Wareneingang");
    await p.press("ENTER"); expect(p.app.top!.title).toMatch(/^Bestellung/); await p.press("ESC");
    await p.press("F10"); p.see("Wareneingang", "Gelieferte Mengen"); await p.press("F10"); expect(p.status, p.text).toBe("Wareneingang gebucht."); p.see("Liegt bereit", "Nächster Schritt: Übergeben");
    await p.press("F10"); p.see("Abholung"); await p.press("F10"); expect(p.status, p.text).toMatch(/^Übergeben mit Lieferung \d+/); p.see("Übergeben", "Ticket lösen");
    await p.press("F10"); p.see("Übergeben: 2 Stück Toner"); await p.press("F10"); expect(p.status, p.text).toBe("Ticket gelöst."); p.see("Gelöst");
    await go("mf"); expect(p.text).not.toContain("Toner schwarz TX-1");
  });
  it("zeigt denselben Artikel in zwei Positionen je mit eigenem Stand", async () => {
    const { api } = p.app, any = { "if-match": "*" }, partner = await first("BusinessPartners", "Name eq 'Bäckerei Lindental GmbH'"), product = await first("Products", "Name eq 'Toner schwarz TX-1'"), t = await api.create("Tickets", { Type: "material", PartnerID: partner.ID, Title: "Zwei Toner", Description: "Zwei Standorte", Materials: [{ ProductID: product.ID, Quantity: "1", Name: "Toner Empfang" }, { ProductID: product.ID, Quantity: "2", Name: "Toner Lager" }] });
    await go(String(t.Number)); p.see("Toner Empfang", "Toner Lager"); await p.press("F10"); p.see("Zu bestellen"); expect(p.text).not.toContain("Teile aus Aufträgen"); expect(p.text.match(/Zu bestellen/g)).toHaveLength(2);
    await api.call("POST", `/api/v1/tickets/${String(t.ID)}/status`, { status: "cancelled", note: "Test" }, any);
  });
  it("ergänzt Material an einem gewöhnlichen Ticket", async () => {
    const t = await first("Tickets", "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved' and Type ne 'material'"); await go(String(t.Number)); await p.press("F9"); await p.choose("Material anfordern"); await p.press(`3*${toner}`, "ENTER", "F10"); expect(p.status, p.text).toBe("Material ergänzt."); p.see("Material", "F10");
    expect((await p.app.api.list("TicketMaterials", { filter: `TicketID eq ${String(t.ID)}` })).rows.map((m) => Number(m.Quantity))).toEqual([3]);
  });
});

describe("Bedarf am Serviceauftrag", () => {
  it("meldet ihn, zeigt ihn mit Stand, springt zur Bestellung und verwirft", async () => {
    const o = await first("ServiceOrders", "Status eq 'in_progress' or Status eq 'scheduled' or Status eq 'new'"); await go(String(o.Number)); expect(p.app.top!.title).toBe(`Serviceauftrag ${String(o.Number)}`);
    await p.press("F9"); await p.choose("Bedarf melden"); await field("Bemerkung", "Dringend", "F10"); await p.press(toner, "ENTER", "ENTER", "Dichtung", "ENTER"); if (!p.text.includes("2 Positionen")) { await p.choose("„Dichtung“ als freier"); await p.press("ENTER"); } await p.press("F10");
    expect(p.status, p.text).toBe("Bedarf gemeldet."); await p.press("3"); p.see("GEMELDETER BEDARF", "Toner schwarz TX-1 - Dringend", "Zu bestellen", "Dichtung");
    const line = async (name: string) => { await p.press("3"); const rows = p.text.split("\n").filter((l) => /Toner schwarz TX-1|Dichtung/.test(l)); for (let i = 0; i < rows.findIndex((l) => l.includes(name)); i++) await p.press("DOWN"); await p.press("ENTER"); };
    await line("Dichtung"); await p.choose("Bedarf verwerfen"); await p.press("j"); expect(p.status, p.text).toBe("Bedarf verworfen."); p.see("Verworfen");
    await line("Toner"); await p.choose("Jetzt bestellen"); await p.press("F10"); expect(p.status, p.text).toMatch(/^Bestellung \d+ als bestellt/); p.see("Bestellt");
    await line("Toner"); expect(p.app.top!.title).toMatch(/^Bestellung \d+/);
  });
});
