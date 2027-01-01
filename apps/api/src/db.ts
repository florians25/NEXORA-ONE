import pg from "pg";
import { queryDuration } from "./metrics.ts";
import { currentTrace, traceparent, type Trace } from "./trace.ts";

// bigint/numeric nie still in Float wandeln: pg liefert Strings, dabei bleibt es.
export type Client = pg.PoolClient;

export interface Principal {
  tenantId: string;
  userId: string;
  membershipId: string;
  /** gesetzt bei externen Benutzern */
  partnerId: string | null;
  permissions: ReadonlySet<string>;
}

/** Misst jede Abfrage; `done` erhält nur den Text mit Platzhaltern. */
function timedClient(done: (sql: string, ms: number, trace: Trace | undefined) => void) {
  return class extends pg.Client {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override query(...args: any[]): any {
      const start = performance.now(), trace = currentTrace(), callback = args.at(-1);
      const text = typeof args[0] === "string" ? args[0] : String(args[0]?.text ?? "");
      const finish = () => done(text, performance.now() - start, trace);
      // Der Pool ruft mit Rückruf auf, der übrige Code mit Promise
      if (typeof callback === "function") args[args.length - 1] = (...result: unknown[]) => { finish(); callback(...result); };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = (super.query as (...a: any[]) => any)(...args);
      if (typeof callback !== "function") (result as Promise<unknown>).then(finish, finish);
      return result;
    }
  };
}

export class Database {
  pool: pg.Pool;
  /** Schwelle in Millisekunden; 0 = nicht melden */
  slowQueryMs = 0;
  onSlowQuery: (sql: string, ms: number, trace: Trace | undefined) => void = () => {};
  constructor(url: string) {
    const Client = timedClient((sql, ms, trace) => {
      queryDuration.observe({}, ms);
      if (trace) { trace.queries++; trace.queryMs += ms; }
      if (this.slowQueryMs && ms >= this.slowQueryMs) this.onSlowQuery(sql, ms, trace);
    });
    // JIT übersetzt teuer geschätzte Abfragen bei jedem Lauf neu. Bei kurzen Buchungen kostet das ein Vielfaches der Abfrage selbst.
    this.pool = new pg.Pool({ options: "-c jit=off", Client, connectionString: url, max: 10, statement_timeout: 15_000, idle_in_transaction_session_timeout: 30_000 });
    this.pool.on("error", () => {}); // Leerlaufverbindung verloren; der Pool ersetzt sie
  }

  /** Verweigert den Start, wenn die Laufzeitrolle Row Level Security umgehen könnte. */
  async assertSafeRole() {
    const { rows } = await this.pool.query(
      `SELECT r.rolsuper OR r.rolbypassrls OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relname = 'business_partner' AND pg_has_role(r.oid, c.relowner, 'MEMBER')) AS unsafe
       FROM pg_roles r WHERE r.rolname = current_user`);
    if (rows[0]?.unsafe) throw new Error("DATABASE_URL verwendet eine Rolle, die Row Level Security umgeht. Bitte nexora_app verwenden.");
  }

  private async transaction<T>(settings: Record<`app.${string}`, string>, fn: (c: Client) => Promise<T>): Promise<T> {
    // Die Vorgangskennung gelangt so an jede Aufgabe, die in dieser Transaktion entsteht (Vorgabewert von job.trace)
    const trace = currentTrace(), context: Record<string, string> = trace ? { ...settings, "app.trace": traceparent(trace) } : settings;
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query("BEGIN");
      const keys = Object.keys(context);
      await client.query(`SELECT ${keys.map((_, i) => `set_config($${i * 2 + 1}, $${i * 2 + 2}, true)`).join(", ")}`, keys.flatMap((k) => [k, context[k]]));
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { broken = true; });
      throw error;
    } finally {
      client.release(broken);
    }
  }

  /** Fachliche Zugriffe: Mandant, Benutzer und ggf. Kunde gelten für die ganze Transaktion. */
  asPrincipal<T>(p: Principal, fn: (c: Client) => Promise<T>): Promise<T> {
    return this.transaction(
      { "app.tenant_id": p.tenantId, "app.user_id": p.userId, "app.partner_id": p.partnerId ?? "" }, fn);
  }

  /** Nur Identitätsverwaltung: zusätzlich Zugriff auf mandantenübergreifende Kontotabellen. */
  asAuth<T>(fn: (c: Client) => Promise<T>, p?: Pick<Principal, "tenantId" | "userId">): Promise<T> {
    return this.transaction(
      { "app.scope": "auth", "app.tenant_id": p?.tenantId ?? "", "app.user_id": p?.userId ?? "", "app.partner_id": "" }, fn);
  }
}

/**
 * Führt Folgeschritte eines externen Benutzers mit internem Zugriff in derselben Transaktion aus (z. B. SLA-Uhr, Nummernvergabe).
 * Nur nach vollständiger Rechte- und Sichtbarkeitsprüfung verwenden und nie Ergebnisse ungefiltert ausliefern.
 * Bei einem Fehler wird die Transaktion verworfen und der Kontext mit ihr.
 */
export async function elevated<T>(c: Client, p: Principal, fn: () => Promise<T>): Promise<T> {
  if (!p.partnerId) return fn();
  await c.query("SELECT set_config('app.partner_id', '', true)");
  const result = await fn();
  await c.query("SELECT set_config('app.partner_id', $1, true)", [p.partnerId]);
  return result;
}

export async function audit(c: Client, tenantId: string, actorId: string | null, action: string, entity: string, entityId: string | null, changes: object = {}) {
  await c.query("SELECT write_audit($1,$2,$3,$4,$5,NULL,$6)", [tenantId, actorId, action, entity, entityId, JSON.stringify(changes)]);
}
