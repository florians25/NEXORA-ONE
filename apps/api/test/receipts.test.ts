import { readFileSync } from "node:fs";
import { addMonths, localDay } from "@nexora/domain";
import PDFDocument from "pdfkit";
import { afterAll, beforeAll, expect, test } from "vitest";
import { imagePixels, readText } from "../src/modules/documents/ocr.ts";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let accounting: TestClient, technician: TestClient, other: TestClient, customer: TestClient, bank: string;
const today = localDay(Date.now(), "Europe/Berlin"), de = today.split("-").reverse().join("."), F = "/api/v1/finance", L = `${F}/ledger`, R = `${F}/receipts`, Q = `${F}/quick-booking`;
const from = addMonths(`${today.slice(0, 7)}-01`, -6);
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const code = (r: { body: { error: { code: string; details?: { code: string; target: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
interface Receipt { id: string; version: number; number: string; state: string; readState: string; amount: string | null; receiptDate: string | null; seller: string; documentNo: string; taxes: object[]; twin: string | null; usual: { accountId: string } | null; matches: { id: string; entryId: string | null }[]; entries: { id: string; kind: string; reversed: boolean }[] }

const photo = readFileSync(new URL("./fixtures/kassenbon.jpg", import.meta.url));
const pdf = (lines: string[], image?: Buffer) => new Promise<Buffer>((done) => {
  const d = new PDFDocument({ compress: false }), parts: Buffer[] = [];
  d.on("data", (x: Buffer) => parts.push(x)).on("end", () => done(Buffer.concat(parts)));
  if (image) d.image(image, 0, 0, { width: 600 });
  for (const l of lines) d.text(l);
  d.end();
});
const send = (content: Buffer, name: string, client = accounting, more = "") => client.raw("POST", `${R}?fileName=${name}${more}`, { payload: content, headers: { "content-type": "application/octet-stream" } });
async function put(content: Buffer, name: string, more = ""): Promise<Receipt> {
  const r = await send(content, name, accounting, more);
  expect(r.statusCode, r.body).toBe(201);
  await sys.worker.drain();
  return get(r.json().id as string);
}
const list = async (state = "open") => (await accounting.get(`${R}?state=${state}`)).body.value as Receipt[];
const get = async (id: string) => (await accounting.get(`${R}/${id}`)).body as Receipt;
const opened = async (id: string) => (await list()).find((r) => r.id === id)!;
const receipt = (seller: string, amount: string, no: string, tax = "") => pdf([seller, `Datum ${de}`, `Beleg-Nr. ${no}`, `Summe ${amount}`, tax]);
const entry = async (id: string) => (await accounting.get(`${L}/journal/${id}`)).body as { source: string; document: string; documentDate: string; text: string; receipts: { number: string }[]; lines: { account: string; debit: string; credit: string }[] };
const flat = (e: Awaited<ReturnType<typeof entry>>) => e.lines.map((l) => [l.account, l.debit, l.credit]);
const accountId = async (number: string) => ((await accounting.get(`${L}/choices`)).body.accounts as { id: string; number: string }[]).find((a) => a.number === number)!.id;
let n = 0;
async function statement(rows: [string, string, string][]) {
  const text = ["Buchungstag;Wertstellung;Name Zahlungsbeteiligter;IBAN Zahlungsbeteiligter;Verwendungszweck;Betrag;Waehrung", ...rows.map(([amount, name, purpose]) => [de, de, name, "", purpose, amount.replace(".", ","), "EUR"].join(";"))].join("\n");
  const r = await accounting.raw("POST", `${F}/bank-accounts/${bank}/statements?fileName=beleg-${++n}.csv`, { payload: Buffer.from(text), headers: { "content-type": "application/octet-stream" } });
  expect(r.statusCode, r.body).toBe(201);
}
const transactions = async () => (await accounting.get(Q)).body.value as { id: string; version: number; purpose: string; receipt: { id: string } | null }[];

beforeAll(async () => {
  sys = await startTestSystem();
  [accounting, technician, other, customer] = await Promise.all(["buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient];
  bank = (await accounting.get(`${F}/settings`)).body.bankAccounts[0].id;
  const s = (await accounting.get(`${F}/settings`)).body.settings;
  expect((await accounting.call("POST", `${L}/activate`, { chart: "SKR03", from }, etag(s))).status).toBe(204);
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys.stop());

test("Foto wird gelesen, bleibt unverändert und ist im Volltext auffindbar", async () => {
  const r = await put(photo, "bon.jpg");
  expect(r).toMatchObject({ readState: "done", state: "open", amount: "93.82", receiptDate: "2026-12-18", seller: "Bürowelt Hansen GmbH", documentNo: "4711-0815", taxes: [{ rate: "19", gross: "93.82" }] });
  expect(r.number).toMatch(/^33\d{5}$/);
  const file = await accounting.raw("GET", `${R}/${r.id}/content?inline=true`);
  expect(file.statusCode, file.body.slice(0, 300)).toBe(200);
  expect(file.rawPayload.equals(photo)).toBe(true);
  expect(file.headers["content-disposition"]).toMatch(/^inline/);
  const found = (await accounting.get("/api/v1/documents?q=Druckerpapier")).body.value as { source: string; number: string }[];
  expect(found).toContainEqual(expect.objectContaining({ source: "receipt", number: r.number }));
  // Dieselbe Datei legt keinen zweiten Beleg an
  const again = await send(photo, "kopie.jpg");
  expect([again.statusCode, again.json().id, again.json().duplicate]).toEqual([200, r.id, true]);
}, 60_000);

test("Gescanntes PDF ohne Text geht durch die Texterkennung, PDF mit Text nicht", async () => {
  const scanned = await readText(await pdf([], photo), "application/pdf", "scan.pdf");
  expect(scanned.text).toContain("Hansen");
  expect((await readText(await pdf(["Nur Text"]), "application/pdf", "text.pdf")).text).toContain("Nur Text");
  expect((await readText(await pdf([]), "application/pdf", "leer.pdf")).state).toBe("empty");
}, 60_000);

test("Beschädigte und übergroße Bilder brechen nichts ab", async () => {
  const broken = await put(Buffer.concat([photo.subarray(0, 2000), Buffer.alloc(3000, 7)]), "kaputt.jpg");
  expect(["failed", "empty"]).toContain(broken.readState);
  const bomb = Buffer.alloc(64);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bomb);
  bomb.writeUInt32BE(60_000, 16); bomb.writeUInt32BE(60_000, 20);
  expect(imagePixels(bomb)).toBe(3_600_000_000);
  expect((await readText(bomb, "image/png", "bombe.png")).state).toBe("failed");
  expect(imagePixels(photo)).toBeGreaterThan(1_000_000);
}, 90_000);

test("Barbeleg auf zwei Konten mit zwei Steuersätzen buchen", async () => {
  const r = await put(await receipt("Frischemarkt Kiel", "34,70", "A-77", "MwSt 19 % 10,00 1,90 11,90\nMwSt 7 % 21,31 1,49 22,80"), "markt.pdf");
  expect(r.taxes).toHaveLength(2);
  const [office, other19, cash] = await Promise.all([accountId("4930"), accountId("4660"), accountId("1000")]);
  const body = { direction: "out", receiptDate: today, seller: r.seller, document: r.documentNo, paidId: cash, lines: [{ accountId: office, taxKey: "input_19", amount: "11.90" }, { accountId: other19, taxKey: "input_7", amount: "22.80" }] };
  expect((await accounting.call("POST", `${R}/${r.id}/book`, body)).status).toBe(428);
  expect(code(await accounting.call("POST", `${R}/${r.id}/book`, { ...body, paidId: undefined }, etag(r)))).toBe("REQUIRED");
  const done = await accounting.call("POST", `${R}/${r.id}/book`, body, etag(r));
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  const e = await entry(done.body.id);
  expect(e).toMatchObject({ source: "manual", document: "A-77", documentDate: today, text: "Frischemarkt Kiel A-77", receipts: [{ number: r.number }] });
  expect(flat(e)).toEqual([["4930", "10.00", "0.00"], ["1576", "1.90", "0.00"], ["4660", "21.31", "0.00"], ["1571", "1.49", "0.00"], ["1000", "0.00", "34.70"]]);
  const after = await get(r.id);
  expect(after).toMatchObject({ state: "booked", entries: [{ kind: "booked", reversed: false }] });
  expect(code(await accounting.call("POST", `${R}/${r.id}/book`, body, etag(after)))).toBe("RECEIPT_DONE");
  // Der Nachweis lässt sich nicht lösen; nach dem Storno bleibt er an der alten Buchung und der Beleg ist wieder frei
  expect((await accounting.call("DELETE", `${R}/${r.id}/entries/${done.body.id}`, undefined, etag(after))).status).toBe(409);
  expect((await accounting.call("POST", `${L}/journal/${done.body.id}/reverse`, { postedOn: today, reason: "Falsches Konto" })).status).toBeLessThan(300);
  expect(await get(r.id)).toMatchObject({ state: "open", entries: [{ reversed: true }] });
  expect((await entry(done.body.id)).receipts).toHaveLength(1);
});

test("Beleg findet seinen Kontoumsatz; der nächste Beleg desselben Ausstellers kennt das Konto", async () => {
  await statement([["-119.00", "KARTE 4711", "Einkauf Toner"], ["-59.50", "KARTE 4711", "Einkauf Papier"]]);
  const r = await put(await receipt("Bürowelt Nord GmbH", "119,00", "B-1", "inkl. 19 % MwSt 19,00"), "toner.pdf"), office = await accountId("4930");
  const row = await opened(r.id), t = (await transactions()).find((x) => x.purpose === "Einkauf Toner")!;
  expect(row.matches).toMatchObject([{ id: t.id, entryId: null }]);
  expect(t.receipt).toMatchObject({ id: r.id });
  const wrong = await accounting.call("POST", `${R}/${r.id}/book`, { direction: "out", receiptDate: today, bankTransactionId: t.id, lines: [{ accountId: office, amount: "118.00" }] }, etag(r));
  expect(code(wrong)).toBe("SPLIT_TOTAL");
  const done = await accounting.call("POST", `${R}/${r.id}/book`, { direction: "out", receiptDate: today, seller: r.seller, document: "B-1", bankTransactionId: t.id, lines: [{ accountId: office, taxKey: "input_19", amount: "119.00" }] }, etag(r));
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  expect(await entry(done.body.id)).toMatchObject({ source: "bank", document: "B-1", receipts: [{ number: r.number }] });
  // Umsatz direkt mit dem vorgeschlagenen Beleg buchen
  const next = await put(await receipt("Bürowelt Nord GmbH", "59,50", "B-2"), "papier.pdf"), t2 = (await transactions()).find((x) => x.purpose === "Einkauf Papier")!;
  expect((await opened(next.id)).usual).toMatchObject({ accountId: office });
  const direct = await accounting.call("POST", `${F}/bank-transactions/${t2.id}/book`, { accountId: office, taxKey: "input_19", receiptId: next.id }, etag(t2));
  expect(direct.status, JSON.stringify(direct.body)).toBe(201);
  expect((await get(next.id)).state).toBe("booked");
});

test("Umsatz ohne Beleg aufteilen, Beleg später anhängen und wieder lösen", async () => {
  await statement([["-100.00", "Baumarkt", "Werkzeug und Blumen"]]);
  const t = (await transactions()).find((x) => x.purpose === "Werkzeug und Blumen")!, [a, b] = await Promise.all([accountId("4930"), accountId("4660")]), url = `${F}/bank-transactions/${t.id}/book`;
  expect(code(await accounting.call("POST", url, { lines: [{ accountId: a, amount: "60.00" }, { accountId: b, amount: "39.99" }] }, etag(t)))).toBe("SPLIT_TOTAL");
  expect((await accounting.call("POST", url, { accountId: a, lines: [{ accountId: a, amount: "100.00" }] }, etag(t))).status).toBe(400);
  const done = await accounting.call("POST", url, { lines: [{ accountId: a, amount: "60.00" }, { accountId: b, amount: "40.00" }] }, etag(t));
  expect(flat(await entry(done.body.id))).toEqual([["4930", "60.00", "0.00"], ["4660", "40.00", "0.00"], ["1200", "0.00", "100.00"]]);
  const r = await put(await receipt("Baumarkt", "100,00", "C-1"), "baumarkt.pdf");
  expect((await opened(r.id)).matches).toMatchObject([{ entryId: done.body.id }]);
  expect((await accounting.call("POST", `${R}/${r.id}/attach`, { entryId: done.body.id }, etag(r))).status).toBe(204);
  const attached = await get(r.id);
  expect(attached).toMatchObject({ state: "booked", entries: [{ kind: "attached" }] });
  expect((await accounting.call("DELETE", `${R}/${r.id}/entries/${done.body.id}`, undefined, etag(attached))).status).toBe(204);
  expect((await get(r.id)).state).toBe("open");
  // Hochladen direkt an der Buchung
  expect(await put(await receipt("Baumarkt", "100,00", "C-2"), "baumarkt2.pdf", `&entryId=${done.body.id}`)).toMatchObject({ state: "booked" });
  // Gleicher Aussteller, Tag und Betrag: Hinweis auf mögliche Doppelerfassung
  expect((await opened(r.id)).twin).toBeNull();
  const copy = await put(await receipt("Baumarkt", "100,00", "C-1 Kopie"), "baumarkt3.pdf");
  expect((await opened(copy.id)).twin).toBe(r.number);
});

test("Verwerfen verlangt einen Grund und lässt sich zurücknehmen; die Datei bleibt", async () => {
  const r = await put(await receipt("Privat", "9,99", "P-1"), "privat.pdf");
  expect((await accounting.call("POST", `${R}/${r.id}/discard`, { reason: "" }, etag(r))).status).toBe(400);
  expect((await accounting.call("POST", `${R}/${r.id}/discard`, { reason: "Privater Einkauf" }, etag(r))).status).toBe(204);
  const gone = (await list("discarded")).find((x) => x.id === r.id)!;
  expect((await accounting.raw("GET", `${R}/${r.id}/content`)).statusCode).toBe(200);
  expect((await accounting.call("POST", `${R}/${r.id}/restore`, undefined, etag(gone))).status).toBe(204);
  expect((await get(r.id)).state).toBe("open");
});

test("Nur PDF und Bilder, nur Buchhaltung, nur der eigene Mandant", async () => {
  expect((await send(Buffer.from("a;b"), "x.csv")).json().error.code).toBe("RECEIPT_TYPE");
  expect((await send(Buffer.from("MZ kein Bild"), "x.jpg")).statusCode).toBe(415);
  const [r] = await list();
  for (const c of [technician, customer]) {
    expect((await c.get(R)).status).toBe(403);
    expect((await c.raw("GET", `${R}/${r!.id}/content`)).statusCode).toBe(403);
    expect((await send(photo, "x.jpg", c)).statusCode).toBe(403);
  }
  expect((await other.get(`${R}/${r!.id}`)).status).toBe(404);
  expect((await other.raw("GET", `${R}/${r!.id}/content`)).statusCode).toBe(404);
  expect((await other.get(R)).body.value).toEqual([]);
  // Datei und Nummer sind auch in der Datenbank fest
  await expect(sys.owner.query("SET ROLE nexora_app; UPDATE receipt SET sha256 = repeat('0', 64)")).rejects.toThrow(/permission denied/);
  await sys.owner.query("RESET ROLE");
});
