/** Berechtigungskatalog. Neue Rechte hier ergänzen und in docs/05-rollenmatrix.md dokumentieren. */
export const PERMISSIONS = [
  "partner.read",
  "partner.write",
  "partner.internal", // interne Notizen, Steuernummern und Zahlungsbedingungen sehen
  "tenant.read",
  "tenant.write",
  "user.manage",
  "audit.read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface RoleTemplate {
  key: string;
  external: boolean;
  permissions: readonly Permission[];
}

const partnerRead = ["partner.read", "partner.internal", "tenant.read"] as const;
const partnerWrite = [...partnerRead, "partner.write"] as const;

/** Standardrollen, die jeder neue Mandant erhält. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: "owner", external: false, permissions: PERMISSIONS },
  { key: "service_desk", external: false, permissions: partnerWrite },
  { key: "technician", external: false, permissions: ["partner.read", "tenant.read"] },
  { key: "dispatcher", external: false, permissions: partnerRead },
  { key: "sales", external: false, permissions: partnerWrite },
  { key: "purchasing", external: false, permissions: partnerWrite },
  { key: "accounting", external: false, permissions: partnerWrite },
  { key: "auditor", external: false, permissions: [...partnerRead, "audit.read"] },
  { key: "customer_admin", external: true, permissions: ["partner.read"] },
  { key: "customer_contact", external: true, permissions: ["partner.read"] },
];
