import type { Issue } from "./validation.ts";

export const CI_TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"] as const;
export const CI_STATUSES = ["planned", "stock", "active", "in_repair", "lost", "retired", "disposed"] as const;
/** Zählt nicht mehr zum Bestand; dieselbe Regel führt die Datenbank als configuration_item.present. */
export const CI_GONE: readonly string[] = ["lost", "retired", "disposed"];
export const CI_OWNERSHIPS = ["customer", "leased", "rented", "provider"] as const;
export const DATA_CARRIERS = ["erased", "destroyed", "retained", "none"] as const;
export const CI_RELATION_KINDS = ["depends_on", "runs_on", "connected_to", "replaces"] as const;

/** Kalendertag YYYY-MM-DD, der wirklich existiert (kein 30. Februar). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^[12]\d{3}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

export function validateCi(ci: Record<string, unknown>): Issue[] {
  const issues: Issue[] = [];
  const oneOf = (field: string, allowed: readonly unknown[]) => { if (!allowed.includes(ci[field])) issues.push({ field, code: "INVALID_VALUE" }); };
  if (!ci.PartnerID) issues.push({ field: "PartnerID", code: "REQUIRED" });
  if (!String(ci.Name ?? "").trim()) issues.push({ field: "Name", code: "REQUIRED" });
  oneOf("Type", CI_TYPES);
  oneOf("Status", CI_STATUSES);
  oneOf("Criticality", [1, 2, 3]);
  oneOf("Ownership", CI_OWNERSHIPS);
  if (ci.OwnershipUntil && ci.Ownership === "customer") issues.push({ field: "OwnershipUntil", code: "INVALID_VALUE" });
  if (ci.ValueVisible && ci.Ownership === "provider") issues.push({ field: "ValueVisible", code: "CI_VALUE_OWN" });
  if (typeof ci.PurchaseValue === "string" && ci.PurchaseValue.startsWith("-")) issues.push({ field: "PurchaseValue", code: "INVALID_VALUE" });
  return issues;
}

/** Geräte, die üblicherweise Daten speichern: ihre Außerbetriebnahme verlangt eine Angabe zum Datenträger. */
const WITH_STORAGE: readonly string[] = ["workstation", "server", "network", "printer", "mobile", "other"];
export interface CiStatusChange { status: string; reason: string; dataCarrier?: string | null; dataProof?: string }
/** Pflichtangaben eines Zustandswechsels. Wer ein Gerät aus dem Bestand nimmt oder zurückholt, begründet das. */
export function ciStatusIssues(type: string, from: string, change: CiStatusChange): Issue[] {
  const issues: Issue[] = [], leaves = change.status === "retired" || change.status === "disposed";
  if (!(CI_STATUSES as readonly string[]).includes(change.status) || change.status === from) issues.push({ field: "status", code: "INVALID_VALUE" });
  if ((CI_GONE.includes(change.status) || CI_GONE.includes(from)) && !change.reason.trim()) issues.push({ field: "reason", code: "REQUIRED" });
  if (leaves && WITH_STORAGE.includes(type) && !change.dataCarrier) issues.push({ field: "dataCarrier", code: "REQUIRED" });
  if (!leaves && change.dataCarrier) issues.push({ field: "dataCarrier", code: "INVALID_VALUE" });
  const proof = change.dataCarrier === "erased" || change.dataCarrier === "destroyed" || (change.dataCarrier === "retained" && change.status === "disposed");
  if (proof && !change.dataProof?.trim()) issues.push({ field: "dataProof", code: "REQUIRED" });
  return issues;
}

// ── Technische Daten ──
const NETWORK = ["hostname", "ip", "mac"], COMPUTER = ["os", "cpu", "ram", "storage", ...NETWORK];
/** Welche technischen Daten eine Geräteart führt, in Anzeigereihenfolge. */
export const CI_SPECS: Record<(typeof CI_TYPES)[number], readonly string[]> = {
  workstation: COMPUTER, server: COMPUTER, vm: COMPUTER, network: [...NETWORK, "firmware"], printer: [...NETWORK, "firmware"], mobile: ["os", "storage", "phone", "imei"],
  cloud_service: ["url"], domain: ["registrar", "nameserver"], certificate: ["issuer"], software: ["release"], service: ["url", "hostname"], other: NETWORK,
};
function isImei(value: string): boolean {
  if (!/^\d{15}$/.test(value)) return false;
  const sum = [...value].reduce((total, digit, i) => { const n = Number(digit) * (i % 2 ? 2 : 1); return total + (n > 9 ? n - 9 : n); }, 0);
  return sum % 10 === 0;
}
const isIp = (v: string) => (/^\d+(\.\d+){3}$/.test(v) ? v.split(".").every((x) => Number(x) <= 255 && String(Number(x)) === x) : v.includes(":") && URL.canParse(`http://[${v}]/`));
const SPEC_RULES: Record<string, (v: string) => boolean> = {
  ip: isIp, mac: (v) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(v), imei: isImei, phone: (v) => /^\+?[\d /()-]{4,30}$/.test(v), hostname: (v) => /^[\p{L}\d]([\p{L}\d._-]{0,252})$/u.test(v), url: (v) => /^https?:\/\//i.test(v) && URL.canParse(v),
};
/** Prüft und vereinheitlicht technische Daten; leere Angaben entfallen. */
export function cleanSpecs(type: string, input: Record<string, unknown>): { specs: Record<string, string>; issues: Issue[] } {
  const allowed = CI_SPECS[type as (typeof CI_TYPES)[number]] ?? [], specs: Record<string, string> = {}, issues: Issue[] = [];
  for (const [key, raw] of Object.entries(input)) {
    let value = String(raw ?? "").trim();
    if (!value) continue;
    if (key === "mac") value = (/^[0-9a-f]{12}$/i.test(value.replace(/[:.\- ]/g, "")) ? value.replace(/[:.\- ]/g, "").match(/../g)!.join(":") : value).toUpperCase();
    if (key === "imei") value = value.replace(/[ -]/g, "");
    if (!allowed.includes(key) || value.length > 200 || (SPEC_RULES[key] && !SPEC_RULES[key](value))) issues.push({ field: `specs/${key}`, code: "INVALID_VALUE" });
    else specs[key] = value;
  }
  return { specs: Object.fromEntries(allowed.filter((k) => specs[k]).map((k) => [k, specs[k]!])), issues };
}

// ── Inventur beim Kunden ──
export const COUNT_RESULTS = ["open", "found", "misplaced", "missing", "new"] as const;
/** Ergebnis eines gefundenen Geräts. Ohne Angabe zum Fundort gilt das Gerät als an seinem Platz. */
export function countResult(item: { expected: boolean; gone: boolean; siteId: string | null; room: string }, place: { siteId: string | null; room: string }): "found" | "misplaced" | "new" {
  if (item.gone) return "new";
  const room = place.room.trim().toLowerCase();
  return (place.siteId && place.siteId !== item.siteId) || (room && room !== item.room.trim().toLowerCase()) ? "misplaced" : "found";
}
/** Inhalt eines gescannten Etiketts: Strichcode trägt die Nummer, der QR-Code die Adresse der Geräteseite. */
export function scannedCode(text: string): { id: string | null; code: string } {
  const code = text.trim(), id = /#\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(code)?.[1];
  return { id: id?.toLowerCase() ?? null, code };
}
