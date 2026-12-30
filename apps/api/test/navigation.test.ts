import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestSystem } from "./harness.ts";

let sys: TestSystem;
beforeAll(async () => { sys = await startTestSystem(); }, 120_000);
afterAll(() => sys.stop());
const counts = async (email: string) => {
  const client = await sys.login(email), r = await client.call("GET", "/api/v1/navigation/counts") as { status: number; body: { counts: Record<string, number> } };
  return { client, status: r.status, counts: r.body.counts };
};
const odata = async (client: Awaited<ReturnType<TestSystem["login"]>>, query: string) => ((await client.call("GET", `/odata/v4/${query}&$count=true&$top=0`)) as { body: { "@odata.count": number } }).body["@odata.count"];

test("Die Zahl an der Navigation ist die Zahl der offenen Einträge in der Liste dahinter", async () => {
  const { client, status, counts: c } = await counts("inhaber@nordlicht.example");
  expect(status).toBe(200);
  expect(c.tickets).toBeGreaterThan(0);
  const lists: Record<string, string> = {
    tickets: "Tickets?$filter=Status ne 'resolved' and Status ne 'closed' and Status ne 'rejected' and Status ne 'cancelled'",
    orders: "ServiceOrders?$filter=Status ne 'completed' and Status ne 'closed' and Status ne 'cancelled'",
    repairs: "Repairs?$filter=Status ne 'handed_over' and Status ne 'closed' and Status ne 'cancelled'",
    salesOrders: "SalesDocuments?$filter=Kind eq 'order' and Status eq 'open'",
    fulfilments: "Fulfilments?$filter=Status eq 'open' and OpenItems gt 0",
    purchaseDemand: "PurchaseRequests?$filter=Status eq 'open'"
  };
  for (const [key, query] of Object.entries(lists)) expect([key, c[key] ?? 0]).toEqual([key, await odata(client, query)]);
  const waiting = (await client.call("GET", "/api/v1/approvals")) as { body: { chain: unknown[]; documents: unknown[] } };
  expect(c.wfApprovals ?? 0).toBe(waiting.body.chain.length + waiting.body.documents.length);
  expect(Object.values(c).every((n) => n > 0)).toBe(true);
});

test("Zahlen gibt es nur für lesbare Bereiche des eigenen Mandanten, für Kundenzugänge gar nicht", async () => {
  const tech = await counts("technik@nordlicht.example");
  expect(tech.status).toBe(200);
  for (const key of ["finOpenItems", "finBank", "finInvoices"]) expect(tech.counts).not.toHaveProperty(key);
  const before = await counts("inhaber@suedwind.example");
  const partner = (await sys.owner.query("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).rows[0].id as string;
  const mine = await counts("inhaber@nordlicht.example");
  expect((await mine.client.call("POST", "/odata/v4/Tickets", { Type: "incident", PartnerID: partner, Title: "Zählt nur hier", Description: "Zähler" })).status).toBe(201);
  expect((await counts("inhaber@nordlicht.example")).counts.tickets).toBe(mine.counts.tickets! + 1);
  expect((await counts("inhaber@suedwind.example")).counts).toEqual(before.counts);
  expect((await counts("mara@lindental.example")).status).toBe(403);
  expect((await sys.app.inject({ method: "GET", url: "/api/v1/navigation/counts" })).statusCode).toBe(401);
});

test("Eine Seite ließ sich nicht anzeigen: Meldung nur mit Sitzung, begrenzte Länge", async () => {
  const client = await sys.login("technik@nordlicht.example"), url = "/api/v1/client-errors", report = { page: "#/tickets/{id}", message: "ticket: Error: script load error" };
  expect((await client.call("POST", url, report)).status).toBe(204);
  expect((await client.call("POST", url, { ...report, message: "x".repeat(1001) })).status).toBe(400);
  expect((await sys.app.inject({ method: "POST", url, payload: report })).statusCode).toBe(401);
});
