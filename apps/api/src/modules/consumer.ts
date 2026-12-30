import type { Client } from "../db.ts";
import { AppError } from "../errors.ts";

/** Verbraucher: Privatperson, sofern die Finanzangaben sie nicht als Unternehmer führen. */
export const isConsumer = async (c: Client, partnerId: string): Promise<boolean> =>
  (await c.query("SELECT NOT coalesce(f.business, b.kind = 'company') AS consumer FROM business_partner b LEFT JOIN partner_finance f ON f.partner_id = b.id WHERE b.id = $1", [partnerId])).rows[0]?.consumer ?? true;

/**
 * Verträge mit Verbrauchern im Portal verlangen die Schaltfläche nach § 312j Abs. 3 BGB, Widerrufsbelehrung und Widerrufsfunktion (§ 356a BGB).
 * Diese Abläufe gibt es hier nicht, deshalb schließen Verbraucher kostenpflichtige Verträge nicht online.
 * Ausnahme auf Weisung des Betreibers (30.12.2026): Kostenvoranschläge nehmen auch Verbraucher angemeldet im Portal an. Die Schaltfläche heißt dann
 * „Zahlungspflichtig beauftragen“; die Widerrufsbelehrung stellt der Betrieb selbst bereit. Der persönliche Link ohne Anmeldung bleibt gesperrt.
 */
export async function assertOnlineContract(c: Client, partnerId: string): Promise<void> {
  if (await isConsumer(c, partnerId)) throw new AppError(409, "CONSUMER_ONLINE");
}
