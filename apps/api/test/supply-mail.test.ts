import { localDay } from "@nexora/domain";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { applyReport } from "../src/modules/communication/bounce.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const R = "/api/v1", C = `${R}/communication`, any = { "if-match": "*" };
const sent: { to: string[]; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS"],
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => { sent.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(parts).toString("utf8") }); done(); });
  },
});
let sys: TestSystem, nord: TestClient, sued: TestClient, mara: TestClient, tech: TestClient, tenant: string, alpen: string, server: string;
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
beforeAll(async () => {
  await new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); });
  sys = await startTestSystem();
  [nord, sued, mara, tech] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  ({ id: alpen, tenant_id: tenant } = await one("SELECT id, tenant_id FROM business_partner WHERE name LIKE 'Alpen Distribution%'"));
  server = (await one("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).id;
  await sys.worker.drain();
});
afterAll(async () => { await sys?.stop(); await new Promise<void>((done) => { smtp.close(done); }); });

const ok = async (call: Promise<{ status: number; body: unknown }>, status = 200) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
};
const code = async (call: Promise<{ status: number; body: { error?: { code: string } } }>) => { const r = await call; return [r.status, r.body.error?.code]; };
const mode = async (value: string) => {
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = await ok(nord.get(`${C}/settings`));
  await ok(nord.call("PUT", `${C}/settings`, { ...current, mode: value, fromName: "Nordlicht", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpPort: (smtp.server.address() as AddressInfo).port, smtpSecurity: "none" }, { "if-match": `W/"${version}"` }));
};
const act = (who: TestClient, path: string, body: object = {}, match: Record<string, string> = any) => who.call("POST", `${R}/purchase/${path}`, body, match);
const view = (id: string) => ok(nord.get(`${R}/purchase/orders/${id}`));
const draft = async (more: object = {}) => (await ok(nord.call("POST", `${R}/purchase/orders`, { supplierId: alpen, items: [{ name: "Netzteil 65 W", manufacturerNumber: "NT-65-X", quantity: "2", unitPrice: "19.90" }], ...more }), 201)).id as string;
const place = async (id: string) => {
  if ((await ok(act(nord, `orders/${id}/submit`))).status === "approval") await ok(act(nord, `orders/${id}/approve`));
  await ok(act(nord, `orders/${id}/order`));
  return view(id);
};
const letter = (more: object = {}) => ({ operationId: randomUUID(), recipient: "einkauf@alpen.example", ...more });
/** Text und Anhänge einer Nachricht */
const partsOf = (raw: string) => raw.split(/\r\n--[^\r\n]+/).map((p) => { const [head = "", ...rest] = p.replace(/^\r\n/, "").split("\r\n\r\n"); return { head, body: rest.join("\r\n\r\n") }; });
const pdfOf = (raw: string) => Buffer.from(partsOf(raw).find((p) => /application\/pdf/.test(p.head))!.body, "base64");
const textOf = (raw: string) => Buffer.from(partsOf(raw).find((p) => /text\/plain/.test(p.head))!.body.replace(/=\r\n/g, "").replace(/=([\dA-F]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("Bestellung per E-Mail", () => {
  test("ausgeschalteter Versand sagt ab und hinterlässt keinen Nachweis; Entwürfe gehen nie hinaus", async () => {
    const id = await draft();
    await mode("record");
    expect(await code(act(nord, `orders/${id}/mail`, letter()))).toEqual([409, "STATE_INVALID"]);
    await place(id);
    await mode("off");
    expect(await code(act(nord, `orders/${id}/mail`, letter()))).toEqual([409, "MAIL_OFF"]);
    expect((await view(id)).mails).toEqual([]);
  });

  test("Aufzeichnen: Nachweis am Beleg, aber nichts verlässt das Haus", async () => {
    await mode("record");
    const po = await place(await draft()), start = sent.length;
    expect(po.supplierEmail).toBe("bestellung@alpen-distribution.example");
    expect(await ok(act(nord, `orders/${po.id}/mail`, letter()))).toEqual({ status: "recorded", recipient: "einkauf@alpen.example" });
    await sys.worker.drain();
    expect(sent.length).toBe(start);
    expect((await view(po.id)).mails).toMatchObject([{ status: "recorded", recipient: "einkauf@alpen.example", revision: 1 }]);
  });

  test("Echtversand mit genau dem festgeschriebenen PDF; Antwort an die sendende Person; Doppelklick sendet einmal", async () => {
    await mode("live");
    const po = await place(await draft()), start = sent.length, b = letter({ recipient: " Einkauf@Alpen.example ", message: "Bitte ohne Teillieferung.\nDanke!" });
    expect(await ok(act(nord, `orders/${po.id}/mail`, b))).toEqual({ status: "queued", recipient: "einkauf@alpen.example" });
    await ok(act(nord, `orders/${po.id}/mail`, b));
    await sys.worker.drain();
    const mails = sent.slice(start);
    expect(mails.map((m) => m.to)).toEqual([["einkauf@alpen.example"]]);
    expect(mails[0]!.raw).toMatch(/^Reply-To: inhaber@nordlicht\.example/m);
    expect(textOf(mails[0]!.raw)).toMatch(new RegExp(`unsere Bestellung ${po.number} vom [\\s\\S]*Bitte ohne Teillieferung\\.\\s+Danke!`));
    const stored = await one("SELECT sha256 FROM supply_pdf WHERE document_id = $1", [po.id]);
    expect(sha(pdfOf(mails[0]!.raw))).toBe(stored.sha256);
    expect((await view(po.id)).mails).toMatchObject([{ status: "sent", createdBy: expect.any(String) }]);
    // Die nächste Bestellung schlägt die zuletzt genutzte Adresse vor
    expect((await view(await draft())).supplierEmail).toBe("einkauf@alpen.example");
    // Der Verlauf beim Partner zeigt keine Einkaufsnachrichten an Personen ohne Einkaufsrecht
    expect((await one("SELECT partner_id FROM mail_outbound WHERE event_key LIKE $1", [`purchase_order:${po.id}%`])).partner_id).toBeNull();
  });

  test("geänderte Bestellung geht mit ihrer neuen Fassung hinaus, der alte Nachweis bleibt", async () => {
    await mode("live");
    const po = await place(await draft());
    await ok(act(nord, `orders/${po.id}/mail`, letter()));
    await ok(act(nord, `orders/${po.id}/revise`));
    expect(await code(act(nord, `orders/${po.id}/mail`, letter()))).toEqual([409, "STATE_INVALID"]);
    await place(po.id);
    await ok(act(nord, `orders/${po.id}/mail`, letter()));
    await sys.worker.drain();
    expect((await view(po.id)).mails.map((m: { revision: number }) => m.revision)).toEqual([2, 1]);
    // Beide Nachrichten gehen im selben Lauf hinaus, die Reihenfolge ist nicht festgelegt
    expect(sent.slice(-2).some((m) => textOf(m.raw).includes(`geänderte Bestellung ${po.number}-2`))).toBe(true);
    await expect(sys.owner.query("DELETE FROM supply_mail WHERE order_id = $1", [po.id])).rejects.toThrow();
  });

  test("Rechte, Mandant, Fassung und Adresse", async () => {
    await mode("record");
    const po = await place(await draft());
    expect((await act(mara, `orders/${po.id}/mail`, letter())).status).toBe(403);
    expect((await act(tech, `orders/${po.id}/mail`, letter())).status).toBe(403);
    expect((await act(sued, `orders/${po.id}/mail`, letter())).status).toBe(404);
    expect((await act(nord, `orders/${po.id}/mail`, letter(), {})).status).toBe(428);
    expect((await act(nord, `orders/${po.id}/mail`, letter(), { "if-match": 'W/"99"' })).status).toBe(412);
    expect((await act(nord, `orders/${po.id}/mail`, letter({ recipient: "a@b.example, c@d.example" }))).body.error.details).toMatchObject([{ target: "recipient", code: "INVALID_EMAIL" }]);
    await sys.owner.query("INSERT INTO mail_undeliverable (tenant_id, address, code) VALUES ($1,'weg@alpen.example','5.1.1')", [tenant]);
    expect(await code(act(nord, `orders/${po.id}/mail`, letter({ recipient: "weg@alpen.example" })))).toEqual([409, "MAIL_UNDELIVERABLE"]);
    await ok(act(nord, `orders/${po.id}/mail`, letter({ recipient: "weg@alpen.example", confirmUndeliverable: true })));
  });

  test("Rückläufer: die sendende Person wird benachrichtigt und die Adresse nicht mehr vorgeschlagen; Löschfrist lässt den Nachweis stehen", async () => {
    await mode("live");
    const po = await place(await draft());
    await ok(act(nord, `orders/${po.id}/mail`, letter({ recipient: "tippfehler@alpen.example" })));
    await sys.worker.drain();
    const mail = await one("SELECT id, message_ref FROM mail_outbound WHERE recipient = 'tippfehler@alpen.example'");
    const system = { tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set<string>() };
    expect(await sys.db.asPrincipal(system, (c) => applyReport(c, tenant, { messageRefs: [mail.message_ref], recipients: [{ addresses: ["tippfehler@alpen.example"], action: "failed", code: "5.1.1", text: "unknown" }] }))).toBe("bounce");
    const after = await view(po.id);
    expect(after.mails[0]).toMatchObject({ bounce: "address", bounceCode: "5.1.1" });
    expect(after.supplierEmail).not.toBe("tippfehler@alpen.example");
    const notes = (await ok(nord.get(`${R}/notifications?limit=50`))).value.filter((x: { event: string }) => x.event === "mail_bounce");
    expect(notes[0].data).toMatchObject({ route: `purchase/orders/${po.id}`, actor: "tippfehler@alpen.example" });
    await sys.owner.query("UPDATE mail_outbound SET created_at = now() - interval '900 days' WHERE id = $1", [mail.id]);
    const due = (await sys.db.asPrincipal(system, (c) => c.query("SELECT id FROM retention_due('mail_outbound', now() - interval '90 days')"))).rows.map((r) => r.id);
    expect(due).not.toContain(mail.id);
  });
});

test("Storno geht nur an, wer den Beleg hatte, und ohne Anhang", async () => {
  await mode("live");
  const quiet = await place(await draft());
  await ok(act(nord, `orders/${quiet.id}/cancel`, { reason: "doppelt" }));
  expect(await code(act(nord, `orders/${quiet.id}/mail`, letter()))).toEqual([409, "STATE_INVALID"]);
  const po = await place(await draft());
  await ok(act(nord, `orders/${po.id}/mail`, letter()));
  await ok(act(nord, `orders/${po.id}/cancel`, { reason: "Kunde hat abgesagt" }));
  await ok(act(nord, `orders/${po.id}/mail`, letter({ message: "Entschuldigung für die Umstände.", noticeLink: true })));
  await sys.worker.drain();
  const raw = sent.map((m) => m.raw).find((r) => textOf(r).includes("stornieren wir"))!;
  expect(raw).not.toMatch(/application\/pdf/);
  expect(textOf(raw)).toContain(`Bestellung ${po.number}`);
  // Der interne Grund und der Meldelink gehen nicht hinaus
  expect(textOf(raw)).not.toMatch(/Kunde hat abgesagt|Lieferung hier/);
  expect((await view(po.id)).mails).toMatchObject([{ kind: "cancelled", status: "sent" }, { kind: "document" }]);

  const { id } = await ok(nord.call("POST", `${R}/purchase/inquiries`, { supplierIds: [alpen, server], items: [{ name: "Lüfter", quantity: "3" }] }), 201);
  await ok(act(nord, `inquiries/${id}/send`));
  const [a, b] = (await ok(nord.get(`${R}/purchase/inquiries/${id}`))).suppliers;
  await ok(act(nord, `inquiries/${id}/mail`, { operationId: randomUUID(), recipients: [{ invitationId: a.id, recipient: "a@alpen.example" }] }));
  await ok(act(nord, `inquiries/${id}/cancel`));
  expect(await code(act(nord, `inquiries/${id}/mail`, { operationId: randomUUID(), recipients: [{ invitationId: b.id, recipient: "b@serverwerk.example" }] }))).toEqual([409, "STATE_INVALID"]);
  await ok(act(nord, `inquiries/${id}/mail`, { operationId: randomUUID(), recipients: [{ invitationId: a.id, recipient: "a@alpen.example" }] }));
});

test("Rahmenvereinbarung per E-Mail; eine Verlängerung ergibt eine neue Fassung, die Bestellung von Hand weist auf sie hin", async () => {
  await mode("live");
  const product = (await one("INSERT INTO product (tenant_id, number, kind, name, unit, stocked, tracking, sales_price) VALUES ($1,'RV-1','goods','Toner RV','Stück',true,'none','80') RETURNING id", [tenant])).id;
  const today = localDay(Date.now(), "Europe/Berlin"), next = `${Number(today.slice(0, 4)) + 1}-12-31`, head = { supplierId: alpen, validFrom: "2026-01-01", validTo: next };
  const { id } = await ok(nord.call("POST", `${R}/purchase/agreements`, { ...head, items: [{ productId: product, quantity: "20", unitPrice: "39.50" }] }), 201);
  expect(await code(act(nord, `agreements/${id}/mail`, letter()))).toEqual([409, "STATE_INVALID"]);
  await ok(act(nord, `agreements/${id}/activate`));
  await ok(act(nord, `agreements/${id}/mail`, letter()));
  await ok(nord.call("PUT", `${R}/purchase/agreements/${id}`, { ...head, validTo: next, internalNote: "nur intern" }, any));
  await ok(nord.call("PUT", `${R}/purchase/agreements/${id}`, { ...head, validTo: null }, any));
  await ok(act(nord, `agreements/${id}/mail`, letter()));
  await sys.worker.drain();
  const a = await ok(nord.get(`${R}/purchase/agreements/${id}`));
  expect(a.mails.map((m: { revision: number }) => m.revision)).toEqual([2, 1]);
  const raw = sent.map((m) => m.raw).find((r) => textOf(r).includes(`Rahmenvereinbarung ${a.number}`))!;
  expect(pdfOf(raw).subarray(0, 4).toString()).toBe("%PDF");
  expect((await act(tech, `agreements/${id}/mail`, letter())).status).toBe(403);
  expect((await act(sued, `agreements/${id}/mail`, letter())).status).toBe(404);
  const po = await view(await draft({ items: [{ productId: product, quantity: "2" }] }));
  expect(po.items[0].agreementOffer).toEqual({ id, number: a.number, unitPrice: "39.5000" });
});

describe("Lieferantenanfrage per E-Mail", () => {
  const inquiry = async () => {
    const { id } = await ok(nord.call("POST", `${R}/purchase/inquiries`, { supplierIds: [alpen, server], items: [{ name: "Lüfter", manufacturerNumber: "FAN-120", quantity: "3" }] }), 201);
    return { id, load: () => ok(nord.get(`${R}/purchase/inquiries/${id}`)) };
  };
  test("jeder Lieferant bekommt seine eigene Nachricht mit seinem PDF", async () => {
    await mode("live");
    const { id, load } = await inquiry(), start = sent.length;
    let q = await load();
    const to = (list: [number, string][]) => ({ operationId: randomUUID(), recipients: list.map(([i, recipient]) => ({ invitationId: q.suppliers[i].id, recipient })) });
    expect(await code(act(nord, `inquiries/${id}/mail`, to([[0, "a@alpen.example"]])))).toEqual([409, "STATE_INVALID"]);
    await ok(act(nord, `inquiries/${id}/send`));
    // Ein Fehler bei einem Lieferanten verhindert alle: nichts geht halb hinaus
    expect((await act(nord, `inquiries/${id}/mail`, to([[0, "a@alpen.example"], [1, "falsch"]]))).body.error.details).toMatchObject([{ target: "recipients/1/recipient" }]);
    expect((await load()).suppliers.every((s: { mails: unknown[] }) => !s.mails.length)).toBe(true);
    expect((await ok(act(nord, `inquiries/${id}/mail`, to([[0, "a@alpen.example"], [1, "b@serverwerk.example"]])))).value).toHaveLength(2);
    await sys.worker.drain();
    q = await load();
    const mails = sent.slice(start);
    expect(mails.map((m) => m.to).sort()).toEqual([["a@alpen.example"], ["b@serverwerk.example"]]);
    for (const [i, address] of [[0, "a@alpen.example"], [1, "b@serverwerk.example"]] as const) {
      const { raw } = mails.find((m) => m.to[0] === address)!;
      expect(sha(pdfOf(raw))).toBe((await one("SELECT sha256 FROM supply_pdf WHERE document_id = $1", [q.suppliers[i].id])).sha256);
      expect(textOf(raw)).toContain(`Anfrage ${q.number}`);
      expect(raw).not.toContain(mails.find((m) => m.to[0] !== address)!.to[0]!);
      expect(textOf(raw)).not.toContain(q.suppliers[1 - i].name);
      expect(q.suppliers[i].mails).toMatchObject([{ recipient: address, status: "sent" }]);
    }
    const foreign = await inquiry(), other = (await foreign.load()).suppliers[0].id;
    expect((await act(nord, `inquiries/${id}/mail`, { operationId: randomUUID(), recipients: [{ invitationId: other, recipient: "a@alpen.example" }] })).status).toBe(422);
    expect((await act(mara, `inquiries/${id}/mail`, to([[0, "a@alpen.example"]]))).status).toBe(403);
  });
});

test("Herstellerteilenummer: aus dem Artikel vorbelegt, an freien Positionen erfassbar und bis in die Bestellung übernommen", async () => {
  const product = (await one("INSERT INTO product (tenant_id, number, kind, name, unit, stocked, tracking, sales_price, manufacturer_number) VALUES ($1,'MPN-1','goods','SSD','Stück',false,'none','10','MZ-77E1T0B') RETURNING id", [tenant])).id;
  const po = await view(await draft({ items: [{ productId: product, quantity: "1" }, { name: "Kabel", manufacturerNumber: " KB-9 ", quantity: "1", unitPrice: "3" }, { productId: product, quantity: "1", manufacturerNumber: "MZ-NEU" }] }));
  const numbers = (o: { items: { manufacturerNumber: string }[] }) => o.items.map((i) => i.manufacturerNumber);
  expect(numbers(po)).toEqual(["MZ-77E1T0B", "KB-9", "MZ-NEU"]);
  // Eine spätere Änderung am Artikel ändert den Beleg nicht
  await sys.owner.query("UPDATE product SET manufacturer_number = 'ANDERS' WHERE id = $1", [product]);
  await ok(nord.call("PUT", `${R}/purchase/orders/${po.id}`, { supplierId: alpen, note: "neu" }, any));
  expect(numbers(await view(po.id))).toEqual(["MZ-77E1T0B", "KB-9", "MZ-NEU"]);

  const { id } = await ok(nord.call("POST", `${R}/purchase/inquiries`, { supplierIds: [alpen], items: [{ name: "Lüfter", manufacturerNumber: "FAN-120", quantity: "3" }] }), 201);
  await ok(act(nord, `inquiries/${id}/send`));
  const q = await ok(nord.get(`${R}/purchase/inquiries/${id}`));
  expect(numbers(q)).toEqual(["FAN-120"]);
  await ok(nord.call("PUT", `${R}/purchase/inquiries/${id}/suppliers/${q.suppliers[0].id}/quote`, { prices: [{ itemId: q.items[0].id, unitPrice: "4" }] }, any));
  const { orders } = await ok(act(nord, `inquiries/${id}/order`, { operationId: randomUUID(), awards: [{ itemId: q.items[0].id, invitationId: q.suppliers[0].id }] }), 201);
  expect(numbers(await view(orders[0].id))).toEqual(["FAN-120"]);
});
