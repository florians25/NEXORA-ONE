import { addDays, addMonths, localDay } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let accounting: TestClient, technician: TestClient, other: TestClient, customer: TestClient, bank: string;
const today = localDay(Date.now(), "Europe/Berlin"), F = "/api/v1/finance", L = `${F}/ledger`, Q = `${F}/quick-booking`, IBAN = "DE75512108001245126199";
const from = addMonths(`${today.slice(0, 7)}-01`, -6), all = `from=${from}&to=${today}`;
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const code = (r: { body: { error: { code: string; details?: { code: string; target: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
type Tx = { id: string; version: number; amount: string; purpose: string; similar: boolean; proposal: Record<string, unknown> | null };
type Recent = { id: string; version: number; purpose: string; auto: boolean; ruleName: string | null; entryId: string | null; documents: string | null; account: string | null };
const view = async () => (await accounting.get(Q)).body as { version: number; active: boolean; auto: boolean; value: Tx[]; recent: Recent[] };
const open = async (purpose: string) => (await view()).value.find((t) => t.purpose === purpose);
const booked = async (purpose: string) => (await view()).recent.find((t) => t.purpose === purpose);
const accountId = async (number: string) => ((await accounting.get(`${L}/choices`)).body.accounts as { id: string; number: string }[]).find((a) => a.number === number)!.id;
let n = 0;
/** Kontoauszug als CSV; jede Zeile: Betrag, Gegenseite, Zweck, IBAN */
async function statement(rows: [string, string, string, string?][], day = today) {
  const de = day.split("-").reverse().join(".");
  const text = ["Buchungstag;Wertstellung;Name Zahlungsbeteiligter;IBAN Zahlungsbeteiligter;Verwendungszweck;Betrag;Waehrung", ...rows.map(([amount, name, purpose, iban]) => [de, de, name, iban ?? "", purpose, amount.replace(".", ","), "EUR"].join(";"))].join("\n");
  const r = await accounting.raw("POST", `${F}/bank-accounts/${bank}/statements?fileName=auszug-${++n}.csv`, { payload: Buffer.from(text), headers: { "content-type": "application/octet-stream" } });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { created: number; booked: number };
}

beforeAll(async () => {
  sys = await startTestSystem();
  [accounting, technician, other, customer] = await Promise.all(["buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient];
  bank = (await accounting.get(`${F}/settings`)).body.bankAccounts[0].id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys.stop());

test("Ohne Buchführung: Belege werden erkannt, ein Konto lässt sich nicht bebuchen", async () => {
  await statement([["-9.99", "Cloudhaus", "Ohne Journal"]]);
  expect(await view()).toMatchObject({ active: false, auto: false });
  const t = (await open("Ohne Journal"))!;
  expect(t.proposal).toBeNull();
  expect(code(await accounting.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: bank }, etag(t)))).toBe("LEDGER_OFF");
  const s = (await accounting.get(`${F}/settings`)).body.settings;
  expect((await accounting.call("POST", `${L}/activate`, { chart: "SKR03", from }, etag(s))).status).toBe(204);
  await sys.worker.drain();
});

test("Umsatz mit Vorsteuer buchen, stornieren und neu buchen; der nächste folgt als Vorschlag", async () => {
  await statement([["-119.00", "Bürowelt GmbH", "Toner", IBAN]]);
  const t = (await open("Toner"))!, office = await accountId("4930");
  expect((await accounting.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: office })).status).toBe(428);
  const r = await accounting.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: office, taxKey: "input_19" }, etag(t));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const e = (await accounting.get(`${L}/journal/${r.body.id}`)).body;
  expect(e).toMatchObject({ source: "bank", text: "Bürowelt GmbH: Toner", reversible: false });
  expect(e.lines.map((l: { account: string; debit: string; credit: string }) => [l.account, l.debit, l.credit])).toEqual([["4930", "100.00", "0.00"], ["1576", "19.00", "0.00"], ["1200", "0.00", "119.00"]]);
  // Zweiter Klick trifft auf den erledigten Umsatz
  const done = (await booked("Toner"))!;
  expect(code(await accounting.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: office }, etag(done)))).toBe("BANK_TRANSACTION_DONE");
  expect((await accounting.call("POST", `${F}/bank-transactions/${t.id}/unbook`, undefined, etag(done))).status).toBe(204);
  const again = (await open("Toner"))!;
  expect((await accounting.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: office, taxKey: "input_19", text: "Toner Drucker" }, etag(again))).status).toBe(201);
  expect((await accounting.get(`${L}/balances?${all}`)).body.value.find((b: { number: string }) => b.number === "4930").closing).toBe("100.00");

  await statement([["-23.80", "Buerowelt", "Papier", IBAN], ["23.80", "Buerowelt", "Gutschrift Papier", IBAN]]);
  expect((await open("Papier"))!.proposal).toMatchObject({ kind: "history", sure: false, accountId: office, taxKey: "input_19" });
  expect((await open("Gutschrift Papier"))!.proposal).toBeNull();
  // Ein Vorschlag aus der Vergangenheit wird nie selbsttätig gebucht
  expect((await accounting.call("POST", `${Q}/run`)).body).toMatchObject({ booked: 0 });
});

test("Regeln: Pflichtangaben, Vorschlag oder selbsttätig, Verlauf bleibt nach dem Löschen", async () => {
  const phone = await accountId("4920"), body = { name: "Telefon", direction: "out", accountId: phone, taxKey: "input_19" };
  const issue = async (x: object) => { const r = await accounting.call("POST", `${Q}/rules`, { ...body, ...x }); return [r.status, r.body.error?.details?.[0]?.target, code(r)]; };
  expect(await issue({})).toEqual([422, "counterparty", "BOOKING_RULE_CONDITION"]);
  // Die IBAN wird nicht geprüft; hier scheitert erst der Betrag
  expect(await issue({ iban: "DE00", amountMin: "10.00", amountMax: "5.00" })).toEqual([422, "amountMax", "INVALID_VALUE"]);
  expect(await issue({ counterparty: "Funk", amountMin: "10.00", amountMax: "5.00" })).toEqual([422, "amountMax", "INVALID_VALUE"]);
  expect(await issue({ counterparty: "Funk", accountId: await accountId("1400") })).toEqual([422, "accountId", "REFERENCE_INVALID"]);
  expect(await issue({ counterparty: "Funk", accountId: await accountId("8400") })).toEqual([422, "taxKey", "TAX_KEY_ACCOUNT"]);
  const rule = (await accounting.call("POST", `${Q}/rules`, { ...body, counterparty: "Funknetz", text: "Mobilfunk" })).body;
  expect(rule).toMatchObject({ auto: false, active: true, account: "4920", uses: 0 });

  await statement([["-59.50", "Funknetz AG", "Rechnung Juni"], ["-59.50", "Funknetz AG", "Rechnung Juli"]]);
  expect((await open("Rechnung Juni"))!.proposal).toMatchObject({ kind: "rule", sure: false, ruleName: "Telefon" });
  expect((await accounting.call("POST", `${Q}/run`)).body.booked).toBe(0);
  expect((await accounting.call("PUT", `${Q}/rules/${rule.id}`, { ...body, counterparty: "Funknetz", auto: true })).status).toBe(428);
  expect((await accounting.call("PUT", `${Q}/rules/${rule.id}`, { ...body, counterparty: "Funknetz", text: "Mobilfunk", auto: true }, etag(rule))).body).toMatchObject({ auto: true });
  expect((await accounting.call("POST", `${Q}/run`)).body).toEqual({ assigned: 0, booked: 2, failed: [] });
  expect(await booked("Rechnung Juli")).toMatchObject({ auto: true, ruleName: "Telefon", account: "4920" });
  expect((await accounting.get(`${Q}/rules`)).body.value[0].uses).toBe(2);
  const now = (await accounting.get(`${Q}/rules`)).body.value[0];
  expect((await accounting.call("DELETE", `${Q}/rules/${now.id}`, undefined, etag(now))).status).toBe(204);
  expect(await booked("Rechnung Juli")).toMatchObject({ auto: true, ruleName: null, account: "4920" });
});

test("Selbsttätig nach dem Einlesen: eindeutige Rechnung und Regel ja, Mehrdeutiges und Doppeltes nein", async () => {
  const item = (await accounting.get(`${F}/open-items?side=receivable`)).body.value.find((i: { open: string; number: string }) => Number(i.open) > 1);
  await accounting.call("POST", `${Q}/rules`, { name: "Alles vom Kunden", direction: "in", counterparty: "Kundschaft", accountId: await accountId("2700"), auto: true });
  let s = await view();
  expect((await accounting.call("PATCH", Q, { auto: true })).status).toBe(428);
  expect((await accounting.call("PATCH", Q, { auto: true }, etag(s))).status).toBe(204);
  const short = (Number(item.open) - 1).toFixed(2);
  const r = await statement([[short, "Kundschaft", `Teil ${item.number}`], [item.open, "Kundschaft", `Zahlung ${item.number}`], ["7.00", "Kundschaft", "Sonstiges"], ["8.00", "Fremde", "Unbekannt"]]);
  expect(r).toMatchObject({ created: 4, booked: 2 });
  expect(await booked(`Zahlung ${item.number}`)).toMatchObject({ auto: true, documents: item.number, entryId: null });
  expect(await booked("Sonstiges")).toMatchObject({ auto: true, account: "2700" });
  // Der Teilbetrag nannte die Rechnung: Die Regel durfte ihn nicht als Ertrag buchen
  expect(await open(`Teil ${item.number}`)).toBeDefined();
  // Zahlung zu einem Beleg löst die Zahlungsliste, nicht diese Maske
  const paid = (await booked(`Zahlung ${item.number}`))!;
  expect(code(await accounting.call("POST", `${F}/bank-transactions/${paid.id}/unbook`, undefined, etag(paid)))).toBe("JOURNAL_SOURCE");
  await statement([[item.open, "Kundschaft", `Nochmal ${item.number}`]]);
  expect((await open(`Nochmal ${item.number}`))!.proposal).toMatchObject({ kind: "rule", sure: false });
  // Vor dem Beginn der Buchführung scheitert nur dieser Umsatz
  const early = await statement([["6.00", "Kundschaft", "Zu früh"]], addDays(from, -10));
  expect(early).toMatchObject({ created: 1, booked: 0 });
  expect((await accounting.call("POST", `${Q}/run`)).body.failed).toMatchObject([{ code: "LEDGER_OFF" }]);
  s = await view();
  expect((await accounting.call("PATCH", Q, { auto: false }, etag(s))).status).toBe(204);
  expect(await statement([["5.00", "Kundschaft", "Später"]])).toMatchObject({ booked: 0 });
});

test("Rechte und Mandanten", async () => {
  for (const c of [technician, customer]) for (const url of [Q, `${Q}/rules`]) expect((await c.get(url)).status).toBe(403);
  const t = (await view()).value[0]!, r = (await accounting.get(`${Q}/rules`)).body.value[0];
  expect((await technician.call("POST", `${Q}/run`)).status).toBe(403);
  expect((await other.call("POST", `${F}/bank-transactions/${t.id}/book`, { accountId: r.accountId }, etag(t))).status).toBe(404);
  expect((await other.call("DELETE", `${Q}/rules/${r.id}`, undefined, etag(r))).status).toBe(404);
  expect((await other.get(`${Q}/rules`)).body.value).toEqual([]);
});
