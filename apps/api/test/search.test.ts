import { afterAll, beforeAll, expect, test } from "vitest";
import { SCAN_TYPES } from "../src/modules/scan.ts";
import { SEARCH_TYPES } from "../src/modules/search.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, technician: TestClient, sales: TestClient, sued: TestClient, mara: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, technician, sales, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());
const search = async (who: TestClient, q: string, extra = "") => (await who.get(`/api/v1/search?q=${encodeURIComponent(q)}${extra}`)).body as { value: any[]; groups: any[]; types: string[] };

const TABLES: Record<string, [table: string, where: string]> = {
  partner: ["business_partner", "true"], ticket: ["task", "true"], order: ["service_order", "true"], project: ["project", "NOT template"], repair: ["repair_order", "true"], asset: ["configuration_item", "true"],
  quote: ["sales_document", "kind = 'quote'"], salesOrder: ["sales_document", "kind = 'order'"], contract: ["contract", "true"], invoice: ["invoice", "number IS NOT NULL"], purchaseOrder: ["purchase_order", "true"], supplierInquiry: ["supplier_inquiry", "true"],
  claim: ["claim", "true"], product: ["product", "true"], document: ["doc_record", "true"], article: ["kb_article", "true"],
};

test("Jede Art findet ihre Nummer genau und zuerst; andere Mandanten und Kunden finden sie nicht", async () => {
  const nord = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].tenant_id;
  const own = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].id;
  const missing: string[] = [], supplier = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).rows[0].id;
  expect((await owner.call("POST", "/api/v1/purchase/inquiries", { supplierIds: [supplier], items: [{ name: "Netzteil", quantity: "1", unit: "Stück" }] })).status).toBe(201);
  expect((await owner.call("POST", "/api/v1/documents", { title: "Netzplan Zentrale", classKey: "technical", partnerId: own })).status).toBe(201);
  for (const [type, [table, where]] of Object.entries(TABLES)) {
    const row = (await sys.owner.query(`SELECT id, number FROM ${table} WHERE tenant_id = $1 AND ${where} ORDER BY number LIMIT 1`, [nord])).rows[0];
    if (!row) { missing.push(type); continue; }
    const hit = (await search(owner, row.number.toLowerCase())).value[0];
    expect([type, hit]).toEqual([type, expect.objectContaining({ type, id: row.id, number: row.number, exact: true })]);
    expect([type, (await search(sued, row.number)).value.filter((x) => x.id === row.id)]).toEqual([type, []]);
  }
  expect(missing).toEqual([]);
  expect(SEARCH_TYPES.map((t) => t.key).sort()).toEqual([...Object.keys(TABLES), "contact", "site"].sort());

  // Kunden: nur Eigenes und nur Arten, die für sie vorgesehen sind
  for (const q of ["Kanzlei", "Voss", "2000", "3000", "a "]) for (const x of (await search(mara, q)).value) expect([q, x.type, x.partnerId]).toEqual([q, x.type, own]);
  expect((await search(mara, "ba")).types.sort()).toEqual(["asset", "contact", "order", "partner", "site", "ticket"]);
  // Auch wer die Funktion unmittelbar aufruft, bekommt als Kunde nichts anderes
  await sys.db.asPrincipal({ tenantId: nord, userId: "", membershipId: "", partnerId: own, permissions: new Set() }, async (c) => {
    for (const { key } of SEARCH_TYPES) {
      const ids = (await c.query("SELECT id FROM search_candidates($1, 'er', 100, true)", [key])).rows.map((r) => r.id);
      if (!["partner", "contact", "site", "ticket", "asset", "order"].includes(key)) expect([key, ids]).toEqual([key, []]);
    }
  });
});

test("Rechte entscheiden je Art; Datenschutzunterlagen nur mit eigenem Recht", async () => {
  expect((await search(technician, "xx")).types).not.toEqual(expect.arrayContaining(["invoice"]));
  for (const type of ["invoice", "purchaseOrder", "quote"]) expect((await search(technician, "xx")).types).not.toContain(type);
  const invoice = (await sys.owner.query("SELECT number FROM invoice WHERE number IS NOT NULL LIMIT 1")).rows[0].number;
  expect((await search(technician, invoice)).value.filter((x) => x.type === "invoice")).toEqual([]);
  expect((await search(technician, invoice, "&type=invoice")).value).toEqual([]);
  expect((await search(sales, invoice, "&type=invoice")).value).toHaveLength(1);
  const doc = await owner.call("POST", "/api/v1/documents", { title: "Auskunft Quittenbaum", classKey: "privacy" });
  expect(doc.status).toBe(201);
  expect((await search(owner, "quittenbaum")).value.map((x) => x.type)).toEqual(["document"]);
  expect((await search(sales, "quittenbaum")).value).toEqual([]);
});

test("Mehrere Wörter, Sonderzeichen, Gruppen und Grenzen", async () => {
  expect((await search(owner, "lindental bäckerei")).value[0]).toMatchObject({ type: "partner", title: "Bäckerei Lindental GmbH" });
  for (const q of ["%%", "__", "\\\\", "'; --", "a%b_", "((", "ä "]) expect([q, (await owner.get(`/api/v1/search?q=${encodeURIComponent(q)}`)).status]).toEqual([q, 200]);
  expect((await search(owner, "%%")).value).toEqual([]);
  const all = await search(owner, "example", "&top=1");
  expect(all.value.length).toBe(all.groups.length);
  expect(all.groups.some((g) => g.more)).toBe(true);
  for (const bad of ["q=a", "q=abc&type=user", "q=abc&top=1000", "q=abc&foo=1"]) expect([bad, (await owner.get(`/api/v1/search?${bad}`)).status]).toEqual([bad, 400]);
});

test("Jede Art sucht mit genau dem Ausdruck ihres Trigramm-Index", async () => {
  const c = await sys.owner.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL enable_seqscan = off");
    const source = (await c.query("SELECT prosrc FROM pg_proc WHERE proname = 'search_candidates'")).rows[0].prosrc as string;
    const common = /doc text := '(.+?)'; num/.exec(source)![1]!;
    const found = new Set<string>();
    for (const [, type, block] of source.matchAll(/WHEN '(\w+)' THEN (t := [\s\S]*?)(?=\n {4}(?:WHEN|ELSE))/g)) {
      if (type === "article") continue; // Titel und Nummer stehen in zwei Tabellen; der Bestand ist klein
      const table = /t := '(\w+)'/.exec(block!)![1], doc = (/doc := '(.+?)';/.exec(block!)?.[1] ?? common).replaceAll("''", "'");
      const plan = (await c.query(`EXPLAIN SELECT 1 FROM ${table} x WHERE ${doc} LIKE '%quitte%'`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect([type, plan]).toEqual([type, expect.stringMatching(new RegExp(`${table}_search_idx`))]);
      found.add(type!);
    }
    expect([...found].sort()).toEqual(SEARCH_TYPES.map((t) => t.key).filter((k) => k !== "article").sort());
  } finally { await c.query("ROLLBACK"); c.release(); }
});

test("Favoriten und Verlauf: jede Art der Suche mit eigener Seite, nur eigene Einträge und nur mit Leserecht", async () => {
  const nord = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].tenant_id;
  const mark = (who: TestClient, type: string, id: string, body = {}) => who.call("PUT", `/api/v1/me/objects/${type}/${id}`, body);
  const home = async (who: TestClient) => (await who.get("/api/v1/home")).body as { favorites: any[]; recent: any[] };
  const row = async (type: string) => { const [table, where] = TABLES[type]!; return (await sys.owner.query(`SELECT id FROM ${table} WHERE tenant_id = $1 AND ${where} ORDER BY number LIMIT 1`, [nord])).rows[0].id as string; };
  for (const type of Object.keys(TABLES)) {
    const id = await row(type);
    expect([type, (await mark(owner, type, id)).body]).toEqual([type, { favorite: false }]);
    expect([type, (await mark(owner, type, id, { favorite: true })).body]).toEqual([type, { favorite: true }]);
    expect([type, (await mark(owner, type, id)).body]).toEqual([type, { favorite: true }]); // erneutes Öffnen lässt den Stern stehen
    expect([type, (await mark(sued, type, id)).status]).toEqual([type, 404]);
    expect([type, (await mark(mara, type, id)).status]).toEqual([type, 403]);
  }
  const mine = await home(owner);
  expect(mine.favorites.map((f) => f.type).sort()).toEqual(Object.keys(TABLES).sort());
  expect(mine.recent).toHaveLength(10);
  expect(mine.recent[0]).toMatchObject({ type: Object.keys(TABLES).at(-1), title: expect.stringMatching(/./) });
  expect((await home(technician)).favorites).toEqual([]);
  expect((await mark(owner, "contact", await row("partner"))).status).toBe(400);

  // Wer das Leserecht nicht hat, kann nichts vermerken; verliert er es, verschwindet der Eintrag
  const invoice = await row("invoice"), me = (await sys.owner.query("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).rows[0].id;
  expect((await mark(technician, "invoice", invoice)).status).toBe(403);
  await sys.owner.query("INSERT INTO user_shortcut (tenant_id, user_id, object, record_id, favorite) VALUES ($1,$2,'invoice',$3,true)", [nord, me, invoice]);
  expect((await home(technician)).favorites).toEqual([]);

  // Der Verlauf bleibt bei 50 Einträgen, Favoriten zählen nicht mit
  await sys.owner.query("INSERT INTO user_shortcut (tenant_id, user_id, object, record_id, opened_at) SELECT $1, $2, 'ticket', gen_random_uuid(), now() - interval '1 day' * n FROM generate_series(1, 60) n", [nord, me]);
  expect((await mark(technician, "ticket", await row("ticket"))).status).toBe(200);
  expect((await sys.owner.query("SELECT count(*)::int AS n FROM user_shortcut WHERE user_id = $1 AND NOT favorite", [me])).rows[0].n).toBe(50);
});

test("Strichcode: jede Belegart öffnet sich über ihre Nummer, das Etikett über seine Adresse", async () => {
  const nord = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].tenant_id as string, none: string[] = [];
  const scan = async (who: TestClient, code: string) => { const r = await who.get(`/api/v1/scan?code=${encodeURIComponent(code)}`); return r.status === 200 ? r.body.value as any[] : r.status; };
  for (const t of SCAN_TYPES) {
    const row = (await sys.owner.query(`SELECT x.id, x.number FROM ${t.table} x WHERE x.tenant_id = $1 AND x.number <> '' AND ${t.where ?? "true"} ORDER BY x.number LIMIT 1`, [nord])).rows[0];
    if (!row) { none.push(t.key); continue; }
    if (t.number !== "") expect([t.key, await scan(owner, row.number)]).toEqual([t.key, [{ type: t.key, id: row.id, number: row.number }]]);
    expect([t.key, await scan(owner, `https://nexora.example/#/${t.path}/${row.id}`)]).toEqual([t.key, [expect.objectContaining({ type: t.key, id: row.id })]]);
    expect([t.key, await scan(sued, `https://nexora.example/#/${t.path}/${row.id}`)]).toEqual([t.key, []]);
  }
  // Was die Demodaten nicht enthalten, muss hier stehen, damit eine Lücke auffällt
  expect(none).toEqual(["stockCount"]);
  expect(await scan(mara, "3500001")).toBe(403);
  expect(await scan(technician, (await sys.owner.query("SELECT number FROM invoice WHERE tenant_id = $1 AND number ~ '^41' LIMIT 1", [nord])).rows[0].number)).toEqual([]);
  expect(await scan(owner, "gibtsnicht-1")).toEqual([]);
  const old = (await sys.owner.query("SELECT id, gtin FROM product WHERE tenant_id = $1 AND gtin <> '' LIMIT 1", [nord])).rows[0];
  if (old) expect(await scan(owner, old.gtin)).toEqual([expect.objectContaining({ type: "product", id: old.id })]);
});
