import type { Feature } from "./features.ts";

/** So lange gilt eine Bestätigung (Anmeldung oder erneute Eingabe) für heikle Aktionen. */
export const FRESH_MINUTES = 15;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface SensitiveRoute { method: Method; url: string; reason: "invoice" | "bank" | "access" | "export" | "erase" | "account"; feature?: Feature }

/**
 * Feste Liste der Aktionen, die eine frische Bestätigung verlangen. Dokumentiert in docs/module/sicherheit.md;
 * der Test in security.test.ts stellt sicher, dass jeder Eintrag eine vorhandene Route trifft.
 */
export const SENSITIVE_ROUTES: readonly SensitiveRoute[] = [
  // Rechnungsfreigabe-Tor
  { method: "POST", url: "/api/v1/finance/release", reason: "invoice" },
  { method: "POST", url: "/api/v1/finance/release/revoke", reason: "invoice" },
  // Bankdaten und Zahlungsdateien
  { method: "POST", url: "/api/v1/finance/bank-accounts", reason: "bank" },
  { method: "PATCH", url: "/api/v1/finance/bank-accounts/:id", reason: "bank" },
  { method: "POST", url: "/api/v1/finance/partners/:id/accounts", reason: "bank" },
  { method: "PATCH", url: "/api/v1/finance/partner-accounts/:id", reason: "bank" },
  { method: "POST", url: "/api/v1/finance/payment-runs/:id/export", reason: "bank" },
  { method: "GET", url: "/api/v1/finance/payment-runs/:id/file", reason: "bank" },
  // Kasse: Zugang zur TSE, Echtbetrieb und Prüfdaten
  { method: "POST", url: "/api/v1/cash/registers/:id/tse", reason: "access" },
  { method: "POST", url: "/api/v1/cash/registers/:id/live", reason: "invoice" },
  { method: "GET", url: "/api/v1/cash/registers/:id/export", reason: "export" },
  { method: "POST", url: "/api/v1/cash/registers/:id/tse-exports", reason: "export" },
  // Zugänge, Rollen, Anmelderegeln
  { method: "POST", url: "/api/v1/users", reason: "access" },
  { method: "PATCH", url: "/api/v1/users/:id", reason: "access" },
  { method: "POST", url: "/api/v1/users/:id/invite", reason: "access" },
  { method: "POST", url: "/api/v1/users/:id/mfa-reset", reason: "access" },
  { method: "POST", url: "/api/v1/roles", reason: "access" },
  { method: "PATCH", url: "/api/v1/roles/:id", reason: "access" },
  { method: "DELETE", url: "/api/v1/roles/:id", reason: "access" },
  { method: "PUT", url: "/api/v1/security/policy", reason: "access" },
  { method: "PUT", url: "/api/v1/security/features/:key", reason: "access" },
  { method: "POST", url: "/api/v1/security/sso", reason: "access" },
  { method: "PATCH", url: "/api/v1/security/sso/:id", reason: "access" },
  { method: "DELETE", url: "/api/v1/security/sso/:id", reason: "access" },
  { method: "POST", url: "/api/v1/security/sso/:id/domains", reason: "access" },
  // Neue Ziele, an die Daten das Haus verlassen
  { method: "POST", url: "/api/v1/workflow-endpoints", reason: "access" },
  { method: "PUT", url: "/api/v1/workflow-endpoints/:id", reason: "access" },
  { method: "POST", url: "/api/v1/workflow-endpoints/:id/secret", reason: "access" },
  { method: "PUT", url: "/api/v1/ai/settings", reason: "access" },
  { method: "PUT", url: "/api/v1/communication/oauth", reason: "access" },
  { method: "POST", url: "/api/v1/communication/oauth/start", reason: "access" },
  // Massenexporte
  { method: "GET", url: "/api/v1/exports/partners", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/exports/items", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/exports/inventory", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/exports/products", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/finance/exports/datev", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/finance/exports/audit", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/finance/exports/invoices", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/purchase/exports/orders", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/controlling/reports/export", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/controlling/result/export", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/controlling/allocations/export", reason: "export", feature: "bulk_export" },
  { method: "GET", url: "/api/v1/controlling/abc/export", reason: "export", feature: "bulk_export" },
  { method: "POST", url: "/api/v1/documents/exports", reason: "export" },
  { method: "GET", url: "/api/v1/documents/exports/:id/content", reason: "export" },
  { method: "POST", url: "/api/v1/privacy/requests/:id/export", reason: "export" },
  // Zusammenführen lässt sich nicht zurücknehmen und kann ändern, was Kundenzugänge sehen
  { method: "POST", url: "/api/v1/partners/merge", reason: "access" },
  // Endgültiges Löschen
  { method: "POST", url: "/api/v1/documents/deletion-runs/:id/approve", reason: "erase" },
  { method: "POST", url: "/api/v1/privacy/requests/:id/erase", reason: "erase" },
  { method: "POST", url: "/api/v1/privacy/replays/:id/run", reason: "erase" },
  { method: "PUT", url: "/api/v1/privacy/periods/:area", reason: "erase" },
  // Eigene Anmeldemittel
  { method: "POST", url: "/api/v1/me/passkeys/options", reason: "account" },
  { method: "DELETE", url: "/api/v1/me/passkeys/:id", reason: "account" },
  { method: "POST", url: "/api/v1/me/mfa/disable", reason: "account" },
  { method: "POST", url: "/api/v1/me/mfa/recovery-codes", reason: "account" },
  { method: "POST", url: "/api/v1/me/sso/:id/link", reason: "account" },
  { method: "POST", url: "/api/v1/oauth/requests/:id/approve", reason: "account" },
];

const index = new Map(SENSITIVE_ROUTES.map((r) => [`${r.method} ${r.url}`, r]));
export const sensitive = (method: string, url: string | undefined) => index.get(`${method} ${url}`);

/** Was eine Sitzung nach Ablauf der Übergangsfrist noch darf: den zweiten Faktor einrichten, bestätigen, gehen. */
const ENROLLMENT = new Set([
  "GET /api/v1/me", "GET /api/v1/me/security", "POST /api/v1/auth/logout", "POST /api/v1/auth/switch-tenant",
  "GET /api/v1/me/confirm", "POST /api/v1/me/confirm", "POST /api/v1/me/confirm/passkey", "POST /api/v1/me/confirm/sso",
  "POST /api/v1/me/mfa/setup", "POST /api/v1/me/mfa/activate", "POST /api/v1/me/passkeys/options", "POST /api/v1/me/passkeys",
]);
export const allowedWhileEnrolling = (method: string, url: string | undefined) => ENROLLMENT.has(`${method} ${url}`);
