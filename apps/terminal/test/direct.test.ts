import { describe, expect, it } from "vitest";
import { asset } from "../src/assets.ts";
import { job, SOURCE } from "../src/direct.ts";
import { outlines } from "../src/font.ts";
import { barcode, layout, type Paper } from "../src/forms.ts";

const house = { name: "Nordlicht IT-Service", street: "Hafenstraße 1", city: "20457 Hamburg", phone: "", email: "" };
const paper: Paper = { title: "Rechnung", number: "4100012", address: ["Bäckerei Lindental", "14467 Potsdam"], refs: [["Datum", "30.12.2026"]], blocks: [{ text: "Größe" }] };

describe("Direkter Druck", () => {
  it("liest Umrisse aus der Schrift, auch zusammengesetzte Zeichen", () => {
    const { units, glyph } = outlines(asset("mono.ttf")), at = (c: string) => glyph(c.codePointAt(0)!);
    expect(units).toBe(2048); expect(at(" ")).toEqual([]);
    expect(at("i")).toHaveLength(2); expect(at("o")).toHaveLength(2); expect(at("ä")).toHaveLength(at("a").length + 2);
    for (const c of "aßÄ%@") for (const ring of at(c)) {
      expect((ring.length - 2) % 4).toBe(0); expect(ring.slice(-2)).toEqual(ring.slice(0, 2)); // jede Kontur ist geschlossen
      for (const v of ring) expect(Math.abs(v)).toBeLessThan(units * 1.2);
    }
  });
  it("schickt Buchstaben, Strichcode und Falzmarken an festen Stellen und nur in ASCII", () => {
    const pages = layout(paper, house, "30.12.2026 21:00", "d"), text = job(pages, "Rechnung", { printer: "Büro & Lager; \"1\"", letter: true }), lines = text.trimEnd().split("\n"), count = (k: string) => lines.filter((l) => l.startsWith(`${k} `)).length;
    expect(/^[\x20-\x7e\n]+$/.test(text)).toBe(true);
    expect(lines.filter((l) => l === "P")).toHaveLength(pages.length); expect(count("L")).toBe(3); expect(count("R")).toBe(Math.ceil(barcode("4100012")!.length / 2));
    expect(Buffer.from(lines.find((l) => l.startsWith("D "))!.slice(2), "base64").toString()).toBe("Büro & Lager; \"1\"");
    // Jeder benutzte Buchstabe ist vorher genau einmal beschrieben
    const known = lines.filter((l) => l.startsWith("G ")).map((l) => l.split(" ")[1]!);
    expect(new Set(known).size).toBe(known.length);
    for (const l of lines.filter((x) => x.startsWith("T "))) { const p = l.split(" "); for (const key of p.slice(6)) expect(known).toContain(key); expect(Number(p[1])).toBeGreaterThan(0); expect(Number(p[1]) + (p.length - 6) * Number(p[5])).toBeLessThan(596); expect(Number(p[2])).toBeLessThan(842); }
    // Die Anschrift liegt im Fenster nach DIN 5008: 20 bis 105 mm von links, 45 bis 90 mm von oben
    const name = lines.find((l) => l.startsWith("T ") && l.endsWith([..."Bäckerei"].map((c) => `0:${c.codePointAt(0)}`).join(" ")))!.split(" ").map(Number);
    expect(name[1]! / 72 * 25.4).toBeCloseTo(25, 0); expect(name[2]! / 72 * 25.4).toBeGreaterThan(45); expect(name[2]! / 72 * 25.4).toBeLessThan(90);
  });
  it("passt in eine Befehlszeile von Windows", () => { expect(Buffer.from(SOURCE, "utf16le").toString("base64").length).toBeLessThan(30_000); expect(SOURCE).not.toContain("\n'@"); });
});
