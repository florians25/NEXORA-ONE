import { randomUUID } from "node:crypto";
import { addDays, localDay, writeCii } from "@nexora/domain";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { parseMail, receive, type InboundContext } from "../src/modules/communication/inbound.ts";
import { storageOf } from "../src/modules/communication/index.ts";
import { Stores } from "../src/modules/communication/storage.ts";
import { model } from "../src/modules/model.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, technician: TestClient, books: TestClient, sued: TestClient, mara: TestClient, tenant: string, ctx: InboundContext;
const O = "/odata/v4", C = "/api/v1/communication", F = "/api/v1/finance/einvoices", K = "/api/v1/knowledge", any = { "if-match": "*" };
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const setting = (change: string) => sys.owner.query(`UPDATE mail_settings SET ${change} WHERE tenant_id = $1`, [tenant]);
const notes = async (who: TestClient, event: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as any[]).filter((n) => n.event === event);
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, technician, books, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await owner.get("/api/v1/me")).body.tenant.id;
  const storage = storageOf(sys.config);
  ctx = { db: sys.db, config: sys.config, stores: new Stores(storage), storage, model };
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

describe("E-Rechnungen aus dem Postfach", () => {
  const today = localDay(Date.now(), "Europe/Berlin"), party = { street: "Weg 1", postalCode: "60326", city: "Frankfurt", country: "DE" };
  const cii = (number: string, seller = { name: "Serverwerk Hosting GmbH", vatId: "DE136695976" }) => writeCii({
    profile: "zugferd", number, typeCode: "380", date: today, dueOn: addDays(today, 10), currency: "EUR", buyerReference: "", orderReference: "", notes: [], preceding: [], seller: { ...seller, ...party, taxNumber: "", email: "a@b.example" },
    buyer: { name: "Nordlicht IT-Service GmbH", ...party, vatId: "", email: "" }, shipTo: null, payment: { method: "transfer", iban: "DE89370400440532013000", bic: "", holder: seller.name, creditorId: "", mandateReference: "", debtorIban: "" }, termsText: "", discount: null, discountPercent: "0",
    lines: [{ name: "Hosting", description: "", articleNumber: "", quantity: "1.000", unitCode: "MON", unitPrice: "100.0000", discountPercent: "0", netAmount: "100.00", serviceFrom: today, serviceTo: today, category: "S", rate: "19.00" }],
    exemptionReasons: {}, totals: { lineTotal: "100.00", discount: "0.00", net: "100.00", tax: "19.00", gross: "119.00", groups: [{ category: "S", rate: "19.00", lineTotal: "100.00", discount: "0.00", base: "100.00", tax: "19.00" }] },
  } as Parameters<typeof writeCii>[0]);
  /** Nachricht mit Anhängen, wie sie im Postfach ankommt */
  const arrive = async (from: string, files: Record<string, string>, headers: string[] = [], id: string = randomUUID()) => {
    const parts = Object.entries(files).map(([name, content]) => `--b\r\nContent-Type: application/xml\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content).toString("base64")}\r\n`).join("");
    const raw = Buffer.from([...headers, `From: ${from}`, "To: support@nordlicht.example", `Message-ID: <${id}@test>`, "Subject: Rechnung", "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/plain", "", "Anbei", `${parts}--b--`, ""].join("\r\n"));
    const result = await receive(ctx, tenant, await parseMail(raw), raw);
    return { result, mail: await one("SELECT * FROM mail_inbound WHERE tenant_id = $1 AND message_ref = $2", [tenant, `<${id}@test>`]) };
  };
  const inbox = async () => (await books.get(F)).body.value as any[];
  beforeEach(() => setting("auto_einvoice = true, auto_create = true, trusted_authserv = ''"));

  test("ausgeschaltet bleibt alles wie bisher; die Einstellung sichert nur die Verwaltung", async () => {
    await setting("auto_einvoice = false");
    const { result, mail } = await arrive("rechnung@serverwerk.example", { "r.xml": cii("SW-0") });
    expect([result, mail.reason, (await inbox()).filter((e) => e.number === "SW-0")]).toEqual(["review", "unknown_sender", []]);
    const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await owner.get(`${C}/settings`)).body;
    expect(current.autoEinvoice).toBe(false);
    expect((await technician.call("PUT", `${C}/settings`, { ...current, autoEinvoice: true }, { "if-match": `W/"${version}"` })).status).toBe(403);
    expect((await owner.call("PUT", `${C}/settings`, { ...current, autoEinvoice: true }, { "if-match": `W/"${version}"` })).status).toBeLessThan(300);
    expect((await owner.get(`${C}/settings`)).body.autoEinvoice).toBe(true);
  });

  test("lesbare Rechnungen landen einmal im Eingang, auch von automatischen Absendern; freigegeben wird nichts", async () => {
    const xml = cii("SW-1"), { result, mail } = await arrive("noreply@serverwerk.example", { "eins.xml": xml, "zwei.xml": cii("SW-2"), "kaputt.xml": "<a>" }, ["Auto-Submitted: auto-generated"]);
    expect(result).toBe("accepted");
    expect(mail).toMatchObject({ status: "accepted", reason: "einvoice", task_id: null, raw_key: null });
    const rows = (await inbox()).filter((e) => ["SW-1", "SW-2"].includes(e.number));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: "new", channel: "email", gross: "119.00", supplierInvoiceId: null });
    const notice = await notes(books, "einvoice_received");
    expect(notice.map((n) => n.data.number).sort()).toEqual(["SW-1", "SW-2"]);
    expect(notice[0].data).toMatchObject({ title: "Serverwerk Hosting GmbH", route: expect.stringMatching(/^finance\/e-invoices\?id=/) });
    expect(await notes(technician, "einvoice_received")).toEqual([]);
    const listed = (await owner.get(`${C}/inbound`)).body.value.find((m: any) => m.id === mail.id);
    expect(rows.map((e) => e.id)).toContain(listed.einvoiceId);
    // Dieselbe Datei in einer zweiten Nachricht: kein zweiter Eintrag und kein zweiter Hinweis
    expect((await arrive("noreply@serverwerk.example", { "nochmal.xml": xml })).mail.reason).toBe("einvoice");
    expect((await inbox()).filter((e) => e.number === "SW-1")).toHaveLength(1);
    expect(await notes(books, "einvoice_received")).toHaveLength(2);
    expect((await sued.get(F)).body.value).toEqual([]);
  });

  test("dieselbe Nachricht wirkt einmal", async () => {
    const id = randomUUID();
    expect((await arrive("noreply@serverwerk.example", { "r.xml": cii("SW-3") }, [], id)).result).toBe("accepted");
    expect((await arrive("noreply@serverwerk.example", { "r.xml": cii("SW-3") }, [], id)).result).toBe("duplicate");
  });

  test("eigene Rechnungen, Weiterleitungen von Kunden und unbestätigte Absender gehen nicht in den Eingang", async () => {
    const before = (await inbox()).length;
    // Der Kunde fragt zu unserer eigenen Rechnung: das ist ein Ticket
    const own = await arrive("mara@lindental.example", { "RE.xml": cii("RE-1", { name: "Nordlicht IT-Service GmbH", vatId: "" }) });
    expect(own.mail.task_id).not.toBeNull();
    // Er leitet eine fremde Rechnung weiter: ebenfalls eine Anfrage
    expect((await arrive("mara@lindental.example", { "fremd.xml": cii("SW-4") })).mail.task_id).not.toBeNull();
    // Nur ein Dokument ohne Rechnungsdaten
    expect((await arrive("info@serverwerk.example", { "a.xml": "<a/>" })).mail).toMatchObject({ status: "review", reason: "unknown_sender" });
    await setting("trusted_authserv = 'mx.nordlicht.example'");
    expect((await arrive("noreply@serverwerk.example", { "r.xml": cii("SW-5") })).mail.status).toBe("review");
    expect((await inbox()).length).toBe(before);
    expect((await arrive("noreply@serverwerk.example", { "r.xml": cii("SW-5") }, ["Authentication-Results: mx.nordlicht.example; dmarc=pass"])).mail.reason).toBe("einvoice");
  });

  test("ungewöhnlich viele Nachrichten eines Absenders prüft eine Person", async () => {
    await sys.owner.query("INSERT INTO mail_inbound (tenant_id, message_ref, from_address, status) SELECT $1, 'viel-' || n, 'viel@serverwerk.example', 'ignored' FROM generate_series(1, 20) n", [tenant]);
    expect((await arrive("viel@serverwerk.example", { "r.xml": cii("SW-6") })).mail.status).toBe("review");
  });
});

test("Überschrittene interne Frist: E-Mail an das Team, abschaltbar je Person, ohne Wirkung nach außen", async () => {
  await sys.owner.query("UPDATE mail_settings SET mode = 'record', from_name = 'Nordlicht', from_address = 'post@nordlicht.example', bound_origin = $2 WHERE tenant_id = $1", [tenant, sys.config.publicUrl.origin]);
  const queue = await one("SELECT id, name FROM ticket_queue WHERE tenant_id = $1 ORDER BY name LIMIT 1", [tenant]);
  await sys.owner.query("UPDATE ticket_queue SET takeover_minutes = 5 WHERE id = $1", [queue.id]);
  await sys.owner.query("DELETE FROM ticket_queue_member WHERE queue_id = $1", [queue.id]);
  const late = async () => {
    const t = (await mara.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Kasse steht", Description: "Seit heute" })).body;
    expect((await owner.call("PATCH", `${O}/Tickets(${t.ID})`, { QueueID: queue.id, AssigneeID: null }, any)).status).toBeLessThan(300);
    await sys.owner.query("UPDATE ola_clock SET started_at = now() - interval '14 days' WHERE task_id = $1 AND ended_at IS NULL", [t.ID]);
    await sys.owner.query("UPDATE job SET finished_at = now() - interval '5 minutes' WHERE kind = 'itsm.ola'");
    await sys.owner.query("SELECT schedule_itsm_jobs()");
    await sys.worker.drain();
    return { t, mails: (await sys.owner.query("SELECT recipient, subject, body FROM mail_outbound WHERE template = 'staff_ola' AND task_id = $1 ORDER BY recipient", [t.ID])).rows };
  };
  const { t, mails } = await late(), to = mails.map((m) => m.recipient);
  expect(to).toContain("technik@nordlicht.example");
  expect(to.every((a) => a.endsWith("@nordlicht.example"))).toBe(true);
  expect(mails[0].subject).toBe(`Interne Frist überschritten: ${t.Number} Kasse steht`);
  expect(mails[0].body).toContain(`länger als vereinbart bei ${queue.name}: noch nicht übernommen`);
  expect(mails[0].body).toContain(`/#/tickets/${t.ID}`);
  expect((await technician.call("PUT", "/api/v1/me/notification-preferences/ola_overdue", { app: true, email: false }, any)).status).toBeLessThan(300);
  const second = await late();
  expect(second.mails.map((m) => m.recipient)).toEqual(to.filter((a) => a !== "technik@nordlicht.example"));
  expect(await notes(technician, "ola_overdue")).toHaveLength(2);
});

test("Häufige Fragen: ein Haken am Artikel genügt; Kunden sehen nur, was für sie freigegeben ist", async () => {
  const add = async (body: object) => {
    const { id } = (await owner.call("POST", `${K}/editorial`, body)).body;
    for (const action of ["submit", "publish"]) expect((await owner.call("POST", `${K}/editorial/${id}/status`, { action }, any)).status).toBe(204);
    return id as string;
  };
  const faq = async (who: TestClient) => ((await who.get(`${K}/faq`)).body.value as any[]).map((q) => q.title);
  const customers = await add({ title: "Wie erreiche ich den Notdienst?", body: "Unter der Notfallnummer.", visibility: "customers", faq: true });
  await add({ title: "Wo liegt der Ersatzschlüssel?", body: "Im Tresor.", visibility: "internal", faq: true });
  const plain = await add({ title: "Lange Anleitung", body: "Text", visibility: "customers" });
  expect(await faq(technician)).toEqual(expect.arrayContaining(["Wie erreiche ich den Notdienst?", "Wo liegt der Ersatzschlüssel?"]));
  const seen = await faq(mara);
  expect(seen).toContain("Wie erreiche ich den Notdienst?");
  expect(seen).not.toContain("Wo liegt der Ersatzschlüssel?");
  expect(seen).not.toContain("Lange Anleitung");
  expect(await faq(sued)).not.toContain("Wie erreiche ich den Notdienst?");
  // Der Haken gilt sofort, ohne neue Version; wer ihn nicht mitschickt, ändert ihn nicht
  const save = (id: string, change: object) => owner.call("PUT", `${K}/editorial/${id}`, change, any);
  expect((await save(plain, { title: "Lange Anleitung", body: "Text", faq: true })).status).toBe(204);
  expect(await faq(mara)).toContain("Lange Anleitung");
  expect((await save(plain, { title: "Lange Anleitung", body: "Text" })).status).toBe(204);
  expect((await owner.get(`${K}/editorial/${plain}`)).body).toMatchObject({ faq: true, latestNo: 1, status: "published" });
  expect((await owner.call("POST", `${K}/editorial/${customers}/status`, { action: "archive" }, any)).status).toBe(204);
  expect(await faq(mara)).not.toContain("Wie erreiche ich den Notdienst?");
});
