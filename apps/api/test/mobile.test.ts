import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { createServer, type Http2Server, type IncomingHttpHeaders } from "node:http2";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MOBILE_ACTIONS } from "../src/modules/mobile/operations.ts";
import { pushPayload } from "../src/modules/mobile/push.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const O = "/odata/v4", R = "/api/v1", M = "/api/v1/mobile", REDIRECT = "nexoraone://oauth/callback";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.from("JFIF\0"), randomBytes(400), Buffer.from([0xff, 0xd9])]);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

/** Eigener HTTP/2-Server anstelle von Apple; hält fest, was ankommt, und antwortet wie bestellt. */
interface Received { headers: IncomingHttpHeaders; body: any }
const received: Received[] = [];
let answer: { status: number; reason?: string } = { status: 200 };
let apple: Http2Server;

let sys: TestSystem;
let nord: TestClient, tech: TestClient, sued: TestClient, books: TestClient, mara: TestClient;
let bakery: string, work: string;
beforeAll(async () => {
  apple = createServer();
  apple.on("stream", (stream, headers) => {
    let body = "";
    stream.setEncoding("utf8").on("data", (x: string) => { body += x; }).on("end", () => {
      received.push({ headers, body: JSON.parse(body) });
      stream.respond({ ":status": answer.status });
      stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : "");
    });
  });
  await new Promise<void>((done) => { apple.listen(0, "127.0.0.1", done); });
  sys = await startTestSystem({ config: { apns: { key: privateKey, keyId: "TESTKEY001", teamId: "TESTTEAM01", topic: "de.nexora.one", endpoint: new URL(`http://127.0.0.1:${(apple.address() as AddressInfo).port}`) } } });
  [nord, tech, sued, books, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "buchhaltung@nordlicht.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0].ID;
  work = (await nord.get(`${O}/ActivityTypes`)).body.value.find((t: any) => t.Name === "Service vor Ort").ID;
});
afterAll(async () => { await sys?.stop(); apple?.close(); });

/** Verbindet ein Gerät wie die App: Code mit PKCE, danach nur noch Bearer-Token. */
async function device(client: TestClient) {
  const verifier = randomBytes(32).toString("base64url");
  const start = await sys.app.inject({ method: "GET", url: `/oauth/authorize?${new URLSearchParams({ client_id: "nexora-ios", redirect_uri: REDIRECT, response_type: "code", state: "zustand-1234", code_challenge_method: "S256", device_name: "iPhone Test", code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString()}` });
  const back = new URL((await client.call("POST", `${R}/oauth/requests/${String(start.headers.location).split("/").at(-1)!}/approve`)).body.location);
  const token = async (values: Record<string, string>, url = "/oauth/token") => (await sys.app.inject({ method: "POST", url, payload: new URLSearchParams({ client_id: "nexora-ios", ...values }).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } })).json();
  const tokens = await token({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT });
  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | Buffer, headers: Record<string, string> = {}) => {
    const res = await sys.app.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${tokens.access_token}`, ...headers } });
    return { status: res.statusCode, headers: res.headers, body: (res.body && /json/.test(String(res.headers["content-type"])) ? res.json() : res.body) as any };
  };
  return { call, revoke: () => token({ token: tokens.refresh_token }, "/oauth/revoke") };
}
type Device = Awaited<ReturnType<typeof device>>;
const op = (d: Device | TestClient, action: string, data: object, more: object = {}) => d.call("POST", `${M}/operations`, { id: randomUUID(), action, data, ...more });
const newOrder = async (d: Device, title = "Mobiler Auftrag") => (await op(d, "order.create", { PartnerID: bakery, Title: title })).body as { id: string; etag: string; number: string };
const count = async (sql: string, ...values: unknown[]) => (await sys.owner.query(`SELECT count(*)::int AS n FROM ${sql}`, values)).rows[0].n as number;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe("Vorgänge mit Vorgangs-UUID", () => {
  test("Wiederholung wirkt einmal und liefert dasselbe Ergebnis; anderer Inhalt und fremde UUID scheitern", async () => {
    const phone = await device(tech), body = { id: randomUUID(), action: "ticket.create", capturedAt: ago(90), data: { Type: "incident", PartnerID: bakery, Title: "Kasse startet nicht (offline erfasst)", Description: "Beschreibung" } };
    const first = await phone.call("POST", `${M}/operations`, body);
    expect(first).toMatchObject({ status: 200, body: { replayed: false, etag: expect.stringMatching(/^W\/"\d+"$/), number: expect.stringMatching(/^80\d{5}$/) } });
    // Reihenfolge der Felder ist ohne Bedeutung
    const again = await phone.call("POST", `${M}/operations`, { ...body, data: { Description: "Beschreibung", Title: body.data.Title, PartnerID: bakery, Type: "incident" } });
    expect(again.body).toEqual({ ...first.body, replayed: true });
    expect(await count("task WHERE title = $1", body.data.Title)).toBe(1);
    expect((await phone.call("POST", `${M}/operations`, { ...body, data: { ...body.data, Title: "anders" } })).body.error.code).toBe("OPERATION_REUSED");
    // Dieselbe Kennung einer anderen Person desselben Mandanten: kein Ergebnis und kein zweites Ticket
    expect((await nord.call("POST", `${M}/operations`, body)).body.error.code).toBe("OPERATION_REUSED");
    expect(await count("task WHERE title = $1", body.data.Title)).toBe(1);
  });

  test("Gleichzeitige Wiederholungen wirken einmal", async () => {
    const phone = await device(tech), body = { id: randomUUID(), action: "order.create", data: { PartnerID: bakery, Title: "Gleichzeitig gesendet" } };
    const all = await Promise.all(Array.from({ length: 5 }, () => phone.call("POST", `${M}/operations`, body)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
    expect(all.filter((r) => !r.body.replayed)).toHaveLength(1);
    expect(await count("service_order WHERE title = 'Gleichzeitig gesendet'")).toBe(1);
  });

  test("Fehlgeschlagener Vorgang hinterlässt nichts und darf korrigiert unter derselben UUID folgen", async () => {
    const phone = await device(tech), id = randomUUID();
    const bad = await phone.call("POST", `${M}/operations`, { id, action: "order.create", data: { PartnerID: bakery, Title: "" } });
    expect(bad).toMatchObject({ status: 422, body: { error: { code: "VALIDATION" } } });
    expect(await count("mobile_operation WHERE id = $1", id)).toBe(0);
    expect((await phone.call("POST", `${M}/operations`, { id, action: "order.create", data: { PartnerID: bakery, Title: "Nachgebessert" } })).status).toBe(200);
  });

  test("Änderungen verlangen den gesehenen Stand; kein stilles Überschreiben, auch nicht mit *", async () => {
    const phone = await device(tech), order = await newOrder(phone);
    const item = (await op(phone, "item.create", { OrderID: order.id, Title: "Sicherung prüfen", Required: true })).body;
    await nord.call("PATCH", `${O}/ServiceOrderItems(${item.id})`, { Result: "Büro war schneller" }, { "if-match": item.etag });
    const mine = (more: object) => op(phone, "item.update", { State: "done", Result: "vor Ort geprüft" }, { target: item.id, ...more });
    expect((await mine({})).status).toBe(428);
    expect((await mine({ ifMatch: "*" })).status).toBe(428);
    expect((await mine({ ifMatch: item.etag })).body.error.code).toBe("CONFLICT_VERSION");
    const current = (await nord.get(`${O}/ServiceOrderItems(${item.id})`)).body;
    expect(current).toMatchObject({ State: "open", Result: "Büro war schneller" });
    expect((await mine({ ifMatch: current["@odata.etag"] })).status).toBe(200);
  });

  test("Rechte je Vorgang, Eingangsprüfung, Kunden und andere Mandanten", async () => {
    expect((await op(tech, "partner.create", { Kind: "company", Name: "Ohne Recht", IsProspect: true })).status).toBe(403);
    expect((await op(nord, "partner.create", { Kind: "company", Name: "Neukunde unterwegs", IsProspect: true })).status).toBe(200);
    expect((await op(books, "order.create", { PartnerID: bakery, Title: "x" })).status).toBe(403);
    expect((await op(mara, "ticket.create", { Type: "incident", PartnerID: bakery, Title: "x", Description: "Beschreibung" })).status).toBe(403);
    expect((await mara.get(`${M}/snapshot`)).status).toBe(403);
    expect((await op(tech, "order.status", { status: "erfunden" }, { target: randomUUID(), ifMatch: 'W/"1"' })).status).toBe(400);
    expect((await op(tech, "order.status", { status: "on_hold" })).status).toBe(400);
    expect((await op(sued, "ticket.create", { Type: "incident", PartnerID: bakery, Title: "Fremder Kunde", Description: "Beschreibung" })).body.error.code).toBe("REFERENCE_INVALID");
    const phone = await device(tech), order = await newOrder(phone);
    expect((await op(sued, "order.update", { Title: "Übernommen" }, { target: order.id, ifMatch: order.etag })).status).toBe(404);
    expect(MOBILE_ACTIONS).toContain("report.confirm");
  });
});

describe("Außeneinsatz von Anfang bis Unterschrift", () => {
  test("Zeiten, Material, Fotos, Abschluss, Nachweis und Bestätigung – jeder Schritt wiederholbar", async () => {
    const phone = await device(tech), order = await newOrder(phone, "Access Point tauschen");
    const twice = async (url: string, body: object) => {
      const [a, b] = [await phone.call("POST", url, body), await phone.call("POST", url, body)];
      expect([a.status < 300, b.status < 300, b.body.entryId ?? b.body.id ?? b.body.movementIds?.[0]]).toEqual([true, true, a.body.entryId ?? a.body.id ?? a.body.movementIds?.[0]]);
      return a.body;
    };
    // Ohne Verbindung erfasst, erst jetzt übertragen: die Zeitpunkte des Geräts bleiben Rohzeit
    const times = [ago(120), ago(100), ago(60), ago(50), ago(30)];
    const { entryId } = await twice(`${R}/time/operations`, { id: randomUUID(), action: "start", kind: "travel", orderId: order.id, activityTypeId: work, occurredAt: times[0] });
    await twice(`${R}/time/operations`, { id: randomUUID(), action: "switch", kind: "work", entryId, orderId: order.id, activityTypeId: work, occurredAt: times[1] });
    await twice(`${R}/time/operations`, { id: randomUUID(), action: "pause", entryId, occurredAt: times[2] });
    await twice(`${R}/time/operations`, { id: randomUUID(), action: "resume", entryId, occurredAt: times[3] });
    await twice(`${R}/time/operations`, { id: randomUUID(), action: "stop", entryId, occurredAt: times[4], description: "Gerät getauscht" });
    const { rows } = await sys.owner.query("SELECT kind, started_at, ended_at, start_received_at - started_at > interval '20 minutes' AS late FROM time_segment WHERE entry_id = $1 ORDER BY started_at", [entryId]);
    expect(rows.map((r) => [r.kind, r.started_at.toISOString(), r.ended_at.toISOString(), r.late])).toEqual([
      ["travel", times[0], times[1], true], ["work", times[1], times[2], true], ["break", times[2], times[3], true], ["work", times[3], times[4], true]]);
    // Weder Zukunft noch Überschneidung, auch nicht nachträglich; die abgelehnte Zeit verändert nichts
    const start = (occurredAt: string) => phone.call("POST", `${R}/time/operations`, { id: randomUUID(), action: "start", orderId: order.id, activityTypeId: work, occurredAt });
    expect((await start(new Date(Date.now() + 10 * 60_000).toISOString())).status).toBe(422);
    expect((await start(ago(110))).body.error.code).toBe("TIME_OVERLAP");
    expect(await count("time_segment WHERE entry_id = $1", entryId)).toBe(4);

    const scan = (await phone.call("GET", `${R}/stock/find?code=${encodeURIComponent("ax3-70012")}`)).body.value;
    expect(scan).toMatchObject([{ type: "serial", number: "AX3-70012" }]);
    const before = (await phone.call("GET", `${M}/snapshot`)).body, stock = before.stock.find((s: any) => s.name === "Access Point AX-300");
    expect(before.locations[0]).toMatchObject({ code: "FZG-01", own: true });
    await twice(`${R}/service-orders/${order.id}/material`, { operationId: randomUUID(), kind: "issue_service", productId: stock.productId, quantity: "1", locationId: stock.locationId, serials: ["AX3-70012"] });

    const photo = { operationId: randomUUID(), object: "service_order", id: order.id, fileName: "vorher.jpg", title: "Vorher", capturedAt: ago(95) };
    const upload = (q: Record<string, string>, body = JPEG) => phone.call("POST", `${M}/photos?${new URLSearchParams(q).toString()}`, body, { "content-type": "application/octet-stream" });
    const saved = await upload(photo);
    expect(saved).toMatchObject({ status: 201, body: { replayed: false } });
    expect(await upload(photo)).toMatchObject({ status: 200, body: { id: saved.body.id, replayed: true } });
    expect((await upload(photo, Buffer.concat([JPEG, JPEG]))).body.error.code).toBe("OPERATION_REUSED");
    expect((await upload({ ...photo, operationId: randomUUID() }, Buffer.from("kein Bild"))).status).toBe(415);
    expect((await nord.get(`${R}/documents?objectId=${order.id}`)).body.value.map((d: any) => d.title)).toEqual(["Vorher"]);

    const snapshot = async () => (await phone.call("GET", `${M}/snapshot`)).body.orders.find((o: any) => o.id === order.id);
    let current = await snapshot();
    expect(current).toMatchObject({ status: "in_progress", transitions: expect.arrayContaining(["completed"]), material: [{ serial: "AX3-70012", quantity: "1.000" }], times: [{ workSeconds: 3600, travelSeconds: 1200 }] });
    await twice(`${M}/operations`, { id: randomUUID(), action: "order.status", target: order.id, ifMatch: `W/"${current.version}"`, data: { status: "completed", workSummary: "Access Point getauscht und geprüft" } });
    current = await snapshot();
    const report = await twice(`${M}/operations`, { id: randomUUID(), action: "report.create", target: order.id, ifMatch: `W/"${current.version}"`, data: {} });
    expect(await count("service_report WHERE order_id = $1", order.id)).toBe(1);
    const pdf = await phone.call("GET", `${R}/service-reports/${report.id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    await twice(`${M}/operations`, { id: randomUUID(), action: "report.confirm", target: report.id, data: { name: "Jonas Kern", sha256: report.sha256, signature: PNG.toString("base64") } });
    expect((await snapshot()).reports).toMatchObject([{ id: report.id, confirmedBy: "Jonas Kern" }]);
    // Gespeichert bleiben nur Kennungen, nie Name oder Unterschrift
    expect(JSON.stringify((await sys.owner.query("SELECT * FROM mobile_operation")).rows)).not.toMatch(/Jonas|iVBOR|getauscht/);
  });

  test("Foto am Ticket ist ohne Angabe intern", async () => {
    const phone = await device(tech), ticket = (await op(phone, "ticket.create", { Type: "incident", PartnerID: bakery, Title: "Foto", Description: "Beschreibung" })).body;
    const q = new URLSearchParams({ operationId: randomUUID(), object: "ticket", id: ticket.id, fileName: "schaden.jpg" }).toString();
    expect((await phone.call("POST", `${M}/photos?${q}`, JPEG, { "content-type": "application/octet-stream" })).status).toBe(201);
    expect((await nord.get(`${R}/tickets/${ticket.id}/attachments`)).body.value).toMatchObject([{ fileName: "schaden.jpg", visibility: "internal" }]);
    expect((await mara.get(`${R}/tickets/${ticket.id}/attachments`)).body.value).toEqual([]);
  });
});

describe("Belege aus der App", () => {
  test("Einreichen genau einmal, nur Eigenes sehen, Buchhaltung bucht", async () => {
    const phone = await device(tech), order = await newOrder(phone, "Beleg zum Einsatz"), photo = readFileSync(new URL("./fixtures/kassenbon.jpg", import.meta.url));
    const send = (q: Record<string, string>, body = photo) => phone.call("POST", `${M}/receipts?${new URLSearchParams(q).toString()}`, body, { "content-type": "application/octet-stream" });
    const q = { operationId: randomUUID(), fileName: "beleg.jpg", paidWith: "private", note: "Toner für den Kunden", orderId: order.id, capturedAt: ago(5) };
    const first = await send(q);
    expect(first).toMatchObject({ status: 201, body: { replayed: false, number: expect.stringMatching(/^33/) } });
    expect(await send(q)).toMatchObject({ status: 200, body: { id: first.body.id, replayed: true } });
    expect((await send({ ...q, note: "anders" })).body.error.code).toBe("OPERATION_REUSED");
    // Dieselbe Datei unter neuem Vorgang ergibt denselben Beleg
    expect((await send({ ...q, operationId: randomUUID() })).body.id).toBe(first.body.id);
    expect((await send({ ...q, operationId: randomUUID(), orderId: randomUUID() })).status).toBe(404);
    expect((await send({ ...q, operationId: randomUUID() }, Buffer.from("kein Bild"))).status).toBe(415);
    expect((await send({ ...q, operationId: randomUUID(), paidWith: "geschenkt" })).status).toBe(400);
    await sys.worker.drain();
    const own = (await phone.call("GET", `${M}/snapshot`)).body.receipts;
    expect(own).toMatchObject([{ id: first.body.id, state: "open", readState: "done", seller: "Bürowelt Hansen GmbH", amount: "93.82", paidWith: "private", orderId: order.id }]);
    // Buchhaltung bleibt zu; andere sehen fremde Belege nicht
    expect((await phone.call("GET", `${R}/finance/receipts`)).status).toBe(403);
    expect((await phone.call("GET", `${R}/finance/receipts/${first.body.id}/content`)).status).toBe(403);
    const books = await sys.login("buchhaltung@nordlicht.example");
    expect((await books.get(`${M}/snapshot`)).body.receipts).toEqual([]);
    expect((await books.get(`${R}/finance/receipts`)).body.value).toMatchObject([{ paidWith: "private", note: "Toner für den Kunden", orderNumber: expect.any(String) }]);
    expect(JSON.stringify((await sys.owner.query("SELECT * FROM mobile_operation")).rows)).not.toContain("Toner");
    // Ohne das Recht nimmt der Server nichts an, auch nicht aus dem Kundenzugang
    expect((await mara.call("POST", `${M}/receipts?${new URLSearchParams({ ...q, operationId: randomUUID() }).toString()}`, photo, { "content-type": "application/octet-stream" })).status).toBe(403);
    expect(await count("receipt WHERE submitted_by IS NOT NULL")).toBe(1);
  }, 60_000);
});

describe("Arbeitsstand", () => {
  test("enthält nur eigenes, antwortet unverändert mit 304 und nennt keine Kosten", async () => {
    expect((await nord.call("POST", `${O}/BusinessPartners`, { Name: "Ohne Vorgang GmbH", IsCustomer: true, Phone: "030 555", Email: "ohne@example.com" })).status).toBe(201);
    const phone = await device(tech), first = await phone.call("GET", `${M}/snapshot`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ timeZone: "Europe/Berlin", timer: null, truncated: { orders: false, tickets: false }, user: { name: "Alex Brandt" } });
    expect(Math.abs(Date.parse(String(first.headers["x-server-time"])) - Date.now())).toBeLessThan(5000);
    const etag = String(first.headers.etag);
    expect(await phone.call("GET", `${M}/snapshot`, undefined, { "if-none-match": etag })).toMatchObject({ status: 304, body: "" });
    expect(JSON.stringify(first.body)).not.toMatch(/"(cost|unitCost|purchasePrice|netAmount|salesPrice)"/i);
    const foreign = first.body.appointments.filter((a: any) => !a.technicians.includes("Alex Brandt"));
    expect(foreign).toEqual([]);
    for (const o of first.body.orders) expect(first.body.partners.some((p: any) => p.id === o.partnerId)).toBe(true);
    // Für die Annahme ohne Verbindung genügen Name und Nummer; Kontaktdaten nur zu laufenden Vorgängen
    const running = new Set([...first.body.orders, ...first.body.tickets, ...first.body.repairs].map((r: any) => r.partnerId)), others = first.body.partners.filter((p: any) => !running.has(p.id));
    expect(others).toContainEqual(expect.objectContaining({ name: "Ohne Vorgang GmbH", phone: "", email: "", blocked: false }));
    await newOrder(phone);
    expect(JSON.stringify((await sued.get(`${M}/snapshot`)).body)).not.toContain("Lindental");
  });

  test("Funktionsschalter sperrt App und Schnittstelle", async () => {
    const phone = await device(tech);
    const { tenant_id } = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery])).rows[0];
    await sys.owner.query("INSERT INTO tenant_feature (tenant_id, key, enabled) VALUES ($1, 'mobile_app', false)", [tenant_id]);
    expect((await phone.call("GET", `${M}/snapshot`)).status).toBe(401);
    expect((await tech.get(`${M}/snapshot`)).body.error.code).toBe("FEATURE_OFF");
    await sys.owner.query("DELETE FROM tenant_feature WHERE tenant_id = $1 AND key = 'mobile_app'", [tenant_id]);
  });
});

describe("Mitteilungen (gegen einen eigenen HTTP/2-Server, nicht mit Apple)", () => {
  const token = () => randomBytes(32).toString("hex");
  const register = (d: Device, value: string) => d.call("PUT", `${M}/push-device`, { token: value, environment: "sandbox" });
  const reply = async (title: string) => {
    const alex = (await nord.get(`${O}/Agents?$filter=startswith(DisplayName,'Alex')`)).body.value[0].ID;
    const id = (await nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: title, Description: "Beschreibung" })).body.ID as string;
    await nord.call("PATCH", `${O}/Tickets(${id})`, { AssigneeID: alex }, { "if-match": "*" });
    return id;
  };

  test("Zuweisung erreicht das Gerät mit gültiger Signatur und ohne vertrauliche Inhalte", async () => {
    const phone = await device(tech), address = token();
    expect((await register(phone, address)).body).toEqual({ enabled: true });
    await sys.worker.drain();
    received.length = 0;
    const id = await reply("Geheimer Titel Tresor");
    await sys.worker.drain();
    const mine = received.filter((r) => r.headers[":path"] === `/3/device/${address}`);
    const sent = mine.find((r) => r.body.nexora.event === "ticket_assigned")!;
    expect(sent.body).toEqual({ aps: { alert: { "loc-key": "push.ticket_assigned" }, sound: "default", badge: expect.any(Number), "thread-id": "ticket_assigned" }, nexora: { event: "ticket_assigned", ticketId: id } });
    expect(sent.headers).toMatchObject({ "apns-topic": "de.nexora.one", "apns-push-type": "alert", ":method": "POST" });
    expect(JSON.stringify(received)).not.toMatch(/Tresor|Lindental|INC/);
    const [head, claims, signature] = String(sent.headers.authorization).replace("bearer ", "").split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "ES256", kid: "TESTKEY001" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ iss: "TESTTEAM01" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey(publicKey.export({ type: "spki", format: "pem" })), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
    // Die Adresse des Geräts steht nicht im Protokoll
    expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'push_device'")).rows)).not.toContain(address);
  });

  test("Unbekannte Adresse wird entfernt, Störung wird wiederholt, Abmelden beendet den Versand", async () => {
    const phone = await device(tech), address = token();
    await register(phone, address);
    answer = { status: 503, reason: "ServiceUnavailable" };
    await reply("Störung");
    await sys.worker.drain();
    expect(await count("job WHERE kind = 'push.send' AND status = 'queued' AND last_error LIKE '%ServiceUnavailable%'")).toBeGreaterThan(0);
    answer = { status: 410, reason: "Unregistered" };
    await sys.owner.query("UPDATE job SET run_at = now() WHERE kind = 'push.send' AND status = 'queued'");
    await sys.worker.drain();
    expect(await count("push_device WHERE token = $1", address)).toBe(0);
    answer = { status: 200 };
    await register(phone, address);
    expect(await count("push_device WHERE token = $1", address)).toBe(1);
    await phone.revoke();
    expect(await count("push_device WHERE token = $1", address)).toBe(0);
  });

  test("Ein Gerät gehört genau einer Person; Browsersitzung und fremde Einträge bleiben außen vor", async () => {
    const [a, b, address] = [await device(tech), await device(sued), token()];
    await register(a, address);
    await register(b, address); // Gerät weitergegeben, anderer Mandant
    const { rows } = await sys.owner.query("SELECT user_id, tenant_id FROM push_device WHERE token = $1", [address]);
    expect(rows).toHaveLength(1);
    const other = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
    await register(a, token());
    // Auch der Inhaber desselben Mandanten sieht weder Geräte noch Vorgänge anderer
    await sys.db.asPrincipal({ tenantId: other.tenant_id, userId: other.user_id, partnerId: null } as never, async (c) => {
      expect((await c.query("SELECT 1 FROM push_device")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM mobile_operation WHERE user_id <> $1", [other.user_id])).rowCount).toBe(0);
    });
    await expect(sys.db.asPrincipal({ tenantId: other.tenant_id, userId: other.user_id, partnerId: null } as never, (c) => c.query("UPDATE mobile_operation SET action = 'x'"))).rejects.toThrow();
    expect((await tech.call("PUT", `${M}/push-device`, { token: address, environment: "sandbox" })).status).toBe(403);
    expect((await a.call("DELETE", `${M}/push-device`)).status).toBe(204);
  });

  test("Nutzlast nennt nur die Art des Ereignisses", () => {
    expect(pushPayload("new_device", null, 3)).toEqual({ aps: { alert: { "loc-key": "push.general" }, sound: "default", badge: 3, "thread-id": "general" }, nexora: { event: "general" } });
  });
});

describe("Werkstatt und Lager ohne Verbindung", () => {
  const intake = { symptom: "startet nicht", condition: "Kratzer am Deckel", accessories: "Netzteil", serialNumber: "WS-1", backupDuty: "customer", accessDuty: "not_needed", budgetLimit: "300.00" };
  const takeIn = async (d: Device, data: object = {}) => (await op(d, "repair.create", { partnerId: bakery, deviceName: "Kasse Theke", receive: true, ...intake, ...data })).body as { id: string; etag: string; number: string };
  const mine = async (d: Device, id: string) => (await d.call("GET", `${M}/snapshot`)).body.repairs.find((r: any) => r.id === id);

  test("Reparatur von der Annahme bis zur Unterschrift; jeder Schritt wirkt einmal, der Arbeitsstand nennt die nächsten Schritte", async () => {
    const phone = await device(tech);
    const twice = async (action: string, data: object, more: object = {}) => {
      const body = { id: randomUUID(), action, data, ...more }, a = await phone.call("POST", `${M}/operations`, body), b = await phone.call("POST", `${M}/operations`, body);
      expect([action, a.status, a.body.error?.code]).toEqual([action, 200, undefined]);
      expect(b.body).toEqual({ ...a.body, replayed: true });
      return a.body as { id: string; etag: string; number: string };
    };
    const repair = await twice("repair.create", { partnerId: bakery, deviceName: "Kasse Theke", receive: true, ...intake });
    expect(repair.number).toMatch(/^70/);
    let etag = (await twice("repair.status", { status: "diagnosis" }, { target: repair.id, ifMatch: repair.etag })).etag;
    expect((await mine(phone, repair.id)).transitions.find((t: any) => t.to === "in_repair").issues).toEqual(["diagnosis"]);
    etag = (await twice("repair.update", { diagnosis: "Netzteil defekt", workSummary: "Netzteil getauscht" }, { target: repair.id, ifMatch: etag })).etag;
    await twice("repair.labor", { kind: "diagnosis", minutes: 20, description: "Fehlersuche" }, { target: repair.id });

    // Teil planen und entnehmen; die Entnahme trägt ihre eigene Vorgangs-UUID
    const catalog = (await phone.call("GET", `${M}/stock`)).body, usable = (b: any) => b.state === "available" && !b.ownerId && !b.batch;
    const product = catalog.products.find((p: any) => p.tracking === "none" && p.balances.some(usable)), place = product.balances.find(usable);
    const part = await twice("repair.part", { productId: product.id, quantity: "1" }, { target: repair.id });
    const now = await mine(phone, repair.id);
    expect(now).toMatchObject({ diagnosis: "Netzteil defekt", parts: [{ id: part.id, issued: "0.000" }], labor: [{ minutes: 20 }], sources: [{ productId: product.id, reserved: true }] });
    // Zwischenzeitlich gebuchte Zeiten ändern die Fassung: ohne den aktuellen Stand keine Änderung
    expect((await op(phone, "repair.status", { status: "in_repair" }, { target: repair.id, ifMatch: etag })).body.error.code).toBe("CONFLICT_VERSION");
    await twice("repair.status", { status: "in_repair" }, { target: repair.id, ifMatch: `W/"${now.version}"` });
    const issue = { operationId: randomUUID(), quantity: "1", locationId: now.sources[0].locationId ?? place.locationId };
    for (let i = 0; i < 2; i++) expect((await phone.call("POST", `${R}/repair-parts/${part.id}/issue`, issue)).status).toBe(201);
    expect((await mine(phone, repair.id)).parts[0].issued).toBe("1.000");
    // Zweites Teil: geplant, dann doch nicht verwendet
    const extra = catalog.products.find((x: any) => x.id !== product.id && x.tracking === "none" && x.balances.some(usable)), unneeded = await twice("repair.part", { productId: extra.id, quantity: "1" }, { target: repair.id });
    expect((await op(phone, "repair.part_unused", { reason: "kurz" }, { target: unneeded.id })).status).toBe(422);
    await twice("repair.part_unused", { reason: "Sicherung war in Ordnung" }, { target: unneeded.id });
    expect((await mine(phone, repair.id)).parts.find((x: any) => x.id === unneeded.id)).toMatchObject({ quantity: "0.000", unused: "1.000", unusedReason: "Sicherung war in Ordnung" });

    const check = await twice("repair.checks", { items: [{ title: "Spannung", phase: "quality", unit: "V", minValue: "11.5", maxValue: "12.5" }] }, { target: repair.id });
    expect((await phone.call("GET", `${R}/repair-checks/${check.id}`)).body).toMatchObject({ id: check.id, result: "open", measured: null });
    await twice("repair.status", { status: "quality" }, { target: repair.id, ifMatch: `W/"${(await mine(phone, repair.id)).version}"` });
    await twice("repair.check", { measured: "12.1", note: "" }, { target: check.id, ifMatch: check.etag });
    expect((await mine(phone, repair.id)).checks).toMatchObject([{ result: "passed" }]);
    const photo = randomUUID(), send = () => phone.call("POST", `${M}/photos?${new URLSearchParams({ operationId: photo, object: "repair", id: repair.id, fileName: "Netzteil.jpg", phase: "work", visibility: "public" })}`, JPEG, { "content-type": "application/octet-stream" });
    expect([(await send()).status, (await send()).status]).toEqual([201, 200]);
    expect((await mine(phone, repair.id)).files).toMatchObject([{ customerVisible: true, phase: "work" }]);

    etag = (await twice("repair.status", { status: "ready" }, { target: repair.id, ifMatch: `W/"${(await mine(phone, repair.id)).version}"` })).etag;
    await twice("repair.handover", { way: "pickup", name: "Mara Lindental", handedOverAt: ago(5), signature: PNG.toString("base64") }, { target: repair.id, ifMatch: etag });
    expect((await phone.call("GET", `${R}/repairs/${repair.id}`)).body).toMatchObject({ status: "handed_over", handover: { name: "Mara Lindental", signed: true } });
    expect(await mine(phone, repair.id)).toBeUndefined();
    expect(await count("repair_labor WHERE order_id = $1", repair.id)).toBe(1);
  });

  test("Rechte, Kennwörter im Text, fremde Mandanten und überholte Stände", async () => {
    const phone = await device(tech), repair = await takeIn(phone);
    expect((await op(phone, "repair.update", { diagnosis: "Passwort: geheim123" }, { target: repair.id, ifMatch: repair.etag })).body.error).toMatchObject({ code: "VALIDATION", details: [{ code: "SECRET_IN_TEXT" }] });
    expect((await op(phone, "repair.update", { diagnosis: "x" }, { target: repair.id })).status).toBe(428);
    expect((await op(phone, "repair.update", { erfunden: "x" }, { target: repair.id, ifMatch: repair.etag })).status).toBe(400);
    expect((await op(books, "repair.update", { diagnosis: "x" }, { target: repair.id, ifMatch: repair.etag })).status).toBe(403);
    expect((await op(sued, "repair.update", { diagnosis: "x" }, { target: repair.id, ifMatch: repair.etag })).status).toBe(404);
    expect((await op(sued, "repair.labor", { minutes: 5 }, { target: repair.id })).status).toBe(404);
    expect((await sued.call("GET", `${M}/snapshot`)).body.repairs.map((r: any) => r.id)).not.toContain(repair.id);
    expect((await mara.get(`${M}/stock`)).status).toBe(403);
    // Übergabe eines Geräts, das nicht abholbereit ist, bleibt ohne Wirkung
    expect((await op(phone, "repair.handover", { way: "pickup", name: "x", handedOverAt: ago(1), note: "ohne" }, { target: repair.id, ifMatch: repair.etag })).body.error.code).toBe("TRANSITION_INVALID");
    expect(await count("mobile_operation WHERE action = 'repair.handover' AND result->>'id' = $1", repair.id)).toBe(0);
  });

  test("Auf dem Gerät liegen weder Preise noch Kosten", async () => {
    const phone = await device(tech), repair = await takeIn(phone), text = JSON.stringify([await mine(phone, repair.id), (await phone.call("GET", `${M}/stock`)).body]);
    expect(text).not.toMatch(/unitPrice|unitCost|costAmount|"costs"|hourlyRate|salesPrice/);
    const first = await phone.call("GET", `${M}/stock`);
    expect((await phone.call("GET", `${M}/stock`, undefined, { "if-none-match": String(first.headers.etag) })).status).toBe(304);
  });

  test("Lagerzählung: Scans addieren sich genau einmal, gesetzte Mengen überschreiben nichts Ungesehenes", async () => {
    const [phone, other] = await Promise.all([device(tech), device(nord)]), catalog = (await phone.call("GET", `${M}/stock`)).body;
    const place = (p: any) => p.balances.find((b: any) => b.state === "available" && !b.ownerId && !b.batch && b.kind !== "transit");
    const known = catalog.products.find((p: any) => p.tracking === "none" && place(p)), location = place(known).locationId as string;
    const counting = (await phone.call("POST", `${R}/stock/counts`, { locationId: location, blind: true })).body.id as string;
    const list = async () => (await phone.call("GET", `${R}/stock/counts/${counting}`)).body.items as any[];
    const item = (await list()).find((i) => i.productId === known.id && i.state === "available");

    const scan = { id: randomUUID(), action: "count.scan", target: counting, data: { itemId: item.id, productId: known.id } };
    expect((await Promise.all([phone, phone].map((d) => d.call("POST", `${M}/operations`, scan)))).map((r) => r.status)).toEqual([200, 200]);
    await op(other, "count.scan", { itemId: item.id, productId: known.id }, { target: counting });
    expect((await list()).find((i) => i.id === item.id).counted).toBe("2.000");
    expect((await op(phone, "count.set", { itemId: item.id, quantity: "7", seen: null }, { target: counting })).body.error.code).toBe("CONFLICT_VERSION");
    expect((await op(phone, "count.set", { itemId: item.id, quantity: "7", seen: "2", reason: "Regal hinten" }, { target: counting })).status).toBe(200);

    // Zwei Personen finden denselben unerwarteten Artikel
    const extra = catalog.products.find((p: any) => p.tracking === "none" && !p.balances.some((b: any) => b.locationId === location));
    for (const d of [phone, other]) expect((await op(d, "count.scan", { productId: extra.id }, { target: counting })).status).toBe(200);
    expect((await list()).filter((i) => i.productId === extra.id)).toMatchObject([{ counted: "2.000", expected: "0.000" }]);
    // Ein Exemplar zählt nie doppelt
    const single = (await list()).find((i) => i.tracking === "serial" && i.state === "available");
    if (single) for (let i = 0; i < 2; i++) await op(phone, "count.scan", { itemId: single.id, productId: single.productId, serial: single.serial }, { target: counting });
    if (single) expect((await list()).find((i) => i.id === single.id).counted).toBe("1.000");

    expect((await op(sued, "count.scan", { productId: known.id }, { target: counting })).status).toBe(404);
    expect((await op(books, "count.scan", { productId: known.id }, { target: counting })).status).toBe(403);
    await phone.call("POST", `${R}/stock/counts/${counting}/cancel`, undefined, { "if-match": `W/"${(await phone.call("GET", `${R}/stock/counts/${counting}`)).body.version}"` });
    expect((await op(phone, "count.scan", { productId: known.id }, { target: counting })).body.error.code).toBe("DOCUMENT_FINAL");
  });
});
