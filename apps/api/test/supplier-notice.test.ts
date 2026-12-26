import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem, owner: TestClient, other: TestClient, technician: TestClient, supplier: string, tenant: string;
const R = "/api/v1/purchase/orders", N = "/api/v1/supplier-notice", any = { "if-match": "*" }, today = localDay(Date.now(), "Europe/Berlin");
const guest = (path: string, body: object) => sys.app.inject({ method: "POST", url: `${N}/${path}`, payload: body }).then((r) => ({ status: r.statusCode, body: r.json() }));
const code = (r: { body: { error: { code: string; details?: { code: string; target: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
const place = async (quantity = "10") => {
  const { id } = (await owner.call("POST", R, { supplierId: supplier, items: [{ name: "Kabel", quantity, unitPrice: "4.44", unit: "Stück" }, { name: "Dose", quantity: "2", unitPrice: "1.23", unit: "Stück" }] })).body;
  await owner.call("POST", `${R}/${id}/submit`, {}, any); await owner.call("POST", `${R}/${id}/order`, {}, any);
  const o = (await owner.get(`${R}/${id}`)).body;
  expect(o.status).toBe("ordered");
  return o as { id: string; items: { id: string }[]; number: string };
};
const link = async (id: string) => { const r = await owner.call("POST", `${R}/${id}/supplier-link`, {}); expect(r.status, JSON.stringify(r.body)).toBe(200); return (r.body.url as string).split("/").pop()!; };

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, other, technician] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  const p = (await sys.owner.query("SELECT id, tenant_id FROM business_partner WHERE name = 'Alpen Distribution GmbH'")).rows[0];
  supplier = p.id; tenant = p.tenant_id;
}, 60_000);
afterAll(() => sys?.stop());

test("Lieferant sieht Positionen ohne Preise und meldet eine Teillieferung; daraus wird eine Anlieferung", async () => {
  const o = await place(), token = await link(o.id);
  expect(await link(o.id)).toBe(token); // wieder derselbe Link
  const seen = await guest("open", { token });
  expect(seen.status).toBe(200);
  expect(seen.body).toMatchObject({ number: o.number, open: true, reported: [], items: [{ name: "Kabel", free: "10.000", unit: "Stück" }, { name: "Dose" }] });
  expect(JSON.stringify(seen.body)).not.toMatch(/4\.44|price|net/i);

  const report = { token, reportId: randomUUID(), expectedOn: addDays(today, 3), supplierNote: "LS-1", carrier: "Spedition", trackingNumber: "T1", packages: 2, items: [{ orderItemId: o.items[0]!.id, quantity: "6" }] };
  const first = await guest("report", report);
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  expect((await guest("report", report)).body).toEqual(first.body); // doppelt gesendet zählt einmal
  const after = (await owner.get(`${R}/${o.id}`)).body;
  expect(after.inbound).toHaveLength(1);
  expect(after.inbound[0]).toMatchObject({ number: first.body.number, status: "announced", reported: true, supplierNote: "LS-1", expectedOn: addDays(today, 3) });
  expect((await owner.get(`/api/v1/purchase/inbound/${after.inbound[0].id}`)).body).toMatchObject({ reported: true, packages: 2, items: [{ quantity: "6.000" }] });
  expect((await guest("open", { token })).body).toMatchObject({ reported: [{ number: first.body.number, received: false }], items: [{ free: "4.000" }, { free: "2.000" }] });
  // Kein Bestand, aber ein Hinweis ans Lager
  expect((await owner.get("/api/v1/notifications")).body.value).toContainEqual(expect.objectContaining({ event: "supplier_notice", data: expect.objectContaining({ route: `stock/inbound/${after.inbound[0].id}`, title: o.number }) }));
  expect(code(await guest("report", { ...report, reportId: randomUUID(), items: [{ orderItemId: o.items[0]!.id, quantity: "5" }] }))).toBe("QUANTITY_EXCEEDED");
  expect(code(await guest("report", { ...report, reportId: randomUUID(), expectedOn: addDays(today, -1) }))).toBe("INVALID_VALUE");
});

test("Fremde Positionen, falsche, zurückgezogene und geschlossene Links", async () => {
  const [a, b] = [await place(), await place()], token = await link(a.id), report = { token, reportId: randomUUID(), expectedOn: today, items: [{ orderItemId: b.items[0]!.id, quantity: "1" }] };
  expect(code(await guest("report", report))).toBe("REFERENCE_INVALID");
  expect((await guest("open", { token: "x".repeat(43) })).status).toBe(404);
  expect((await owner.call("POST", `${R}/${a.id}/supplier-link/withdraw`, {})).status).toBe(204);
  expect(code(await guest("open", { token }))).toBe("LINK_INVALID");
  const next = await link(a.id);
  expect(next).not.toBe(token);
  await owner.call("POST", `${R}/${a.id}/close-items`, { reason: "Entfällt" }, any);
  const closed = await guest("open", { token: next });
  expect(closed.body).toMatchObject({ open: false, items: [] });
  expect(code(await guest("report", { ...report, token: next, items: [{ orderItemId: a.items[0]!.id, quantity: "1" }] }))).toBe("SUPPLIER_ORDER_CLOSED");
  expect((await owner.call("POST", `${R}/${a.id}/supplier-link`, {})).status).toBe(409);
  // Rechte und Mandanten; die Prüfsumme steht nicht im Änderungsprotokoll
  expect([(await technician.call("POST", `${R}/${b.id}/supplier-link`, {})).status, (await other.call("POST", `${R}/${b.id}/supplier-link`, {})).status]).toEqual([403, 404]);
  const audit = await sys.owner.query("SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1 AND row_to_json(audit_event)::text ~ (SELECT token_hash FROM supplier_link LIMIT 1)", [tenant]);
  expect(audit.rows[0].n).toBe(0);
});

test("Bestellung per E-Mail nimmt den Link auf Wunsch mit", async () => {
  const o = await place(), mail = async (noticeLink: boolean) => { const r = await owner.call("POST", `${R}/${o.id}/mail`, { operationId: randomUUID(), recipient: "einkauf@alpen.example", message: "Bitte prüfen", noticeLink }, any); expect(r.status, JSON.stringify(r.body)).toBe(200); return (await sys.owner.query("SELECT * FROM mail_outbound WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1", [tenant])).rows[0]; };
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await owner.get("/api/v1/communication/settings")).body, C = "/api/v1/communication/settings";
  const set = await owner.call("PUT", C, { ...current, mode: "record", fromName: "Nordlicht", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpPort: 25, smtpSecurity: "none" }, { "if-match": `W/"${version}"` });
  expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  expect(JSON.stringify(await mail(false))).not.toContain("/delivery/");
  expect(JSON.stringify(await mail(true))).toContain(`/portal/#/delivery/${await link(o.id)}`);
});
