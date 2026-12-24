import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Automatische Stichprobe: jede angemeldete REST-Route wird mit Kennungen aufgerufen, die dem Aufrufer nicht gehören.
 * Neue Routen sind ohne Zutun dabei, weil die Liste aus der erzeugten API-Beschreibung stammt.
 */
let sys: TestSystem;
let sued: TestClient, mara: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [sued, mara] = await Promise.all([sys.login("inhaber@suedwind.example"), sys.login("mara@lindental.example")]) as [TestClient, TestClient];
});
afterAll(() => sys?.stop());

/** Kleinster gültiger Rumpf nach Schema; Kennungen zeigen auf fremde Datensätze. */
function sample(schema: any, id: string, depth = 0): unknown {
  if (!schema || depth > 6) return {};
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const variant = schema.anyOf ?? schema.oneOf;
  if (variant) return sample(variant[0], id, depth + 1);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === "object" || schema.properties) {
    const keys: string[] = schema.minProperties && !schema.required?.length ? Object.keys(schema.properties ?? {}).slice(0, schema.minProperties) : schema.required ?? [];
    return Object.fromEntries(keys.map((k) => [k, sample(schema.properties?.[k], id, depth + 1)]));
  }
  if (type === "array") return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items, id, depth + 1));
  if (type === "boolean") return false;
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  if (schema.format === "uuid") return id;
  if (schema.format === "date") return "2026-01-15";
  if (schema.format === "date-time") return "2026-01-15T10:00:00Z";
  if (/\\d/.test(schema.pattern ?? "")) return "1";
  return "x".repeat(Math.max(1, schema.minLength ?? 1));
}

const routes = () => {
  const paths = (sys.app as any).swagger().paths as Record<string, Record<string, any>>;
  return Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, def]) => ({ method: method.toUpperCase() as "GET", path, def })))
    // Anmeldestrecken und eigenes Konto kennen keine fremden Kennungen oder beenden die Sitzung des Tests; sie prüft security.test.ts
    .filter((r) => r.path.startsWith("/api/v1/") && !r.path.startsWith("/api/v1/auth/") && r.path !== "/api/v1/me/password" && !r.path.startsWith("/api/v1/me/sessions"));
};

/** Je Tabelle eine Kennung und kennzeichnende Texte aus Zeilen, die dem Aufrufer nicht gehören. */
async function foreign(where: (columns: Set<string>, table: string) => string | null) {
  const { rows } = await sys.owner.query(
    `SELECT c.relname AS name, array_agg(a.attname::text) AS columns FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' GROUP BY c.relname`);
  const ids = new Map<string, string>();
  for (const { name, columns } of rows as { name: string; columns: string[] }[]) {
    const set = new Set(columns), condition = set.has("tenant_id") && set.has("id") ? where(set, name) : null;
    if (!condition) continue;
    const id = (await sys.owner.query(`SELECT id::text FROM "${name}" t WHERE ${condition} LIMIT 1`)).rows[0]?.id as string | undefined;
    if (id && /^[0-9a-f-]{36}$/.test(id)) ids.set(name, id);
  }
  return ids;
}

/**
 * Fachlich passende Kennungen (gleicher Wortstamm in Pfad und Tabelle) und je Route fünf wechselnde weitere.
 * IDOR_FULL=1 probiert jede Route mit jeder Tabelle; das dauert einige Minuten.
 */
function pick(ids: Map<string, string>, path: string, position: number): string[] {
  const all = [...ids];
  if (process.env.IDOR_FULL) return all.map(([, id]) => id);
  const stems = path.replace("/api/v1/", "").replace(/\{\w+\}/g, "").split(/[^a-z]+/).filter((w) => w.length > 3).map((w) => w.slice(0, 5));
  const near = all.filter(([table]) => stems.some((s) => table.includes(s)));
  return [...new Set([...near, ...Array.from({ length: 5 }, (_, i) => all[(position * 5 + i) % all.length]!)].map(([, id]) => id))];
}

let ip = 1;
async function probe(client: TestClient, ids: Map<string, string>, secrets: string[]) {
  const problems: string[] = [];
  let calls = 0, reached = 0;
  for (const [position, { method, path, def }] of routes().entries()) {
    const inPath = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!), schema = def.requestBody?.content?.["application/json"]?.schema;
    const refers = JSON.stringify(schema ?? {}).includes('"uuid"') || (def.parameters ?? []).some((p: any) => p.in === "query" && p.schema?.format === "uuid");
    // Listen ohne Bezug einmal, alles mit Kennung mit jeder fremden Tabelle
    for (const id of inPath.length || refers ? pick(ids, path, position) : [randomUUID()]) {
      const query = (def.parameters ?? []).filter((p: any) => p.in === "query" && (p.required || p.schema?.format === "uuid")).map((p: any) => `${p.name}=${encodeURIComponent(String(sample(p.schema, id)))}`).join("&");
      const url = path.replace(/\{(\w+)\}/g, (_m, name: string) => { const p = (def.parameters ?? []).find((x: any) => x.in === "path" && x.name === name)?.schema; return encodeURIComponent(p?.enum ? p.enum[0] : /id$/i.test(name) || p?.format === "uuid" ? id : "x"); }) + (query ? `?${query}` : "");
      const res = await client.raw(method, url, { headers: { "if-match": "*", "x-forwarded-for": `10.7.${ip >> 8 & 255}.${ip++ & 255}` }, ...(schema ? { payload: sample(schema, id) as object } : {}) });
      calls++;
      if (![400, 401, 403, 415].includes(res.statusCode)) reached++;
      if (res.statusCode >= 500) problems.push(`${res.statusCode} ${method} ${path}`);
      if (res.statusCode === 401 && res.json().error?.code === "AUTH_REQUIRED") problems.push(`Sitzung verloren bei ${method} ${path}`);
      const text = res.body.replaceAll(id, "");
      for (const s of secrets) if (text.includes(s)) problems.push(`${method} ${path} verrät ${s}`);
    }
  }
  return { problems: [...new Set(problems)], calls, reached };
}

/** Prüfsumme über alle Zeilen fremder Daten: nichts darf sich durch die Aufrufe geändert haben. */
async function fingerprint(tenant: string, skip: string[] = []) {
  const { rows } = await sys.owner.query("SELECT c.relname AS name FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1");
  const out: Record<string, string> = {};
  for (const { name } of rows) if (!skip.includes(name)) out[name] = (await sys.owner.query(`SELECT count(*) || ':' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS x FROM "${name}" t WHERE tenant_id = $1`, [tenant])).rows[0].x;
  return out;
}

test("Anderer Mandant: keine Route liest oder ändert Daten über fremde Kennungen", async () => {
  const nord = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).rows[0].tenant_id as string;
  const ids = await foreign(() => `tenant_id = '${nord}'`);
  expect(ids.size).toBeGreaterThan(60);
  const before = await fingerprint(nord);
  const { problems, calls, reached } = await probe(sued, ids, [nord, "Lindental", "Voss", "nordlicht.example", ...ids.values()]);
  expect(problems).toEqual([]);
  expect(await fingerprint(nord)).toEqual(before);
  expect(routes().length).toBeGreaterThan(200);
  // Der Test ist nur etwas wert, wenn genügend Aufrufe über die Eingangsprüfung hinauskommen
  expect(reached / calls).toBeGreaterThan(0.4);
  console.info(`IDOR Mandant: ${routes().length} Routen, ${ids.size} Tabellen, ${calls} Aufrufe, ${reached} hinter der Eingangsprüfung`);
}, 600_000);

test("Anderer Kunde: Kundenzugang erreicht nichts von einem anderen Kunden", async () => {
  const other = (await sys.owner.query("SELECT id, tenant_id FROM business_partner WHERE name LIKE 'Kanzlei%'")).rows[0] as { id: string; tenant_id: string };
  const ids = await foreign((columns, table) => (table === "business_partner" ? `id = '${other.id}'` : columns.has("partner_id") ? `partner_id = '${other.id}'` : null));
  expect(ids.size).toBeGreaterThan(5);
  const { problems, calls, reached } = await probe(mara, ids, ["Voss", other.id, ...ids.values()]);
  expect(problems).toEqual([]);
  const sets = JSON.parse((await mara.raw("GET", "/odata/v4/")).body).value as { name: string; kind?: string }[];
  for (const set of sets) for (const id of ids.values()) {
    const res = await mara.raw("GET", `/odata/v4/${set.name}(${id})`);
    expect([set.name, res.statusCode < 400]).toEqual([set.name, false]);
  }
  console.info(`IDOR Kunde: ${ids.size} Tabellen, ${calls} Aufrufe, ${reached} hinter der Eingangsprüfung, ${sets.length} OData-Mengen`);
}, 600_000);
