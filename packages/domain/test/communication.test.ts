import { describe, expect, test } from "vitest";
import { CUSTOMER_NOTICES, detectFileType, htmlToText, MAIL_TEMPLATES, renderBody, renderTemplate, safeFileName, singleLine, stripQuote, validateTemplate } from "../src/index.ts";

describe("Vorlagen", () => {
  test("Mitgelieferte Texte sind gültig", () => {
    for (const t of MAIL_TEMPLATES) for (const language of ["de", "en"] as const) expect([t.key, validateTemplate(t.key, t[language])]).toEqual([t.key, []]);
  });
  test("Platzhalter werden ersetzt, nie ausgeführt oder erneut ausgewertet", () => {
    expect(renderTemplate("{{a}} {{ b }} {{toString}} {{__proto__}}", { a: "{{b}}", b: "$& $1" })).toBe("{{b}} $& $1  ");
    expect(singleLine("Hallo\r\nBcc: x@y.de")).toBe("Hallo Bcc: x@y.de");
    for (const bad of ["{{x", "x}}", "{{#if a}}", "{{ticket.number.length}}"]) expect(validateTemplate("customer_status", { subject: "x", body: bad })).toEqual([{ field: "body", code: "PLACEHOLDER_UNKNOWN" }]);
    expect(validateTemplate("account_link", { subject: "x", body: "ohne" })).toEqual([{ field: "body", code: "PLACEHOLDER_MISSING" }]);
  });
});

describe("Meldungen an Kunden", () => {
  test("je Meldung eine Vorlage für Kunden, ohne Platzhalter für Kosten außer der Summe des Voranschlags", () => {
    for (const key of CUSTOMER_NOTICES) {
      const template = MAIL_TEMPLATES.find((t) => t.key === `customer_${key}`)!;
      expect([key, template.audience]).toEqual([key, "customer"]);
      expect(template.placeholders.filter((p) => /total|price|cost|actor/.test(p))).toEqual(key === "repair_estimate" ? ["estimate.total"] : []);
    }
  });
  test("ein Absatz aus nur einem leeren Platzhalter entfällt, sonst bleibt alles stehen", () => {
    expect(renderBody("a\n\n{{x}}\n\n{{y}}\n\nb", { x: "", y: "" })).toBe("a\n\nb");
    expect(renderBody("a\n\n{{x}}\n\nb {{y}}", { x: "z", y: "" })).toBe("a\n\nz\n\nb ");
    expect(renderBody("a\n{{x}}\n\nb", { x: "" })).toBe("a\n\n\nb");
  });
});

describe("Eingehende Texte", () => {
  test("HTML wird zu Text; Skripte und Formate entfallen", () => {
    expect(htmlToText("<style>p{}</style><p>Gr&uuml;&szlig;e &lt;b&gt;<br>Zeile&#160;2</p><script>alert(1)</script><!-- x --><ul><li>a</li></ul>")).toBe("Grüße <b>\nZeile\u00a02\n- a");
    expect(htmlToText("a<script>nie beendet")).toBe("a");
    expect(htmlToText("&#xD800;&#1114112;x")).toBe("x");
  });
  test("Zitierter Verlauf wird abgeschnitten, eigener Text bleibt", () => {
    expect(stripQuote("Danke\n\nAm 1. Mai schrieb A <a@b.de>:\n> alt")).toBe("Danke");
    expect(stripQuote("Ok\n> --- Bitte oberhalb dieser Zeile antworten / x\n> alt")).toBe("Ok");
    expect(stripQuote("Ok\r\n\r\nVon: A\r\nGesendet: heute\r\nalt")).toBe("Ok");
    expect(stripQuote("> nur Zitat")).toBe("> nur Zitat");
    expect(stripQuote("Am Montag kommt der Techniker.\nPasst das?")).toBe("Am Montag kommt der Techniker.\nPasst das?");
  });
  test("Bösartig lange Eingaben bleiben schnell", () => {
    const start = Date.now();
    for (const text of ["<".repeat(200_000), "> ".repeat(100_000), "-".repeat(200_000), "\n".repeat(200_000), `Am ${"x ".repeat(100_000)}`, "<!--".repeat(50_000), "<script>".repeat(25_000)]) { htmlToText(text); stripQuote(text); }
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe("Dateien", () => {
  const b = (text: string) => new TextEncoder().encode(text);
  test("Endung und Inhalt müssen zusammenpassen", () => {
    expect(detectFileType("a.PDF", b("%PDF-1.7"))).toBe("application/pdf");
    expect(detectFileType("a.docx", new Uint8Array([0x50, 0x4b, 3, 4]))).toContain("wordprocessingml");
    expect(detectFileType("a.txt", b("Grüße"))).toBe("text/plain");
    expect(detectFileType("a.txt", new Uint8Array([0xff, 0xfe, 65, 0]))).toBe("text/plain");
    for (const [name, content] of [["a.pdf", "PK"], ["a.exe", "MZ"], ["a.html", "<p>"], ["a.pdf.js", "%PDF-"], ["constructor", "x"], ["a.txt", "MZ"]] as const) expect([name, detectFileType(name, b(content))]).toEqual([name, null]);
  });
  test("Dateinamen verlieren Pfade, Steuer- und Richtungszeichen", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\x\\a\u202Egnp.exe")).toBe("agnp.exe");
    expect(safeFileName("...")).toBe("datei");
    expect(safeFileName(`${"ä".repeat(400)}.pdf`)).toBe(`${"ä".repeat(150)}.pdf`);
  });
});
