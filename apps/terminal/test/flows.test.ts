import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configDir } from "../src/config.ts";
import { DisplayView, read, type Stand } from "../src/display.ts";
import { layout, parse } from "../src/forms.ts";
import { ListView } from "../src/list.ts";
import { open } from "../src/modules/open.ts";
import { drawn, RecordView, overview, tabLine } from "../src/record.ts";
import { Screen } from "../src/screen.ts";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person;
beforeAll(async () => { s = await startSystem(); p = new Person(s.url); await p.signIn("inhaber@nordlicht.example"); });
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const shown = (stand: Stand) => { const v = new DisplayView(), c = new Screen(80, 25); v.stand = stand; v.draw(c); return c.text(); };

const search = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };

describe("Ticket", () => {
  it("wird mit Tasten angelegt und öffnet sich über seine Nummer", async () => {
    await search("2"); await p.press("Voss", "ENTER"); if (/Kanzlei Voss[\s\S]*Kanzlei Voss/.test(p.text)) await p.press("ENTER");
    for (let i = 0; i < 12 && !p.focus.includes("Titel"); i++) await p.press("ENTER");
    await p.press("Drucker im Empfang druckt blass", "ENTER", "Seit heute früh", "F10"); p.see("Ticket", "Drucker im Empfang druckt blass");
    const number = /Ticket (\d{7})/.exec(p.see(/Ticket \d{7}/))![1]!;
    await search(number); expect(p.app.top).toBeInstanceOf(RecordView); p.see(number, "Drucker im Empfang", "KUNDE", "VORGANG", "TERMINE", "BEARBEITUNG", "Priorität.....:", "Reaktion......: noch", "Lösung........: noch", "Seit heute früh");
    await p.press("5"); p.see("Ticket erfasst");
  });
});

describe("Kasse mit Kundenanzeige", () => {
  it("rechnet Positions- und Gesamtrabatt beim Server und zeigt dem Kunden denselben Stand", async () => {
    await search("41"); if (p.text.includes("für heute öffnen")) await p.press("j"); if (p.text.includes("Anfangsbestand") && p.app.stack.length > 2) await p.press("100", "F10");
    p.see("ÜBUNGSBETRIEB"); expect(read().state).toBe("idle"); expect(shown(read())).toContain("Willkommen");
    await p.press("12,50 Kabel konfektioniert", "ENTER"); p.see("Voller Steuersatz"); await p.press("ENTER"); p.see("à 12,50");
    await p.press("F2", "10", "ENTER"); p.see("-10 %", "11,25");
    await p.press("F8", "1,25€", "ENTER"); p.see("Zwischensumme", "-2,50", "10,00");
    const sale = shown(read());
    for (const x of ["Nordlicht", "Kabel konfektioniert -10 %", "12,50", "-2,50", "10,00"]) expect(sale).toContain(x);
    await p.press("F2", "101", "ENTER"); expect(p.app.stack.at(-1)).not.toBeInstanceOf(ListView); p.see("100"); await p.press("ESC");
    // Lehnt der Server ab, gilt der vorige Rabatt
    await p.press("F8", "500€", "ENTER"); expect(p.status).not.toBe(""); p.see("-2,50", "10,00");
    await p.press("F10", "20"); expect(shown(read())).toMatch(/Rückgeld\s+10,00/);
    await p.press("ENTER"); expect(read()).toMatchObject({ state: "paid", gross: "10,00", given: "20,00", change: "10,00" });
    expect(shown(read())).toContain("Vielen Dank"); await p.press("n"); expect(read().state).toBe("idle");
    // Derselbe Verkauf auf A4, Steuernummer aus dem Bon
    const depth = p.app.stack.length; await p.press("F7"); p.see("Belege");
    await p.press("ENTER", "F12"); p.see("Barverkauf DEMO-"); await p.choose("Am Bildschirm ansehen"); let sheet = p.text; for (let n = 0; n < 4; n++) sheet += await p.press("\x1b[6~");
    for (const x of ["**** Barverkauf ****", "Kabel konfektioniert", "KEIN GÜLTIGER BELEG", "Rückgeld", "Steuernummer 48/000/00000"]) expect(sheet).toContain(x);
    // Drucken geht ohne Einrichtung an den Standarddrucker; hier nimmt ein Ersatzprogramm das Blatt an
    if (process.platform !== "win32") {
      const bin = join(configDir(), "druck"), path = process.env.PATH; mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "lp"), `#!/bin/sh\ncat > '${bin}/blatt.pdf'\n`); chmodSync(join(bin, "lp"), 0o755); process.env.PATH = `${bin}:${path}`;
      try { await p.press("ESC", "F12"); await p.choose("Drucken"); } finally { process.env.PATH = path; }
      expect(p.status).toContain("Gedruckt auf Standarddrucker"); expect(readFileSync(join(bin, "blatt.pdf"), "latin1").startsWith("%PDF")).toBe(true);
    }
    while (p.app.stack.length > depth) await p.press("ESC");
  });
  it("nennt dem Kunden nie einen Namen und zeigt gesperrt nur das Willkommen", async () => {
    await p.press("9,90 Ware", "ENTER", "ENTER", "F4", "Voss", "ENTER"); if (p.app.stack.length > 2) await p.press("ENTER");
    p.see("Voss"); const file = join(configDir(), "anzeige.json");
    expect(readFileSync(file, "utf8")).toContain("Ware"); expect(readFileSync(file, "utf8")).not.toMatch(/Voss|Petersen/);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    await p.press("F11"); p.see("GESPERRT"); expect(read().state).toBe("closed"); expect(shown(read())).not.toContain("Ware");
    p.desk.stop(); p = new Person(s.url); await p.signIn("inhaber@nordlicht.example");
  });
  it("übersteht fehlende, kaputte und veraltete Stände und lässt keine Steuerzeichen durch", () => {
    const file = join(configDir(), "anzeige.json"), put = (v: unknown) => { writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v)); };
    rmSync(file, { force: true }); expect(read()).toEqual({ state: "closed", company: "" });
    put("{"); expect(read().state).toBe("closed"); put([1]); expect(read().state).toBe("closed");
    put({ state: "sale", company: "A\u001b[2J", lines: [{ text: "x\u001b]0;y\u0007", gross: 5 }, null], gross: "1,00" });
    expect([...shown(read())].filter((c) => c < " " && c !== "\n")).toEqual([]);
    const old = new Date(Date.now() - 60_000); utimesSync(file, old, old); expect(read().state).toBe("closed");
  });
  it("dankt noch kurz und wechselt dann, gesperrt sofort", () => {
    const v = new DisplayView(), paid: Stand = { state: "paid", company: "A", lines: [], discount: "", gross: "1,00", given: "", change: "" };
    v.update(paid, 0); expect(v.update({ state: "idle", company: "A" }, 1000)).toBe(false); expect(v.stand.state).toBe("paid");
    v.update({ state: "idle", company: "A" }, 9001); expect(v.stand.state).toBe("idle");
    v.update(paid, 0); v.update({ state: "closed", company: "A" }, 10); expect(v.stand.state).toBe("closed");
  });
});

describe("Gescannte Belege", () => {
  it("öffnet jeden Beleg über seine Nummer sofort, im Hauptmenü und aus einer fremden Liste", async () => {
    const numbers: [string, string][] = [];
    for (const [set, word, filter] of [["Tickets", "Ticket"], ["ServiceOrders", "Serviceauftrag"], ["Repairs", "Reparatur"], ["Invoices", "Rechnung", "Number ne ''"], ["Deliveries", "Lieferung"], ["PurchaseOrders", "Bestellung"], ["Contracts", "Vertrag"], ["Claims", "Reklamation"]] as [string, string, string?][]) {
      const row = (await p.app.api.list(set, { top: 1, ...(filter ? { filter } : {}) })).rows[0]; if (row?.Number) numbers.push([word, String(row.Number)]);
    }
    expect(numbers.length).toBeGreaterThanOrEqual(6);
    for (const [word, number] of numbers) { await search(number); expect(p.app.top, `${word} ${number}: ${p.status}\n${p.text}`).toBeInstanceOf(RecordView); p.see(number); }
    await search("1"); expect(p.app.top).toBeInstanceOf(ListView);
    await p.press(numbers.find(([w]) => w === "Rechnung")![1], "ENTER"); expect(p.app.top).toBeInstanceOf(RecordView); p.see("Rechnung");
    await search("9999999"); p.see("9999999"); expect(p.app.top).not.toBeInstanceOf(RecordView);
  });
  it("druckt in den Strichcode genau die Nummer, die der Server auflöst", async () => {
    const house = { name: "A", street: "", city: "", phone: "", email: "" }, done: string[] = [];
    for (const no of ["1", "3", "11", "13", "14", "21", "23", "24", "31", "33", "35", "51", "61", "71"]) {
      await search(no); if (!(p.app.top instanceof ListView)) continue;
      await p.press("ENTER"); const view: unknown = p.app.top; if (!(view instanceof RecordView) || !view.data) continue;
      for (const paper of [overview(view.data), ...(await Promise.all((view.data.forms ?? []).map((f) => f.paper())))]) {
        const code = layout(paper, house)[0]!.flatMap((l) => parse(l).codes).find((c) => c.rows === 3); if (!code) continue;
        const hit = await p.app.api.get<{ value: { id: string }[] }>(`/api/v1/scan?code=${encodeURIComponent(code.value)}`);
        expect(hit.value, `${paper.title}: ${code.value}`).toHaveLength(1); done.push(`${paper.title} ${code.value}`);
      }
    }
    expect(done.length, done.join("\n")).toBeGreaterThanOrEqual(20);
  });
});

describe("Masken", () => {
  it("kürzt die Reiter in schmalen Fenstern, der offene bleibt lesbar", () => {
    const names = ["Übersicht", "Positionen (3)", "Teile & Arbeit", "Weiteres"];
    expect(tabLine(names, 100, 0)).toEqual(names); expect(tabLine(names, 60, 1)[1]).toBe("Positionen");
    const short = tabLine(names, 46, 1); expect(short[1]).toBe("Positionen"); expect(short.reduce((n, x) => n + x.length + 5, 0)).toBeLessThanOrEqual(46);
  });
  const TYPES: [type: string, set: string, ...titles: string[]][] = [["quote", "SalesDocuments?Kind eq 'quote'", "KUNDE", "Gültig bis", "Gesamt EUR"], ["salesOrder", "SalesDocuments?Kind eq 'order'", "KUNDENAUFTRAG", "Liefertermin", "Gesamt EUR"], ["invoice", "Invoices?Status eq 'issued'", "RECHNUNG", "Zahlungsart", "Gesamt EUR"], ["supplierInvoice", "SupplierInvoices", "PRÜFUNG UND ZAHLUNG", "Gesamt EUR"],
    ["purchaseOrder", "PurchaseOrders", "LIEFERANT", "BESTELLUNG", "Gesamt EUR"], ["goodsReceipt", "GoodsReceipts", "BUCHUNG"], ["inboundDelivery", "InboundDeliveries", "VERSAND"], ["delivery", "Deliveries", "VERSAND", "Übergeben an"], ["claim", "Claims", "BEARBEITUNG", "Gewünscht"], ["order", "ServiceOrders", "EINSATZORT", "TERMIN UND AUFWAND"],
    ["partner", "BusinessPartners?IsCustomer eq true", "STAMMDATEN", "KONDITIONEN"], ["product", "ProductList?Stocked eq true", "VERKAUF", "EINKAUF", "BESTAND"], ["stockSerial", "StockSerials", "VERBLEIB"], ["asset", "ConfigurationItems", "FRISTEN", "ANSCHAFFUNG"], ["contract", "Contracts", "LAUFZEIT", "ABRECHNUNG"], ["project", "Projects", "TERMINE UND STAND"], ["change", "Changes", "ABLAUF"], ["supplierInquiry", "SupplierInquiries", "TERMINE UND RÜCKLAUF"], ["purchaseAgreement", "PurchaseAgreements", "Vereinbart EUR"]];
  it("zeigt jede Belegart als feste Maske, ohne rohe Werte, und druckt sie", async () => {
    let seen = 0;
    for (const [type, source, ...titles] of TYPES) {
      const [set, filter] = source.split("?") as [string, string?], row = (await p.app.api.list(set, { top: 1, ...(filter ? { filter } : {}) })).rows[0];
      if (!row) continue;
      await p.home(); void open(p.app, type, row.ID); for (const end = Date.now() + 10_000; Date.now() < end && !(p.app.top instanceof RecordView && p.app.top.data);) await new Promise((r) => { setTimeout(r, 20); });
      p.app.draw(); const view = p.app.top as unknown as RecordView, first = view.data!.tabs[0]!.blocks;
      expect(first.some((b) => "panels" in b), type).toBe(true);
      // Die erste Seite passt ohne Blättern auf den Schirm, Tabellen stehen in eigenen Reitern
      expect(first.some((b) => "table" in b), type).toBe(false);
      for (const [w, h] of [[128, 35], [100, 30]] as const) { p.app.resize(w, h); const v = view as unknown as { rows: unknown[]; page: number }; expect(v.rows.length, `${type} ${w}x${h}`).toBeLessThanOrEqual(v.page); }
      const text = [80, 116].map((w) => drawn(view.data!.tabs.flatMap((t) => t.blocks), w, p.app).map((l) => l.cells.map((c) => c.text).join(" ")).join("\n")).join("\n");
      for (const t of titles) expect(text, type).toContain(t);
      expect(text, type).not.toMatch(/undefined|null|NaN|\[object|: [a-z]+_[a-z]+/); expect(overview(view.data!).blocks.length, type).toBeGreaterThan(2); seen++;
    }
    expect(seen).toBeGreaterThanOrEqual(14);
  }, 60_000);
});
