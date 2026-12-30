import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { buildApp } from "../src/app.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, TestClient, type TestSystem } from "./harness.ts";

const O = "/odata/v4";
const USERS = "/api/v1/portal/users";
const PASSWORD = "ein-langer-merksatz-42";
let sys: TestSystem, dist: string;
let nord: TestClient, mara: TestClient, jonas: TestClient, billing: TestClient, voss: TestClient;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "nexora-dist-"));
  await mkdir(join(dist, "web/resources"), { recursive: true });
  await mkdir(join(dist, "portal/assets"), { recursive: true });
  await writeFile(join(dist, "web/index.html"), "intern");
  await writeFile(join(dist, "web/resources/sap-ui-core.js"), "ui5");
  await writeFile(join(dist, "portal/index.html"), "portal");
  await writeFile(join(dist, "portal/assets/index-abc.js"), "js");
  sys = await startTestSystem({ webDist: join(dist, "web"), portalDist: join(dist, "portal") });
  [nord, mara, jonas, billing, voss] = await Promise.all(["inhaber@nordlicht.example", "mara@lindental.example", "jonas@lindental.example", "rechnung@lindental.example", "h.voss@voss-partner.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
});
afterAll(async () => { await sys?.stop(); await rm(dist, { recursive: true, force: true }); });

const users = async (c: TestClient) => (await c.get(USERS)).body.value as { id: string; self: boolean; email: string; displayName: string; roles: string[]; active: boolean; pending: boolean; version: number }[];
const member = async (c: TestClient, email: string) => (await users(c)).find((u) => u.email === email)!;
const patch = async (c: TestClient, id: string, body: object, version = "*") => c.call("PATCH", `${USERS}/${id}`, body, { "if-match": version === "*" ? "*" : `W/"${version}"` });
let n = 0;
async function invite(c: TestClient, roles: string[]) {
  const email = `neu${++n}@lindental.example`;
  const res = await c.call("POST", USERS, { email, displayName: `Neu ${n}`, roles }, { "x-forwarded-for": `10.9.0.${n}` }); // eigene Adresse je Einladung: das Limit prüft ein eigener Test
  expect(res.status).toBe(201);
  return { email, id: res.body.id as string, token: res.body.inviteUrl.split("/invite/")[1] as string, url: res.body.inviteUrl as string };
}
const accept = (token: string) => sys.app.inject({ method: "POST", url: "/api/v1/auth/accept-invite", payload: { token, password: PASSWORD } });
async function joined(c: TestClient, roles: string[]) {
  const i = await invite(c, roles);
  expect((await accept(i.token)).statusCode).toBeLessThan(300);
  return { ...i, client: await sys.login(i.email, PASSWORD) };
}

describe("Auslieferung", () => {
  test("Dateien der internen Anwendung tragen den Stand in der Adresse und kommen gepackt", async () => {
    const root = await mkdtemp(join(tmpdir(), "nexora-web-"));
    try {
      await mkdir(join(root, "resources"));
      await writeFile(join(root, "index.html"), `<link href="css/touch.css"><script src="resources/sap-ui-core.js" data-roots='{"nexora.web": "./"}'></script>`);
      await writeFile(join(root, "Component-preload.js"), "eins");
      await writeFile(join(root, "resources/sap-ui-core.js"), "ui5");
      await writeFile(join(root, "resources/sap-ui-core.js.gz"), gzipSync("ui5"));
      const app = await buildApp({ ...sys.config, webDist: root }, sys.db);
      try {
        const get = (url: string, headers = {}) => app.inject({ method: "GET", url, headers }), page = await get("/");
        const build = /href="v\/([0-9a-f]{12})\/css\/touch.css"/.exec(page.body)![1]!;
        expect(page.headers["cache-control"]).toBe("no-cache");
        expect(page.body).toContain(`src="v/${build}/resources/sap-ui-core.js"`);
        expect(page.body).toContain(`{"nexora.web": "./v/${build}/"}`);
        const file = await get(`/v/${build}/Component-preload.js`);
        expect([file.statusCode, file.body, file.headers["cache-control"]]).toEqual([200, "eins", "public, max-age=31536000, immutable"]);
        expect((await get("/v/alt/Component-preload.js")).headers["cache-control"]).toBe("no-store");
        const packed = await get(`/v/${build}/resources/sap-ui-core.js`, { "accept-encoding": "gzip" });
        expect([packed.headers["content-encoding"], gunzipSync(packed.rawPayload).toString()]).toEqual(["gzip", "ui5"]);
        expect(packed.headers.vary).toContain("accept-encoding");
        expect((await get(`/v/${build}/%2e%2e/package.json`)).statusCode).toBe(404);
        // Neuer Stand, neue Adresse
        await writeFile(join(root, "Component-preload.js"), "zwei");
        await utimes(join(root, "Component-preload.js"), new Date(), new Date(Date.now() + 5000));
        expect((await get("/")).body).not.toContain(build);
      } finally { await app.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  test("das Portal liegt neben der internen Anwendung, OpenUI5 nur einmal", async () => {
    const get = (url: string) => sys.app.inject({ method: "GET", url });
    expect((await get("/")).body).toBe("intern");
    const page = await get("/portal/");
    expect([page.statusCode, page.body, page.headers["cache-control"]]).toEqual([200, "portal", "no-cache"]);
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    expect((await get("/portal")).headers.location).toBe("/portal/");
    // Startseite immer frisch, Dateien mit Prüfsumme im Namen dauerhaft
    expect(page.headers["cache-control"]).toBe("no-cache");
    expect((await get("/portal/assets/index-abc.js")).headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((await get("/resources/sap-ui-core.js")).body).toBe("ui5");
    for (const url of ["/portal/fehlt.js", "/portal/../web/index.html", "/portal/%2e%2e/web/index.html", "/portal/..%2fweb%2findex.html"]) expect([url, (await get(url)).body]).not.toEqual([url, "portal"]);
    expect((await get("/portal/..%2fweb%2findex.html")).body).not.toBe("intern");
  });
});

describe("Sitzung", () => {
  test("Externe erhalten Rolle und eigenes Unternehmen, Interne kein Unternehmen", async () => {
    const me = (await mara.get("/api/v1/me")).body;
    expect(me).toMatchObject({ external: true, roles: ["customer_admin"], partner: { name: "Bäckerei Lindental GmbH" } });
    expect((await nord.get("/api/v1/me")).body).not.toHaveProperty("partner");
  });
  test("Portal-Endpunkte sind nur für Kunden da", async () => {
    for (const url of ["/api/v1/portal/home", USERS]) {
      expect((await nord.get(url)).status).toBe(403);
      expect((await sys.app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
  });
});

describe("Startseite", () => {
  test("zeigt Wartendes je Recht und nur Eigenes", async () => {
    const own = new Set((await mara.get(`${O}/Tickets?$select=ID`)).body.value.map((t: { ID: string }) => t.ID));
    const home = (await mara.get("/api/v1/portal/home")).body;
    expect(home.openTickets).toBeGreaterThan(0);
    for (const t of home.tickets) expect(own.has(t.id)).toBe(true);
    const other = (await voss.get("/api/v1/portal/home")).body;
    expect(JSON.stringify(other)).not.toMatch(/Kasse|Lindental/);
    expect(Object.keys(home.tickets[0]).sort()).toEqual(["id", "number", "status", "title", "type", "updatedAt", "waitReason"]);
  });
  test("ohne Ticketrecht fehlen Anliegen, Geräte und Termine ganz", async () => {
    const res = await billing.get("/api/v1/portal/home");
    expect([res.status, Object.keys(res.body).sort(), res.body.waiting]).toEqual([200, ["accounts", "invoices", "provider", "waiting"], []]);
  });
  test("Rückfrage, Genehmigung und Lösung erscheinen als Aufgabe des Kunden", async () => {
    const report = async (type: string) => (await mara.call("POST", "/api/v1/portal/tickets", { type, title: `Vorgang ${type}`, description: "Bitte prüfen" })).body.id as string;
    const status = async (id: string, body: object) => {
      const etag = String((await nord.get(`${O}/Tickets(${id})`)).headers.etag);
      const res = await nord.call("POST", `/api/v1/tickets/${id}/status`, body, { "if-match": etag });
      expect([res.status, res.body]).toEqual([expect.any(Number), expect.not.objectContaining({ error: expect.anything() })]);
    };
    const kinds = async (c: TestClient, id: string) => (await c.get("/api/v1/portal/home")).body.waiting.filter((w: { id: string }) => w.id === id).map((w: { kind: string }) => w.kind);
    const id = await report("incident");
    expect(await kinds(mara, id)).toEqual([]);
    await status(id, { status: "in_progress" });
    await status(id, { status: "waiting", waitReason: "customer", note: "Welche Meldung erscheint?" });
    expect(await kinds(mara, id)).toEqual(["answer"]);
    expect(await kinds(voss, id)).toEqual([]);
    await status(id, { status: "in_progress" });
    await status(id, { status: "resolved", resolution: "Neu gestartet" });
    expect(await kinds(mara, id)).toEqual(["confirm"]);
    const request = await report("request");
    await status(request, { status: "approval" });
    expect(await kinds(mara, request)).toEqual(["approval"]);
    expect(await kinds(jonas, request)).toEqual([]); // Ansprechpartner dürfen nicht genehmigen
  });
});

describe("Angebote, Lieferungen, Rechnungen, Verträge", () => {
  const P = "/api/v1/portal";
  test("jede Rolle sieht nur ihre Bereiche, das Team keinen", async () => {
    const [orderer, approver] = [(await joined(mara, ["customer_orderer"])).client, (await joined(mara, ["customer_approver"])).client];
    const paths = ["quotes", "deliveries", "invoices", "open-items", "contracts"];
    const seen = async (c: TestClient) => { const list = []; for (const x of paths) list.push((await c.get(`${P}/${x}`)).status === 200); return list; };
    expect(await seen(mara)).toEqual([true, true, true, true, true]);
    expect(await seen(billing)).toEqual([true, false, true, true, true]); // Rechnungsleser
    expect(await seen(orderer)).toEqual([false, true, false, false, false]); // Besteller
    expect(await seen(jonas)).toEqual([false, true, false, false, false]); // Ansprechpartner
    expect(await seen(approver)).toEqual([true, true, false, false, true]); // Freigeber
    expect(await seen(nord)).toEqual([false, false, false, false, false]);

    // Offene Angebote warten nur auf Leute, die entscheiden dürfen
    const open = (await mara.get(`${P}/quotes`)).body.value.filter((q: { status: string }) => q.status === "sent") as { id: string; estimate: boolean }[], quote = open.find((q) => !q.estimate)!;
    expect(open.some((q) => q.estimate)).toBe(true);
    const waits = async (c: TestClient) => (await c.get(`${P}/home`)).body.waiting.filter((w: { kind: string }) => ["quote", "cost_estimate"].includes(w.kind)).map((w: { id: string }) => w.id);
    for (const c of [mara, approver]) expect((await waits(c)).sort()).toEqual(open.map((q) => q.id).sort());
    for (const c of [billing, orderer, jonas, voss]) expect((await waits(c)).filter((id: string) => open.some((q) => q.id === id))).toEqual([]);
    expect((await approver.get(`${P}/quotes/${quote.id}`)).body.decidable).toBe(true);
    const seenByBilling = (await billing.get(`${P}/quotes/${quote.id}`)).body;
    expect(seenByBilling.decidable).toBe(false);
    expect((await billing.call("POST", `${P}/quotes/${quote.id}/decision`, { decision: "accept", name: "X", sha256: seenByBilling.sha256 })).status).toBe(403);
    // Beträge auf der Startseite nur mit Recht auf Rechnungen
    for (const c of [orderer, jonas, approver]) expect((await c.get(`${P}/home`)).body).not.toHaveProperty("invoices");
  });
  test("offene Rechnungen auf der Startseite entsprechen den offenen Posten", async () => {
    const [home, open] = [(await billing.get(`${P}/home`)).body, (await billing.get(`${P}/open-items`)).body];
    expect(home.invoices).toMatchObject({ total: open.total, overdue: open.overdue, count: open.value.length });
  });
});

describe("Melden", () => {
  const base = { type: "incident", title: "Kasse startet nicht", description: "Bildschirm bleibt schwarz" };
  test("mit eigenem Standort und Gerät", async () => {
    const device = (await mara.get(`${O}/ConfigurationItems?$select=ID&$top=1`)).body.value[0].ID;
    const site = (await mara.get(`${O}/Sites?$select=ID&$top=1`)).body.value[0].ID;
    const res = await mara.call("POST", "/api/v1/portal/tickets", { ...base, siteId: site, deviceIds: [device], urgency: 1 });
    expect(res.status).toBe(201);
    const ticket = (await mara.get(`${O}/Tickets(${res.body.id})?$expand=Items`)).body;
    expect(ticket).toMatchObject({ Number: res.body.number, SiteID: site, Status: "new" });
    expect(ticket.Items.map((i: { CiID: string }) => i.CiID)).toEqual([device]);
    expect((await voss.get(`${O}/Tickets(${res.body.id})`)).status).toBe(404);
  });
  test("fremde Geräte und Standorte sind nicht erreichbar und hinterlassen nichts", async () => {
    const count = async () => (await voss.get(`${O}/Tickets/$count`)).body;
    const old = await count();
    const device = (await mara.get(`${O}/ConfigurationItems?$select=ID&$top=1`)).body.value[0].ID;
    const site = (await mara.get(`${O}/Sites?$select=ID&$top=1`)).body.value[0].ID;
    expect((await voss.call("POST", "/api/v1/portal/tickets", { ...base, deviceIds: [device] })).status).toBe(422);
    expect((await voss.call("POST", "/api/v1/portal/tickets", { ...base, siteId: site })).status).toBe(422);
    expect(await count()).toBe(old);
  });
  test("Pflichtangaben, unbekannte Felder und fehlendes Recht", async () => {
    expect((await mara.call("POST", "/api/v1/portal/tickets", { ...base, title: "  " })).status).toBe(422);
    expect((await mara.call("POST", "/api/v1/portal/tickets", { ...base, type: "problem" })).status).toBe(400);
    expect((await billing.call("POST", "/api/v1/portal/tickets", base)).status).toBe(403);
    expect((await nord.call("POST", "/api/v1/portal/tickets", base)).status).toBe(403);
  });
});

describe("Portalbenutzer", () => {
  test("nur der Kunden-Admin, nur das eigene Unternehmen", async () => {
    for (const c of [jonas, billing]) {
      expect((await c.get(USERS)).status).toBe(403);
      expect((await c.call("POST", USERS, { email: "x@lindental.example", displayName: "X", roles: ["customer_contact"] })).status).toBe(403);
    }
    expect((await users(mara)).every((u) => u.email.endsWith("@lindental.example"))).toBe(true);
    expect((await users(voss)).map((u) => u.email)).toEqual(["h.voss@voss-partner.example"]);
    const list = (await mara.get(USERS)).body;
    expect(list.roles).toEqual(["customer_admin", "customer_approver", "customer_billing", "customer_contact", "customer_orderer"]);
    // Der mandantenweite Verwaltungsweg bleibt verschlossen
    expect((await mara.get("/api/v1/users")).status).toBe(403);
  });

  test("fremde und interne Zugänge sind nicht vorhanden (IDOR)", async () => {
    const maraId = (await member(mara, "mara@lindental.example")).id;
    const internal = (await sys.owner.query("SELECT m.id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email IN ('technik@nordlicht.example','inhaber@suedwind.example')")).rows;
    expect(internal).toHaveLength(2);
    for (const id of [maraId, ...internal.map((r) => r.id)]) {
      expect((await patch(voss, id, { active: false })).status).toBe(404);
      expect((await patch(voss, id, { roles: ["customer_contact"] })).status).toBe(404);
      expect((await voss.call("POST", `${USERS}/${id}/invite`)).status).toBe(404);
    }
    expect((await member(mara, "mara@lindental.example")).active).toBe(true);
  });

  test("Einladung führt ins Portal, legt nur diesen Kunden an und gilt einmal", async () => {
    const i = await invite(mara, ["customer_contact"]);
    expect(i.url).toBe(`http://localhost:3000/portal/#/invite/${i.token}`);
    expect(await member(mara, i.email)).toMatchObject({ pending: true, active: true, roles: ["customer_contact"] });
    expect((await accept(i.token)).statusCode).toBeLessThan(300);
    expect((await accept(i.token)).statusCode).toBeGreaterThanOrEqual(400);
    const client = await sys.login(i.email, PASSWORD);
    expect((await client.get("/api/v1/me")).body).toMatchObject({ external: true, partner: { name: "Bäckerei Lindental GmbH" }, roles: ["customer_contact"] });
    const { rows } = await sys.owner.query("SELECT actor_id FROM audit_event WHERE entity = 'membership' AND entity_id = $1", [i.id]);
    expect(rows[0].actor_id).toBe((await mara.get("/api/v1/me")).body.id);
  });

  test("keine Rechteausweitung: interne, unbekannte und eigene Rollen des Mandanten sind gesperrt", async () => {
    const jonasId = (await member(mara, "jonas@lindental.example")).id;
    for (const roles of [["owner"], ["technician"], ["customer_contact", "owner"], ["gibt-es-nicht"]]) {
      expect((await mara.call("POST", USERS, { email: "eve@lindental.example", displayName: "Eve", roles })).body.error.code).toBe("ROLE_ESCALATION");
      expect((await patch(mara, jonasId, { roles })).body.error.code).toBe("ROLE_ESCALATION");
    }
    expect((await member(mara, "jonas@lindental.example")).roles).toEqual(["customer_contact"]);
    expect((await sys.owner.query("SELECT 1 FROM app_user WHERE email = 'eve@lindental.example'")).rowCount).toBe(0);
    expect((await mara.call("POST", USERS, { email: "eve@lindental.example", displayName: "Eve", roles: ["customer_contact"], partnerId: jonasId })).status).toBe(400);
  });

  test("eine externe Rolle mit mehr Rechten ist weder vergebbar noch angreifbar", async () => {
    const tenant = (await mara.get("/api/v1/me")).body.tenant.id;
    const strong = await joined(mara, ["customer_contact"]);
    await sys.owner.query("INSERT INTO role (tenant_id, key, external, permissions) SELECT tenant_id, 'customer_plus', true, permissions || ARRAY['partner.write'] FROM role WHERE tenant_id = $1 AND key = 'customer_admin'", [tenant]);
    expect((await mara.get(USERS)).body.roles).not.toContain("customer_plus");
    await sys.owner.query("INSERT INTO membership_role (tenant_id, membership_id, role_id) SELECT $1, $2, id FROM role WHERE tenant_id = $1 AND key = 'customer_plus'", [tenant, strong.id]);
    expect((await patch(mara, strong.id, { active: false })).body.error.code).toBe("ROLE_ESCALATION");
    expect((await mara.call("POST", `${USERS}/${strong.id}/invite`)).body.error.code).toBe("ROLE_ESCALATION");
    await sys.owner.query("DELETE FROM membership_role WHERE role_id IN (SELECT id FROM role WHERE key = 'customer_plus')");
    await sys.owner.query("DELETE FROM role WHERE key = 'customer_plus'");
  });

  test("vorhandene Konten werden nicht übernommen und nicht verraten", async () => {
    const codes = [];
    for (const email of ["h.voss@voss-partner.example", "technik@nordlicht.example", "INHABER@suedwind.example", "jonas@lindental.example"]) {
      const res = await mara.call("POST", USERS, { email, displayName: "Fremd", roles: ["customer_contact"] });
      codes.push([res.status, res.body.error.code, res.body.error.details?.[0]?.code]);
    }
    expect(new Set(codes.map(String)).size).toBe(1);
    expect(codes[0]![0]).toBe(422);
    expect((await mara.call("POST", USERS, { email: "kein-at", displayName: " ", roles: ["customer_contact"] })).body.error.details).toHaveLength(2);
  });

  test("Ändern verlangt die aktuelle Version", async () => {
    const i = await invite(mara, ["customer_contact"]);
    const { version } = await member(mara, i.email);
    expect((await mara.call("PATCH", `${USERS}/${i.id}`, { active: false })).status).toBe(428);
    expect((await patch(mara, i.id, { roles: ["customer_billing"] }, String(version))).status).toBe(204);
    expect((await patch(mara, i.id, { active: false }, String(version))).status).toBe(412);
    expect(await member(mara, i.email)).toMatchObject({ active: true, roles: ["customer_billing"] });
  });

  test("Sperren beendet Sitzungen und entwertet offene Einladungen", async () => {
    const a = await joined(mara, ["customer_contact"]);
    expect((await a.client.get("/api/v1/me")).status).toBe(200);
    expect((await patch(mara, a.id, { active: false })).status).toBe(204);
    expect((await a.client.get("/api/v1/me")).status).toBe(401);
    await expect(sys.login(a.email, PASSWORD)).rejects.toThrow();
    const b = await invite(mara, ["customer_contact"]);
    await patch(mara, b.id, { active: false });
    expect((await accept(b.token)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await mara.call("POST", `${USERS}/${b.id}/invite`)).body.error.code).toBe("STATE_INVALID");
  });

  test("neuer Link entwertet den alten; für das eigene Konto gibt es keinen", async () => {
    const i = await invite(mara, ["customer_contact"]);
    const again = await mara.call("POST", `${USERS}/${i.id}/invite`);
    expect(again.status).toBe(200);
    expect((await accept(i.token)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await accept(again.body.inviteUrl.split("/invite/")[1])).statusCode).toBeLessThan(300);
    const own = (await users(mara)).find((u) => u.self)!;
    expect((await mara.call("POST", `${USERS}/${own.id}/invite`)).body.error.code).toBe("STATE_INVALID");
  });

  test("Einladen ist je Minute begrenzt", async () => {
    const tries = await Promise.all(Array.from({ length: 22 }, () => mara.call("POST", USERS, { email: "x", displayName: "x", roles: ["customer_contact"] }, { "x-forwarded-for": "10.8.0.1" })));
    expect(tries.filter((t) => t.status === 429)).toHaveLength(2);
  });

  test("ein Konto mit weiterem Mandanten lässt sich nicht über das Portal zurücksetzen", async () => {
    const i = await joined(mara, ["customer_contact"]);
    await sys.owner.query("INSERT INTO membership (tenant_id, user_id) SELECT t.id, u.id FROM tenant t, app_user u WHERE t.name LIKE 'S%dwind%' AND u.email = $1", [i.email]);
    expect((await mara.call("POST", `${USERS}/${i.id}/invite`)).body.error.code).toBe("USER_SHARED");
  });

  test("der letzte Kunden-Admin bleibt erhalten, eine offene Einladung zählt nicht", async () => {
    const own = (await users(voss)).find((u) => u.self)!;
    expect((await patch(voss, own.id, { active: false })).body.error.code).toBe("SELF_LOCKOUT");
    expect((await patch(voss, own.id, { roles: ["customer_contact"] })).body.error.code).toBe("LAST_CUSTOMER_ADMIN");
    const second = await voss.call("POST", USERS, { email: "zweite@voss-partner.example", displayName: "Zweite", roles: ["customer_admin"] });
    expect((await patch(voss, own.id, { roles: ["customer_contact"] })).body.error.code).toBe("LAST_CUSTOMER_ADMIN");
    expect((await users(voss)).find((u) => u.self)!.roles).toEqual(["customer_admin"]);
    await accept(second.body.inviteUrl.split("/invite/")[1]);
    expect((await patch(voss, own.id, { roles: ["customer_contact"] })).status).toBe(204);
    expect((await voss.get(USERS)).status).toBe(403); // wirkt sofort
  });

  test("zwei Kunden-Admins können sich nicht gleichzeitig gegenseitig entfernen", async () => {
    const b = await joined(mara, ["customer_admin"]);
    const maraId = (await member(mara, "mara@lindental.example")).id;
    const [x, y] = await Promise.all([patch(mara, b.id, { roles: ["customer_contact"] }), patch(b.client, maraId, { roles: ["customer_contact"] })]);
    expect([x.status, y.status].sort()).toEqual([204, 403]);
    const left = await sys.owner.query(
      "SELECT u.email FROM membership m JOIN app_user u ON u.id = m.user_id JOIN membership_role mr ON mr.membership_id = m.id JOIN role r ON r.id = mr.role_id WHERE m.id = ANY($1::uuid[]) AND r.key = 'customer_admin'", [[maraId, b.id]]);
    expect(left.rowCount).toBe(1);
    // Wer gewinnt, ist offen: Unterlag Mara, gibt der andere ihr die Rolle für die folgenden Tests zurück
    if (y.status === 204) expect((await patch(b.client, maraId, { roles: ["customer_admin"] })).status).toBe(204);
    expect((await mara.get(USERS)).status).toBe(200);
  });
});

test("Links für Kunden führen ins Portal, auch bei Einladung durch das Team", async () => {
  const partner = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Kanzlei')&$select=ID`)).body.value[0].ID;
  const role = (await nord.get("/api/v1/roles")).body.value.find((r: { key: string }) => r.key === "customer_contact").id;
  const res = await nord.call("POST", "/api/v1/users", { email: "team-einladung@voss-partner.example", displayName: "Eingeladen", roleIds: [role], partnerId: partner });
  expect(res.body.inviteUrl).toContain("/portal/#/invite/");
});

test("Lange Listen kommen seitenweise: jede Seite schließt an, nichts fehlt und nichts steht doppelt", async () => {
  const mara = await sys.login("mara@lindental.example");
  const own = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].id;
  // 230 Rechnungen: Kopien eines echten Belegs an den Triggern vorbei, nur für die Mengenprüfung
  await sys.owner.query("ALTER TABLE invoice DISABLE TRIGGER USER");
  await sys.owner.query(`INSERT INTO invoice SELECT (jsonb_populate_record(NULL::invoice, to_jsonb(i) || jsonb_build_object('id', gen_random_uuid(), 'number', 'ALT-' || lpad(n::text, 4, '0')))).*
    FROM (SELECT * FROM invoice WHERE partner_id = $1 AND status = 'issued' ORDER BY number LIMIT 1) i, generate_series(1, 230) n`, [own]);
  await sys.owner.query("ALTER TABLE invoice ENABLE TRIGGER USER");
  const seen: string[] = [];
  for (let more = true, pages = 0; more; pages++) {
    const page = (await billing.get(`/api/v1/portal/invoices?skip=${seen.length}`)).body as { value: { id: string }[]; more: boolean };
    expect(page.value.length).toBeLessThanOrEqual(100);
    expect(pages).toBeLessThan(5);
    seen.push(...page.value.map((x) => x.id)); more = page.more;
  }
  const total = (await sys.owner.query("SELECT count(*)::int AS n FROM invoice WHERE partner_id = $1 AND status = 'issued'", [own])).rows[0].n;
  expect(total).toBeGreaterThan(230);
  expect([seen.length, new Set(seen).size]).toEqual([total, total]);

  for (const path of ["portal/quotes", "portal/deliveries", "portal/repairs", "portal/projects", "catalog/orders"]) {
    const all = (await mara.get(`/api/v1/${path}`)).body as { value: { id: string }[]; more: boolean }, rest = (await mara.get(`/api/v1/${path}?skip=1`)).body as typeof all;
    expect([path, all.more, rest.value.map((x) => x.id)]).toEqual([path, false, all.value.slice(1).map((x) => x.id)]);
    expect([path, (await mara.get(`/api/v1/${path}?skip=-1`)).status]).toEqual([path, 400]);
  }
});
