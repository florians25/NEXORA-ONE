import type { Client } from "../../db.ts";

// Frühere Abfragen beim Bundeszentralamt für Steuern bleiben als Nachweis lesbar. Neue stellt die Anwendung nicht mehr; geprüft wird außerhalb und das Ergebnis am Partner eingetragen.
const LIST = `SELECT id, vat_id AS "vatId", name, street, postal_code AS "postalCode", city, result, status_code AS "statusCode", request_id AS "requestId", answered_at AS "answeredAt", name_match AS "nameMatch", street_match AS "streetMatch",
  postal_code_match AS "postalCodeMatch", city_match AS "cityMatch", valid_from AS "validFrom", valid_to AS "validTo", created_by_name AS "createdBy", created_at AS "createdAt" FROM vat_check`;
export const vatChecks = async (c: Client, partnerId: string) => (await c.query(`${LIST} WHERE partner_id = $1 ORDER BY created_at DESC, id LIMIT 20`, [partnerId])).rows;
