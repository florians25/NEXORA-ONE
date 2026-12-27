import { randomUUID, createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { CI_TYPES, compareDevices, DEVICE_SOURCE_KINDS, readDevices, readIntune, type DeviceField, type DeviceRow, type DeviceSourceKind, type SourceDevice } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { decrypt, encrypt } from "../../crypto.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, pickLang, validationError, type Lang } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { outbound, OutboundError, parseOutboundUrl, type OutboundRequest } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal, type JobHandler } from "../communication/jobs.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { holders, notify } from "./processes.ts";

// Geräteabgleich: Liste einer fremden Quelle abrufen (von Hand oder nach Plan), vergleichen, nach Auswahl durch eine Person übernehmen.
// Geschrieben wird nur im eigenen Inventar, nie in der Quelle; gelöscht wird nichts.

const tags = ["cmdb"], DEVICE_REFRESH = ["manual", "daily", "weekly"], MAX_DEVICES = 5000, MAX_BYTES = 8 * 1024 * 1024, MAX_PAGES = 200, TOTAL_MS = 90_000;
const GRAPH = { login: "https://login.microsoftonline.com", graph: "https://graph.microsoft.com" };
const COLUMN: Record<DeviceField, string> = { name: "Name", serial: "SerialNumber", manufacturer: "Manufacturer", model: "Model" };
interface SourceRow {
  id: string; tenant_id: string; partner_id: string; version: number; name: string; kind: DeviceSourceKind; url: string; auth_header: string; list_path: string; map_id: string; map_name: string; map_serial: string; map_manufacturer: string; map_model: string; map_seen: string;
  directory_id: string; client_id: string; secret: string | null; device_type: string; refresh: string; active: boolean; preview_id: string | null; preview: { devices: SourceDevice[]; rows: DeviceRow[] } | null;
}
interface SourceBody {
  name: string; kind?: DeviceSourceKind; partnerId?: string; url?: string; authHeader?: string; listPath?: string; mapId?: string; mapName?: string; mapSerial?: string; mapManufacturer?: string; mapModel?: string; mapSeen?: string;
  directoryId?: string; clientId?: string; secret?: string | null; deviceType?: string; refresh?: string; active?: boolean;
}
const authContext = (tenantId: string) => `device-source:${tenantId}`;
const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

// ── Abruf und Vergleich ──
async function call(config: Config, address: string, request: OutboundRequest): Promise<unknown> {
  let res;
  try { res = await outbound(config, address, { maxBytes: MAX_BYTES, timeoutMs: 30_000, ...request }); } catch (e) {
    if (e instanceof OutboundError) throw new AppError(502, "SYNC_FAILED", { hint: e.message });
    throw e;
  }
  // Bei der Anmeldung von Microsoft bedeutet auch 400, dass die Angaben nicht stimmen
  if (res.status === 401 || res.status === 403 || (res.status === 400 && request.method === "POST")) throw new AppError(502, "SYNC_AUTH", { hint: `HTTP ${res.status}` });
  if (res.status !== 200) throw new AppError(502, "SYNC_FAILED", { hint: `HTTP ${res.status}` });
  try { return JSON.parse(res.body); } catch { throw new AppError(422, "SYNC_FORMAT"); }
}
async function load(config: Config, s: SourceRow): Promise<SourceDevice[]> {
  const secret = s.secret ? decrypt(s.secret, config.encryptionKey, authContext(s.tenant_id)) : "";
  if (s.kind === "json") {
    const devices = readDevices(await call(config, s.url, { method: "GET", headers: { accept: "application/json", ...(secret ? { [s.auth_header.toLowerCase()]: secret } : {}) } }), s.list_path,
      { id: s.map_id, name: s.map_name, serial: s.map_serial, manufacturer: s.map_manufacturer, model: s.map_model, seen: s.map_seen });
    if (!devices) throw new AppError(422, "SYNC_FORMAT");
    if (devices.length > MAX_DEVICES) throw new AppError(422, "SYNC_TOO_MANY");
    return devices;
  }
  const { login, graph } = config.graphEndpoints ?? GRAPH, until = Date.now() + TOTAL_MS;
  const token = (await call(config, `${login}/${encodeURIComponent(s.directory_id)}/oauth2/v2.0/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: s.client_id, client_secret: secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }).toString(),
  }) as { access_token?: unknown } | null)?.access_token;
  if (typeof token !== "string" || !token) throw new AppError(502, "SYNC_AUTH");
  const devices: SourceDevice[] = [];
  // Nur was der Abgleich braucht: Benutzer, Rufnummern und Ähnliches werden gar nicht erst abgefragt
  let next: string | null = `${graph}/v1.0/deviceManagement/managedDevices?$select=id,deviceName,serialNumber,manufacturer,model,operatingSystem,lastSyncDateTime`;
  for (let page = 0; next; page++) {
    if (page >= MAX_PAGES || Date.now() > until) throw new AppError(502, "SYNC_FAILED", { hint: "pages" });
    const body = await call(config, next, { method: "GET", headers: { accept: "application/json", authorization: `Bearer ${token}` } }), rows = readIntune(body);
    if (!rows) throw new AppError(422, "SYNC_FORMAT");
    devices.push(...rows);
    if (devices.length > MAX_DEVICES) throw new AppError(422, "SYNC_TOO_MANY");
    const link = (body as { "@odata.nextLink"?: unknown })["@odata.nextLink"];
    next = typeof link === "string" && link ? link : null;
    // Das Token geht an keinen anderen Rechner
    if (next && (!URL.canParse(next) || new URL(next).origin !== new URL(graph).origin)) throw new AppError(502, "SYNC_FAILED", { hint: "nextLink" });
  }
  return devices;
}
const compare = async (c: Client, s: SourceRow, devices: SourceDevice[]) => compareDevices(devices,
  (await c.query(`SELECT external_id AS "externalId", ci_id AS "ciId", name FROM device_link WHERE source_id = $1`, [s.id])).rows,
  (await c.query("SELECT id, number, name, serial_number AS serial, manufacturer, model, version, present FROM configuration_item WHERE partner_id = $1 ORDER BY number", [s.partner_id])).rows);
const view = (id: string, rows: DeviceRow[]) => ({
  previewId: id, counts: Object.fromEntries(["new", "changed", "unchanged", "missing", "unclear"].map((k) => [k, rows.filter((r) => r.status === k).length])), rows,
});
/** Was eine Person ansehen sollte. Dieselbe Abweichung hat immer denselben Fingerabdruck. */
const findings = (rows: DeviceRow[]) => rows.filter((r) => r.status !== "unchanged").map((r) => createHash("sha256").update(JSON.stringify([r.key, r.status, r.reason, r.changes])).digest("hex").slice(0, 24));
const pending = (rows: DeviceRow[]) => rows.filter((r) => r.status === "new" || r.status === "changed").length;

/** Ruft die Quelle ab und legt die Vorschau bereit; am Inventar ändert sich nur „zuletzt gesehen“. `fresh`: Abweichungen, die noch niemand gesehen hat. */
async function refresh(db: Database, config: Config, p: Principal, id: string, scheduled = false): Promise<{ previewId: string; rows: DeviceRow[]; fresh: number; source: SourceRow }> {
  const source = (await db.asPrincipal(p, (c) => c.query("SELECT * FROM device_source WHERE id = $1", [id]))).rows[0] as SourceRow | undefined;
  if (!source) throw new AppError(404, "NOT_FOUND");
  if (!source.active || (scheduled && source.refresh === "manual")) throw new AppError(409, "STATE_INVALID");
  const devices = await load(config, source); // ohne offene Transaktion
  return db.asPrincipal(p, async (c) => {
    const now = (await c.query("SELECT version, noticed FROM device_source WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (now?.version !== source.version) throw new AppError(409, "SYNC_STALE");
    const seen = devices.filter((d) => d.id && d.seen);
    await c.query(`UPDATE device_link l SET last_seen_at = x.seen FROM unnest($2::text[], $3::timestamptz[]) AS x (id, seen) WHERE l.source_id = $1 AND l.external_id = x.id AND (l.last_seen_at IS NULL OR l.last_seen_at < x.seen)`, [id, seen.map((d) => d.id), seen.map((d) => d.seen)]);
    const rows = await compare(c, source, devices), previewId = randomUUID(), noticed = findings(rows), known = new Set(now.noticed as string[]);
    await c.query("UPDATE device_source SET fetched_at = now(), last_error = '', pending = $4, noticed = $5, preview_id = $2, preview = $3 WHERE id = $1", [id, previewId, JSON.stringify({ devices, rows }), pending(rows), noticed]);
    const fresh = noticed.filter((x) => !known.has(x)).length;
    if (scheduled && fresh) await notify(c, p.tenantId, "device_sync", `device-sync:${previewId}`, await holders(c, "tenant.write"), { route: "itsm-settings/devices", title: source.name, count: fresh });
    return { previewId, rows, fresh, source };
  });
}

/** Geplanter Abruf. Ein Fehler steht danach an der Quelle und wird einmal gemeldet, nicht jeden Tag aufs Neue. */
export const deviceJobs: Record<string, JobHandler> = { "devices.fetch": { run: async (job, { db, config }) => {
  const p = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  try { await refresh(db, config, p, id, true); } catch (e) {
    if (!(e instanceof AppError)) throw e;
    if (e.code === "NOT_FOUND" || e.code === "STATE_INVALID") return; // inzwischen abgeschaltet
    if (["SYNC_FAILED", "SYNC_STALE"].includes(e.code) && job.attempts < job.max_attempts) throw new Error(e.code, { cause: e });
    await db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT name, last_error FROM device_source WHERE id = $1 FOR UPDATE", [id])).rows[0];
      await c.query("UPDATE device_source SET last_error = $2 WHERE id = $1", [id, e.code]);
      if (!s.last_error) await notify(c, job.tenant_id, "device_sync", `device-sync:${job.id}`, await holders(c, "tenant.write"), { route: "itsm-settings/devices", title: s.name, error: e.code });
    });
  }
} } };

export function deviceSyncRoutes(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const service = new ODataService(model, db);

  // ── Vergleich und Übernahme ──
  const write = async (c: Client, p: Principal, lang: Lang, method: "POST" | "PATCH", url: string, body: object, version?: number) => {
    const res = await service.handle({ method, url, headers: version === undefined ? {} : { "if-match": `W/"${version}"` }, body: body as Record<string, unknown> }, p, lang, c);
    if (res.status >= 300) throw new AppError(res.status, (JSON.parse(res.body!) as { error: { code: string } }).error.code, { hint: url });
    return res.body ? JSON.parse(res.body) as { ID: string } : null;
  };
  const link = async (c: Client, s: SourceRow, ciId: string, d: SourceDevice) => {
    const values = [s.id, ciId, d.id, d.name, d.seen];
    if (!(await c.query("UPDATE device_link SET external_id = $3, name = $4, last_seen_at = greatest(last_seen_at, $5) WHERE source_id = $1 AND ci_id = $2", values)).rowCount)
      await c.query("INSERT INTO device_link (tenant_id, partner_id, source_id, ci_id, external_id, name, last_seen_at) VALUES ($6,$7,$1,$2,$3,$4,$5)", [...values, s.tenant_id, s.partner_id]);
  };

  app.post("/api/v1/devices/sources/:id/fetch", {
    config: { permission: "ci.write", rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { tags, summary: "Geräte der Quelle abrufen und mit dem Inventar vergleichen. Ändert am Inventar nichts; nur „zuletzt gesehen“ schon verknüpfter Geräte wird fortgeschrieben", params: idParams },
  }, async (req) => {
    const { previewId, rows } = await refresh(db, config, internal(requirePrincipal(req)), idOf(req));
    return view(previewId, rows);
  });
  app.get("/api/v1/devices/sources/:id/preview", { config: { permission: "ci.write" }, schema: { tags, summary: "Vorbereitete Vorschau des letzten Abrufs, ohne die Quelle erneut zu fragen", params: idParams } }, async (req) => {
    const p = internal(requirePrincipal(req)), s = (await db.asPrincipal(p, (c) => c.query("SELECT preview_id, preview FROM device_source WHERE id = $1", [idOf(req)]))).rows[0] as SourceRow | undefined;
    if (!s) throw new AppError(404, "NOT_FOUND");
    if (!s.preview_id || !s.preview) throw new AppError(409, "SYNC_STALE");
    return view(s.preview_id, s.preview.rows);
  });

  app.post("/api/v1/devices/sources/:id/apply", {
    config: { permission: "ci.write" }, schema: {
      tags, summary: "Ausgewählte Zeilen der Vorschau übernehmen: neue Geräte anlegen, gezeigte Änderungen eintragen, Zuordnung merken. Alles oder nichts; gilt nur für genau die gezeigte Vorschau",
      params: idParams, body: { type: "object", additionalProperties: false, required: ["previewId", "keys"], properties: { previewId: uuid, keys: { type: "array", minItems: 1, maxItems: MAX_DEVICES, uniqueItems: true, items: { type: "string", maxLength: 210 } } } },
    },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), b = req.body as { previewId: string; keys: string[] }, lang = pickLang(req.headers["accept-language"]);
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query("SELECT * FROM device_source WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0] as SourceRow | undefined;
      if (!s) throw new AppError(404, "NOT_FOUND");
      if (s.preview_id !== b.previewId || !s.preview) throw new AppError(409, "SYNC_STALE");
      const shown = new Map(s.preview.rows.map((r) => [r.key, r])), current = new Map((await compare(c, s, s.preview.devices)).map((r) => [r.key, r]));
      const rows = b.keys.map((key) => {
        const row = current.get(key);
        // Übernommen wird genau, was die Person gesehen hat
        if (!row || JSON.stringify(row) !== JSON.stringify(shown.get(key))) throw new AppError(409, "SYNC_STALE");
        if (row.status !== "new" && row.status !== "changed") throw validationError([{ field: "keys", code: "INVALID_VALUE" }]);
        return row;
      });
      const created: string[] = [];
      let updated = 0;
      for (const { device, item, changes } of rows) {
        const d = device!;
        let ciId = item?.id;
        if (!ciId) {
          ciId = (await write(c, p, lang, "POST", "ConfigurationItems", { PartnerID: s.partner_id, Name: d.name, Type: d.type ?? s.device_type, SerialNumber: d.serial, Manufacturer: d.manufacturer, Model: d.model }))!.ID;
          created.push(ciId);
        } else if (changes.length) {
          await write(c, p, lang, "PATCH", `ConfigurationItems(${ciId})`, Object.fromEntries(changes.map((x) => [COLUMN[x.field], x.to])), item!.version);
          updated++;
        }
        await link(c, s, ciId, d);
      }
      // Herkunft neuer Geräte steht im selben Importprotokoll wie beim CSV-Import
      if (created.length) {
        const run = (await c.query("INSERT INTO import_run (tenant_id, kind, file_name, sha256, total_rows, created_rows, skipped_rows) VALUES ($1,'assets',$2,$3,$4,$5,$6) RETURNING id",
          [p.tenantId, s.name, createHash("sha256").update(`devices\n${b.previewId}`).digest("hex"), s.preview.devices.length, created.length, s.preview.devices.length - created.length])).rows[0].id;
        await c.query("INSERT INTO import_row (tenant_id, run_id, line, partner_id, ci_id) SELECT $1, $2, n + 1, $3, x FROM unnest($4::uuid[]) WITH ORDINALITY AS t (x, n)", [p.tenantId, run, s.partner_id, created]);
      }
      await c.query("UPDATE device_source SET preview_id = NULL, preview = NULL, pending = 0 WHERE id = $1", [s.id]);
      return { created: created.length, updated, linked: rows.length };
    });
  });

  // ── Einrichtung ──
  const manage = { permission: "tenant.write" }, short = (max: number) => ({ type: "string", maxLength: max }) as const;
  const body = (required: string[], more: object = {}) => ({ type: "object", additionalProperties: false, required, properties: {
    name: { ...short(100), minLength: 1 }, url: short(1000), authHeader: short(60), listPath: short(200), mapId: short(200), mapName: short(200), mapSerial: short(200), mapManufacturer: short(200), mapModel: short(200), mapSeen: short(200),
    directoryId: short(100), clientId: short(100), deviceType: { type: "string", enum: CI_TYPES }, refresh: { type: "string", enum: DEVICE_REFRESH, description: "Von Hand oder nach Plan ab 6 Uhr; der Plan bereitet nur die Vorschau vor" }, active: { type: "boolean" },
    secret: { type: ["string", "null"], maxLength: 4000, description: "Wert der Kopfzeile oder Geheimnis der Anwendung; wird verschlüsselt gespeichert und nie ausgegeben. Fehlt er, bleibt der gespeicherte; null entfernt ihn" }, ...more,
  } });
  const origin = (url: string) => (URL.canParse(url) ? new URL(url).origin : "");
  /** Spalten der Quelle nach Prüfung; Reihenfolge wie in FIELDS */
  const FIELDS = ["name", "url", "auth_header", "list_path", "map_id", "map_name", "map_serial", "map_manufacturer", "map_model", "map_seen", "directory_id", "client_id", "device_type", "refresh", "active", "secret"];
  const values = (p: Principal, kind: DeviceSourceKind, b: SourceBody, before?: SourceRow) => {
    const issues: { field: string; code: string }[] = [], text = (v: string | undefined, old = "") => (v ?? old).trim(), json = kind === "json";
    const v = {
      name: text(b.name), url: json ? text(b.url, before?.url) : "", authHeader: text(b.authHeader, before?.auth_header) || "Authorization", listPath: text(b.listPath, before?.list_path), mapId: text(b.mapId, before?.map_id), mapName: text(b.mapName, before?.map_name), mapSerial: text(b.mapSerial, before?.map_serial),
      mapManufacturer: text(b.mapManufacturer, before?.map_manufacturer), mapModel: text(b.mapModel, before?.map_model), mapSeen: text(b.mapSeen, before?.map_seen), directoryId: json ? "" : text(b.directoryId, before?.directory_id), clientId: json ? "" : text(b.clientId, before?.client_id),
    };
    const secret = b.secret === undefined ? before?.secret ?? null : b.secret?.trim() ? encrypt(b.secret.trim(), config.encryptionKey, authContext(p.tenantId)) : null;
    if (!v.name) issues.push({ field: "name", code: "REQUIRED" });
    if (json) {
      if (!parseOutboundUrl(v.url, config)) issues.push({ field: "url", code: "OUTBOUND_URL" });
      for (const field of ["mapId", "mapName"] as const) if (!v[field]) issues.push({ field, code: "REQUIRED" });
      if (!/^[A-Za-z0-9-]{1,60}$/.test(v.authHeader) || /^(host|connection|content-length|transfer-encoding|accept)$/i.test(v.authHeader)) issues.push({ field: "authHeader", code: "INVALID_VALUE" });
      // Zugangsdaten gelten für den Rechner, für den sie eingegeben wurden
      if (before?.secret && b.secret === undefined && origin(v.url) !== origin(before.url)) issues.push({ field: "secret", code: "REQUIRED" });
    } else {
      // Kennung oder Domäne des Verzeichnisses; "common" gibt es bei Anwendungen ohne Benutzer nicht
      if (!/^[A-Za-z0-9.-]{1,100}$/.test(v.directoryId) || /^(common|organizations|consumers|\.+)$/i.test(v.directoryId)) issues.push({ field: "directoryId", code: v.directoryId ? "INVALID_VALUE" : "REQUIRED" });
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.clientId)) issues.push({ field: "clientId", code: v.clientId ? "INVALID_VALUE" : "REQUIRED" });
      if (!secret) issues.push({ field: "secret", code: "REQUIRED" });
    }
    if (b.secret && /[^\x20-\x7e]/.test(b.secret.trim())) issues.push({ field: "secret", code: "INVALID_VALUE" });
    if (issues.length) throw validationError(issues);
    return [...Object.values(v), b.deviceType ?? before?.device_type ?? "workstation", b.refresh ?? before?.refresh ?? "manual", b.active ?? before?.active ?? true, secret];
  };
  app.post("/api/v1/devices/sources", { config: manage, schema: { tags, summary: "Quelle für den Geräteabgleich anlegen; Art und Kunde stehen danach fest", body: body(["name", "kind", "partnerId"], { kind: { type: "string", enum: DEVICE_SOURCE_KINDS }, partnerId: uuid }) } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as SourceBody & { kind: DeviceSourceKind; partnerId: string }, list = values(p, b.kind, b);
    const { rows } = await db.asPrincipal(p, (c) => c.query(`INSERT INTO device_source (tenant_id, kind, partner_id, ${FIELDS.join(", ")}) VALUES ($1,$2,$3,${FIELDS.map((_f, i) => `$${i + 4}`).join(",")}) RETURNING id, version`, [p.tenantId, b.kind, b.partnerId, ...list]));
    return reply.code(201).send(rows[0]);
  });
  app.put("/api/v1/devices/sources/:id", { config: manage, schema: { tags, summary: "Quelle ändern; verlangt If-Match. Eine offene Vorschau verfällt", params: idParams, body: body(["name"]) } }, async (req: FastifyRequest) => {
    const p = internal(requirePrincipal(req)), b = req.body as SourceBody;
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM device_source WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0] as SourceRow | undefined;
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      return (await c.query(`UPDATE device_source SET ${FIELDS.map((f, i) => `${f} = $${i + 2}`).join(", ")}, preview_id = NULL, preview = NULL, pending = 0, last_error = '' WHERE id = $1 RETURNING id, version`, [row.id, ...values(p, row.kind, b, row)])).rows[0];
    });
  });
}
