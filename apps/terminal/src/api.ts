// Verbindung zum Server: dieselbe Anmeldung, dieselben Rechte und dieselben Regeln wie in der Weboberfläche. Hier wird nichts gerechnet und nichts gebucht.

export interface Session { displayName: string; tenant: { id: string; name: string }; permissions: string[]; mfaEnroll?: boolean; external?: boolean }
export interface Issue { field: string; code: string; message: string }
export class ServerError extends Error {
  status: number;
  code: string;
  issues: Issue[];
  constructor(status: number, code: string, message: string, issues: Issue[] = []) { super(message); this.status = status; this.code = code; this.issues = issues; }
}
export type Row = Record<string, unknown> & { ID?: string };
export interface Query { filter?: string; search?: string; orderby?: string; expand?: string; select?: string; top?: number; skip?: number; count?: boolean }
export interface Found { rows: Row[]; count: number }

/** Zeichenkette in einem OData-Filter */
export const quoted = (v: string) => `'${v.replaceAll("'", "''")}'`;

export class Api {
  base: string;
  session: Session | null = null;
  private cookies = new Map<string, string>();
  private csrf = "";
  constructor(base: string) { this.base = base.replace(/\/+$/, ""); }

  private async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method, redirect: "manual", signal: AbortSignal.timeout(60_000), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { accept: "application/json", "accept-language": "de", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...(this.csrf ? { "x-csrf-token": this.csrf } : {}), ...headers },
      });
    } catch { throw new ServerError(0, "OFFLINE", "Der Server ist nicht erreichbar."); }
    for (const c of res.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); if (m) { if (m[2] && !/max-age=0\b/i.test(c)) this.cookies.set(m[1]!, m[2]); else this.cookies.delete(m[1]!); } }
    if (res.status >= 300 && res.status < 400) throw new ServerError(res.status, "REDIRECT", "Die Adresse leitet weiter. Bitte die endgültige Adresse mit https:// angeben.");
    return res;
  }
  private async ok(res: Response): Promise<Response> {
    if (res.ok) return res;
    const text = await res.text();
    let e: { code?: string; message?: string; details?: { target?: string; field?: string; code?: string; message?: string }[] } = {};
    try { e = (JSON.parse(text) as { error?: typeof e }).error ?? {}; } catch { /* keine Antwort der Anwendung */ }
    throw new ServerError(res.status, e.code ?? "HTTP", e.message ?? `Der Server antwortet mit Fehler ${res.status}.`, (e.details ?? []).map((d) => ({ field: d.target ?? d.field ?? "", code: d.code ?? "", message: d.message ?? "" })));
  }
  async call<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    const res = await this.ok(await this.raw(method, path, body, headers)), text = await res.text();
    return (text && (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : undefined) as T;
  }
  get<T>(path: string): Promise<T> { return this.call<T>("GET", path); }
  /** Rohdaten, etwa ein PDF oder Druckdaten */
  async file(path: string): Promise<Uint8Array> { return new Uint8Array(await (await this.ok(await this.raw("GET", path))).arrayBuffer()); }

  // ── Anmeldung ──
  async login(email: string, password: string, code?: string): Promise<Session> {
    this.cookies.clear(); this.csrf = "";
    await this.call("POST", "/api/v1/auth/login", { email, password, ...(code ? { code } : {}) });
    const res = await this.ok(await this.raw("GET", "/api/v1/me", undefined, { "x-csrf-token": "Fetch" }));
    this.csrf = res.headers.get("x-csrf-token") ?? "";
    return (this.session = (await res.json()) as Session);
  }
  async logout() { try { await this.call("POST", "/api/v1/auth/logout"); } catch { /* abgemeldet ist abgemeldet */ } this.session = null; this.cookies.clear(); this.csrf = ""; }
  may(...permissions: string[]): boolean { return permissions.every((p) => this.session?.permissions.includes(p)); }

  // ── OData ──
  async list(set: string, q: Query = {}): Promise<Found> {
    const params = Object.entries({ $filter: q.filter, $search: q.search && `"${q.search.replace(/["\\]/g, " ").trim()}"`, $orderby: q.orderby, $expand: q.expand, $select: q.select, $top: q.top, $skip: q.skip, $count: q.count ? "true" : undefined })
      .filter(([, v]) => v !== undefined && v !== "" && v !== '""').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
    const r = await this.get<{ value: Row[]; "@odata.count"?: number | string }>(`/odata/v4/${set}${params && `?${params}`}`);
    return { rows: r.value, count: Number(r["@odata.count"] ?? r.value.length) };
  }
  one(set: string, id: string, expand = ""): Promise<Row> { return this.get<Row>(`/odata/v4/${set}(${id})${expand && `?$expand=${encodeURIComponent(expand)}`}`); }
  create(set: string, body: object): Promise<Row> { return this.call<Row>("POST", `/odata/v4/${set}`, body); }
  /** Ändern verlangt den gelesenen Stand; wer zu spät kommt, überschreibt nichts */
  change(set: string, row: Row, body: object): Promise<Row> { return this.call<Row>("PATCH", `/odata/v4/${set}(${String(row.ID)})`, body, { "if-match": String(row["@odata.etag"]) }); }
}
