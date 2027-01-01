import { createServer } from "node:net";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { code128 } from "../../api/src/modules/code128.ts";
import { asset } from "../src/assets.ts";
import { subset } from "../src/font.ts";
import { calm, FRAMES } from "../src/frame.ts";
import { intakeForm, serviceForm } from "../src/modules/blanks.ts";
import { positions } from "../src/modules/common.ts";
import { BIGGER, barcode, layout, LINES, parse, plain, TITLED, WIDTH, type House, type Paper } from "../src/forms.ts";
import { encode850, fileName, printerData } from "../src/output.ts";
import { pdf } from "../src/pdf.ts";
import { printerAddress, sendToPrinter } from "../src/print.ts";

const house: House = { name: "Muster IT-Service", street: "Hafenweg 1", city: "20457 Hamburg", phone: "040 000000", email: "kontakt@muster.example" };
const item = (n: number) => ({ position: n, productNumber: `41200${n % 10}`, name: `Artikel mit langem Namen Nummer ${n}`, description: "Zweite Zeile", quantity: "2.000", unit: "Stück", unitPrice: "1.25", netAmount: "2.50" });
const paper = (count: number): Paper => ({ title: "Rechnung", number: "RE-2026-00017", mark: "ENTWURF", address: ["Beispiel GmbH", "Am Kai 2", "20457 Hamburg"], refs: [["Kunde", "10001"], ["Datum", "30.12.2026"]], blocks: [positions(Array.from({ length: count }, (_, i) => item(i + 1))), { sums: [{ label: "GESAMT", value: "100,00", strong: true }] }] });

/** Breiten der Striche und Lücken in Modulen, aus den Rechtecken eines PDF-Bandes */
const widths = (rects: { x: number; w: number }[], module: number) => rects.flatMap((r, i) => [Math.round(r.w / module), ...(rects[i + 1] ? [Math.round((rects[i + 1]!.x - r.x - r.w) / module)] : [])]);
const rectsOf = (data: Uint8Array) => { const by = new Map<string, { x: number; w: number; h: number }[]>(); for (const m of Buffer.from(data).toString("latin1").matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re$/gm)) by.set(m[2]!, [...(by.get(m[2]!) ?? []), { x: Number(m[1]), w: Number(m[3]), h: Number(m[4]) }]); return [...by.values()]; };

describe("Formulare", () => {
  const kinds = FRAMES.map((f) => f.id), text = (page: string[]) => page.map((l) => parse(l).text);
  it.each(kinds)("bleibt in Fassung %s auf 79 Zeichen und 62 Zeilen und trägt den Betrag über", (kind) => {
    const pages = layout(paper(40), house, "30.12.2026 18:00", kind);
    expect(pages.length).toBeGreaterThan(2);
    for (const p of pages) { expect(p).toHaveLength(LINES); for (const l of p.map(parse)) expect([...l.text].length * (l.wide ? 2 : 1) + (l.big ? (l.big - 1) * l.text.trim().length : 0)).toBeLessThanOrEqual(WIDTH); }
    const all = pages.map((p) => text(p).join("\n")), sums = all.map((x) => [...x.matchAll(/Übertrag.*?([\d,.]+)[ |]*$/gim)].map((m) => m[1]));
    expect(sums[0]).toHaveLength(1); expect(sums[1]![0]).toBe(sums[0]![0]);
    expect(Number(sums[0]![0]!.replace(",", ".")) / 2.5 % 1).toBe(0);
    expect(all[0]).toMatch(/\*\* ENTWURF \*\*/); expect(all[0]).toContain("Fortsetzung auf Blatt 2"); expect(all.at(-1)).toContain("GESAMT");
  });
  it.each(kinds)("richtet in Fassung %s Trenner und Beträge aus, trennt mit dichter Punktreihe und nicht nach der letzten Position", (kind) => {
    const rows = text(layout(paper(3), house, "", kind)[0]!), at = (l: string) => [...l].flatMap((ch, i) => (ch === "|" ? [i] : [])).join();
    const items = rows.filter((l) => /Artikel mit langem/.test(l)), dots = rows.filter((l) => /^\|?\.{4}[.|]*$/.test(l));
    expect(items).toHaveLength(3); expect(dots).toHaveLength(2); for (const l of dots) { expect(l).toHaveLength(WIDTH); expect(at(l)).toBe(at(items[0]!)); }
    expect(new Set(items.map(at)).size).toBe(1); expect(new Set(items.map((l) => l.indexOf("2,50"))).size).toBe(1);
    expect(rows.find((l) => l.includes("GESAMT"))!.indexOf("100,00")).toBe(items[0]!.indexOf("2,50") - 2);
    expect(rows.join("\n")).not.toMatch(/[═║│─]/);
  });
  it("rückt Zusätze und Seriennummern ein und bricht nie mit einem einzelnen Wort um", () => {
    const all = text(layout({ ...paper(0), blocks: [positions([{ ...item(1), name: "Datensicherung in der Cloud mit 500 GB", description: "Einrichtung im Schulungsraum der Zweigstelle nach Absprache mit der Verwaltung, einschließlich Beschriftung.", serials: Array.from({ length: 9 }, (_, i) => `AX3-7001${i}`) }])] }, house).flat()), name = all.find((l) => l.includes("Datensicherung"))!.indexOf("Datensicherung");
    expect(all.find((l) => l.includes("Einrichtung im"))!.indexOf("Einrichtung")).toBe(name + 2); expect(all.find((l) => l.includes("S/N AX3-70010"))!.indexOf("S/N")).toBe(name + 2);
    expect(calm("Datensicherung Cloud 500 GB", 26)).toEqual(["Datensicherung Cloud", "500 GB"]);
  });
  it.each(kinds)("lässt in Fassung %s die Summen nie allein auf einem Blatt", (kind) => { for (let n = 8; n < 48; n++) { const last = text(layout(paper(n), house, "", kind).at(-1)!).join("\n"); expect(last, String(n)).toContain("GESAMT"); expect(last.replace(/[\s|]+/g, " "), String(n)).toMatch(new RegExp(`Nummer (Zweite Zeile )?${n}\\b|(^| )${n} 41200${n % 10} `)); } });
  it.each(kinds)("hält in Fassung %s eine Position samt Zusätzen und Strichcode auf einem Blatt", (kind) => {
    const long: Paper = { title: "Kommissionierliste", number: "1", refs: [], blocks: [{ table: [{ title: "Artikel", width: 10 }, { title: "Bezeichnung", width: 1, grow: true }], rows: Array.from({ length: 25 }, (_, i) => ({ cells: [`N${i}`, "Ware"], more: `Anfang ${i}\nEnde ${i}`, code: "412001" })) }] };
    for (const page of layout(long, house, "", kind)) { const t = text(page).join("\n"); for (const m of t.matchAll(/Anfang (\d+)\b/g)) expect(t).toMatch(new RegExp(`Ende ${m[1]}\\b`)); expect(t.match(/Artikel[ |]+Bezeichnung/g)).toHaveLength(1); }
  });
  it("führt Zahlungsbedingungen mit Punkten untereinander, auch bei großen Beträgen", () => {
    const [skonto, full] = text(layout({ ...paper(1), blocks: [{ due: [["Zahlbar bis 06.01.2027 mit 12,75 % Skonto", "9.876.543,21"], ["Zahlbar bis 13.01.2027 ohne Abzug", "999,00"]] }] }, house, "", "d")[0]!).filter((l) => l.startsWith("Zahlbar"));
    expect(skonto).toMatch(/^Zahlbar bis 06\.01\.2027 mit 12,75 % Skonto \.{4} 9\.876\.543,21 EUR$/); expect(full).toMatch(/ohne Abzug \.+ +999,00 EUR$/); expect(full).toHaveLength(skonto!.length); expect(skonto!.length).toBeLessThanOrEqual(WIDTH);
  });
  it("setzt in der Vorgabe Titel und Kopfdaten neben das Fenster, den Rest in eine Leiste und führt nichts mit Punkten", () => {
    const refs: [string, string][] = [["Rechnung", "4100001"], ["Datum", "30.12.2026"], ["Kunden-Nr.", "10001"], ["Leistung", "29.12.2026"], ["Ihre Bestellung", "B-77"], ["Bearbeiter", "Kim Petersen"], ["Ihre USt-Id", "DE999999999"], ["Anwender", "Eine Abteilung mit wirklich langem Namen und Kostenstelle 4711"]];
    const page = layout({ ...paper(2), number: "4100001", refs, blocks: [paper(2).blocks[0]!, { sums: [{ label: "Netto", value: "84,03" }, { label: "GESAMT", value: "100,00", strong: true }] }, { head: "Zahlung" }, { facts: [["Bank", "Musterbank"], ["Verwendung", "4100001"]] }, { due: [["Zahlbar bis 06.01.2027 mit 2 % Skonto", "98,00"], ["Zahlbar bis 13.01.2027 ohne Abzug", "100,00"]] }, { tear: "ZAHLUNGSABSCHNITT", facts: [["IBAN", "DE02"], ["Betrag EUR", "100,00"]] }] }, house)[0]!.map(parse), rows = page.map((l) => l.text), find = (x: RegExp) => rows.findIndex((l) => x.test(l));
    const title = find(/^ {40}RECHNUNG$/); expect(page[title]!.big).toBe(TITLED); expect(TITLED).toBeLessThan(BIGGER);
    // Die Nummer steht groß unter dem Titel, alle Angaben darunter rechts in einem Block
    expect(page[title + 2]).toMatchObject({ big: TITLED }); expect(rows[title + 2]!.trim()).toBe("4100001"); const line = "-".repeat(39), block = rows.slice(title + 3).map((l) => l.slice(40)), end = block.indexOf(line, 1); expect(block[0]).toBe(line);
    expect(block.slice(1, end)).toEqual(["Datum ..........: 30.12.2026", "Kunden-Nr. .....: 10001", "Leistung .......: 29.12.2026", "Ihre Bestellung : B-77", "Bearbeiter .....: Kim Petersen", "Ihre USt-Id ....: DE999999999", "Anwender .......: Eine Abteilung mit", "                  wirklich langem Namen", "                  und Kostenstelle 4711"]);
    expect(page.find((l) => /Nummer 1/.test(l.text))!.bold).toBe(true); expect(page.find((l) => /Zweite Zeile/.test(l.text))!.bold).toBe(false);
    const total = find(/GESAMT/); expect([rows[total - 1], rows[total + 1]]).toEqual(["=".repeat(WIDTH), "=".repeat(WIDTH)]);
    const due = rows.filter((l) => l.startsWith("Zahlbar")); expect(new Set(due.map((l) => l.length)).size).toBe(1);
    expect(rows.join("\n")).toContain("--- Zahlung ---"); expect(rows.filter((l) => /\. \. /.test(l))).toEqual([]);
  });
  it("setzt Service- und Annahmeschein zum Ausfüllen auf ein Blatt, leer und mit bekannten Angaben", () => {
    const filled = serviceForm({ number: "7000053", address: ["Beispiel GmbH", "Am Kai 2", "20457 Hamburg"], phone: "040 1", device: "Notebook", serial: "SN-1", billing: "warranty", task: "Startet nicht", points: ["Sichtprüfung", "Lüfter reinigen"] });
    for (const [p, known] of [[serviceForm(), false], [intakeForm(), false], [filled, true]] as const) for (const kind of ["e"] as const) {
      const pages = layout(p, house, "", kind), rows = text(pages[0]!), all = rows.join("\n");
      expect(pages, `${p.title} ${kind}`).toHaveLength(1); for (const l of rows) expect(l.length).toBeLessThanOrEqual(WIDTH);
      expect(all).toMatch(/Unterschrift Kunde/); expect(all.includes("[X]")).toBe(known);
      // Alle Striche einer leeren Tabelle stehen untereinander
      const bars = (l: string) => [...l].flatMap((c, i) => (c === "|" || c === "+" ? [i] : [])).join(), frame = rows.filter((l) => /^[|+]/.test(l)); expect(new Set(frame.map(bars)).size).toBe(p.title === "Serviceschein" ? 2 : 0);
    }
    const all = text(layout(filled, house)[0]!).join("\n"); expect(all).toContain("Kunde ...: Beispiel GmbH"); expect(all).toContain("[X] Garantie"); expect(all).toContain("[ ] Lüfter reinigen");
  });
  it("zeigt den Firmennamen groß und unverzerrt", () => {
    const raw = Buffer.from(pdf(layout(paper(1), house), "x")).toString("latin1"), size = Number(/\/F1 ([\d.]+) Tf/.exec(raw)![1]);
    expect(Number(/\/F3 ([\d.]+) Tf [\d.]+ [\d.]+ Td \(Muster IT-Service\)/.exec(raw)![1]) / size).toBeCloseTo(BIGGER, 2); expect(raw).not.toContain("200 Tz");
  });
  it("druckt nur Zeichen, die der Drucker kennt", () => {
    expect(plain("„Ä“ – 5 €\u001b[2J…")).toBe('"Ä" - 5 EUR?[2J...');
    expect(encode850("Ää€")).toEqual([0x8e, 0x84, 0x3f]);
  });
  it("lässt Kopf und Strichcode nicht überlappen und die Ruhezone frei", () => {
    const [page] = layout({ ...paper(1), title: "Auftragsbestätigung" }, { ...house, name: "Ein sehr langer Firmenname für einen IT-Dienstleister mit Zusatz und Standort GmbH & Co. KG" });
    const rows = page!.map(parse), code = rows[0]!.codes[0]!, modules = barcode(code.value)!.reduce((a, b) => a + b, 0);
    expect(code.value).toBe("RE-2026-00017");
    // zwei Spalten Ruhezone sind zehn Module
    for (const r of rows.slice(0, code.rows)) expect([...r.text.trimEnd()].length).toBeLessThanOrEqual(code.col - 2);
    expect(code.col * 5 + modules + 10).toBeLessThanOrEqual(WIDTH * 5);
    expect(rows[code.rows]!.text).toMatch(/ {2}RE-2026-00017$/);
  });
});

describe("Strichcode", () => {
  it("steht im PDF als Rechtecke mit dem Muster aus Code 128", () => {
    const [bars] = rectsOf(pdf(layout(paper(1), house), "Rechnung")), module = bars![0]!.w / 2;
    expect(widths(bars!, module)).toEqual(code128("RE-2026-00017"));
    expect(module * 25.4 / 72).toBeGreaterThanOrEqual(0.33); expect(bars![0]!.h * 25.4 / 72).toBeGreaterThanOrEqual(10); expect(bars![0]!.h * 25.4 / 72).toBeLessThanOrEqual(12.5);
  });
  it("steht auf der Kommissionierliste bei jeder Position", () => {
    const list: Paper = { title: "Kommissionierliste", number: "LS-1", refs: [], blocks: [{ table: [{ title: "Ort", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }], rows: Array.from({ length: 30 }, (_, i) => ({ cells: ["A1", `Artikel ${i}`], code: `4006381${String(i).padStart(6, "0")}` })) }] };
    const pages = layout(list, house), found = pages.flatMap((p) => p.flatMap((l, y) => parse(l).codes.filter((c) => c.rows).map((c) => ({ ...c, y })))).slice(1);
    expect(found.map((c) => c.value)).toEqual(Array.from({ length: 30 }, (_, i) => `4006381${String(i).padStart(6, "0")}`));
    // kein Strichcode ragt in den Seitenfuß
    for (const c of found) expect(c.y + c.rows).toBeLessThan(LINES - 3);
    expect(rectsOf(pdf(pages, "x")).length).toBeGreaterThan(1);
  });
  it.each([["escp", 39, 3, 3], ["escp9", 1, 1, 2]] as const)("geht mit %s als Punktgrafik an den Drucker", (mode, m, bytes, dots) => {
    const data = [...printerData([["Kopf\x0310:2:LS-7", "zweite", "dritte"]], mode)], at = data.findIndex((b, i) => b === 0x1b && data[i + 1] === 0x2a);
    expect(data.slice(at - 4, at)).toEqual([0x1b, 0x24, 50, 0]); expect(data[at + 2]).toBe(m);
    const count = data[at + 3]! + 256 * data[at + 4]!, columns = Array.from({ length: count }, (_, i) => data.slice(at + 5 + i * bytes, at + 5 + (i + 1) * bytes)), runs: number[] = [];
    let last = -1;
    for (const c of columns) { expect(new Set(c).size).toBe(1); if (c[0] === last) runs[runs.length - 1]! += 1; else { runs.push(1); last = c[0]!; } }
    expect(runs.map((n) => n / dots)).toEqual(code128("LS-7"));
    // zwei Zeilen zu je zwei Durchgängen; danach geht es im normalen Zeilenabstand weiter
    expect(data.filter((b, i) => b === 0x1b && data[i + 1] === 0x2a)).toHaveLength(4);
  });
  it("entfällt im reinen Text, die Nummer bleibt", () => {
    const text = Buffer.from(printerData(layout(paper(1), house), "text")).toString("latin1");
    expect(text).toContain("RE-2026-00017"); expect([...text].every((ch) => ch >= " " || "\n\f\r".includes(ch))).toBe(true);
  });
});

/** Alles, was auf Seite 1 schwarz wird, in Millimetern von links oben; Schrifthöhe großzügig gerechnet */
const inked = (data: Uint8Array) => {
  const s = Buffer.from(data).toString("latin1"), page = /stream\nBT\n([\s\S]*?)\nendstream/.exec(s)![1]!, mm = (v: number) => v * 25.4 / 72, [, x0, y0] = /TL ([\d.]+) ([\d.]+) Td/.exec(page)!.map(Number), out: { text: string; left: number; right: number; top: number; bottom: number }[] = [], pitch = 6.3;
  const add = (text: string, x: number, y: number, w: number) => { const t = text.replace(/\\([\\()])/g, "$1"), from = t.search(/\S/); if (from >= 0) for (const m of t.matchAll(/\S+(?: \S+)*/g)) out.push({ text: m[0], left: mm(x + m.index * w), right: mm(x + (m.index + m[0].length) * w), top: mm(841.89 - y - 8.5), bottom: mm(841.89 - y + 2.5) }); };
  page.split("\nET\n")[0]!.split("\n").filter((l) => l.endsWith("T*")).forEach((l, i) => { const m = /\((.*)\) Tj/.exec(l); if (m) add(m[1]!, x0!, y0! - i * 12.6, pitch); });
  for (const m of page.matchAll(/BT \/F3 ([\d.]+) Tf ([\d.]+) ([\d.]+) Td \((.*)\) Tj ET/g)) add(m[4]!, Number(m[2]), Number(m[3]), Number(m[1]) * 0.602);
  for (const m of page.matchAll(/BT \/F1 [\d.]+ Tf ([\d.]+) ([\d.]+) Td \((.*)\) Tj ET/g)) add(m[3]!, Number(m[1]), Number(m[2]), pitch * 0.6);
  for (const m of page.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/g)) { const [x, y, w, h] = m.slice(1).map(Number) as [number, number, number, number]; out.push({ text: "|", left: mm(x), right: mm(x + w), top: mm(841.89 - y - h), bottom: mm(841.89 - y) }); }
  return { ink: out, marks: [...page.matchAll(/([\d.]+) ([\d.]+) m ([\d.]+) [\d.]+ l S/g)].map((m) => ({ y: mm(841.89 - Number(m[2])), left: mm(Number(m[1])), right: mm(Number(m[3])) })) };
};
describe("Fensterkuvert", () => {
  it.each([["kurz", ["Beispiel GmbH", "Am Kai 2", "20457 Hamburg"], 2], ["lang", ["Beispiel Gesellschaft für Netzwerktechnik und Beratung mbH", "z. Hd. Frau Muster", "Am sehr langen Kai mit langem Namen 212 b", "20457 Hamburg"], 14]] as const)("lässt nur die Anschrift ins Fenster (%s)", (_, address, count) => {
    const p: Paper = { ...paper(20), title: "Rechnungskorrektur", address: [...address], refs: Array.from({ length: count }, (_, i): [string, string] => [`Angabe ${i}`, "ein Wert, der über die Breite hinausgeht und umbricht"]) };
    const { ink, marks } = inked(pdf(layout(p, house), "x", { letter: true })), window = { left: 20, right: 105, top: 45, bottom: 90 };
    const touching = ink.filter((t) => t.left < window.right && t.right > window.left && t.top < window.bottom && t.bottom > window.top).sort((a, b) => a.top - b.top), text = touching.map((t) => t.text).join(" ");
    expect(text).toBe([[house.name, house.street, house.city].join(", "), ...address].join(" ").replace(/\s+/g, " "));
    for (const t of touching) { expect(t.left).toBeGreaterThanOrEqual(24.9); expect(t.right).toBeLessThanOrEqual(window.right); expect(t.top).toBeGreaterThanOrEqual(window.top); expect(t.bottom).toBeLessThanOrEqual(window.bottom); }
    expect(marks.map((m) => Math.round(m.y * 10) / 10)).toEqual([105, 148.5, 210]); for (const m of marks) expect(m.right).toBeLessThan(20);
  });
});

describe("ZUGFeRD", () => {
  const xml = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice>Größe</rsm:CrossIndustryInvoice>', "utf8");
  it("bettet die Datei Byte für Byte ein und kennzeichnet sie", async () => {
    const data = pdf(layout(paper(1), house), "Rechnung 1 & 2", { letter: true, xml }), doc = await PDFDocument.load(data), raw = Buffer.from(data).toString("latin1");
    const spec = doc.catalog.lookup(PDFName.of("AF"), PDFArray).lookup(0, PDFDict), file = spec.lookup(PDFName.of("EF"), PDFDict).lookup(PDFName.of("F")) as PDFRawStream;
    expect(Buffer.from(decodePDFRawStream(file).decode()).equals(xml)).toBe(true);
    expect(spec.get(PDFName.of("AFRelationship"))).toBe(PDFName.of("Alternative")); expect(String(spec.get(PDFName.of("F")))).toBe("(factur-x.xml)");
    for (const x of ["<pdfaid:part>3</pdfaid:part>", "<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>", "<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>", "Rechnung 1 &amp; 2"]) expect(raw).toContain(x);
  });
  it("behauptet ohne Datei nichts", () => { const raw = Buffer.from(pdf(layout(paper(1), house), "x")).toString("latin1"); expect(raw).not.toContain("factur-x"); expect(raw).not.toContain("EmbeddedFile"); });
});

describe("Ausgabe", () => {
  it("setzt die eingebettete Schrift mit fester Breite", () => { const f = subset(asset("mono.ttf"), [65]); expect(Math.round(f.width)).toBe(602); expect(f.data.length).toBeLessThan(60_000); });
  it("bildet Dateinamen nur aus unbedenklichen Zeichen", () => {
    expect(fileName('../../x"; rm -rf ~ & Größe', new Date("2026-12-30T10:11:12.345Z"))).toBe("x-rm-rf-Groesse-20261230101112345.pdf");
    expect(fileName("???", new Date(0))).toMatch(/^Druck-\d+\.pdf$/);
  });
  it("schreibt gültige Sprungmarken und maskiert Klammern", () => {
    const out = Buffer.from(pdf([["(Test) \\ ä"]], "T(1)")).toString("latin1"), xref = Number(/startxref\n(\d+)/.exec(out)![1]);
    expect(out.slice(xref, xref + 4)).toBe("xref"); expect(out).toContain("(\\(Test\\) \\\\ \xe4)");
    [...out.matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => { expect(out.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true); });
  });
  it("prüft die Druckeradresse", () => {
    expect(printerAddress("192.168.0.60")).toEqual({ host: "192.168.0.60", port: 9100 }); expect(printerAddress("drucker:9101")).toEqual({ host: "drucker", port: 9101 });
    for (const bad of ["", "http://x", "a b", "drucker:99999"]) expect(printerAddress(bad)).toBeFalsy();
  });
  it("schickt die Seiten unverändert an den Drucker", async () => {
    const got: Buffer[] = [], server = createServer((c) => { c.on("data", (d) => got.push(d)); });
    await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
    const port = (server.address() as { port: number }).port, data = printerData(layout(paper(3), house));
    await sendToPrinter(`127.0.0.1:${port}`, data); await new Promise((r) => { setTimeout(r, 100); });
    expect(Buffer.concat(got).equals(Buffer.from(data))).toBe(true);
    server.close();
  });
});
