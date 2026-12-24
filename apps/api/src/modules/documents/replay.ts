import { createHmac, hkdfSync } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { anonymiseAccount, erasePerson, erasurePlan, type Subject } from "./person.ts";

// Eine eingespielte Sicherung bringt gelöschte Personen zurück. infra/restore-erasures.sh merkt ihre Löschungen in erasure_replay vor,
// hier werden sie nach Ansicht wiederholt. Die Liste enthält keine Namen und Adressen, nur Kennungen und eine Schlüsselprüfsumme der E-Mail.

/** Findet nach dem Einspielen dieselbe Adresse wieder, ohne sie aufzubewahren. Mandant im Schlüsseltext: Listen lassen sich nicht vergleichen. */
export function emailKey(email: string, tenantId: string, config: Pick<Config, "encryptionKey">): string {
  if (!email) return "";
  return createHmac("sha256", Buffer.from(hkdfSync("sha256", config.encryptionKey, "", "nexora erasure list", 32))).update(`${tenantId}|${email.trim().toLowerCase()}`).digest("hex");
}
interface Row { id: string; version: number; tenant_id: string; status: string; contact_id: string | null; user_id: string | null; person_partner_id: string | null; email_key: string }
async function subject(c: Client, r: Row, config: Config): Promise<Subject> {
  let email = "";
  if (r.email_key) {
    const all = await c.query<{ email: string }>(
      `SELECT DISTINCT lower(trim(email)) AS email FROM (SELECT email FROM contact UNION SELECT email FROM sales_lead UNION SELECT from_address FROM mail_inbound UNION SELECT recipient FROM mail_outbound UNION SELECT email FROM doc_consent) x WHERE email <> ''`);
    email = all.rows.find((x) => emailKey(x.email, r.tenant_id, config) === r.email_key)?.email ?? "";
  }
  return { contactId: r.contact_id, userId: r.user_id, partnerId: r.person_partner_id, email };
}

export function replayRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const access = { permission: "privacy.manage" }, tags = ["privacy"];
  app.get("/api/v1/privacy/replays", { config: access, schema: { tags, summary: "Personenlöschungen, die nach dem Einspielen einer Sicherung zu wiederholen sind" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT id, version, number, erased_at AS "erasedAt", status, result, handled_at AS "handledAt", handled_by_name AS "handledByName", created_at AS "createdAt" FROM erasure_replay ORDER BY status = 'done', erased_at DESC LIMIT 500`)).rows,
  })));
  app.get("/api/v1/privacy/replays/:id/preview", { config: access, schema: { tags, summary: "Was die Wiederholung löscht, anonymisiert oder aufbewahrt", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const row = (await c.query<Row>("SELECT * FROM erasure_replay WHERE id = $1", [idOf(req)])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return { value: await erasurePlan(c, await subject(c, row, config)) };
  }));
  app.post("/api/v1/privacy/replays/:id/run", { config: access, schema: { tags, summary: "Löschung wie in der Vorschau wiederholen; nicht umkehrbar. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req);
    const done = await db.asPrincipal(p, async (c) => {
      const row = (await c.query<Row>("SELECT * FROM erasure_replay WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (row.status !== "pending") throw new AppError(409, "TRANSITION_INVALID");
      const result = await erasePerson(p, c, await subject(c, row, config));
      // Unter einer Löschsperre bliebe die Person bestehen und gälte doch als erledigt
      if (result.lines.some((l) => l.reason === "hold")) throw new AppError(409, "DOC_HOLD");
      await c.query("UPDATE erasure_replay SET status = 'done', result = $2, handled_at = now(), handled_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [id, JSON.stringify(result.lines)]);
      return result;
    });
    // Konten gehören keinem einzelnen Mandanten; eigene Verbindung nach dem Abschluss
    if (done.account && !(await anonymiseAccount(db, p, done.account))) {
      for (const l of done.lines) if (l.key === "user") { l.treatment = "keep"; l.reason = "shared"; }
      await db.asPrincipal(p, (c) => c.query("UPDATE erasure_replay SET result = $2 WHERE id = $1", [id, JSON.stringify(done.lines)]));
    }
    return { value: done.lines };
  });
}
