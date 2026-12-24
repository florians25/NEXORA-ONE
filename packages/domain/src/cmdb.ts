import type { Issue } from "./validation.ts";

export const CI_TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"] as const;
export const CI_STATUSES = ["planned", "active", "in_repair", "retired"] as const;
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
  return issues;
}
