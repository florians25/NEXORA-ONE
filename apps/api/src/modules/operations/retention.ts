import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal, type JobHandler } from "../communication/jobs.ts";
import { oneOf } from "../finance/base.ts";
import { assertVersion } from "../rest.ts";

/** Bereiche mit einstellbarer Löschfrist. Protokoll und finale Belege gehören bewusst nicht dazu (docs/module/betrieb.md). Mindestwerte wie in der Datenbank. */
export const RETENTION_AREAS = {
  mail_outbound: { column: "mail_outbound_days", min: 90 }, mail_inbound: { column: "mail_inbound_days", min: 30 }, notification: { column: "notification_days", min: 90 }, job: { column: "job_days", min: 14 },
  service_call: { column: "service_call_days", min: 30 },
} as const;
type Area = keyof typeof RETENTION_AREAS;
const AREAS = Object.keys(RETENTION_AREAS) as Area[], MAX = 3650;

export const retentionJobs: Record<string, JobHandler> = {
  "retention.apply": {
    async run(job, { db }) {
      // Große Altbestände in Abschnitten; was danach noch übrig ist, folgt am nächsten Tag
      for (let i = 0; i < 40; i++) if (!(await db.asPrincipal(systemPrincipal(job.tenant_id), (c) => c.query("SELECT apply_retention() AS more"))).rows[0].more) return;
    },
  },
};

const due = async (c: Client, area: Area, days: number) =>
  (await c.query("SELECT count(*)::int AS count, min(created_at) AS oldest FROM retention_due($1, now() - make_interval(days => $2))", [area, days])).rows[0] as { count: number; oldest: Date | null };
function assertDays(area: Area, days: number) {
  if (days < RETENTION_AREAS[area].min || days > MAX) throw validationError([{ field: "days", code: "INVALID_VALUE" }]);
}

export function retentionSettings(app: FastifyInstance, { db }: { db: Database }) {
  const config = { permission: "privacy.manage" }, tags = ["privacy"], days = { type: "integer", minimum: 1, maximum: MAX } as const;

  app.get("/api/v1/privacy/periods", { config, schema: { tags, summary: "Löschfristen für E-Mails, Hinweise und Aufgaben mit den letzten Läufen; ohne Frist wird nichts gelöscht" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const row = (await c.query("SELECT * FROM data_retention")).rows[0];
    const totals = (await c.query(`SELECT (SELECT count(*)::int FROM mail_outbound) AS mail_outbound, (SELECT count(*)::int FROM mail_inbound) AS mail_inbound, (SELECT count(*)::int FROM job) AS job, ((SELECT count(*) FROM service_call) + (SELECT count(*) FROM follow_up WHERE status <> 'open'))::int AS service_call`)).rows[0];
    return {
      version: row.version,
      value: await Promise.all(AREAS.map(async (area) => ({ area, days: row[RETENTION_AREAS[area].column] as number | null, min: RETENTION_AREAS[area].min, max: MAX, total: (totals[area] as number | undefined) ?? null }))),
      runs: (await c.query(`SELECT id, area, days, deleted, cutoff, created_at AS "at" FROM data_retention_run ORDER BY created_at DESC, id LIMIT 50`)).rows,
    };
  }));
  app.get("/api/v1/privacy/periods/preview", {
    config, schema: { tags, summary: "Wie viele Einträge eine Frist heute löschen würde", querystring: { type: "object", additionalProperties: false, required: ["area", "days"], properties: { area: oneOf(AREAS), days: { type: "string", pattern: "^[1-9]\\d{0,3}$" } } } },
  }, async (req) => {
    const { area } = req.query as { area: Area }, n = Number((req.query as { days: string }).days);
    assertDays(area, n);
    return db.asPrincipal(requirePrincipal(req), (c) => due(c, area, n));
  });
  app.put("/api/v1/privacy/periods/:area", {
    config, schema: {
      tags, summary: "Frist setzen oder ausschalten; eine Frist verlangt die Anzahl aus der Vorschau. Verlangt If-Match", params: { type: "object", required: ["area"], properties: { area: oneOf(AREAS) } },
      body: { type: "object", additionalProperties: false, required: ["days"], properties: { days: { ...days, type: ["integer", "null"] }, previewed: { type: "integer", minimum: 0, description: "Anzahl aus der Vorschau" } } },
    },
  }, async (req, reply) => {
    const { area } = req.params as { area: Area }, b = req.body as { days: number | null; previewed?: number };
    if (b.days !== null) assertDays(area, b.days);
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const row = (await c.query("SELECT version FROM data_retention FOR UPDATE")).rows[0];
      assertVersion(req.headers["if-match"], row.version);
      if (b.days !== null) {
        if (b.previewed === undefined) throw validationError([{ field: "previewed", code: "REQUIRED" }]);
        // Es würde mehr gelöscht als gezeigt: erst neu ansehen
        if ((await due(c, area, b.days)).count > b.previewed) throw new AppError(409, "RETENTION_PREVIEW");
      }
      await c.query(`UPDATE data_retention SET ${RETENTION_AREAS[area].column} = $1`, [b.days]);
    });
    return reply.code(204).send();
  });
}
