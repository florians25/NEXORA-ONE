import { localDay } from "@nexora/domain";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parseMail, receive, type InboundContext } from "../src/modules/communication/inbound.ts";
import { storageOf } from "../src/modules/communication/index.ts";
import { Stores } from "../src/modules/communication/storage.ts";
import { model } from "../src/modules/model.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Antworten von Lieferanten: vom versendeten Beleg über das Postfach zurück an den Beleg

const P = "/api/v1/purchase", any = { "if-match": "*" }, INBOX = "eingang@nordlicht.example";
const sent: { to: string[]; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS"],
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => { sent.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(parts).toString("utf8").replace(/\r\n[ \t]+/g, " ") }); done(); });
  },
});
let sys: TestSystem, nord: TestClient, sued: TestClient, mara: TestClient, tech: TestClient, tenant: string, alpen: string, server: string, ctx: InboundContext;
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const setting = (change: string) => sys.owner.query(`UPDATE mail_settings SET ${change} WHERE tenant_id = $1`, [tenant]);
const ok = async (call: Promise<{ status: number; body: unknown }>, status = 200) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as any;
};
const code = async (call: Promise<{ status: number; body: any }>) => { const r = await call; return [r.status, r.body?.error?.code]; };
const act = (who: TestClient, path: string, body: object = {}, match: Record<string, string> = any) => who.call("POST", `${P}/${path}`, body, match);
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const notes = async (who: TestClient, route: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as any[]).filter((n) => n.event === "supplier_reply" && n.data.route === route);
const row = async (set: string, id: string) => (await nord.get(`/odata/v4/${set}?$filter=ID eq ${id}`)).body.value[0];
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, "im").exec(raw)?.[1]?.trim() ?? "";

beforeAll(async () => {
  await new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); });
  sys = await startTestSystem();
  [nord, sued, mara, tech] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  ({ id: alpen, tenant_id: tenant } = await one("SELECT id, tenant_id FROM business_partner WHERE name LIKE 'Alpen Distribution%'"));
  server = (await one("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).id;
  const storage = storageOf(sys.config);
  ctx = { db: sys.db, config: sys.config, stores: new Stores(storage), storage, model };
  await sys.worker.drain();
  await setting(`mode = 'live', bound_origin = '${sys.config.publicUrl.origin}', from_name = 'Nordlicht', from_address = 'service@nordlicht.example', smtp_host = '127.0.0.1', smtp_port = ${(smtp.server.address() as AddressInfo).port}, smtp_security = 'none', inbound_enabled = true, inbound_address = '${INBOX}', plus_addressing = true, trusted_authserv = ''`);
}, 90_000);
afterAll(async () => { await sys?.stop(); await new Promise<void>((done) => { smtp.close(done); }); });

interface Sent { from: string; to?: string; subject?: string; headers?: string[]; text?: string; html?: string; files?: Record<string, string> }
/** Nachricht des Lieferanten, wie sie im Postfach ankommt */
const arrive = async ({ from, to = INBOX, subject = "AW: Ihre Nachricht", headers = [], text = "Danke, wir liefern.", html, files = {} }: Sent, id: string = randomUUID()) => {
  const parts = Object.entries(files).map(([name, content]) => `--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content).toString("base64")}\r\n`).join("");
  const raw = Buffer.from([...headers, `From: ${from}`, `To: ${to}`, `Message-ID: <${id}@test>`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=b", "", "--b", `Content-Type: text/${html ? "html" : "plain"}; charset=utf-8`, "", html ?? text, `${parts}--b--`, ""].join("\r\n"));
  const result = await receive(ctx, tenant, await parseMail(raw), raw);
  return { result, mail: await one("SELECT * FROM mail_inbound WHERE tenant_id = $1 AND message_ref = $2", [tenant, `<${id}@test>`]), again: async () => receive(ctx, tenant, await parseMail(raw), raw) };
};
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
const order = async () => {
  const { id } = await ok(nord.call("POST", `${P}/orders`, { supplierId: alpen, items: [{ name: "Netzteil 65 W", quantity: "2", unitPrice: "19.90" }] }), 201);
  if ((await ok(act(nord, `orders/${id}/submit`))).status === "approval") await ok(act(nord, `orders/${id}/approve`));
  await ok(act(nord, `orders/${id}/order`));
  return id as string;
};
const mailed = async (path: string, body: object) => {
  const start = sent.length;
  await ok(act(nord, path, { operationId: randomUUID(), ...body }));
  await sys.worker.drain();
  return sent.slice(start);
};
const view = (id: string, kind = "orders") => ok(nord.get(`${P}/${kind}/${id}`));

describe("Antwort auf eine Bestellung", () => {
  test("landet über die signierte Kennung am Beleg, meldet sich bei der sendenden Person und legt kein Ticket an", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" }), tickets = (await one("SELECT count(*)::int AS n FROM task")).n;
    const replyTo = header(mail!.raw, "Reply-To");
    expect(replyTo).toMatch(/^eingang\+nv[a-z2-7]{42}@nordlicht\.example$/);
    const first = await arrive({ from: "Eva Kern <einkauf@alpen.example>", to: replyTo, html: "<p>Liefertermin <b>Freitag</b></p><script>alert(1)</script><img src=\"http://spur.example/x.png\">", files: { "auftrag.pdf": PDF } });
    expect([first.result, first.mail.status, first.mail.task_id]).toEqual(["accepted", "accepted", null]);
    expect(await first.again()).toBe("duplicate");
    expect((await one("SELECT count(*)::int AS n FROM task")).n).toBe(tickets);

    const po = await view(id);
    expect(po.pendingReplies).toEqual([]);
    expect(po.replies).toMatchObject([{ from: "einkauf@alpen.example", fromName: "Eva Kern", automatic: false, readAt: null, files: [{ fileName: "auftrag.pdf", mimeType: "application/pdf", documentId: null }] }]);
    expect(po.replies[0].body).toContain("Freitag");
    expect(po.replies[0].body).not.toMatch(/<|alert|spur\.example/);
    expect((await row("PurchaseOrders", id)).NewReplies).toBe(1);
    expect(await notes(nord, `purchase/orders/${id}`)).toMatchObject([{ data: { number: po.number, actor: "Eva Kern" } }]);

    // Allein der Bezug auf die Message-ID genügt ebenso
    await arrive({ from: "einkauf@alpen.example", headers: [`In-Reply-To: ${header(mail!.raw, "Message-ID")}`], text: "Nachtrag" });
    expect((await view(id)).replies.map((r: any) => r.body)[0]).toContain("Nachtrag");

    const [latest] = (await view(id)).replies;
    expect((await act(nord, `replies/${latest.id}/read`, {}, {})).status).toBe(428);
    expect((await act(nord, `replies/${latest.id}/read`, {}, { "if-match": 'W/"99"' })).status).toBe(412);
    await ok(act(nord, `replies/${latest.id}/read`, {}, etag(latest)), 204);
    expect((await view(id)).replies[0]).toMatchObject({ readBy: expect.stringMatching(/\w/), readAt: expect.any(String) });
    expect((await row("PurchaseOrders", id)).NewReplies).toBe(1);
    // Wer antwortet, hat die Nachrichten gelesen; der Verlauf verweist auf die letzte Antwort
    const [next] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" });
    expect((await row("PurchaseOrders", id)).NewReplies).toBe(0);
    expect(header(next!.raw, "References")).toMatch(/@test>/);
  });

  test("Anhang: ansehen mit Recht, gesperrt solange der Virenscanner nicht frei gibt; Texte bleiben unveränderlich", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" });
    await arrive({ from: "einkauf@alpen.example", to: header(mail!.raw, "Reply-To"), files: { "ab.pdf": PDF } });
    const [reply] = (await view(id)).replies, file = reply.files[0], url = `${P}/replies/files/${file.id}/content`;
    expect((await nord.get(url)).status).toBe(200);
    for (const [who, status] of [[mara, 403], [tech, 403], [sued, 404]] as const) expect((await who.get(url)).status).toBe(status);
    expect((await act(sued, `replies/${reply.id}/read`, {}, etag(reply))).status).toBe(404);
    expect((await act(mara, `replies/${reply.id}/read`, {}, etag(reply))).status).toBe(403);
    // Als Angebot ablegbar ist nur, was zu einer Anfrage kam
    expect(await code(act(nord, `replies/files/${file.id}/quote`))).toEqual([409, "STATE_INVALID"]);
    await sys.owner.query("UPDATE supply_reply_file SET scan_status = 'pending' WHERE id = $1", [file.id]);
    expect(await code(nord.get(url))).toEqual([409, "FILE_PENDING"]);
    await sys.owner.query("UPDATE supply_reply_file SET scan_status = 'infected' WHERE id = $1", [file.id]);
    expect(await code(nord.get(url))).toEqual([403, "FILE_INFECTED"]);
    await expect(sys.owner.query("UPDATE supply_reply SET body = 'x' WHERE id = $1", [reply.id])).rejects.toThrow(/immutable/);
    await expect(sys.owner.query("DELETE FROM supply_reply WHERE id = $1", [reply.id])).rejects.toThrow(/immutable/);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'supply_reply' AND entity_id = $1", [reply.id])).n).toBe(1);
  });

  test("Abwesenheitsnotiz mit gültiger Kennung ist am Beleg als automatisch erkennbar", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" });
    const { result } = await arrive({ from: "einkauf@alpen.example", to: header(mail!.raw, "Reply-To"), headers: ["Auto-Submitted: auto-replied"], text: "Bin im Urlaub" });
    expect(result).toBe("accepted");
    expect((await view(id)).replies).toMatchObject([{ automatic: true }]);
  });
});

describe("Zweifelhafte Nachrichten", () => {
  test("fremder Absender, gefälschte Kennung und bloße Nummer gehen zur Prüfung, nie blind an den Beleg", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" }), to = header(mail!.raw, "Reply-To"), { number } = await view(id);
    const forged = to.replace(/(nv[a-z2-7]{41})([a-z2-7])/, (_x, head: string, last: string) => head + (last === "a" ? "b" : "a"));
    const cases = [
      ["sender_mismatch", { from: "fremd@anderswo.example", to }], ["invalid_token", { from: "einkauf@alpen.example", to: forged, subject: `AW: Bestellung ${number}` }],
      ["subject_only", { from: "einkauf@alpen.example", subject: `AW: Bestellung ${number}` }], ["staff_sender", { from: "technik@nordlicht.example", to }],
    ] as [string, Sent][];
    for (const [reason, m] of cases) {
      const { result, mail: kept } = await arrive(m);
      expect([result, kept.reason, kept.task_id, kept.suggested_order_id]).toEqual(["review", reason, null, id]);
    }
    const po = await view(id);
    expect(po.replies).toEqual([]);
    expect(po.pendingReplies.map((m: any) => m.reason).sort()).toEqual(["invalid_token", "sender_mismatch", "staff_sender", "subject_only"]);
    expect((await row("PurchaseOrders", id)).NewReplies).toBe(4);
    expect((await notes(nord, `purchase/orders/${id}`)).every((n) => n.data.reason === "review")).toBe(true);
    // Die Prüfablage nennt den Beleg
    const review = (await nord.get("/api/v1/communication/inbound?status=review")).body.value.filter((m: any) => m.documentId === id);
    expect(review[0]).toMatchObject({ documentKind: "orders", documentNumber: number });

    // Nicht bestätigte Echtheit, sobald ein prüfender Server eingetragen ist
    await setting("trusted_authserv = 'mx.nordlicht.example'");
    expect((await arrive({ from: "einkauf@alpen.example", to })).mail.reason).toBe("not_authenticated");
    await setting("trusted_authserv = ''");
  });

  test("Kennung eines Mandanten gilt nicht beim anderen", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" });
    const other = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@suedwind.example'")).tenant_id;
    const raw = Buffer.from([`From: einkauf@alpen.example`, `To: ${header(mail!.raw, "Reply-To")}`, "Message-ID: <fremd@test>", "Subject: AW", "", "Hallo", ""].join("\r\n"));
    expect(await receive(ctx, other, await parseMail(raw), raw)).toBe("review");
    expect((await one("SELECT reason, suggested_order_id FROM mail_inbound WHERE tenant_id = $1 AND message_ref = '<fremd@test>'", [other]))).toEqual({ reason: "invalid_token", suggested_order_id: null });
    expect((await view(id)).replies).toEqual([]);
  });

  test("Übernehmen legt Text und Anhang ab und trägt auf Wunsch den Ansprechpartner ein; Verwerfen entfernt", async () => {
    const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" }), to = header(mail!.raw, "Reply-To");
    await arrive({ from: "Neu Kollege <neu@alpen.example>", to, text: "Ich vertrete Frau Kern.", files: { "ab.pdf": PDF } });
    let [m] = (await view(id)).pendingReplies;
    expect((await act(mara, `replies/pending/${m.id}/accept`, {}, etag(m))).status).toBe(403);
    expect((await act(sued, `replies/pending/${m.id}/accept`, {}, etag(m))).status).toBe(404);
    expect((await act(nord, `replies/pending/${m.id}/accept`, {}, {})).status).toBe(428);
    await ok(act(nord, `replies/pending/${m.id}/accept`, { createContact: true }, etag(m)));
    expect(await view(id)).toMatchObject({ pendingReplies: [], replies: [{ from: "neu@alpen.example", files: [{ fileName: "ab.pdf" }] }] });
    expect((await one("SELECT count(*)::int AS n FROM contact WHERE partner_id = $1 AND email = 'neu@alpen.example'", [alpen])).n).toBe(1);
    expect((await act(nord, `replies/pending/${m.id}/accept`, {}, etag(m))).status).toBeGreaterThanOrEqual(400);
    // Ab jetzt ist der Absender bekannt
    expect((await arrive({ from: "neu@alpen.example", to })).result).toBe("accepted");
    await arrive({ from: "werbung@anderswo.example", to });
    [m] = (await view(id)).pendingReplies;
    await ok(act(nord, `replies/pending/${m.id}/discard`, {}, etag(m)), 204);
    expect((await view(id)).pendingReplies).toEqual([]);
    expect(await one("SELECT status, body, raw_key FROM mail_inbound WHERE id = $1", [m.id])).toEqual({ status: "discarded", body: "", raw_key: null });
  });
});

test("Anfrage: jeder Lieferant antwortet an seine Einladung; der Anhang wird mit einem Klick zum Angebot in der Ablage", async () => {
  const { id } = await ok(nord.call("POST", `${P}/inquiries`, { supplierIds: [alpen, server], items: [{ name: "Lüfter", quantity: "3" }] }), 201);
  await ok(act(nord, `inquiries/${id}/send`));
  const [a, b] = (await view(id, "inquiries")).suppliers;
  const mails = await mailed(`inquiries/${id}/mail`, { recipients: [{ invitationId: a.id, recipient: "a@eins.example" }, { invitationId: b.id, recipient: "b@zwei.example" }] });
  const of = (to: string) => header(mails.find((m) => m.to.includes(to))!.raw, "Reply-To");
  expect(of("a@eins.example")).not.toBe(of("b@zwei.example"));
  await arrive({ from: "b@zwei.example", to: of("b@zwei.example"), files: { "angebot.pdf": PDF } });
  // Die Kennung des einen hilft dem anderen Lieferanten nicht
  expect((await arrive({ from: "a@eins.example", to: of("b@zwei.example") })).mail).toMatchObject({ reason: "sender_mismatch", suggested_invitation_id: b.id });
  let q = await view(id, "inquiries");
  expect(q.replies).toMatchObject([{ ref: b.id, files: [{ fileName: "angebot.pdf" }] }]);
  expect((await row("SupplierInquiries", id)).NewReplies).toBe(2);

  const file = q.replies[0].files[0];
  expect((await act(mara, `replies/files/${file.id}/quote`)).status).toBe(403);
  expect((await act(sued, `replies/files/${file.id}/quote`)).status).toBe(404);
  const doc = await ok(act(nord, `replies/files/${file.id}/quote`), 201);
  expect(await ok(act(nord, `replies/files/${file.id}/quote`))).toEqual(doc);
  q = await view(id, "inquiries");
  expect(q.replies[0].files[0]).toMatchObject({ documentId: doc.id, documentNumber: doc.number });
  expect(await one("SELECT r.partner_id, l.object_type, l.object_id FROM doc_record r JOIN doc_link l ON l.document_id = r.id WHERE r.id = $1", [doc.id])).toEqual({ partner_id: b.supplierId, object_type: "supplier_inquiry", object_id: id });
});

test("Rahmenvereinbarung bekommt ihre Antworten ebenso", async () => {
  const product = (await one("INSERT INTO product (tenant_id, number, kind, name, unit, stocked, tracking, sales_price) VALUES ($1,'RV-9','goods','Toner','Stück',true,'none','80') RETURNING id", [tenant])).id;
  const { id } = await ok(nord.call("POST", `${P}/agreements`, { supplierId: alpen, validFrom: localDay(Date.now(), "Europe/Berlin"), validTo: null, items: [{ productId: product, quantity: "20", unitPrice: "39.50" }] }), 201);
  await ok(act(nord, `agreements/${id}/activate`));
  const [mail] = await mailed(`agreements/${id}/mail`, { recipient: "einkauf@alpen.example" });
  await arrive({ from: "einkauf@alpen.example", to: header(mail!.raw, "Reply-To") });
  expect((await view(id, "agreements")).replies).toHaveLength(1);
  expect((await row("PurchaseAgreements", id)).NewReplies).toBe(1);
});

test("ohne eingerichteten Abruf bleibt die Antwortadresse die der sendenden Person", async () => {
  await setting("inbound_enabled = false");
  const id = await order(), [mail] = await mailed(`orders/${id}/mail`, { recipient: "einkauf@alpen.example" });
  expect(header(mail!.raw, "Reply-To")).toBe("inhaber@nordlicht.example");
  expect(mail!.raw).not.toMatch(/nv[a-z2-7]{42}/);
  await setting("inbound_enabled = true");
});
