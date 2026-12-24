import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { createWorker } from "../src/modules/communication/index.ts";
import { model } from "../src/modules/model.ts";
import { DEMO_PASSWORD, seed } from "../src/cli/seed.ts";
import { migrate } from "../src/cli/migrate.ts";
import { Database } from "../src/db.ts";

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";

/** Eigene Datenbank je Testdatei; dieselben Rollen wie im Betrieb. */
export async function startTestSystem(options: { clamd?: { host: string; port: number }; webDist?: string; portalDist?: string; config?: Partial<Config> } = {}) {
  const name = `nexora_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  // Rollen sind clusterweit: parallele Testdateien nacheinander anlegen lassen
  await admin.query("SELECT pg_advisory_lock(727402)");
  for (const [role, pw] of [["nexora_owner", "owner"], ["nexora_app", "app"]])
    await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role} LOGIN PASSWORD '${pw}'; END IF; END $$`);
  await admin.query("SELECT pg_advisory_unlock(727402)");
  await admin.query(`CREATE DATABASE ${name} OWNER nexora_owner`);
  const url = (user: string, password: string) => {
    const u = new URL(ADMIN_URL);
    Object.assign(u, { username: user, password, pathname: `/${name}` });
    return u.href;
  };
  const ownerUrl = url("nexora_owner", "owner");
  const appUrl = url("nexora_app", "app");
  await migrate(ownerUrl);
  await seed(ownerUrl, appUrl);
  const db = new Database(appUrl);
  await db.assertSafeRole();
  const files = await mkdtemp(join(tmpdir(), "nexora-test-"));
  const config: Config = {
    databaseUrl: appUrl, encryptionKey: randomBytes(32), publicUrl: new URL("http://localhost:3000"),
    host: "127.0.0.1", port: 0, trustProxy: "loopback", webDist: options.webDist, portalDist: options.portalDist, logLevel: "silent",
    mailPrivateHosts: true, storage: { directory: files, maxBytes: 1024 * 1024, clamd: options.clamd }, ...options.config,
  };
  const app = await buildApp(config, db);
  // Läuft nicht von selbst: Tests arbeiten die Aufgaben mit worker.drain() ab
  const worker = createWorker(db, config, model, app.log);
  const owner = new pg.Pool({ connectionString: ownerUrl, max: 2 });
  owner.on("error", () => {});
  return {
    app, db, owner, ownerUrl, appUrl, config, worker, files,
    login: (email: string, password = DEMO_PASSWORD, code?: string) => TestClient.login(app, email, password, code),
    async stop() {
      await app.close();
      await worker.stop();
      await rm(files, { recursive: true, force: true });
      await db.pool.end();
      await owner.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
export type TestSystem = Awaited<ReturnType<typeof startTestSystem>>;

let ip = 1;
export class TestClient {
  app: FastifyInstance;
  cookie: string;
  csrf = "";
  constructor(app: FastifyInstance, cookie: string) { this.app = app; this.cookie = cookie; }

  static async login(app: FastifyInstance, email: string, password: string, code?: string) {
    const res = await app.inject({
      method: "POST", url: "/api/v1/auth/login", payload: { email, password, ...(code ? { code } : {}) }, headers: { "x-forwarded-for": `10.0.${ip >> 8}.${ip++ & 255}` },
    });
    if (res.statusCode !== 200) throw new Error(`login ${email}: ${res.statusCode} ${res.body}`);
    const c = res.cookies[0]!;
    const client = new TestClient(app, `${c.name}=${c.value}`);
    client.csrf = String((await client.raw("GET", "/api/v1/me", { headers: { "x-csrf-token": "Fetch" } })).headers["x-csrf-token"]);
    return client;
  }
  raw(method: InjectOptions["method"], url: string, options: InjectOptions = {}) {
    return this.app.inject({ method: method!, url, ...options, headers: { cookie: this.cookie, "x-csrf-token": this.csrf, ...options.headers } });
  }
  async call(method: InjectOptions["method"], url: string, payload?: object, headers: Record<string, string> = {}) {
    const res = await this.raw(method, url, { ...(payload ? { payload } : {}), headers });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, headers: res.headers, body: (res.body && /json/.test(String(res.headers["content-type"])) ? res.json() : res.body) as any };
  }
  get(url: string) { return this.call("GET", url); }
}
