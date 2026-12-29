import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem, owner: TestClient, mara: TestClient, voss: TestClient, south: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, mara, voss, south] = await Promise.all(["inhaber@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example", "inhaber@suedwind.example"].map((m) => sys.login(m))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(async () => { await sys?.stop(); });

interface Hit { id: string; number: string; title: string; status: string }
const search = async (c: TestClient, q: string) => (await c.get(`/api/v1/portal/search?q=${encodeURIComponent(q)}`)).body.groups as { kind: string; more: boolean; hits: Hit[] }[];

describe("Suche im Portal", () => {
  test("findet Eigenes über Nummer und Wörter, nie Fremdes", async () => {
    const mine = (await mara.get("/odata/v4/Tickets?$top=1&$select=ID,Number,Title")).body.value[0] as { ID: string; Number: string; Title: string };
    const found = await search(mara, mine.Number);
    expect(found.find((g) => g.kind === "ticket")!.hits.map((h) => h.id)).toContain(mine.ID);
    expect(await search(voss, mine.Number)).toEqual([]);
    const word = mine.Title.split(" ")[0]!;
    expect((await search(mara, word)).flatMap((g) => g.hits).map((h) => h.id)).toContain(mine.ID);
    // Platzhalter der Datenbank sind gewöhnliche Zeichen
    expect(await search(mara, "%%")).toEqual([]);
    expect(await search(mara, "__")).toEqual([]);
  });
  test("ohne interne Angaben und nur für Kunden", async () => {
    const all = await search(mara, "e ");
    expect(all.length).toBeGreaterThan(2);
    for (const g of all) for (const h of g.hits) expect(Object.keys(h).sort()).toEqual(["at", "id", "number", "status", "title"]);
    expect((await owner.get("/api/v1/portal/search?q=kasse")).status).toBe(403);
    expect((await mara.get("/api/v1/portal/search?q=k")).status).toBe(400);
  });
});

describe("Auswertung", () => {
  test("zählt die eigenen Anliegen je Monat bis heute", async () => {
    const before = (await mara.get("/api/v1/portal/report?months=3")).body, other = (await voss.get("/api/v1/portal/report?months=3")).body;
    expect(before.tickets.months).toHaveLength(3);
    expect(before.to).toBe(before.tickets.months[2].month);
    expect(before.tickets.months.reduce((n: number, m: { received: number }) => n + m.received, 0)).toBe(before.tickets.received);
    expect((await mara.call("POST", "/api/v1/portal/tickets", { type: "incident", title: "Zählprobe", description: "Für die Auswertung" })).status).toBe(201);
    const after = (await mara.get("/api/v1/portal/report?months=3")).body;
    expect(after.tickets.received).toBe(before.tickets.received + 1);
    expect(after.tickets.open).toBe(before.tickets.open + 1);
    expect(after.tickets.response.met).toBeLessThanOrEqual(after.tickets.response.total);
    expect((await voss.get("/api/v1/portal/report?months=3")).body).toEqual(other);
    expect((await mara.get("/api/v1/portal/report")).body.tickets.months).toHaveLength(12);
    expect((await mara.get("/api/v1/portal/report?months=5")).status).toBe(400);
    expect((await south.get("/api/v1/portal/report")).status).toBe(403);
  });
});

test("Startseite nennt den Dienstleister, freie Guthaben und endende Garantien", async () => {
  const home = (await mara.get("/api/v1/portal/home")).body;
  expect(home.provider.name).toContain("Nordlicht");
  expect(home.accounts.length).toBeGreaterThan(0);
  for (const a of home.accounts) { expect(Object.keys(a).sort()).toEqual(["contract", "contractId", "frame", "free", "name", "unit"]); expect(typeof a.free).toBe("string"); }
  expect(Array.isArray(home.expiring)).toBe(true);
  const other = (await voss.get("/api/v1/portal/home")).body as { accounts?: { contractId: string }[] };
  expect(other.accounts?.map((a) => a.contractId) ?? []).not.toContain(home.accounts[0].contractId);
});
