import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Gegen einen Ersatzserver mit den Feldern der eVatR-Schnittstelle; der amtliche Dienst selbst wird nie angefragt.
let sys: TestSystem, stub: Server, owner: TestClient, other: TestClient, technician: TestClient, partnerId: string, tenant: string;
interface Answer { status: number; body: string }
let answer: (question: Record<string, string>) => Answer | Promise<Answer>, asked: Record<string, string>[] = [];
const F = "/api/v1/finance/partners", VAT = "ATU12345675";
const reply = (status: string, more: object = {}, http = 200) => ({ status: http, body: JSON.stringify({ id: "vorgang-1", anfrageZeitpunkt: "2026-12-26T10:00:00Z", status, ...more }) });
const match = (name: string, city = "A") => ({ ergFirmenname: name, ergOrt: city, ergPlz: "A", ergStrasse: "A" });
const check = (client = owner, id = partnerId) => client.call("POST", `${F}/${id}/vat-check`);
const finance = async () => (await owner.get(`${F}/${partnerId}`)).body;

beforeAll(async () => {
  stub = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => { text += d; });
    req.on("end", () => { const question = JSON.parse(text) as Record<string, string>; asked.push(question); void Promise.resolve(answer(question)).then((a) => res.writeHead(a.status, { "content-type": "application/json" }).end(a.body)); });
  });
  await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
  const host = `127.0.0.1:${(stub.address() as AddressInfo).port}`;
  sys = await startTestSystem({ config: { evatrUrl: `http://${host}/app/v1/abfrage`, outboundPrivateHosts: new Set([host]) } });
  [owner, other, technician] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  const p = (await sys.owner.query("SELECT id, tenant_id FROM business_partner WHERE name = 'Alpen Distribution GmbH'")).rows[0];
  partnerId = p.id; tenant = p.tenant_id;
  await sys.owner.query("UPDATE business_partner SET vat_id = $2 WHERE id = $1", [partnerId, VAT]);
  await sys.owner.query("UPDATE tenant SET vat_id = 'DE136695976' WHERE id = $1", [tenant]);
  if (!(await sys.owner.query("SELECT 1 FROM site WHERE partner_id = $1", [partnerId])).rowCount) await sys.owner.query("INSERT INTO site (tenant_id, partner_id, name, street, postal_code, city, country, is_billing) VALUES ($1,$2,'Sitz','Hauptstraße 1','5020','Salzburg','AT',true)", [tenant, partnerId]);
}, 60_000);
afterAll(async () => { await sys?.stop(); await new Promise((done) => stub.close(done)); });
beforeEach(() => { asked = []; });

test("Gültig und übereinstimmend: erst einfach, dann mit Name und Anschrift gefragt; Nachweis steht am Partner", async () => {
  answer = (q) => (q.firmenname ? reply("evatr-0000", match("A")) : reply("evatr-0000"));
  const r = await check();
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body).toMatchObject({ result: "valid", applied: "confirmed", statusCode: "evatr-0000", requestId: "vorgang-1", nameMatch: "A", vatId: VAT });
  expect(asked).toHaveLength(2);
  expect(asked[0]).toEqual({ anfragendeUstid: "DE136695976", angefragteUstid: VAT });
  expect(asked[1]).toMatchObject({ firmenname: "Alpen Distribution GmbH", ort: expect.stringMatching(/.+/) });
  const f = await finance();
  expect(f).toMatchObject({ vatStatus: "confirmed", vatCurrent: true, vatNote: "Bundeszentralamt für Steuern, evatr-0000, Vorgang vorgang-1" });
  expect(f.vatChecks[0]).toMatchObject({ result: "valid", createdBy: "Kim Petersen" });
});

test("Ausfall, Fehlerseite und Ablehnung ändern nichts am Stand, stehen aber im Verlauf", async () => {
  const before = (await finance()).vatChecks.length;
  for (const [make, result] of [[() => ({ status: 503, body: "<html>Wartung</html>" }), "unavailable"], [() => reply("evatr-0011", {}, 503), "unavailable"], [() => reply("evatr-9999"), "unavailable"], [() => ({ status: 200, body: "null" }), "unavailable"], [() => reply("evatr-2005", {}, 404), "refused"]] as const) {
    answer = make;
    expect((await check()).body).toMatchObject({ result, applied: null });
  }
  // Zweiter Schritt fällt aus: gültig allein genügt nicht
  answer = (q) => (q.firmenname ? { status: 502, body: "" } : reply("evatr-0000"));
  expect((await check()).body).toMatchObject({ result: "unavailable", applied: null });
  const f = await finance();
  expect([f.vatStatus, f.vatChecks.length]).toEqual(["confirmed", before + 6]);
});

test("Abweichender Name bestätigt nicht; nicht mitgeteilter Name schon; ungültig wird übernommen", async () => {
  answer = (q) => (q.firmenname ? reply("evatr-0000", match("B")) : reply("evatr-0000"));
  expect((await check()).body).toMatchObject({ result: "differs", applied: null, nameMatch: "B" });
  answer = () => reply("evatr-2006", { gueltigAb: "2001-01-01", gueltigBis: "2020-12-31" });
  expect((await check()).body).toMatchObject({ result: "invalid", applied: "invalid", validTo: "2020-12-31" });
  expect((await finance()).vatStatus).toBe("invalid");
  answer = (q) => (q.firmenname ? reply("evatr-0000", match("D", "D")) : reply("evatr-0000"));
  expect((await check()).body).toMatchObject({ result: "valid", applied: "confirmed", nameMatch: "D" });
});

test("Wechselt die Nummer während der Abfrage, gilt das Ergebnis nicht für die neue", async () => {
  await sys.owner.query("UPDATE partner_finance SET vat_status = 'unchecked', vat_checked_on = NULL WHERE partner_id = $1", [partnerId]);
  const changed = "ATU99999999";
  answer = async (q) => { if (q.firmenname) await sys.owner.query("UPDATE business_partner SET vat_id = $2 WHERE id = $1", [partnerId, changed]); return reply("evatr-0000", q.firmenname ? match("A") : {}); };
  const r = await check();
  expect(r.body.result).toBe("valid");
  const f = await finance();
  expect([f.vatId, f.vatCurrent]).toEqual([changed, false]);
  await sys.owner.query("UPDATE business_partner SET vat_id = $2 WHERE id = $1", [partnerId, VAT]);
});

test("Ohne passende Nummern wird nicht gefragt; Rechte, Mandanten, Unveränderlichkeit", async () => {
  const code = async (vat: string | null, own = "DE136695976") => {
    await sys.owner.query("UPDATE business_partner SET vat_id = $2 WHERE id = $1", [partnerId, vat]); await sys.owner.query("UPDATE tenant SET vat_id = $2 WHERE id = $1", [tenant, own]);
    return (await check()).body.error.code;
  };
  expect([await code(null), await code("DE136695976"), await code(VAT, "")]).toEqual(["VAT_CHECK_NO_ID", "VAT_CHECK_GERMAN", "VAT_CHECK_OWN_ID"]);
  expect(asked).toEqual([]);
  expect([(await check(technician)).status, (await check(other)).status]).toEqual([403, 404]);
  await expect(sys.owner.query("UPDATE vat_check SET result = 'valid'")).rejects.toThrow(/append-only/);
});
