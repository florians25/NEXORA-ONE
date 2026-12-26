import { isPlausibleVatId, normalizeVatId } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { outbound } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams } from "../rest.ts";
import { actorName, today } from "./base.ts";
import { loadPartner } from "./invoices.ts";

// Bestätigung ausländischer USt-IdNrn. über die Schnittstelle eVatR des Bundeszentralamts für Steuern.
// Fragt nur auf Knopfdruck. Keine Auskunft heißt keine Auskunft: Der bisherige Stand bleibt, und die Abfrage steht trotzdem im Verlauf.

export const EVATR_URL = "https://api.evatr.vies.bzst.de/app/v1/abfrage";
type Match = "" | "A" | "B" | "C" | "D";
type Result = "valid" | "differs" | "invalid" | "refused" | "unavailable";
interface Answer { result: Result; code: string; id: string; at: string; name: Match; street: Match; postalCode: Match; city: Match; from: string; to: string; raw: string }

/** Codes, bei denen die Nummer zum Zeitpunkt der Anfrage gültig ist (2008: mit Besonderheit bei der qualifizierten Bestätigung) */
const VALID = ["evatr-0000", "evatr-0003", "evatr-2008"], INVALID = ["evatr-0005", "evatr-0012", "evatr-2001", "evatr-2002", "evatr-2003", "evatr-2006"], REFUSED = ["evatr-0002", "evatr-0004", "evatr-0006", "evatr-0007", "evatr-0008", "evatr-2005"];

async function ask(config: Config, question: Record<string, string>): Promise<Answer> {
  const none: Answer = { result: "unavailable", code: "", id: "", at: "", name: "", street: "", postalCode: "", city: "", from: "", to: "", raw: "" };
  let answer;
  try { answer = await outbound(config, config.evatrUrl ?? EVATR_URL, { headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(question), timeoutMs: 15_000 }); } catch (e) { return { ...none, raw: e instanceof Error ? e.message : "" }; }
  // Bei Störungen antwortet auch einmal ein Vorschaltserver mit einer Fehlerseite statt mit Daten
  let data: Record<string, unknown>;
  try { data = JSON.parse(answer.body) as Record<string, unknown>; } catch { return { ...none, raw: `HTTP ${answer.status}` }; }
  if (typeof data !== "object" || data === null) return { ...none, raw: `HTTP ${answer.status}` };
  const text = (key: string, max: number) => (typeof data[key] === "string" ? data[key].slice(0, max) : ""), match = (key: string): Match => { const v = text(key, 1); return "ABCD".includes(v) ? v as Match : ""; };
  const code = text("status", 40);
  const x = { code, id: text("id", 100), at: text("anfrageZeitpunkt", 60), name: match("ergFirmenname"), street: match("ergStrasse"), postalCode: match("ergPlz"), city: match("ergOrt"), from: text("gueltigAb", 40), to: text("gueltigBis", 40), raw: answer.body.slice(0, 10_000) };
  const known: Result = VALID.includes(code) ? "valid" : INVALID.includes(code) ? "invalid" : REFUSED.includes(code) ? "refused" : "unavailable";
  return { ...x, result: known === "valid" && [x.name, x.street, x.postalCode, x.city].includes("B") ? "differs" : known };
}

const LIST = `SELECT id, vat_id AS "vatId", name, street, postal_code AS "postalCode", city, result, status_code AS "statusCode", request_id AS "requestId", answered_at AS "answeredAt", name_match AS "nameMatch", street_match AS "streetMatch",
  postal_code_match AS "postalCodeMatch", city_match AS "cityMatch", valid_from AS "validFrom", valid_to AS "validTo", created_by_name AS "createdBy", created_at AS "createdAt" FROM vat_check`;
export const vatChecks = async (c: Client, partnerId: string) => (await c.query(`${LIST} WHERE partner_id = $1 ORDER BY created_at DESC, id LIMIT 20`, [partnerId])).rows;

export function vatCheckRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  app.post("/api/v1/finance/partners/:id/vat-check", {
    config: { permission: "finance.write", rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { tags: ["finance"], summary: "Ausländische USt-IdNr. samt Name und Anschrift beim Bundeszentralamt für Steuern abfragen. Das Ergebnis steht im Verlauf; bestätigt oder ungültig wird auch in die Finanzangaben übernommen, sonst ändert sich dort nichts", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req);
    const { partner, own } = await db.asPrincipal(p, async (c) => ({
      partner: await loadPartner(c, id).catch((e: unknown) => { throw e instanceof AppError && e.code === "REFERENCE_INVALID" ? new AppError(404, "NOT_FOUND") : e; }),
      own: normalizeVatId((await c.query("SELECT coalesce(vat_id, '') AS v FROM tenant WHERE id = $1", [p.tenantId])).rows[0].v as string),
    }));
    if (!partner.vatId) throw new AppError(422, "VAT_CHECK_NO_ID");
    if (partner.vatId.startsWith("DE")) throw new AppError(422, "VAT_CHECK_GERMAN");
    if (!isPlausibleVatId(partner.vatId)) throw new AppError(422, "INVALID_VAT_ID");
    if (!/^DE\d{9}$/.test(own)) throw new AppError(422, "VAT_CHECK_OWN_ID");
    const { buyer } = partner, simple = { anfragendeUstid: own, angefragteUstid: partner.vatId };
    // Vor der qualifizierten steht immer die einfache Abfrage; ohne Ort gibt es nur diese. Während der Abfrage hält der Server keine Datenbankverbindung.
    let answer = await ask(config, simple);
    if (answer.result === "valid" && buyer.name && buyer.city) {
      const more = await ask(config, { ...simple, firmenname: buyer.name, ort: buyer.city, ...(buyer.postalCode ? { plz: buyer.postalCode } : {}), ...(buyer.street ? { strasse: buyer.street } : {}) });
      // Die Gültigkeit steht schon fest, auch wenn der zweite Schritt ausfällt; ohne Abgleich ist sie aber nicht bestätigt
      answer = more.result === "unavailable" || more.result === "refused" ? { ...more, result: "unavailable" } : more;
    }
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT vat_id FROM business_partner WHERE id = $1 FOR UPDATE", [id])).rows[0] as { vat_id: string | null } | undefined;
      if (!row) throw new AppError(404, "NOT_FOUND");
      const { rows } = await c.query(
        `INSERT INTO vat_check (tenant_id, partner_id, own_vat_id, vat_id, name, street, postal_code, city, result, status_code, request_id, answered_at, name_match, street_match, postal_code_match, city_match, valid_from, valid_to, answer, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [p.tenantId, id, own, partner.vatId, buyer.name, buyer.street, buyer.postalCode, buyer.city, answer.result, answer.code, answer.id, answer.at, answer.name, answer.street, answer.postalCode, answer.city, answer.from, answer.to, answer.raw, await actorName(c, p)]);
      // Wurde die Nummer während der Abfrage geändert, gilt das Ergebnis nicht für sie. Eine einfache Bestätigung ohne Namensabgleich reicht nicht.
      const compared = answer.name !== "" && answer.name !== "C", status = answer.result === "invalid" ? "invalid" : answer.result === "valid" && compared ? "confirmed" : null;
      if (status && row.vat_id && normalizeVatId(row.vat_id) === partner.vatId)
        await c.query(
          `INSERT INTO partner_finance (tenant_id, partner_id, vat_checked_id, vat_status, vat_checked_on, vat_note) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, partner_id) DO UPDATE SET vat_checked_id = excluded.vat_checked_id, vat_status = excluded.vat_status, vat_checked_on = excluded.vat_checked_on, vat_note = excluded.vat_note`,
          [p.tenantId, id, partner.vatId, status, today(), `Bundeszentralamt für Steuern, ${answer.code}${answer.id ? `, Vorgang ${answer.id}` : ""}`]);
      return { ...(await c.query(`${LIST} WHERE id = $1`, [rows[0].id])).rows[0], applied: status };
    }));
  });
}
