import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answered, args, own, report, script } from "../src/console.ts";
import { FormView } from "../src/app.ts";
import { ListView } from "../src/list.ts";
import { MENU } from "../src/menu.ts";
import { tree, type Flow } from "../src/modules/flow.ts";
import { tracked, worked } from "../src/pulse.ts";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person;
beforeAll(async () => { s = await startSystem(); p = new Person(s.url, 116, 40); await p.signIn("inhaber@nordlicht.example"); });
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const go = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };
const first = async (set: string, filter: string) => (await p.app.api.list(set, { filter, top: 1 })).rows[0]!;
const post = <T>(path: string, body: object, version?: number) => p.app.api.call<T>("POST", path, body, version === undefined ? {} : { "if-match": `W/"${version}"` });

describe("Kürzel und Sprung", () => {
  it("vergibt jedes Kürzel und jede Nummer nur einmal", () => { const items = MENU.flatMap((g) => g.items); for (const key of ["code", "no"] as const) expect(new Set(items.map((i) => i[key])).size).toBe(items.length); });
  it("öffnet Liste, Vorgang und Suche über das Kürzel", async () => {
    await go("ti"); expect(p.app.top).toBeInstanceOf(ListView); p.see("Tickets");
    await go("rp 7000003"); p.see("Reparatur 7000003"); await go("rp7000003"); p.see("Reparatur 7000003");
    await go("ti Bons"); expect(p.app.top).toBeInstanceOf(ListView); p.see("Kasse in der Filiale");
    await go("?"); p.see("TI  Tickets", "RP  Reparaturen"); for (let i = 0; i < 60 && !p.text.includes("BV  Bestellvorschläge"); i++) await p.press("DOWN"); await p.press("ESC", "bv", "ENTER"); expect(p.app.top!.title).toBe("Bestellvorschläge");
  });
  it("springt aus einer halb ausgefüllten Maske und kommt unverändert zurück", async () => {
    await go("gn"); for (let i = 0; i < 4 && !p.focus.includes("Name"); i++) await p.press("ENTER");
    await p.press("Beispielwerk/Süd GmbH"); p.see("Beispielwerk/Süd GmbH"); // mitten im Text bleibt der Schrägstrich ein Zeichen
    for (let i = 0; i < 6 && !p.focus.includes("Telefon"); i++) await p.press("ENTER");
    await p.press("/", "rp 7000003", "ENTER"); p.see("Reparatur 7000003"); await p.press("ESC"); p.see("Beispielwerk/Süd GmbH"); expect(p.app.top).toBeInstanceOf(FormView);
  });
  it("sperrt die Sprungzeile zusammen mit dem Programm", async () => { await p.home(); await p.press("F11", "/"); p.see("GESPERRT"); expect(p.text).not.toContain("Springen"); p.desk.stop(); p = new Person(s.url, 116, 40); await p.signIn("inhaber@nordlicht.example"); });
});

describe("Eingabehilfen", () => {
  it("erklärt das Feld, rechnet, wiederholt und nimmt den Rechner an", async () => {
    await go("bv"); await p.press("F2"); p.see("Bedarf melden"); await p.press("412012", "ENTER"); expect(p.focus).toContain("Menge");
    await p.press("F1"); p.see("MENGE", "Pflichtfeld", "3*12,50"); await p.press("ESC");
    await p.press("2*6", "ENTER"); expect(p.text).toMatch(/Menge \* +12 /); expect(p.focus).toContain("Benötigt am");
    await p.press("u", "UP"); expect(p.text).toMatch(/Benötigt am +(28|29|30|31)\.\d\d\.\d{4}/);
    await p.press("S-F8", "4*5", "F10"); expect(p.text).toMatch(/Menge \* +20 /);
    await p.press("F10"); expect(p.status).toBe("Bedarf gemeldet.");
    await p.press("F2", "F3"); p.see("Monitor 27"); await p.press("ENTER", "F3"); expect(p.text).toMatch(/Menge \* +20 /);
    await p.press("ESC", "j");
  });
  it("zeigt ein leeres Pflichtfeld sofort rot, ohne aufzuhalten", async () => { await go("gn"); for (let i = 0; i < 4 && !p.focus.includes("Name"); i++) await p.press("ENTER"); await p.press("ENTER"); expect(p.focus).not.toContain("Name *"); await p.press("UP"); p.see("Bitte ausfüllen."); });
});

describe("Belegfluss", () => {
  it("führt jeden Beleg einmal auf, auch bei mehreren Wegen", () => {
    const n = (key: string, depth: number) => ({ key, type: "ticket", variant: null, id: key, depth, number: key, title: "", status: "", date: null, amount: null, readable: true });
    const f: Flow = { nodes: [n("c", 1), n("a", -1), n("b", 0), n("d", 2)], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "a", to: "c" }, { from: "c", to: "d" }, { from: "d", to: "a" }] };
    expect(tree(f).map((x) => x.node.key).sort()).toEqual(["a", "b", "c", "d"]);
  });
  it("öffnet sich mit B und springt mit Enter", async () => {
    const order = await first("SalesDocuments", "Kind eq 'order' and QuoteID ne null").catch(() => undefined) ?? await first("SalesDocuments", "Kind eq 'order'");
    await go(`au ${String(order.Number)}`); p.see(`Kundenauftrag ${String(order.Number)}`); await p.press("b"); p.see("Belegfluss", "Betrag EUR");
    const rows = p.text.split("\n").filter((l) => /[└├]─/.test(l)); expect(rows.length, p.text).toBeGreaterThan(0);
    await p.press("END", "ENTER"); expect(p.app.top!.title, p.text).not.toBe("Belegfluss"); await p.press("ESC"); p.see("Belegfluss");
  });
});

describe("Vorlagen", () => {
  it("legt Auftrag und Bestellung mit denselben Positionen neu an", async () => {
    const order = await first("SalesDocuments", "Kind eq 'order'"), source = await p.app.api.get<{ items: { name: string; quantity: string }[] }>(`/api/v1/sales/documents/${String(order.ID)}`);
    await go(`au ${String(order.Number)}`); await p.press("F9"); await p.choose("Nochmal als neuer Auftrag"); await p.press("j"); expect(p.status).toContain("nach dieser Vorlage");
    const no = /Kundenauftrag (\d+)/.exec(p.app.top!.title)![1]!, made = await first("SalesDocuments", `Number eq '${no}'`), copy = await p.app.api.get<typeof source>(`/api/v1/sales/documents/${String(made.ID)}`);
    expect(no).not.toBe(order.Number); expect(copy.items.map((i) => [i.name, i.quantity])).toEqual(source.items.map((i) => [i.name, i.quantity]));
    const bought = await first("PurchaseOrders", "Status ne 'draft'"); await go(`be ${String(bought.Number)}`); await p.press("F9"); await p.choose("Nochmal bestellen"); await p.press("j"); expect(p.status).toContain("Preise bitte prüfen"); p.see("Entwurf");
  });
});

describe("Lieferantenanfrage", () => {
  it("führt von der Anfrage über zwei Angebote zur Bestellung beim günstigeren", async () => {
    await go("la"); await p.press("F2", "Alpen", "ENTER", "Serverwerk", "ENTER");
    for (let i = 0; i < 8 && !p.focus.includes("1. Artikel"); i++) await p.press("ENTER");
    await p.press("412012", "ENTER", "4", "F10"); p.see("Lieferantenanfrage", "Alpen Distribution", "Serverwerk Hosting");
    await p.press("F3", "j"); expect(p.status).toBe("Als angefragt festgehalten.");
    for (const [name, value] of [["Alpen", "210"], ["Serverwerk", "199,50"]] as const) { await p.press("F2"); await p.choose(name); for (let i = 0; i < 8 && !p.focus.includes("Monitor"); i++) await p.press("ENTER"); await p.press(value, "F10"); expect(p.status, p.text).toBe("Angebot festgehalten."); }
    p.see("* 199,50", "210,00", "günstig"); await p.press("F3"); p.see("Serverwerk Hosting GmbH: 1 von 1 Positionen"); await p.press("j"); p.see("Bestellung", "199,50", "Entwurf");
  });
});

describe("Rahmenvertrag", () => {
  it("zeigt die offene Menge und ruft einen Teil ab", async () => {
    const supplier = await first("BusinessPartners", "IsSupplier eq true"), product = await first("ProductList", "Number eq '412012'");
    const made = await post<{ id: string }>("/api/v1/purchase/agreements", { supplierId: supplier.ID, validFrom: "2026-01-01", validTo: "2099-12-31", items: [{ productId: product.ID, quantity: "50", unitPrice: "180" }] }), a = await p.app.api.get<{ version: number; number: string }>(`/api/v1/purchase/agreements/${made.id}`);
    await post(`/api/v1/purchase/agreements/${made.id}/activate`, {}, a.version);
    await go(`rv ${a.number}`); if (p.app.top instanceof ListView) await p.press("ENTER"); p.see(`Rahmenvertrag ${a.number}`, "Läuft"); expect(p.text).toMatch(/50\s+0\s+0\s+50/);
    await p.press("F3"); for (let i = 0; i < 6 && !p.focus.includes("Monitor"); i++) await p.press("ENTER"); await p.press("20", "F10"); p.see("Bestellung", "180,00"); await p.press("ESC"); expect(p.text).toMatch(/50\s+20\s+0\s+30/);
  });
});

describe("Dokumente und Mahnungen", () => {
  it("findet ein Dokument und speichert es als PDF", async () => {
    await go("do"); p.see("Dokumente"); const list = p.app.top as ListView<{ mimeType: string }>; expect(list.row, p.text).toBeDefined();
    const before = readdirSync(s.dir).length; await p.press("ENTER"); expect(p.status, p.text).toMatch(/Gespeichert|kein PDF/); if (p.status.startsWith("Gespeichert")) { expect(readdirSync(s.dir).length).toBe(before + 1); expect(existsSync(p.status.split(": ")[1]!)).toBe(true); }
  });
  it("zeigt einen Mahnlauf und seine Schreiben", async () => {
    const run = await post<{ number?: string }>("/api/v1/finance/dunning-runs", {}).catch(() => null);
    await go("ma"); p.see("Mahnläufe"); if (!run) { p.see("Noch kein Mahnlauf"); return; }
    await p.press("ENTER"); p.see("Mahnlauf", "Vorschlag"); await p.press("2"); p.see("Fällig");
  });
});

describe("Statuszeile und Schrift", () => {
  it("zeigt offene Zahlen und zählt Pausen nicht mit", async () => {
    await p.home(); await p.until("Reparaturen 4");
    const at = Date.parse("2026-07-01T10:00:00Z"); expect(worked({ ticketNumber: null, orderNumber: null, description: "", segments: [{ kind: "work", startedAt: "2026-07-01T08:00:00Z", endedAt: "2026-07-01T09:00:00Z" }, { kind: "break", startedAt: "2026-07-01T09:00:00Z", endedAt: "2026-07-01T09:30:00Z" }, { kind: "work", startedAt: "2026-07-01T09:30:00Z", endedAt: null }] }, at)).toBe(90);
  });
  it("schreibt aus, woran die Zeit läuft, und beendet sie wieder", async () => { await go("uh"); for (let i = 0; i < 8 && !p.focus.includes("Was wird"); i++) await p.press("ENTER"); await p.press("Bestand prüfen", "F10"); await p.home(); await p.press("DOWN"); await p.desk.refresh(); p.see("Zeiterfassung: Bestand prüfen, läuft, gerade gestartet"); await go("uh"); await p.choose("Beenden"); await p.desk.refresh(); expect(p.text).not.toContain("Zeiterfassung: Bestand"); });
  it("nennt Vorgang und Dauer", () => {
    const t = { ticketNumber: "8000001", orderNumber: null, description: "" };
    expect(tracked(t, false, 0.4)).toBe("Zeiterfassung für Ticket 8000001, läuft, gerade gestartet"); expect(tracked(t, false, 12)).toBe("Zeiterfassung für Ticket 8000001, läuft seit 12 Min."); expect(tracked(t, true, 72)).toBe("Zeiterfassung für Ticket 8000001, Pause nach 1:12 Std.");
  });
  it("wechselt nur in ein Fenster, das sich gemeldet hat, und läuft nie doppelt", async () => {
    const folder = () => mkdtempSync(join(tmpdir(), "nexora-fenster-")), a = folder(), waiting = answered(a, 5000);
    expect(report(join(a, "da"))).toBe(true); expect(await waiting).toBe(true); expect(existsSync(a)).toBe(false);
    const b = folder(); expect(await answered(b, 120)).toBe(false); expect(report(join(b, "da"))).toBe(false); expect(args()).toEqual(process.argv.slice(2));
  });
  it("stellt nur die klassische Windows-Konsole um und lässt keine fremde Eingabe in den Aufruf", () => {
    expect(own({}, "win32")).toBe(true); expect(own({ TERM_PROGRAM: "vscode" }, "win32")).toBe(false); expect(own({ SSH_CONNECTION: "x" }, "win32")).toBe(false); expect(own({}, "linux")).toBe(false);
    expect(script(2)).toContain("::Fit(2)"); expect(() => script(9)).toThrow(); expect(() => script("2); calc" as unknown as number)).toThrow();
  });
});
