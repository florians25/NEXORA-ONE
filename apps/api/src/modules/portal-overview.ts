import type { FastifyInstance } from "fastify";
import { subtract } from "@nexora/domain";
import { elevated, type Client, type Database } from "../db.ts";
import { requireCustomer, type Customer } from "./portal.ts";

// Suche, Auswertung und Zusatzangaben der Startseite für Kunden. Jede Abfrage bindet das Unternehmen aus der Sitzung als $1
// und nennt ihre Spalten selbst: Kosten, interne Notizen und Namen von Beschäftigten gehören nie hinein.

interface Kind { kind: string; permission: string; sql: string }
/** Sucht in `text`; dieselbe Sichtbarkeit wie die Liste des Bereichs. Spalten: id, number, title, status, at, text */
const KINDS: Kind[] = [
  { kind: "ticket", permission: "ticket.read", sql: `SELECT id, number, title, CASE WHEN status = 'waiting' AND wait_reason = 'customer' THEN 'waiting_customer' ELSE status END AS status, updated_at AS at, concat_ws(' ', number, title, description) AS text FROM task WHERE partner_id = $1` },
  { kind: "device", permission: "ci.read", sql: `SELECT id, number, name AS title, '' AS status, updated_at AS at, concat_ws(' ', number, name, serial_number, inventory_number, manufacturer, model, room) AS text FROM configuration_item WHERE partner_id = $1 AND managed` },
  { kind: "visit", permission: "order.read", sql: `SELECT id, number, title, '' AS status, updated_at AS at, concat_ws(' ', number, title) AS text FROM service_order WHERE partner_id = $1` },
  { kind: "repair", permission: "repair.read", sql: `SELECT id, number, device_name AS title, status, updated_at AS at, concat_ws(' ', number, device_name, serial_number) AS text FROM repair_order WHERE partner_id = $1` },
  { kind: "quote", permission: "sales.read", sql: `SELECT id, number, title, '' AS status, sent_at AS at, concat_ws(' ', number, title, customer_reference) AS text FROM sales_document WHERE partner_id = $1 AND kind = 'quote' AND sent_at IS NOT NULL AND status IN ('sent', 'accepted', 'rejected', 'expired', 'superseded')` },
  { kind: "invoice", permission: "invoice.read", sql: `SELECT id, number, title, '' AS status, invoice_date::timestamptz AS at, concat_ws(' ', number, title) AS text FROM invoice WHERE partner_id = $1 AND status = 'issued'` },
  { kind: "contract", permission: "contract.read", sql: `SELECT id, number, title, '' AS status, updated_at AS at, concat_ws(' ', number, title, customer_reference) AS text FROM contract WHERE partner_id = $1 AND status NOT IN ('draft', 'cancelled')` },
  { kind: "project", permission: "project.read", sql: `SELECT id, number, title, status, updated_at AS at, concat_ws(' ', number, title) AS text FROM project WHERE partner_id = $1 AND portal_visible AND NOT template AND status IN ('active', 'on_hold', 'completed')` },
];
const PER_KIND = 6;
const words = (q: string) => q.trim().split(/\s+/).slice(0, 8).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);

/** Kalendertag im Kalender des Dienstleisters */
const TODAY = "(now() AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = current_tenant()))::date";

/** Laufende Guthaben und Kontingente mit freiem Rest, das knappste zuerst */
const ACCOUNTS = `SELECT k.id AS "contractId", k.title AS contract, a.name, a.unit, coalesce(sum(e.amount), 0)::numeric(14,2) AS balance, coalesce(sum(e.reserved), 0)::numeric(14,2) AS reserved,
    coalesce(a.grant_amount, a.planned_amount)::text AS frame
  FROM contract_account a JOIN contract k ON k.id = a.contract_id LEFT JOIN contract_entry e ON e.account_id = a.id
  WHERE k.partner_id = $1 AND k.status IN ('active', 'terminated') AND a.active AND a.valid_from <= ${TODAY} AND (a.valid_to IS NULL OR a.valid_to >= ${TODAY})
  GROUP BY k.id, a.id ORDER BY k.number, lower(a.name) LIMIT 6`;
const EXPIRING = `SELECT id, name, number, warranty_until::text AS "warrantyUntil" FROM configuration_item
  WHERE partner_id = $1 AND managed AND present AND warranty_until BETWEEN ${TODAY} AND ${TODAY} + 90 ORDER BY warranty_until, lower(name) LIMIT 5`;
const PROVIDER = "SELECT name, phone, email FROM tenant WHERE id = current_tenant()";

/** Was die Startseite zusätzlich zeigt: Kontakt zum Dienstleister, freie Guthaben, bald endende Garantien */
export async function homeExtras(c: Client, p: Customer) {
  const may = (x: string) => p.permissions.has(x);
  return elevated(c, p, async () => {
    const rows = async (sql: string) => (await c.query(sql, [p.partnerId])).rows;
    return {
      provider: (await c.query(PROVIDER)).rows[0] as { name: string; phone: string; email: string },
      ...(may("contract.read") ? { accounts: (await rows(ACCOUNTS)).map(({ balance, reserved, ...a }) => ({ ...a, free: subtract(balance, reserved) })) } : {}),
      ...(may("ci.read") ? { expiring: await rows(EXPIRING) } : {}),
    };
  });
}

const share = (target: string) => `count(*) FILTER (WHERE target = '${target}' AND (stopped_at IS NOT NULL OR due_at < now()))::int AS ${target}_total,
  count(*) FILTER (WHERE target = '${target}' AND stopped_at <= due_at)::int AS ${target}_met`;

async function report(c: Client, p: Customer, count: number) {
  const may = (x: string) => p.permissions.has(x);
  return elevated(c, p, async () => {
    const zone = (await c.query("SELECT time_zone FROM tenant WHERE id = current_tenant()")).rows[0].time_zone as string;
    // Volle Kalendermonate im Kalender des Dienstleisters, der laufende zuletzt
    const span = (await c.query("SELECT to_char(d, 'YYYY-MM') AS month, d AT TIME ZONE $1 AS start FROM generate_series(date_trunc('month', now() AT TIME ZONE $1) - make_interval(months => $2 - 1), date_trunc('month', now() AT TIME ZONE $1), interval '1 month') d ORDER BY d", [zone, count])).rows as { month: string; start: Date }[];
    const from = span[0]!.start, own = [p.partnerId, from];
    const one = async (sql: string) => (await c.query(sql, own)).rows[0];
    const perMonth = async (table: string, column: string, more = "") => new Map((await c.query(
      `SELECT to_char(${column} AT TIME ZONE $3, 'YYYY-MM') AS month, count(*)::int AS n FROM ${table} WHERE partner_id = $1 AND ${column} >= $2 ${more} GROUP BY 1`, [...own, zone])).rows.map((r) => [r.month as string, r.n as number]));
    const KEPT = "AND status NOT IN ('rejected', 'cancelled')";
    const tickets = may("ticket.read") ? await (async () => {
      const received = await perMonth("task", "created_at", KEPT), resolved = await perMonth("task", "resolved_at", KEPT);
      const sums = await one(`SELECT count(*) FILTER (WHERE created_at >= $2)::int AS received, count(*) FILTER (WHERE resolved_at >= $2)::int AS resolved,
          count(*) FILTER (WHERE created_at >= $2 AND type = 'incident')::int AS incidents, count(*) FILTER (WHERE created_at >= $2 AND type = 'request')::int AS requests,
          count(*) FILTER (WHERE status NOT IN ('resolved', 'closed'))::int AS open,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM resolved_at - created_at) / 60) FILTER (WHERE resolved_at >= $2))::int AS "medianMinutes" FROM task WHERE partner_id = $1 ${KEPT}`);
      const kept = await one(`SELECT ${share("response")}, ${share("resolution")} FROM sla_clock s WHERE partner_id = $1 AND started_at >= $2 AND EXISTS (SELECT 1 FROM task t WHERE t.id = s.task_id ${KEPT.replace("status", "t.status")})`);
      const rating = await one(`SELECT round(avg(score), 1)::text AS average, count(*)::int AS count FROM ticket_rating WHERE partner_id = $1 AND created_at >= $2`);
      return {
        ...sums, rating, response: { met: kept.response_met, total: kept.response_total }, resolution: { met: kept.resolution_met, total: kept.resolution_total },
        months: span.map(({ month }) => ({ month, received: received.get(month) ?? 0, resolved: resolved.get(month) ?? 0 })),
      };
    })() : undefined;
    const devices = may("ticket.read") && may("ci.read") ? (await c.query(
      `SELECT i.id, i.name, i.number, count(*)::int AS count FROM task_ci x JOIN task t ON t.id = x.task_id JOIN configuration_item i ON i.id = x.ci_id
       WHERE i.partner_id = $1 AND i.managed AND t.partner_id = $1 AND t.created_at >= $2 ${KEPT.replace("status", "t.status")} GROUP BY i.id ORDER BY 4 DESC, lower(i.name) LIMIT 5`, own)).rows : undefined;
    return {
      from: span[0]!.month, to: span.at(-1)!.month, tickets, devices,
      visits: may("order.read") ? (await one("SELECT count(*)::int AS n FROM service_order WHERE partner_id = $1 AND completed_at >= $2")).n as number : undefined,
      repairs: may("repair.read") ? (await one("SELECT count(*)::int AS n FROM repair_order WHERE partner_id = $1 AND received_at >= $2 AND status <> 'cancelled'")).n as number : undefined,
    };
  });
}

export function portalOverviewRoutes(app: FastifyInstance, db: Database) {
  const tags = ["portal"];
  app.get("/api/v1/portal/search", {
    schema: {
      tags, summary: "Suche im eigenen Bestand: Anliegen, Geräte, Termine, Reparaturen, Angebote, Rechnungen, Verträge, Projekte; je Art nur mit Leserecht",
      querystring: { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 2, maxLength: 100 } } },
    },
  }, async (req) => {
    const p = requireCustomer(req), terms = words((req.query as { q: string }).q), kinds = KINDS.filter((k) => p.permissions.has(k.permission));
    if (!terms.length || !kinds.length) return { groups: [] };
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const groups: { kind: string; more: boolean; hits: object[] }[] = [];
      for (const k of kinds) {
        const { rows } = await c.query(`SELECT id, number, title, status, at FROM (${k.sql}) x WHERE text ILIKE ALL($2) ORDER BY lower(number) = lower($3) DESC, at DESC NULLS LAST LIMIT ${PER_KIND + 1}`, [p.partnerId, terms, (req.query as { q: string }).q.trim()]);
        if (rows.length) groups.push({ kind: k.kind, more: rows.length > PER_KIND, hits: rows.slice(0, PER_KIND) });
      }
      return { groups };
    }));
  });

  app.get("/api/v1/portal/report", {
    schema: {
      tags, summary: "Auswertung des eigenen Service über volle Monate: Anliegen, eingehaltene Zusagen, Bewertung, Einsätze, Reparaturen",
      querystring: { type: "object", additionalProperties: false, properties: { months: { type: "string", enum: ["3", "6", "12"] } } },
    },
  }, async (req) => {
    const p = requireCustomer(req);
    return db.asPrincipal(p, (c) => report(c, p, Number((req.query as { months?: string }).months ?? 12)));
  });
}
