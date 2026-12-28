import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestSystem } from "./harness.ts";

let t: TestSystem;
beforeAll(async () => { t = await startTestSystem({ config: { requestsPerMinute: 100 } }); });
afterAll(async () => { await t?.stop(); });

test("Anfragen je Minute und Adresse sind begrenzt; was abgelehnt wird, ist nicht ausgeführt", async () => {
  const owner = await t.login("inhaber@nordlicht.example"), title = "Grenze der Anfragen";
  // Eine andere Adresse ist nicht betroffen und sieht, was wirklich gespeichert ist
  const elsewhere = { "x-forwarded-for": "10.77.0.1" }, url = `/odata/v4/Activities?$filter=${encodeURIComponent(`Subject eq '${title}'`)}`;
  const count = async () => (JSON.parse((await owner.raw("GET", url, { headers: elsewhere })).body) as { value: unknown[] }).value.length;
  const partner = (await owner.get("/odata/v4/BusinessPartners?$top=1&$select=ID")).body.value[0].ID as string;
  const draft = { Subject: title, Kind: "task", PartnerID: partner, DueAt: "2027-01-15T08:00:00Z" };
  const codes: number[] = [];
  let refusal: unknown;
  for (let i = 0; i < 110; i++) {
    const res = await owner.raw("GET", "/api/v1/me", {});
    codes.push(res.statusCode);
    if (res.statusCode === 429) refusal = JSON.parse(res.body);
  }
  expect(codes[0]).toBe(200);
  expect(codes.at(-1)).toBe(429);
  expect(refusal).toMatchObject({ error: { code: "RATE_LIMITED" } });
  expect((await owner.call("POST", "/odata/v4/Activities", draft)).status).toBe(429);
  expect(await count()).toBe(0);
  expect((await owner.call("POST", "/odata/v4/Activities", draft, elsewhere)).status).toBe(201);
  expect(await count()).toBe(1);
});
