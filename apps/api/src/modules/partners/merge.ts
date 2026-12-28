import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model, Row } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { duplicatePairs } from "./duplicates.ts";
import { LOOSE_LINKS, MERGE_RULES } from "./merge-map.ts";

const MAX_ROWS = 50_000;
/** Standorte und Ansprechpartner halten nichts fest: braucht sie ein bleibender Beleg, erhält das Ziel eine Kopie. */
const COPIED = ["contact", "site"] as const;

/** Vergleichbare Angaben; `take` nennt die Schlüssel, deren Wert vom aufgegebenen Partner kommt. */
const FIELDS: readonly { key: string; columns: readonly string[]; internal?: true }[] = [
  { key: "Name", columns: ["Kind", "Name", "FirstName", "LastName"] },
  { key: "NameAddition", columns: ["NameAddition"] }, { key: "Email", columns: ["Email"] }, { key: "Phone", columns: ["Phone"] }, { key: "Website", columns: ["Website"] }, { key: "LegacyNumber", columns: ["LegacyNumber"] },
  { key: "VatID", columns: ["VatID"] }, { key: "TaxNumber", columns: ["TaxNumber"], internal: true }, { key: "BuyerReference", columns: ["BuyerReference"] },
  { key: "PaymentTermID", columns: ["PaymentTermID"], internal: true }, { key: "SlaPolicyID", columns: ["SlaPolicyID"], internal: true }, { key: "InternalNote", columns: ["InternalNote"], internal: true },
];

interface Node { table: string; id: string; number: string; open: boolean; portal: boolean; state: "move" | "final" | "taken" | "linked"; because?: Node }
interface Blocker { code: string; table?: string; id?: string; number?: string; because?: { table: string; number: string } }
interface Access { membershipId: string; name: string; email: string; roles: string[] }
interface Plan {
  source: Row; target: Row; nodes: Node[]; blockers: Blocker[]; copies: { table: (typeof COPIED)[number]; id: string }[];
  access: { source: Access[]; target: Access[] }; favorites: number; customValues: number; token: string;
}
interface ForeignKey { child: string; parent: string; pairs: { child: string; parent: string }[] }

const count = (nodes: Node[]) => nodes.reduce<Record<string, number>>((all, n) => ({ ...all, [n.table]: (all[n.table] ?? 0) + 1 }), {});
const own = (refs: readonly string[], alias: string) => `(${refs.map((r) => `${alias}.${r} = $1`).join(" OR ")})`;

async function catalog(c: Client) {
  const keys = (await c.query(
    `SELECT con.conrelid::regclass::text AS child, con.confrelid::regclass::text AS parent,
            json_agg(json_build_object('child', a.attname, 'parent', r.attname) ORDER BY k.n) AS pairs
     FROM pg_constraint con CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY k (a, r, n)
     JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.a JOIN pg_attribute r ON r.attrelid = con.confrelid AND r.attnum = k.r
     WHERE con.contype = 'f' AND con.connamespace = 'public'::regnamespace GROUP BY con.oid ORDER BY con.oid`)).rows as ForeignKey[];
  const numbered = new Set((await c.query("SELECT attrelid::regclass::text AS t FROM pg_attribute a JOIN pg_class k ON k.oid = a.attrelid WHERE attname = 'number' AND k.relkind = 'r' AND k.relnamespace = 'public'::regnamespace")).rows.map((r) => r.t as string));
  return { keys, numbered };
}

/** Liest alles, was am aufgegebenen Partner hängt, und legt je Zeile fest, ob sie mitgeht. Ändert nichts. */
async function buildPlan(c: Client, p: Principal, service: ODataService, sourceId: string, targetId: string): Promise<Plan> {
  if (sourceId === targetId) throw new AppError(422, "INVALID_VALUE");
  const load = async (id: string) => JSON.parse((await service.execute({ method: "GET", url: `BusinessPartners(${id})`, headers: {} }, p, c)).body!) as Row;
  const source = await load(sourceId), target = await load(targetId);
  const blockers: Blocker[] = [], byKey = new Map<string, Node>(), tables = new Map<string, Node[]>();
  if (source.MergedIntoID) blockers.push({ code: "SOURCE_MERGED" });
  if (target.Status !== "active") blockers.push({ code: target.MergedIntoID ? "TARGET_MERGED" : "TARGET_INACTIVE" });
  if (source.VatID && target.VatID && source.VatID !== target.VatID) blockers.push({ code: "VAT_DIFFERS" });
  if ((await c.query("SELECT doc_on_hold(current_tenant(), (SELECT id FROM doc_class WHERE key = 'ticket_file'), $1, NULL) AS held", [sourceId])).rows[0].held) blockers.push({ code: "ON_HOLD" });

  const { keys, numbered } = await catalog(c);
  for (const [table, rule] of Object.entries(MERGE_RULES)) {
    const taken = rule.unique && `EXISTS (SELECT 1 FROM ${table} z WHERE z.tenant_id = x.tenant_id AND z.${rule.refs[0]} = $2${rule.unique.map((u) => ` AND z.${u} IS NOT DISTINCT FROM x.${u}`).join("")})`;
    const { rows } = await c.query(
      `SELECT x.id, ${numbered.has(table) ? "coalesce(x.number::text, '')" : "''"} AS number, ${rule.fixed === true ? "true" : `coalesce(${rule.fixed ?? "false"}, false)`} AS fixed, ${taken || "false"} AS taken,
              coalesce(${rule.open ?? "false"}, false) AS open, ${rule.portal === true ? "true" : `coalesce(${rule.portal ?? "false"}, false)`} AS portal
       FROM ${table} x WHERE ${own(rule.refs, "x")} AND $2::uuid IS NOT NULL ORDER BY x.id LIMIT ${MAX_ROWS + 1}`, [sourceId, targetId]);
    if (!rows.length) continue;
    tables.set(table, rows.map((r) => ({ table, id: r.id, number: r.number, open: r.open, portal: r.portal, state: r.fixed ? "final" : r.taken ? "taken" : "move" })));
    for (const n of tables.get(table)!) byKey.set(`${n.table}:${n.id}`, n);
    if (byKey.size > MAX_ROWS) throw new AppError(422, "PARTNER_MERGE_BLOCKED", { hint: "more than 50000 rows" });
  }

  // Verbindungen: was zusammenhängt, bleibt zusammen
  const links = new Map<Node, Node[]>(), uses: { user: Node; used: Node }[] = [];
  // Störung und Ticket teilen sich die Kennung, deshalb gehört die Tabelle zum Schlüssel
  const node = (table: string, id: string) => byKey.get(`${table}:${id}`);
  const loose = new Map<string, Node[]>();
  for (const n of byKey.values()) loose.set(n.id, [...loose.get(n.id) ?? [], n]);
  const connect = (x: Node | undefined, y: Node | undefined) => {
    if (!x || !y || x === y) return;
    links.set(x, [...links.get(x) ?? [], y]); links.set(y, [...links.get(y) ?? [], x]);
  };
  for (const k of keys) {
    if (!tables.has(k.child) || !tables.has(k.parent)) continue;
    const { rows } = await c.query(`SELECT x.id AS a, y.id AS b FROM ${k.child} x JOIN ${k.parent} y ON ${k.pairs.map((q) => `x.${q.child} = y.${q.parent}`).join(" AND ")} WHERE ${own(MERGE_RULES[k.child]!.refs, "x")} AND ${own(MERGE_RULES[k.parent]!.refs, "y")}`, [sourceId]);
    for (const r of rows) {
      if ((COPIED as readonly string[]).includes(k.parent)) uses.push({ user: node(k.child, r.a)!, used: node(k.parent, r.b)! });
      else connect(node(k.child, r.a), node(k.parent, r.b));
    }
  }
  for (const [table, columns] of Object.entries(LOOSE_LINKS)) for (const n of tables.has(table) ? columns : [])
    for (const r of (await c.query(`SELECT x.id AS a, x.${n} AS b FROM ${table} x WHERE ${own(MERGE_RULES[table]!.refs, "x")}`, [sourceId])).rows) for (const other of loose.get(r.b) ?? []) connect(node(table, r.a), other);
  if (tables.has("doc_record")) for (const r of (await c.query("SELECT l.document_id AS a, l.object_id AS b FROM doc_link l JOIN doc_record x ON x.id = l.document_id WHERE x.partner_id = $1", [sourceId])).rows) for (const other of loose.get(r.b) ?? []) connect(node("doc_record", r.a), other);

  const queue = [...byKey.values()].filter((n) => n.state === "final" || n.state === "taken");
  for (let n = queue.shift(); n; n = queue.shift()) for (const other of links.get(n) ?? []) if (other.state === "move") {
    other.state = "linked"; other.because = n.because ?? n;
    queue.push(other);
  }
  for (const n of byKey.values()) if (n.open && n.state !== "move")
    blockers.push({ code: n.state === "taken" ? "TAKEN" : n.state === "final" ? "OPEN" : "LINKED", table: n.table, id: n.id, number: n.number, ...(n.because ? { because: { table: n.because.table, number: n.because.number } } : {}) });

  // Erst Ansprechpartner, dann Standorte: ein bleibender Ansprechpartner hält seinen Standort
  const copies: Plan["copies"] = [];
  for (const table of COPIED) for (const used of tables.get(table) ?? [])
    if (uses.some((u) => u.used === used && u.user.state !== "move")) { used.state = "linked"; copies.push({ table, id: used.id }); }

  const access = async (id: string) => (await c.query(
    `SELECT m.id AS "membershipId", u.display_name AS name, u.email, (SELECT coalesce(array_agg(coalesce(nullif(r.name, ''), r.key) ORDER BY r.key), '{}') FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id) AS roles
     FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id = $1 AND m.active ORDER BY u.display_name, m.id`, [id])).rows as Access[];
  const accounts = { source: await access(sourceId), target: await access(targetId) };
  const nodes = [...byKey.values()];
  const token = createHash("sha256").update(JSON.stringify([
    sourceId, targetId, source["@odata.etag"], target["@odata.etag"], nodes.map((n) => `${n.table}:${n.id}:${n.state}`).sort(), blockers.length,
    [...accounts.source, ...accounts.target].map((a) => [a.membershipId, a.roles]),
  ])).digest("hex");
  return {
    source, target, nodes, blockers, copies, access: accounts, token,
    favorites: (await c.query("SELECT count(*)::int AS n FROM user_shortcut WHERE object = 'partner' AND record_id = $1", [sourceId])).rows[0].n,
    customValues: (await c.query("SELECT count(*)::int AS n FROM custom_value WHERE object = 'partner' AND record_id = $1", [sourceId])).rows[0].n,
  };
}

const empty = (v: unknown) => v === null || v === undefined || v === "";
const fieldsFor = (p: Principal) => FIELDS.filter((f) => !f.internal || p.permissions.has("partner.internal"));

async function describe(c: Client, p: Principal, plan: Plan) {
  const label = async (table: string, id: unknown) => (id ? (await c.query(`SELECT name FROM ${table} WHERE id = $1`, [id])).rows[0]?.name ?? "" : "");
  const show = async (key: string, row: Row) => (key === "PaymentTermID" ? label("payment_term", row[key]) : key === "SlaPolicyID" ? label("sla_policy", row[key]) : row[key] ?? "");
  const fields = [];
  for (const f of fieldsFor(p)) {
    const source = await show(f.key, plan.source), target = await show(f.key, plan.target);
    if (empty(source) && empty(target)) continue;
    fields.push({ key: f.key, source, target, same: source === target, suggest: empty(target) && !empty(source) });
  }
  const kept = new Map<string, { table: string; count: number; reason: string; numbers: string[] }>();
  for (const n of plan.nodes) if (n.state !== "move" && !(COPIED as readonly string[]).includes(n.table)) {
    const entry = kept.get(`${n.table}:${n.state}`) ?? { table: n.table, count: 0, reason: n.state, numbers: [] };
    entry.count++;
    if (n.number && entry.numbers.length < 10) entry.numbers.push(n.number);
    kept.set(`${n.table}:${n.state}`, entry);
  }
  if (plan.customValues) kept.set("custom_value", { table: "custom_value", count: plan.customValues, reason: "own", numbers: [] });
  const moving = plan.nodes.filter((n) => n.state === "move");
  const list = (x: Record<string, number>) => Object.entries(x).map(([table, n]) => ({ table, count: n }));
  const visible = async () => {
    const out: Record<string, number> = {};
    for (const [table, rule] of Object.entries(MERGE_RULES)) if (rule.portal) {
      const n = (await c.query(`SELECT count(*)::int AS n FROM ${table} x WHERE ${own(rule.refs, "x")}${rule.portal === true ? "" : ` AND (${rule.portal})`}`, [plan.target.ID])).rows[0].n as number;
      if (n) out[table] = n;
    }
    return out;
  };
  return {
    token: plan.token,
    source: brief(plan.source), target: brief(plan.target), fields,
    roles: { IsCustomer: !!(plan.source.IsCustomer || plan.target.IsCustomer), IsSupplier: !!(plan.source.IsSupplier || plan.target.IsSupplier), IsProspect: !!(plan.source.IsProspect || plan.target.IsProspect) },
    warnings: plan.source.Kind !== plan.target.Kind ? ["KIND_DIFFERS"] : [],
    moved: list({ ...count(moving), ...(plan.favorites ? { user_shortcut: plan.favorites } : {}) }),
    copied: list(count(plan.nodes.filter((n) => plan.copies.some((x) => x.id === n.id)))),
    kept: [...kept.values()],
    blockers: plan.blockers.slice(0, 200), blockerCount: plan.blockers.length,
    access: {
      source: plan.access.source, target: plan.access.target, mayMove: p.permissions.has("user.manage"),
      // Was Zugänge des Ziels neu sehen, was umgehängte Zugänge dort vorfinden und was sie verlieren
      gained: list(count(plan.nodes.filter((n) => n.portal && (n.state === "move" || plan.copies.some((x) => x.id === n.id))))),
      existing: plan.access.source.length ? list(await visible()) : [],
      lost: list(count(plan.nodes.filter((n) => n.portal && n.state !== "move" && !(COPIED as readonly string[]).includes(n.table)))),
    },
  };
}
const brief = (r: Row) => ({ id: r.ID, number: r.Number, name: r.Name, customerNumber: r.CustomerNumber, supplierNumber: r.SupplierNumber, status: r.Status, createdAt: r.CreatedAt });

interface MergeInput { sourceId: string; targetId: string; token: string; take: string[]; access: { membershipId: string; action: "move" | "disable" }[]; confirmAccess: boolean }

async function merge(c: Client, p: Principal, service: ODataService, x: MergeInput) {
  // Beide Partner sperren: neue Bezüge warten, gleichzeitige Zusammenführungen reihen sich ein
  await c.query("SELECT id FROM business_partner WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [[x.sourceId, x.targetId]]);
  const plan = await buildPlan(c, p, service, x.sourceId, x.targetId);
  if (plan.token !== x.token) throw new AppError(409, "PARTNER_MERGE_CHANGED");
  if (plan.blockers.length) throw new AppError(409, "PARTNER_MERGE_BLOCKED", { hint: [...new Set(plan.blockers.map((b) => b.code))].join(",") });

  const decisions = new Map(x.access.map((a) => [a.membershipId, a.action]));
  const moved = plan.nodes.filter((n) => n.state === "move");
  const gains = plan.nodes.some((n) => n.portal && (n.state === "move" || plan.copies.some((k) => k.id === n.id)));
  const decided = decisions.size === plan.access.source.length && plan.access.source.every((a) => decisions.has(a.membershipId));
  const moves = [...decisions].filter(([, action]) => action === "move").map(([id]) => id);
  if (!decided || ((moves.length || (plan.access.target.length && gains)) && !x.confirmAccess)) throw new AppError(422, "PARTNER_MERGE_ACCESS");
  if (moves.length && !p.permissions.has("user.manage")) throw new AppError(403, "FORBIDDEN");

  const known = fieldsFor(p), take = known.filter((f) => x.take.includes(f.key));
  if (take.length !== new Set(x.take).size) throw new AppError(422, "INVALID_VALUE");

  // Kopien für Standorte und Ansprechpartner, die ein bleibender Beleg weiter braucht
  const copyOf: Record<string, string> = {};
  for (const { id } of plan.copies) copyOf[id] = randomUUID();
  const result = (await c.query(
    "INSERT INTO partner_merge (tenant_id, source_id, target_id, taken, moved, kept, access, copies) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [p.tenantId, x.sourceId, x.targetId, take.map((f) => f.key), JSON.stringify(count(moved)), JSON.stringify(count(plan.nodes.filter((n) => n.state !== "move"))), JSON.stringify([...decisions].map(([membershipId, action]) => ({ membershipId, action }))), copyOf])).rows[0].id as string;

  const copy = (table: string, columns: string, site: string) => c.query(
    `INSERT INTO ${table} (id, tenant_id, partner_id, ${columns}${site ? ", site_id" : ""}) SELECT ($3::jsonb ->> x.id::text)::uuid, x.tenant_id, $2, ${columns.replace(/\w+/g, "x.$&")}${site} FROM ${table} x WHERE x.id = ANY($1::uuid[])`,
    [plan.copies.filter((k) => k.table === table).map((k) => k.id), x.targetId, copyOf]);
  await copy("site", "name, street, address_addition, postal_code, city, country, federal_state, phone, access_note, is_billing, is_delivery", "");
  // Der Standort eines kopierten Ansprechpartners ist ebenfalls kopiert, siehe buildPlan
  await copy("contact", "salutation, first_name, last_name, job_title, email, phone, mobile", ", ($3::jsonb ->> x.site_id::text)::uuid");

  // Alles in einer Anweisung: Fremdschlüssel mit Kunde prüft PostgreSQL erst an ihrem Ende
  const { keys } = await catalog(c);
  const byTable = new Map<string, string[]>();
  for (const n of moved) byTable.set(n.table, [...byTable.get(n.table) ?? [], n.id]);
  if (byTable.size) {
    const values: unknown[] = [x.sourceId, x.targetId, copyOf], steps: string[] = [], checks: string[] = [];
    for (const [table, ids] of byTable) {
      const columns = new Map<string, string>(MERGE_RULES[table]!.refs.map((r) => [r, `CASE WHEN x.${r} = $1 THEN $2 ELSE x.${r} END`]));
      if (plan.copies.length) for (const k of keys) if (k.child === table && (COPIED as readonly string[]).includes(k.parent)) {
        const column = k.pairs.find((q) => q.parent === "id")!.child;
        columns.set(column, `coalesce(($3::jsonb ->> x.${column}::text)::uuid, x.${column})`);
      }
      if (table === "site" || table === "contact") columns.set("is_primary", `x.is_primary AND NOT EXISTS (SELECT 1 FROM ${table} z WHERE z.partner_id = $2 AND z.is_primary)`);
      const step = `u${steps.length}`;
      steps.push(`${step} AS (UPDATE ${table} x SET ${[...columns].map(([k, v]) => `${k} = ${v}`).join(", ")} WHERE x.id = ANY($${values.push(ids)}::uuid[]) RETURNING 1)`);
      checks.push(`(SELECT count(*)::int FROM ${step}) AS ${table}`);
    }
    const done = (await c.query(`WITH ${steps.join(",\n")} SELECT ${checks.join(", ")}, $1::uuid, $2::uuid, $3::jsonb`, values)).rows[0];
    for (const [table, ids] of byTable) if (done[table] !== ids.length) throw new AppError(409, "PARTNER_MERGE_CHANGED");
  }
  await c.query("UPDATE user_shortcut o SET record_id = $2 WHERE object = 'partner' AND record_id = $1 AND NOT EXISTS (SELECT 1 FROM user_shortcut z WHERE z.object = 'partner' AND z.record_id = $2 AND z.user_id = o.user_id)", [x.sourceId, x.targetId]);

  if (moves.length) await c.query("UPDATE membership SET partner_id = $2 WHERE id = ANY($1::uuid[])", [moves, x.targetId]);
  await c.query("UPDATE membership SET active = false WHERE partner_id = $1 AND active", [x.sourceId]);

  // Stammdaten über den üblichen Schreibweg: Prüfung, Nummernkreise, Protokoll
  const change: Row = {};
  for (const role of ["IsCustomer", "IsSupplier", "IsProspect"]) if (plan.source[role] && !plan.target[role]) change[role] = true;
  for (const f of take) for (const column of f.columns) change[column] = plan.source[column] ?? null;
  if (change.InternalNote && plan.target.InternalNote) change.InternalNote = `${String(plan.target.InternalNote)}\n\n${String(change.InternalNote)}`;
  if (Object.keys(change).length) await service.execute({ method: "PATCH", url: `BusinessPartners(${x.targetId})`, headers: { "if-match": String(plan.target["@odata.etag"]) }, body: change }, p, c);
  await c.query("UPDATE business_partner t SET time_sheet_since = s.time_sheet_since FROM business_partner s WHERE t.id = $2 AND s.id = $1 AND t.time_sheet_since IS NULL AND s.time_sheet_since IS NOT NULL", [x.sourceId, x.targetId]);
  await c.query("UPDATE business_partner SET status = 'archived', merged_into_id = $2 WHERE id = $1", [x.sourceId, x.targetId]);
  const note = { source: plan.source.Number, target: plan.target.Number };
  await audit(c, p.tenantId, p.userId, "merge", "partner_merge", result, note);
  return { id: result, targetId: x.targetId };
}

export async function partnerMergePlugin(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db), config = { permission: "partner.merge" }, tags = ["partners"];
  const internal = (req: Parameters<typeof requirePrincipal>[0]) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return p;
  };

  app.get("/api/v1/partners/duplicate-pairs", {
    config, schema: { tags, summary: "Mögliche Dubletten im Bestand mit Begründung; geprüfte Paare nur auf Wunsch", querystring: { type: "object", additionalProperties: false, properties: { dismissed: { type: "string", enum: ["true", "false"] } } } },
  }, async (req) => db.asPrincipal(internal(req), (c) => duplicatePairs(c, (req.query as { dismissed?: string }).dismissed === "true")));

  app.post("/api/v1/partners/distinct", {
    config, schema: {
      tags, summary: "Zwei Partner als geprüft und verschieden vermerken",
      body: { type: "object", additionalProperties: false, required: ["firstId", "secondId"], properties: { firstId: uuid, secondId: uuid, reason: { type: "string", maxLength: 500 } } },
    },
  }, async (req, reply) => {
    const p = internal(req), b = req.body as { firstId: string; secondId: string; reason?: string };
    if (b.firstId === b.secondId) throw new AppError(422, "INVALID_VALUE");
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      "INSERT INTO partner_distinct (tenant_id, first_id, second_id, reason) VALUES ($1, least($2::uuid, $3::uuid), greatest($2::uuid, $3::uuid), $4) RETURNING id", [p.tenantId, b.firstId, b.secondId, b.reason?.trim() ?? ""]));
    return reply.code(201).send({ id: rows[0].id });
  });
  app.delete("/api/v1/partners/distinct/:id", { config, schema: { tags, summary: "Vermerk zurücknehmen; das Paar erscheint wieder", params: idParams } }, async (req, reply) => {
    const done = await db.asPrincipal(internal(req), (c) => c.query("DELETE FROM partner_distinct WHERE id = $1", [idOf(req)]));
    if (!done.rowCount) throw new AppError(404, "NOT_FOUND");
    return reply.code(204).send();
  });

  app.get("/api/v1/partners/merge-preview", {
    config, schema: {
      tags, summary: "Vergleich und Umfang einer Zusammenführung; ändert nichts",
      querystring: { type: "object", additionalProperties: false, required: ["sourceId", "targetId"], properties: { sourceId: { ...uuid, description: "wird stillgelegt" }, targetId: { ...uuid, description: "bleibt bestehen" } } },
    },
  }, async (req) => {
    const p = internal(req), q = req.query as { sourceId: string; targetId: string };
    return db.asPrincipal(p, async (c) => describe(c, p, await buildPlan(c, p, service, q.sourceId, q.targetId)));
  });

  app.post("/api/v1/partners/merge", {
    config, schema: {
      tags, summary: "Zusammenführen nach der Vorschau `token`; verlangt eine frische Bestätigung und lässt sich nicht zurücknehmen",
      body: {
        type: "object", additionalProperties: false, required: ["sourceId", "targetId", "token"],
        properties: {
          sourceId: uuid, targetId: uuid, token: { type: "string", pattern: "^[0-9a-f]{64}$" },
          take: { type: "array", uniqueItems: true, default: [], maxItems: FIELDS.length, items: { type: "string", enum: FIELDS.map((f) => f.key) } },
          access: { type: "array", default: [], maxItems: 500, items: { type: "object", additionalProperties: false, required: ["membershipId", "action"], properties: { membershipId: uuid, action: { type: "string", enum: ["move", "disable"] } } } },
          confirmAccess: { type: "boolean", default: false },
        },
      },
    },
  }, async (req) => {
    const p = internal(req);
    return db.asPrincipal(p, (c) => merge(c, p, service, req.body as MergeInput));
  });
}
