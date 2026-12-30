import { describe, expect, it } from "vitest";
import { cents, discountEntry, entry, freeEntry } from "../src/modules/cash.ts";
import { calculate } from "../src/modules/calc.ts";
import { moment } from "../src/format.ts";
import { parseKeys } from "../src/keys.ts";
import { printerAddress } from "../src/print.ts";
import { fit, wrap } from "../src/screen.ts";

describe("Tasten", () => {
  it("erkennt Funktionstasten von Windows-Konsole, xterm und Linux-Konsole", () => {
    const name = (s: string) => parseKeys(s).map((k) => k.name).join();
    for (const s of ["\x1bOP", "\x1b[11~", "\x1b[[A"]) expect(name(s)).toBe("f1");
    expect(name("\x1b[21~")).toBe("f10"); expect(name("\x1b[24~")).toBe("f12"); expect(name("\x1b[A\x1b[B\r")).toBe("up,down,enter");
    expect(parseKeys("\x1b[1;2R")[0]).toMatchObject({ name: "f3", shift: true });
  });
  it("nimmt einen Scan in einem Stück an, mit Umlauten und Enter", () => { expect(parseKeys("4100006\r").map((k) => k.text ?? k.name).join("")).toBe("4100006enter"); expect(parseKeys("Müß€").map((k) => k.text).join("")).toBe("Müß€"); });
});
describe("Text", () => {
  it("kürzt und füllt genau auf die Breite", () => { expect(fit("abc", 5)).toBe("abc  "); expect(fit("abc", 5, "right")).toBe("  abc"); expect([...fit("Überlänge", 4)]).toHaveLength(4); });
  it("bricht an Wörtern um und teilt nur, was allein zu lang ist", () => { expect(wrap("eins zwei drei", 9)).toEqual(["eins zwei", "drei"]); expect(wrap("x".repeat(12), 5).every((l) => l.length <= 5)).toBe(true); });
});
describe("Eingaben", () => {
  it("rechnet Uhrzeiten auch am Tag der Zeitumstellung richtig um", () => { expect(moment("2026-07-01", "8:30")).toBe("2026-07-01T06:30:00.000Z"); expect(moment("2026-03-29", "0830")).toBe("2026-03-29T06:30:00.000Z"); expect(moment("2026-01-05", "25:00")).toBeNull(); });
  it("liest Menge, freie Position und Betrag", () => {
    expect(entry("3*412001")).toEqual({ quantity: "3", text: "412001" }); expect(entry("1,5 x Kabel")).toEqual({ quantity: "1.5", text: "Kabel" });
    expect(freeEntry("2*12,50 Kleinteile")).toEqual({ quantity: "2", gross: "12.50", name: "Kleinteile" }); expect(freeEntry("12 Kleinteile")).toBeNull(); expect(freeEntry("0,00 Nichts")).toBeNull();
    expect(cents("1.234,56")).toBe("1234.56"); expect(cents("50")).toBe("50.00"); expect(cents("1,234")).toBeNull(); expect(cents("abc")).toBeNull();
  });
  it("unterscheidet Prozent und Euro beim Rabatt", () => {
    expect(discountEntry("10")).toEqual({ percent: "10" }); expect(discountEntry("2,5%")).toEqual({ percent: "2.5" }); expect(discountEntry("5€")).toEqual({ gross: "5.00" }); expect(discountEntry("5", true)).toEqual({ gross: "5.00" });
    expect(discountEntry("0")).toBeNull(); expect(discountEntry("101")).toBeUndefined(); expect(discountEntry("abc")).toBeUndefined();
  });
  it("nimmt nur Druckeradressen im Netz an", () => { expect(printerAddress("192.168.0.50")).toBeTruthy(); expect(printerAddress("drucker.local:9101")).toBeTruthy(); for (const bad of ["a b", "x:99999", "file:///etc", "a;b"]) expect(printerAddress(bad), bad).toBeFalsy(); });
  it("rechnet Punkt vor Strich", () => { expect(calculate("2+3*4")).toBe("14"); expect(calculate("0,1+0,2")).toBe("0.3"); expect(calculate("1/0")).toBeNull(); });
});
