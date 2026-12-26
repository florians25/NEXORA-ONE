import { addDays, localDay, publicHolidays, startOfDay } from "@nexora/domain";
import type { Client } from "../db.ts";

/** Erfundene Arbeitstage für die Technik, zuletzt gestern. Läuft als Eigentümerrolle: Nur sie darf Stempel mit eigener Uhrzeit anlegen. */
export async function seedWorktime(c: Client, tenantId: string, userId: string) {
  const zone = "Europe/Berlin";
  // [Stempel, Minuten seit Mitternacht]
  const patterns: [string, number][][] = [
    [["in", 482], ["break", 723], ["resume", 768], ["out", 1005]],
    [["in", 475], ["break", 735], ["resume", 780], ["out", 1071]],
    [["in", 480], ["break", 720], ["resume", 740], ["out", 960]],
    [["in", 488], ["break", 600], ["resume", 615], ["break", 750], ["resume", 780], ["out", 1010]],
  ];
  const days: string[] = [];
  for (let d = addDays(localDay(Date.now(), zone), -1); days.length < 8; d = addDays(d, -1)) if (![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !publicHolidays(Number(d.slice(0, 4)), "DE-HH").has(d)) days.unshift(d);
  await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.partner_id', '', true)", [tenantId, userId]);
  for (const [i, day] of days.entries()) for (const [kind, minutes] of patterns[i % patterns.length]!)
    await c.query("INSERT INTO worktime_stamp (tenant_id, kind, at) VALUES ($1, $2, $3)", [tenantId, kind, new Date(startOfDay(day, zone) + minutes * 60_000)]);
  await c.query("INSERT INTO worktime_person (tenant_id, user_id, planned_break) VALUES ($1, $2, 60)", [tenantId, userId]);
  await c.query("SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true)");
}
