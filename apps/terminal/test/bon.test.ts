import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HUGE, BON_COLUMN, bonDrawing, drawerOf, pulse, slipsOf, type Bon } from "../src/bon.ts";
import { loadConfig, saveConfig } from "../src/config.ts";
import { bonJob } from "../src/direct.ts";
import { Person, startSystem } from "./driver.ts";

const bon: Bon = { title: "Kassenbeleg", lines: [
  { text: "Nordlicht IT-Service", bold: true, big: true, center: true }, { rule: true, double: true }, { text: "Netzwerkkabel Cat 6a geschirmt mit sehr langem Namen für den Umbruch", right: "1.234,56 A" },
  { text: "  2 Stück x 617,28" }, { text: "Summe EUR", right: "1.234,56", bold: true, big: true }, { cells: ["MwSt.", "Netto", "Steuer", "Brutto"], bold: true }, { text: `Prüfwert: ${"Ab3+".repeat(30)}` },
  { text: "TSE-Transaktion 1234567", right: "Signaturzähler 1234567890" }, { barcode: { text: "K1-12", widths: [2, 1, 2, 2, 3] } }, { qr: { size: 3, path: "M0 0h1v1h-1zM1 0h1v1h-1zM2 2h1v1h-1z" }, caption: "TSE-Prüfcode" }] };

describe("Bon über den Druckertreiber", () => {
  it.each([[80, 48], [58, 32]] as const)("bleibt auf %i mm Papier im Druckbereich und verliert nichts", (paper, columns) => {
    const d = bonDrawing(bon, paper), size = (r: (typeof d.rows)[number]) => [...r.text].length * BON_COLUMN * r.size, all = d.rows.map((r) => r.text.trim()).join("").replace(/ /g, "");
    expect(d.width).toBe(columns * BON_COLUMN);
    for (const r of d.rows) { expect(r.x).toBeGreaterThanOrEqual(-0.01); expect(r.x + size(r)).toBeLessThanOrEqual(d.width + 0.01); expect(r.y).toBeLessThan(d.height); }
    for (const b of d.bars) { expect(b.x).toBeGreaterThanOrEqual(-0.01); expect(b.x + b.width).toBeLessThanOrEqual(d.width + 0.01); expect(b.y + b.height).toBeLessThan(d.height); }
    for (const cut of d.breaks) for (const b of d.bars) expect(b.y + 0.01 >= cut || b.y + b.height <= cut + 0.01).toBe(true);
    // Zeilen überdecken sich nicht
    for (const a of d.rows) for (const b of d.rows) if (a !== b && Math.abs(a.y - b.y) < 6) expect(a.x + size(a) <= b.x + 0.01 || b.x + size(b) <= a.x + 0.01).toBe(true);
    for (const word of ["1.234,56A", "Umbruch", "Ab3+".repeat(30), "1234567890", "BRUTTO", "TSE-Prüfcode"]) expect(all.includes(word) || d.rows.some((r) => r.text.replace(/ /g, "").includes(word))).toBe(true);
  });
  it("druckt nur Zeichen und Strichcode, das Logo entfällt, der Endbetrag ist groß", () => {
    const d = bonDrawing({ title: "x", lines: [{ logo: "data:image/png;base64,QUJD" }, { text: "Muster GmbH", bold: true, big: true, center: true }, { text: "Hafenweg 1", center: true }, { rule: true }, { text: "Artikel", right: "EUR", bold: true }, { text: "Kabel", right: "1,00 A" }, { rule: true, double: true }, { text: "Summe EUR", right: "1,00", bold: true, big: true }, { barcode: { text: "K1-12", widths: [2, 1, 2] } }] }, 80);
    expect(d.bars).toHaveLength(2); expect(d.rows.map((r) => r.text.replace(/^([*=-])\1{47}$/, "$1"))).toEqual(["*", "Muster GmbH", "Hafenweg 1", "*", "=", "ARTIKEL", "EUR", "-", "Kabel", "1,00 A", "=", "SUMME EUR", "1,00", "K1-12", "*"]);
    expect(d.rows.find((r) => r.text === "SUMME EUR")!.size).toBe(HUGE);
  });
  it("dankt nur auf einem Verkauf ohne eigenen Fußtext und stellt Menge, Artikelnummer und Rückgeld heraus", () => {
    const sale = (extra: Bon["lines"], after: Bon["lines"] = [], title = "Kassenbeleg_K1-12") => bonDrawing({ title, lines: [{ text: "Muster GmbH", bold: true, big: true, center: true }, { space: true }, ...extra, { text: "  2 Stück x 9,40  Art. 412003" }, { text: "Summe EUR", right: "18,80", bold: true, big: true }, { text: "Bar", right: "20,00" }, { text: "Rückgeld", right: "1,20" }, ...after, { barcode: { text: "K1-12", widths: [2, 1, 2] } }] }, 80).rows.map((r) => r.text);
    const plain = sale([]), thanks = (rows: string[]) => rows.some((x) => x.startsWith("Vielen Dank"));
    expect(thanks(plain)).toBe(true); expect(plain).toEqual(expect.arrayContaining(["  2 Stück x 9,40         Art. 412003", "GEGEBEN BAR", "RÜCKGELD", "1,20"]));
    for (const text of ["STORNO", "RÜCKGABE", "Vorgang abgebrochen"]) expect(thanks(sale([{ text, bold: true, center: true }])), text).toBe(false);
    expect(thanks(sale([], [{ text: "Bis bald", center: true }]))).toBe(false); expect(thanks(sale([], [], "Kaufzettel_1"))).toBe(false);
  });
  it("druckt Coupons unter dem Bon mit Trennzeile oder je als eigenen Auftrag, damit der Drucker dazwischen schneidet", () => {
    const code = (text: string) => ({ barcode: { text, widths: [2, 1, 2] } }), sale: Bon["lines"] = [{ text: "Muster GmbH", bold: true, big: true, center: true }, { rule: true }, { text: "Summe EUR", right: "18,80", bold: true, big: true }, code("K1-12"), { text: "TSE-Prüfcode" }], coupon: Bon["lines"] = [{ rule: true, double: true }, { text: "10 % Rabatt", bold: true, big: true, center: true }, code("9712345678901234")];
    const rows = (b: Bon) => bonDrawing(b, 80).rows.map((r) => r.text), under: Bon = { title: "Kassenbeleg_K1-12", lines: [...sale, { space: true }, { text: "- - - - hier abtrennen - - - -", center: true }, { space: true }, ...coupon] };
    expect(slipsOf(under)).toHaveLength(1); const text = rows(under);
    // Der Dank gehört zum Beleg, nicht auf den Coupon; die TSE-Angaben bleiben vor der Trennzeile
    expect(text.findIndex((x) => x.startsWith("Vielen Dank"))).toBeLessThan(text.indexOf("K1-12")); expect(text.indexOf("TSE-Prüfcode")).toBeLessThan(text.findIndex((x) => x.includes("hier abtrennen"))); expect(text.some((x) => x.includes("10 % RABATT"))).toBe(true);
    const apart = slipsOf({ title: "Kassenbeleg_K1-12", lines: [...sale, { cut: true }, ...coupon, { cut: true }, ...coupon] });
    expect(apart.map((b) => b.title)).toEqual(["Kassenbeleg_K1-12", "Coupon_K1-12", "Coupon_K1-12"]); expect(apart[0]!.lines).toEqual(sale); expect(rows(apart[1]!)).toContain("9712345678901234"); expect(rows(apart[1]!).some((x) => x.startsWith("Vielen Dank"))).toBe(false);
  });
  it("fasst Felder des QR-Codes zu Balken zusammen", () => { const d = bonDrawing({ title: "x", lines: [bon.lines.at(-1)!] }, 80); expect(d.bars).toHaveLength(2); expect(d.bars[0]!.width).toBeCloseTo(2 * d.bars[1]!.width, 5); });
  it("gibt dem Drucker Maße, Text und Balken nur in ASCII", () => {
    const text = bonJob(bonDrawing({ title: "x", lines: [{ logo: "data:image/png;base64,QUJD" }, ...bon.lines] }, 80), "Bon", { printer: "Star TSP143" }), lines = text.trimEnd().split("\n");
    expect(/^[\x20-\x7e\n]+$/.test(text)).toBe(true); expect(lines.filter((l) => l.startsWith("S 204.000 "))).toHaveLength(1); expect(lines.filter((l) => l === "P")).toHaveLength(1);
    const known = new Set(lines.filter((l) => l.startsWith("G ")).map((l) => l.split(" ")[1])); for (const l of lines.filter((x) => x.startsWith("T "))) for (const key of l.split(" ").slice(6)) expect(known.has(key)).toBe(true);
  });
  it("kennt die Schublade von Epson und Star", () => {
    for (const name of ["Star TSP100 Cutter (TSP143)", "TSP654", "star mC-Print3"]) expect(drawerOf(name)).toBe("star");
    for (const name of ["EPSON TM-T20III Receipt", "Bondrucker", "Starterkasse"]) expect(drawerOf(name)).toBe("epson");
    expect([...pulse("star")]).toEqual([7]); expect([...pulse("epson")]).toEqual([27, 112, 0, 25, 250]); expect(pulse("none")).toHaveLength(0);
  });
});

// Ohne Windows gehen die fertigen Druckdaten roh an den Drucker; ein Ersatz für lp schreibt sie in eine Datei
describe.skipIf(process.platform === "win32")("Bondrucker am Rechner einrichten", () => {
  let s: Awaited<ReturnType<typeof startSystem>>, p: Person, bin: string, path: string | undefined;
  const sell = async () => { await p.press("5,00 Kleinteil", "ENTER", "ENTER", "F10", "10", "ENTER"); };
  beforeAll(async () => {
    s = await startSystem(); path = process.env.PATH; bin = join(s.dir, "bin"); mkdirSync(bin);
    writeFileSync(join(bin, "lpstat"), "#!/bin/sh\necho Epson_TM_T20\n"); writeFileSync(join(bin, "lp"), `#!/bin/sh\n[ -e "${bin}/aus" ] && exit 1\necho "$@" > "${bin}/args"\ncat > "${bin}/daten"\n`); for (const f of ["lp", "lpstat"]) chmodSync(join(bin, f), 0o755);
    process.env.PATH = `${bin}:${path}`; saveConfig({ printer: undefined, bonPrinter: undefined }); p = new Person(s.url, 110, 36); await p.signIn("inhaber@nordlicht.example");
  }, 120_000);
  afterAll(async () => { process.env.PATH = path; await s?.stop(); });
  it("wählt den Drucker aus, öffnet die Schublade und druckt den Bon", async () => {
    await p.press("41", "ENTER"); if (p.text.includes("für heute öffnen")) await p.press("j"); p.see("ÜBUNGSBETRIEB");
    await p.press("F12"); await p.choose("Bondrucker"); p.see("nicht eingerichtet"); await p.choose("Epson_TM_T20"); p.see("80 mm", "Am Epson-Drucker"); await p.press("F10");
    expect(loadConfig()).toMatchObject({ bonPrinter: "Epson_TM_T20", bonWidth: 80, drawer: "epson" });
    await p.press("F12"); await p.choose("Schublade"); p.see("Schublade geöffnet"); expect([...readFileSync(join(bin, "daten"))]).toEqual([27, 112, 0, 25, 250]); expect(readFileSync(join(bin, "args"), "utf8")).toBe("-d Epson_TM_T20 -o raw\n");
    await sell(); await p.press("j"); p.see("Bon gedruckt");
    const data = readFileSync(join(bin, "daten")); expect(data.includes(Buffer.from([27, 112, 0, 25, 250]))).toBe(true); expect(data.toString("latin1")).toContain("Summe EUR");
  });
  it("sagt klar, wenn der Drucker nicht druckt; der Beleg bleibt gebucht", async () => {
    writeFileSync(join(bin, "aus"), ""); rmSync(join(bin, "daten")); await sell(); await p.press("j");
    p.see("Der Beleg ist gespeichert"); expect(existsSync(join(bin, "daten"))).toBe(false);
  });
});
