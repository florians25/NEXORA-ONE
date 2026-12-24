import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { CI_TYPES, countResult, scannedCode } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { nextNumber } from "../fields.ts";
import { recipient, sendPdf } from "../repair/papers.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, at, guid, int, invalid, listSet, str } from "../supply/core.ts";
import { paperTenant, renderPaper } from "../supply/pdf.ts";
import { internalOnly } from "./items.ts";

// Inventur beim Kunden: Die Sollliste ist beim Start eingefroren, gezählt wird mit mehreren Personen zugleich, am Gerät ändert sich erst beim Abschluss etwas.

export const countModel: Model = {
  InventoryCounts: listSet("InventoryCounts", "InventoryCount", "ci_count_list", "ci.internal", ["Number", "PartnerName", "SiteName", "Note"], "CreatedAt desc", {
    Number: str("number", 20), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), SiteName: str("site_name"), Note: str("note", 2000), Status: str("status", 20), Total: int("total"), Counted: int("counted"), Deviations: int("deviations"),
    CreatedByName: str("created_by_name"), CreatedAt: at("created_at"), ClosedAt: at("closed_at"),
  }),
};

interface Count { id: string; number: string; partner_id: string; site_id: string | null; site_name: string; status: string; version: number; note: string; created_at: Date; created_by_name: string }
interface Item { id: string; version: number; ci_id: string | null; expected: boolean; number: string; name: string; type: string; serial_number: string; status: string; site_id: string | null; site_name: string; room: string; result: string; found_site_id: string | null; found_site_name: string; found_room: string; note: string; counted_by_name: string }
interface Place { siteId?: string | null; room?: string }

/** Zählen darf, solange die Inventur läuft; FOR SHARE lässt mehrere Personen zugleich zählen und hält nur den Abschluss auf. */
async function openCount(c: Client, id: string, lock: "SHARE" | "UPDATE" = "SHARE"): Promise<Count> {
  const n = (await c.query(`SELECT * FROM ci_count WHERE id = $1 FOR ${lock}`, [id])).rows[0] as Count | undefined;
  if (!n) throw new AppError(404, "NOT_FOUND");
  if (n.status !== "open") throw new AppError(409, "CI_COUNT_CLOSED");
  return n;
}
/** Fundort: Angabe der zählenden Person, sonst der Standort der Inventur */
async function placeOf(c: Client, n: Count, b: Place): Promise<{ siteId: string | null; siteName: string; room: string }> {
  const siteId = b.siteId ?? n.site_id, site = siteId ? (await c.query("SELECT name FROM site WHERE id = $1 AND partner_id = $2", [siteId, n.partner_id])).rows[0] : null;
  if (siteId && !site) throw new AppError(409, "REFERENCE_INVALID");
  return { siteId, siteName: site?.name ?? "", room: b.room?.trim() ?? "" };
}
const view = `SELECT x.id, x.version, x.ci_id AS "ciId", x.expected, x.number, x.name, x.type, x.serial_number AS serial, x.inventory_number AS inventory, x.status, x.site_name AS site, x.room, x.result, x.found_site_name AS "foundSite", x.found_room AS "foundRoom", x.note, x.applied,
  x.counted_by_name AS "countedBy", x.counted_at AS "countedAt" FROM ci_count_item x`;

/** Hält einen Fund fest. Derselbe Fund am selben Ort ändert nichts, damit doppeltes Scannen unschädlich bleibt. */
async function found(c: Client, p: Principal, n: Count, ciId: string, place: Awaited<ReturnType<typeof placeOf>>, note?: string) {
  // Gerät des Kunden, das nicht auf der Liste steht: wird mit seinem jetzigen Stand ergänzt
  await c.query(
    `INSERT INTO ci_count_item (tenant_id, partner_id, count_id, ci_id, expected, number, name, type, serial_number, inventory_number, status, site_id, site_name, room)
     SELECT i.tenant_id, i.partner_id, $2, i.id, false, i.number, i.name, i.type, i.serial_number, i.inventory_number, i.status, i.site_id, coalesce(s.name, ''), i.room FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id WHERE i.id = $1 ON CONFLICT DO NOTHING`, [ciId, n.id]);
  const item = (await c.query("SELECT * FROM ci_count_item WHERE count_id = $1 AND ci_id = $2 FOR UPDATE", [n.id, ciId])).rows[0] as Item;
  const result = countResult({ expected: item.expected, gone: ["lost", "retired", "disposed"].includes(item.status), siteId: item.site_id, room: item.room }, place);
  const repeated = item.result !== "open" && item.result !== "missing" && (item.found_site_id ?? null) === place.siteId && (!place.room || item.found_room === place.room);
  if (!repeated || (note !== undefined && note.trim() !== item.note))
    await c.query("UPDATE ci_count_item SET result = $2, found_site_id = $3, found_site_name = $4, found_room = $5, note = coalesce($6, note), counted_by_name = $7, counted_at = now() WHERE id = $1",
      [item.id, result, place.siteId, place.siteName, place.room, note?.trim() ?? null, await actorName(c, p)]);
  return { repeated, item: (await c.query(`${view} WHERE x.id = $1`, [item.id])).rows[0] };
}

const RESULTS: Record<string, string> = { found: "gefunden", misplaced: "am falschen Ort", missing: "fehlt", new: "neu" };
const placeText = (site: string, room: string) => [site, room].filter(Boolean).join(", ") || "–";

async function closeCount(c: Client, p: Principal, n: Count, apply: { itemId: string; version: number }[]): Promise<{ applied: number }> {
  const items = (await c.query("SELECT * FROM ci_count_item WHERE count_id = $1 ORDER BY lower(name), id FOR UPDATE", [n.id])).rows as Item[];
  if (items.some((i) => i.result === "open")) throw new AppError(409, "CI_COUNT_OPEN");
  const reason = `Inventur ${n.number}`, applied = new Set<string>();
  for (const a of apply) {
    const i = items.find((x) => x.id === a.itemId);
    if (!i) throw new AppError(409, "REFERENCE_INVALID");
    assertVersion(`W/"${a.version}"`, i.version);
    if (i.result === "found" || applied.has(i.id)) throw invalid("apply");
    applied.add(i.id);
    if (!i.ci_id) {
      i.number = await nextNumber(c, "ci");
      i.ci_id = (await withCiReason(c, { reason }, () => c.query("INSERT INTO configuration_item (tenant_id, partner_id, number, name, type, serial_number, site_id, room) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [p.tenantId, n.partner_id, i.number, i.name, i.type, i.serial_number, i.found_site_id, i.found_room]))).rows[0].id as string;
      continue;
    }
    // Was sich seit Beginn der Inventur am Gerät geändert hat, wird nicht überschrieben
    const now = (await c.query("SELECT status, site_id, room FROM configuration_item WHERE id = $1 FOR UPDATE", [i.ci_id])).rows[0];
    if (now.status !== i.status || now.site_id !== i.site_id || now.room !== i.room) throw new AppError(409, "CI_COUNT_CHANGED", { hint: i.number });
    if (i.result === "missing") await withCiReason(c, { reason: `${reason}: nicht gefunden${i.note ? `, ${i.note}` : ""}` }, () => c.query("UPDATE configuration_item SET status = 'lost' WHERE id = $1", [i.ci_id]));
    else await withCiReason(c, { reason: `${reason}: wiedergefunden` }, () => c.query(
      `UPDATE configuration_item SET site_id = coalesce($2, site_id), room = CASE WHEN $3 <> '' THEN $3 WHEN $2::uuid IS NOT NULL AND $2 IS DISTINCT FROM site_id THEN '' ELSE room END, status = CASE WHEN present THEN status ELSE 'stock' END WHERE id = $1`, [i.ci_id, i.found_site_id, i.found_room]));
  }
  for (const i of items.filter((x) => applied.has(x.id))) await c.query("UPDATE ci_count_item SET applied = true, ci_id = $2 WHERE id = $1", [i.id, i.ci_id]);

  const tenant = await paperTenant(c, p), who = await actorName(c, p), count = (result: string) => items.filter((i) => i.result === result).length;
  const day = (d: Date) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: tenant.timeZone }).format(d);
  const file = await renderPaper({
    title: "Inventurprotokoll", number: n.number, draft: false, createdAt: new Date(), createdBy: who, tenant, recipient: await recipient(c, n.partner_id, null, n.site_id),
    facts: [["Standort", n.site_name || "alle Standorte"], ["Begonnen", `${day(n.created_at)}, ${n.created_by_name}`], ["Abgeschlossen", `${day(new Date())}, ${who}`]], intro: n.note,
    columns: [{ title: "Gerät", width: 0.3 }, { title: "Seriennummer", width: 0.18 }, { title: "Soll", width: 0.18 }, { title: "Ergebnis", width: 0.34 }],
    // Personen stehen bewusst nicht im Protokoll: für die Inventur zählt der Ort
    rows: items.map((i) => [`${i.name}\n${i.number || "ohne Nummer"}`, i.serial_number, i.expected ? placeText(i.site_name, i.room) : "nicht erwartet",
      [`${RESULTS[i.result]}${["misplaced", "new"].includes(i.result) ? `: ${placeText(i.found_site_name, i.found_room)}` : ""}`, i.note, i.result === "found" ? "" : applied.has(i.id) ? "ins Inventar übernommen" : "nicht übernommen"].filter(Boolean).join("\n")]),
    totals: [["Erwartet", String(items.filter((i) => i.expected).length)], ["Gefunden", String(count("found"))], ["Am falschen Ort", String(count("misplaced"))], ["Fehlt", String(count("missing"))], ["Neu", String(count("new"))]], closing: [],
  });
  await c.query("UPDATE ci_count SET status = 'closed', closed_at = now(), closed_by_name = $2, file = $3, sha256 = $4 WHERE id = $1", [n.id, who, file, createHash("sha256").update(file).digest("hex")]);
  return { applied: applied.size };
}

export async function countRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["inventory"], read = { permission: "ci.internal" }, write = { permission: "ci.write" };
  const place = { siteId: { type: ["string", "null"], format: "uuid" }, room: { type: "string", maxLength: 100 } } as const;
  const object = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });

  app.post("/api/v1/inventory/counts", { config: write, schema: { tags, summary: "Inventur für einen Kunden und auf Wunsch einen Standort starten; friert die Sollliste ein", body: object(["partnerId"], { partnerId: uuid, siteId: place.siteId, note: { type: "string", maxLength: 2000 } }) } }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req)), b = req.body as { partnerId: string; siteId?: string | null; note?: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const site = b.siteId ? (await c.query("SELECT name FROM site WHERE id = $1 AND partner_id = $2", [b.siteId, b.partnerId])).rows[0] : null;
      if (b.siteId && !site) throw new AppError(409, "REFERENCE_INVALID");
      if ((await c.query("SELECT 1 FROM ci_count WHERE partner_id = $1 AND site_id IS NOT DISTINCT FROM $2::uuid AND status = 'open'", [b.partnerId, b.siteId ?? null])).rowCount) throw new AppError(409, "CI_COUNT_EXISTS");
      const id = (await c.query("INSERT INTO ci_count (tenant_id, number, partner_id, site_id, site_name, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, await nextNumber(c, "ci_count"), b.partnerId, b.siteId ?? null, site?.name ?? "", b.note?.trim() ?? ""])).rows[0].id as string;
      // Gezählt wird, was man anfassen kann; Dienste, Domains und Lizenzen haben keinen Ort
      const { rowCount } = await c.query(
        `INSERT INTO ci_count_item (tenant_id, partner_id, count_id, ci_id, expected, number, name, type, serial_number, inventory_number, status, site_id, site_name, room)
         SELECT i.tenant_id, i.partner_id, $1, i.id, true, i.number, i.name, i.type, i.serial_number, i.inventory_number, i.status, i.site_id, coalesce(s.name, ''), i.room FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id
         WHERE i.partner_id = $2 AND i.present AND i.status <> 'planned' AND i.type IN ('workstation', 'server', 'network', 'printer', 'mobile', 'other') AND ($3::uuid IS NULL OR i.site_id = $3)`, [id, b.partnerId, b.siteId ?? null]);
      return { id, items: rowCount ?? 0 };
    }));
  });

  app.get("/api/v1/inventory/counts/:id", { config: read, schema: { tags, summary: "Inventur mit Sollliste und Ergebnissen", params: idParams } }, async (req) => db.asPrincipal(internalOnly(requirePrincipal(req)), async (c) => {
    const n = (await c.query(
      `SELECT n.id, n.version, n.number, n.partner_id AS "partnerId", b.name AS partner, n.site_id AS "siteId", n.site_name AS site, n.note, n.status, n.created_by_name AS "createdBy", n.created_at AS "createdAt", n.closed_by_name AS "closedBy", n.closed_at AS "closedAt" FROM ci_count n JOIN business_partner b ON b.id = n.partner_id WHERE n.id = $1`, [idOf(req)])).rows[0];
    if (!n) throw new AppError(404, "NOT_FOUND");
    return { ...n, items: (await c.query(`${view} WHERE x.count_id = $1 ORDER BY lower(x.name), x.id`, [n.id])).rows, sites: (await c.query("SELECT id, name FROM site WHERE partner_id = $1 ORDER BY lower(name)", [n.partnerId])).rows };
  }));

  app.post("/api/v1/inventory/counts/:id/scan", { config: { ...write, rateLimit: { max: 600, timeWindow: "1 minute" } }, schema: { tags, summary: "Etikett, Seriennummer oder Inventarnummer erfassen; doppeltes Scannen ändert nichts", params: idParams, body: object(["code"], { code: { type: "string", minLength: 1, maxLength: 500 }, ...place }) } }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), b = req.body as Place & { code: string }, scan = scannedCode(b.code);
    if (!scan.code) throw invalid("code", "REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const n = await openCount(c, idOf(req)), where = await placeOf(c, n, b);
      const matches = (await c.query(
        `SELECT i.id, i.number, i.name, i.partner_id = $3 AS own, i.serial_number AS serial, b.name AS partner FROM configuration_item i JOIN business_partner b ON b.id = i.partner_id
         WHERE i.id = $2::uuid OR ($2::uuid IS NULL AND (upper(i.number) = upper($1) OR (i.serial_number <> '' AND upper(i.serial_number) = upper($1)) OR (i.inventory_number <> '' AND upper(i.inventory_number) = upper($1) AND i.partner_id = $3))) ORDER BY i.number LIMIT 20`, [scan.code, scan.id, n.partner_id])).rows;
      const own = matches.filter((m) => m.own);
      if (own.length > 1) return { result: "ambiguous", matches: own.map(({ id, number, name, serial }) => ({ id, number, name, serial })) };
      if (own[0]) { const r = await found(c, p, n, own[0].id, where); return { result: r.item.result, ...r }; }
      if (matches[0]) return { result: "foreign", partner: matches[0].partner, number: matches[0].number };
      const known = (await c.query(`${view} WHERE x.count_id = $1 AND x.ci_id IS NULL AND lower(x.serial_number) = lower($2)`, [n.id, scan.code])).rows[0];
      return known ? { result: "new", repeated: true, item: known } : { result: "unknown", code: scan.id ? "" : scan.code };
    });
  });

  app.post("/api/v1/inventory/counts/:id/items", { config: write, schema: { tags, summary: "Bisher unbekanntes Gerät aufnehmen; angelegt wird es erst beim Abschluss", params: idParams, body: object(["name", "type"], { name: { type: "string", maxLength: 200 }, type: { type: "string", enum: CI_TYPES }, serialNumber: { type: "string", maxLength: 100 }, note: { type: "string", maxLength: 2000 }, ...place }) } }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req)), b = req.body as Place & { name: string; type: string; serialNumber?: string; note?: string };
    if (!b.name.trim()) throw invalid("name", "REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const n = await openCount(c, idOf(req)), where = await placeOf(c, n, b), serial = b.serialNumber?.trim() ?? "";
      if (serial && (await c.query("SELECT 1 FROM configuration_item WHERE partner_id = $1 AND upper(serial_number) = upper($2)", [n.partner_id, serial])).rowCount) throw invalid("serialNumber", "SERIAL_DUPLICATE");
      const { rows } = await c.query(
        `INSERT INTO ci_count_item (tenant_id, partner_id, count_id, expected, name, type, serial_number, result, found_site_id, found_site_name, found_room, note, counted_by_name, counted_at) VALUES ($1,$2,$3,false,$4,$5,$6,'new',$7,$8,$9,$10,$11,now()) RETURNING id`,
        [p.tenantId, n.partner_id, n.id, b.name.trim(), b.type, serial, where.siteId, where.siteName, where.room, b.note?.trim() ?? "", await actorName(c, p)]);
      return { id: rows[0].id as string };
    }));
  });

  app.post("/api/v1/inventory/count-items/:id/result", { config: write, schema: { tags, summary: "Ergebnis von Hand setzen oder zurücknehmen. Verlangt If-Match", params: idParams, body: object(["result"], { result: { type: "string", enum: ["found", "missing", "open"] }, note: { type: "string", maxLength: 2000 }, ...place }) } }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), b = req.body as Place & { result: "found" | "missing" | "open"; note?: string };
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT count_id FROM ci_count_item WHERE id = $1", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      const n = await openCount(c, row.count_id), item = (await c.query("SELECT * FROM ci_count_item WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0] as Item;
      assertVersion(req.headers["if-match"], item.version);
      if (b.result === "found") { if (!item.ci_id) throw new AppError(409, "STATE_INVALID"); return (await found(c, p, n, item.ci_id, await placeOf(c, n, b), b.note)).item; }
      // Was nicht erwartet war, kann nicht fehlen; ein Irrtum lässt sich zurücknehmen
      if (!item.expected) throw new AppError(409, "STATE_INVALID");
      await c.query(`UPDATE ci_count_item SET result = $2, found_site_id = NULL, found_site_name = '', found_room = '', note = $3, counted_by_name = CASE WHEN $2 = 'open' THEN '' ELSE $4 END, counted_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END WHERE id = $1`,
        [item.id, b.result, b.note?.trim() ?? "", await actorName(c, p)]);
      return (await c.query(`${view} WHERE x.id = $1`, [item.id])).rows[0];
    });
  });

  app.post("/api/v1/inventory/counts/:id/missing", { config: write, schema: { tags, summary: "Alle noch offenen Geräte als fehlend festhalten", params: idParams } }, async (req) => {
    const p = internalOnly(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const n = await openCount(c, idOf(req), "UPDATE");
      return { missing: (await c.query("UPDATE ci_count_item SET result = 'missing', counted_by_name = $2, counted_at = now() WHERE count_id = $1 AND result = 'open'", [n.id, await actorName(c, p)])).rowCount ?? 0 };
    });
  });

  app.post("/api/v1/inventory/counts/:id/close", { config: write, schema: { tags, summary: "Inventur abschließen: nur die genannten Abweichungen werden an den Geräten übernommen; erzeugt das Protokoll. Verlangt If-Match", params: idParams, body: object(["apply"], { apply: { type: "array", maxItems: 2000, items: object(["itemId", "version"], { itemId: uuid, version: { type: "integer", minimum: 1 } }) } }) } }, async (req) => {
    const p = internalOnly(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const n = await openCount(c, idOf(req), "UPDATE");
      assertVersion(req.headers["if-match"], n.version);
      return closeCount(c, p, n, (req.body as { apply: { itemId: string; version: number }[] }).apply);
    });
  });
  app.post("/api/v1/inventory/counts/:id/cancel", { config: write, schema: { tags, summary: "Inventur ohne Folgen abbrechen. Verlangt If-Match", params: idParams, body: object(["note"], { note: { type: "string", maxLength: 2000 } }) } }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req)), note = (req.body as { note: string }).note.trim();
    if (!note) throw invalid("note", "REQUIRED");
    await db.asPrincipal(p, async (c) => {
      const n = await openCount(c, idOf(req), "UPDATE");
      assertVersion(req.headers["if-match"], n.version);
      await c.query("UPDATE ci_count SET status = 'cancelled', closed_at = now(), closed_by_name = $2, note = concat_ws(E'\\n', nullif(note, ''), $3::text) WHERE id = $1", [n.id, await actorName(c, p), note]);
    });
    return reply.code(204).send();
  });

  app.get("/api/v1/inventory/counts/:id/pdf", { config: read, schema: { tags, summary: "Inventurprotokoll als PDF", params: idParams } }, async (req, reply) => {
    const n = (await db.asPrincipal(internalOnly(requirePrincipal(req)), (c) => c.query("SELECT number, file FROM ci_count WHERE id = $1 AND status = 'closed'", [idOf(req)]))).rows[0];
    if (!n) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, `Inventur-${n.number}`, n.file);
  });
}
