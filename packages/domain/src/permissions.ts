/** Berechtigungskatalog. Neue Rechte hier ergänzen und in docs/05-rollenmatrix.md dokumentieren. */
export const PERMISSIONS = [
  "partner.read",
  "partner.write",
  "partner.internal", // interne Notizen, Steuernummern und Zahlungsbedingungen sehen
  "tenant.read",
  "tenant.write",
  "user.manage",
  "audit.read",
  "ticket.read",
  "ticket.create", // melden und antworten
  "ticket.write", // bearbeiten, zuweisen, Status ändern
  "ticket.approve", // Service Requests genehmigen oder ablehnen
  "ticket.internal", // Fristen, Zuständigkeit und interne Notizen sehen
  "ci.read", // Geräte und Systeme sehen
  "ci.write", // anlegen, ändern, verknüpfen
  "ci.internal", // interne Notizen und Tresor-Verweise sehen
  "knowledge.read",
  "knowledge.write", // Artikel schreiben und zur Prüfung geben
  "knowledge.publish", // freigeben, veröffentlichen, archivieren
  "catalog.read",
  "catalog.order", // Leistungen bestellen
  "catalog.manage", // Leistungen und Formulare pflegen
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface RoleTemplate {
  key: string;
  external: boolean;
  permissions: readonly Permission[];
}

const partnerRead = ["partner.read", "partner.internal", "tenant.read"] as const;
const partnerWrite = [...partnerRead, "partner.write"] as const;

const ticketRead = ["ticket.read", "ticket.internal"] as const;
const ticketReport = [...ticketRead, "ticket.create"] as const;
const ticketWork = [...ticketReport, "ticket.write"] as const;

const ciRead = ["ci.read", "ci.internal"] as const;
const ciWork = [...ciRead, "ci.write"] as const;

const catalogRead = ["knowledge.read", "catalog.read"] as const;
const selfService = [...catalogRead, "catalog.order"] as const;
const knowledgeWork = [...selfService, "knowledge.write"] as const;
const knowledgeLead = [...knowledgeWork, "knowledge.publish", "catalog.manage"] as const;

/** Standardrollen, die jeder neue Mandant erhält. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: "owner", external: false, permissions: PERMISSIONS },
  { key: "service_desk", external: false, permissions: [...partnerWrite, ...ticketWork, ...ciWork, ...knowledgeLead] },
  { key: "technician", external: false, permissions: ["partner.read", "tenant.read", ...ticketWork, ...ciWork, ...knowledgeWork] },
  { key: "dispatcher", external: false, permissions: [...partnerRead, ...ticketWork, ...ciWork, ...knowledgeWork] },
  { key: "sales", external: false, permissions: [...partnerWrite, ...ticketReport, ...ciRead, ...selfService] },
  { key: "purchasing", external: false, permissions: [...partnerWrite, ...ticketRead, ...ciRead, ...catalogRead] },
  { key: "accounting", external: false, permissions: [...partnerWrite, ...ticketRead, ...ciRead, ...catalogRead] },
  { key: "auditor", external: false, permissions: [...partnerRead, ...ticketRead, ...ciRead, "audit.read", ...catalogRead] },
  { key: "customer_admin", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ticket.approve", "ci.read", "knowledge.read", "catalog.read", "catalog.order"] },
  { key: "customer_contact", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ci.read", "knowledge.read", "catalog.read", "catalog.order"] },
];
