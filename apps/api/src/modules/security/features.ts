import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";

/**
 * Funktionsschalter je Mandant. Der Katalog steht im Code, die Datenbank hält nur Abweichungen von der Vorgabe.
 * Ein neuer Schalter braucht einen Eintrag hier, die Texte sec.feature.<key> und sec.feature.<key>.hint und eine Prüfung auf dem Server:
 * `config.feature` an der Route oder requireFeature(). Die Oberfläche liest /api/v1/me → features und blendet nur aus.
 */
export const FEATURES = [
  { key: "customer_portal", enabled: true },
  { key: "mobile_app", enabled: true },
  { key: "bulk_export", enabled: true },
  { key: "passkey_login", enabled: true },
] as const satisfies readonly { key: string; enabled: boolean }[];
export type Feature = (typeof FEATURES)[number]["key"];

/** Überträgt gespeicherte Abweichungen auf den Katalog; unbekannte Schlüssel aus älteren Ständen bleiben ohne Wirkung. */
export const effectiveFeatures = (stored: Record<string, boolean> | null | undefined): Set<string> =>
  new Set(FEATURES.filter((f) => stored?.[f.key] ?? f.enabled).map((f) => f.key));

export async function tenantFeatures(c: Client, tenantId: string): Promise<Set<string>> {
  const { rows } = await c.query("SELECT key, enabled FROM tenant_feature WHERE tenant_id = $1", [tenantId]);
  return effectiveFeatures(Object.fromEntries(rows.map((r) => [r.key, r.enabled])));
}

export function requireFeature(features: ReadonlySet<string>, key: Feature) {
  if (!features.has(key)) throw new AppError(403, "FEATURE_OFF");
}
