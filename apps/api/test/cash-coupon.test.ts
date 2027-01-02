import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";
import { startTseDouble } from "./tse-double.ts";

// Werbetexte und Coupons auf dem Bon: pflegen, drucken, an der Kasse einlösen

/* eslint-disable @typescript-eslint/no-explicit-any */
const C = "/api/v1/cash", A = `${C}/coupons`, today = localDay(Date.now(), "Europe/Berlin"), month = { printFrom: today, printTo: addDays(today, 30) };
let sys: TestSystem, tse: Awaited<ReturnType<typeof startTseDouble>>, owner: TestClient, till: TestClient, other: TestClient, tenant: string, live: string, training: string, cable: string, mouse: string, group: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const put = (register: string, kind: string, body: object, id: string = randomUUID()) => till.call("PUT", `${C}/registers/${register}/receipts/${id}/${kind}`, body);
const sale = async (body: object, register = live) => { const r = await put(register, "sale", { payment: "cash", ...body }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const look = async (body: object, registerId = live) => till.call("POST", `${C}/preview`, { ...body, registerId });
const of = (productId: string, quantity = "1") => ({ items: [{ productId, quantity }] });
const paper = async (id: string, path = "receipts") => (await till.get(`${C}/${path}/${id}/print`)).body.lines.map((l: any) => `${l.text ?? l.barcode?.text ?? ""}${l.right ? ` ${l.right}` : ""}`).join("\n") as string;
const create = async (body: object) => { const r = await owner.call("POST", A, body); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body; };
const stop = async (id: string, status = "ended") => { const v = (await owner.get(`${A}/${id}`)).body; return owner.call("POST", `${A}/${id}/status`, { status }, { "if-match": `W/"${v.version}"` }); };
const printed = async (receipt: string) => (await sys.owner.query("SELECT code FROM cash_coupon_print WHERE receipt_id = $1 AND code IS NOT NULL", [receipt])).rows.map((r) => r.code as string);

beforeAll(async () => {
  tse = await startTseDouble();
  sys = await startTestSystem({ config: { tseUrl: tse.url, outboundPrivateHosts: new Set([tse.host]) } });
  [owner, till, other] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  const parent = (await one("INSERT INTO product_group (tenant_id, name) VALUES ($1, 'Zubehör C') RETURNING id", tenant)).id;
  group = parent;
  const child = (await one("INSERT INTO product_group (tenant_id, name, parent_id) VALUES ($1, 'Mäuse C', $2) RETURNING id", tenant, parent)).id;
  const product = async (number: string, price: string, groupId: string | null) => (await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class, stocked, group_id) VALUES ($1, $2, $3, 'goods', 'Stück', 'C62', $4, 'standard', false, $5) RETURNING id", tenant, number, `Laden ${number}`, price, groupId)).id as string;
  [cable, mouse] = [await product("C-KABEL", "100.00", null), await product("C-MAUS", "50.00", child)];
  tse.state.environment = "LIVE";
  live = (await owner.call("POST", `${C}/registers`, { code: "K1", name: "Theke" })).body.id;
  training = (await owner.call("POST", `${C}/registers`, { code: "K9", name: "Übung" })).body.id;
  await owner.call("POST", `${C}/registers/${live}/tse`, { key: "schluessel-1", secret: "geheim-1234" });
  await owner.call("POST", `${C}/registers/${live}/live`);
  for (const r of [live, training]) { await till.call("POST", `${C}/registers/${r}/open`); await put(r, "movement", { type: "transit_in", amount: "500" }); }
}, 60_000);
afterAll(async () => { await sys?.stop(); await tse?.stop(); });

describe("Pflege", () => {
  test("Eingaben werden geprüft, Verkäufer dürfen ansehen, aber nicht pflegen", async () => {
    const base = { kind: "coupon", title: "Test", percent: "10", validDays: 30 }, bad = async (b: object) => code(await owner.call("POST", A, { ...base, ...b }));
    expect(await bad({ title: " " })).toBe("REQUIRED");
    expect(await bad({ amount: "5" })).toBe("INVALID_VALUE");
    expect(await bad({ percent: null, amount: "5", minimum: "4" })).toBe("CASH_COUPON_MINIMUM_LOW");
    expect(await bad({ percent: "101" })).toBe("INVALID_VALUE");
    expect(await bad({ singleUse: false, code: "12", validDays: null, validTo: addDays(today, 9) })).toBe("CASH_COUPON_CODE_FORMAT");
    expect(await bad({ validDays: null, validTo: addDays(today, 5), ...month })).toBe("CASH_COUPON_ENDS_EARLY");
    expect(code(await owner.call("POST", A, { kind: "advert", title: "Ohne Zeitraum" }))).toBe("REQUIRED");
    expect((await till.call("POST", A, base)).status).toBe(403);
    expect((await till.get(A)).status).toBe(200);
  });
  test("Löschen und frei ändern nur, solange nichts ausgegeben ist; fremde Mandanten sehen nichts", async () => {
    const v = await create({ kind: "coupon", title: "Entwurf", percent: "5", validDays: 10 }), tag = (x: any) => ({ "if-match": `W/"${x.version}"` });
    expect(code(await owner.call("PATCH", `${A}/${v.id}`, { percent: "7" }, { "if-match": 'W/"99"' }))).toBe("CONFLICT_VERSION");
    const next = (await owner.call("PATCH", `${A}/${v.id}`, { percent: "7" }, tag(v))).body;
    expect(next).toMatchObject({ percent: "7.00", fixed: false });
    expect((await other.get(`${A}/${v.id}`)).status).toBe(404);
    const out = (await owner.call("POST", `${A}/${v.id}/hand-out`)).body;
    expect((await owner.get(`${C}/coupon-prints/${out.id}/print`)).body.lines.map((l: any) => l.text).join("\n")).toContain("7 % Rabatt");
    const now = (await owner.get(`${A}/${v.id}`)).body;
    expect(now).toMatchObject({ fixed: true, printed: 1, used: 0 });
    expect(code(await owner.call("PATCH", `${A}/${v.id}`, { percent: "8" }, tag(now)))).toBe("CASH_COUPON_FIXED");
    expect(code(await owner.call("DELETE", `${A}/${v.id}`, undefined, tag(now)))).toBe("CASH_COUPON_FIXED");
    expect((await owner.call("PATCH", `${A}/${v.id}`, { title: "Neuer Titel" }, tag(now))).status).toBe(200);
    const gone = await create({ kind: "coupon", title: "Weg", percent: "5", validDays: 10 });
    expect((await owner.call("DELETE", `${A}/${gone.id}`, undefined, tag(gone))).status).toBe(204);
  });
});

describe("Bon und Einlösung", () => {
  let coupon: any, advert: any, first: any, ticket: string;
  test("Der Bon trägt Werbetext und Coupon; ein Nachdruck zeigt dasselbe, auch nach einer Textänderung", async () => {
    advert = await create({ kind: "advert", title: "Werkstatt im Haus", text: "Wir reparieren Notebooks.\nBitte fragen Sie.", ...month });
    coupon = await create({ kind: "coupon", title: "Danke für Ihren Einkauf", percent: "10", minimum: "50", validDays: 60, ...month, printMinimum: "100" });
    expect(await printed((await sale(of(mouse))).id)).toEqual([]);
    first = await sale(of(cable));
    expect(first).toMatchObject({ gross: "119.00", coupon: null, coupons: 1 });
    [ticket] = await printed(first.id) as [string];
    expect(ticket).toMatch(/^97\d{14}$/);
    const text = await paper(first.id);
    for (const part of ["Werkstatt im Haus\nWir reparieren Notebooks.\nBitte fragen Sie.", "hier abtrennen", "10 % Rabatt", "ab 50,00 EUR Einkaufswert", "einmal einlösbar", `Gültig bis ${addDays(today, 60).split("-").reverse().join(".")}`, ticket]) expect(text).toContain(part);
    expect(text.indexOf(`K1-${first.number}`)).toBeLessThan(text.indexOf("hier abtrennen"));
    await owner.call("PATCH", `${A}/${advert.id}`, { title: "Anderer Text" }, { "if-match": `W/"${(await owner.get(`${A}/${advert.id}`)).body.version}"` });
    expect(await paper(first.id)).toBe(text);
    for (const format of ["pdf", "escpos&width=58"]) expect((await till.raw("GET", `${C}/receipts/${first.id}/print?format=${format}`)).statusCode).toBe(200);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE changes::text LIKE '%' || $1 || '%'", ticket)).n).toBe(0);
  });
  test("Unter dem Bon oder nach dem Schnitt als eigener Zettel, je nach Kasse", async () => {
    const lines = async () => (await till.get(`${C}/receipts/${first.id}/print`)).body.lines as any[], cuts = async () => ((await till.raw("GET", `${C}/receipts/${first.id}/print?format=escpos`)).rawPayload.toString("latin1").split("\x1dVB\0").length - 1);
    const pages = async () => ((await till.raw("GET", `${C}/receipts/${first.id}/print?format=pdf`)).rawPayload.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
    const setting = async (couponCut: boolean) => { const r = (await owner.get(`${C}/registers/${live}`)).body; return owner.call("PATCH", `${C}/registers/${live}`, { couponCut }, { "if-match": `W/"${r.version}"` }); };
    expect((await lines()).some((l) => l.cut)).toBe(false); expect([await cuts(), await pages()]).toEqual([1, 1]);
    expect((await setting(true)).body.couponCut).toBe(true);
    const apart = await lines(), at = apart.findIndex((l) => l.cut);
    // Der Zettel trägt einen eigenen Kopf und den Code, der Beleg davor ist vollständig
    expect(apart.some((l) => l.text?.includes("hier abtrennen"))).toBe(false); expect(apart.slice(0, at).some((l) => l.barcode?.text === `K1-${first.number}`)).toBe(true);
    expect(apart.slice(at + 1).find((l) => l.barcode)?.barcode.text.replace(/\s/g, "")).toBe(ticket); expect(apart[at + 1]).toEqual(apart[0]);
    expect([await cuts(), await pages()]).toEqual([2, 2]);
    // Zurückgestellt steht der Coupon wieder am Bon, auch beim Nachdruck
    expect((await setting(false)).body.couponCut).toBe(false);
    const back = await lines(); expect(back.some((l) => l.cut)).toBe(false); expect(back.some((l) => l.text?.includes("hier abtrennen"))).toBe(true);
    expect([await cuts(), await pages()]).toEqual([1, 1]);
  });
  test("Scannen, Vorschau und Einlösen: Nachlass mindert Preis und Steuer, der Code gilt einmal", async () => {
    expect((await till.get(`${C}/scan?code=${ticket}`)).body).toEqual({ type: "coupon", id: coupon.id });
    expect((await till.call("POST", `${A}/lookup`, { code: ticket })).body).toMatchObject({ value: "10 % Rabatt", problem: null, training: false });
    // Zu wenig im Korb: Die Vorschau sagt es, statt abzubrechen; gebucht wird so nicht
    await one("UPDATE product SET sales_price = 20 WHERE id = $1", mouse);
    expect((await look({ ...of(mouse), coupon: ticket })).body).toMatchObject({ due: "23.80", coupon: { amount: "0.00", problem: "CASH_COUPON_MINIMUM" } });
    expect(code(await put(live, "sale", { payment: "cash", ...of(mouse), coupon: ticket }))).toBe("CASH_COUPON_MINIMUM");
    await one("UPDATE product SET sales_price = 50 WHERE id = $1", mouse);
    const cart = { items: [{ productId: cable, quantity: "1", discountPercent: "50" }, { productId: mouse, quantity: "1" }], coupon: ticket.replace(/(.{4})(?=.)/g, "$1 ") };
    expect((await look(cart)).body).toMatchObject({ gross: "107.10", discount: "71.40", coupon: { title: "Danke für Ihren Einkauf", amount: "11.90", problem: null } });
    const used = await sale(cart);
    expect(used).toMatchObject({ gross: "107.10", discount: "71.40", coupon: { amount: "11.90", hint: `… ${ticket.slice(-4)}` } });
    expect((await owner.get(`/api/v1/invoices/${used.invoiceId}`)).body.totals).toMatchObject({ net: "90.00", tax: "17.10", gross: "107.10" });
    expect(await paper(used.id)).toContain("davon Coupon Danke für Ihren Einkauf -11,90");
    expect(code(await look({ ...of(cable), coupon: ticket }))).toBe("CASH_COUPON_USED");
    expect((await till.call("POST", `${A}/lookup`, { code: ticket })).body).toMatchObject({ problem: "CASH_COUPON_USED", receipt: `K1-${used.number}` });
    expect((await owner.get(`${A}/${coupon.id}`)).body).toMatchObject({ used: 1, granted: "11.90", revenue: "107.10" });
    // Storno der Einlösung gibt den Coupon frei, Storno des ersten Einkaufs macht ihn ungültig
    expect((await put(live, "void", { receiptId: used.id, reason: "Falsch" })).status).toBe(200);
    expect((await look({ ...of(cable), coupon: ticket })).status).toBe(200);
    expect((await owner.get(`${A}/${coupon.id}`)).body).toMatchObject({ used: 0, granted: "0.00" });
    expect((await put(live, "void", { receiptId: first.id, reason: "Zurück" })).status).toBe(200);
    expect(code(await look({ ...of(cable), coupon: ticket }))).toBe("CASH_COUPON_VOIDED");
    expect(await paper(first.id)).not.toContain("hier abtrennen");
  });
  test("Zwei Kassen gleichzeitig: nur eine bekommt den Nachlass", async () => {
    const [once] = await printed((await sale(of(cable))).id) as [string];
    const both = await Promise.all([1, 2].map(() => put(live, "sale", { payment: "cash", ...of(cable), coupon: once })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
  });
  test("Übungscoupons gelten nur in der Übung", async () => {
    const [trial] = await printed((await sale(of(cable), training)).id) as [string];
    expect(code(await look({ ...of(cable), coupon: trial }))).toBe("CASH_COUPON_UNKNOWN");
    expect((await sale({ ...of(cable), coupon: trial }, training)).coupon.amount).toBe("11.90");
    expect((await owner.get(`${A}/${coupon.id}`)).body.granted).toBe("11.90");
  });
  test("Beenden stoppt den Druck, Ausgegebenes gilt weiter; Sperren nimmt nichts mehr an", async () => {
    const [kept] = await printed((await sale(of(cable))).id) as [string];
    expect((await stop(coupon.id)).body.state).toBe("ended");
    expect(await printed((await sale(of(cable))).id)).toEqual([]);
    expect((await look({ ...of(cable), coupon: kept })).status).toBe(200);
    await stop(coupon.id, "blocked");
    expect(code(await look({ ...of(cable), coupon: kept }))).toBe("CASH_COUPON_BLOCKED");
  });
  test("Gemeinsamer Code: Betrag auf eine Warengruppe samt Untergruppen, nicht auf Aktionsware, beliebig oft", async () => {
    const flyer = await create({ kind: "coupon", title: "Flyer", amount: "5", minimum: "20", groupId: group, excludesReduced: true, singleUse: false, code: "maus 2027", validTo: addDays(today, 20) });
    expect(flyer).toMatchObject({ code: "MAUS2027", state: "active", group: "Zubehör C" });
    expect(code(await owner.call("POST", A, { kind: "coupon", title: "Doppelt", percent: "5", singleUse: false, code: "MAUS2027", validTo: addDays(today, 20) }))).toBe("CASH_COUPON_CODE_TAKEN");
    expect((await till.get(`${C}/scan?code=maus2027`)).body.type).toBe("coupon");
    const cart = { items: [{ productId: cable, quantity: "1" }, { productId: mouse, quantity: "1" }], coupon: "maus2027" };
    for (let n = 0; n < 2; n++) expect((await sale(cart)).lines.map((l: any) => [l.gross, l.discount])).toEqual([["119.00", "0.00"], ["54.50", "5.00"]]);
    expect((await look({ ...of(cable), coupon: "MAUS2027" })).body.coupon.problem).toBe("CASH_COUPON_SCOPE");
    expect((await owner.call("POST", `${C}/prices`, { productId: mouse, gross: "40", validFrom: today, validTo: addDays(today, 3) })).status).toBe(201);
    expect((await look(cart)).body.coupon.problem).toBe("CASH_COUPON_SCOPE");
    expect(code(await look({ voucherSales: ["20"], coupon: "MAUS2027" }))).toBe("CASH_COUPON_GOODS");
  });
});
