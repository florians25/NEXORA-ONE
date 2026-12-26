import { ctlRate, ctlRateHints, subtract, type CtlRateInput } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { internalPrincipal, todayOf } from "../contracts/store.ts";
import { money, percent, string } from "../finance/base.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";

// Stundensatz-Kalkulation. Alle Werte gibt der Anwender vor; gesetzliche Grenzen führen nur zu Hinweisen. Das Modul schreibt keinen internen Satz.

const FIELDS: Record<keyof CtlRateInput, string> = { salary: "salary", social: "social", workdays: "workdays", vacation: "vacation", sick: "sick", holidays: "holidays", hoursPerDay: "hours_per_day", productive: "productive", overhead: "overhead", profit: "profit" };
const KEYS = Object.keys(FIELDS) as (keyof CtlRateInput)[];
interface SchemeInput extends CtlRateInput { name: string; qualificationId: string | null; note: string }
const COLUMNS = `s.id, s.version, 'W/"' || s.version || '"' AS etag, s.name, s.qualification_id AS "qualificationId", q.name AS qualification, s.note, ${KEYS.map((k) => `s.${FIELDS[k]}::text AS "${k}"`).join(", ")}`;

function calculate(x: CtlRateInput) {
  const r = ctlRate(x);
  if ("issues" in r) throw validationError(r.issues);
  return r;
}
/** Heute geltender interner Satz der Rolle, sonst der allgemeine; Sätze einzelner Personen bleiben außen vor */
async function internalRate(c: Client, qualificationId: string | null, today: string) {
  return (await c.query(
    `SELECT r.rate::numeric(14,2)::text AS rate, r.valid_from::text AS "validFrom", r.qualification_id IS NOT NULL AS own FROM internal_rate r WHERE r.user_id IS NULL AND (r.qualification_id IS NULL OR r.qualification_id = $1) AND r.valid_from <= $2 ORDER BY r.qualification_id IS NULL, r.valid_from DESC LIMIT 1`, [qualificationId, today])).rows[0] as { rate: string; validFrom: string; own: boolean } | undefined;
}
async function evaluate(c: Client, x: CtlRateInput, qualificationId: string | null, today: string) {
  const r = calculate(x), internal = await internalRate(c, qualificationId, today) ?? null;
  return { ...r, hints: ctlRateHints(x, today), internal: internal && { ...internal, toLabour: subtract(internal.rate, r.labour), toCost: subtract(internal.rate, r.cost) } };
}

export function rateRoutes(app: FastifyInstance, db: Database) {
  // Lesen und Rechnen nur mit controlling.rates, Speichern zusätzlich mit controlling.write
  const config = { permission: "controlling.rates" }, tags = ["controlling"], U = "/api/v1/controlling/rate-schemes", days = { type: "string", pattern: "^\\d{1,3}(\\.\\d)?$" } as const, surcharge = { type: "string", pattern: "^\\d{1,4}(\\.\\d{1,2})?$" } as const;
  const numbers = { salary: money, social: percent, workdays: days, vacation: days, sick: days, holidays: days, hoursPerDay: { type: "string", pattern: "^\\d{1,2}(\\.\\d{1,2})?$" }, productive: percent, overhead: surcharge, profit: surcharge }, qualificationId = { ...uuid, type: ["string", "null"] };
  const body = { type: "object", additionalProperties: false, required: ["name", "qualificationId", "note", ...KEYS], properties: { name: string(100), qualificationId, note: string(500), ...numbers } };
  const values = (b: SchemeInput) => {
    calculate(b);
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    return [b.name.trim(), b.qualificationId, b.note.trim(), ...KEYS.map((k) => b[k])];
  };
  const columns = ["name", "qualification_id", "note", ...KEYS.map((k) => FIELDS[k])];
  const write = (req: Parameters<typeof internalPrincipal>[0]) => { const p = internalPrincipal(req); if (!p.permissions.has("controlling.write")) throw new AppError(403, "FORBIDDEN"); return p; };
  const lock = async (c: Client, id: string, ifMatch: string | undefined) => {
    const row = (await c.query("SELECT version FROM ctl_rate_scheme WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
  };
  app.get(U, { config, schema: { tags, summary: "Kalkulationsschemata mit Rechenweg und Vergleich zum hinterlegten internen Satz" } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const today = await todayOf(c, p), out = [];
      for (const { version: _, ...s } of (await c.query(`SELECT ${COLUMNS} FROM ctl_rate_scheme s LEFT JOIN qualification q ON q.id = s.qualification_id ORDER BY lower(s.name)`)).rows) out.push({ ...s, result: await evaluate(c, s, s.qualificationId, today) });
      return { value: out, qualifications: (await c.query("SELECT id, name FROM qualification ORDER BY lower(name)")).rows };
    });
  });
  app.post(`${U}/calculate`, { config, schema: { tags, summary: "Stundensatz rechnen, ohne zu speichern", body: { type: "object", additionalProperties: false, required: KEYS, properties: { ...numbers, qualificationId } } } }, async (req) => {
    const p = internalPrincipal(req), b = req.body as SchemeInput;
    return db.asPrincipal(p, async (c) => evaluate(c, b, b.qualificationId ?? null, await todayOf(c, p)));
  });
  app.post(U, { config, schema: { tags, summary: "Kalkulationsschema speichern", body } }, async (req, reply) => {
    const p = write(req), list = values(req.body as SchemeInput);
    const id = await db.asPrincipal(p, async (c) => (await c.query(`INSERT INTO ctl_rate_scheme (tenant_id, ${columns.join(", ")}) VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`, [p.tenantId, ...list])).rows[0].id);
    return reply.code(201).send({ id });
  });
  app.put(`${U}/:id`, { config, schema: { tags, summary: "Kalkulationsschema ändern", params: idParams, body } }, async (req, reply) => {
    const p = write(req), list = values(req.body as SchemeInput);
    await db.asPrincipal(p, async (c) => { await lock(c, idOf(req), req.headers["if-match"]); await c.query(`UPDATE ctl_rate_scheme SET ${columns.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [idOf(req), ...list]); });
    return reply.code(204).send();
  });
  app.delete(`${U}/:id`, { config, schema: { tags, summary: "Kalkulationsschema löschen", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(write(req), async (c) => { await lock(c, idOf(req), req.headers["if-match"]); await c.query("DELETE FROM ctl_rate_scheme WHERE id = $1", [idOf(req)]); });
    return reply.code(204).send();
  });
}
