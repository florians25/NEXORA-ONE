import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { migrate } from "../src/cli/migrate.ts";
import { assertSchemaMatches } from "../src/schema.ts";
import { startTestSystem, type TestSystem } from "./harness.ts";

let t: TestSystem;
beforeAll(async () => { t = await startTestSystem(); });
afterAll(async () => { await t.stop(); });

describe("Version", () => {
  test("ist nur angemeldet abrufbar", async () => {
    expect((await t.app.inject({ url: "/api/v1/version" })).statusCode).toBe(401);
    const user = await t.login("inhaber@nordlicht.example");
    const res = await user.get("/api/v1/version");
    expect(res.status).toBe(200);
    expect(res.body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(res.body).toHaveProperty("commit");
  });
  test("öffentliche Prüfpunkte verraten keine Version", async () => {
    expect((await t.app.inject({ url: "/healthz" })).json()).toEqual({ status: "ok" });
    expect((await t.app.inject({ url: "/readyz" })).json()).toEqual({ status: "ok" });
  });
});

describe("Schema-Sperre", () => {
  test("passender Stand startet, die Laufzeitrolle darf ihn prüfen", async () => {
    await expect(assertSchemaMatches(t.db.pool)).resolves.toBeUndefined();
  });
  test("neueres Schema verhindert Start und Migration", async () => {
    await t.owner.query("INSERT INTO schema_migration (name, checksum) VALUES ('9998_future.sql', 'x')");
    try {
      await expect(assertSchemaMatches(t.db.pool)).rejects.toThrow(/neuer als diese Anwendung.*9998_future\.sql/);
      await expect(migrate(t.ownerUrl)).rejects.toThrow(/neuer als diese Anwendung/);
    } finally {
      await t.owner.query("DELETE FROM schema_migration WHERE name = '9998_future.sql'");
    }
  });
  test("fehlende Migration verhindert den Start", async () => {
    const empty: Pick<pg.Pool, "query"> = { query: (() => Promise.resolve({ rows: [] })) as unknown as pg.Pool["query"] };
    await expect(assertSchemaMatches(empty)).rejects.toThrow(/noch nicht migriert/);
  });
});
