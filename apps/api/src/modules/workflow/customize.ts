import type { FastifyInstance } from "fastify";
import { checkCustomValue, CUSTOM_FORMATS, CUSTOM_OBJECTS, CUSTOM_TYPES, normalizeCustomValue, validateCustomField, type CustomField, type CustomObject } from "@nexora/domain";
import { sha256 } from "../../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, assertValid, pickLang, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { CUSTOM_COLUMNS } from "./records.ts";

const tags = ["customizing"];
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
/** Tabelle und Rechte je Art. Der Datensatz selbst wird unter den Zeilenrechten der anfragenden Person gelesen. */
const OBJECTS: Record<CustomObject, { table: string; read: string; internal: string; write: string; label: string }> = {
  ticket: { table: "task", read: "ticket.read", internal: "ticket.internal", write: "ticket.write", label: "title" }, partner: { table: "business_partner", read: "partner.read", internal: "partner.internal", write: "partner.write", label: "name" },
  asset: { table: "configuration_item", read: "ci.read", internal: "ci.internal", write: "ci.write", label: "name" }, order: { table: "service_order", read: "order.read", internal: "order.internal", write: "order.write", label: "title" },
  item: { table: "product", read: "product.read", internal: "product.read", write: "product.write", label: "name" }, contract: { table: "contract", read: "contract.read", internal: "contract.internal", write: "contract.write", label: "title" },
  project: { table: "project", read: "project.read", internal: "project.read", write: "project.write", label: "title" },
};
const fieldProperties = {
  object: { type: "string", enum: CUSTOM_OBJECTS }, key: { type: "string", maxLength: 40 }, type: { type: "string", enum: CUSTOM_TYPES }, labelDe: { type: "string", maxLength: 100 }, labelEn: { type: "string", maxLength: 100 }, help: { type: "string", maxLength: 300 }, required: { type: "boolean" },
  options: { type: "array", maxItems: 100, items: { type: "string", maxLength: 100 } }, format: { type: ["string", "null"], enum: [...CUSTOM_FORMATS, null] }, minValue: { type: ["string", "null"], maxLength: 19 }, maxValue: { type: ["string", "null"], maxLength: 19 },
  maxLength: { type: ["integer", "null"], minimum: 1, maximum: 2000 }, position: { type: "integer", minimum: 0, maximum: 9999 }, customerVisible: { type: "boolean" }, active: { type: "boolean" },
} as const;
const fieldBody = body(fieldProperties, ["object", "key", "type", "labelDe"]);
const complete = (b: Partial<CustomField>): CustomField => ({
  object: b.object!, key: b.key!.trim(), type: b.type!, labelDe: b.labelDe!.trim(), labelEn: b.labelEn?.trim() ?? "", help: b.help?.trim() ?? "", required: b.required ?? false, options: (b.options ?? []).map((o) => o.trim()), format: b.format ?? null,
  minValue: b.minValue || null, maxValue: b.maxValue || null, maxLength: b.maxLength ?? null, position: b.position ?? 10, customerVisible: b.customerVisible ?? false, active: b.active ?? true,
});
const COLUMNS = ["object", "key", "type", "label_de", "label_en", "help", "required", "options", "format", "min_value", "max_value", "max_length", "position", "customer_visible", "active"];
const rowOf = (x: CustomField) => [x.object, x.key, x.type, x.labelDe, x.labelEn, x.help, x.required, x.options, x.format, x.minValue, x.maxValue, x.maxLength, x.position, x.customerVisible, x.active];
const insertField = async (c: Client, p: Principal, x: CustomField) =>
  (await c.query(`INSERT INTO custom_field (tenant_id, ${COLUMNS.join(", ")}) VALUES ($1, ${COLUMNS.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id, version`, [p.tenantId, ...rowOf(x)])).rows[0];
const updateField = async (c: Client, id: string, x: CustomField) => (await c.query(`UPDATE custom_field SET ${COLUMNS.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1 RETURNING id, version`, [id, ...rowOf(x)])).rows[0];
/** Eine entfernte Option bliebe an Datensätzen stehen, wäre dort aber nicht mehr wählbar */
async function lostOptions(c: Client, id: string, x: CustomField): Promise<number> {
  return x.type !== "select" ? 0 : (await c.query("SELECT count(*)::int AS n FROM custom_value WHERE field_id = $1 AND value <> ALL($2)", [id, x.options])).rows[0].n;
}

/** Finanzkreise müssen lückenlos sein ; Debitoren- und Kreditorennummern sind zugleich Personenkonten */
const LOCKED_RANGES = ["invoice", "invoice_credit", "invoice_test", "dunning", "journal", "payment_run", "billing_run", "customer", "supplier"];

export function customizeRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const manage = { permission: "tenant.write" }, any = { permission: "tenant.read" };
  app.get("/api/v1/custom-fields", { config: manage, schema: { tags, summary: "Eigene Felder mit Nutzung", querystring: body({ object: { type: "string", enum: CUSTOM_OBJECTS } }) } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT ${CUSTOM_COLUMNS}, f.updated_at AS "updatedAt", (SELECT count(*)::int FROM custom_value v WHERE v.field_id = f.id) AS used FROM custom_field f WHERE $1::text IS NULL OR f.object = $1 ORDER BY f.object, f.position, f.key`, [(req.query as { object?: string }).object ?? null])).rows,
  })));
  app.get("/api/v1/custom-fields/:id/versions", { config: manage, schema: { tags, summary: "Frühere Definitionen eines Feldes", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT number, definition, author_name AS "authorName", created_at AS "createdAt" FROM custom_field_version WHERE field_id = $1 ORDER BY number DESC`, [idOf(req)])).rows,
  })));
  app.post("/api/v1/custom-fields", { config: manage, schema: { tags, summary: "Eigenes Feld anlegen", body: fieldBody } }, async (req, reply) => {
    const p = requirePrincipal(req), x = complete(req.body as Partial<CustomField>);
    assertValid(validateCustomField(x));
    return reply.code(201).send(await db.asPrincipal(p, (c) => insertField(c, p, x)));
  });
  app.put("/api/v1/custom-fields/:id", { config: manage, schema: { tags, summary: "Eigenes Feld ändern; Art, Schlüssel und Typ stehen fest. Verlangt If-Match", params: idParams, body: fieldBody } }, async (req) => {
    const p = requirePrincipal(req), x = complete(req.body as Partial<CustomField>);
    assertValid(validateCustomField(x));
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version FROM custom_field WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (await lostOptions(c, idOf(req), x)) throw validationError([{ field: "options", code: "CUSTOM_OPTION_USED" }]);
      return updateField(c, idOf(req), x);
    });
  });
  // ── Austausch der Definition, z. B. zwischen Test- und Echtsystem ──
  app.get("/api/v1/custom-fields/export", { config: manage, schema: { tags, summary: "Definitionen als JSON" } }, async (req, reply) => {
    const rows = await db.asPrincipal(requirePrincipal(req), async (c) => (await c.query(`SELECT ${CUSTOM_COLUMNS} FROM custom_field f ORDER BY f.object, f.position, f.key`)).rows);
    return reply.header("content-disposition", 'attachment; filename="eigene-felder.json"').send({ format: "nexora-custom-fields", version: 1, fields: rows.map((r) => complete(r)) });
  });
  app.post("/api/v1/custom-fields/import", { config: manage, schema: { tags, summary: "Definitionen einspielen; dryRun zeigt nur, was geschähe. Alles oder nichts", body: body({ dryRun: { type: "boolean", default: true }, format: { type: "string", const: "nexora-custom-fields" }, version: { type: "integer", const: 1 }, fields: { type: "array", minItems: 1, maxItems: 300, items: fieldBody } }, ["format", "version", "fields"]) } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { dryRun: boolean; fields: Partial<CustomField>[] }, list = b.fields.map(complete), seen = new Set<string>();
    return db.asPrincipal(p, async (c) => {
      const result = [], issues = [];
      for (const [i, x] of list.entries()) {
        const at = `fields/${i}`, name = `${x.object}.${x.key}`;
        const own = validateCustomField(x).map((e) => ({ field: `${at}/${e.field}`, code: e.code }));
        if (seen.has(name)) own.push({ field: `${at}/key`, code: "DUPLICATE" });
        seen.add(name);
        const old = (await c.query(`SELECT ${CUSTOM_COLUMNS} FROM custom_field f WHERE f.object = $1 AND f.key = $2 FOR UPDATE`, [x.object, x.key])).rows[0];
        if (old && old.type !== x.type) own.push({ field: `${at}/type`, code: "CUSTOM_FIELD_FIXED" });
        else if (old && (await lostOptions(c, old.id, x))) own.push({ field: `${at}/options`, code: "CUSTOM_OPTION_USED" });
        issues.push(...own);
        const action = own.length ? "error" : !old ? "create" : JSON.stringify(complete(old)) === JSON.stringify(x) ? "unchanged" : "update";
        result.push({ object: x.object, key: x.key, label: x.labelDe, action });
        if (b.dryRun || own.length) continue;
        if (action === "create") await insertField(c, p, x); else if (action === "update") await updateField(c, old.id, x);
      }
      if (!b.dryRun) assertValid(issues);
      return { applied: !b.dryRun, value: result, issues };
    });
  });

  // ── Werte am Datensatz ──
  const target = { type: "object", required: ["object", "id"], properties: { object: { type: "string", enum: CUSTOM_OBJECTS }, id: uuid } } as const;
  const load = async (c: Client, p: Principal, object: CustomObject, id: string) => {
    const o = OBJECTS[object];
    if (!p.permissions.has(o.read)) throw new AppError(403, "FORBIDDEN");
    if (!(await c.query(`SELECT 1 FROM ${o.table} WHERE id = $1`, [id])).rowCount) throw new AppError(404, "NOT_FOUND");
    // Zeilenrechte halten interne Felder von Kunden fern; intern entscheidet zusätzlich das Leserecht für Internes
    const { rows } = await c.query(`SELECT ${CUSTOM_COLUMNS}, v.value FROM custom_field f LEFT JOIN custom_value v ON v.field_id = f.id AND v.record_id = $2 WHERE f.object = $1 AND f.active AND (f.customer_visible OR $3) ORDER BY f.position, f.key`, [object, id, !p.partnerId && p.permissions.has(o.internal)]);
    return { fields: rows, version: sha256(JSON.stringify(rows.map((r) => [r.id, r.version, r.value]))).slice(0, 16) };
  };
  const view = (p: Principal, object: CustomObject, d: Awaited<ReturnType<typeof load>>, en: boolean) => ({
    version: d.version, editable: !p.partnerId && p.permissions.has(OBJECTS[object].write),
    fields: d.fields.map((f) => ({ key: f.key, label: (en && f.labelEn) || f.labelDe, type: f.type, value: f.value ?? "", ...(p.partnerId ? {} : { required: f.required, help: f.help, options: f.options, format: f.format, minValue: f.minValue, maxValue: f.maxValue, maxLength: f.maxLength, customerVisible: f.customerVisible }) })),
  });
  // Auch für das Portal: Zeilenrechte und die Prüfung in load() begrenzen Kunden auf eigene Datensätze und freigegebene Felder
  app.get("/api/v1/custom-values/:object/:id", { config: { permission: "partner.read" }, schema: { tags, summary: "Eigene Felder eines Datensatzes; Kunden sehen nur freigegebene", params: target } }, async (req) => {
    const p = requirePrincipal(req), t = req.params as { object: CustomObject; id: string };
    return db.asPrincipal(p, async (c) => view(p, t.object, await load(c, p, t.object, t.id), pickLang(req.headers["accept-language"]) === "en"));
  });
  app.put("/api/v1/custom-values/:object/:id", { config: any, schema: { tags, summary: "Eigene Felder eines Datensatzes speichern. Verlangt If-Match", params: target, body: body({ values: { type: "object", maxProperties: 300, additionalProperties: { anyOf: [{ type: "string", maxLength: 2000 }, { type: "number" }, { type: "boolean" }, { type: "null" }] } } }, ["values"]) } }, async (req) => {
    const p = requirePrincipal(req), t = req.params as { object: CustomObject; id: string }, input = (req.body as { values: Record<string, unknown> }).values, o = OBJECTS[t.object];
    if (p.partnerId || !p.permissions.has(o.write)) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      // Die Zeilensperre am Datensatz reiht gleichzeitige Speicherungen
      if (!(await c.query(`SELECT 1 FROM ${o.table} WHERE id = $1 FOR UPDATE`, [t.id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const d = await load(c, p, t.object, t.id), match = req.headers["if-match"];
      if (!match) throw new AppError(428, "PRECONDITION_REQUIRED");
      if (match !== "*" && match !== `W/"${d.version}"`) throw new AppError(412, "CONFLICT_VERSION");
      const issues = Object.keys(input).filter((k) => !d.fields.some((f) => f.key === k)).map((k) => ({ field: k, code: "INVALID_VALUE" }));
      const changes: [string, string][] = [];
      for (const f of d.fields) {
        const value = f.key in input ? normalizeCustomValue(f.type, input[f.key]) : f.value ?? "", code = checkCustomValue(f, value);
        if (code) issues.push({ field: f.key, code }); else if (value !== (f.value ?? "")) changes.push([f.id, value]);
      }
      assertValid(issues);
      for (const [field, value] of changes)
        if (value) await c.query("INSERT INTO custom_value (tenant_id, object, field_id, record_id, value) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id, record_id, field_id) DO UPDATE SET value = excluded.value", [p.tenantId, t.object, field, t.id, value]);
        else await c.query("DELETE FROM custom_value WHERE field_id = $1 AND record_id = $2", [field, t.id]);
      return view(p, t.object, await load(c, p, t.object, t.id), pickLang(req.headers["accept-language"]) === "en");
    });
  });
  app.get("/api/v1/custom-filters/:object", { config: any, schema: { tags, summary: "Filterbare eigene Felder einer Liste", params: { type: "object", required: ["object"], properties: { object: { type: "string", enum: CUSTOM_OBJECTS } } } } }, async (req) => {
    const p = requirePrincipal(req), { object } = req.params as { object: CustomObject }, en = pickLang(req.headers["accept-language"]) === "en";
    if (p.partnerId || !p.permissions.has(OBJECTS[object].internal)) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(`SELECT ${CUSTOM_COLUMNS} FROM custom_field f WHERE f.object = $1 AND f.active AND f.type <> 'area' ORDER BY f.position, f.key`, [object])).rows.map((f) => ({ key: f.key, label: (en && f.labelEn) || f.labelDe, type: f.type, options: f.options })) }));
  });

  // ── Nummernkreise ──
  const RANGE = "SELECT object, prefix, next_value::text AS \"nextValue\", max_value::text AS \"maxValue\", (max_value - next_value + 1)::text AS free FROM number_range";
  const ranged = (r: { object: string; prefix: string; nextValue: string; maxValue: string; free: string }) => ({ ...r, locked: LOCKED_RANGES.includes(r.object), preview: `${r.prefix}${r.nextValue}`, version: sha256(`${r.prefix}|${r.nextValue}`).slice(0, 16) });
  app.get("/api/v1/number-ranges", { config: manage, schema: { tags, summary: "Nummernkreise mit nächster Nummer" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${RANGE} ORDER BY object`)).rows.map(ranged) })));
  app.put("/api/v1/number-ranges/:object", {
    config: manage, schema: { tags, summary: "Präfix ändern oder nächste Nummer erhöhen. Verlangt If-Match", params: { type: "object", required: ["object"], properties: { object: { type: "string", maxLength: 40 } } }, body: body({ prefix: { type: "string", maxLength: 10, pattern: "^[A-Za-z0-9ÄÖÜäöüß/_-]*$" }, nextValue: { type: "string", pattern: "^[1-9]\\d{0,14}$" } }, ["prefix", "nextValue"]) },
  }, async (req) => {
    const p = requirePrincipal(req), { object } = req.params as { object: string }, b = req.body as { prefix: string; nextValue: string };
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query(`${RANGE} WHERE object = $1 FOR UPDATE`, [object])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      const old = ranged(row), match = req.headers["if-match"];
      if (!match) throw new AppError(428, "PRECONDITION_REQUIRED");
      if (match !== `W/"${old.version}"`) throw new AppError(412, "CONFLICT_VERSION");
      if (old.locked) throw new AppError(409, "NUMBER_RANGE_LOCKED");
      if (BigInt(b.nextValue) < BigInt(old.nextValue) || BigInt(b.nextValue) > BigInt(old.maxValue)) throw validationError([{ field: "nextValue", code: "NUMBER_RANGE_LOWER" }]);
      await c.query("UPDATE number_range SET prefix = $2, next_value = $3 WHERE object = $1", [object, b.prefix, b.nextValue]);
      const changes = { ...(b.prefix !== old.prefix ? { prefix: { old: old.prefix, new: b.prefix } } : {}), ...(b.nextValue !== old.nextValue ? { next_value: { old: old.nextValue, new: b.nextValue } } : {}) };
      if (Object.keys(changes).length) await audit(c, p.tenantId, p.userId, "update", "number_range", null, { object, ...changes });
      return ranged((await c.query(`${RANGE} WHERE object = $1`, [object])).rows[0]);
    });
  });
}
