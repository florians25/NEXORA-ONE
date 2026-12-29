export interface Issue {
  /** Feldname im API-Vertrag */
  field: string;
  /** Schlüssel im Meldungskatalog */
  code: string;
}

/** Bundesländer nach ISO 3166-2 – maßgeblich für Feiertagskalender. */
export const FEDERAL_STATES = [
  "DE-BW", "DE-BY", "DE-BE", "DE-BB", "DE-HB", "DE-HH", "DE-HE", "DE-MV",
  "DE-NI", "DE-NW", "DE-RP", "DE-SL", "DE-SN", "DE-ST", "DE-SH", "DE-TH",
] as const;

export function normalizeVatId(value: string): string {
  return value.replace(/[\s.\-/]/g, "").toUpperCase();
}

export function isEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@<>"]+@[^\s@<>".]+(\.[^\s@<>".]+)+$/.test(value);
}

export function isCountryCode(value: string): boolean {
  if (!/^[A-Z]{2}$/.test(value)) return false;
  // Intl liefert für unbekannte Codes den Code selbst zurück
  return new Intl.DisplayNames(["en"], { type: "region" }).of(value) !== value;
}

export function isWebUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

type Data = Record<string, unknown>;
const text = (data: Data, key: string) => (typeof data[key] === "string" ? (data[key] as string).trim() : "");

export function validatePartner(p: Data): Issue[] {
  const issues: Issue[] = [];
  if (!["company", "person"].includes(text(p, "Kind"))) issues.push({ field: "Kind", code: "INVALID_VALUE" });
  if (!["active", "blocked", "archived"].includes(text(p, "Status"))) issues.push({ field: "Status", code: "INVALID_VALUE" });
  if (p.Kind === "person") {
    if (!text(p, "LastName")) issues.push({ field: "LastName", code: "REQUIRED" });
  } else if (!text(p, "Name")) issues.push({ field: "Name", code: "REQUIRED" });
  if (!p.IsCustomer && !p.IsSupplier && !p.IsProspect) issues.push({ field: "IsCustomer", code: "ROLE_REQUIRED" });
  if (text(p, "Email") && !isEmail(text(p, "Email"))) issues.push({ field: "Email", code: "INVALID_EMAIL" });
  if (text(p, "Website") && !isWebUrl(text(p, "Website"))) issues.push({ field: "Website", code: "INVALID_URL" });
  return issues;
}

export function validateAddress(a: Data): Issue[] {
  const issues: Issue[] = [];
  const country = text(a, "Country");
  if (!isCountryCode(country)) issues.push({ field: "Country", code: "INVALID_COUNTRY" });
  if (country === "DE" && text(a, "PostalCode") && !/^\d{5}$/.test(text(a, "PostalCode")))
    issues.push({ field: "PostalCode", code: "INVALID_POSTAL_CODE" });
  const state = text(a, "FederalState");
  if (state && (country !== "DE" || !(FEDERAL_STATES as readonly string[]).includes(state)))
    issues.push({ field: "FederalState", code: "INVALID_VALUE" });
  return issues;
}

export function validateSite(s: Data): Issue[] {
  return [...(text(s, "Name") ? [] : [{ field: "Name", code: "REQUIRED" }]), ...validateAddress(s)];
}

export function validateContact(c: Data): Issue[] {
  const issues: Issue[] = [];
  if (!text(c, "LastName")) issues.push({ field: "LastName", code: "REQUIRED" });
  if (text(c, "Email") && !isEmail(text(c, "Email"))) issues.push({ field: "Email", code: "INVALID_EMAIL" });
  return issues;
}

/** NIST-orientiert: Länge statt Zeichenklassen, keine trivialen Bezüge zum Konto. */
export function validatePassword(password: string, email: string): Issue[] {
  if (password.length < 12) return [{ field: "password", code: "PASSWORD_TOO_SHORT" }];
  if (password.length > 256) return [{ field: "password", code: "PASSWORD_TOO_LONG" }];
  const lower = password.toLowerCase();
  const local = email.split("@")[0]!.toLowerCase();
  if ((local.length > 3 && lower.includes(local)) || new Set(lower).size < 5 || /^(passwor[dt]|qwert|123456)/.test(lower))
    return [{ field: "password", code: "PASSWORD_WEAK" }];
  return [];
}
