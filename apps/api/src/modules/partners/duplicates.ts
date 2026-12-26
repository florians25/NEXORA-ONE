import type { Client } from "../../db.ts";

/** Gewicht je Merkmal. Ein Paar erscheint ab 30 Punkten; genannt werden immer die Merkmale, nie nur die Zahl. */
const WEIGHT = { vat: 60, email: 40, name: 35, phone: 30, similar: 30, website: 20 } as const;
type Reason = keyof typeof WEIGHT;
/** Größere Gruppen sind Sammeladressen, keine Dubletten */
const MAX_GROUP = 20;
/** Ähnliche Namen werden nur am selben Ort verglichen; sehr volle Postleitzahlen bleiben aus Zeitgründen außen vor */
const MAX_AREA = 500;
const LIMIT = 200;

const FORMS = "\\m(gmbh|mbh|ag|kg|kgaa|ohg|gbr|ug|haftungsbeschränkt|se|eg|ek|ev|e\\s*\\.?\\s*k|e\\s*\\.?\\s*v|co|inc|ltd|firma|fa)\\M\\.?";
const PAIRS = `
  WITH p AS MATERIALIZED (
    SELECT b.id, b.vat_id, lower(b.email) AS email, regexp_replace(regexp_replace(lower(b.name), '${FORMS}', ' ', 'g'), '[^[:alnum:]]+', '', 'g') AS name,
           regexp_replace(regexp_replace(b.phone, '[^0-9]', '', 'g'), '^(0049|49|0)', '') AS phone,
           regexp_replace(lower(b.website), '^(https?://)?(www\\.)?|/.*$', '', 'g') AS website,
           (SELECT s.postal_code FROM site s WHERE s.partner_id = b.id AND s.postal_code <> '' ORDER BY s.is_primary DESC, s.id LIMIT 1) AS area
    FROM business_partner b WHERE b.merged_into_id IS NULL AND b.status <> 'archived'
  ), k AS (
    SELECT 'vat' AS reason, vat_id AS value, id FROM p WHERE vat_id <> ''
    UNION ALL SELECT 'email', email, id FROM p WHERE email <> ''
    UNION ALL SELECT 'name', name, id FROM p WHERE length(name) > 2
    UNION ALL SELECT 'phone', phone, id FROM p WHERE length(phone) > 5
    UNION ALL SELECT 'website', website, id FROM p WHERE website <> ''
  ), g AS (SELECT reason, value, array_agg(id) AS ids FROM k GROUP BY 1, 2 HAVING count(*) BETWEEN 2 AND ${MAX_GROUP})
  , hit AS (
    SELECT g.reason, a.id AS first_id, b.id AS second_id, 1::real AS share FROM g, unnest(g.ids) a (id), unnest(g.ids) b (id) WHERE a.id < b.id
    UNION ALL
    SELECT 'similar', a.id, b.id, similarity(a.name, b.name) FROM p a JOIN p b ON b.area = a.area AND a.id < b.id
    WHERE a.area IN (SELECT area FROM p GROUP BY area HAVING count(*) BETWEEN 2 AND ${MAX_AREA}) AND a.name <> b.name AND similarity(a.name, b.name) >= 0.5
  ), pair AS (
    SELECT first_id, second_id, array_agg(reason ORDER BY reason) AS reasons, max(share) FILTER (WHERE reason = 'similar') AS share,
           sum(CASE reason ${Object.entries(WEIGHT).map(([k, w]) => `WHEN '${k}' THEN ${w}`).join(" ")} END)::int AS score
    FROM hit GROUP BY 1, 2
  )
  SELECT x.*, d.id AS "distinctId", d.reason AS note, d.created_by_name AS "checkedBy", count(*) OVER ()::int AS total
  FROM pair x LEFT JOIN partner_distinct d ON d.first_id = x.first_id AND d.second_id = x.second_id
  WHERE x.score >= 30 AND (d.id IS NOT NULL) = $1 ORDER BY x.score DESC, x.first_id, x.second_id LIMIT ${LIMIT}`;

export async function duplicatePairs(c: Client, dismissed: boolean) {
  const { rows } = await c.query(PAIRS, [dismissed]);
  const partners = new Map((await c.query(
    `SELECT b.id, b.number, b.name, b.status, b.email, b.phone, b.website, coalesce(b.vat_id, '') AS "vatId", b.created_at AS "createdAt", s.postal_code AS "postalCode", s.city,
            (SELECT count(*)::int FROM task t WHERE t.partner_id = b.id) AS tickets, (SELECT count(*)::int FROM configuration_item i WHERE i.partner_id = b.id) AS devices,
            EXISTS (SELECT 1 FROM sales_document d WHERE d.partner_id = b.id) OR EXISTS (SELECT 1 FROM invoice d WHERE d.partner_id = b.id) OR EXISTS (SELECT 1 FROM contract d WHERE d.partner_id = b.id AND d.status <> 'draft')
              OR EXISTS (SELECT 1 FROM purchase_order d WHERE d.supplier_id = b.id) OR EXISTS (SELECT 1 FROM purchase_agreement d WHERE d.supplier_id = b.id AND d.status <> 'draft') OR EXISTS (SELECT 1 FROM supplier_invoice d WHERE d.supplier_id = b.id) AS documents
     FROM business_partner b LEFT JOIN site s ON s.partner_id = b.id AND s.is_primary WHERE b.id = ANY($1::uuid[])`, [rows.flatMap((r) => [r.first_id, r.second_id])])).rows.map((r) => [r.id as string, r]));
  return {
    total: rows[0]?.total ?? 0,
    value: rows.map((r) => {
      const first = partners.get(r.first_id)!, second = partners.get(r.second_id)!;
      const value = (reason: Reason) => (reason === "vat" ? first.vatId : reason === "similar" ? `${Math.round(r.share * 100)} %` : reason === "email" ? first.email : reason === "phone" ? first.phone : reason === "website" ? first.website : "");
      return { first, second, score: r.score, reasons: (r.reasons as Reason[]).map((code) => ({ code, value: value(code) })).sort((a, b) => WEIGHT[b.code] - WEIGHT[a.code]), distinctId: r.distinctId, note: r.note ?? "", checkedBy: r.checkedBy ?? "" };
    }),
  };
}
