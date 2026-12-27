import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const O = "/odata/v4", R = "/api/v1", M = "/api/v1/mobile";
let sys: TestSystem, tech: TestClient, nord: TestClient, mara: TestClient, sales: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [tech, nord, mara, sales] = await Promise.all(["technik@nordlicht.example", "inhaber@nordlicht.example", "mara@lindental.example", "vertrieb@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(async () => { await sys?.stop(); });
const op = (c: TestClient, action: string, data: object, more: object = {}) => c.call("POST", `${M}/operations`, { id: randomUUID(), action, data, ...more });
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe("Stempeln vom Telefon", () => {
  test("Uhrzeit des Geräts zählt, die Ankunft bleibt sichtbar, jeder Stempel wirkt einmal", async () => {
    const snapshot = async () => (await sales.get(`${M}/snapshot`)).body.worktime, code = async (kind: string, minutes: number) => (await op(sales, "worktime.stamp", { kind, at: at(minutes) })).body.error.code;
    expect(await snapshot()).toEqual({ state: "out", since: null, breakSince: null });
    const stamp = { id: randomUUID(), action: "worktime.stamp", data: { kind: "in", at: at(300) } }, first = await sales.call("POST", `${M}/operations`, stamp);
    expect(first.status).toBe(200);
    expect((await sales.call("POST", `${M}/operations`, stamp)).body.id).toBe(first.body.id);
    expect(await snapshot()).toEqual({ state: "in", since: stamp.data.at, breakSince: null });
    expect([await code("in", 0), await code("out", 360)]).toEqual(["WORKTIME_STATE", "WORKTIME_STATE"]);
    const pause = at(100);
    expect((await op(sales, "worktime.stamp", { kind: "break", at: pause })).status).toBe(200);
    expect(await snapshot()).toMatchObject({ state: "break", breakSince: pause });
    expect((await op(sales, "worktime.stamp", { kind: "resume", at: at(70) })).status).toBe(200);
    // Vor dem Ende der letzten Pause lässt sich nicht gehen
    expect(await code("out", 85)).toBe("WORKTIME_STATE");
    const { shiftId } = (await sales.get(`${R}/worktime`)).body.now, stamps = async () => (await sales.get(`${R}/worktime/shifts/${shiftId}`)).body.stamps;
    expect((await sales.call("POST", `${R}/worktime/stamps`, { kind: "out" })).status).toBeLessThan(300);
    // Nachgereichte Stempel nennen ihre Ankunft, der am Rechner nicht
    expect((await stamps()).map((x: any) => [x.kind, !!x.receivedAt])).toEqual([["in", true], ["break", true], ["resume", true], ["out", false]]);
    expect((await stamps())[0].at).toBe(stamp.data.at);
    expect(await snapshot()).toEqual({ state: "out", since: null, breakSince: null });
  });

  test("Weder Zukunft noch zu alt; ohne Recht weder Stempel noch Anzeige; die Ankunft kann niemand vorgeben", async () => {
    const field = async (minutes: number) => (await op(tech, "worktime.stamp", { kind: "in", at: at(minutes) })).body.error.details[0].code;
    expect([await field(-10), await field(8 * 1440)]).toEqual(["WORKTIME_FUTURE", "WORKTIME_LATE"]);
    expect((await op(mara, "worktime.stamp", { kind: "in", at: at(0) })).status).toBe(403);
    await expect(sys.owner.query("UPDATE worktime_stamp SET received_at = now()")).rejects.toThrow();
    expect((await sys.owner.query("SELECT has_column_privilege('nexora_app', 'worktime_stamp', 'received_at', 'INSERT') AS ok")).rows[0].ok).toBe(false);
  });
});

describe("Gerät am Auftrag", () => {
  test("Ohne Verbindung angelegtes Gerät wird mit dem Auftrag verknüpft; fremde Geräte nicht", async () => {
    const partners = (await nord.get(`${O}/BusinessPartners?$filter=IsCustomer eq true and Status eq 'active'&$top=2`)).body.value;
    const order = (await op(tech, "order.create", { PartnerID: partners[0].ID, Title: "Neuer Drucker", LeadID: (await tech.get(`${M}/snapshot`)).body.user.id })).body, asset = (await op(tech, "asset.create", { PartnerID: partners[0].ID, Type: "printer", Name: "Drucker Lager" })).body;
    expect((await op(tech, "order.asset", { OrderID: order.id, CiID: asset.id })).status).toBe(200);
    expect((await tech.get(`${M}/snapshot`)).body.orders.find((o: any) => o.id === order.id).assets).toEqual([expect.objectContaining({ id: asset.id, name: "Drucker Lager", type: "printer" })]);
    const foreign = (await op(tech, "asset.create", { PartnerID: partners[1].ID, Type: "printer", Name: "Fremd" })).body;
    expect((await op(tech, "order.asset", { OrderID: order.id, CiID: foreign.id })).status).toBeGreaterThanOrEqual(400);
    expect((await op(mara, "order.asset", { OrderID: order.id, CiID: asset.id })).status).toBe(403);
  });
});

test("Herstellervorgang nennt seine nächsten Schritte, Fotos der Reparatur ihre Dateiart", async () => {
  const repair = (await tech.get(`${M}/snapshot`)).body.repairs.find((r: any) => !["ready", "handed_over"].includes(r.status)), supplier = (await nord.get(`${O}/BusinessPartners?$filter=IsSupplier eq true&$top=1`)).body.value[0].ID;
  expect((await tech.call("POST", `${R}/repairs/${repair.id}/rmas`, { supplierId: supplier, itemName: "Netzteil", reason: "defekt" })).status).toBe(201);
  const rma = (await tech.get(`${R}/repairs/${repair.id}`)).body.rmas.find((r: any) => r.itemName === "Netzteil");
  expect(rma.transitions).toEqual(["approved", "shipped", "rejected", "cancelled"]);
  for (const r of (await tech.get(`${M}/snapshot`)).body.repairs) for (const f of r.files) expect(f).toMatchObject({ mimeType: expect.any(String), scanStatus: expect.any(String) });
});
