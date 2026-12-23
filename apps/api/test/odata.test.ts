import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { CONTRACTS_DIR, generateContracts } from "../src/cli/contracts.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let c: TestClient;
const O = "/odata/v4";
const names = async (query: string) => {
  const res = await c.get(`${O}/BusinessPartners?${query}`);
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body.value.map((p: { Name: string }) => p.Name);
};
const partner = async (start: string) => (await c.get(`${O}/BusinessPartners?$filter=startswith(Name,'${start}')&$expand=Sites,Contacts`)).body.value[0];
beforeAll(async () => { sys = await startTestSystem(); c = await sys.login("inhaber@nordlicht.example"); });
afterAll(() => sys?.stop());

describe("Abfragen", () => {
  test("Standardsortierung folgt deutscher Sortierfolge", async () => {
    expect(await names("$select=Name")).toEqual(["Alpen Distribution GmbH", "Bäckerei Lindental GmbH", "Hofgut Seeblick KG", "Kanzlei Voss & Partner", "Serverwerk Hosting GmbH", "Tarek Yilmaz"]);
  });
  test.each([
    ["$filter=IsCustomer eq true and IsSupplier eq true", ["Alpen Distribution GmbH"]],
    ["$filter=not (IsCustomer eq true) and contains(tolower(Name),'hof')", ["Hofgut Seeblick KG"]],
    ["$filter=(Kind eq 'person' or startswith(Name,'Server')) and Status ne 'archived'", ["Serverwerk Hosting GmbH", "Tarek Yilmaz"]],
    ["$filter=VatID ne null&$orderby=Name desc", ["Bäckerei Lindental GmbH", "Alpen Distribution GmbH"]],
    ["$filter=Number in ('GP-100001','GP-100003')", ["Bäckerei Lindental GmbH", "Tarek Yilmaz"]],
    ["$filter=Name eq 'O''Hara'", []],
    ["$filter=contains(Name,'%25')", []],
    ["$filter=CreatedAt lt 2020-01-01T00:00:00Z", []],
    ["$search=lindental bäck", ["Bäckerei Lindental GmbH"]],
    ["$search=100%25_", []],
    ["$orderby=Name&$skip=1&$top=2", ["Bäckerei Lindental GmbH", "Hofgut Seeblick KG"]],
  ])("%s", async (query, expected) => { expect(await names(query)).toEqual(expected); });

  test("$count, $expand mit Optionen und Navigation", async () => {
    const res = await c.get(`${O}/BusinessPartners?$count=true&$top=1&$filter=startswith(Name,'B')&$select=Name&$expand=Sites($select=City;$orderby=City desc;$filter=Country eq 'DE'),Contacts`);
    expect(res.body["@odata.count"]).toBe(1);
    const [p] = res.body.value;
    expect(p.Sites.map((s: { City: string }) => s.City)).toEqual(["Potsdam", "Berlin"]);
    expect(Object.keys(p.Sites[0]).sort()).toEqual(["@odata.etag", "City", "ID"]);
    expect(p.Contacts).toHaveLength(2);
    expect((await c.get(`${O}/BusinessPartners(${p.ID})/Sites/$count`)).body).toBe("2");
    expect((await c.get(`${O}/Sites(${p.Sites[0].ID})/Partner`)).body.Name).toBe("Bäckerei Lindental GmbH");
    expect((await c.get(`${O}/Contacts?$expand=Site,Partner&$top=1`)).body.value[0].Site).toBeNull();
  });

  test("Decimal exakt als Zeichenkette mit IEEE754Compatible", async () => {
    const q = `${O}/PaymentTerms?$filter=DiscountPercent gt 0`;
    expect((await c.call("GET", q, undefined, { accept: "application/json;IEEE754Compatible=true" })).body.value[0].DiscountPercent).toBe("2.00");
    expect((await c.get(q)).body.value[0].DiscountPercent).toBe(2);
  });

  test("Serverseitiges Paging mit nextLink liefert jeden Eintrag genau einmal", async () => {
    const p = await partner("Hofgut");
    await sys.owner.query("INSERT INTO contact (tenant_id, partner_id, last_name) SELECT tenant_id, id, 'Gleich' FROM business_partner, generate_series(1, 450) WHERE id = $1", [p.ID]);
    const seen = new Set<string>();
    let url: string | undefined = `${O}/BusinessPartners(${p.ID})/Contacts?$orderby=LastName&$top=430`;
    let pages = 0;
    while (url) {
      const { body }: { body: { value: { ID: string }[]; "@odata.nextLink"?: string } } = await c.get(url);
      body.value.forEach((x) => seen.add(x.ID));
      url = body["@odata.nextLink"];
      pages++;
    }
    expect([seen.size, pages]).toEqual([430, 3]);
  });

  test.each([
    ["$filter=Name eq 5", 400], ["$filter=Nope eq 'x'", 400], ["$filter=Name eq 'x' or", 400], ["$filter=Name eq 'x'; DROP TABLE site", 400],
    ["$filter=constructor eq 'x'", 400], ["$filter=length(Name) gt 3", 501], ["$apply=aggregate(ID)", 501], ["$orderby=Name;select 1", 400],
    ["$top=-1", 400], ["$expand=Nope", 400], [`$filter=${"(".repeat(200)}`, 400], ["$filter=Name eq '%00'", 400],
    ["$filter=CreatedAt lt 2020-13-45T00:00:00Z", 400],
  ])("fehlerhafte Abfrage %s → %i", async (query, status) => { expect((await c.get(`${O}/BusinessPartners?${query}`)).status).toBe(status); });
});

describe("Schreiben", () => {
  test("Anlegen mit Standort und Ansprechpartner in einer Transaktion; Nummern werden vergeben", async () => {
    const res = await c.call("POST", `${O}/BusinessPartners?$expand=Sites`, {
      Name: "  Testbetrieb  ", IsCustomer: true, VatID: "de 136 695 976", Sites: [{ Name: "Zentrale", City: "Bremen", FederalState: "DE-HB" }], Contacts: [{ LastName: "Test" }],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ Name: "Testbetrieb", VatID: "DE136695976", Kind: "company", Status: "active", SupplierNumber: null });
    expect(res.body.CustomerNumber).toMatch(/^1\d{4}$/);
    expect(res.body.Sites[0]).toMatchObject({ Name: "Zentrale", Country: "DE" });
    expect(res.headers.location).toBe(`${O}/BusinessPartners(${res.body.ID})`);
    // Fehler im Kindeintrag verwirft alles
    const before = (await c.get(`${O}/BusinessPartners/$count`)).body;
    expect((await c.call("POST", `${O}/BusinessPartners`, { Name: "Halb", IsCustomer: true, Sites: [{ Name: "X", PostalCode: "12" }] })).status).toBe(422);
    expect((await c.get(`${O}/BusinessPartners/$count`)).body).toBe(before);
  });

  test("parallele Anlage vergibt lückenlos eindeutige Nummern", async () => {
    const results = await Promise.all(Array.from({ length: 15 }, (_, i) => c.call("POST", `${O}/BusinessPartners`, { Name: `Parallel ${i}`, IsSupplier: true })));
    const numbers = results.map((r) => Number(r.body.SupplierNumber)).sort();
    expect(new Set(numbers).size).toBe(15);
    expect(numbers.at(-1)! - numbers[0]!).toBe(14);
  });

  test("ETag: fehlend 428, veraltet 412, gleichzeitige Änderung gewinnt genau einmal", async () => {
    const p = await partner("Kanzlei");
    const url = `${O}/BusinessPartners(${p.ID})`;
    expect((await c.call("PATCH", url, { Phone: "1" })).status).toBe(428);
    const race = await Promise.all(["1", "2"].map((Phone) => c.call("PATCH", url, { Phone }, { "if-match": p["@odata.etag"] })));
    expect(race.map((r) => r.status).sort()).toEqual([200, 412]);
  });

  test("Validierung nennt Felder; berechnete Felder sind schreibgeschützt; Sprache folgt Accept-Language", async () => {
    const res = await c.call("POST", `${O}/BusinessPartners`, { Name: "", Email: "kaputt", VatID: "DE1" }, { "accept-language": "en" });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe("Please check your input.");
    expect(res.body.error.details.map((d: { target: string }) => d.target)).toEqual(["Name", "IsCustomer", "Email", "VatID"]);
    for (const body of [{ Number: "X" }, { ID: "x" }, { tenant_id: "x" }, { Kind: 5 }, { Name: "x".repeat(201) }])
      expect((await c.call("POST", `${O}/BusinessPartners`, { Name: "Y", IsCustomer: true, ...body })).status).toBeGreaterThanOrEqual(400);
  });

  test("Haupteintrag wechselt; verwendeter Standort ist nicht löschbar; Standort muss zum Partner gehören", async () => {
    const p = await partner("Bäckerei");
    const potsdam = p.Sites.find((s: { City: string }) => s.City === "Potsdam");
    const contact = p.Contacts.find((k: { IsPrimary: boolean }) => !k.IsPrimary);
    expect((await c.call("PATCH", `${O}/Sites(${potsdam.ID})`, { IsPrimary: true }, { "if-match": potsdam["@odata.etag"] })).status).toBe(200);
    expect((await c.get(`${O}/Sites?$filter=PartnerID eq ${p.ID} and IsPrimary eq true`)).body.value.map((s: { ID: string }) => s.ID)).toEqual([potsdam.ID]);
    expect((await c.call("PATCH", `${O}/Contacts(${contact.ID})`, { SiteID: potsdam.ID }, { "if-match": "*" })).status).toBe(200);
    expect((await c.call("DELETE", `${O}/Sites(${potsdam.ID})`, undefined, { "if-match": "*" })).body.error.code).toBe("IN_USE");
    const foreign = (await partner("Kanzlei")).Sites[0];
    expect((await c.call("PATCH", `${O}/Contacts(${contact.ID})`, { SiteID: foreign.ID }, { "if-match": "*" })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await c.call("DELETE", `${O}/BusinessPartners(${p.ID})`, undefined, { "if-match": "*" })).status).toBe(405);
  });
});

describe("$batch", () => {
  const send = async (lines: string[], headers = {}) =>
    (await c.raw("POST", `${O}/$batch`, { payload: lines.join("\r\n"), headers: { "content-type": "multipart/mixed; boundary=b1", ...headers } }));
  const get = (url: string) => ["--b1", "Content-Type: application/http", "Content-Transfer-Encoding: binary", "", `GET ${url} HTTP/1.1`, "Accept: application/json", "", ""];
  const change = (id: number, line: string, body: object, extra: string[] = []) =>
    ["--cs", "Content-Type: application/http", `Content-ID: ${id}`, "", `${line} HTTP/1.1`, "Content-Type: application/json", ...extra, "", JSON.stringify(body)];
  const changeset = (...parts: string[][]) => ["--b1", "Content-Type: multipart/mixed;boundary=cs", "", ...parts.flat(), "--cs--", ""];

  test("mehrere Lesezugriffe; Abbruch nach dem ersten Fehler, außer mit continue-on-error", async () => {
    const lines = [...get("BusinessPartners?$top=1&$filter=startswith(Name,'B%C3%A4')"), ...get("Nope"), ...get("Sites/$count"), "--b1--"];
    const statuses = (b: string) => [...b.matchAll(/HTTP\/1\.1 (\d+)/g)].map((m) => m[1]);
    const res = await send(lines);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Bäckerei Lindental GmbH");
    expect(statuses(res.body)).toEqual(["200", "404"]);
    expect(statuses((await send(lines, { prefer: "odata.continue-on-error" })).body)).toEqual(["200", "404", "200"]);
  });

  test("Changeset ist atomar und kann über Content-ID verweisen", async () => {
    const create = change(1, "POST BusinessPartners", { Name: "Changeset AG", IsCustomer: true });
    const ok = await send([...changeset(create, change(2, "POST $1/Sites", { Name: "Werk" })), "--b1--"]);
    expect(ok.body.match(/HTTP\/1\.1 201/g)).toHaveLength(2);
    expect((await partner("Changeset")).Sites[0].Name).toBe("Werk");
    const bad = await send([...changeset(change(1, "POST BusinessPartners", { Name: "Rollback AG", IsCustomer: true }), change(2, "POST $1/Sites", { Name: "" })), "--b1--"]);
    expect(bad.body).toContain("HTTP/1.1 422");
    expect(bad.body).not.toContain("HTTP/1.1 201");
    expect(await names("$filter=startswith(Name,'Rollback')")).toEqual([]);
  });

  test("ungültige Batches", async () => {
    expect((await send(["--b1", "kaputt"])).statusCode).toBe(400);
    expect((await send([...get("/api/v1/users"), "--b1--"])).statusCode).toBe(400);
  });
});

test("Dublettenhinweis findet ähnliche Namen", async () => {
  expect((await c.get(`/api/v1/partners/duplicates?name=${encodeURIComponent("Bäckerei Lindenthal")}`)).body.value.map((d: { name: string }) => d.name)).toContain("Bäckerei Lindental GmbH");
});

test("eingecheckte Verträge entsprechen dem Code (sonst: npm run contracts)", async () => {
  for (const [name, content] of Object.entries(await generateContracts())) expect(await readFile(new URL(name, CONTRACTS_DIR), "utf8")).toBe(content);
});
