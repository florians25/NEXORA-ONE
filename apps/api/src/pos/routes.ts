import { allowlist, ANY, NAME, READ, type Rules } from "../portal/allowlist.ts";

/**
 * Was der getrennte Kassendienst an die Anwendung weiterreicht: Anmeldung, eigenes Konto und die Kasse, sonst nichts.
 * Kundenlisten, Finanzen und Einstellungen sind über diese Adresse nicht erreichbar, auch nicht mit einer gültigen Anmeldung.
 */
const RULES: Rules = [
  [["POST"], "/api/v1/auth/(login|logout|forgot|passkey|passkey/options)"], [["POST"], "/api/v1/auth/sso/(lookup|pending|complete)"], [READ, "/api/v1/auth/(methods|sso/callback)"],
  [READ, "/api/v1/me"],
  // Bestätigung vor heiklen Schritten und Pflicht zum zweiten Faktor
  [[...READ, "POST"], "/api/v1/me/confirm(/(sso|passkey))?"], [ANY, `/api/v1/me/(mfa|passkeys|totp|recovery-codes)(/${NAME}){0,2}`],
  [READ, "/api/v1/(maintenance|version)"],
  [ANY, `/api/v1/cash(/${NAME}){1,6}`],
];
export const allowed = allowlist(RULES);
