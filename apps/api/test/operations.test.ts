import { localDay } from "@nexora/domain";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { hostProblems, reconcile, type OpenAlert, type Problem, type WatchState } from "../src/modules/operations/health.ts";
import { checkSystem } from "../src/modules/operations/monitor.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let t: TestSystem, owner: TestClient, state: string, tenant: string;
const q = (sql: string, args: unknown[] = []) => t.owner.query(sql, args);
const run = { result: "ok" as const, at: new Date().toISOString(), file: "nexora-x.dump.gpg", bytes: 2_000_000, error: "" };
const quiet = { configured: false, ok: null, at: null, error: "" };
const healthy = (more: Partial<WatchState> = {}): WatchState => ({
  at: new Date().toISOString(), backup: { automatic: true, maxAgeHours: 26, last: run, success: run }, offsite: { type: "", last: null, success: null },
  disk: { freeBytes: 50 * 2 ** 30, totalBytes: 100 * 2 ** 30, minBytes: 2 * 2 ** 30 }, webhook: quiet, ping: quiet, alerts: [], ...more,
});
const write = (s: WatchState) => writeFile(join(state, "watch.json"), JSON.stringify(s));
const failed = (error = "Schritt: Datenbank lesen und verschlüsseln") => healthy({ backup: { automatic: true, maxAgeHours: 26, last: { ...run, result: "failed", error }, success: run } });
const etag = (version: number) => ({ "if-match": `W/"${version}"` });
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

beforeAll(async () => {
  state = await mkdtemp(join(tmpdir(), "nexora-state-"));
  t = await startTestSystem({ config: { stateDir: state } });
  owner = await t.login("inhaber@nordlicht.example");
  tenant = (await q("SELECT m.tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0].tenant_id;
});
afterAll(async () => { await t?.stop(); if (state) await rm(state, { recursive: true, force: true }); });

describe("Bewertung", () => {
  const now = Date.now(), old = (hours: number) => ({ ...run, at: new Date(now - hours * 3_600_000).toISOString() });
  const kinds = (s: WatchState, open: Pick<OpenAlert, "kind">[] = []) => hostProblems(s, now, open).map((p) => `${p.kind}.${p.detail.reason ?? ""}`);
  test("Sicherung: fehlend, fehlgeschlagen, zu alt; ohne tägliche Sicherung kein Alarm wegen Alters", () => {
    const backup = (b: Partial<WatchState["backup"]>) => healthy({ backup: { automatic: true, maxAgeHours: 26, last: null, success: null, ...b } });
    expect(kinds(healthy())).toEqual([]);
    expect(kinds(backup({}))).toEqual(["backup.missing"]);
    expect(kinds(backup({ last: old(27), success: old(27) }))).toEqual(["backup.old"]);
    expect(kinds(backup({ last: { ...run, result: "failed" }, success: old(2) }))).toEqual(["backup.failed"]);
    expect(kinds(backup({ automatic: false, success: old(500) }))).toEqual([]);
  });
  test("Auslagerung: nur wenn eingerichtet; fehlgeschlagen oder im Rückstand", () => {
    const offsite = (o: Partial<WatchState["offsite"]>, hours = 8) => healthy({ backup: { automatic: true, maxAgeHours: 26, last: old(hours), success: old(hours) }, offsite: { type: "sftp", last: null, success: null, ...o } });
    expect(kinds(offsite({}))).toEqual(["offsite.old"]);
    expect(kinds(offsite({}, 1))).toEqual([]);
    expect(kinds(offsite({ last: { ...run, result: "failed" } }))).toEqual(["offsite.failed"]);
    expect(kinds(offsite({ success: old(7) }))).toEqual([]);
  });
  test("Speicher: Warnung unter der Schwelle, Entwarnung erst deutlich darüber", () => {
    const disk = (mb: number) => healthy({ disk: { freeBytes: mb * 2 ** 20, totalBytes: 2 ** 40, minBytes: 2048 * 2 ** 20 } });
    expect(kinds(disk(2000))).toEqual(["disk."]);
    expect(kinds(disk(2100))).toEqual([]);
    expect(kinds(disk(2100), [{ kind: "disk" }])).toEqual(["disk."]);
    expect(kinds(disk(2500), [{ kind: "disk" }])).toEqual([]);
  });
  test("eine Meldung, eine Entwarnung; Vorübergehendes bleibt still, Unentschiedenes bleibt offen", () => {
    const p: Problem = { kind: "app", subject: "", detail: {}, graceMinutes: 10 }, a: OpenAlert = { kind: "app", subject: "", detail: {}, since: new Date(now - 11 * 60_000).toISOString(), notified: false };
    expect(reconcile([], [p], now)).toMatchObject({ start: [{ kind: "app" }], notify: [] });
    expect(reconcile([a], [p], now).notify).toHaveLength(1);
    expect(reconcile([{ ...a, notified: true }], [p], now).notify).toHaveLength(0);
    expect(reconcile([a], [], now)).toMatchObject({ drop: [{ kind: "app" }], resolve: [] });
    expect(reconcile([{ ...a, notified: true }], [], now).resolve).toHaveLength(1);
    expect(reconcile([{ ...a, notified: true }], [], now, () => true)).toMatchObject({ resolve: [], update: [{ notified: true }] });
  });
});

describe("Störungen in der Anwendung", () => {
  const bells = async () => (await q("SELECT data->>'reason' AS kind, (data->>'resolved')::boolean AS resolved FROM notification n JOIN app_user u ON u.id = n.user_id WHERE n.event = 'system_alert' AND u.email = 'inhaber@nordlicht.example' ORDER BY n.created_at")).rows;
  const check = (now?: number) => checkSystem(t.db, t.config, now);
  beforeEach(async () => {
    await q("DELETE FROM notification WHERE event = 'system_alert'"); await q("DELETE FROM system_alert"); await q("DELETE FROM job");
    await q("UPDATE worker_pulse SET at = now()"); await write(healthy());
  });
  test("Sicherung: eine Meldung trotz vieler Prüfungen, eine Entwarnung, nur an Berechtigte", async () => {
    await check();
    expect(await bells()).toEqual([]);
    await write(failed());
    for (let i = 0; i < 4; i++) await check();
    expect(await bells()).toEqual([{ kind: "backup", resolved: false }]);
    // Schweigt die Überwachung, ist die Sicherung nicht plötzlich in Ordnung
    await write({ ...healthy(), at: ago(1) });
    await check();
    expect(await bells()).toHaveLength(1);
    await write(healthy());
    for (let i = 0; i < 3; i++) await check();
    expect(await bells()).toEqual([{ kind: "backup", resolved: false }, { kind: "backup", resolved: true }]);
    const readers = (await q("SELECT DISTINCT user_id FROM notification WHERE event = 'system_alert' AND tenant_id = $1", [tenant])).rows;
    expect(readers).toHaveLength((await q("SELECT DISTINCT m.user_id FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.tenant_id = $1 AND m.active AND 'system.read' = ANY(r.permissions)", [tenant])).rowCount!);
  });
  test("schweigende Betriebsüberwachung wird nach der Karenzzeit gemeldet", async () => {
    await write({ ...healthy(), at: ago(1) });
    await check();
    expect(await bells()).toEqual([]);
    await q("UPDATE system_alert SET since = now() - interval '11 minutes'");
    await check();
    expect(await bells()).toEqual([{ kind: "watch", resolved: false }]);
  });
  test("stehender Hintergrunddienst fällt auf, obwohl er selbst nichts melden kann", async () => {
    await q("UPDATE worker_pulse SET at = now() - interval '16 minutes'");
    await check();
    await check(Date.now() + 3 * 60_000);
    expect(await bells()).toEqual([{ kind: "worker", resolved: false }]);
    await t.worker.drain();
    await check();
    expect(await bells()).toHaveLength(2);
  });
  test("gescheiterte Aufgaben: je Art eine Meldung, Entwarnung erst nach Erfolg", async () => {
    for (const key of ["a", "b"]) await q("INSERT INTO job (tenant_id, kind, key, status, last_error, finished_at) VALUES ($1,'contract.watch',$2,'failed','kaputt',now())", [tenant, key]);
    await check(); await check();
    expect(await bells()).toEqual([{ kind: "jobs", resolved: false }]);
    // Erneut eingeplant und im ersten Versuch wieder gescheitert: noch keine Entwarnung
    await q("UPDATE job SET status = 'queued', finished_at = NULL");
    await check();
    expect(await bells()).toHaveLength(1);
    await q("UPDATE job SET status = 'done', last_error = '', finished_at = now()");
    await check();
    expect(await bells()).toEqual([{ kind: "jobs", resolved: false }, { kind: "jobs", resolved: true }]);
  });
  test("unerreichbarer Mailserver wird nach der Karenzzeit gemeldet, ohne selbst eine E-Mail zu erzeugen", async () => {
    await q("INSERT INTO job (tenant_id, kind, key, status, attempts, last_error) VALUES ($1,'mail.send','m1','queued',3,'ECONNREFUSED')", [tenant]);
    await check();
    expect(await bells()).toEqual([]);
    await check(Date.now() + 16 * 60_000);
    expect(await bells()).toEqual([{ kind: "mail", resolved: false }]);
    expect((await q("SELECT 1 FROM mail_outbound WHERE template = 'staff_system'")).rowCount).toBe(0);
  });
  test("E-Mail je Störung und Entwarnung über das vorhandene Modul, ohne Dopplung", async () => {
    await q("UPDATE mail_settings SET mode = 'record', bound_origin = $2, from_address = 'service@nordlicht.example' WHERE tenant_id = $1", [tenant, t.config.publicUrl.origin]);
    await write(failed()); await check(); await check(); await write(healthy()); await check();
    const mails = (await q("SELECT subject, body, status FROM mail_outbound WHERE template = 'staff_system' AND recipient = 'inhaber@nordlicht.example' ORDER BY created_at")).rows;
    expect(mails.map((m) => m.subject)).toEqual(["Störung: Sicherung", "Behoben: Sicherung"]);
    expect(mails[0].body).toContain("Datenbank lesen und verschlüsseln");
    expect(mails[0].body).toContain("/#/system");
  });
  test("Seite Systemzustand: nur mit Recht, Störungen des anderen Mandanten unsichtbar", async () => {
    await write(failed()); await check();
    const res = await owner.get("/api/v1/system");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ watch: { ok: true }, worker: { ok: true }, backup: { last: { result: "failed" } }, alerts: [{ kind: "backup", resolvedAt: null }] });
    expect((await (await t.login("jonas@lindental.example")).get("/api/v1/system")).status).toBe(403);
    expect((await q("SELECT count(DISTINCT tenant_id)::int AS n FROM system_alert")).rows[0].n).toBe((await q("SELECT count(*)::int AS n FROM tenant")).rows[0].n);
  });
});

describe("Löschfristen", () => {
  const base = "/api/v1/privacy/periods";
  const periods = async () => (await owner.get(base)).body as { version: number; value: { area: string; days: number | null }[]; runs: { area: string; deleted: number }[] };
  const mail = (key: string, days: number, more: { status?: string } = {}) => q(
    "INSERT INTO mail_outbound (tenant_id, template, audience, event_key, recipient, subject, body, message_ref, status, created_at) VALUES ($1,'staff_system','staff',$2,'x@example.org','s','b','<x>',$3,$4) RETURNING id", [tenant, key, more.status ?? "sent", ago(days)]);
  const count = async (table: string, where = "true") => (await q(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1 AND ${where}`, [tenant])).rows[0].n as number;
  beforeEach(async () => { for (const x of ["mail_file", "mail_outbound", "mail_inbound", "notification", "job"]) await q(`DELETE FROM ${x}`); });

  test("Vorgabe: ohne Frist wird nichts gelöscht, auch keine alten Aufgaben und Hinweise", async () => {
    await mail("alt", 2000);
    await q("INSERT INTO job (tenant_id, kind, key, status, finished_at) VALUES ($1,'x','alt','done',$2)", [tenant, ago(900)]);
    await q("INSERT INTO notification (tenant_id, user_id, event, event_key, created_at) SELECT $1, user_id, 'x', 'alt', $2 FROM membership WHERE tenant_id = $1 LIMIT 1", [tenant, ago(900)]);
    expect((await periods()).value.every((v) => v.days === null)).toBe(true);
    await t.worker.drain();
    expect(await count("mail_outbound")).toBe(1);
    expect(await count("job", "key = 'alt'")).toBe(1);
    expect(await count("notification", "event_key = 'alt'")).toBe(1);
    // Auch ein direkter Aufruf löscht nur nach gespeicherten Fristen
    await t.db.asPrincipal({ tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set() }, (c) => c.query("SELECT apply_retention()"));
    expect(await count("mail_outbound")).toBe(1);
  });
  test("Vorschau, Einschalten, Lauf: gelöscht wird genau, was die Vorschau zählt", async () => {
    const old = (await mail("alt1", 200)).rows[0].id; await mail("alt2", 91); await mail("neu", 10); await mail("wartet", 200, { status: "queued" });
    // Die Kennzeichnung einer unzustellbaren Adresse überdauert die Nachricht, die sie ausgelöst hat
    await q("INSERT INTO mail_undeliverable (tenant_id, address, code, outbound_id) VALUES ($1,'weg@example.org','5.1.1',$2)", [tenant, old]);
    const letter = (await mail("beleg", 200)).rows[0].id;
    // Eine E-Mail mit Beleg bleibt
    const file = (await q("INSERT INTO finance_file (tenant_id, name, mime, content, size, sha256) VALUES ($1,'r.pdf','application/pdf','x',1,encode(sha256('x'),'hex')) RETURNING id", [tenant])).rows[0].id;
    await q("INSERT INTO mail_file (tenant_id, mail_id, file_id) VALUES ($1,$2,$3)", [tenant, letter, file]);
    const preview = (await owner.get(`${base}/preview?area=mail_outbound&days=90`)).body;
    expect(preview.count).toBe(2);
    const { version } = await periods(), put = (b: object, v = version) => owner.call("PUT", `${base}/mail_outbound`, b, etag(v));
    expect((await owner.call("PUT", `${base}/mail_outbound`, { days: 90, previewed: 2 })).status).toBe(428);
    expect((await put({ days: 90, previewed: 2 }, version + 5)).status).toBe(412);
    expect((await put({ days: 90 })).status).toBe(422);
    expect((await put({ days: 30, previewed: 9 })).status).toBe(422);
    expect((await put({ days: 90, previewed: 1 })).body.error.code).toBe("RETENTION_PREVIEW");
    expect((await put({ days: 90, previewed: 2 })).status).toBe(204);
    await t.worker.drain();
    expect((await q("SELECT event_key FROM mail_outbound WHERE event_key NOT LIKE 'system:%' ORDER BY 1")).rows.map((r) => r.event_key)).toEqual(["beleg", "neu", "wartet"]);
    expect((await q("SELECT address, outbound_id FROM mail_undeliverable")).rows).toEqual([{ address: "weg@example.org", outbound_id: null }]);
    expect((await periods()).runs).toEqual([expect.objectContaining({ area: "mail_outbound", deleted: 2, days: 90 })]);
    // Wer die Frist gesetzt hat, steht im Protokoll; Inhalte gelöschter Mails nicht
    expect((await q("SELECT 1 FROM audit_event WHERE entity = 'data_retention' AND actor_id IS NOT NULL")).rowCount).toBeGreaterThan(0);
    expect((await q("SELECT 1 FROM audit_event WHERE entity = 'mail_outbound' AND action = 'delete'")).rowCount).toBe(0);
    expect((await owner.call("PUT", `${base}/mail_outbound`, { days: null }, etag((await periods()).version))).status).toBe(204);
  });
  test("Prüfablage: Unentschiedenes und offene Tickets bleiben, Originaldateien verschwinden mit", async () => {
    const inbound = (ref: string, status: string, key: string | null = null) => q("INSERT INTO mail_inbound (tenant_id, message_ref, from_address, subject, body, size_bytes, received_at, status, created_at, raw_storage, raw_key) VALUES ($1,$2,'a@example.org','s','b',1,$3,$4,$3,$5,$6)",
      [tenant, ref, ago(60), status, key ? "local" : null, key]);
    await inbound("<1>", "ignored", "roh/1"); await inbound("<2>", "discarded"); await inbound("<3>", "review");
    const { version } = await periods();
    expect((await owner.get(`${base}/preview?area=mail_inbound&days=30`)).body.count).toBe(2);
    expect((await owner.call("PUT", `${base}/mail_inbound`, { days: 30, previewed: 2 }, etag(version))).status).toBe(204);
    await q("DELETE FROM job WHERE kind = 'retention.apply'");
    await t.worker.drain();
    expect((await q("SELECT message_ref FROM mail_inbound")).rows).toEqual([{ message_ref: "<3>" }]);
    expect(await count("job", "key = 'file.remove:roh/1'")).toBe(1);
  });
  test("Protokoll und Nachweis der Läufe sind auch für die Löschung unveränderlich", async () => {
    await expect(q("DELETE FROM data_retention_run")).rejects.toThrow();
    await expect(q("DELETE FROM audit_event")).rejects.toThrow();
    expect((await owner.get(`${base}/preview?area=audit_event&days=90`)).status).toBe(400);
    expect((await (await t.login("mara@lindental.example")).get(base)).status).toBe(403);
  });
});

describe("Personenlöschung nach dem Einspielen einer Sicherung", () => {
  test("Löschliste übersteht den Restore, enthält keine Namen und wird nach Ansicht wiederholt", async () => {
    const partner = (await q("SELECT id FROM business_partner WHERE tenant_id = $1 LIMIT 1", [tenant])).rows[0].id;
    const person = async () => (await q("INSERT INTO contact (tenant_id, partner_id, first_name, last_name, email) VALUES ($1,$2,'Paula','Probst','paula.probst@example.org') RETURNING id", [tenant, partner])).rows[0].id as string;
    const lead = () => q("INSERT INTO sales_lead (tenant_id, number, company, last_name, email, source) VALUES ($1,'LE-R','Firma','Probst','Paula.Probst@example.org','email')", [tenant]);
    const contact = await person(); await lead();
    const r = (await owner.call("POST", "/api/v1/privacy/requests", { kind: "erasure", personName: "Paula Probst", email: "paula.probst@example.org", receivedOn: localDay(Date.now(), "Europe/Berlin"), channel: "email" })).body;
    const call = async (method: "PATCH" | "POST", path: string, body: object) => owner.call(method, `/api/v1/privacy/requests/${r.id}${path}`, body, etag((await owner.get(`/api/v1/privacy/requests/${r.id}`)).body.version));
    await call("PATCH", "", { contactId: contact });
    await call("POST", "/identity", { status: "verified", method: "Rückruf unter bekannter Nummer" });
    expect((await call("POST", "/erase", { confirm: r.number })).status).toBe(200);
    const list = (await q("SELECT export_erasures() AS list")).rows[0].list;
    expect(JSON.stringify(list)).not.toMatch(/paula|probst/i);
    expect(list).toHaveLength(1);
    // Restore auf den Stand davor: Anfrage unbekannt, Person wieder da
    await q("ALTER TABLE doc_case_event DISABLE TRIGGER USER"); await q("ALTER TABLE doc_request DISABLE TRIGGER USER");
    await q("DELETE FROM doc_case_event WHERE request_id = $1", [r.id]); await q("DELETE FROM doc_request WHERE id = $1", [r.id]);
    await q("ALTER TABLE doc_case_event ENABLE TRIGGER USER"); await q("ALTER TABLE doc_request ENABLE TRIGGER USER");
    await q("DELETE FROM sales_lead WHERE number = 'LE-R'"); await lead();
    await q("INSERT INTO contact (id, tenant_id, partner_id, first_name, last_name, email) VALUES ($1,$2,$3,'Paula','Probst','paula.probst@example.org')", [contact, tenant, partner]);
    const load = async () => (await q("SELECT import_erasures($1::jsonb) AS n", [JSON.stringify(list)])).rows[0].n;
    expect(await load()).toBe(1);
    expect(await load()).toBe(0);
    // Auch ein zweiter Restore kennt sie noch
    expect((await q("SELECT export_erasures() AS list")).rows[0].list).toHaveLength(1);
    const open = (await owner.get("/api/v1/privacy/replays")).body.value;
    expect(open).toEqual([expect.objectContaining({ number: r.number, status: "pending" })]);
    const url = `/api/v1/privacy/replays/${open[0].id}`, plan = (await owner.get(`${url}/preview`)).body.value;
    expect(plan.map((l: { key: string }) => l.key)).toEqual(expect.arrayContaining(["contact", "lead"]));
    expect((await owner.call("POST", `${url}/run`)).status).toBe(428);
    const done = await owner.call("POST", `${url}/run`, undefined, etag(open[0].version));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.value).toEqual(plan);
    expect((await q("SELECT 1 FROM contact WHERE id = $1", [contact])).rowCount).toBe(0);
    expect((await q("SELECT 1 FROM sales_lead WHERE email ILIKE 'paula%'")).rowCount).toBe(0);
    expect((await owner.call("POST", `${url}/run`, undefined, etag(open[0].version + 1))).status).toBe(409);
  });
  test("nur der Datenbank-Administrator kommt an Liste und Übernahme", async () => {
    await expect(t.db.pool.query("SELECT export_erasures()")).rejects.toThrow(/permission denied/);
    await expect(t.db.pool.query("SELECT import_erasures('[]')")).rejects.toThrow(/permission denied/);
  });
});

describe("Betriebsüberwachung (cli/watch.ts)", () => {
  const cli = resolve(import.meta.dirname, "../src/cli/watch.ts"), exec = promisify(execFile);
  const calls: { path: string; body: Record<string, string> | null }[] = [];
  let answer = 200, server: http.Server, origin: string, dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "nexora-watch-"));
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => { if (req.url !== "/readyz") calls.push({ path: req.url!, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null }); res.statusCode = req.url === "/readyz" ? 200 : answer; res.end(); });
    });
    await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
    origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    await q("DELETE FROM job"); await q("UPDATE worker_pulse SET at = now()");
  });
  afterAll(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  const watch = (command: string, more: Record<string, string> = {}) => exec(process.execPath, [cli, command], {
    env: { ...process.env, DATABASE_URL: t.appUrl, STATE_DIR: dir, BACKUP_DIR: dir, AUTOBACKUP: "1", ALERT_DISK_MIN_MB: "1", PUBLIC_URL: "https://nexora.example", APP_READY_URL: `http://${origin}/readyz`, OUTBOUND_PRIVATE_HOSTS: origin,
      ALERT_WEBHOOK_URL: `http://${origin}/haken?token=streng-geheim`, ALERT_PING_URL: `http://${origin}/ping`, ...more },
  }).catch((e: { stdout: string; stderr: string; code: number }) => e);
  const save = (name: string, s: object) => writeFile(join(dir, `${name}.json`), JSON.stringify(s));
  const alerts = async () => (JSON.parse(await readFile(join(dir, "watch.json"), "utf8")) as WatchState).alerts;

  test("gesund: nur der Ping geht hinaus", async () => {
    await save("backup", run); await save("backup-success", run);
    await watch("once");
    expect(calls.map((c) => c.path)).toEqual(["/ping"]);
  }, 30_000);
  test("Störung: eine Meldung, Ping bleibt aus, Wiederholung bis zur Annahme, eine Entwarnung; Adresse nie im Log", async () => {
    calls.length = 0; answer = 500;
    await save("backup", { ...run, result: "failed", error: "Schritt: x" });
    const first = await watch("once");
    expect(first.stdout).toContain("Webhook nicht zugestellt: HTTP 500");
    expect(first.stdout + first.stderr).not.toContain("streng-geheim");
    answer = 200;
    await watch("once"); await watch("once");
    expect(calls.map((c) => c.path)).toEqual(["/haken?token=streng-geheim", "/haken?token=streng-geheim"]);
    expect(calls[1]!.body).toMatchObject({ event: "problem", kind: "backup", installation: "https://nexora.example" });
    const report = await watch("report") as { stdout: string; code?: number };
    expect(report.code).toBe(1);
    expect(report.stdout).toContain("Störung: Sicherung");
    calls.length = 0;
    await save("backup", run);
    await watch("once"); await watch("once");
    expect(calls.filter((c) => c.body).map((c) => c.body!.event)).toEqual(["resolved"]);
    expect(calls.some((c) => c.path === "/ping")).toBe(true);
    expect((await watch("report") as { code?: number }).code).toBeUndefined();
  }, 60_000);
  test("Anwendung oder Datenbank stehen: Meldung nach der Karenzzeit, ohne sie zu brauchen", async () => {
    calls.length = 0;
    const down = { APP_READY_URL: "http://127.0.0.1:9/readyz" }, late = async () => {
      const s = JSON.parse(await readFile(join(dir, "watch.json"), "utf8")) as WatchState;
      await save("watch", { ...s, alerts: s.alerts.map((a) => ({ ...a, since: ago(1) })) });
    };
    await watch("once", down);
    expect(calls.filter((c) => c.body)).toEqual([]);
    await late(); await watch("once", down);
    expect(calls.filter((c) => c.body).map((c) => c.body!.kind)).toEqual(["app"]);
    // Ohne Datenbank bleibt der Zustand der Anwendung offen: keine falsche Entwarnung
    const noDb = { DATABASE_URL: "postgres://nexora_app:app@127.0.0.1:9/x" };
    await watch("once", noDb); await late(); await watch("once", noDb);
    expect(calls.filter((c) => c.body).map((c) => c.body!.kind)).toEqual(["app", "database"]);
    expect((await alerts()).map((a) => a.kind).sort()).toEqual(["app", "database"]);
  }, 60_000);
  test("Adressen im eigenen Netz sind ohne Freigabe gesperrt", async () => {
    calls.length = 0;
    const res = await watch("test", { OUTBOUND_PRIVATE_HOSTS: "" });
    expect(res.stdout).toContain("FEHLER Adresse ist nicht erlaubt");
    expect(calls).toEqual([]);
    expect((await watch("test")).stdout).toBe("Webhook: zugestellt\nTotmannschalter: zugestellt\n");
  }, 30_000);
});
