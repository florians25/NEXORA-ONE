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

// Strukturprüfung der USt-IdNr. Eine Gültigkeitsbestätigung liefert ausschließlich BZSt/VIES.
const VAT_PATTERNS: Record<string, RegExp> = {
  AT: /^ATU\d{8}$/, BE: /^BE[01]\d{9}$/, BG: /^BG\d{9,10}$/, CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/, DE: /^DE[1-9]\d{8}$/, DK: /^DK\d{8}$/, EE: /^EE\d{9}$/,
  EL: /^EL\d{9}$/, ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^FI\d{8}$/, FR: /^FR[A-Z0-9]{2}\d{9}$/,
  HR: /^HR\d{11}$/, HU: /^HU\d{8}$/, IE: /^IE(\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^IT\d{11}$/, LT: /^LT(\d{9}|\d{12})$/, LU: /^LU\d{8}$/, LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/, NL: /^NL[A-Z0-9+*]{12}$/, PL: /^PL\d{10}$/, PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/, SE: /^SE\d{12}$/, SI: /^SI\d{8}$/, SK: /^SK\d{10}$/, XI: /^XI(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
};

export function normalizeVatId(value: string): string {
  return value.replace(/[\s.\-/]/g, "").toUpperCase();
}

/** Prüfziffer nach ISO 7064 MOD 11,10. */
function germanCheckDigit(digits: string): boolean {
  let product = 10;
  for (const ch of digits.slice(0, 8)) {
    const sum = (Number(ch) + product) % 10 || 10;
    product = (sum * 2) % 11;
  }
  return (11 - product) % 10 === Number(digits[8]);
}

export function isPlausibleVatId(vatId: string): boolean {
  const pattern = VAT_PATTERNS[vatId.slice(0, 2)];
  if (!pattern?.test(vatId)) return false;
  return !vatId.startsWith("DE") || germanCheckDigit(vatId.slice(2));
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
  if (text(p, "VatID") && !isPlausibleVatId(text(p, "VatID"))) issues.push({ field: "VatID", code: "INVALID_VAT_ID" });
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
