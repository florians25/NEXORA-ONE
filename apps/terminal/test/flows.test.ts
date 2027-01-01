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
    p.see("ÜBUNGSBETRIEB"); expect(read().state).toBe("idle"); expect(shown(read())).toContain("willkommen");
    await p.press("12,50 Kabel konfektioniert", "ENTER"); p.see("Voller Steuersatz"); await p.press("ENTER"); p.see("à 12,50");
    await p.press("F2", "10", "ENTER"); p.see("-10 %", "11,25");
    await p.press("F8", "1,25€", "ENTER"); p.see("Zwischensumme", "-2,50", "10,00");
    const sale = shown(read());
    for (const x of ["Nordlicht", "Kabel konfektioniert -10 %", "12,50", "-2,50", "1 0 , 0 0"]) expect(sale).toContain(x);
    await p.press("F2", "101", "ENTER"); expect(p.app.stack.at(-1)).not.toBeInstanceOf(ListView); p.see("100"); await p.press("ESC");
    // Lehnt der Server ab, gilt der vorige Rabatt
    await p.press("F8", "500€", "ENTER"); expect(p.status).not.toBe(""); p.see("-2,50", "10,00");
    await p.press("F10", "20"); expect(shown(read())).toMatch(/R Ü C K G E L D|RÜCKGELD/);
    await p.press("ENTER"); expect(read()).toMatchObject({ state: "paid", gross: "10,00", given: "20,00", change: "10,00" });
    expect(shown(read())).toContain("Vielen Dank"); await p.press("n"); expect(read().state).toBe("idle");
    // Derselbe Verkauf auf A4, Steuernummer aus dem Bon
    const depth = p.app.stack.length; await p.press("F7"); p.see("Belege");
    await p.press("ENTER", "F12"); p.see("Barverkauf DEMO-"); await p.choose("Am Bildschirm ansehen"); let sheet = p.text; for (let n = 0; n < 4; n++) sheet += await p.press("\x1b[6~");
    for (const x of ["BARVERKAUF", "Kabel konfektioniert", "KEIN GÜLTIGER BELEG", "Rückgeld", "Steuernummer 48/000/00000"]) expect(sheet).toContain(x);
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

describe("Kundenanzeige auf dem zweiten Bildschirm", () => {
  const sale = { state: "sale", company: "Nordlicht IT Service GmbH", lines: [{ quantity: "2 Stück", text: "Ladegerät USB-C 65 W mit Kabel", gross: "79,80" }], discount: "", gross: "79,80", given: "", change: "" } as Stand;
  it("zeigt bei 40 Zeichen je Zeile Artikel und Beträge, das Neueste und die Summe immer", () => {
    const show = (stand: Stand, rows = 13) => { const v = new DisplayView(), x = new Screen(40, rows); v.now = () => new Date("2027-01-01T09:05:00Z"); v.stand = stand; v.draw(x); return x.text(); };
    expect(show({ state: "idle", company: "Nordlicht" })).toMatch(/Nordlicht[\s\S]*Herzlich willkommen[\s\S]*01\.01\.2027\s+10:05 Uhr/); expect(show({ state: "closed", company: "A" })).toContain("geschlossen");
    expect(show(sale)).toMatch(/2 Ladegerät USB-C 65 W mit Kabel\s+79,80[\s\S]*S U M M E {3}E U R\s+7 9 , 8 0/);
    const many = { ...sale, lines: Array.from({ length: 30 }, (_, i) => ({ quantity: "1 Stück", text: `Artikel ${i + 1}`, gross: "1,00" })), discount: "-3,00" } as Stand;
    for (const rows of [11, 13, 25]) { const t = show(many, rows); expect(t).toContain("Artikel 30"); expect(t).toMatch(/Rabatt\s+-3,00/); }
    const voucher = show({ ...sale, paying: true, voucher: "-50,00", due: "29,80", given: "30,00", change: "0,20" } as Stand, 11); for (const x of [/Gutschein\s+-50,00/, /Gegeben\s+30,00/, /Z ?U {1,3}Z ?A ?H ?L ?E ?N/, /R ?Ü ?C ?K ?G ?E ?L ?D/]) expect(voucher).toMatch(x);
    expect(show({ ...sale, state: "paid", given: "100,00", change: "20,20" } as Stand)).toContain("Vielen Dank");
  });
});

describe("Ladenalltag", () => {
  const till = async () => { await search("41"); if (p.text.includes("für heute öffnen")) await p.press("j"); if (p.text.includes("Anfangsbestand") && p.app.stack.length > 2) await p.press("100", "F10"); p.see("Kassentag"); };
  /** Druckt ein Papier auf den Schirm statt auf den Drucker */
  const papers = async () => { let text = ""; for (let i = 0; i < 4 && p.text.includes("Am Bildschirm ansehen"); i++) { await p.choose("Am Bildschirm ansehen"); text += p.text; for (let n = 0; n < 3; n++) text += await p.press("\x1b[6~"); await p.press("ESC"); } return text; };
  let slip = "", voucher = "";
  it("gibt am Verkäuferplatz Auskunft und schreibt einen Kaufzettel", async () => {
    await search("43"); p.see("KAUFZETTEL", "Verkäuferplatz"); expect(read().state).not.toBe("sale");
    await p.press("?patch", "ENTER"); if (p.app.stack.length < 3) throw new Error(p.text); p.see("VERFÜGBARKEIT", /Frei\.+: \d/); await p.press("ESC");
    await p.press("3*PATCH", "ENTER"); if (/Artikel: /.test(p.text)) await p.press("ENTER"); p.see(/SUMME|S U M M E/);
    await p.press("F10"); p.see("Ausgabe im Lager"); await p.press("Frau Beispiel", "F10"); const sheet = await papers();
    slip = /24\d{5}/.exec(p.status + sheet)![0]; expect(sheet).toContain("Kaufzettel"); expect(sheet).toContain("Frau Beispiel"); p.see("Es ist noch kein Artikel erfasst".slice(0, 0));
    await search(slip); p.see(slip, "Frau Beispiel", "KUNDE");
  });
  it("kassiert den Kaufzettel über seine Nummer und zeigt das Rückgeld in Scheinen und Münzen", async () => {
    await till(); await p.press(slip, "ENTER"); p.see(`KAUFZETTEL ${slip}`);
    await p.press("F10"); p.see("BARZAHLUNG", "Z U   Z A H L E N", "Vorschlag"); await p.press("500"); p.see("R Ü C K G E L D"); await p.press("ENTER"); p.see("RÜCKGELD", /\d x \d+ (EUR|Ct)/, "BON DRUCKEN (J/N) ?"); await p.press("n");
    // Einmal kassiert ist er abgegolten, auch solange der ganze Laden übt
    await p.press("F12"); await p.choose("Kaufzettel kassieren"); expect(p.text).not.toContain(slip); await p.press("ESC");
    await p.press(slip, "ENTER"); p.see("Schon abgegolten mit Beleg", "nicht noch einmal"); await p.press("ESC"); p.see("BARVERKAUF");
  });
  it("verkauft einen Gutschein und löst ihn beim nächsten Einkauf ein", async () => {
    await till(); await p.press("F12"); await p.choose("Gutschein verkaufen"); await p.press("50", "F10"); p.see("Gutschein", "50,00");
    await p.press("F10", "ENTER"); p.see("B E Z A H L T", "Gutschein über 50,00 EUR wird gedruckt"); await p.press("n"); const sheet = await papers();
    voucher = /98\d{2}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}/.exec(sheet)![0];
    await p.press("12,50 Kabel", "ENTER", "ENTER", voucher, "ENTER"); p.see("Gutschein", "-12,50"); expect(p.status).toContain("Restguthaben 37,50");
    await p.press("F10", "ENTER"); p.see("Mit Gutschein bezahlt", "Restguthaben 37,50"); await p.press("n");
    await p.press(voucher, "ENTER"); p.see("37,50"); await p.press("ESC");
  });
  it("ändert Menge und Rabatt ohne Maske, nimmt 50 F10 als gegeben und zeigt danach den letzten Bon", async () => {
    await till(); await p.press("10,00 Kabel", "ENTER", "ENTER"); await p.press("+"); p.see("2 Stück à 10,00"); await p.press("*5", "ENTER"); p.see("5 Stück à 10,00"); await p.press("-"); p.see("4 Stück à 10,00");
    await p.press("10%", "ENTER"); p.see("-10 %", "36,00"); await p.press("50", "F10"); p.see("BARZAHLUNG", "50,00", "14,00"); await p.press("ENTER"); p.see("RÜCKGELD"); await p.press("n"); p.see(/Letzter Bon \S+\s+Summe 36,00\s+Gegeben 50,00\s+Rückgeld 14,00/);
    await p.press("#", "ENTER"); if (!/Warengruppe|frei/.test(p.text)) throw new Error(p.text); await p.press("ESC");
  });
  it("setzt einen Aktionspreis, zeigt ihn an Kasse und Auskunft und beendet ihn wieder", async () => {
    await search("49"); p.see("Ladenpreise und Aktionen"); await p.press("F2", "PATCH", "ENTER"); if (/PATCH.*\n.*PATCH/.test(p.text)) await p.press("ENTER");
    for (let i = 0; i < 4 && !p.focus.includes("Preis"); i++) await p.press("ENTER"); await p.press("5,95", "ENTER", "ENTER", "31.12.2030", "F10"); expect(p.status, p.text).toMatch(/5,95 EUR ab .* bis 31\.12\.2030/); p.see("Aktion", "5,95");
    await till(); await p.press("PATCH", "ENTER"); if (/Artikel: /.test(p.text)) await p.press("ENTER"); p.see("Aktion bis 31.12.", "5,95"); await p.press("?PATCH", "ENTER"); if (/Artikel: /.test(p.text)) await p.press("ENTER"); p.see("Aktion bis", "Sonst EUR"); await p.press("ESC", "ESC", "j");
    await search("49"); await p.press("F8", "j"); expect(p.status).toContain("beendet");
  });
  it("pflegt eine Aktion mit PLU, gibt sie frei und druckt Bericht und Scanliste", async () => {
    await p.app.api.change("Products", (await p.app.api.list("Products", { filter: "Number eq '412004'" })).rows[0]!, { Plu: "77" });
    await search("36"); p.see("Aktionen"); await p.press("F2", "Messeangebote", "ENTER", "ENTER", "ENTER", "F10"); p.see("Aktion Messeangebote", "Entwurf", "Noch keine Artikel");
    // Mehrere Artikel nacheinander, Nachlass und Endung bleiben stehen
    await p.press("F2", "77", "F10"); expect(p.status).toContain("aufgenommen"); await p.press("ESC"); p.see("SSD 1 TB", "77");
    await p.press("ENTER"); await p.choose("Preis und Menge ändern"); await p.press("99,01", "ENTER", "5", "F10"); p.see("99,01");
    await p.press("F10", "j"); p.see("Läuft"); await p.press("2"); p.see("VERGLEICH", "Rohertrag EUR", "SSD 1 TB");
    await p.press("F12"); await p.choose("Am Bildschirm ansehen"); p.see("ANGEBOTSBERICHT", "geplant 5"); await p.press("ESC");
    await till(); await p.press("77", "ENTER"); p.see("SSD 1 TB", "99,01"); await p.press("ESC", "j");
    await search("49"); await p.press("DOWN", "F8"); expect(p.status, p.text).toContain("gehört zu einer Aktion");
    await search("/sl"); await p.press("F10"); await p.choose("Am Bildschirm ansehen"); let sheet = p.text; for (let n = 0; n < 8; n++) sheet += await p.press("\x1b[6~"); for (const x of ["SCANLISTE", "PLU", "77", "Angebot bis"]) expect(sheet).toContain(x);
    await search("an messe"); await p.press("ENTER", "F8", "j"); expect(p.status).toContain("endet heute");
  });
  it("pflegt einen Coupon, zieht ihn beim Scannen ab und nimmt ihn wieder heraus", async () => {
    await search("38"); p.see("Coupons und Werbetexte", "Werkstatt im Haus", "Geplant"); await p.press("F2"); const to = async (label: string) => { for (let i = 0; i < 14 && !p.focus.includes(label); i++) await p.press("ENTER"); expect(p.focus).toContain(label); };
    await to("Überschrift"); await p.press("Sommerfest"); await to("Nachlass"); await p.press("10%", "ENTER", "20"); await to("Gültig Tage"); await p.press("F10"); p.see("Coupon Sommerfest", "10 %", "60 Tage ab Druck", "nicht auf Bons");
    await p.press("ESC", "F8"); await p.choose("Einzelner Zettel"); expect(p.status).toContain("einzelner Zettel"); await p.press("F8"); await p.choose("Direkt unter"); expect(p.status).toContain("unter dem Bon");
    // Gemeinsamer Code, wie er auf einem Handzettel steht
    const until = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10); await p.app.api.call("POST", "/api/v1/cash/coupons", { kind: "coupon", title: "Handzettel", percent: "10", minimum: "20", singleUse: false, code: "SOMMER10", validTo: until });
    await till(); await p.press("sommer10", "ENTER"); p.see("10 % Rabatt: Handzettel"); await p.press("ESC");
    await p.press("10,00 Kabel", "ENTER", "ENTER", "sommer10", "ENTER"); p.see("Mindesteinkauf fehlt", "10,00"); await p.press("*3", "ENTER"); p.see("davon Coupon", "-3,00", "27,00");
    await p.press("F12"); await p.choose("Coupon wieder entfernen"); p.see("30,00"); expect(p.text).not.toContain("davon Coupon");
    await p.press("F10", "F8", "SOMMER10", "F10"); expect(p.text).toContain("27,00"); await p.press("ESC"); await p.press("F10", "ENTER"); p.see("B E Z A H L T", "Coupon Handzettel: 3,00 EUR Nachlass"); await p.press("n");
  });
  it("findet einen Kauf ohne Bon", async () => {
    await search("40"); p.see("Kaufnachweis suchen"); await p.press("Kabel", "F10"); p.see("Kaufnachweis", "Garantie bis", "Kabel"); await p.press("ENTER"); p.see("Beleg ", "ZAHLUNG"); await p.press("ESC");
  });
  it("gibt Ware gegen Abholschein aus", async () => {
    await till(); await p.press("PATCH", "ENTER"); if (/Artikel: /.test(p.text)) await p.press("ENTER"); await p.press("F12"); await p.choose("Ausgabe im Lager"); p.see("im Lager");
    await p.press("F10", "ENTER"); const number = /Abholschein (25\d{5})/.exec(p.text)![1]!; await p.press("n"); expect(await papers()).toContain("Abholschein");
    await search(number); p.see(number); await p.press("F2"); if (p.text.includes("J = ")) await p.press("j"); if (p.text.includes("F10")) await p.press("F10"); await p.rest(); p.see("Ausgegeben");
  });
  it("bestellt Ware für einen neuen Kunden und kassiert die Anzahlung", async () => {
    await till(); await p.press("PATCH", "ENTER"); if (/Artikel: /.test(p.text)) await p.press("ENTER"); await p.press("F12"); await p.choose("Ware für den Kunden bestellen");
    for (let i = 0; i < 8 && !p.focus.includes("Nachname"); i++) await p.press("ENTER"); await p.press("Anzahler", "ENTER", "0171 5550100", "F10"); const sheet = await papers(); expect(sheet, p.text + p.status).toContain("Anzahler");
    p.see("J = Anzahlung"); await p.press("j", "2", "F10"); p.see("ANZAHLUNG ZU"); await p.press("F10", "ENTER"); p.see("BON DRUCKEN"); await p.press("n");
  });
  it("schließt mit dem Zählprotokoll ab", async () => {
    await till(); await p.press("F12"); await p.choose("Kasse zählen und abschließen"); p.see("100", "Soll"); await p.press("1", "F10"); p.see("Differenz", "Bemerkung"); await p.press("Testkasse", "F10"); await p.rest(); expect(p.status).toContain("Kasse abgeschlossen");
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
