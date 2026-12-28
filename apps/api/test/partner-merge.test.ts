import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { erasurePlan } from "../src/modules/documents/person.ts";
import { LOOSE_LINKS, MERGE_RULES, MERGE_SPECIAL } from "../src/modules/partners/merge-map.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, sales: TestClient, sued: TestClient, mara: TestClient;
const O = "/odata/v4", A = "/api/v1/partners";
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, sales, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());

const make = async (name: string, extra: object = {}) => {
  const r = await owner.call("POST", `${O}/BusinessPartners`, { Name: name, IsCustomer: true, Sites: [{ Name: "Haupt", Street: "Weg 1", PostalCode: "78462", City: "Konstanz", IsPrimary: true }], ...extra });
  expect(r.status).toBe(201);
  return r.body;
};
const add = async (set: string, body: object) => { const r = await owner.call("POST", `${O}/${set}`, body); expect([set, r.status, r.body.error]).toEqual([set, 201, undefined]); return r.body; };
const preview = async (sourceId: string, targetId: string, who = owner) => (await who.get(`${A}/merge-preview?sourceId=${sourceId}&targetId=${targetId}`));
const merge = (sourceId: string, targetId: string, token: string, extra: object = {}) => owner.call("POST", `${A}/merge`, { sourceId, targetId, token, ...extra });
const one = async (sql: string, values: unknown[]) => (await sys.owner.query(sql, values)).rows[0];
const moved = (p: any, table: string) => p.moved.find((m: any) => m.table === table)?.count ?? 0;

test("Vollständigkeit: jeder Bezug auf Geschäftspartner, Ansprechpartner und Standort ist entschieden", async () => {
  const { rows } = await sys.owner.query(
    `SELECT DISTINCT c.relname AS t, a.attname AS col FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND (a.attname LIKE '%partner\\_id' OR EXISTS (
       SELECT 1 FROM pg_constraint k WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'business_partner'::regclass AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id')) ORDER BY 1, 2`);
  const found: Record<string, string[]> = {};
  for (const r of rows) (found[r.t] ??= []).push(r.col);
  const decided = Object.fromEntries([...Object.entries(MERGE_RULES).map(([t, r]) => [t, r.refs] as const), ...Object.entries(MERGE_SPECIAL)].map(([t, refs]) => [t, [...refs].sort()]));
  // Schlägt das fehl: neue Tabelle in modules/partners/merge-map.ts eintragen (umhängen, stehen lassen, was ist offen?)
  expect(decided).toEqual(found);
  // Verweise auf Ansprechpartner und Standorte gibt es nur aus Tabellen, die den Partner mitführen; nur so lassen sie sich umhängen
  const loose = (await sys.owner.query(
    `SELECT k.conrelid::regclass::text AS t FROM pg_constraint k WHERE k.contype = 'f' AND k.confrelid IN ('contact'::regclass, 'site'::regclass)
     AND NOT EXISTS (SELECT 1 FROM unnest(k.confkey) n JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = n WHERE a.attname = 'partner_id')`)).rows;
  expect(loose).toEqual([]);
  // Bedingungen und lose Verweise sind gültiges SQL
  for (const [t, r] of Object.entries(MERGE_RULES)) await sys.owner.query(`SELECT ${[r.fixed, r.open, r.portal].filter((x) => typeof x === "string").concat("true").join(", ")}, ${(r.unique ?? []).concat("id").map((u) => `x.${u}`).join(", ")} FROM ${t} x LIMIT 0`);
  for (const [t, columns] of Object.entries(LOOSE_LINKS)) await sys.owner.query(`SELECT ${columns.join(", ")} FROM ${t} LIMIT 0`);
  // Was umgehängt werden kann, muss die Laufzeitrolle auch ändern dürfen
  for (const [t, r] of Object.entries(MERGE_RULES)) if (r.fixed !== true) for (const col of r.refs)
    expect([t, col, (await one("SELECT has_column_privilege('nexora_app', $1, $2, 'UPDATE') AS ok", [t, col])).ok]).toEqual([t, col, true]);
});

test("Dublettenliste nennt Gründe; geprüfte Paare verschwinden und kommen zurück", async () => {
  const a = await make("Töpferei Seeblick GmbH", { VatID: "DE123456788", Email: "info@seeblick.example", Phone: "+49 7531 998877" });
  const b = await make("Toepferei Seeblick", { Email: "INFO@seeblick.example", Phone: "07531/998877" });
  const c = await make("Töpferei Seeblick e.K.", { Sites: [] });
  const list = async (dismissed = false) => (await owner.get(`${A}/duplicate-pairs?dismissed=${dismissed}`)).body.value as any[];
  const find = (rows: any[], x: any, y: any) => rows.find((r) => [r.first.id, r.second.id].sort().join() === [x.ID, y.ID].sort().join());
  let rows = await list();
  expect(find(rows, a, b).reasons.map((r: any) => r.code)).toEqual(["email", "phone", "similar"]);
  expect(find(rows, a, c).reasons).toEqual([{ code: "name", value: "" }]);
  const mark = await owner.call("POST", `${A}/distinct`, { firstId: b.ID, secondId: a.ID, reason: "Mutter und Tochter" });
  expect(mark.status).toBe(201);
  rows = await list();
  expect(find(rows, a, b)).toBeUndefined();
  expect(find(await list(true), a, b)).toMatchObject({ note: "Mutter und Tochter", distinctId: mark.body.id });
  expect((await sued.call("DELETE", `${A}/distinct/${mark.body.id}`)).status).toBe(404);
  expect((await owner.call("DELETE", `${A}/distinct/${mark.body.id}`)).status).toBe(204);
  expect(find(await list(), a, b)).toBeDefined();
});

test("Rechte: nur mit partner.merge, nie für Kunden oder andere Mandanten", async () => {
  const a = await make("Recht Eins"), b = await make("Recht Zwei");
  for (const who of [sales, mara]) {
    expect((await preview(a.ID, b.ID, who)).status).toBe(403);
    expect((await who.get(`${A}/duplicate-pairs`)).status).toBe(403);
    expect((await who.call("POST", `${A}/merge`, { sourceId: a.ID, targetId: b.ID, token: "0".repeat(64) })).status).toBe(403);
  }
  expect((await preview(a.ID, b.ID, sued)).status).toBe(404);
  expect((await sued.call("POST", `${A}/merge`, { sourceId: a.ID, targetId: b.ID, token: "0".repeat(64) })).status).toBe(404);
  // Ohne frische Bestätigung geht nichts
  await sys.owner.query("UPDATE app_session SET confirmed_at = now() - interval '1 hour'");
  expect((await merge(a.ID, b.ID, "0".repeat(64))).body.error.code).toBe("STEP_UP_REQUIRED");
  await sys.owner.query("UPDATE app_session SET confirmed_at = now()");
});

test("Zusammenführen hängt Laufendes samt Verlauf um, übernimmt Felder und legt den alten Partner still", async () => {
  const target = await make("Gärtnerei Moosbach GmbH", { Phone: "+49 7531 100", InternalNote: "Ziel" });
  const source = await make("Gaertnerei Moosbach", { IsSupplier: true, Email: "post@moosbach.example", Phone: "+49 7531 200", InternalNote: "Quelle" });
  const site = (await owner.get(`${O}/BusinessPartners(${source.ID})/Sites`)).body.value[0];
  const contact = await add("Contacts", { PartnerID: source.ID, SiteID: site.ID, LastName: "Moos", Email: "moos@moosbach.example", IsPrimary: true });
  const ci = await add("ConfigurationItems", { PartnerID: source.ID, SiteID: site.ID, Name: "Kasse", Type: "workstation" });
  const queue = await add("TicketQueues", { Name: "Zusammenführen", TakeoverMinutes: 60 });
  const ticket = await add("Tickets", { PartnerID: source.ID, SiteID: site.ID, ContactID: contact.ID, QueueID: queue.ID, Type: "incident", Title: "Kasse druckt nicht", Description: "x", Impact: 2, Urgency: 2 });
  await add("TicketItems", { TicketID: ticket.ID, CiID: ci.ID });
  await add("TicketMessages", { TicketID: ticket.ID, Body: "Bitte prüfen", Visibility: "public" });
  const order = await add("ServiceOrders", { PartnerID: source.ID, SiteID: site.ID, Title: "Vor Ort" });
  await owner.call("PUT", `/api/v1/me/objects/partner/${source.ID}`, { favorite: true });
  await sys.owner.query("UPDATE business_partner SET time_sheet_since = '2026-01-01' WHERE id = $1", [source.ID]);
  const log = async (ids: string[]) => (await sys.owner.query("SELECT to_jsonb(e) AS e FROM audit_event e WHERE id = ANY($1) ORDER BY id", [ids])).rows;
  const ids = (await sys.owner.query("SELECT id FROM audit_event WHERE partner_id = $1", [source.ID])).rows.map((r) => r.id as string), logged = await log(ids);
  expect(ids.length).toBeGreaterThan(5);

  const p = (await preview(source.ID, target.ID)).body;
  expect(p.blockers).toEqual([]);
  expect(p.fields.find((f: any) => f.key === "Email")).toMatchObject({ source: "post@moosbach.example", target: "", suggest: true });
  expect(["site", "contact", "configuration_item", "task", "task_message", "service_order", "task_ci"].map((t) => moved(p, t))).toEqual([1, 1, 1, 1, 1, 1, 1]);

  // Zwischenzeitliche Änderung macht die Vorschau ungültig
  await add("Contacts", { PartnerID: source.ID, LastName: "Nachzügler" });
  expect((await merge(source.ID, target.ID, p.token)).body.error.code).toBe("PARTNER_MERGE_CHANGED");
  const again = (await preview(source.ID, target.ID)).body;
  const done = await merge(source.ID, target.ID, again.token, { take: ["Email", "InternalNote"] });
  // Die Erinnerung an das Arbeitszeitblatt geht mit
  expect((await sys.owner.query("SELECT time_sheet_since::text AS d FROM business_partner WHERE id = $1", [target.ID])).rows[0].d).toBe("2026-01-01");
  expect([done.status, done.body.error]).toEqual([200, undefined]);

  const t = (await owner.get(`${O}/BusinessPartners(${target.ID})`)).body, s = (await owner.get(`${O}/BusinessPartners(${source.ID})`)).body;
  expect(t).toMatchObject({ Email: "post@moosbach.example", Phone: "+49 7531 100", IsSupplier: true, InternalNote: "Ziel\n\nQuelle", Status: "active" });
  expect(t.SupplierNumber).toBeTruthy();
  expect(s).toMatchObject({ Status: "archived", MergedIntoID: target.ID, Name: "Gaertnerei Moosbach" });
  expect((await sys.owner.query("SELECT partner_id FROM ola_clock WHERE task_id = $1", [ticket.ID])).rows).toEqual([{ partner_id: target.ID }]);
  for (const [set, id] of [["Tickets", ticket.ID], ["ConfigurationItems", ci.ID], ["ServiceOrders", order.ID], ["Contacts", contact.ID]]) expect([set, (await owner.get(`${O}/${set}(${id})`)).body.PartnerID]).toEqual([set, target.ID]);
  expect(await one("SELECT count(*)::int AS n, count(*) FILTER (WHERE is_primary)::int AS main FROM site WHERE partner_id = $1", [target.ID])).toEqual({ n: 2, main: 1 });
  expect((await one("SELECT favorite FROM user_shortcut WHERE record_id = $1", [target.ID])).favorite).toBe(true);
  // Protokoll: Vorhandenes bleibt, der Vorgang kommt hinzu
  expect(await log(ids)).toEqual(logged);
  expect(await one("SELECT changes FROM audit_event WHERE action = 'merge' AND entity_id = $1", [done.body.id])).toEqual({ changes: { source: source.Number, target: target.Number } });

  // Stillgelegt: nichts Neues, keine Änderung, kein zweites Mal, kein Aufwecken in der Datenbank
  expect((await owner.call("POST", `${O}/Contacts`, { PartnerID: source.ID, LastName: "Neu" })).body.error.code).toBe("PARTNER_MERGED");
  expect((await owner.call("PATCH", `${O}/BusinessPartners(${source.ID})`, { Status: "active" }, { "if-match": "*" })).body.error.code).toBe("PARTNER_MERGED");
  expect((await preview(source.ID, target.ID)).body.blockers.map((b: any) => b.code)).toContain("SOURCE_MERGED");
  await expect(sys.owner.query("UPDATE business_partner SET merged_into_id = NULL WHERE id = $1", [source.ID])).rejects.toThrow(/merged/);
  // Die Suche nach dem alten Partner führt zum Ziel
  const hit = (await owner.get(`/api/v1/search?q=${s.Number}`)).body.value[0];
  expect(hit).toMatchObject({ type: "partner", partnerId: target.ID, exact: true });
  // Der Verlauf eines Tickets ist außerhalb des Zusammenführens weiter unveränderlich
  await expect(sys.owner.query("UPDATE task_message SET partner_id = $1 WHERE task_id = $2", [source.ID, ticket.ID])).rejects.toThrow(/append-only/);
});

test("Inventar: Übergabe, Verlauf und beendete Inventur folgen dem Gerät unverändert; eine laufende Inventur wird zuerst beendet", async () => {
  const I = "/api/v1/inventory", tag = (n: number) => ({ "if-match": `W/"${n}"` });
  const target = await make("Optik Rheinblick GmbH"), source = await make("Optik Rheinblick");
  const site = (await owner.get(`${O}/BusinessPartners(${source.ID})/Sites`)).body.value[0];
  const contact = await add("Contacts", { PartnerID: source.ID, SiteID: site.ID, LastName: "Blick" });
  const ci = await add("ConfigurationItems", { PartnerID: source.ID, SiteID: site.ID, Name: "Notebook", Type: "workstation", SerialNumber: "OPT-1" });
  const issued = await owner.call("POST", `${I}/handovers`, { kind: "issue", partnerId: source.ID, contactId: contact.ID, handedOverAt: new Date().toISOString(), signedName: "Rita Blick", note: "telefonisch bestätigt", items: [{ ciId: ci.ID, version: 1 }] });
  expect(issued.status, JSON.stringify(issued.body)).toBe(201);
  // Ein stornierter Auftrag bleibt samt Ansprechpartner; das Ziel erhält davon eine Kopie, an der das Gerät weiterhängt
  const order = await add("ServiceOrders", { PartnerID: source.ID, SiteID: site.ID, ContactID: contact.ID, Title: "Abgesagt" });
  await sys.owner.query("UPDATE service_order SET status = 'cancelled' WHERE id = $1", [order.ID]);
  const count = (await owner.call("POST", `${I}/counts`, { partnerId: source.ID, siteId: site.ID })).body.id;

  const blocked = (await preview(source.ID, target.ID)).body.blockers;
  expect(blocked.map((b: any) => [b.code, b.table])).toContainEqual(["OPEN", "ci_count"]);
  expect((await owner.call("POST", `${I}/counts/${count}/missing`, {})).status).toBeLessThan(300);
  const open = (await owner.get(`${I}/counts/${count}`)).body;
  const closed = await owner.call("POST", `${I}/counts/${count}/close`, { apply: [] }, tag(open.version));
  expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);

  const state = async () => one(`SELECT (SELECT jsonb_agg(to_jsonb(x) - '{partner_id,contact_id}'::text[] ORDER BY x.id) FROM ci_protocol x WHERE x.id = $1) AS protocol,
    (SELECT jsonb_agg(to_jsonb(x) - '{partner_id,contact_id}'::text[] ORDER BY x.id) FROM ci_holder x WHERE x.ci_id = $2) AS holder, (SELECT jsonb_agg(to_jsonb(x) - 'partner_id' ORDER BY x.id) FROM ci_lifecycle x WHERE x.ci_id = $2) AS lifecycle,
    (SELECT to_jsonb(x) - '{partner_id,site_id,version,updated_at}'::text[] FROM ci_count x WHERE x.id = $3) AS count, (SELECT jsonb_agg(to_jsonb(x) - '{partner_id,site_id,found_site_id,version,updated_at}'::text[]) FROM ci_count_item x WHERE x.count_id = $3) AS items`, [issued.body.id, ci.ID, count]);
  const before = await state(), p = (await preview(source.ID, target.ID)).body;
  expect(p.blockers).toEqual([]);
  expect(["ci_protocol", "ci_protocol_item", "ci_holder", "ci_lifecycle", "ci_count", "ci_count_item"].map((t) => moved(p, t) > 0)).toEqual(Array(6).fill(true));
  const done = await merge(source.ID, target.ID, p.token);
  expect([done.status, done.body.error]).toEqual([200, undefined]);
  expect(await state()).toEqual(before);
  const now = await one("SELECT i.partner_id, i.contact_id <> $2 AS copied, h.contact_id = i.contact_id AS same, h.until FROM configuration_item i JOIN ci_holder h ON h.ci_id = i.id WHERE i.id = $1", [ci.ID, contact.ID]);
  expect(now).toEqual({ partner_id: target.ID, copied: true, same: true, until: null });
  expect((await owner.raw("GET", `${I}/protocols/${issued.body.id}/pdf`)).statusCode).toBe(200);
  // Außerhalb des Zusammenführens bleibt alles gesperrt
  for (const table of ["ci_protocol", "ci_lifecycle", "ci_holder", "ci_count"]) await expect(sys.owner.query(`UPDATE ${table} SET partner_id = $1 WHERE partner_id = $2`, [source.ID, target.ID])).rejects.toThrow();
});

test("Festgeschriebenes bleibt mit allem, was daran hängt; Laufendes daran verhindert das Zusammenführen", async () => {
  const lindental = (await owner.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0], target = await make("Bäckerei Lindenthal");
  const p = (await preview(lindental.ID, target.ID)).body;
  expect(p.blockers.length).toBeGreaterThan(0);
  expect(p.blockers.every((b: any) => /^(OPEN|LINKED|TAKEN)$/.test(b.code))).toBe(true);
  expect(p.kept.some((k: any) => k.table === "sales_document" && k.reason === "final")).toBe(true);
  const refused = await merge(lindental.ID, target.ID, p.token, { access: p.access.source.map((a: any) => ({ membershipId: a.membershipId, action: "disable" })), confirmAccess: true });
  expect([refused.status, refused.body.error.code]).toEqual([409, "PARTNER_MERGE_BLOCKED"]);
  expect((await owner.get(`${O}/BusinessPartners(${lindental.ID})`)).body.Status).toBe("active");

  const source = await make("Weinhandel Rebstock"), to = await make("Weinhandel Rebstock GmbH");
  const site = (await owner.get(`${O}/BusinessPartners(${source.ID})/Sites`)).body.value[0];
  const contact = await add("Contacts", { PartnerID: source.ID, SiteID: site.ID, LastName: "Reb", Email: "reb@rebstock.example" });
  const open = await add("ServiceOrders", { PartnerID: source.ID, SiteID: site.ID, ContactID: contact.ID, Title: "Offen" });
  const closed = await add("ServiceOrders", { PartnerID: source.ID, SiteID: site.ID, ContactID: contact.ID, Title: "Erledigt" });
  await sys.owner.query("UPDATE service_order SET status = 'cancelled' WHERE id = $1", [closed.ID]);
  const before = await one("SELECT * FROM service_order WHERE id = $1", [closed.ID]);
  const q = (await preview(source.ID, to.ID)).body;
  expect([q.blockers, q.copied]).toEqual([[], [{ table: "site", count: 1 }, { table: "contact", count: 1 }]]);
  expect((await merge(source.ID, to.ID, q.token)).status).toBe(200);
  expect(await one("SELECT * FROM service_order WHERE id = $1", [closed.ID])).toEqual(before);
  const now = await one("SELECT o.partner_id, k.last_name, k.partner_id AS kp, s.name, s.partner_id AS sp, k.site_id = o.site_id AS same FROM service_order o JOIN contact k ON k.id = o.contact_id JOIN site s ON s.id = o.site_id WHERE o.id = $1", [open.ID]);
  // Auskunft und Löschung erreichen über den alten wie über den neuen Ansprechpartner beide Fassungen
  const copy = (await one("SELECT contact_id AS id FROM service_order WHERE id = $1", [open.ID])).id;
  for (const contactId of [contact.ID, copy]) {
    const p = (await sys.owner.query("SELECT id FROM tenant WHERE name LIKE 'Nordlicht%'")).rows[0].id;
    const lines = await sys.db.asPrincipal({ tenantId: p, userId: "", membershipId: "", partnerId: null, permissions: new Set() }, (c) => erasurePlan(c, { contactId, userId: null, partnerId: null, email: "" }));
    expect(lines.filter((l) => l.key.startsWith("contact"))).toEqual([expect.objectContaining({ key: "contact_used", count: 2 })]);
  }
  expect(now).toEqual({ partner_id: to.ID, last_name: "Reb", kp: to.ID, name: "Haupt", sp: to.ID, same: true });
});

test("Verschiedene USt-IdNrn. und stillgelegte Ziele werden abgelehnt", async () => {
  const a = await make("Steuer A", { VatID: "DE136695976" }), b = await make("Steuer B", { VatID: "DE129273398" });
  expect((await preview(a.ID, b.ID)).body.blockers).toEqual([{ code: "VAT_DIFFERS" }]);
  expect((await preview(a.ID, a.ID)).status).toBe(422);
  await owner.call("PATCH", `${O}/BusinessPartners(${b.ID})`, { Status: "archived", VatID: null }, { "if-match": "*" });
  expect((await preview(a.ID, b.ID)).body.blockers).toEqual([{ code: "TARGET_INACTIVE" }]);
});

test("Kundenzugänge: jede Entscheidung ist ausdrücklich, Sitzungen enden, niemand sieht unangekündigt mehr", async () => {
  const roles = (await owner.get("/api/v1/roles")).body.value, role = roles.find((r: any) => r.key === "customer_contact").id;
  const source = await make("Portal Quelle"), target = await make("Portal Ziel");
  const account = async (partner: any, email: string) => {
    expect((await owner.call("POST", "/api/v1/users", { email, displayName: email.split("@")[0], partnerId: partner.ID, roleIds: [role] })).status).toBe(201);
    await sys.owner.query("UPDATE app_user SET password_hash = (SELECT password_hash FROM app_user WHERE email = 'mara@lindental.example') WHERE email = $1", [email]);
    return sys.login(email);
  };
  const [stay, go, there] = [await account(source, "bleibt@quelle.example"), await account(source, "geht@quelle.example"), await account(target, "dort@ziel.example")];
  await add("Tickets", { PartnerID: source.ID, Type: "incident", Title: "Geheim Quelle", Description: "x", Impact: 2, Urgency: 2 });
  await add("Tickets", { PartnerID: target.ID, Type: "incident", Title: "Geheim Ziel", Description: "x", Impact: 2, Urgency: 2 });
  const p = (await preview(source.ID, target.ID)).body;
  expect(p.access).toMatchObject({ source: [{ email: "bleibt@quelle.example" }, { email: "geht@quelle.example" }], target: [{ email: "dort@ziel.example" }] });
  expect(p.access.gained).toContainEqual({ table: "task", count: 1 });
  expect(p.access.existing).toContainEqual({ table: "task", count: 1 });
  const id = (email: string) => p.access.source.find((a: any) => a.email === email).membershipId;
  const access = [{ membershipId: id("bleibt@quelle.example"), action: "disable" }, { membershipId: id("geht@quelle.example"), action: "move" }];
  for (const body of [{}, { access: access.slice(0, 1), confirmAccess: true }, { access }, { access: access.map((a) => ({ ...a, action: "disable" })) }])
    expect([body, (await merge(source.ID, target.ID, p.token, body)).body.error?.code]).toEqual([body, "PARTNER_MERGE_ACCESS"]);
  expect((await merge(source.ID, target.ID, p.token, { access, confirmAccess: true })).status).toBe(200);
  for (const who of [stay, go]) expect((await who.get("/api/v1/me")).status).toBe(401);
  await expect(sys.login("bleibt@quelle.example")).rejects.toThrow();
  for (const who of [await sys.login("geht@quelle.example"), there])
    expect((await who.get(`${O}/Tickets?$orderby=Title`)).body.value.map((t: any) => t.Title)).toEqual(["Geheim Quelle", "Geheim Ziel"]);
});

test("Kunde mit Belegen aus allen Bereichen: Festgeschriebenes bleibt Byte für Byte gleich", async () => {
  const source = (await owner.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei Lindental')`)).body.value[0], target = await make("Bäckerei Ziel");
  // Offenes an Belegen gilt als erledigt; hier zählt allein, was danach mit den Zeilen geschieht
  const done: Record<string, string> = {
    sales_document: "status = CASE kind WHEN 'quote' THEN 'accepted' ELSE 'completed' END", contract: "status = 'ended'", service_order: "status = 'cancelled'", project: "status = 'completed'", repair_order: "status = 'cancelled'", task: "status = 'closed'",
    configuration_item: "status = 'retired'", open_item: "open_amount = 0", payment: "allocated_amount = amount", billable_item: "status = 'invoiced'", invoice: "status = 'test'", sepa_mandate: "status = 'revoked'", billing_run: "status = 'done'",
    maintenance_plan: "active = false", license: "active = false", opportunity: "closed_at = now()", doc_request: "status = 'closed'", delivery: "status = 'posted'", stock_serial: "location_id = NULL",
  };
  const load = async () => (await preview(source.ID, target.ID)).body;
  let p = await load();
  // Ohne Trigger geht es nur als Verwalter der Testdatenbank
  const url = new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres");
  url.pathname = new URL(sys.ownerUrl).pathname;
  const admin = new pg.Client(url.href);
  await admin.connect();
  try {
    await admin.query("SET session_replication_role = replica");
    for (let round = 0; p.blockers.length && round < 5; round++) {
      for (const table of new Set<string>(p.blockers.map((b: any) => b.table))) {
        expect(Object.keys(done)).toContain(table);
        await admin.query(`UPDATE ${table} SET ${done[table]} WHERE id = ANY($1)`, [p.blockers.filter((b: any) => b.table === table).map((b: any) => b.id)]);
      }
      p = await load();
    }
  } finally { await admin.end(); }
  expect(p.blockers).toEqual([]);

  const rows = async (table: string, ids?: string[]) => (await sys.owner.query(`SELECT to_jsonb(x) AS r FROM ${table} x WHERE ${ids ? "id = ANY($1)" : `(${MERGE_RULES[table]!.refs.map((r) => `${r} = $1`).join(" OR ")})`} ORDER BY id`, [ids ?? source.ID])).rows.map((r) => r.r);
  const before: Record<string, any[]> = {};
  for (const t of Object.keys(MERGE_RULES)) before[t] = await rows(t);
  const access = p.access.source.map((a: any) => ({ membershipId: a.membershipId, action: "disable" }));
  const r = await merge(source.ID, target.ID, p.token, { access, confirmAccess: true });
  expect([r.status, r.body.error]).toEqual([200, undefined]);

  let moves = 0, stays = 0;
  for (const [t, old] of Object.entries(before)) {
    const now = await rows(t, old.map((x) => x.id));
    expect([t, now.length]).toEqual([t, old.length]);
    const gone = p.moved.find((m: any) => m.table === t)?.count ?? 0;
    const same = now.filter((x, i) => JSON.stringify(x) === JSON.stringify(old[i])).length;
    expect([t, same]).toEqual([t, old.length - gone]);
    moves += gone; stays += same;
  }
  expect(moves).toBeGreaterThan(10);
  expect(stays).toBeGreaterThan(20);
  // Nichts Laufendes blieb zurück
  for (const [t, rule] of Object.entries(MERGE_RULES)) if (rule.open)
    expect([t, (await one(`SELECT count(*)::int AS n FROM ${t} x WHERE x.${rule.refs[0]} = $1 AND (${rule.open})`, [source.ID])).n]).toEqual([t, 0]);
});
