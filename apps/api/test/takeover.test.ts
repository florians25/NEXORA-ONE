import { addDays, addMonths, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let owner: TestClient, accounting: TestClient, technician: TestClient, other: TestClient, customer: TestClient, tenant: string;
const today = localDay(Date.now(), "Europe/Berlin"), F = "/api/v1/finance", U = "/api/v1/imports", year = `${today.slice(0, 4)}-01-01`;
const old = (days: number) => addDays(year, -days), german = (day: string) => day.split("-").reverse().join(".");
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const code = (r: { body: { error: { code: string; details?: { code: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;
async function send(kind: string, content: string, real = false, client = owner, more = "") {
  const r = await client.raw("POST", `${U}/${kind}?dryRun=${!real}&fileName=alt.csv${more}`, { payload: content, headers: { "content-type": content.startsWith("[") ? "application/json" : "text/csv" } });
  return { status: r.statusCode, body: r.json() };
}
type Row = { line: number; status: string; messages: { column: string; message: string }[] };
const problems = (body: { rows: Row[] }) => body.rows.flatMap((r) => r.messages.map((m) => [r.line, m.column, m.message]));
const state = () => one(`SELECT (SELECT count(*) FROM open_item)::int AS items, (SELECT count(*) FROM contract)::int AS contracts, (SELECT count(*) FROM stock_movement)::int AS moves, (SELECT sum(next_value) FROM number_range)::text AS numbers, (SELECT count(*) FROM import_run)::int AS runs, (SELECT count(*) FROM audit_event)::int AS audit`);
const lastRun = async (client = owner) => (await client.get(U)).body.value[0] as { id: string; kind: string; withdrawnAt: string | null; created: number };
const withdraw = (id: string, client = owner) => client.call("POST", `${U}/${id}/withdraw`, { reason: "Falsche Datei" });

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, accounting, technician, other, customer] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM business_partner WHERE name = 'Serverwerk Hosting GmbH'")).tenant_id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

describe("Offene Posten", () => {
  const HEAD = "Art;Partner;Belegnummer;Belegdatum;Fällig am;Offener Betrag;Rechnungsbetrag;Steuersatz;Skonto bis;Skonto %;Mahnstufe;Zuletzt gemahnt am";
  const good = csv(HEAD,
    `Forderung;Bäckerei Lindental GmbH;ALT-1;${german(old(60))};${german(old(46))};1.190,00;2.380,00;19;;;1;${german(old(20))}`,
    `Forderung;10002;ALT-2;${old(30)};${addDays(today, 5)};119,00;;19;${addDays(today, 3)};2;;`,
    `Forderung;Bäckerei Lindental GmbH;ALT-3;${old(30)};${old(30)};50,00-;;19;;;;`,
    `Verbindlichkeit;Serverwerk Hosting GmbH;L-77;${old(20)};${old(6)};238,00;;19;;;;`);

  test("Probelauf nennt Summen zum Abgleich und ändert nichts", async () => {
    const before = await state(), r = await send("open-items", good);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ dryRun: true, total: 4, created: 4, errors: 0, totals: { receivable: "1259.00", payable: "238.00" }, unknownColumns: [] });
    expect(await state()).toEqual(before);
  });

  test("Fehler je Zeile mit Spalte; ein Fehler verwirft alles", async () => {
    const before = await state(), bad = csv(`${HEAD};Fax`,
      `Forderung;Gibt es nicht;A;${old(9)};${old(8)};1,00;;;;;;;`, `;Alpen Distribution GmbH;B;${old(9)};${old(8)};1,00;;;;;;;`, `Forderung;Serverwerk Hosting GmbH;C;${old(9)};${old(8)};1,00;;;;;;;`,
      `Forderung;10001;D;${addDays(today, 1)};${old(8)};0;;;;;;;`, `Forderung;10001;E;${old(9)};${old(8)};100,00;50,00;;;3;;;`, `Forderung;10001;F;31.02.2026;${old(8)};1.234;;;;;9;;`, `Forderung;10001;G;${old(9)};${old(8)};1,00;;;;;;;1`);
    const r = await send("open-items", bad);
    expect(r.body).toMatchObject({ errors: 6, created: 1, unknownColumns: ["Fax"] });
    const found = problems(r.body).map(([line, column]) => `${line} ${column}`);
    expect(found).toEqual(["2 Partner", "3 Art", "4 Partner", "5 Belegdatum", "5 Fällig am", "5 Offener Betrag", "6 Rechnungsbetrag", "6 Skonto bis", "7 Belegdatum", "7 Offener Betrag", "7 Mahnstufe"]);
    const real = await send("open-items", bad, true);
    expect([real.status, code(real), real.body.report.created]).toEqual([422, "IMPORT_HAS_ERRORS", 0]);
    expect(await state()).toEqual(before);
    expect(code(await send("open-items", "[1]"))).toBe("IMPORT_JSON");
    expect(code(await send("open-items", csv("Foo;Bar", "1;2")))).toBe("IMPORT_NO_COLUMNS");
  });

  test("Import: Posten ohne Rechnung und Umsatz, Herkunft je Zeile, dieselbe Datei nur einmal, Rücknahme und neuer Versuch", async () => {
    const invoices = (await one("SELECT count(*)::int AS n FROM invoice")).n;
    expect(await send("open-items", good, true, accounting)).toMatchObject({ status: 200, body: { created: 4 } });
    expect(code(await send("open-items", good, true))).toBe("IMPORT_ALREADY_DONE");
    // Auch eine andere Datei übernimmt denselben Beleg nicht doppelt
    expect(problems((await send("open-items", `${good}\r\n;;;`)).body).map((x) => x[1])).toEqual(["Belegnummer", "Belegnummer", "Belegnummer", "Belegnummer"]);
    expect((await one("SELECT count(*)::int AS n FROM invoice")).n).toBe(invoices);
    const items = (await accounting.get(`${F}/open-items?side=receivable`)).body.value as { number: string }[];
    expect(items.find((x) => x.number === "ALT-1")).toMatchObject({ amount: "1190.00", open: "1190.00", dunningLevel: 1, imported: true, invoiceId: null });
    expect(items.find((x) => x.number === "ALT-3")).toMatchObject({ open: "-50.00" });
    const run = await lastRun(accounting);
    expect(run).toMatchObject({ kind: "open_items", created: 4, withdrawnAt: null });
    expect((await accounting.get(`${U}/${run.id}`)).body.rows[0]).toMatchObject({ line: 2, label: "ALT-1", name: "Bäckerei Lindental GmbH", open: "1190.00" });
    // Der Kunde sieht den Posten in seiner Übersicht
    expect(JSON.stringify((await customer.get("/api/v1/portal/open-items")).body)).toContain("ALT-1");
    expect((await customer.get(U)).status).toBe(403);

    expect((await withdraw(run.id, accounting)).status).toBe(204);
    expect(code(await withdraw(run.id, accounting))).toBe("IMPORT_WITHDRAWN");
    for (const settled of [false, true]) expect(JSON.stringify((await accounting.get(`${F}/open-items?settled=${settled}`)).body)).not.toContain("ALT-1");
    expect((await send("open-items", good, true)).status).toBe(200);
  });

  test("Mahnung nennt den Rechnungsbetrag, danach ist keine Rücknahme mehr möglich", async () => {
    const run = await lastRun(), dunning = await accounting.call("POST", `${F}/dunning-runs`, {});
    expect(dunning.status, JSON.stringify(dunning.body)).toBeLessThan(300);
    expect((await one("SELECT count(*)::int AS n FROM dunning_notice_item i JOIN open_item o ON o.id = i.open_item_id WHERE o.number = 'ALT-1'")).n).toBe(1);
    expect(code(await withdraw(run.id))).toBe("IMPORT_IN_USE");
  });

  test("Buchführung: Beginn und Belegtag schließen sich aus; Skonto mindert Steuer nach dem übernommenen Satz", async () => {
    const settings = async () => (await accounting.get(`${F}/settings`)).body.settings as { version: number };
    expect(code(await accounting.call("POST", `${F}/ledger/activate`, { chart: "SKR03", from: addMonths(year, -2) }, etag(await settings())))).toBe("LEDGER_IMPORTED_ITEMS");
    expect((await accounting.call("POST", `${F}/ledger/activate`, { chart: "SKR03", from: year }, etag(await settings()))).status).toBe(204);
    const late = await send("open-items", csv(HEAD, `Forderung;10001;NEU-1;${year};${today};10,00;;19;;;;`));
    expect(problems(late.body)).toEqual([[2, "Belegdatum", "Dieser Beleg liegt im Zeitraum der laufenden Buchführung. Bitte erfassen Sie ihn als Rechnung oder Buchung."]]);

    const item = async (number: string) => (await one("SELECT id, partner_id FROM open_item WHERE number = $1 AND amount <> 0", [number])) as { id: string; partner_id: string };
    const lines = async () => (await sys.owner.query("SELECT a.role, l.debit::text, l.credit::text FROM journal_line l JOIN ledger_account a ON a.id = l.account_id WHERE l.entry_id = (SELECT id FROM journal_entry ORDER BY entry_no DESC LIMIT 1) AND a.role NOT IN ('bank', 'transit') ORDER BY a.role")).rows;
    const pay = async (number: string, amount: string, allocation: object) => { const o = await item(number), r = await accounting.call("POST", `${F}/payments`, { paidOn: today, partnerId: o.partner_id, amount, allocations: [{ openItemId: o.id, ...allocation }] }); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return lines(); };
    expect(await pay("ALT-2", "116.62", { amount: "116.62", discount: "2.38" })).toEqual([{ role: "discount_19", debit: "2.00", credit: "0.00" }, { role: "receivable", debit: "0.00", credit: "119.00" }, { role: "tax_19", debit: "0.38", credit: "0.00" }]);
    expect(await pay("L-77", "-226.10", { amount: "226.10", discount: "11.90", note: "Vereinbart" })).toEqual([{ role: "input_19", debit: "0.00", credit: "1.90" }, { role: "payable", debit: "238.00", credit: "0.00" }, { role: "purchase_discount", debit: "0.00", credit: "10.00" }]);
  });

  test("Istversteuerung verlangt den Satz und macht die Steuer mit der Zahlung fällig", async () => {
    await sys.owner.query("INSERT INTO tax_period (tenant_id, valid_from, scheme, accounting) VALUES ($1,$2,'regular','cash')", [tenant, old(3)]);
    const row = (rate: string) => csv(HEAD, `Forderung;10001;IST-1;${old(2)};${old(1)};595,00;1190,00;${rate};;;;`);
    expect(problems((await send("open-items", row(""))).body).map((x) => x[1])).toEqual(["Steuersatz"]);
    expect((await send("open-items", row("19"), true)).status).toBe(200);
    const o = await one("SELECT id, partner_id, tax_on_payment FROM open_item WHERE number = 'IST-1'");
    expect(o.tax_on_payment).toBe(true);
    expect((await accounting.call("POST", `${F}/payments`, { paidOn: today, partnerId: o.partner_id, amount: "297.50", allocations: [{ openItemId: o.id, amount: "297.50" }] })).status).toBeLessThan(300);
    const { rows } = await sys.owner.query("SELECT a.role, l.debit::text, l.credit::text FROM journal_line l JOIN ledger_account a ON a.id = l.account_id WHERE l.entry_id = (SELECT id FROM journal_entry ORDER BY entry_no DESC LIMIT 1) AND a.role LIKE 'tax%' ORDER BY a.role");
    expect(rows).toEqual([{ role: "tax_19", debit: "0.00", credit: "47.50" }, { role: "tax_pending_19", debit: "47.50", credit: "0.00" }]);
  });
});

describe("Verträge", () => {
  const HEAD = "Vertragsnummer;Kunde;Bezeichnung;Art;Beginn;Ende;Abrechnen ab;Mindestlaufzeit (Monate);Verlängerung (Monate);Kündigungsfrist (Monate);Position;Artikelnummer;Menge;Einheit;Einzelpreis;Rabatt %;Steuerklasse;Intervall (Monate);Zahlweise;Angebrochene Perioden";
  const billing = addMonths(`${today.slice(0, 7)}-01`, 1);
  const good = csv(HEAD,
    `V-1;Bäckerei Lindental GmbH;Serverbetreuung;Managed Services;01.03.2024;;${german(billing)};12;12;3;Betreuung je Server;;2;Stück;89,00;;Regelsatz;1;im Voraus;taggenau`,
    `V-1;Bäckerei Lindental GmbH;;;;;;;;;Datensicherung;;1,5;Stück;20,00;10;;3;nachträglich;frei`,
    `V-2;Kanzlei Voss & Partner;Support;Support;${old(400)};;${billing};;;;Pauschale;;1;;150,00;;;1;im Voraus;voll`);

  test("Probelauf und Import als Entwurf: eine Zeile je Position, alte Nummer bleibt auffindbar, Rücknahme verwirft Entwürfe", async () => {
    const before = await state(), dry = await send("contracts", good);
    expect(problems(dry.body)).toEqual([]);
    expect(dry.body).toMatchObject({ total: 3, created: 3, totals: { contracts: 2, monthly: "337.00" } });
    expect(await state()).toEqual(before);
    expect((await send("contracts", good, true)).status).toBe(200);
    const list = (await owner.get("/odata/v4/Contracts?$search=V-1")).body.value;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ PreviousNumber: "V-1", Status: "draft", StartDate: "2024-03-01", BillingFrom: billing, MinTermMonths: 12, NoticeCount: 3 });
    expect(problems((await send("contracts", `${good}\r\n;;;`)).body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Vertragsnummer", "4 Vertragsnummer"]);
    const run = await lastRun();
    expect(run.kind).toBe("contracts");
    expect((await withdraw(run.id)).status).toBe(204);
    expect((await owner.get(`/odata/v4/Contracts(${list[0].ID})`)).body.Status).toBe("cancelled");
  });

  test("Aktiviert übernommen rechnet der Vertrag erst ab dem genannten Tag, nichts wird nachberechnet", async () => {
    const r = await send("contracts", good, true, owner, "&activate=true");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const k = await one("SELECT id, status FROM contract WHERE previous_number = 'V-1' AND status <> 'cancelled'");
    expect(k.status).toBe("active");
    expect((await owner.get(`/api/v1/contracts/${k.id}/preview?asOf=${today}`)).body.value ?? []).toEqual([]);
    expect(JSON.stringify((await owner.get(`/api/v1/contracts/${k.id}/preview?asOf=${billing}`)).body)).toContain("178.00");
    expect(code(await withdraw((await lastRun()).id))).toBe("IMPORT_IN_USE");
  });

  test("Fehler: abweichende Kopfangaben, fehlende Pflichtangaben, unbekannter Artikel, Abrechnung vor Beginn", async () => {
    const r = await send("contracts", csv(HEAD,
      `V-8;10001;Eins;Support;2024-01-01;;${billing};;;;A;;1;;10,00;;;1;im Voraus;voll`, `V-8;10001;Zwei;;;;;;;;B;ART-FEHLT;1;;10,00;;;;im Voraus;`, `V-9;10001;Drei;Support;2024-01-01;;2023-01-01;;;;A;;1;;10,00;;;1;im Voraus;voll`, `V-10;10001;Vier;Unfug;2024-01-01;;;;;;A;;1;;10,00;;;1;im Voraus;voll`));
    expect(problems(r.body).map(([line, column]) => `${line} ${column}`)).toEqual(["3 Bezeichnung", "3 Artikelnummer", "3 Angebrochene Perioden", "3 Intervall (Monate)", "4 Abrechnen ab", "5 Art", "5 Abrechnen ab"]);
    const items = await send("contracts", csv(HEAD, `V-8;10001;Eins;Support;2024-01-01;;${billing};;;;B;ART-FEHLT;1;;10,00;;;;im Voraus;`));
    expect(problems(items.body).map((x) => x[1])).toEqual(["Artikelnummer", "Angebrochene Perioden", "Intervall (Monate)"]);
  });

  test("Privatkunde mit langer Laufzeit bleibt Entwurf und sagt warum", async () => {
    const r = await send("contracts", csv(HEAD, `V-P;Tarek Yilmaz;Privat;Support;2024-01-01;;${billing};36;12;3;A;;1;;10,00;;;1;im Voraus;voll`), true, owner, "&activate=true");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rows[0].hints[0]).toMatch(/bleibt Entwurf/);
    expect((await one("SELECT status FROM contract WHERE previous_number = 'V-P'")).status).toBe("draft");
  });
});

describe("Bestände", () => {
  const HEAD = "Artikelnummer;Lagerort;Menge;Wert je Stück;Seriennummern;Charge;Haltbar bis";
  let cable: string, serial: string, batch: string;
  beforeAll(async () => {
    const number = async (tracking: string) => (await one("SELECT p.number FROM product p WHERE p.tenant_id = $1 AND p.stocked AND p.tracking = $2 AND p.active ORDER BY p.number LIMIT 1", [tenant, tracking])).number as string;
    [cable, serial, batch] = await Promise.all(["none", "serial", "batch"].map(number)) as [string, string, string];
  });
  test("Anfangsbestand mit Seriennummern und Charge; doppelt zählen geht nicht; Rücknahme bucht gegen", async () => {
    const good = csv(HEAD, `${cable};QS;12,5;2,50;;;`, `${serial};Quarantäne;;800;ALT-S1, ALT-S2;;`, `${batch};QS;3;;;CH-ALT;31.12.2030`);
    const quantity = async () => (await one("SELECT coalesce(sum(quantity), 0)::float8 AS n FROM stock_balance b JOIN stock_location l ON l.id = b.location_id WHERE l.code = 'QS' AND l.tenant_id = $1", [tenant])).n as number, demo = await quantity();
    const before = await state(), dry = await send("stock", good);
    expect(problems(dry.body)).toEqual([]);
    expect(dry.body).toMatchObject({ created: 3, totals: { pieces: "17.5", value: "1640.55" } });
    expect(dry.body.rows[2].hints[0]).toMatch(/null Euro/);
    expect(await state()).toEqual(before);
    expect((await send("stock", good, true)).status).toBe(200);
    expect(await quantity()).toBe(demo + 17.5);
    expect(problems((await send("stock", `${good}\r\n;;;`)).body).map((x) => x[1])).toEqual(["Menge", "Menge", "Menge"]);
    const run = await lastRun();
    expect((await owner.get(`${U}/${run.id}`)).body.rows[0]).toMatchObject({ line: 2, label: cable, created: expect.stringMatching(/\d/) });
    expect((await withdraw(run.id)).status).toBe(204);
    expect(await quantity()).toBe(demo);
  });
  test("Fehler je Zeile", async () => {
    const r = await send("stock", csv(HEAD, `X;QS;1;;;;`, `${cable};Nirgends;1;;;;`, `${cable};QS;0;;;;`, `${serial};QS;2;;NUR-EINE;;`, `${batch};QS;1;;;;`, `${cable};TR;1;1;;;`, `${cable};TR;1;1;;;`));
    expect(problems(r.body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Artikelnummer", "3 Lagerort", "4 Menge", "5 Seriennummern", "6 Charge", "8 Artikelnummer"]);
  });
  test("JSON-Datei wirkt wie CSV", async () => {
    const r = await send("stock", JSON.stringify([{ Artikelnummer: cable, Lagerort: "QS", Menge: 1.125, "Wert je Stück": 2 }]));
    expect(r.body).toMatchObject({ created: 1, encoding: "json", totals: { pieces: "1.125", value: "2.25" } });
  });
});

/** Ein Ablauf je Ereignis hört zu; die Übernahme darf keinen wecken. */
const listen = async () => {
  for (const event of ["ticket.created", "ticket.status", "quote.created", "quote.status"]) {
    const { id } = await one("INSERT INTO workflow (tenant_id, name, trigger_kind, trigger_event, draft) VALUES ($1, $2, 'event', $2, '{}') RETURNING id", [tenant, event]);
    await sys.owner.query("INSERT INTO workflow_version (tenant_id, workflow_id, number, definition, published_by) SELECT $1, $2, 1, '{}', id FROM app_user WHERE email = 'inhaber@nordlicht.example'", [tenant, id]);
    await sys.owner.query("UPDATE workflow SET current_version = 1, active = true WHERE id = $1", [id]);
  }
};
const noise = () => one(`SELECT (SELECT count(*) FROM job)::int AS jobs, (SELECT count(*) FROM notification)::int AS notes, (SELECT count(*) FROM mail_outbound)::int AS mails, (SELECT count(*) FROM sla_clock)::int AS sla, (SELECT count(*) FROM ola_clock)::int AS ola,
  (SELECT count(*) FROM stock_movement)::int AS moves, (SELECT count(*) FROM stock_reservation)::int AS held, (SELECT count(*) FROM invoice)::int AS invoices, (SELECT count(*) FROM billable_item)::int AS billable, (SELECT count(*) FROM journal_entry)::int AS postings`);

describe("Angebote und Aufträge", () => {
  const QUOTE = "Angebotsnummer;Kunde;Titel;Angebotsdatum;Gültig bis;Kundenreferenz;Position;Artikelnummer;Menge;Einheit;Einzelpreis netto;Rabatt %;Steuersatz;Nettosumme offen";
  const ORDER = "Auftragsnummer;Kunde;Titel;Auftragsdatum;Liefertermin;Kundenreferenz;Position;Artikelnummer;Offene Menge;Einheit;Einzelpreis netto;Rabatt %;Steuersatz;Nettosumme offen";
  let cable: string;
  beforeAll(async () => {
    cable = (await one("SELECT number FROM product WHERE tenant_id = $1 AND stocked AND tracking = 'none' AND active ORDER BY number LIMIT 1", [tenant])).number;
    await listen();
  });
  const quotes = () => csv(QUOTE, `AN-ALT-1;Bäckerei Lindental GmbH;Neue Kasse;${german(old(40))};${german(old(10))};B-77;Kassensystem;;2;Stück;1.249,9950;10;19;2.369,99`, `AN-ALT-1;Bäckerei Lindental GmbH;;;;;Fachbuch;;1;;120;;7;`, `AN-ALT-2;10002;;${old(5)};${addDays(today, 20)};;Beratung;;1,5;Std;100;;19;150,00`);
  const orders = () => csv(ORDER, `AB-ALT-1;10001;Verkabelung;${old(30)};${addDays(today, 14)};;;${cable};40;;2,3456;;19;853,82`, `AB-ALT-1;10001;;;;;Montage;;8;Std;95;;19;`);

  test("Angebot als Entwurf, Auftrag offen mit Restmenge; niemand wird benachrichtigt, nichts wird gebucht", async () => {
    const before = await state(), quiet = await noise(), dry = await send("quotes", quotes());
    expect(problems(dry.body)).toEqual([]);
    expect(dry.body).toMatchObject({ total: 3, created: 3, totals: { quotes: 2, net: "2519.99" } });
    expect(dry.body.rows[0].hints[0]).toMatch(/Gültigkeit ist abgelaufen/);
    expect([await state(), await noise()]).toEqual([before, quiet]);
    expect((await send("quotes", quotes(), true)).status).toBe(200);
    const real = await send("sales-orders", orders(), true);
    expect(real.status, JSON.stringify(real.body)).toBe(200);
    expect(real.body.totals).toEqual({ orders: 1, net: "853.82" });
    expect(await noise()).toEqual(quiet);
    const list = (await owner.get("/odata/v4/SalesDocuments?$search=ALT-1")).body.value;
    expect(list.map((x: { Kind: string; Status: string; PreviousNumber: string; SentAt: string | null }) => [x.Kind, x.Status, x.PreviousNumber, x.SentAt]).sort()).toEqual([["order", "open", "AB-ALT-1", null], ["quote", "draft", "AN-ALT-1", null]]);
    const id = (kind: string) => list.find((x: { Kind: string }) => x.Kind === kind).ID;
    const quote = (await owner.get(`/api/v1/sales/documents/${id("quote")}`)).body, order = (await owner.get(`/api/v1/sales/documents/${id("order")}`)).body;
    expect(quote).toMatchObject({ previousNumber: "AN-ALT-1", customerReference: "B-77", documentDate: old(40), netTotal: "2369.99", items: [{ name: "Kassensystem", quantity: "2.000", unitPrice: "1249.9950", discountPercent: "10.00", taxClass: "standard" }, { name: "Fachbuch", taxClass: "reduced" }] });
    expect(order).toMatchObject({ previousNumber: "AB-ALT-1", deliveryDate: addDays(today, 14), items: [{ productNumber: cable, stocked: true, quantity: "40.000", delivered: "0", unitPrice: "2.3456" }, { name: "Montage", openSchedule: "8.000" }] });
    // Die globale Suche findet die alte Nummer
    expect(JSON.stringify((await owner.get("/api/v1/search?q=AB-ALT-1")).body)).toContain(order.number);
    expect(JSON.stringify((await customer.get("/api/v1/portal/quotes")).body)).not.toContain(quote.number);
  });

  test("Keine doppelte Übernahme; Fehler je Zeile", async () => {
    expect(problems((await send("quotes", `${quotes()}\r\n;;;`)).body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Angebotsnummer", "4 Angebotsnummer"]);
    expect(problems((await send("sales-orders", `${orders()}\r\n;;;`)).body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Auftragsnummer"]);
    const r = await send("sales-orders", csv(ORDER,
      `X-1;10001;A;${old(9)};;;Eins;;0;;1;;19;`, `X-1;10001;B;;;;Zwei;FEHLT;1;;1;;19;`, `X-2;10001;;${addDays(today, 2)};;;Drei;;1;;;;16;`, `X-3;Serverwerk Hosting GmbH;;${old(9)};;;Vier;;1;;1;;19;`, `X-4;10001;;${old(9)};;;Fünf;;2;;10;;19;21,00`, `X-5;10001;;${old(9)};;;;;1;;1;101;19;`, `X-6;10001;;${old(9)};;;Sechs;;1;;1;101;19;`));
    expect(problems(r.body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Offene Menge", "3 Titel", "3 Artikelnummer", "4 Einzelpreis netto", "4 Steuersatz", "4 Auftragsdatum", "5 Kunde", "6 Nettosumme offen", "7 Position", "8 Rabatt %"]);
    // „Menge“ allein genügt beim Auftrag nicht
    expect((await send("sales-orders", csv(ORDER.replace("Offene Menge", "Menge"), `X-1;10001;A;${old(9)};;;Eins;;5;;1;;19;`))).body).toMatchObject({ unknownColumns: ["Menge"], errors: 1 });
  });

  test("Rücknahme, solange nichts darauf aufbaut; danach geht dieselbe Datei wieder", async () => {
    const runs = (await owner.get(U)).body.value as { id: string; kind: string }[], run = (kind: string) => runs.find((x) => x.kind === kind)!.id, quiet = await noise();
    const rows = (await owner.get(`${U}/${run("quotes")}`)).body.rows;
    expect(rows).toMatchObject([{ line: 2, label: "AN-ALT-1", salesKind: "quote" }, { line: 3 }, { line: 4, label: "AN-ALT-2" }]);
    expect((await withdraw(run("quotes"))).status).toBe(204);
    const gone = (await owner.get(`/api/v1/sales/documents/${rows[0].salesDocumentId}`)).body;
    expect([gone.status, gone.statusNote]).toEqual(["superseded", "Übernahme zurückgenommen: Falsche Datei"]);
    expect(await noise()).toEqual(quiet);
    expect((await send("quotes", quotes(), true)).status).toBe(200);
    const again = (await owner.get(`${U}/${(await lastRun()).id}`)).body.rows, draft = (await owner.get(`/api/v1/sales/documents/${again[2].salesDocumentId}`)).body;
    // Löschen lässt die Herkunft stehen
    expect((await owner.call("DELETE", `/api/v1/sales/documents/${draft.id}`, undefined, etag(draft))).status).toBe(204);
    expect((await owner.get(`/api/v1/sales/documents/${draft.id}`)).body.status).toBe("superseded");
    // Ein gesendetes Angebot hält den Lauf fest
    const first = (await owner.get(`/api/v1/sales/documents/${again[0].salesDocumentId}`)).body;
    await owner.call("PATCH", `/odata/v4/SalesDocuments(${first.id})`, { ValidUntil: addDays(today, 30) }, etag(first));
    const ready = (await owner.get(`/api/v1/sales/documents/${first.id}`)).body, sent = await owner.call("POST", `/api/v1/sales/documents/${first.id}/send`, {}, etag(ready));
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    expect(code(await withdraw((await lastRun()).id))).toBe("IMPORT_IN_USE");
    // Aus dem Auftrag ist ein Projekt entstanden: erst danach blockiert er
    const order = (await owner.get(`${U}/${run("sales_orders")}`)).body.rows[0].salesDocumentId;
    await sys.owner.query("INSERT INTO document_flow (tenant_id, from_type, from_id, to_type, to_id) VALUES ($1, 'order', $2, 'invoice', gen_random_uuid())", [tenant, order]);
    expect(code(await withdraw(run("sales_orders")))).toBe("IMPORT_IN_USE");
    await sys.owner.query("DELETE FROM document_flow WHERE from_id = $1", [order]);
    expect((await withdraw(run("sales_orders"))).status).toBe(204);
    expect((await owner.get(`/api/v1/sales/documents/${order}`)).body.status).toBe("cancelled");
  });
});

describe("Tickets", () => {
  const HEAD = "Ticketnummer;Kunde;Titel;Beschreibung;Art;Priorität;Status;Erstellt am;Zuständig;Bisheriger Verlauf";
  const good = () => csv(HEAD, `T-1;Bäckerei Lindental GmbH;Drucker druckt nicht;Fehler 5B00;Störung;Hoch;In Bearbeitung;${german(old(50))};technik@nordlicht.example;"Teil bestellt\nKunde informiert"`, `T-2;10001;Neues Konto;;Anfrage;;Wartet auf Kunde;${old(3)};;`);

  test("Priorität, Zustand, Datum und Verlauf bleiben; keine Fristen, E-Mails, Abläufe; Suche über die alte Nummer", async () => {
    const quiet = await noise(), dry = await send("tickets", good());
    expect(problems(dry.body)).toEqual([]);
    expect(dry.body).toMatchObject({ created: 2, totals: { tickets: 2, urgent: 1 } });
    expect((await send("tickets", good(), true)).status).toBe(200);
    expect(await noise()).toEqual(quiet);
    const [t] = (await technician.get("/odata/v4/Tickets?$search=T-1&$filter=PreviousNumber eq 'T-1'")).body.value;
    expect(t).toMatchObject({ Type: "incident", Priority: 2, Status: "in_progress", Description: "Fehler 5B00", AssigneeID: expect.any(String), DueAt: null, Unanswered: false });
    expect(t.CreatedAt.slice(0, 10)).toBe(old(50));
    const notes = (await technician.get(`/odata/v4/TicketMessages?$filter=TicketID eq ${t.ID}`)).body.value;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ Visibility: "internal", Body: expect.stringMatching(/Ticket T-1 [\s\S]*Teil bestellt\nKunde informiert/) });
    // Der Kunde sieht sein Ticket, aber nicht den Verlauf
    expect((await customer.get(`/odata/v4/TicketMessages?$filter=TicketID eq ${t.ID}`)).body.value).toEqual([]);
    await sys.worker.drain();
    expect((await noise()).mails).toBe(quiet.mails);
    expect(problems((await send("tickets", `${good()}\r\n;;;`)).body).map((x) => x[1])).toEqual(["Ticketnummer", "Ticketnummer"]);
  });

  test("Fehler je Zeile; Rücknahme nur, solange niemand am Ticket gearbeitet hat", async () => {
    const bad = await send("tickets", csv(HEAD, `;10001;;;Unfug;5;Geschlossen;${addDays(today, 1)};Niemand;`));
    expect(problems(bad.body).map((x) => x[1])).toEqual(["Ticketnummer", "Titel", "Art", "Priorität", "Status", "Zuständig", "Erstellt am"]);
    const run = await lastRun(), rows = (await owner.get(`${U}/${run.id}`)).body.rows as { ticketId: string }[], quiet = await noise();
    await technician.call("POST", "/odata/v4/TicketMessages", { TicketID: rows[1]!.ticketId, Visibility: "internal", Body: "Rückruf vereinbart" });
    expect(code(await withdraw(run.id))).toBe("IMPORT_IN_USE");
    expect((await send("tickets", good().replaceAll("T-", "U-"), true)).status).toBe(200);
    const second = await lastRun();
    await sys.worker.drain();
    const before = await noise();
    expect((await withdraw(second.id)).status).toBe(204);
    expect((await one("SELECT array_agg(DISTINCT status) AS s FROM task WHERE import_id = $1", [second.id])).s).toEqual(["cancelled"]);
    expect(await noise()).toEqual(before);
    expect(before.mails).toBe(quiet.mails);
    expect((await send("tickets", good().replaceAll("T-", "U-"), true)).status).toBe(200);
    // Danach ist es ein gewöhnliches Ticket: Eine Änderung meldet sich wieder
    const { ticketId } = (await owner.get(`${U}/${(await lastRun()).id}`)).body.rows[0], jobs = (await noise()).jobs;
    expect((await technician.call("POST", "/odata/v4/TicketMessages", { TicketID: ticketId, Body: "Wir kommen morgen." })).status).toBe(201);
    expect((await noise()).jobs).toBeGreaterThan(jobs);
  });
});

describe("Vertragsguthaben", () => {
  const HEAD = "Vertragsnummer;Kunde;Konto;Guthaben netto;Guthaben Stunden;Stand am;Hinweis";
  const good = () => csv(HEAD, `V-1;10001;Stundenpaket;;12:30;${old(1)};laut Liste`, `V-1;10001;Prepaid;1.500,00;;${old(1)};`);
  const balance = async (name: string) => (await one("SELECT coalesce(sum(e.amount), 0)::text AS n FROM contract_account a LEFT JOIN contract_entry e ON e.account_id = a.id WHERE a.name = $1 AND a.active AND a.tenant_id = $2", [name, tenant])).n;

  test("Anfangsbestand ohne Zahlung, Rechnung und Steuer; doppelt geht nicht; Storno als eigene Buchung", async () => {
    const quiet = await noise(), payments = (await one("SELECT count(*)::int AS n FROM payment")).n, dry = await send("contract-balances", good());
    expect(problems(dry.body)).toEqual([]);
    expect(dry.body).toMatchObject({ created: 2, totals: { credit: "1500.00", hours: "12:30" } });
    expect(dry.body.rows[0].hints[0]).toMatch(/wird angelegt/);
    // Ein fehlendes Konto legt nur an, wer Verträge bearbeiten darf
    expect((await send("contract-balances", good(), false, accounting)).body).toMatchObject({ errors: 2 });
    expect((await send("contract-balances", good(), true)).status).toBe(200);
    expect([await noise(), (await one("SELECT count(*)::int AS n FROM payment")).n]).toEqual([quiet, payments]);
    expect([await balance("Stundenpaket"), await balance("Prepaid")]).toEqual(["750.00", "1500.00"]);
    const entry = (await owner.get("/odata/v4/ContractEntries?$filter=Rule eq 'import_opening'&$orderby=Sequence")).body.value[0];
    expect(entry).toMatchObject({ Type: "opening", BookedOn: old(1), DocumentLabel: "alt.csv, Zeile 2", Note: "laut Liste" });
    expect(problems((await send("contract-balances", `${good()}\r\n;;;`)).body).map((x) => x[1])).toEqual(["Vertragsnummer", "Vertragsnummer"]);
    const run = await lastRun(accounting);
    expect((await accounting.get(`${U}/${run.id}`)).body.rows[0]).toMatchObject({ label: "V-1", contractId: expect.any(String) });
    expect((await withdraw(run.id, accounting)).status).toBe(204);
    expect((await one("SELECT count(*)::int AS n FROM contract_entry WHERE key LIKE 'import/%'")).n).toBe(2);
    expect((await one("SELECT count(*)::int AS n FROM contract_account WHERE name IN ('Stundenpaket', 'Prepaid') AND active")).n).toBe(0);
  });

  test("Verbrauchtes Guthaben hält die Übernahme fest; Fehler je Zeile", async () => {
    expect((await send("contract-balances", good().replace("Prepaid", "Prepaid neu").replace("Stundenpaket", "Paket neu"), true)).status).toBe(200);
    const account = await one("SELECT a.*, (now() AT TIME ZONE 'Europe/Berlin')::date::text AS day FROM contract_account a WHERE name = 'Prepaid neu'");
    await sys.owner.query("INSERT INTO contract_entry (tenant_id, partner_id, contract_id, account_id, type, amount, key, rule, booked_on) VALUES ($1,$2,$3,$4,'consumption',-10,'test/1','hourly_price',$5)", [tenant, account.partner_id, account.contract_id, account.id, account.day]);
    expect(code(await withdraw((await lastRun()).id))).toBe("IMPORT_IN_USE");
    expect(await balance("Prepaid neu")).toBe("1490.00");
    const r = await send("contract-balances", csv(HEAD, `V-1;10001;;5;;${old(1)};`, `V-1;10001;Prepaid neu;;3;${old(1)};`, `V-0;10001;X;5;;${old(1)};`, `V-1;10001;X;5;1;${old(1)};`, `V-1;10001;X;0;;${old(1)};`, `V-1;10001;X;;;${addDays(today, 1)};`));
    expect(problems(r.body).map(([line, column]) => `${line} ${column}`)).toEqual(["2 Vertragsnummer", "3 Guthaben Stunden", "4 Vertragsnummer", "5 Guthaben netto", "6 Guthaben netto", "7 Stand am", "7 Guthaben netto"].sort((a, b) => (a === "7 Stand am" ? 1 : b === "7 Stand am" ? -1 : 0)));
  });
});

test("Rechte, Mandanten, Vorlagen und Unveränderlichkeit", async () => {
  for (const kind of ["open-items", "contracts", "quotes", "sales-orders", "contract-balances"]) expect([kind, (await send(kind, "a", false, technician)).status, (await technician.get(`${U}/${kind}/template`)).status]).toEqual([kind, 403, 403]);
  expect((await send("open-items", "a", false, customer)).status).toBe(403);
  const { id } = await lastRun();
  expect((await other.get(`${U}/${id}`)).status).toBe(404);
  expect((await withdraw(id, other)).status).toBe(404);
  expect(((await technician.get(U)).body.value ?? []).filter((x: { kind: string }) => ["open_items", "contracts"].includes(x.kind))).toEqual([]);
  for (const kind of ["open-items", "contracts", "stock", "quotes", "sales-orders", "tickets", "contract-balances"]) {
    const file = (await owner.raw("GET", `${U}/${kind}/template`)).payload;
    // Die Beispielzeile passt zu den Spalten und scheitert nur am erfundenen Partner oder Artikel
    const r = await send(kind, file.replace(/^\uFEFF/, ""));
    expect([kind, r.body.unknownColumns, problems(r.body).map((x) => x[1])]).toEqual([kind, [], [kind === "open-items" ? "Partner" : kind === "stock" ? "Artikelnummer" : "Kunde"]]);
  }
  await expect(sys.owner.query("UPDATE import_withdrawal SET reason = 'x'")).rejects.toThrow(/append-only/);
  await expect(sys.owner.query("UPDATE open_item SET open_amount = 0 WHERE import_id IS NOT NULL AND open_amount <> 0")).rejects.toMatchObject({ code: "NX123" });
});
