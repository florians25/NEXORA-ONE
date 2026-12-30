import { describe, expect, it } from "vitest";
import { Api } from "../src/api.ts";
import { App, FormView } from "../src/app.ts";
import { signOnHead } from "../src/start.ts";
import { painter } from "../src/tty.ts";
import { cents, discountEntry, entry, freeEntry } from "../src/modules/cash.ts";
import { calculate } from "../src/calculate.ts";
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

describe("Anmeldung und Uhr", () => {
  it("steht in jeder Fenstergröße mittig und zeigt alle Felder", () => {
    for (const [w, h] of [[80, 25], [112, 34], [180, 50], [240, 67]] as const) {
      const app = new App(new Api("http://127.0.0.1:1"), w, h), view = new FormView("Anmeldung", ["E-Mail", "Passwort", "Sicherheitscode"].map((label) => ({ key: label, label })), async () => true, "Anmelden"); view.head = signOnHead("http://127.0.0.1:1"); void app.open(view);
      const rows = app.screen.text().split("\n"), top = rows.findIndex((l) => l.includes("╔")), bottom = rows.findIndex((l) => l.includes("╚")), left = rows[top]!.indexOf("╔"), right = rows[top]!.indexOf("╗"), text = app.screen.text();
      expect(Math.abs(left - (w - 1 - right)), `${w}×${h}`).toBeLessThanOrEqual(1); expect(Math.abs(top - 1 - (h - 3 - bottom)), `${w}×${h}`).toBeLessThanOrEqual(1); expect(rows[bottom]!.indexOf("╝")).toBe(right);
      for (const x of ["E-Mail", "Passwort", "Sicherheitscode", "Enter geht weiter", "NEXORA ONE", "Arbeitsplatz", "Datum", "Uhrzeit"]) expect(text, `${w}×${h}`).toContain(x);
      app.resize(w + 20, h + 4); const after = app.screen.text().split("\n"), y = after.findIndex((l) => l.includes("╔")); expect(Math.abs(after[y]!.indexOf("╔") - (w + 19 - after[y]!.indexOf("╗")))).toBeLessThanOrEqual(1); expect(Math.abs(y - 1 - (h + 1 - after.findIndex((l) => l.includes("╚"))))).toBeLessThanOrEqual(1);
    }
  });
  it("schreibt jede Sekunde nur die Ziffern neu und lässt Eingabe und Schreibmarke stehen", async () => {
    let at = Date.parse("2026-12-30T10:00:41Z"); const out: string[] = [], app = new App(new Api("http://127.0.0.1:1"), 100, 32); app.now = () => new Date(at); app.onDraw = painter((s) => { out.push(s); });
    void app.open(new FormView("Probe", [{ key: "a", label: "Feld" }], async () => true, "Weiter")); for (const c of "Wort") await app.key({ name: c, text: c } as never); app.say("Bleibt stehen.");
    const before = { ...app.screen.cursor }; out.length = 0; at += 1000; app.second();
    expect(app.screen.text()).toContain("30.12.2026 11:00:42"); expect(app.screen.text()).toContain("Wort"); expect(app.screen.text()).toContain("Bleibt stehen."); expect(app.screen.cursor).toEqual(before);
    expect(out).toHaveLength(1); expect(out[0]).not.toContain("?25l"); expect(out[0]!.length).toBeLessThan(90); app.second(); expect(out).toHaveLength(1);
  });
});
