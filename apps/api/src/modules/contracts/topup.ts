import { compare, divide, isZero, multiply, negate, subtract, TAX_CLASSES, type TaxClass } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { addBillable } from "../erp.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { creditAccount, lockAccount, postEntry, reverseEntry, usableOn, type DocumentRef } from "./accounts.ts";
import { internalPrincipal, lockContract, todayOf } from "./store.ts";

// Aufladung eines Vertragskontos: Position im Fakturavorrat (Herkunft contract_credit), Rechnung im Finanzmodul, Gutschrift erst mit der Zahlung.

/** Ursprüngliche Vorratszeile; nach einem Storno verweist die neue Zeile auf die alte. */
const ORIGIN = (start: string) => `WITH RECURSIVE chain AS (
  SELECT b.id AS first_id, b.id, b.source_type, b.source_id FROM billable_item b WHERE ${start}
  UNION ALL SELECT x.first_id, b.id, b.source_type, b.source_id FROM chain x JOIN billable_item b ON x.source_type = 'invoice_cancellation' AND b.id = x.source_id)`;
const KEY = "topup/";

/** Bereits gutgeschrieben: Buchungen der Rechnungsposition samt ihren Rücknahmen */
const credited = (account: string, item: string, more = "") => `SELECT coalesce(sum(e.amount), 0)::numeric(14,2) AS amount${more} FROM contract_entry e LEFT JOIN contract_entry o ON o.id = e.origin_id
  WHERE e.account_id = ${account} AND coalesce(o.key, e.key) LIKE '${KEY}' || ${item} || '/%'`;

/**
 * Bringt die Gutschriften einer Rechnung auf den bezahlten Stand. Gebucht wird nur der Unterschied zum Journal, deshalb wirkt eine Wiederholung nicht.
 * Teilzahlung: anteilig, als Differenz gerundeter Summen. Skonto zählt als bezahlt, eine Ausbuchung nicht. Eine stornierte Rechnung trägt kein Guthaben mehr.
 */
export async function syncTopUps(c: Client, p: Principal, invoiceIds: string[], x: { day: string; document: DocumentRef }) {
  // Fast keine Rechnung lädt ein Vertragskonto auf: erst über den Index nachsehen, dann die Herkunft verfolgen
  const any = await c.query("SELECT 1 FROM invoice_item x JOIN billable_item b ON b.id = x.billable_item_id WHERE x.invoice_id IN (SELECT coalesce(corrects_id, id) FROM invoice WHERE id = ANY($1)) AND b.source_type IN ('contract_credit', 'invoice_cancellation') LIMIT 1", [invoiceIds]);
  if (!any.rowCount) return;
  const { rows } = await c.query(
    `${ORIGIN("b.id IN (SELECT billable_item_id FROM invoice_item WHERE invoice_id IN (SELECT coalesce(corrects_id, id) FROM invoice WHERE id = ANY($1)))")}
     SELECT a.id AS account, a.unit, x.id AS item, i.id AS invoice, i.number, i.discount_percent,
       (x.quantity + coalesce(k.quantity, 0))::text AS quantity, (x.net_amount + coalesce(k.net, 0))::text AS net,
       EXISTS (SELECT 1 FROM invoice s WHERE s.corrects_id = i.id AND s.kind = 'cancellation' AND s.status = 'issued') AS cancelled,
       (i.gross_total + coalesce((SELECT sum(s.gross_total) FROM invoice s WHERE s.corrects_id = i.id AND s.status = 'issued'), 0))::text AS due,
       EXISTS (SELECT 1 FROM invoice_deduction d JOIN open_item o ON o.invoice_id = d.advance_id WHERE d.invoice_id = i.id AND d.released_at IS NULL AND o.open_amount > 0) AS advance_open,
       -- Verrechnung mit der eigenen Korrektur ist keine Zahlung
       coalesce((SELECT sum(l.amount + l.discount) FROM payment_allocation l JOIN open_item o ON o.id = l.open_item_id WHERE o.invoice_id = i.id AND NOT EXISTS (
         SELECT 1 FROM payment_allocation l2 JOIN open_item o2 ON o2.id = l2.open_item_id JOIN invoice s ON s.id = o2.invoice_id WHERE l2.payment_id = l.payment_id AND s.corrects_id = i.id)), 0)::text AS paid
     FROM chain JOIN contract_account a ON chain.source_type = 'contract_credit' AND a.id = chain.source_id
       JOIN invoice_item x ON x.billable_item_id = chain.first_id JOIN invoice i ON i.id = x.invoice_id AND i.status = 'issued'
       LEFT JOIN LATERAL (SELECT sum(y.quantity) AS quantity, sum(y.net_amount) AS net FROM invoice_item y JOIN invoice s ON s.id = y.invoice_id AND s.status = 'issued' WHERE y.corrects_item_id = x.id) k ON true
     ORDER BY a.id, x.position`, [invoiceIds]);
  for (const r of rows) {
    const account = await lockAccount(c, r.account);
    const whole = r.unit === "time" ? multiply([r.quantity, "60"]) : multiply([r.net, subtract("100", r.discount_percent), "0.01"]);
    const settled = (compare(r.due, "0") <= 0 && !r.advance_open) || compare(r.paid, r.due) >= 0;
    const target = r.cancelled || compare(whole, "0") <= 0 || (!settled && compare(r.paid, "0") <= 0) ? "0.00" : settled ? whole : divide(multiply([whole, r.paid], 6), r.due);
    const before = (await c.query(credited("$1", "$2::text", ", count(*)::int AS n"), [r.account, r.item])).rows[0];
    const change = subtract(target, before.amount), key = `${KEY}${r.item}/${before.n}`;
    if (isZero(change)) continue;
    const document = { ...x.document, label: x.document.type === "invoice" ? x.document.label : `${r.number} · ${x.document.label}` };
    if (compare(change, "0") > 0) { await creditAccount(c, p, { accountId: r.account, amount: change, key, bookedOn: x.day, document }); continue; }
    // Passt die Gutschrift derselben Zahlung genau, wird sie storniert; sonst mindert eine Korrektur den Stand
    const exact = (await c.query(
      `SELECT e.id FROM contract_entry e WHERE e.account_id = $1 AND e.type = 'payment' AND e.key LIKE '${KEY}' || $2::text || '/%' AND e.amount = $3 AND ($4 <> 'payment' OR e.document_id = $5 OR e.document_id = (SELECT reverses_id FROM payment WHERE id = $5)) AND NOT EXISTS (SELECT 1 FROM contract_entry r WHERE r.origin_id = e.id) ORDER BY e.seq DESC LIMIT 1`,
      [r.account, r.item, negate(change), document.type, document.id])).rows[0];
    if (exact) await reverseEntry(c, p, exact.id, x.day, document.label);
    else await postEntry(c, p, account, { type: "correction", amount: change, key, rule: "payment_returned", bookedOn: x.day, document });
  }
}
/** Buchungen aus Zahlungen ändert nur das Finanzmodul */
export const isTopUpEntry = (key: string) => key.startsWith(KEY);

/** Aufladungen eines Vertrags mit Rechnung und gutgeschriebenem Stand */
export const loadTopUps = async (c: Client, contractId: string) => (await c.query(
  `${ORIGIN("b.reference_type = 'contract' AND b.reference_id = $1 AND b.source_type IN ('contract_credit', 'invoice_cancellation')")}
   SELECT b.id, a.id AS "accountId", a.name AS "accountName", a.unit, b.name, CASE WHEN a.unit = 'time' THEN b.quantity * 60 ELSE b.net_amount END::numeric(14,2) AS amount, b.net_amount AS "netAmount",
     CASE WHEN EXISTS (SELECT 1 FROM invoice s WHERE s.corrects_id = i.id AND s.kind = 'cancellation' AND s.status = 'issued') THEN 'cancelled' ELSE b.status END AS status, i.id AS "invoiceId", i.number AS "invoiceNumber", (${credited("a.id", "x.id::text")}) AS credited
   FROM chain JOIN contract_account a ON chain.source_type = 'contract_credit' AND a.id = chain.source_id AND a.contract_id = $1 JOIN billable_item b ON b.id = chain.first_id
     LEFT JOIN invoice_item x ON x.billable_item_id = b.id LEFT JOIN invoice i ON i.id = x.invoice_id WHERE b.status <> 'cancelled' ORDER BY b.created_at DESC LIMIT 100`, [contractId])).rows;

export function topUpRoutes(app: FastifyInstance, db: Database) {
  const decimal = (digits: number) => ({ type: "string", pattern: `^\\d{1,9}(\\.\\d{1,${digits}})?$` }) as const;
  app.post("/api/v1/contract-accounts/:id/top-ups", {
    config: { permission: "billing.run" }, schema: {
      tags: ["contracts"], summary: "Guthaben berechnen: legt eine Position in den Fakturavorrat. Gutgeschrieben wird erst, wenn die Rechnung bezahlt ist.", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["operationId", "amount"], properties: {
          operationId: { ...uuid, description: "Schlüssel des Aufrufs; eine Wiederholung legt nichts Zweites an" }, amount: { ...decimal(2), description: "Geldkonto: netto in Euro. Stundenkonto: Stunden" },
          unitPrice: { ...decimal(4), description: "Stundenkonto: Preis je Stunde, Pflicht" }, taxClass: { type: "string", enum: TAX_CLASSES },
        },
      },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), b = req.body as { operationId: string; amount: string; unitPrice?: string; taxClass?: TaxClass };
    if (isZero(b.amount)) throw validationError([{ field: "amount", code: "INVALID_VALUE" }]);
    const created = await db.asPrincipal(p, async (c) => {
      const a = await lockAccount(c, idOf(req)), today = await todayOf(c, p), time = a.unit === "time";
      if (time && (!b.unitPrice || isZero(b.unitPrice))) throw validationError([{ field: "unitPrice", code: "REQUIRED" }]);
      const k = await lockContract(c, a.contract_id, null);
      if (!usableOn(a, today) || !["active", "paused", "terminated"].includes(k.status)) throw new AppError(409, "TRANSITION_INVALID");
      return addBillable(c, p, {
        partnerId: a.partner_id, source: { type: "contract_credit", id: a.id, key: b.operationId }, reference: { type: "contract", id: a.contract_id, label: k.number }, name: `${a.name}: Guthaben`, serviceFrom: today, serviceTo: today,
        ...(time ? { quantity: b.amount, unit: "Std", unitCode: "HUR", unitPrice: b.unitPrice! } : { quantity: "1", unit: "pauschal", unitPrice: b.amount }), taxClass: b.taxClass ?? "standard",
      });
    });
    return reply.code(created.created ? 201 : 200).send({ billableId: created.id });
  });
}
