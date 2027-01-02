import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, technician: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, technician] = await Promise.all(
    ["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());

const HEAD = "Firmenname;Kunde;E-Mail;Telefon;Straße;PLZ;Ort";
const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;
const upload = async (client: TestClient, content: string | Buffer, query = "dryRun=true", headers: Record<string, string> = {}) => {
  const res = await client.raw("POST", `/api/v1/imports/partners?${query}`, { payload: content, headers: { "content-type": "text/csv", ...headers } });
  return { status: res.statusCode, body: res.json() };
};
const state = async () => (await sys.owner.query(
  `SELECT (SELECT count(*) FROM business_partner)::int AS partners, (SELECT count(*) FROM site)::int AS sites,
          (SELECT sum(next_value) FROM number_range)::text AS numbers, (SELECT count(*) FROM import_run)::int AS runs,
          (SELECT count(*) FROM audit_event WHERE entity IN ('business_partner','site','import_run'))::int AS audit`)).rows[0];
const find = async (client: TestClient, name: string) =>
  (await client.get(`/odata/v4/BusinessPartners?$filter=Name eq '${name}'&$expand=Sites`)).body.value;

const good = csv(HEAD, "Import Eins GmbH;ja;eins@import.example;+49 30 111;Weg 1;10115;Berlin", "Import Zwei GmbH;x;;;;;");

describe("Import", () => {
  test("Ergänzen füllt nur leere Felder, findet über den Kurznamen und legt keine Dublette an", async () => {
    const plain = await nord.call("POST", "/odata/v4/BusinessPartners", { Name: "Probehaus", IsSupplier: true, Phone: "+49 30 999" }); expect(plain.status).toBe(201);
    const file = csv("Kurzname;Firmenname;Lieferant;E-Mail;Telefon;Straße;PLZ;Ort", "Probehaus;Probehaus Vertrieb GmbH;ja;info@probehaus.example;+49 30 111;Weg 7;10115;Berlin", "Neuhaus;Neuhaus Handel GmbH;ja;;;Weg 8;10115;Berlin");
    expect((await upload(nord, file, "dryRun=true&complete=true")).body).toMatchObject({ created: 1, completed: 1, errors: 0, rows: [{ status: "completed" }, { status: "ok" }] });
    expect((await find(nord, "Probehaus"))[0].Sites).toEqual([]);
    expect((await upload(nord, file, "dryRun=false&complete=true")).body).toMatchObject({ created: 1, completed: 1, errors: 0 });
    expect((await find(nord, "Probehaus"))[0]).toMatchObject({ NameAddition: "Probehaus Vertrieb GmbH", Email: "info@probehaus.example", Phone: "+49 30 999", Sites: [{ Street: "Weg 7", PostalCode: "10115", City: "Berlin" }] });
    expect(await find(nord, "Probehaus Vertrieb GmbH")).toEqual([]);
    // Zweimal dieselbe Ergänzung ändert nichts mehr
    expect((await upload(nord, `${file}\r\n`, "dryRun=true&complete=true")).body).toMatchObject({ created: 0, completed: 0, duplicates: 2 });
  });

  test("Probelauf ändert nichts, auch keine Nummernkreise", async () => {
    const before = await state();
    const res = await upload(nord, good);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dryRun: true, total: 2, created: 2, errors: 0, duplicates: 0, unknownColumns: [] });
    expect(res.body.rows.map((r: { line: number; status: string }) => [r.line, r.status])).toEqual([[2, "ok"], [3, "ok"]]);
    expect(await state()).toEqual(before);
  });

  test("Zeilenfehler mit Zeilennummer und Sprache; ein Fehler verwirft alles", async () => {
    const before = await state();
    const file = csv(`${HEAD};Fax`, "Gut GmbH;ja;;;;;;1", "Schlecht GmbH;vielleicht;;;;;;", "Falsch GmbH;ja;keine-mail;;;;;", "Ort GmbH;ja;;;Weg 1;123;Berlin;", ";ja;;;;;;");
    const dry = await upload(nord, file);
    expect(dry.body.unknownColumns).toEqual(["Fax"]);
    expect(dry.body.errors).toBe(4);
    expect(dry.body.rows.map((r: { line: number; status: string }) => [r.line, r.status])).toEqual([[2, "ok"], [3, "error"], [4, "error"], [5, "error"], [6, "error"]]);
    expect(dry.body.rows[2].messages[0]).toEqual({ field: "Email", column: "E-Mail", message: "Bitte geben Sie eine gültige E-Mail-Adresse ein." });
    expect(dry.body.rows[3].messages[0]).toMatchObject({ column: "PLZ" });
    expect((await upload(nord, file, "dryRun=true", { "accept-language": "en" })).body.rows[2].messages[0].message).toBe("Please enter a valid email address.");
    const real = await upload(nord, file, "dryRun=false");
    expect(real.status).toBe(422);
    expect(real.body.error.code).toBe("IMPORT_HAS_ERRORS");
    expect(real.body.report.created).toBe(0);
    expect(await state()).toEqual(before);
  });

  test("Import mit Herkunft je Zeile; dieselbe Datei nur einmal", async () => {
    const res = await upload(nord, good, "dryRun=false&fileName=kunden.csv");
    expect(res.body).toMatchObject({ created: 2, errors: 0 });
    const [p] = await find(nord, "Import Eins GmbH");
    expect(p).toMatchObject({ IsCustomer: true, Phone: "+49 30 111", Sites: [{ City: "Berlin", IsPrimary: true, IsBilling: true }] });
    const { rows } = await sys.owner.query(
      "SELECT r.file_name, w.line FROM import_row w JOIN import_run r ON r.id = w.run_id WHERE w.partner_id = $1", [p.ID]);
    expect(rows).toEqual([{ file_name: "kunden.csv", line: 2 }]);
    for (const query of ["dryRun=true", "dryRun=false"]) {
      const again = await upload(nord, good, query);
      expect([again.status, again.body.error.code]).toEqual([409, "IMPORT_ALREADY_DONE"]);
    }
    await expect(sys.db.pool.query("DELETE FROM import_row")).rejects.toThrow();
  });

  test("Dubletten werden übersprungen oder auf Wunsch angelegt", async () => {
    const file = csv(HEAD,
      "Anders benannt;ja;EINS@import.example;;;;",
      "import eins gmbh.;ja;;;;10115;",
      "Neu GmbH;ja;neu@import.example;;;;",
      "Neu Nochmal;ja;neu@import.example;;;;");
    const dry = await upload(nord, file);
    expect(dry.body.rows.map((r: { status: string }) => r.status)).toEqual(["duplicate", "duplicate", "ok", "duplicate"]);
    expect(dry.body.rows[0].match).toMatchObject({ name: "Import Eins GmbH", line: null });
    expect(dry.body.rows[3].match).toMatchObject({ name: "Neu GmbH", line: 4, id: null });
    expect((await upload(nord, file, "dryRun=false")).body).toMatchObject({ created: 1, duplicates: 3 });
    expect(await find(nord, "Anders benannt")).toHaveLength(0);
    const second = csv(HEAD, "Zweitfirma;ja;eins@import.example;;;;");
    expect((await upload(nord, second, "dryRun=false&includeDuplicates=true")).body.created).toBe(1);
    expect(await find(nord, "Zweitfirma")).toHaveLength(1);
  });

  test("Windows-1252, Komma als Trennzeichen und englische Überschriften", async () => {
    const file = Buffer.from("company NAME,CUSTOMER,Street,City,State\nBäcker Süß,yes,Gäßchen 2,Köln,NW\n", "latin1");
    const res = await upload(nord, file, "dryRun=false");
    expect(res.body).toMatchObject({ encoding: "windows-1252", created: 1 });
    expect((await find(nord, "Bäcker Süß"))[0].Sites[0]).toMatchObject({ Street: "Gäßchen 2", FederalState: "DE-NW" });
  });

  test("Dateifehler", async () => {
    for (const [content, code] of [["", "CSV_EMPTY"], ["a;b\n1;2", "IMPORT_NO_COLUMNS"], ['Firmenname\n"offen', "CSV_QUOTE"], [`Firmenname\n${"x\n".repeat(2001)}`, "CSV_TOO_MANY_ROWS"]] as const)
      expect((await upload(nord, content)).body.error.code).toBe(code);
  });
});

describe("Export", () => {
  test("Formeln entschärft, Rundlauf über den Import, keine internen Angaben", async () => {
    const created = await nord.call("POST", "/odata/v4/BusinessPartners",
      { Name: "=HYPERLINK(\"x\")", IsCustomer: true, Phone: "+49 40 222", InternalNote: "streng geheim", TaxNumber: "12/345/67890" });
    expect(created.status).toBe(201);
    const res = await nord.raw("GET", "/api/v1/exports/partners");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="geschaeftspartner-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect([...res.rawPayload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(res.body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(res.body).toContain("'+49 40 222");
    expect(res.body).not.toMatch(/geheim|67890/);
    // In den anderen Mandanten: dort ist nichts davon eine Dublette
    const imported = await upload(sued, res.rawPayload, "dryRun=false");
    expect(imported.body.errors).toBe(0);
    expect((await find(sued, '=HYPERLINK("x")'))[0]).toMatchObject({ Phone: "+49 40 222" });
  });
});

describe("Rechte und Mandantentrennung", () => {
  test("Techniker und Externe dürfen nicht importieren, Externe nicht exportieren", async () => {
    for (const client of [technician, mara]) expect((await upload(client, good)).status).toBe(403);
    expect((await mara.get("/api/v1/exports/partners")).status).toBe(403);
    expect((await technician.get("/api/v1/exports/partners")).status).toBe(200);
  });
  test("Läufe und Dubletten bleiben im eigenen Mandanten", async () => {
    const file = csv(HEAD, "Nur Süd GmbH;ja;eins@import.example;;;;");
    expect((await upload(nord, file)).body.duplicates).toBe(1);
    const own = csv(HEAD, "Mandantenprobe;ja;;;;;");
    expect((await upload(nord, own, "dryRun=false")).body.created).toBe(1);
    expect((await upload(sued, own, "dryRun=false")).body.created).toBe(1);
    const { rows } = await sys.owner.query("SELECT DISTINCT tenant_id FROM import_run WHERE created_rows = 1 AND total_rows = 1");
    expect(rows.length).toBe(2);
    expect((await sys.db.pool.query("SELECT 1 FROM import_run")).rowCount).toBe(0);
    expect((await sys.db.pool.query("SELECT 1 FROM import_row")).rowCount).toBe(0);
  });
});
