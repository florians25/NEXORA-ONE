import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid, errorBody, toAppError, type Lang } from "../errors.ts";
import { isIsoDate, type Issue } from "@nexora/domain";
import { mayUse, toCsdl, type EntitySet, type Model, type Property, type Row } from "./edm.ts";
import { filterToSql } from "./filter.ts";
import { odataDuration } from "../metrics.ts";

export const SERVICE_ROOT = "/odata/v4/";
const MAX_PAGE = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ODataRequest {
  method: string;
  /** Pfad relativ zum Service-Root inkl. Query, z. B. "Sites?$top=5" */
  url: string;
  headers: Record<string, string | undefined>;
  body?: unknown;
}
export interface ODataResponse {
  status: number;
  headers: Record<string, string>;
  body?: string;
}

const bad = (hint: string) => new AppError(400, "BAD_REQUEST", { hint });
const JSON_TYPE = "application/json;odata.metadata=minimal;IEEE754Compatible=true;charset=utf-8";
const PLAIN_JSON_TYPE = "application/json;odata.metadata=minimal;charset=utf-8";

/** Dezimal- und Datumswerte als Zeichenkette lesen: keine Fließkommazahlen, keine Zeitzonenverschiebung. */
const asText = (prop: Property) => (prop.type === "Edm.Decimal" || prop.type === "Edm.Date" ? "::text" : "");

/** Textspalten immer als text, damit char(2) und jsonb sich wie Edm.String verhalten. */
const sqlColumn = (prop: Property) => `${prop.expression ?? `t."${prop.column}"`}${prop.type === "Edm.String" ? "::text" : ""}`;

class Params {
  values: unknown[] = [];
  bind = (value: unknown) => `$${this.values.push(value)}`;
}

interface Query {
  select: string[] | null;
  filter: string | undefined;
  search: string | undefined;
  orderby: string | undefined;
  top: number | undefined;
  skip: number;
  count: boolean;
  expand: Map<string, Query>;
}

/** Trennt an `separator` auf oberster Ebene, ohne Klammern und Zeichenketten zu zerteilen. */
function split(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0, quoted = false, start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === separator && depth === 0) { parts.push(input.slice(start, i)); start = i + 1; }
  }
  parts.push(input.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

export class ODataService {
  model: Model;
  db: Database;
  metadata: string;
  constructor(model: Model, db: Database) {
    this.model = model;
    this.db = db;
    this.metadata = toCsdl(model);
  }

  /** Führt eine einzelne Anfrage aus. Mit `tx` läuft sie in einer bestehenden Transaktion (Changeset). */
  async handle(req: ODataRequest, p: Principal, lang: Lang, tx?: Client): Promise<ODataResponse> {
    const start = performance.now(), name = /^\/?(\w+)/.exec(req.url)?.[1] ?? "";
    try {
      return await (tx ? this.execute(req, p, tx) : this.db.asPrincipal(p, (c) => this.execute(req, p, c)));
    } catch (e) {
      const error = toAppError(e);
      if (error.status === 500) throw e;
      return this.errorResponse(error, lang);
    } finally {
      if (Object.hasOwn(this.model, name)) odataDuration.observe({ method: req.method, entity: name }, performance.now() - start);
    }
  }

  errorResponse(error: AppError, lang: Lang): ODataResponse {
    return { status: error.status, headers: { "content-type": PLAIN_JSON_TYPE, "odata-version": "4.0" }, body: JSON.stringify(errorBody(error, lang)) };
  }

  /** Wie `handle`, wirft Fehler aber, damit eine umgebende Transaktion abbricht. */
  async execute(req: ODataRequest, p: Principal, c: Client): Promise<ODataResponse> {
    const [rawPath = "", ...queryParts] = req.url.split("?");
    let segments: string[];
    const options = new Map<string, string>();
    try {
      segments = rawPath.split("/").filter(Boolean).map(decodeURIComponent);
      for (const [k, v] of new URLSearchParams(queryParts.join("?"))) {
        if (options.has(k)) throw bad(`Option ${k} ist doppelt`);
        options.set(k, v);
      }
    } catch (e) {
      throw e instanceof AppError ? e : bad("Ungültige URL");
    }
    const exact = /IEEE754Compatible=true/i.test(req.headers.accept ?? "") || /IEEE754Compatible=true/i.test(req.headers["content-type"] ?? "");
    const json = (status: number, body: Row, headers: Record<string, string> = {}): ODataResponse => ({
      status, headers: { "content-type": exact ? JSON_TYPE : PLAIN_JSON_TYPE, "odata-version": "4.0", ...headers }, body: JSON.stringify(body),
    });
    const isRead = req.method === "GET" || req.method === "HEAD";

    if (segments.length === 0) {
      if (!isRead) throw new AppError(405, "BAD_REQUEST");
      return json(200, {
        "@odata.context": `${SERVICE_ROOT}$metadata`,
        value: Object.keys(this.model).map((name) => ({ name, kind: "EntitySet", url: name })),
      });
    }
    if (segments[0] === "$metadata" && segments.length === 1)
      return { status: 200, headers: { "content-type": "application/xml;charset=utf-8", "odata-version": "4.0" }, body: this.metadata };

    // Pfad auflösen: Menge[(Schlüssel)][/Navigation[(Schlüssel)]]…[/$count]
    const countOnly = segments.at(-1) === "$count";
    if (countOnly) segments.pop();
    let set: EntitySet | undefined;
    let scope: Row = {}; // Gleichheitsbedingungen aus dem Pfad
    let single = false;
    for (const segment of segments) {
      const match = /^(\w+)(?:\((?:ID=)?([^)]*)\))?$/.exec(segment);
      if (!match) throw bad("Ungültiger Pfad");
      const [, name, key] = match;
      if (!set) {
        set = this.model[name!];
        if (!set || !Object.hasOwn(this.model, name!)) throw new AppError(404, "NOT_FOUND");
      } else {
        const nav = Object.hasOwn(set.navigations, name!) ? set.navigations[name!] : undefined;
        if (!nav || !single) throw new AppError(404, "NOT_FOUND");
        // Der übergeordnete Eintrag muss existieren und sichtbar sein
        this.assertPermission(p, set.permissions.read);
        const parent = await this.fetchOne(c, set, scope);
        set = this.model[nav.target]!;
        scope = { [nav.remote]: parent[nav.local] };
        single = !nav.collection;
      }
      if (key !== undefined) {
        if (!UUID.test(key)) throw bad("Schlüssel muss eine GUID sein");
        scope = { ...scope, ID: key };
        single = true;
      }
    }
    if (!set) throw new AppError(404, "NOT_FOUND");

    if (isRead) {
      this.assertPermission(p, set.permissions.read);
      const query = this.parseQuery(set, options, p, single);
      if (countOnly) {
        if (single) throw bad("$count erwartet eine Menge");
        return { status: 200, headers: { "content-type": "text/plain;charset=utf-8", "odata-version": "4.0" }, body: String(await this.count(c, set, scope, query, p)) };
      }
      const rows = await this.read(c, set, scope, query, p, exact);
      if (single) {
        if (!rows[0]) throw new AppError(404, "NOT_FOUND");
        const etag = rows[0]["@odata.etag"] as string | undefined;
        return json(200, { "@odata.context": `${SERVICE_ROOT}$metadata#${set.name}/$entity`, ...rows[0] }, etag ? { etag } : {});
      }
      const more = rows.length > MAX_PAGE;
      if (more) rows.length = MAX_PAGE;
      const body: Row = { "@odata.context": `${SERVICE_ROOT}$metadata#${set.name}` };
      if (query.count) body["@odata.count"] = exact ? String(await this.count(c, set, scope, query, p)) : await this.count(c, set, scope, query, p);
      body.value = rows;
      if (more) {
        const link = new URLSearchParams([...options].filter(([k]) => k !== "$skip" && k !== "$top"));
        link.set("$skip", String(query.skip + MAX_PAGE));
        if (query.top !== undefined) link.set("$top", String(query.top - MAX_PAGE));
        body["@odata.nextLink"] = `${SERVICE_ROOT}${rawPath}?${link}`;
      }
      return json(200, body);
    }

    if (countOnly) throw new AppError(405, "BAD_REQUEST");
    let status = 200;
    let id: string;
    if (req.method === "POST" && !single) {
      this.assertPermission(p, set.permissions.create);
      id = await this.create(c, p, set, this.asObject(req.body), scope);
      status = 201;
    } else if (req.method === "PATCH" && single) {
      this.assertPermission(p, set.permissions.update);
      id = await this.update(c, p, set, scope, this.asObject(req.body), req.headers["if-match"]);
    } else if (req.method === "DELETE" && single) {
      this.assertPermission(p, set.permissions.delete);
      const current = await this.fetchOne(c, set, scope, true);
      this.assertEtag(set, current, req.headers["if-match"]);
      await c.query(`DELETE FROM "${set.table}" WHERE id = $1`, [current.ID]).catch((e: { code?: string }) => {
        throw e.code === "23503" ? new AppError(409, "IN_USE") : e;
      });
      return { status: 204, headers: { "odata-version": "4.0" } };
    } else throw new AppError(405, "BAD_REQUEST");

    this.assertPermission(p, set.permissions.read);
    const [row] = await this.read(c, set, { ID: id }, this.parseQuery(set, options, p, true), p, exact);
    const headers: Record<string, string> = { etag: String(row!["@odata.etag"] ?? "") };
    if (status === 201) headers.location = `${SERVICE_ROOT}${set.name}(${id})`;
    return json(status, { "@odata.context": `${SERVICE_ROOT}$metadata#${set.name}/$entity`, ...row }, headers);
  }

  private assertPermission(p: Principal, permission: string | undefined) {
    if (!permission) throw new AppError(405, "BAD_REQUEST");
    if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN");
  }

  private asObject(body: unknown): Row {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw bad("JSON-Objekt erwartet");
    return body as Row;
  }

  private assertEtag(set: EntitySet, current: Row, ifMatch: string | undefined) {
    if (!set.versioned) return;
    if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
    if (ifMatch !== "*" && ifMatch !== `W/"${current.version}"`) throw new AppError(412, "CONFLICT_VERSION");
  }

  private visible(set: EntitySet, p: Principal): [string, Property][] {
    return Object.entries(set.properties).filter(([, prop]) => mayUse(p, prop));
  }

  private property(set: EntitySet, name: string, p: Principal): Property {
    const prop = Object.hasOwn(set.properties, name) ? set.properties[name] : undefined;
    // Fehlende Rechte sehen aus wie eine unbekannte Eigenschaft: kein Orakel über Filter oder Sortierung
    if (!prop || !mayUse(p, prop)) throw bad(`Unbekannte Eigenschaft ${name}`);
    return prop;
  }

  private parseQuery(set: EntitySet, options: Map<string, string>, p: Principal, single: boolean): Query {
    const q: Query = { select: null, filter: undefined, search: undefined, orderby: undefined, top: undefined, skip: 0, count: false, expand: new Map() };
    const integer = (name: string, value: string) => {
      if (!/^\d{1,9}$/.test(value)) throw bad(`${name} muss eine nichtnegative Ganzzahl sein`);
      return Number(value);
    };
    for (const [name, value] of options) {
      if (single && !["$select", "$expand", "$format"].includes(name) && name.startsWith("$")) throw bad(`${name} erwartet eine Menge`);
      switch (name) {
        case "$select": {
          const names = split(value, ",");
          if (!names.includes("*")) {
            const wanted = names.filter((n) => !Object.hasOwn(set.navigations, n));
            wanted.forEach((n) => this.property(set, n, p));
            q.select = wanted;
          }
          break;
        }
        case "$filter": q.filter = value; break;
        case "$search": q.search = value; break;
        case "$orderby": q.orderby = value; break;
        case "$top": q.top = integer(name, value); break;
        case "$skip": q.skip = integer(name, value); break;
        case "$count":
          if (value !== "true" && value !== "false") throw bad("$count erwartet true oder false");
          q.count = value === "true";
          break;
        case "$expand":
          for (const item of split(value, ",")) {
            const match = /^(\w+)(?:\((.*)\))?$/s.exec(item);
            const nav = match && Object.hasOwn(set.navigations, match[1]!) ? set.navigations[match[1]!] : undefined;
            if (!match || !nav) throw bad(`Unbekannte Navigation ${item}`);
            const target = this.model[nav.target]!;
            this.assertPermission(p, target.permissions.read);
            const nested = new Map(split(match[2] ?? "", ";").map((o) => {
              const at = o.indexOf("=");
              return [o.slice(0, at), o.slice(at + 1)] as const;
            }));
            for (const key of nested.keys())
              if (!["$select", "$filter", "$orderby", "$expand"].includes(key)) throw new AppError(501, "NOT_IMPLEMENTED", { hint: `${key} in $expand` });
            q.expand.set(match[1]!, this.parseQuery(target, nested, p, false));
          }
          break;
        case "$format":
          if (value !== "json" && !value.startsWith("application/json")) throw new AppError(406, "BAD_REQUEST");
          break;
        default:
          if (name.startsWith("$")) throw new AppError(501, "NOT_IMPLEMENTED", { hint: name });
      }
    }
    return q;
  }

  private where(set: EntitySet, scope: Row, q: Query | null, p: Principal | null, params: Params): string {
    const conditions = ["true"];
    for (const [name, value] of Object.entries(scope)) {
      const column = `t."${set.properties[name]!.column}"`;
      conditions.push(Array.isArray(value) ? `${column} = ANY(${params.bind(value)})` : `${column} = ${params.bind(value)}`);
    }
    if (q?.filter)
      conditions.push(filterToSql(q.filter, {
        bind: params.bind,
        column: (name) => { const prop = this.property(set, name, p!); return { sql: sqlColumn(prop), type: prop.type }; },
      }));
    if (q?.search) {
      if (!set.search.length) throw new AppError(501, "NOT_IMPLEMENTED", { hint: "$search" });
      // Alle Wörter müssen in irgendeinem Suchfeld vorkommen
      for (const word of q.search.replaceAll('"', " ").split(/\s+/).filter(Boolean).slice(0, 10)) {
        const pattern = params.bind(`%${word.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`);
        const fields = set.search.filter((n) => mayUse(p!, set.properties[n]!));
        const bare = word.toLowerCase().replace(/[^a-z0-9]/g, ""), tolerant = bare.length > 2 ? fields.map((n) => set.properties[n]!.bareColumn).filter(Boolean) : [], loose = tolerant.length ? params.bind(`%${bare}%`) : "";
        conditions.push(`(${[...fields.map((n) => `lower(${sqlColumn(set.properties[n]!)}) LIKE ${pattern}`), ...tolerant.map((column) => `t."${column}" LIKE ${loose}`)].join(" OR ")})`);
      }
    }
    return conditions.join(" AND ");
  }

  /** Sortierausdruck: eigene Eigenschaft oder, über eine einwertige Navigation, eine des Ziels ("Partner/Name"). */
  private orderColumn(set: EntitySet, path: string, p: Principal): { prop: Property; column: string } {
    const [first, second] = path.split("/") as [string, string?];
    if (!second) { const prop = this.property(set, first, p); return { prop, column: sqlColumn(prop) }; }
    const nav = Object.hasOwn(set.navigations, first) ? set.navigations[first]! : undefined;
    if (!nav || nav.collection) throw bad(`Unbekannte Navigation ${first}`);
    const target = this.model[nav.target]!;
    this.property(set, nav.local, p); // verborgene Verweise verraten sich auch nicht über die Reihenfolge
    this.assertPermission(p, target.permissions.read);
    const prop = this.property(target, second, p);
    // Unterabfrage statt JOIN: Row Level Security des Ziels gilt, die Zeilenzahl bleibt
    return { prop, column: `(SELECT ${sqlColumn(prop).replace("t.", "o.")} FROM "${target.table}" o WHERE o."${target.properties[nav.remote]!.column}" = t."${set.properties[nav.local]!.column}")` };
  }

  private orderBy(set: EntitySet, q: Query, p: Principal): string {
    const items = split(q.orderby ?? set.defaultOrder, ",").map((item) => {
      const match = /^(\w+(?:\/\w+)?)(?:\s+(asc|desc))?$/.exec(item);
      if (!match) throw bad("Ungültige Sortierung");
      const { prop, column } = this.orderColumn(set, match[1]!, p);
      return `${prop.type === "Edm.String" ? `lower(${column}) COLLATE "de-x-icu"` : column} ${match[2] ?? "asc"} NULLS ${match[2] === "desc" ? "LAST" : "FIRST"}`;
    });
    return [...items, "t.id"].join(", "); // eindeutiger Abschluss für stabiles Paging
  }

  private async count(c: Client, set: EntitySet, scope: Row, q: Query, p: Principal): Promise<number> {
    const params = new Params();
    const { rows } = await c.query(`SELECT count(*)::int AS n FROM "${set.table}" t WHERE ${this.where(set, scope, q, p, params)}`, params.values);
    return rows[0].n;
  }

  /** Liest höchstens MAX_PAGE + 1 Einträge; der überzählige zeigt eine Folgeseite an. */
  private async read(c: Client, set: EntitySet, scope: Row, q: Query, p: Principal, exact: boolean, limited = true): Promise<Row[]> {
    const wanted = new Set(q.select ?? this.visible(set, p).map(([n]) => n));
    wanted.add("ID");
    const helpers = [...q.expand.keys()].map((n) => set.navigations[n]!.local).filter((n) => !wanted.has(n));
    const columns = [...wanted, ...helpers].map((n) => {
      const prop = set.properties[n]!;
      return `${sqlColumn(prop)}${asText(prop)} AS "${n}"`;
    });
    if (set.versioned) columns.push(`t.version AS "@version"`);
    const params = new Params();
    const where = this.where(set, scope, q, p, params);
    const limit = limited ? ` LIMIT ${Math.min(q.top ?? Infinity, MAX_PAGE + 1)} OFFSET ${q.skip}` : "";
    const { rows } = await c.query<Row>(`SELECT ${columns.join(", ")} FROM "${set.table}" t WHERE ${where} ORDER BY ${this.orderBy(set, q, p)}${limit}`, params.values);

    for (const [name, nested] of q.expand) {
      const nav = set.navigations[name]!;
      const target = this.model[nav.target]!;
      const keys = [...new Set(rows.map((r) => r[nav.local]).filter((k) => k !== null))];
      const keepRemote = !nested.select || nested.select.includes(nav.remote);
      const children = keys.length
        ? await this.read(c, target, { [nav.remote]: keys }, { ...nested, select: nested.select && [...new Set([...nested.select, nav.remote])] }, p, exact, false)
        : [];
      const groups = Map.groupBy(children, (child) => child[nav.remote]);
      for (const child of children) if (!keepRemote && nav.remote !== "ID") delete child[nav.remote];
      for (const row of rows) row[name] = nav.collection ? (groups.get(row[nav.local]) ?? []) : (groups.get(row[nav.local])?.[0] ?? null);
    }
    return rows.map((row) => {
      const out: Row = {};
      if (set.versioned) out["@odata.etag"] = `W/"${row["@version"]}"`;
      for (const name of [...wanted, ...q.expand.keys()]) {
        const value = row[name];
        const type = set.properties[name]?.type;
        out[name] = type === "Edm.Decimal" && value !== null && !exact ? Number(value) : type === "Edm.Int64" && value !== null && !exact ? Number(value) : value;
      }
      return out;
    });
  }

  /** Vollständiger Datensatz für Schreibvorgänge und Navigation, ohne Feldrechte – nie direkt ausliefern. */
  private async fetchOne(c: Client, set: EntitySet, scope: Row, lock = false): Promise<Row> {
    const params = new Params();
    const columns = Object.entries(set.properties).map(([n, prop]) => `${sqlColumn(prop)}${asText(prop)} AS "${n}"`);
    if (set.versioned) columns.push("t.version");
    const { rows } = await c.query<Row>(
      `SELECT ${columns.join(", ")} FROM "${set.table}" t WHERE ${this.where(set, scope, null, null, params)}${lock ? " FOR UPDATE" : ""}`, params.values);
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return rows[0];
  }

  /** Prüft Name, Schreibbarkeit und Typ jeder übergebenen Eigenschaft. */
  private readInput(set: EntitySet, body: Row, p: Principal, creating: boolean): Row {
    const values: Row = {};
    const issues: Issue[] = [];
    for (const [name, value] of Object.entries(body)) {
      if (name.includes("@") || Object.hasOwn(set.navigations, name)) continue;
      const prop = this.property(set, name, p);
      if (prop.computed || (prop.immutable && !creating)) {
        if (creating && value === null) continue;
        throw bad(`${name} ist schreibgeschützt`);
      }
      if (value === null) {
        if (prop.nullable) values[name] = null;
        else issues.push({ field: name, code: "REQUIRED" });
        continue;
      }
      const ok = {
        "Edm.String": typeof value === "string", "Edm.Boolean": typeof value === "boolean",
        "Edm.Guid": typeof value === "string" && UUID.test(value),
        "Edm.Int32": Number.isInteger(value) && Math.abs(value as number) < 2 ** 31,
        "Edm.Int64": /^-?\d{1,18}$/.test(String(value)),
        "Edm.Decimal": /^-?\d{1,13}(\.\d{1,6})?$/.test(String(value)),
        "Edm.DateTimeOffset": typeof value === "string" && !Number.isNaN(Date.parse(value)),
        "Edm.Date": isIsoDate(value),
      }[prop.type];
      if (!ok || (typeof value === "string" && value.includes("\0"))) issues.push({ field: name, code: "INVALID_VALUE" });
      else if (prop.type === "Edm.String" && prop.maxLength && (value as string).length > prop.maxLength) issues.push({ field: name, code: "TOO_LONG" });
      else if (prop.type === "Edm.String") {
        const trimmed = (value as string).trim();
        values[name] = prop.nullable && trimmed === "" ? null : trimmed;
      } else values[name] = value;
    }
    assertValid(issues);
    return values;
  }

  private async create(c: Client, p: Principal, set: EntitySet, body: Row, scope: Row): Promise<string> {
    const next: Row = { ...this.readInput(set, body, p, true) };
    for (const [name, value] of Object.entries(scope)) {
      if (next[name] !== undefined && next[name] !== value) throw bad(`${name} widerspricht dem Pfad`);
      next[name] = value;
    }
    assertValid((await set.prepare?.(c, p, next, null)) ?? []);
    const names = Object.keys(next);
    const { rows } = await c.query(
      `INSERT INTO "${set.table}" (tenant_id, ${names.map((n) => `"${set.properties[n]!.column}"`).join(", ")})
       VALUES ($1, ${names.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`,
      [p.tenantId, ...names.map((n) => next[n])]);
    const id: string = rows[0].id;
    await set.after?.(c, p, id, next, null);
    // Deep Insert: abhängige Einträge in derselben Transaktion
    for (const [name, nav] of Object.entries(set.navigations)) {
      if (body[name] === undefined) continue;
      if (!nav.collection || !Array.isArray(body[name])) throw bad(`${name}: Liste erwartet`);
      const target = this.model[nav.target]!;
      this.assertPermission(p, target.permissions.create);
      for (const child of body[name]) await this.create(c, p, target, this.asObject(child), { [nav.remote]: id });
    }
    return id;
  }

  private async update(c: Client, p: Principal, set: EntitySet, scope: Row, body: Row, ifMatch: string | undefined): Promise<string> {
    if (Object.keys(set.navigations).some((n) => body[n] !== undefined)) throw bad("Verknüpfte Einträge einzeln ändern");
    const changes = this.readInput(set, body, p, false);
    const before = await this.fetchOne(c, set, scope, true);
    this.assertEtag(set, before, ifMatch);
    const next: Row = { ...before, ...changes };
    assertValid((await set.prepare?.(c, p, next, before)) ?? []);
    const names = Object.keys(set.properties).filter((n) => next[n] !== before[n]);
    if (names.length)
      await c.query(`UPDATE "${set.table}" SET ${names.map((n, i) => `"${set.properties[n]!.column}" = $${i + 2}`).join(", ")} WHERE id = $1`,
        [before.ID, ...names.map((n) => next[n])]);
    await set.after?.(c, p, before.ID as string, next, before);
    return before.ID as string;
  }
}
