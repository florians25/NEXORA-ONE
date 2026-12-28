import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { startMetrics } from "../src/observability.ts";
import { encrypt } from "../src/crypto.ts";
import { endpointContext, sendWebhook } from "../src/modules/workflow/engine.ts";
import { runInTrace, startTrace, traceparent } from "../src/trace.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const TOKEN = "nur-fuer-diesen-test-0123456789abcdef", TRACE = "0af7651916cd43dd8448eb211c80319c", PARENT = `00-${TRACE}-b7ad6b7169203331-01`;
let t: TestSystem, owner: TestClient, state: string, server: http.Server, metricsUrl: string;
const read = async (headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }, path = "/metrics") => { const r = await fetch(metricsUrl + path, { headers }); return { status: r.status, text: await r.text() }; };

beforeAll(async () => {
  state = await mkdtemp(join(tmpdir(), "nexora-metrics-"));
  t = await startTestSystem({ config: { stateDir: state, slowRequestMs: 1, metrics: { token: TOKEN, host: "127.0.0.1", port: 0 } } });
  owner = await t.login("inhaber@nordlicht.example");
  server = (await startMetrics(t.db, t.config))!;
  metricsUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server?.close(); await t?.stop(); await rm(state, { recursive: true, force: true }); });
afterEach(() => { t.db.slowQueryMs = 0; vi.restoreAllMocks(); });

describe("Vorgangskennung", () => {
  test("übernimmt gültige Angaben und verwirft andere", () => {
    expect(startTrace(PARENT).traceId).toBe(TRACE);
    expect(startTrace(`01-${TRACE}-b7ad6b7169203331-01-neu`).traceId).toBe(TRACE);
    for (const bad of [undefined, "", "x", `ff-${TRACE}-b7ad6b7169203331-01`, `00-${"0".repeat(32)}-b7ad6b7169203331-01`, `00-${TRACE}-${"0".repeat(16)}-01`, `${PARENT}-mehr`, PARENT.toUpperCase(), `${PARENT}\n`])
      expect(startTrace(bad).traceId, String(bad)).not.toBe(TRACE);
    expect(startTrace().traceId).toMatch(/^[0-9a-f]{32}$/);
  });
  test("steht in jeder Antwort, auch bei Fehlern", async () => {
    expect((await t.app.inject({ url: "/healthz", headers: { traceparent: PARENT } })).headers["x-trace-id"]).toBe(TRACE);
    for (const url of ["/api/v1/me", "/gibt-es-nicht"]) expect((await t.app.inject({ url })).headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
  });
  test("erreicht Aufgaben aus der Anwendung und aus Triggern, bleibt über Folgeaufgaben erhalten", async () => {
    await t.worker.drain();
    const partner = (await t.owner.query("SELECT id FROM business_partner WHERE is_customer AND tenant_id = (SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example') LIMIT 1")).rows[0].id;
    const res = await owner.call("POST", "/odata/v4/Tickets", { Type: "incident", Title: "Kennung", Description: "Prüfung", PartnerID: partner }, { traceparent: PARENT });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const jobs = (await t.owner.query("SELECT kind, trace FROM job WHERE ref_id = $1", [res.body.ID])).rows;
    expect(jobs.map((j) => j.kind)).toContain("ticket.created");
    for (const j of jobs) expect(j.trace.slice(3, 35)).toBe(TRACE);
    const info = vi.spyOn(t.app.log, "info");
    await t.worker.drain();
    expect(info.mock.calls.map((c) => c[0] as object)).toContainEqual(expect.objectContaining({ kind: "ticket.created", traceId: TRACE }));
  });
  test("geht mit dem Webhook hinaus", async () => {
    const seen: http.IncomingHttpHeaders[] = [], target = http.createServer((req, res) => { seen.push(req.headers); res.end(); });
    await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
    const { port } = target.address() as AddressInfo, tenant = randomUUID(), config = { ...t.config, outboundPrivateHosts: new Set([`127.0.0.1:${port}`]) }, step = startTrace(PARENT);
    const secret = encrypt("geheim", config.encryptionKey, endpointContext(tenant));
    try { await runInTrace(step, () => sendWebhook(config, tenant, { url: `http://127.0.0.1:${port}/`, secret }, "1", "{}")); } finally { target.close(); }
    expect(seen[0]!.traceparent).toBe(traceparent(step));
  });
});

describe("Langsame Vorgänge", () => {
  test("Datenbankabfrage mit Platzhaltern, ohne Werte", async () => {
    const warn = vi.spyOn(t.app.log, "warn");
    t.db.slowQueryMs = 30;
    await runInTrace(startTrace(PARENT), () => t.db.pool.query("SELECT pg_sleep($1), $2::text", [0.05, "Erika Geheim"]));
    const entry = warn.mock.calls.find((c) => c[1] === "langsame Datenbankabfrage");
    expect(entry?.[0]).toMatchObject({ traceId: TRACE, sql: "SELECT pg_sleep($1), $2::text" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Geheim");
  });
  test("Anfrage mit Routenmuster, ohne Kennung und Suchwort", async () => {
    const warn = vi.spyOn(t.app.log, "warn"), id = randomUUID();
    await owner.call("GET", `/odata/v4/Tickets(${id})?$select=Title`, undefined, { traceparent: PARENT });
    const entry = warn.mock.calls.find((c) => c[1] === "langsame Anfrage" && (c[0] as { traceId: string }).traceId === TRACE);
    expect(entry?.[0]).toMatchObject({ method: "GET", queries: expect.any(Number) });
    expect((entry![0] as { queries: number }).queries).toBeGreaterThan(1);
    expect(JSON.stringify(entry)).not.toMatch(new RegExp(`${id}|Title`));
  });
  test("Schwellen und Zugangsschlüssel werden beim Start geprüft", () => {
    const base = { DATABASE_URL: "postgres://x", APP_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), PUBLIC_URL: "https://x.example" };
    expect(loadConfig(base)).toMatchObject({ metrics: undefined, slowRequestMs: 1000, slowQueryMs: 500, requestsPerMinute: 1200 });
    expect(loadConfig({ ...base, SLOW_QUERY_MS: "0", METRICS_TOKEN: TOKEN })).toMatchObject({ slowQueryMs: 0, metrics: { host: "127.0.0.1", port: 9464 } });
    expect(() => loadConfig({ ...base, METRICS_TOKEN: "kurz" })).toThrow(/METRICS_TOKEN/);
    expect(loadConfig({ ...base, REQUESTS_PER_MINUTE: "5000" }).requestsPerMinute).toBe(5000);
    for (const value of ["0", "viel", "150.5"]) expect(() => loadConfig({ ...base, REQUESTS_PER_MINUTE: value })).toThrow(/REQUESTS_PER_MINUTE/);
    expect(() => loadConfig({ ...base, SLOW_QUERY_MS: "viel" })).toThrow(/SLOW_QUERY_MS/);
  });
});

describe("Kennzahlen", () => {
  test("nur mit Schlüssel und nie über die Anwendung", async () => {
    expect((await read({})).status).toBe(401);
    expect((await read({ authorization: "Bearer falsch" })).status).toBe(401);
    expect((await read(undefined, "/")).status).toBe(404);
    expect((await owner.raw("GET", "/metrics", { headers: { authorization: `Bearer ${TOKEN}` } })).body).not.toContain("nexora_");
    expect(await startMetrics(t.db, { ...t.config, metrics: undefined })).toBeNull();
  });
  test("Routenmuster statt Kennungen, keine Personen", async () => {
    const id = randomUUID();
    await owner.get(`/api/v1/tickets/${id}/attachments`);
    await owner.get(`/odata/v4/Tickets(${id})`);
    await owner.get(`/${id}`);
    const { status, text } = await read();
    expect(status).toBe(200);
    expect(text).toMatch(/nexora_http_requests_total\{method="GET",route="\/api\/v1\/tickets\/:id\/attachments",status="404"\} 1/);
    expect(text).toMatch(/nexora_odata_operation_duration_seconds_count\{method="GET",entity="Tickets"\} \d/);
    expect(text).toMatch(/nexora_db_pool_connections\{state="busy"\} \d/);
    expect(text).toMatch(/process_resident_memory_bytes \d{6}/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(text).not.toMatch(/@|nordlicht/i);
    // Jede Zeile entspricht dem Textformat
    for (const line of text.trimEnd().split("\n")) expect(line).toMatch(/^(# (HELP|TYPE) [a-z0-9_]+ .+|[a-z0-9_]+(\{([a-z]+="[^"]*",?)+\})? -?[\d.e+-]+)$/);
  });
  test("Warteschlange über alle Mandanten, für Mandanten selbst unsichtbar", async () => {
    await t.worker.drain();
    const tenants = (await t.owner.query("SELECT id FROM tenant")).rows.map((r) => r.id as string);
    for (const id of tenants) await t.owner.query("INSERT INTO job (tenant_id, kind, key, run_at, last_error) VALUES ($1,'mail.fetch','m-alt', now() - interval '90 seconds', 'x'), ($1,'mail.fetch','m-spaet', now() + interval '1 day', '')", [id]);
    await t.owner.query("INSERT INTO job (tenant_id, kind, key, status) VALUES ($1,'mail.send','m-aus','failed')", [tenants[0]]);
    const { text } = await read(), n = tenants.length;
    expect(text).toContain(`nexora_jobs{kind="mail.fetch",state="waiting"} ${2 * n}`);
    expect(text).toContain(`nexora_jobs{kind="mail.fetch",state="retrying"} ${n}`);
    expect(text).toContain(`nexora_jobs{kind="mail.send",state="failed"} 1`);
    expect(Number(/oldest_due_age_seconds (\d+)/.exec(text)![1])).toBeGreaterThanOrEqual(90);
    const inside = await t.db.asPrincipal({ tenantId: tenants[0]!, userId: "", membershipId: "", partnerId: null, permissions: new Set() }, (c) => c.query("SELECT * FROM job_metrics()"));
    expect(inside.rowCount).toBe(0);
  });
  test("Sicherung: ohne Angaben keine Zeile, sonst der letzte Erfolg", async () => {
    expect((await read()).text).not.toContain("nexora_backup_last_success");
    await writeFile(join(state, "backup-success.json"), JSON.stringify({ result: "ok", at: "2026-12-26T02:30:00Z", file: "x", bytes: 1, error: "" }));
    expect((await read()).text).toContain(`nexora_backup_last_success_timestamp_seconds ${Date.UTC(2026, 11, 26, 2, 30) / 1000}`);
  });
  test("erschöpfter Pool: die übrigen Werte kommen trotzdem", async () => {
    const held = await Promise.all(Array.from({ length: t.db.pool.options.max }, () => t.db.pool.connect()));
    try {
      const { text } = await read();
      expect(text).toContain("nexora_db_up 0");
      expect(text).toMatch(/nexora_db_pool_waiting [1-9]/);
    } finally { for (const c of held) c.release(); }
    expect((await read()).text).toContain("nexora_db_up 1");
  });
});
