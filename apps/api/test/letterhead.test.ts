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
  expect((await sued.get(L)).body).toEqual({ accent: "#1f3a5f", foldMarks: true, signatureFields: true, fax: "", website: "", logoSha256: null, version: 0 });
  expect((await sued.get(`${L}/logo`)).status).toBe(404);
  expect((await sued.call("PATCH", L, { accent: "#AA0000" })).status).toBe(428);
  expect((await sued.call("PATCH", L, { accent: "rot" }, etag(0))).status).toBe(400);
  const first = await sued.call("PATCH", L, { accent: "#AA0000", foldMarks: false }, etag(0));
  expect([first.status, first.body]).toMatchObject([200, { accent: "#aa0000", foldMarks: false, signatureFields: true }]);
  expect((await sued.call("PATCH", L, { foldMarks: true }, etag(0))).status).toBe(412);
  const contact = await sued.call("PATCH", L, { fax: " 0711 12 ", website: "www.suedwind.example" }, etag(first.body.version));
  expect([contact.status, contact.body]).toMatchObject([200, { fax: "0711 12", website: "www.suedwind.example", accent: "#aa0000" }]);
  expect((await sued.call("PATCH", L, { website: "x".repeat(101) }, etag(contact.body.version))).status).toBe(400);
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
  if (hasPdftotext) expect(read(sample.rawPayload).join(" ")).toMatch(/ANGEBOT – ENTWURF.*Gesamtpreis Brutto 1\.190,00 €/);
});

test.skipIf(!hasPdftotext)("Mehrseitiger Beleg: Übertrag, Kopf, Infokasten, Strichcode und Fuß auf jeder Seite", async () => {
  const issuer: Issuer = { name: "Probe GmbH", addition: "", street: "Weg 1", postalCode: "20457", city: "Hamburg", country: "DE", vatId: "DE123456788", taxNumber: "", number: "", email: "", phone: "", contactName: "", contactPhone: "", contactEmail: "", legalFooter: "Amtsgericht Hamburg", iban: "DE02120300000000202051", bic: "", bankName: "Demobank", holder: "", creditorId: "" };
  const item = { kind: "item" as const, number: "", description: "", quantity: "1", unit: "Stk", unitPrice: "10.10", discountPercent: "0", net: "10.10", taxClass: "standard" as const, optional: false, selected: false, bundle: "" };
  const content: SalesPdf = {
    kind: "quote", estimate: false, number: "AN-7", draft: false, createdAt: new Date(), title: "Viele Positionen", intro: "", closing: "", customerReference: "", documentDate: "2026-12-25", validUntil: "2027-01-31", deliveryDate: null, paymentTerm: "14 Tage", owner: "", discountPercent: "0", smallBusiness: false,
    totals: { subtotal: "606.00", discount: "0", net: "606.00", taxes: [], tax: "0", gross: "606.00", optional: "0" }, tenant: { closings: {}, name: issuer.name, address: "", phone: "", email: "", timeZone: "Europe/Berlin", issuer, style: PLAIN_STYLE },
    partner: { name: "Κατάστημα Łódź", addition: "", contact: "", customerNumber: null, address: ["Weg 2"], site: "" }, items: Array.from({ length: 60 }, (_, i) => ({ ...item, name: `Gerät ${i + 1}` })),
  };
  const pages = read(await renderSalesDocument(content));
  expect(pages.length).toBeGreaterThan(2);
  pages.forEach((text, i) => {
    // Kopf, Infokasten und Fuß stehen vollständig auf jeder Seite
    for (const part of ["Probe GmbH | Weg 1 | 20457 Hamburg", "Κατάστημα Łódź", "ANGEBOT", "AN-7", `${i + 1} von ${pages.length}`, "Angebots Nr: AN-7", "USt-IdNr.:", "DE123456788"]) expect(text).toContain(part);
  });
  // Zwischensumme gleicht dem Übertrag der Folgeseite und zählt genau die gedruckten Positionen
  const money = (cents: number) => `${String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+$)/g, ".")},${String(cents % 100).padStart(2, "0")}`;
  let turns = 0;
  for (let i = 0; i + 1 < pages.length; i++) {
    const end = /Zwischensumme ([\d.,]+ [\d.,]+)/.exec(pages[i]!)?.[1], printed = pages.slice(0, i + 1).join(" ").match(/Gerät \d+/g)!.length;
    if (!end) continue;
    turns++;
    expect(end).toBe(`${money(printed * 1010)} ${money(printed * 1202)}`);
    expect(pages[i + 1]).toMatch(new RegExp(`Pos Menge Art\\. Nr\\. Bezeichnung .*Übertrag von Seite ${i + 1} ${end.replaceAll(".", "\\.")}`));
  }
  expect(turns).toBeGreaterThan(0);
  expect(pages.at(-1)).toMatch(/Wir nehmen das Angebot AN-7 an\..*Unterschrift/);
  expect(pages.join(" ")).toMatch(/Gesamtpreis Brutto 606,00 €/);
  expect(read(await renderSalesDocument({ ...content, tenant: { ...content.tenant, style: { ...PLAIN_STYLE, signatureFields: false } } })).at(-1)).not.toMatch(/Unterschrift/);
});

test("Eigene Texte je Belegart: Vorgabe im Angebot, gedruckt auf dem Annahmebeleg, getrennt je Mandant", async () => {
  const T = `${L}/texts`, put = (by: TestClient, kind: string, body: object, version = 0) => by.call("PUT", `${T}/${kind}`, body, etag(version));
  expect((await owner.get(T)).body.value).toHaveLength(11);
  const quote = await put(owner, "quote", { intro: "Guten Tag,", closing: " Wir freuen uns auf Ihren Auftrag. " });
  expect(quote.body).toEqual({ kind: "quote", intro: "Guten Tag,", closing: "Wir freuen uns auf Ihren Auftrag.", version: 1 });
  expect((await put(owner, "quote", { closing: "x" })).status).toBe(412);
  expect((await owner.call("PUT", `${T}/quote`, { closing: "x" })).status).toBe(428);
  expect((await put(owner, "delivery", { intro: "x", closing: "" })).status).toBe(422);
  expect((await put(owner, "invoice", { closing: "x" })).status).toBe(400);
  expect((await put(technician, "order", { closing: "x" })).status).toBe(403);
  expect((await mara.get(T)).status).toBe(403);
  expect((await sued.get(T)).body.value[0]).toEqual({ kind: "quote", intro: "", closing: "", version: 0 });
  const PartnerID = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).rows[0].id;
  const make = async (more: object) => (await owner.call("POST", "/odata/v4/SalesDocuments", { PartnerID, Title: "Texte", ...more })).body;
  expect(await make({})).toMatchObject({ Intro: "Guten Tag,", Closing: "Wir freuen uns auf Ihren Auftrag." });
  expect(await make({ Closing: "" })).toMatchObject({ Closing: "" });
  expect(await make({ Kind: "order" })).toMatchObject({ Intro: "", Closing: "" });
  await put(owner, "repair_intake", { closing: "Danke für Ihr Vertrauen." });
  if (!hasPdftotext) return;
  const repair = await technician.call("POST", "/api/v1/repairs", { partnerId: PartnerID, deviceName: "Laptop", serialNumber: "TX-1", symptom: "startet nicht" }), { id } = repair.body;
  expect(repair.status, JSON.stringify(repair.body)).toBe(201);
  const report = await owner.raw("GET", `/api/v1/repairs/${id}/intake.pdf`);
  expect(report.statusCode, report.body.slice(0, 200)).toBe(200);
  expect(read(report.rawPayload).join(" ")).toContain("Danke für Ihr Vertrauen.");
});
