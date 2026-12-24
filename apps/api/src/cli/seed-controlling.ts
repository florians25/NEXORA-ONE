import { addDays, localDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";

/** Erfundene Planwerte, wiederkehrende Kosten und Berichte für den Demo-Mandanten */
export async function seedControlling(db: Database, p: Principal, create: (p: Principal, body: object, set?: string) => Promise<string>) {
  const today = localDay(Date.now(), "Europe/Berlin"), year = Number(today.slice(0, 4)), next = `${addDays(`${today.slice(0, 7)}-01`, 40).slice(0, 7)}-01`;
  for (const [Name, Amount, IntervalMonths, day] of [["Büromiete", "1190.00", 1, 0], ["Gehälter und Abgaben", "9800.00", 1, 26], ["Betriebshaftpflicht", "642.60", 12, 14]] as const)
    await create(p, { Name, Amount, IntervalMonths, FirstOn: addDays(next, day), Note: "Demodaten" }, "RecurringCosts");
  await db.asPrincipal(p, async (c) => {
    const plan = (await c.query("INSERT INTO ctl_plan (tenant_id, year, revision, name) VALUES ($1,$2,1,'Jahresplan') RETURNING id", [p.tenantId, year])).rows[0].id;
    await c.query(`INSERT INTO ctl_plan_value (tenant_id, plan_id, month, metric, amount) SELECT $1, $2, m, x.metric, x.amount FROM generate_series(1, 12) m, (VALUES ('revenue', 4500), ('material', 900), ('external', 450), ('labour', 1100), ('overhead', 600)) x(metric, amount)`, [p.tenantId, plan]);
    await c.query("UPDATE ctl_plan SET status = 'active', activated_by_name = 'Kim Petersen', activated_at = now() WHERE id = $1", [plan]);
    const report = async (name: string, kind: string, definition: object, shared: boolean) => c.query("INSERT INTO ctl_report (tenant_id, owner_id, name, kind, definition, shared) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, p.userId, name, kind, JSON.stringify(definition), shared]);
    await report("Kunden nach Deckungsbeitrag", "table", { basis: "service", preset: "last_12", from: null, to: null, group: ["partner"], metrics: ["revenue", "gross_profit", "labour", "contribution", "contribution_percent"], filters: {}, compare: "none", sort: "contribution", limit: 500 }, true);
    await report("Monatsübersicht für die Leitung", "monthly", {}, true);
  });
}
