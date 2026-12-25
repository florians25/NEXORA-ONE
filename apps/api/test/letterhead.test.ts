import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PLAIN_STYLE, type Issuer } from "../src/modules/form.ts";
import { readLogo } from "../src/modules/letterhead.ts";
import { renderSalesDocument, type SalesPdf } from "../src/modules/sales/pdf.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const L = "/api/v1/letterhead", LOGO = readFileSync(new URL("../assets/demo-logo.png", import.meta.url));
const hasPdftotext = spawnSync("pdftotext", ["-v"]).status === 0;
let sys: TestSystem, owner: TestClient, technician: TestClient, sued: TestClient, mara: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, technician, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());
const etag = (version: number) => ({ "if-match": `W/"${version}"` });
const send = (by: TestClient, file: Buffer, version: number) => by.raw("POST", `${L}/logo`, { payload: file, headers: { "content-type": "application/octet-stream", ...etag(version) } });
const read = (pdf: Buffer) => {
  const file = join(tmpdir(), `form-${randomUUID()}.pdf`);
  writeFileSync(file, pdf);
  try { return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).split("\f").slice(0, -1).map((page) => page.replace(/\s+/g, " ")); } finally { rmSync(file); }
};

test("Vorgaben ohne Zeile, Änderung nur mit Recht und ETag, getrennt je Mandant", async () => {
  expect((await sued.get(L)).body).toEqual({ accent: "#1f3a5f", foldMarks: true, signatureFields: true, logoSha256: null, version: 0 });
  expect((await sued.get(`${L}/logo`)).status).toBe(404);
  expect((await sued.call("PATCH", L, { accent: "#AA0000" })).status).toBe(428);
  expect((await sued.call("PATCH", L, { accent: "rot" }, etag(0))).status).toBe(400);
  const first = await sued.call("PATCH", L, { accent: "#AA0000", foldMarks: false }, etag(0));
  expect([first.status, first.body]).toMatchObject([200, { accent: "#aa0000", foldMarks: false, signatureFields: true }]);
  expect((await sued.call("PATCH", L, { foldMarks: true }, etag(0))).status).toBe(412);
  expect((await owner.get(L)).body).toMatchObject({ accent: "#0f4c81", foldMarks: true, logoSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect((await technician.call("PATCH", L, { foldMarks: false }, etag(1))).status).toBe(403);
  expect((await mara.get(L)).status).toBe(403);
});

test("Logo: Inhalt entscheidet, beschädigte und ungeeignete Bilder werden abgelehnt, Bilddaten bleiben dem Protokoll fern", async () => {
  const { version } = (await sued.get(L)).body, broken = Buffer.from(LOGO);
  broken.fill(0, 60, 4000);
  for (const file of [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), broken]) expect([(await send(sued, file, version)).statusCode]).toEqual([422]);
  // JPEG-Kopf mit vier Farbkanälen (CMYK) beziehungsweise zu großen Maßen
  const jpeg = (channels: number, edge: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, edge >> 8, edge & 255, edge >> 8, edge & 255, channels, 0, 0, 0, 0, 0, 0]);
  expect(readLogo(jpeg(3, 100))).toBe("image/jpeg");
  expect(() => readLogo(jpeg(4, 100))).toThrow();
  expect(() => readLogo(jpeg(3, 9000))).toThrow();
  const done = await send(sued, LOGO, version);
  expect([done.statusCode, done.json().logoSha256]).toEqual([200, expect.any(String)]);
  const back = await sued.raw("GET", `${L}/logo`);
  expect([back.headers["content-type"], back.rawPayload.equals(LOGO)]).toEqual(["image/png", true]);
  const log = JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'letterhead'")).rows);
  expect(log).toContain(done.json().logoSha256);
  expect(log).not.toContain('"logo"');
  const gone = await sued.call("DELETE", `${L}/logo`, undefined, etag(done.json().version));
  expect([gone.status, gone.body.logoSha256]).toEqual([200, null]);
});

test("Neues Briefpapier ändert festgeschriebene Belege nicht", async () => {
  const id = (await sys.owner.query("SELECT f.id FROM sales_file f JOIN tenant t ON t.id = f.tenant_id WHERE t.name LIKE 'Nordlicht%' LIMIT 1")).rows[0].id as string, url = `/api/v1/sales/files/${id}/pdf`;
  const before = (await owner.raw("GET", url)).rawPayload, { version } = (await owner.get(L)).body;
  expect((await owner.call("PATCH", L, { accent: "#b45309" }, etag(version))).status).toBe(200);
  expect((await owner.raw("GET", url)).rawPayload.equals(before)).toBe(true);
  const sample = await owner.raw("GET", `${L}/preview.pdf`);
  expect(sample.statusCode).toBe(200);
  if (hasPdftotext) expect(read(sample.rawPayload).join(" ")).toMatch(/Angebot – Entwurf MUSTER.*Gesamtbetrag 1\.190,00 €.*Seite 1 von 1.*IBAN/);
});

test.skipIf(!hasPdftotext)("Mehrseitiger Beleg: Übertrag, wiederholter Tabellenkopf, Folgekopf und Fußzeile auf jeder Seite", async () => {
  const issuer: Issuer = { name: "Probe GmbH", addition: "", street: "Weg 1", postalCode: "20457", city: "Hamburg", country: "DE", vatId: "DE123456788", taxNumber: "", number: "", email: "", phone: "", contactName: "", contactPhone: "", contactEmail: "", legalFooter: "Amtsgericht Hamburg", iban: "DE02120300000000202051", bic: "", bankName: "Demobank", holder: "", creditorId: "" };
  const item = { kind: "item" as const, number: "", description: "", quantity: "1", unit: "Stk", unitPrice: "10.10", discountPercent: "0", net: "10.10", optional: false, selected: false, bundle: "" };
  const content: SalesPdf = {
    kind: "quote", estimate: false, number: "AN-7", draft: false, createdAt: new Date(), title: "Viele Positionen", intro: "", closing: "", customerReference: "", documentDate: "2026-12-25", validUntil: "2027-01-31", deliveryDate: null, paymentTerm: "14 Tage", owner: "", discountPercent: "0",
    totals: { subtotal: "606.00", discount: "0", net: "606.00", taxes: [], tax: "0", gross: "606.00", optional: "0" }, tenant: { name: issuer.name, address: "", phone: "", email: "", timeZone: "Europe/Berlin", issuer, style: PLAIN_STYLE },
    partner: { name: "Κατάστημα Łódź", addition: "", contact: "", customerNumber: null, address: ["Weg 2"], site: "" }, items: Array.from({ length: 60 }, (_, i) => ({ ...item, name: `Gerät ${i + 1}` })),
  };
  const pages = read(await renderSalesDocument(content));
  expect(pages.length).toBeGreaterThan(2);
  expect(pages[0]).toContain("Κατάστημα Łódź");
  pages.forEach((text, i) => {
    expect(text).toMatch(new RegExp(`Seite ${i + 1} von ${pages.length}.*USt-IdNr\\. DE123456788`));
    if (i) expect(text).toMatch(/^ ?Angebot AN-7 · Probe GmbH/);
  });
  // Übertrag am Seitenende gleicht dem am Seitenanfang und zählt genau die gedruckten Positionen
  for (let i = 0; i + 1 < pages.length; i++) {
    const end = /Übertrag ([\d.,]+) € Erstellt/.exec(pages[i]!)?.[1], printed = pages.slice(0, i + 1).join(" ").match(/Gerät \d+/g)!.length;
    if (!end) continue;
    expect(pages[i + 1]).toMatch(new RegExp(`Pos\\. Leistung .*Betrag Übertrag ${end.replace(".", "\\.")} €`));
    expect(end).toBe(`${Math.floor((printed * 1010) / 100)},${String((printed * 1010) % 100).padStart(2, "0")}`);
  }
  expect(pages[0]).toMatch(/Übertrag/);
  expect(pages.at(-1)).toMatch(/Gesamtbetrag 606,00 €.*Wir nehmen das Angebot AN-7 an\..*Unterschrift/);
  expect(read(await renderSalesDocument({ ...content, tenant: { ...content.tenant, style: { ...PLAIN_STYLE, signatureFields: false } } })).at(-1)).not.toMatch(/Unterschrift/);
});
