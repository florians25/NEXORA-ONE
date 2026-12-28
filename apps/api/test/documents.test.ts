import { localDay } from "@nexora/domain";
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import PDFDocument from "pdfkit";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Extractor, extractText } from "../src/modules/documents/extract.ts";
import { readZipEntry } from "../src/modules/documents/extract-worker.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem, owner: TestClient, tech: TestClient, books: TestClient, foreign: TestClient, customer: TestClient, other: TestClient;
let lindental: string, tenant: string;
beforeAll(async () => {
  sys = await startTestSystem();
  owner = await sys.login("inhaber@nordlicht.example");
  tech = await sys.login("technik@nordlicht.example");
  books = await sys.login("buchhaltung@nordlicht.example");
  foreign = await sys.login("inhaber@suedwind.example");
  customer = await sys.login("mara@lindental.example");
  other = await sys.login("h.voss@voss-partner.example");
  const row = (await sys.owner.query("SELECT m.tenant_id, m.partner_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'mara@lindental.example'")).rows[0];
  tenant = row.tenant_id; lindental = row.partner_id;
});
afterAll(() => sys.stop());

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const match = (version: number) => ({ "if-match": `W/"${version}"` });
const upload = (client: TestClient, id: string, name: string, content: Buffer | string, note = "") =>
  client.raw("POST", `/api/v1/documents/${id}/versions?fileName=${encodeURIComponent(name)}&note=${encodeURIComponent(note)}`, { payload: Buffer.from(content), headers: { "content-type": "application/octet-stream" } });
async function make(client: TestClient, fields: object, name = "notiz.txt", content: Buffer | string = "Inhalt der Notiz"): Promise<{ id: string; number: string }> {
  const { status, body } = await client.call("POST", "/api/v1/documents", { title: "Testdokument", classKey: "general", ...fields });
  expect(status, JSON.stringify(body)).toBe(201);
  const up = await upload(client, body.id, name, content);
  expect(up.statusCode, up.body).toBe(201);
  return body;
}
const pdf = (text: string) => new Promise<Buffer>((resolve) => { const d = new PDFDocument(), parts: Buffer[] = []; d.on("data", (x: Buffer) => parts.push(x)).on("end", () => resolve(Buffer.concat(parts))); d.text(text); d.end(); });
function zip(files: Record<string, string>): Buffer {
  const body: Buffer[] = [], index: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(text), n = Buffer.from(name), common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(8, 4); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(text.length, 18); common.writeUInt16LE(n.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, n, data]), tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, n])); body.push(local); at += local.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(18);
  end.writeUInt16LE(index.length, 4); end.writeUInt16LE(index.length, 6); end.writeUInt32LE(dir.length, 8); end.writeUInt32LE(at, 12);
  return Buffer.concat([...body, dir, Buffer.from("PK\x05\x06", "latin1"), end]);
}
const word = (text: string) => `<?xml version="1.0"?><w:document xmlns:w="http://x"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("Textauszug", () => {
  test("PDF, DOCX, XML und Text werden gelesen", async () => {
    expect((await extractText(await pdf("Wartungsplan Serverraum"), "application/pdf", "a.pdf")).text).toContain("Wartungsplan Serverraum");
    expect((await extractText(zip({ "word/document.xml": word("Netzplan &amp; Verkabelung") }), DOCX, "a.docx")).text).toBe("Netzplan & Verkabelung");
    expect((await extractText(Buffer.from("<a><b>Lieferant</b><c>Müller</c></a>"), "application/xml", "a.xml")).text).toBe("Lieferant Müller");
    expect((await extractText(Buffer.from([0x4d, 0xfc, 0x6c, 0x6c]), "text/plain", "a.txt")).text).toBe("Müll"); // Windows-1252
    expect((await extractText(Buffer.from("x"), "image/png", "a.png")).state).toBe("unsupported");
  });
  test("externe Entitäten, Archivbomben, Fehler und Zeitüberschreitung bleiben folgenlos", async () => {
    const evil = `<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>`;
    expect(await extractText(Buffer.from(evil), "application/xml", "a.xml")).toEqual({ state: "failed", text: "", truncated: false });
    expect((await extractText(zip({ "word/document.xml": evil }), DOCX, "a.docx")).state).toBe("failed");
    expect(() => readZipEntry(zip({ "word/document.xml": "0".repeat(25 * 1024 * 1024) }), "word/document.xml")).toThrow();
    expect((await extractText(Buffer.from("%PDF-1.7 kaputt"), "application/pdf", "a.pdf")).state).toBe("failed");
    expect((await extractText(await pdf("x"), "application/pdf", "a.pdf", 1)).state).toBe("failed");
    // Ein Prozess für viele Dateien; nach einem Fehler geht es mit der nächsten weiter
    const extractor = new Extractor(), states: string[] = [];
    for (const [content, mime] of [[await pdf("eins"), "application/pdf"], [await pdf("zwei"), "application/pdf"], [Buffer.from(evil), "application/xml"], [Buffer.from("drei"), "text/plain"]] as const) states.push((await extractor.read(content, mime, "a")).text || "–");
    extractor.close();
    expect(states).toEqual(["eins", "zwei", "–", "drei"]);
  });
  test("ein Absturz beim Lesen trifft nur die Datei, nicht den Dienst; der Leseprozess kennt keine Zugangsdaten", async () => {
    const extractor = new Extractor(), slow = extractor.read(await pdf("lang"), "application/pdf", "a.pdf");
    const child = (extractor as unknown as { reader: { child: ChildProcess } }).reader.child;
    expect(child.spawnargs.join(" ")).not.toContain("postgres");
    if (process.platform === "linux") {
      const env = readFileSync(`/proc/${child.pid}/environ`, "utf8").split("\0").filter(Boolean).map((x) => x.split("=")[0]!);
      expect(env.filter((x) => !x.startsWith("NODE_CHANNEL"))).toEqual([]);
    }
    child.kill("SIGSEGV");
    expect((await slow).state).toBe("failed");
    expect((await extractor.read(Buffer.from("danach"), "text/plain", "b.txt")).text).toBe("danach");
    extractor.close();
  });
});

describe("Ablage", () => {
  test("Fassungen sind unveränderlich und tragen die richtige Prüfsumme", async () => {
    const doc = await make(owner, { title: "Netzplan Zentrale", classKey: "technical", partnerId: lindental, keywords: ["Netz", "Netz"] }, "plan.txt", "Fassung eins");
    expect((await upload(owner, doc.id, "plan.txt", "Fassung zwei", "Ergänzt")).json()).toMatchObject({ versionNo: 2, sha256: sha("Fassung zwei") });
    const { body } = await owner.get(`/api/v1/documents/${doc.id}`);
    expect(body).toMatchObject({ number: doc.number, currentVersion: 2, keywords: ["Netz"], retentionEnd: null });
    expect(body.versions.map((v: { versionNo: number; sha256: string }) => [v.versionNo, v.sha256])).toEqual([[2, sha("Fassung zwei")], [1, sha("Fassung eins")]]);
    expect(body.versions.every((v: { sealHash: string }) => /^[0-9a-f]{64}$/.test(v.sealHash))).toBe(true);
    expect((await owner.raw("GET", `/api/v1/documents/${doc.id}/versions/1/content`)).body).toBe("Fassung eins");
    await expect(sys.owner.query("UPDATE doc_version SET sha256 = $1 WHERE document_id = $2", ["0".repeat(64), doc.id])).rejects.toMatchObject({ code: "NX201" });
    await expect(sys.owner.query("DELETE FROM doc_version WHERE document_id = $1", [doc.id])).rejects.toMatchObject({ code: "NX202" });
    await expect(sys.owner.query("TRUNCATE doc_version CASCADE")).rejects.toThrow();
  });
  test("Ändern verlangt den aktuellen Stand; frühere Angaben stehen am Dokument, nicht im Protokoll", async () => {
    const doc = await make(owner, { title: "Vertraulicher Titel" }), url = `/api/v1/documents/${doc.id}`, v = (await owner.get(url)).body.version;
    expect((await owner.call("PATCH", url, { title: "Neu" })).status).toBe(428);
    expect((await owner.call("PATCH", url, { title: "Neu" }, match(v - 1))).status).toBe(412);
    expect((await owner.call("PATCH", url, { title: "Neuer Titel" }, match(v))).status).toBe(204);
    expect((await owner.get(url)).body.history[0].changes.title).toEqual({ old: "Vertraulicher Titel", new: "Neuer Titel" });
    expect((await sys.owner.query("SELECT 1 FROM audit_event WHERE changes::text LIKE '%Vertraulicher Titel%'")).rowCount).toBe(0);
    expect((await owner.call("PATCH", url, { visibility: "customer" }, match(v + 1))).status).toBe(422);
  });
  test("Verknüpfungen nur innerhalb desselben Kunden", async () => {
    const own = (await sys.owner.query("SELECT id FROM configuration_item WHERE partner_id = $1 LIMIT 1", [lindental])).rows[0].id;
    const strange = (await sys.owner.query("SELECT id FROM task WHERE partner_id <> $1 AND tenant_id = $2 LIMIT 1", [lindental, tenant])).rows[0].id;
    const doc = await make(owner, { title: "Handbuch Gerät", partnerId: lindental, link: { type: "asset", id: own } });
    expect((await owner.get(`/api/v1/documents?objectId=${own}`)).body.value.map((x: { number: string }) => x.number)).toContain(doc.number);
    expect((await owner.call("POST", `/api/v1/documents/${doc.id}/links`, { type: "ticket", id: strange })).body.error.code).toBe("DOC_LINK_INVALID");
    expect((await owner.call("POST", `/api/v1/documents/${doc.id}/links`, { type: "project", id: own })).status).toBe(409);
    const project = (await sys.owner.query("SELECT id, number FROM project WHERE partner_id = $1 LIMIT 1", [lindental])).rows[0];
    expect((await owner.call("POST", `/api/v1/documents/${doc.id}/links`, { type: "project", id: project.id })).status).toBe(201);
    expect((await owner.get(`/api/v1/documents/${doc.id}`)).body.links.map((l: { number: string }) => l.number)).toContain(project.number);
    const v = (await owner.get(`/api/v1/documents/${doc.id}`)).body;
    expect((await owner.call("PATCH", `/api/v1/documents/${doc.id}`, { partnerId: null }, match(v.version))).body.error.code).toBe("DOC_LINK_INVALID");
    expect((await owner.call("DELETE", `/api/v1/documents/${doc.id}/links/${v.links[0].id}`)).status).toBe(204);
  });
  test("Reparatur als Vorgang: suchen, verknüpfen, in ihrer Akte zeigen; nur mit Leserecht und eigenem Kunden", async () => {
    const repair = async (partnerId: string) => {
      const r = await owner.call("POST", "/api/v1/repairs", { partnerId, deviceName: "Kassenrechner", serialNumber: `DOC-${partnerId.slice(0, 4)}`, symptom: "startet nicht", accessories: "Netzteil", condition: "gut", backupDuty: "customer", accessDuty: "customer_present" });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body as { id: string; number: string };
    };
    const strangerId = (await sys.owner.query("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_customer AND id <> $2 LIMIT 1", [tenant, lindental])).rows[0].id;
    const own = await repair(lindental), strange = await repair(strangerId);
    const found = (await owner.get(`/api/v1/documents/objects?type=repair&partnerId=${lindental}`)).body.value as { id: string }[];
    expect(found.map((x) => x.id)).toContain(own.id);
    expect(found.map((x) => x.id)).not.toContain(strange.id);
    const doc = await make(owner, { title: "Kaufbeleg", partnerId: lindental, link: { type: "repair", id: own.id } });
    expect((await owner.get(`/api/v1/documents?objectId=${own.id}`)).body.value.map((x: { number: string }) => x.number)).toEqual([doc.number]);
    expect((await owner.get(`/api/v1/documents/${doc.id}`)).body.links).toMatchObject([{ type: "repair", id: expect.any(String), number: own.number, title: "Kassenrechner" }]);
    expect((await owner.call("POST", `/api/v1/documents/${doc.id}/links`, { type: "repair", id: strange.id })).body.error.code).toBe("DOC_LINK_INVALID");
    // Ohne Leserecht für Reparaturen bleibt der Bezug leer
    const rights = async () => (await sys.owner.query("SELECT permissions FROM role WHERE tenant_id = $1 AND key = 'accounting'", [tenant])).rows[0].permissions as string[], before = await rights();
    const set = (permissions: string[]) => sys.owner.query("UPDATE role SET permissions = $2 WHERE tenant_id = $1 AND key = 'accounting'", [tenant, permissions]);
    await set(before.filter((x) => x !== "repair.read"));
    const seen = await (await sys.login("buchhaltung@nordlicht.example")).get(`/api/v1/documents/${doc.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.links).toMatchObject([{ number: "", title: "" }]);
    await set(before);
    expect((await foreign.get(`/api/v1/documents?objectId=${own.id}`)).body.value).toEqual([]);
  });
  test("abgebrochener Upload lässt sich entfernen, ein Dokument mit Datei nicht", async () => {
    const { body } = await owner.call("POST", "/api/v1/documents", { title: "Leer", classKey: "general" });
    expect((await upload(owner, body.id, "virus.exe", "MZ")).statusCode).toBe(415);
    expect((await owner.call("DELETE", `/api/v1/documents/${body.id}`)).status).toBe(204);
    const doc = await make(owner, {});
    expect((await owner.call("DELETE", `/api/v1/documents/${doc.id}`)).body.error.code).toBe("DOC_RETENTION");
  });
  test("Volltext findet Wortformen in Dateien und zeigt vorhandene Belege ohne Kopie", async () => {
    const doc = await make(owner, { title: "Unterlage A" }, "bericht.pdf", await pdf("Die Klimaanlagen wurden am Standort gewartet."));
    await sys.worker.drain();
    const hit = (await owner.get("/api/v1/documents?q=Klimaanlage")).body;
    expect(hit.value[0]).toMatchObject({ number: doc.number, source: "document" });
    expect(hit.value[0].snippet).toContain("Klimaanlagen");
    const invoices = (await owner.get("/api/v1/documents?class=invoice_out")).body;
    expect(invoices.count).toBeGreaterThan(0);
    const res = await owner.raw("GET", `/api/v1/documents/files/invoice/${invoices.value[0].fileId}/content?inline=true`);
    expect(sha(res.rawPayload)).toBe(invoices.value[0].sha256);
    expect((await owner.get(`/api/v1/documents?q=${invoices.value[0].number}`)).body.count).toBeGreaterThan(0);
    expect((await sys.owner.query("SELECT 1 FROM job WHERE kind LIKE 'doc.%' AND status = 'failed'")).rowCount).toBe(0);
  }, 60_000);
  test("Texterkennung: gescanntes PDF und Foto werden auffindbar, leere Seiten nur einmal versucht", async () => {
    const photo = readFileSync(new URL("./fixtures/kassenbon.jpg", import.meta.url));
    const scan = await new Promise<Buffer>((done) => { const d = new PDFDocument({ compress: false }), parts: Buffer[] = []; d.on("data", (x: Buffer) => parts.push(x)).on("end", () => done(Buffer.concat(parts))); d.image(photo, 0, 0, { width: 600 }); d.addPage().image(photo, 0, 0, { width: 600 }); d.end(); });
    const a = await make(owner, { title: "Alter Vertrag" }, "vertrag.pdf", scan), b = await make(owner, { title: "Tafelbild" }, "tafel.jpg", photo), c = await make(owner, { title: "Leerseite" }, "leer.pdf", await pdf(""));
    const state = async (d: { id: string }) => (await owner.get(`/api/v1/documents/${d.id}`)).body.textState;
    await sys.worker.drain();
    // Die Zeitvorgabe kann den Rest auf den nächsten Lauf verschieben
    for (let i = 0; i < 3 && (await sys.owner.query("SELECT 1 FROM doc_index WHERE recognition = 'open'")).rowCount; i++) await sys.worker.drain();
    expect([await state(a), await state(b), await state(c)]).toEqual(["recognized", "recognized", "empty"]);
    const numbers = (await owner.get("/api/v1/documents?q=Druckerpapier")).body.value.map((x: { number: string }) => x.number);
    expect(numbers).toEqual(expect.arrayContaining([a.number, b.number]));
    expect((await sys.owner.query("SELECT 1 FROM job WHERE kind = 'doc.recognize' AND status <> 'done'")).rowCount).toBe(0);
    expect((await foreign.get("/api/v1/documents?q=Druckerpapier")).body.value).toEqual([]);
  }, 120_000);
  test("Vorschau: PDF nur in eigener Oberfläche, Text und Unbekanntes nie im Browser", async () => {
    const a = await make(owner, {}, "a.pdf", await pdf("x")), b = await make(owner, {}, "b.xml", "<html><script>alert(1)</script></html>");
    const show = await owner.raw("GET", `/api/v1/documents/${a.id}/versions/1/content?inline=true`);
    expect(show.headers["content-disposition"]).toMatch(/^inline/);
    expect(show.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
    expect(show.headers["content-security-policy"]).toContain("default-src 'none'");
    const load = await owner.raw("GET", `/api/v1/documents/${b.id}/versions/1/content?inline=true`);
    expect(load.headers["content-disposition"]).toMatch(/^attachment/);
    expect(load.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
  });
});

describe("Rechte", () => {
  test("jede Quelle verlangt das Recht ihres Moduls, auch beim Abruf der Datei", async () => {
    const file = (await owner.get("/api/v1/documents?class=invoice_out")).body.value[0];
    expect((await tech.get("/api/v1/documents?class=invoice_out")).body.count).toBe(0);
    expect((await tech.raw("GET", `/api/v1/documents/files/invoice/${file.fileId}/content`)).statusCode).toBe(404);
    expect((await foreign.raw("GET", `/api/v1/documents/files/invoice/${file.fileId}/content`)).statusCode).toBe(404);
    expect((await tech.call("POST", "/api/v1/documents/holds", { kind: "legal_hold", scope: "all", reason: "Prüfung" })).status).toBe(403);
    expect((await books.get("/api/v1/privacy/overview")).status).toBe(403);
    expect((await tech.get("/api/v1/documents/integrity")).status).toBe(403);
  });
  test("Datenschutzunterlagen sieht nur, wer die Datenschutzzentrale führt", async () => {
    const doc = await make(owner, { title: "Vertrag zur Auftragsverarbeitung", classKey: "privacy" });
    expect((await tech.get(`/api/v1/documents/${doc.id}`)).status).toBe(404);
    expect((await tech.raw("GET", `/api/v1/documents/${doc.id}/versions/1/content`)).statusCode).toBe(404);
    expect((await tech.get("/api/v1/documents?q=Auftragsverarbeitung")).body.count).toBe(0);
    expect((await tech.call("POST", "/api/v1/documents", { title: "x", classKey: "privacy" })).status).toBe(403);
  });
  test("Kunden sehen im Portal nur eigene freigegebene Dateien", async () => {
    const shared = await make(owner, { title: "Freigegebenes Handbuch", partnerId: lindental, visibility: "customer" }, "handbuch.txt", "Für den Kunden");
    const hidden = await make(owner, { title: "Internes Konzept", partnerId: lindental });
    const id = async (x: { id: string }) => (await owner.get(`/api/v1/documents/${x.id}`)).body.versions[0].id;
    const list = (await customer.get("/api/v1/portal/documents")).body.value;
    expect(list.map((x: { number: string }) => x.number)).toContain(shared.number);
    expect(list.map((x: { number: string }) => x.number)).not.toContain(hidden.number);
    expect(Object.keys(list[0]).sort()).toEqual(["classKey", "className", "documentDate", "fileName", "id", "mimeType", "number", "size", "source", "title"]);
    expect((await customer.raw("GET", `/api/v1/portal/documents/document/${await id(shared)}/content`)).body).toBe("Für den Kunden");
    expect((await customer.raw("GET", `/api/v1/portal/documents/document/${await id(hidden)}/content`)).statusCode).toBe(404);
    expect((await other.raw("GET", `/api/v1/portal/documents/document/${await id(shared)}/content`)).statusCode).not.toBe(200);
    for (const url of ["/api/v1/documents", `/api/v1/documents/${shared.id}`, "/api/v1/documents/retention", "/api/v1/documents/holds", "/api/v1/documents/overview"]) expect((await customer.get(url)).status, url).toBe(403);
    // Auch an der Datenbank vorbei an der API: Tabellen sind für Kunden leer
    const principal = { tenantId: tenant, userId: randomUUID(), membershipId: "", partnerId: lindental, permissions: new Set<string>() };
    for (const t of ["doc_record", "doc_version", "doc_index", "doc_request", "doc_seal"]) expect((await sys.db.asPrincipal(principal, (c) => c.query(`SELECT 1 FROM ${t}`))).rowCount, t).toBe(0);
  });
});

describe("Aufbewahrung", () => {
  const old = { classKey: "accounting_record", documentDate: "2010-05-05" };
  test("die Datenbank lässt innerhalb der Frist nichts löschen", async () => {
    const doc = await make(owner, { title: "Beleg", classKey: "accounting_record" });
    const detail = (await owner.get(`/api/v1/documents/${doc.id}`)).body;
    expect(detail.retentionEnd).toBe(`${Number(detail.documentDate.slice(0, 4)) + 8}-12-31`);
    await expect(sys.owner.query("DELETE FROM doc_record WHERE id = $1", [doc.id])).rejects.toMatchObject({ code: "NX202" });
    await expect(sys.owner.query("SELECT assert_doc_deletable($1)", [doc.id])).rejects.toMatchObject({ code: "NX202" });
    // auch außerhalb der Frist nicht ohne Freigabe
    const past = await make(owner, { ...old, title: "Alt" });
    await expect(sys.owner.query("DELETE FROM doc_version WHERE document_id = $1", [past.id])).rejects.toMatchObject({ code: "NX202" });
  });
  test("gesetzliche Fristen: Rechnungen acht, Geschäftsbriefe sechs, Bücher zehn Jahre", async () => {
    const { body } = await owner.get("/api/v1/documents/retention");
    const years = Object.fromEntries(body.classes.map((k: { key: string; years: number }) => [k.key, k.years]));
    expect(years).toMatchObject({ invoice_out: 8, invoice_in: 8, accounting_record: 8, business_letter: 6, annual_accounts: 10, general: null });
    expect(body.classes.filter((k: { verification: string }) => k.verification === "official")).toEqual([]);
  });
  test("kürzere Regeln brauchen eine Quelle; die Regel gilt ab ihrem Datum", async () => {
    const { body } = await owner.call("POST", "/api/v1/documents/retention/classes", { key: "minutes", name: "Protokolle", periodStart: "year_end" });
    const rule = (x: object) => owner.call("POST", "/api/v1/documents/retention/rules", { classId: body.id, basis: "Eigene Festlegung", verification: "own", ...x });
    expect((await rule({ validFrom: "2020-01-01", years: 5 })).status).toBe(201);
    expect((await rule({ validFrom: "2021-01-01", years: 2 })).body.error.code).toBe("DOC_RULE_SOURCE");
    expect((await rule({ validFrom: "2099-01-01", years: 2, sourceUrl: "https://example.org/regel", note: "Neue Vorgabe" })).status).toBe(201);
    expect((await owner.get("/api/v1/documents/retention")).body.classes.find((k: { key: string }) => k.key === "minutes").years).toBe(5);
    expect((await rule({ validFrom: "2022-01-01", years: 6, verification: "official" })).status).toBe(422);
  });
  test("Löschlauf: zweite Person, Sperren und Protokoll ohne Inhalt", async () => {
    const gone = await make(owner, { ...old, title: "Geheimer Altbeleg" }, "geheim.txt", "alt"), held = await make(owner, { ...old, title: "Streitfall" }), kept = await make(owner, { ...old, title: "Behalten" });
    const partnerHold = (await owner.call("POST", "/api/v1/documents/holds", { kind: "legal_hold", scope: "document", targetId: held.id, reason: "Rechtsstreit" })).body;
    const key = (await sys.owner.query("SELECT storage_key FROM doc_version WHERE document_id = $1", [gone.id])).rows[0].storage_key as string;
    const run = (await owner.call("POST", "/api/v1/documents/deletion-runs", {})).body, url = `/api/v1/documents/deletion-runs/${run.id}`;
    let body = (await owner.get(url)).body;
    const entry = (n: string) => body.entries.find((e: { number: string }) => e.number === n);
    expect(entry(held.number)).toBeUndefined();
    expect(entry(gone.number)).toMatchObject({ title: "Geheimer Altbeleg", retentionEnd: "2018-12-31" });
    expect(body.entries.every((e: { classKey: string }) => e.classKey !== "invoice_out")).toBe(true);
    expect((await owner.call("POST", "/api/v1/documents/deletion-runs", {})).body.error.code).toBe("DUPLICATE");
    expect((await owner.call("POST", `${url}/selection`, { itemIds: [entry(kept.number).id], selected: false }, match(body.version))).status).toBe(204);
    body = (await owner.get(url)).body;
    expect(body.secondPerson).toBe(true);
    expect((await owner.call("POST", `${url}/approve`, { soleReason: "Ich allein" }, match(body.version))).body.error.code).toBe("DOC_SECOND_PERSON");
    expect((await books.call("POST", `${url}/approve`, {}, match(body.version))).status).toBe(202);
    // Nach der Freigabe gesetzte Sperre gewinnt
    const late = body.entries.find((e: { number: string; selected: boolean }) => e.selected && e.number !== gone.number);
    await owner.call("POST", "/api/v1/documents/holds", { kind: "legal_hold", scope: "document", targetId: late.sourceId, reason: "Betriebsprüfung" });
    await sys.worker.drain();
    body = (await owner.get(url)).body;
    expect(body.status).toBe("done");
    expect(entry(gone.number)).toMatchObject({ result: "deleted", title: "" });
    expect(entry(kept.number).result).toBe("kept");
    expect(entry(late.number)).toMatchObject({ result: "blocked", detail: "DOC_HOLD" });
    expect((await owner.get(`/api/v1/documents/${gone.id}`)).status).toBe(404);
    expect((await owner.get(`/api/v1/documents/${held.id}`)).status).toBe(200);
    expect(await readdir(join(sys.files, tenant))).not.toContain(key.split("/")[1]);
    // Kein Titel und kein Dateiname in Protokoll, Löschnachweis oder Aufgabe
    for (const sql of ["SELECT to_jsonb(x)::text AS t FROM audit_event x", "SELECT to_jsonb(x)::text AS t FROM doc_deletion_item x", "SELECT to_jsonb(x)::text AS t FROM doc_seal x"])
      expect((await sys.owner.query(`SELECT 1 FROM (${sql}) q WHERE t LIKE '%Geheimer Altbeleg%' OR t LIKE '%geheim.txt%'`)).rowCount, sql).toBe(0);
    await expect(sys.owner.query("UPDATE doc_deletion_item SET number = 'x' WHERE run_id = $1", [run.id])).rejects.toMatchObject({ code: "NX201" });
    await expect(sys.owner.query("DELETE FROM doc_deletion_run WHERE id = $1", [run.id])).rejects.toThrow();
    expect((await owner.call("POST", `/api/v1/documents/holds/${partnerHold.id}/release`, { reason: "Verfahren beendet" }, match(1))).status).toBe(204);
    expect((await owner.call("POST", `/api/v1/documents/holds/${partnerHold.id}/release`, { reason: "Noch einmal" }, match(2))).status).toBe(409);
  });
  test("eine Sperre auf dem Kunden schützt auch Ticketanhänge", async () => {
    const task = (await sys.owner.query("SELECT id FROM task WHERE partner_id = $1 AND status NOT IN ('closed','cancelled','rejected') LIMIT 1", [lindental])).rows[0].id;
    const up = await owner.raw("POST", `/api/v1/tickets/${task}/attachments?fileName=foto.txt`, { payload: Buffer.from("Bild"), headers: { "content-type": "application/octet-stream" } });
    const hold = (await owner.call("POST", "/api/v1/documents/holds", { kind: "extension", scope: "partner", targetId: lindental, reason: "Ablaufhemmung", until: "2099-12-31" })).body;
    expect((await owner.call("DELETE", `/api/v1/attachments/${up.json().id}`)).body.error.code).toBe("DOC_HOLD");
    await owner.call("POST", `/api/v1/documents/holds/${hold.id}/release`, { reason: "Erledigt jetzt" }, match(1));
    expect((await owner.call("DELETE", `/api/v1/attachments/${up.json().id}`)).status).toBe(204);
  });
});

describe("Prüfsummen und Export", () => {
  const verify = async () => { const { body } = await owner.call("POST", "/api/v1/documents/integrity"); await sys.worker.drain(); return (await owner.get(`/api/v1/documents/integrity/${body.id}`)).body; };
  test("Prüfexport enthält Tabellen, Beschreibung, Dateien und stimmige Prüfsummen", async () => {
    const from = (await sys.owner.query("SELECT min(invoice_date)::text AS d FROM invoice WHERE status = 'issued'")).rows[0].d as string, to = localDay(Date.now(), "Europe/Berlin");
    expect((await tech.call("POST", "/api/v1/documents/exports", { from, to })).status).toBe(403);
    const { body, status } = await owner.call("POST", "/api/v1/documents/exports", { from, to });
    expect(status).toBe(202);
    expect((await owner.get(`/api/v1/documents/exports/${body.id}/content`)).body.error.code).toBe("DOC_EXPORT_GONE");
    await sys.worker.drain();
    const x = (await owner.get("/api/v1/documents/exports")).body.value.find((e: { id: string }) => e.id === body.id);
    expect(x, JSON.stringify(x)).toMatchObject({ status: "ready", summary: { deviations: 0 } });
    const res = await owner.raw("GET", `/api/v1/documents/exports/${body.id}/content`), file = res.rawPayload;
    expect(sha(file)).toBe(x.sha256);
    const sums = readZipEntry(file, "pruefsummen.csv")!.toString("utf8");
    for (const name of ["rechnungen.csv", "journal.csv", "stammdatenaenderungen.csv", "siegel.csv", "dateien.csv", "beschreibung.xml", "LIESMICH.txt"]) expect(sums, name).toContain(sha(readZipEntry(file, name)!));
    expect(readZipEntry(file, "LIESMICH.txt")!.toString()).toContain("keine Zertifizierung");
    expect(readZipEntry(file, "beschreibung.xml")!.toString()).toContain('<spalte nr="1">Nummer</spalte>');
    expect((await sys.owner.query("SELECT 1 FROM audit_event WHERE action = 'download' AND entity_id = $1", [body.id])).rowCount).toBe(1);
    expect((await tech.get(`/api/v1/documents/exports/${body.id}/content`)).status).toBe(404);
    await sys.owner.query("UPDATE doc_export SET expires_at = now() - interval '1 minute' WHERE id = $1", [body.id]);
    expect((await owner.get(`/api/v1/documents/exports/${body.id}/content`)).status).toBe(409);
    await sys.worker.drain();
    expect((await sys.owner.query("SELECT status, storage_key FROM doc_export WHERE id = $1", [body.id])).rows[0]).toEqual({ status: "expired", storage_key: null });
  });
  test("ein sauberer Bestand besteht den Prüflauf; das Protokoll ist gesiegelt", async () => {
    const first = await verify();
    expect(first, JSON.stringify(first.findings)).toMatchObject({ status: "ok", findingCount: 0 });
    // Vorgemerktes siegelt erst der nächste Lauf, wenn ältere Transaktionen beendet sind
    const second = await verify();
    expect(second.status).toBe("ok");
    expect(second.checked.audit).toBeGreaterThan(0);
    expect(second.checked.document).toBeGreaterThan(0);
    expect(second.checked.file).toBeGreaterThan(5);
    expect(second.heads.audit).toMatch(/^[0-9a-f]{64}$/);
    await expect(sys.owner.query("UPDATE doc_seal SET label = 'x'")).rejects.toThrow();
  });
  test("offene Transaktionen verzögern das Siegel, statt Einträge auszulassen", async () => {
    const c = await sys.owner.connect(), sealed = async () => Number((await sys.owner.query("SELECT audit_seq FROM doc_chain_state WHERE tenant_id = $1", [tenant])).rows[0].audit_seq);
    const seal = () => sys.db.asPrincipal({ tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set() }, (x) => x.query("SELECT seal_audit($1)", [tenant]));
    try {
      await c.query("BEGIN");
      await c.query("SELECT write_audit($1, NULL, 'late', 'test', NULL, NULL, '{}')", [tenant]);
      const seq = Number((await c.query("SELECT max(seq) AS s FROM audit_event WHERE action = 'late'")).rows[0].s);
      await owner.call("POST", "/api/v1/documents", { title: "Später", classKey: "general" });
      await sys.owner.query("UPDATE doc_chain_state SET marked_xid = NULL");
      await seal(); await seal();
      expect(await sealed()).toBeLessThan(seq);
      await c.query("COMMIT");
      // Laufende Transaktionen anderer Datenbanken desselben Servers verzögern das Siegel ebenfalls
      await expect.poll(async () => { await seal(); return sealed(); }, { timeout: 60_000, interval: 500 }).toBeGreaterThanOrEqual(seq);
    } finally { c.release(); }
    expect((await verify()).status).toBe("ok");
  }, 90_000);
  test("Manipulationen an Protokoll, Siegel und Datei lösen Alarm aus", async () => {
    const doc = await make(owner, {}, "original.txt", "Original");
    const { storage_key } = (await sys.owner.query("SELECT storage_key FROM doc_version WHERE document_id = $1", [doc.id])).rows[0], path = join(sys.files, storage_key), before = await readFile(path);
    await writeFile(path, "Verändert");
    // Nur wer die Schutztrigger abschaltet, kommt an das Protokoll; genau das soll auffallen
    const admin = await sys.owner.connect();
    const event = (await admin.query("SELECT id, changes FROM audit_event WHERE tenant_id = $1 ORDER BY seq LIMIT 1 OFFSET 3", [tenant])).rows[0];
    await admin.query("ALTER TABLE audit_event DISABLE TRIGGER USER");
    await admin.query("UPDATE audit_event SET changes = '{\"x\": 1}' WHERE id = $1", [event.id]);
    const report = await verify();
    expect(report.status).toBe("deviation");
    expect(report.findings.map((f: { area: string; code: string }) => `${f.area}:${f.code}`).sort()).toEqual(["audit:CONTENT_CHANGED", "file:FILE_CHANGED"]);
    expect((await owner.get("/api/v1/notifications")).body.value.some((n: { event: string }) => n.event === "doc_alarm")).toBe(true);
    await admin.query("UPDATE audit_event SET changes = $2 WHERE id = $1", [event.id, event.changes]);
    await admin.query("ALTER TABLE audit_event ENABLE TRIGGER USER");
    admin.release();
    await writeFile(path, before);
    expect((await verify()).status).toBe("ok");
  });
  test("Verfahrensdokumentation nennt offene Angaben und wird als Fassung abgelegt", async () => {
    const one = (await owner.call("POST", "/api/v1/documents/procedure")).body;
    expect(one).toMatchObject({ versionNo: 1, gaps: 7 });
    const paper = (await owner.get("/api/v1/documents/procedure")).body.value[0];
    expect((await owner.call("PATCH", `/api/v1/documents/papers/${paper.id}`, { body: "Nordlicht IT, Inhaberin verantwortlich." }, match(paper.version))).status).toBe(204);
    const two = (await owner.call("POST", "/api/v1/documents/procedure")).body;
    expect(two).toMatchObject({ id: one.id, versionNo: 2, gaps: 6 });
    const file = await owner.raw("GET", `/api/v1/documents/${two.id}/versions/2/content`);
    const { text } = await extractText(file.rawPayload, "application/pdf", "v.pdf");
    for (const part of ["Nummernkreise", "Aufbewahrung", "AUSFÜLLEN", "Inhaberin verantwortlich", "Keine Zertifizierung"]) expect(text.replace(/\s+/g, " "), part).toContain(part);
  });
});

describe("Datenschutz", () => {
  const today = localDay(Date.now(), "Europe/Berlin");
  const request = async (fields: object) => (await owner.call("POST", "/api/v1/privacy/requests", { kind: "erasure", personName: "Petra Muster", receivedOn: today, channel: "email", ...fields })).body as { id: string; number: string };
  const read = async (id: string) => (await owner.get(`/api/v1/privacy/requests/${id}`)).body;
  const act = async (id: string, path: string, body: object) => owner.call("POST", `/api/v1/privacy/requests/${id}/${path}`, body, match((await read(id)).version));

  test("Frist: ein Monat, am Monatsende der letzte Tag, einmal verlängerbar", async () => {
    const a = await request({ receivedOn: "2026-01-31" });
    expect((await read(a.id)).dueOn).toBe("2026-02-28");
    expect((await act(a.id, "extend", { months: 2, reason: "Umfangreiche Daten" })).status).toBe(409); // Frist schon vorbei
    const b = await request({});
    expect((await act(b.id, "extend", { months: 2, reason: "Umfangreiche Daten" })).status).toBe(204);
    expect((await act(b.id, "extend", { months: 1, reason: "Noch einmal" })).status).toBe(409);
    await sys.worker.drain();
    const notes = (await owner.get("/api/v1/notifications")).body.value.filter((n: { event: string }) => n.event === "doc_privacy");
    expect(notes.some((n: { data: { number: string; reason: string } }) => n.data.number === a.number && n.data.reason === "request_late")).toBe(true);
    expect((await owner.call("POST", "/api/v1/privacy/requests", { kind: "access", personName: "X", receivedOn: "2099-01-01", channel: "email" })).status).toBe(422);
  });
  test("Auskunft erst nach Identitätsprüfung; das Archiv nennt die Daten verständlich", async () => {
    const contact = (await sys.owner.query("SELECT id, email, last_name FROM contact WHERE partner_id = $1 AND email <> '' LIMIT 1", [lindental])).rows[0];
    const r = await request({ kind: "access", email: contact.email });
    expect((await owner.call("POST", `/api/v1/privacy/requests/${r.id}/export`)).body.error.code).toBe("DOC_IDENTITY");
    expect((await owner.call("PATCH", `/api/v1/privacy/requests/${r.id}`, { contactId: contact.id }, match((await read(r.id)).version))).status).toBe(204);
    expect((await act(r.id, "identity", { status: "verified", method: "Rückruf unter bekannter Nummer" })).status).toBe(204);
    const x = (await owner.call("POST", `/api/v1/privacy/requests/${r.id}/export`)).body;
    await sys.worker.drain();
    expect((await read(r.id)).exports[0]).toMatchObject({ id: x.id, status: "ready" });
    const file = (await owner.raw("GET", `/api/v1/documents/exports/${x.id}/content`)).rawPayload;
    expect(readZipEntry(file, "uebersicht.html")!.toString()).toContain(contact.last_name);
    expect(JSON.parse(readZipEntry(file, "daten.json")!.toString()).bereiche).toHaveProperty("contact_used");
    expect((await books.get(`/api/v1/documents/exports/${x.id}/content`)).status).toBe(404);
    // Eine andere Zuordnung hebt die Bestätigung auf
    await owner.call("PATCH", `/api/v1/privacy/requests/${r.id}`, { contactId: null }, match((await read(r.id)).version));
    expect((await read(r.id)).identityStatus).toBe("open");
  });
  test("Löschung: Vorschau und Ergebnis stimmen überein, Aufbewahrungspflichtiges bleibt mit Grund", async () => {
    const q = (sql: string, args: unknown[]) => sys.owner.query(sql, args);
    const contact = (await q("INSERT INTO contact (tenant_id, partner_id, first_name, last_name, email, phone) VALUES ($1,$2,'Petra','Muster','petra.muster@example.org','040 1') RETURNING id", [tenant, lindental])).rows[0].id;
    await q("INSERT INTO crm_activity (tenant_id, kind, subject, partner_id, contact_id) VALUES ($1,'call','Rückruf Petra',$2,$3)", [tenant, lindental, contact]);
    await q("INSERT INTO mail_inbound (tenant_id, message_ref, from_address, from_name, subject, body, size_bytes, received_at, status) VALUES ($1,'<1@x>','petra.muster@example.org','Petra Muster','Anliegen','Privater Text',10,now(),'ignored')", [tenant]);
    const sent = (await q("INSERT INTO mail_outbound (tenant_id, template, event_key, audience, recipient, recipient_name, sent_to, subject, body, status, message_ref, bounce, bounce_text) VALUES ($1,'customer_reply','petra','customer','petra.muster@example.org','Petra','petra.muster@example.org','Hallo Petra','Text','sent','<petra@x>','address','petra.muster unknown') RETURNING id", [tenant])).rows[0].id;
    await q("INSERT INTO mail_undeliverable (tenant_id, address, code, outbound_id) VALUES ($1,'petra.muster@example.org','5.1.1',$2)", [tenant, sent]);
    await q("INSERT INTO sales_lead (tenant_id, number, company, last_name, email, source) VALUES ($1,'LE-1','Firma','Muster','Petra.Muster@example.org','email')", [tenant]);
    const consent = (await owner.call("POST", "/api/v1/privacy/consents", { personName: "Petra Muster", email: "petra.muster@example.org", purpose: "Rundschreiben", wording: "Ich stimme zu.", channel: "web", grantedOn: today })).body;
    const r = await request({ email: "petra.muster@example.org" });
    await owner.call("PATCH", `/api/v1/privacy/requests/${r.id}`, { contactId: contact }, match((await read(r.id)).version));
    expect((await act(r.id, "erase", { confirm: r.number })).body.error.code).toBe("DOC_IDENTITY");
    await act(r.id, "identity", { status: "verified", method: "Antwort von hinterlegter Adresse" });
    const plan = (await owner.get(`/api/v1/privacy/requests/${r.id}/preview`)).body.value;
    const line = (k: string) => plan.find((l: { key: string }) => l.key === k);
    expect(line("contact")).toMatchObject({ count: 1, treatment: "erase" });
    expect(line("activity").treatment).toBe("erase");
    expect(line("mail_in").treatment).toBe("anonymise");
    expect(line("consent")).toMatchObject({ treatment: "keep", reason: "evidence" });
    // Eine Sperre auf dem Kunden hält alles fest
    const hold = (await owner.call("POST", "/api/v1/documents/holds", { kind: "legal_hold", scope: "partner", targetId: lindental, reason: "Streitfall" })).body;
    expect((await owner.get(`/api/v1/privacy/requests/${r.id}/preview`)).body.value.every((l: { treatment: string }) => l.treatment === "keep")).toBe(true);
    await owner.call("POST", `/api/v1/documents/holds/${hold.id}/release`, { reason: "Beendet jetzt" }, match(1));
    expect((await act(r.id, "erase", { confirm: "falsch" })).status).toBe(422);
    const done = await act(r.id, "erase", { confirm: r.number });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.value).toEqual(plan);
    expect((await q("SELECT 1 FROM contact WHERE id = $1", [contact])).rowCount).toBe(0);
    for (const t of ["contact", "crm_activity", "mail_inbound", "mail_undeliverable", "sales_lead"]) expect((await q(`SELECT 1 FROM ${t} x WHERE to_jsonb(x)::text ILIKE '%petra%'`, [])).rowCount, t).toBe(0);
    expect((await q("SELECT 1 FROM doc_consent WHERE id = $1", [consent.id])).rowCount).toBe(1);
    expect((await act(r.id, "erase", { confirm: r.number })).status).toBe(409);
    expect((await owner.get("/api/v1/privacy/erasures")).body.persons).toEqual([expect.objectContaining({ number: r.number, contactId: contact })]);
    expect((await act(r.id, "close", { status: "answered", answer: "Löschung bestätigt" })).status).toBe(204);
    expect(await read(r.id)).toMatchObject({ status: "answered", personName: "Gelöschte Person", email: "" });
    expect((await act(r.id, "extend", { months: 1, reason: "Zu spät jetzt" })).body.error.code).toBe("DOC_CASE_CLOSED");
  });
  test("Benutzerkonten: aktive bleiben, abgemeldete werden anonymisiert", async () => {
    const user = (await sys.owner.query("SELECT u.id, u.email FROM app_user u WHERE email = 'jonas@lindental.example'")).rows[0];
    const r = await request({ personName: "Jonas" });
    await owner.call("PATCH", `/api/v1/privacy/requests/${r.id}`, { userId: user.id }, match((await read(r.id)).version));
    await act(r.id, "identity", { status: "verified", method: "Persönlich bekannt" });
    const keys = async () => (await owner.get(`/api/v1/privacy/requests/${r.id}/preview`)).body.value.map((l: { key: string }) => l.key);
    expect(await keys()).toContain("user_active");
    await sys.owner.query("UPDATE membership SET active = false WHERE user_id = $1", [user.id]);
    expect(await keys()).toContain("user");
    await sys.owner.query("INSERT INTO passkey (user_id, credential_id, public_key, name) VALUES ($1, 'weg', '\\x00', 'Jonas Telefon')", [user.id]);
    await sys.owner.query("INSERT INTO known_device (user_id, token_hash, network_hash, user_agent) VALUES ($1, 'x', 'x', 'Browser')", [user.id]);
    expect((await act(r.id, "erase", { confirm: r.number })).status).toBe(200);
    // Keine Tabelle der Anmeldung behält etwas zurück, auch keine künftige
    const tables = (await sys.owner.query("SELECT DISTINCT c.relname AS t FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id' WHERE k.contype = 'f' AND k.confrelid = 'app_user'::regclass AND c.relname <> 'membership' AND a.attnum = ANY(k.conkey) ORDER BY 1")).rows.map((x) => x.t as string);
    expect(tables).toEqual(expect.arrayContaining(["passkey", "known_device", "app_grant"]));
    for (const t of tables) expect((await sys.owner.query(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [user.id])).rows[0].n, t).toBe(0);
    expect((await sys.owner.query("SELECT email, display_name, password_hash FROM app_user WHERE id = $1", [user.id])).rows[0]).toEqual({ email: `geloescht-${user.id}@invalid.example`, display_name: "Gelöschte Person", password_hash: null });
  });
  test("Vorfall: 72 Stunden ab Kenntnis, Entscheidung mit Begründung, verspätete Meldung nur begründet", async () => {
    const knownAt = new Date(Date.now() - 80 * 3_600_000).toISOString();
    const made = (await owner.call("POST", "/api/v1/privacy/incidents", { title: "Notebook verloren", role: "controller", knownAt, categories: ["confidentiality"] })).body, url = `/api/v1/privacy/incidents/${made.id}`;
    expect(new Date(made.deadlineAt).getTime() - new Date(knownAt).getTime()).toBe(72 * 3_600_000);
    const go = async (path: string, body: object = {}) => owner.call(path ? "POST" : "PATCH", path ? `${url}/${path}` : url, body, match((await owner.get(url)).body.version));
    const decision = { decision: "report", reason: "Risiko für Betroffene", notifySubjects: "no", subjectsReason: "Gerät war verschlüsselt" };
    expect((await go("decision", decision)).status).toBe(422); // Risiko fehlt
    expect((await go("", { risk: "risk" })).status).toBe(204);
    expect((await go("decision", decision)).status).toBe(204);
    expect((await go("close")).body.error.code).toBe("DOC_INCIDENT_OPEN");
    expect((await go("reported", { target: "authority", at: new Date().toISOString() })).status).toBe(422);
    expect((await go("reported", { target: "authority", at: new Date().toISOString(), lateReason: "Verlust erst spät bemerkt", reference: "AZ 1" })).status).toBe(204);
    expect((await go("close")).status).toBe(204);
    expect((await go("", { title: "Anders" })).body.error.code).toBe("DOC_CASE_CLOSED");
    await expect(sys.owner.query("DELETE FROM doc_case_event")).rejects.toThrow();
  });
  test("Verzeichnis: Drittland nur mit Grundlage, Prüfung verlangt vollständige Angaben", async () => {
    const add = (x: object) => owner.call("POST", "/api/v1/privacy/processors", { name: "Rechenzentrum", ...x });
    expect((await add({ status: "active", thirdCountry: true, country: "US" })).body.error.details).toHaveLength(2);
    const id = (await add({ status: "active", thirdCountry: true, country: "US", transferBasis: "scc", contractSignedOn: "2026-01-01" })).body.id;
    const list = (await owner.get("/api/v1/privacy/processing")).body.value, row = list.find((x: { role: string }) => x.role === "controller");
    expect(list.every((x: { status: string }) => x.status === "draft")).toBe(true);
    expect((await owner.call("PUT", `/api/v1/privacy/processing/${row.id}/processors`, { ids: [id] }, match(row.version))).status).toBe(204);
    expect((await owner.call("POST", `/api/v1/privacy/processing/${row.id}/review`, undefined, match(row.version + 1))).status).toBe(204);
    const empty = (await owner.call("POST", "/api/v1/privacy/processing", { name: "Leer", role: "controller" })).body;
    expect((await owner.call("POST", `/api/v1/privacy/processing/${empty.id}/review`, undefined, match(1))).status).toBe(422);
  });
  test("Vorlagen werden als Fassung abgelegt; Einwilligungen lassen nur den Widerruf zu", async () => {
    const paper = (await owner.get("/api/v1/privacy/papers")).body.value[0];
    expect(paper.gaps).toBeGreaterThan(3);
    const filed = await owner.call("POST", `/api/v1/privacy/papers/${paper.id}/file`, undefined, match(paper.version));
    expect(filed.body).toMatchObject({ versionNo: 1 });
    const id = (await owner.call("POST", "/api/v1/privacy/consents", { personName: "A", purpose: "B", wording: "C", channel: "web", grantedOn: today })).body.id;
    expect((await owner.call("POST", `/api/v1/privacy/consents/${id}/withdraw`, { on: today, channel: "email" }, match(1))).status).toBe(204);
    expect((await owner.call("POST", `/api/v1/privacy/consents/${id}/withdraw`, { on: today, channel: "email" }, match(2))).status).toBe(409);
    await expect(sys.owner.query("UPDATE doc_consent SET wording = 'x' WHERE id = $1", [id])).rejects.toMatchObject({ code: "NX201" });
  });
});
