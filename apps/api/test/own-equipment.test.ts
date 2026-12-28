import { localDay } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem, tech: TestClient, sued: TestClient, mara: TestClient, bakery: string;
const CI = "/odata/v4/ConfigurationItems";
const code = (r: { status: number; body: { error: { code: string; details?: { code: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
const make = async (more: object = {}) => { const r = await tech.call("POST", CI, { PartnerID: null, Name: "Messgerät", Type: "other", ...more }); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body; };

beforeAll(async () => {
  sys = await startTestSystem();
  [tech, sued, mara] = await Promise.all(["technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  bakery = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).rows[0].id;
}, 60_000);
afterAll(() => sys?.stop());

test("Eigenes Gerät ohne Kunde: anlegen, finden, Zustand ändern; Kunden und andere Mandanten sehen es nicht", async () => {
  const d = await make({ SerialNumber: "OWN-4711", WarrantyUntil: localDay(Date.now() + 5 * 86_400_000, "Europe/Berlin"), ExpiresOn: localDay(Date.now() + 5 * 86_400_000, "Europe/Berlin") });
  expect(d).toMatchObject({ PartnerID: null, Ownership: "provider", Present: true });
  expect((await tech.get(`${CI}?$filter=PartnerID eq null&$expand=Partner($select=Name)`)).body.value).toEqual([expect.objectContaining({ ID: d.ID, Partner: null })]);
  expect((await tech.get(`/api/v1/search?q=OWN-4711`)).body.value).toContainEqual(expect.objectContaining({ id: d.ID }));
  expect((await tech.get("/api/v1/itsm/expiring?days=30")).body.value).toContainEqual(expect.objectContaining({ id: d.ID, partnerId: null, partnerName: "Eigenes Gerät" }));
  expect((await tech.get(`/api/v1/configuration-items/${d.ID}/impact`)).body).toEqual({ value: [] });
  const item = (await tech.get(`/api/v1/inventory/items/${d.ID}`)).body;
  const changed = await tech.call("POST", `/api/v1/inventory/items/${d.ID}/status`, { status: "retired", reason: "Defekt", dataCarrier: "none" }, { "if-match": `W/"${item.version}"` });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  expect((await tech.get(`/api/v1/inventory/items/${d.ID}`)).body.lifecycle).toHaveLength(2);
  for (const who of [mara, sued]) expect((await who.get(`${CI}(${d.ID})`)).status).toBe(404);
});

test("Ohne Angabe fehlt der Kunde; Standort, Vorgänge und Übergaben verlangen einen Kunden", async () => {
  expect(code(await tech.call("POST", CI, { Name: "Vergessen", Type: "other" }))).toBe("REQUIRED");
  const site = (await sys.owner.query("SELECT id FROM site WHERE partner_id = $1 LIMIT 1", [bakery])).rows[0].id;
  expect(code(await tech.call("POST", CI, { PartnerID: null, Name: "X", Type: "other", SiteID: site }))).toBe("CI_OWN");
  expect(code(await tech.call("POST", CI, { PartnerID: null, Name: "X", Type: "other", Ownership: "customer" }))).toBe("CI_OWN");
  const a = await make({ Name: "A" }), theirs = (await sys.owner.query("SELECT id FROM configuration_item WHERE partner_id = $1 LIMIT 1", [bakery])).rows[0].id;
  expect(code(await tech.call("POST", `${CI}(${a.ID})/Relations`, { Kind: "depends_on", TargetID: theirs }))).toBe("CI_OWN");
  expect(code(await tech.call("PATCH", `${CI}(${a.ID})`, { SiteID: site }, { "if-match": a["@odata.etag"] }))).toBe("CI_OWN");
  // Auch an der API vorbei bleiben eigene Geräte und Kundengeräte getrennt
  await expect(sys.owner.query("UPDATE configuration_item SET partner_id = $2 WHERE id = $1", [a.ID, bakery])).rejects.toThrow(/umwandeln/);
  await expect(sys.owner.query("UPDATE configuration_item SET site_id = $2 WHERE id = $1", [a.ID, site])).rejects.toThrow(/own_check/);
});

test("Etikett und Export funktionieren auch ohne Kunde", async () => {
  const d = await make({ Name: "Leihwagen-Laptop" }), owner = await sys.login("inhaber@nordlicht.example");
  expect((await owner.get(`/api/v1/labels/assets?ids=${d.ID}&format=62x29`)).status).toBe(200);
  expect(String((await owner.get("/api/v1/exports/items")).body)).toContain("Leihwagen-Laptop");
});
