import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let bakery: string, office: string;
const O = "/odata/v4";
const CI = `${O}/ConfigurationItems`;
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { value } = (await nord.get(`${O}/BusinessPartners?$select=ID,Name`)).body;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => value.find((p: { Name: string }) => p.Name.startsWith(n)).ID) as [string, string];
});
afterAll(() => sys?.stop());

const make = async (Name: string, more: object = {}) => {
  const res = await tech.call("POST", CI, { PartnerID: bakery, Name, Type: "server", ...more });
  expect(res.status).toBe(201);
  return res.body;
};
const relate = (SourceID: string, TargetID: string, Kind = "depends_on") => tech.call("POST", `${CI}(${SourceID})/Relations`, { TargetID, Kind });

describe("Anlegen und Ändern", () => {
  test("Nummer aus dem Nummernkreis, Standardwerte, ETag-Pflicht, Audit", async () => {
    const a = await make("Alpha");
    expect(a).toMatchObject({ Status: "active", Criticality: 2, WarrantyUntil: null, Notes: "" });
    expect(a.Number).toMatch(/^CI-1000\d\d$/);
    expect((await tech.call("PATCH", `${CI}(${a.ID})`, { Name: "Beta" })).status).toBe(428);
    expect((await tech.call("PATCH", `${CI}(${a.ID})`, { Name: "Beta" }, { "if-match": a["@odata.etag"] })).status).toBe(200);
    expect((await tech.call("PATCH", `${CI}(${a.ID})`, { Name: "Gamma" }, { "if-match": a["@odata.etag"] })).status).toBe(412);
    expect((await tech.call("PATCH", `${CI}(${a.ID})`, { PartnerID: office }, { "if-match": "*" })).status).toBe(400);
    expect((await tech.call("DELETE", `${CI}(${a.ID})`, undefined, { "if-match": "*" })).status).toBe(405);
    expect((await books.call("POST", CI, { PartnerID: bakery, Name: "X" })).status).toBe(403);
    const log = (await nord.get(`${O}/AuditEvents?$filter=EntityID eq ${a.ID}`)).body.value;
    expect(log.map((e: { Entity: string }) => e.Entity)).toEqual(["configuration_item", "configuration_item"]);
  });

  test("Datumswerte: Zeichenkette hin und zurück, unmögliche Tage abgelehnt, Filter und Sortierung", async () => {
    const d = await make("Zertifikat", { Type: "certificate", ExpiresOn: "2028-02-29" });
    expect(d.ExpiresOn).toBe("2028-02-29");
    for (const bad of ["2027-02-29", "2027-13-01", "2027-04-31", "01.05.2027", "2027-05-01T00:00:00Z", ""]) {
      const res = await tech.call("POST", CI, { PartnerID: bakery, Name: "X", ExpiresOn: bad });
      expect([bad, res.status, res.body.error.details?.[0].target]).toEqual([bad, 422, "ExpiresOn"]);
    }
    const q = async (filter: string) => tech.get(`${CI}?$filter=${filter}&$orderby=ExpiresOn desc`);
    expect((await q("ExpiresOn eq 2028-02-29")).body.value.map((v: { ID: string }) => v.ID)).toEqual([d.ID]);
    expect((await q("ExpiresOn gt 2028-02-28 and ExpiresOn le 2028-03-01")).body.value).toHaveLength(1);
    expect((await q("ExpiresOn eq 2027-02-30")).status).toBe(400);
    expect((await q("ExpiresOn eq '2028-02-29'")).status).toBe(400);
  });

  test("Seriennummern dürfen doppelt sein, werden aber gemeldet", async () => {
    const one = await make("S1", { Manufacturer: "Dell", SerialNumber: "ABC-1" });
    await make("S2", { Manufacturer: "dell", SerialNumber: "abc-1" });
    const hint = (await tech.get(`/api/v1/configuration-items/duplicates?serialNumber=ABC-1&manufacturer=Dell&excludeId=${one.ID}`)).body.value;
    expect(hint.map((h: { name: string }) => h.name)).toEqual(["S2"]);
  });
});

describe("Beziehungen und Auswirkung", () => {
  test("über Kunden hinweg, auf sich selbst und doppelt abgelehnt – auch in der Datenbank", async () => {
    const a = await make("R1"), b = await make("R2"), foreign = await make("Fremd", { PartnerID: office });
    expect((await relate(a.ID, foreign.ID)).body.error.code).toBe("REFERENCE_INVALID");
    expect((await relate(a.ID, a.ID)).status).toBe(422);
    expect((await relate(a.ID, b.ID, "likes")).body.error.code).toBe("INVALID_VALUE");
    expect((await relate(a.ID, b.ID)).status).toBe(201);
    expect((await relate(a.ID, b.ID)).body.error.code).toBe("DUPLICATE");
    const [ticket] = (await nord.get(`${O}/Tickets?$filter=PartnerID eq ${bakery}&$top=1`)).body.value;
    expect((await tech.call("POST", `${O}/TicketItems`, { TicketID: ticket.ID, CiID: foreign.ID })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await tech.call("POST", `${O}/TicketItems`, { TicketID: ticket.ID, CiID: a.ID })).status).toBe(201);
    expect((await nord.get(`${O}/Tickets(${ticket.ID})/Items?$expand=Ci`)).body.value.map((l: { Ci: { Name: string } }) => l.Ci.Name)).toContain("R1");
    await expect(sys.owner.query("UPDATE configuration_item SET partner_id = $1 WHERE id = $2", [office, a.ID])).rejects.toThrow(/foreign key/);
    const link = (await tech.get(`${CI}(${a.ID})/Relations`)).body.value[0];
    expect((await tech.call("DELETE", `${O}/CiRelations(${link.ID})`)).status).toBe(428);
    expect((await tech.call("DELETE", `${O}/CiRelations(${link.ID})`, undefined, { "if-match": link["@odata.etag"] })).status).toBe(204);
  });

  test("transitiv, zyklenfest, ohne bloße Netzverbindungen", async () => {
    const host = await make("Host"), vm = await make("VM"), app = await make("App"), printer = await make("Drucker");
    await relate(vm.ID, host.ID, "runs_on");
    await relate(app.ID, vm.ID);
    await relate(host.ID, app.ID); // Kreis
    await relate(printer.ID, host.ID, "connected_to");
    const res = await tech.get(`/api/v1/configuration-items/${host.ID}/impact`);
    expect(res.status).toBe(200);
    expect(res.body.value.map((v: { name: string; depth: number }) => [v.name, v.depth])).toEqual([["VM", 1], ["App", 2]]);
    expect((await sued.get(`/api/v1/configuration-items/${host.ID}/impact`)).status).toBe(404);
    expect((await voss.get(`/api/v1/configuration-items/${host.ID}/impact`)).status).toBe(404);
  });

  test("Tiefe ist begrenzt", async () => {
    const chain = [];
    for (let i = 0; i < 12; i++) chain.push((await make(`K${i}`)).ID as string);
    for (let i = 1; i < 12; i++) await relate(chain[i]!, chain[i - 1]!);
    expect((await tech.get(`/api/v1/configuration-items/${chain[0]}/impact`)).body.value).toHaveLength(10);
  });
});

describe("Trennung und interne Felder", () => {
  test("anderer Mandant sieht und ändert nichts", async () => {
    const [own] = (await nord.get(`${CI}?$top=1`)).body.value;
    expect((await sued.get(CI)).body.value).toEqual([]);
    expect((await sued.get(`${CI}(${own.ID})`)).status).toBe(404);
    expect((await sued.call("PATCH", `${CI}(${own.ID})`, { Name: "X" }, { "if-match": "*" })).status).toBe(404);
    expect((await sued.call("POST", CI, { PartnerID: bakery, Name: "Eingeschleust" })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await sued.call("POST", `${O}/CiRelations`, { SourceID: own.ID, TargetID: own.ID.replace(/.$/, (x: string) => (x === "0" ? "1" : "0")), Kind: "runs_on" })).status).toBe(404);
  });

  test("Kunde sieht nur eigene Geräte, ohne Notizen und Tresor-Verweis, und schreibt nichts", async () => {
    await make("Fremdgerät Kanzlei", { PartnerID: office, Notes: "geheim" });
    const list = (await mara.get(`${CI}?$expand=Partner,Relations,Dependents,TicketLinks`)).body.value;
    expect(new Set(list.map((v: { PartnerID: string }) => v.PartnerID))).toEqual(new Set([bakery]));
    for (const item of list) expect(Object.keys(item).filter((k) => ["Notes", "SecretReference"].includes(k))).toEqual([]);
    expect((await voss.get(`${O}/CiRelations`)).body.value).toEqual([]);
    expect((await voss.get(`${O}/TicketItems`)).body.value).toEqual([]);
    for (const field of ["Notes", "SecretReference"])
      for (const q of [`$filter=contains(${field},'Tresor')`, `$orderby=${field}`, `$select=${field}`, `$expand=Relations($expand=Target($select=${field}))`])
        expect([q, (await mara.get(`${CI}?${q}`)).status]).toEqual([q, 400]);
    expect((await mara.get(`${CI}?$search=Backstube`)).body.value).toEqual([]);
    expect((await mara.call("POST", CI, { PartnerID: bakery, Name: "X" })).status).toBe(403);
    expect((await mara.call("PATCH", `${CI}(${list[0].ID})`, { Name: "X" }, { "if-match": "*" })).status).toBe(403);
    const tenantId = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery])).rows[0].tenant_id;
    await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId: bakery, permissions: new Set<string>() }, async (c) => {
      expect((await c.query("SELECT 1 FROM configuration_item WHERE partner_id <> $1", [bakery])).rowCount).toBe(0);
      expect((await c.query("UPDATE configuration_item SET name = 'X'")).rowCount).toBe(0);
      expect((await c.query("DELETE FROM ci_relation")).rowCount).toBe(0);
    });
  });
});
