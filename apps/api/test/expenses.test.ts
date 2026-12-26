import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem, books: TestClient, tech: TestClient, sued: TestClient, tenant: string, person: string, count = 0;
const E = "/api/v1/finance/expenses", today = localDay(Date.now(), "Europe/Berlin");
const code = (r: { body: { error: { code: string; details?: { code: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
/** Beleg, wie ihn die App einreicht; die Werte hat der Server gelesen */
const receipt = async (amount: string | null, more: Record<string, unknown> = {}) => {
  const row = { tenant_id: tenant, number: `BT-${++count}`, file_name: "beleg.png", mime_type: "image/png", size_bytes: 10, sha256: String(count).padStart(64, "0"), storage: "local", storage_key: `t/${count}`, scan_status: "unscanned", read_state: "done", direction: "out", amount, receipt_date: today, seller: "Baumarkt", paid_with: "private", submitted_by: person, ...more }, keys = Object.keys(row);
  return (await sys.owner.query(`INSERT INTO receipt (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(row))).rows[0].id as string;
};
const refund = (items: { receiptId: string; amount: string }[], more: object = {}, who = books) => who.call("POST", E, { userId: person, paidOn: today, method: "transfer", items, ...more });
const mine = async () => (await books.get(E)).body.people.find((p: { userId: string }) => p.userId === person);

beforeAll(async () => {
  sys = await startTestSystem();
  [books, tech, sued] = await Promise.all(["buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.user_id, m.tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'technik@nordlicht.example'")).rows[0];
  person = m.user_id; tenant = m.tenant_id;
}, 60_000);
afterAll(() => sys?.stop());

test("Offene Auslagen je Person erstatten; jeder Beleg zählt nur einmal", async () => {
  const a = await receipt("12.30"), b = await receipt("7.70"), c = await receipt(null);
  await receipt("99.00", { paid_with: "company" });
  expect(await mine()).toMatchObject({ total: "20.00", unread: 1, receipts: [{ id: a }, { id: b }, { id: c }] });
  const done = await refund([{ receiptId: a, amount: "12.30" }, { receiptId: c, amount: "5.00" }], { note: "Sammelüberweisung" });
  expect(done).toMatchObject({ status: 201, body: { total: "17.30" } });
  expect(await mine()).toMatchObject({ total: "7.70", receipts: [{ id: b }] });
  expect(code(await refund([{ receiptId: a, amount: "12.30" }]))).toBe("EXPENSE_TAKEN");
  expect(code(await refund([{ receiptId: b, amount: "1.00" }, { receiptId: b, amount: "1.00" }]))).toBe("EXPENSE_TAKEN");
  // Zwei gleichzeitige Erstattungen: genau eine gewinnt
  expect((await Promise.all([refund([{ receiptId: b, amount: "7.70" }]), refund([{ receiptId: b, amount: "7.70" }])])).map((r) => r.status).sort()).toEqual([201, 409]);
  expect(await mine()).toBeUndefined();
  await sys.worker.drain();
  // Die Person erfährt es und sieht es an ihren Belegen
  expect((await tech.get("/api/v1/notifications")).body.value).toContainEqual(expect.objectContaining({ event: "expense_refund", data: expect.objectContaining({ total: "17.30" }) }));
  expect((await tech.call("GET", "/api/v1/mobile/snapshot")).body.receipts.find((r: { id: string }) => r.id === a).refundedOn).toBe(today);
  // Rücknahme öffnet die Belege wieder, die Erstattung bleibt lesbar
  expect((await books.call("POST", `${E}/${done.body.id}/withdraw`, { reason: "Falscher Betrag" })).status).toBe(204);
  expect((await books.call("POST", `${E}/${done.body.id}/withdraw`, { reason: "Falscher Betrag" })).status).toBe(409);
  expect((await mine()).receipts.map((r: { id: string }) => r.id)).toEqual([a, c]);
  expect((await books.get(E)).body.refunds.find((r: { id: string }) => r.id === done.body.id)).toMatchObject({ withdrawnReason: "Falscher Betrag", receipts: expect.any(Array) });
  await expect(sys.owner.query("UPDATE expense_refund SET total = 1")).rejects.toThrow(/unveränderlich/);
});

test("Prüfungen: Datum, Betrag, fremde Belege, Rechte und Mandanten", async () => {
  const a = await receipt("10.00"), other = await receipt("10.00", { submitted_by: (await sys.owner.query("SELECT user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'buchhaltung@nordlicht.example'")).rows[0].user_id });
  expect(code(await refund([{ receiptId: a, amount: "10.00" }], { paidOn: addDays(today, 1) }))).toBe("INVALID_VALUE");
  expect(code(await refund([{ receiptId: a, amount: "0.00" }]))).toBe("INVALID_VALUE");
  expect(code(await refund([{ receiptId: other, amount: "10.00" }]))).toBe("EXPENSE_TAKEN");
  expect((await refund([{ receiptId: a, amount: "10.00" }], {}, tech)).status).toBe(403);
  expect((await refund([{ receiptId: a, amount: "10.00" }], {}, sued)).status).toBe(409);
  expect((await tech.get(E)).status).toBe(403);
  // Erstattet heißt: nicht mehr verwerfen
  expect((await refund([{ receiptId: a, amount: "9.00" }])).status).toBe(201);
  expect(code(await books.call("POST", `/api/v1/finance/receipts/${a}/discard`, { reason: "Doppelt" }, { "if-match": "*" }))).toBe("EXPENSE_REFUNDED");
});
