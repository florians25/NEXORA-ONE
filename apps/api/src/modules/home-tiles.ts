import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { assertVersion, idOf, idParams, uuid } from "./rest.ts";

/** Mehr Kacheln wären keine Übersicht mehr */
export const TILE_LIMIT = 12;
const tags = ["workspace"];
const fields = {
  title: { type: "string", maxLength: 60 }, viewId: { ...uuid, description: "eigene oder geteilte Ansicht; bestimmt auch die Liste" },
  threshold: { type: ["integer", "null"], minimum: 1, maximum: 1_000_000, description: "ab dieser Zahl ist die Kachel hervorgehoben" },
} as const;
interface TileBody { title: string; viewId: string; threshold?: number | null }
// Die Ansicht kommt über Row Level Security: gelöscht oder nicht mehr geteilt ergibt null
const TILE = `SELECT t.id, t.list, t.title, t.threshold, t.version, CASE WHEN v.id IS NOT NULL THEN json_build_object('id', v.id, 'name', v.name, 'state', v.state) END AS view
  FROM home_tile t LEFT JOIN saved_view v ON v.id = t.view_id WHERE t.user_id = current_actor()`;
const tiles = async (c: Client) => (await c.query(`${TILE} ORDER BY t.position, t.created_at, t.id`)).rows;

function internal(p: Principal) { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); }
/** Gleichzeitige Änderungen derselben Person nacheinander, sonst griffe die Obergrenze nicht */
const serialize = (c: Client, p: Principal) => c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 83))", [`${p.tenantId}:${p.userId}`]);
async function listOf(c: Client, b: TileBody): Promise<string> {
  assertValid(b.title.trim() ? [] : [{ field: "title", code: "REQUIRED" }]);
  const view = (await c.query("SELECT list FROM saved_view WHERE id = $1", [b.viewId])).rows[0] as { list: string } | undefined;
  if (!view) assertValid([{ field: "viewId", code: "REFERENCE_INVALID" }]);
  return view!.list;
}

/** Eigene Kennzahlen der Startseite. Der Server verwaltet nur die Auswahl; die Zahl entsteht über die Liste mit den Rechten der Person. */
export async function homeTilesPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/me/home-tiles", { schema: { tags, summary: "Eigene Kennzahlen der Startseite; `view` ist null, wenn die Ansicht gelöscht oder nicht mehr geteilt ist" } }, async (req) => {
    const p = requirePrincipal(req);
    internal(p);
    return db.asPrincipal(p, async (c) => ({ value: await tiles(c), limit: TILE_LIMIT }));
  });
  app.post("/api/v1/me/home-tiles", { schema: { tags, summary: `Kennzahl aus einer gespeicherten Ansicht anlegen, höchstens ${TILE_LIMIT}`, body: { type: "object", additionalProperties: false, required: ["title", "viewId"], properties: fields } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as TileBody;
    internal(p);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const list = await listOf(c, b);
      await serialize(c, p);
      const { n, last } = (await c.query("SELECT count(*)::int AS n, coalesce(max(position), 0) AS last FROM home_tile WHERE user_id = current_actor()")).rows[0];
      if (n >= TILE_LIMIT) throw new AppError(409, "HOME_TILE_LIMIT");
      const { id } = (await c.query("INSERT INTO home_tile (tenant_id, list, view_id, title, threshold, position) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, list, b.viewId, b.title.trim(), b.threshold ?? null, last + 1])).rows[0];
      return (await c.query(`${TILE} AND t.id = $1`, [id])).rows[0];
    }));
  });
  app.put("/api/v1/me/home-tiles/:id", { schema: { tags, summary: "Bezeichnung, Ansicht und Schwelle ändern; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["title", "viewId"], properties: fields } } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as TileBody;
    internal(p);
    return db.asPrincipal(p, async (c) => {
      await lock(c, idOf(req), req.headers["if-match"]);
      const list = await listOf(c, b);
      await c.query("UPDATE home_tile SET title = $2, view_id = $3, list = $4, threshold = $5 WHERE id = $1", [idOf(req), b.title.trim(), b.viewId, list, b.threshold ?? null]);
      return (await c.query(`${TILE} AND t.id = $1`, [idOf(req)])).rows[0];
    });
  });
  app.delete("/api/v1/me/home-tiles/:id", { schema: { tags, summary: "Kennzahl entfernen; die Ansicht bleibt. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    internal(p);
    await db.asPrincipal(p, async (c) => {
      await lock(c, idOf(req), req.headers["if-match"]);
      await c.query("DELETE FROM home_tile WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/me/home-tiles/order", {
    schema: {
      tags, summary: "Reihenfolge festlegen: alle Kennzahlen mit ihrer Version. Fehlt eine oder ist eine Version überholt, bleibt alles unverändert (412)",
      body: { type: "object", additionalProperties: false, required: ["tiles"], properties: { tiles: { type: "array", maxItems: TILE_LIMIT, items: { type: "object", additionalProperties: false, required: ["id", "version"], properties: { id: uuid, version: { type: "integer" } } } } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), wanted = (req.body as { tiles: { id: string; version: number }[] }).tiles;
    internal(p);
    return db.asPrincipal(p, async (c) => {
      await serialize(c, p);
      const { rows } = await c.query("SELECT id, version, position FROM home_tile WHERE user_id = current_actor() FOR UPDATE");
      if (new Set(wanted.map((w) => w.id)).size !== rows.length || wanted.length !== rows.length || wanted.some((w) => rows.find((r) => r.id === w.id)?.version !== w.version)) throw new AppError(412, "CONFLICT_VERSION");
      for (const [i, { id }] of wanted.entries()) await c.query("UPDATE home_tile SET position = $2 WHERE id = $1 AND position <> $2", [id, i + 1]);
      return { value: await tiles(c), limit: TILE_LIMIT };
    });
  });
}

async function lock(c: Client, id: string, ifMatch: string | undefined) {
  const row = (await c.query("SELECT version FROM home_tile WHERE id = $1 FOR UPDATE", [id])).rows[0] as { version: number } | undefined;
  if (!row) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, row.version);
}
