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
  "order.read", // Serviceaufträge und eigene Termine sehen
  "order.write", // Aufträge anlegen, bearbeiten, Status ändern, Leistungsnachweis erstellen
  "order.internal", // interne Notizen, Checklisten, Kosten und Zuständigkeit sehen
  "order.confirm", // als Kunde Termine und Leistungsnachweise bestätigen
  "schedule.write", // Termine planen, Arbeitszeiten, Abwesenheiten und Qualifikationen pflegen
  "time.track", // eigene Zeiten erfassen
  "time.read", // Zeiten aller Personen sehen
  "time.approve", // Zeiten freigeben oder zurückweisen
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

const orderRead = ["order.read", "order.internal"] as const;
const orderWork = [...orderRead, "order.write", "time.track"] as const;

/** Standardrollen, die jeder neue Mandant erhält. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: "owner", external: false, permissions: PERMISSIONS },
  { key: "service_desk", external: false, permissions: [...partnerWrite, ...ticketWork, ...ciWork, ...orderWork, "schedule.write"] },
  { key: "technician", external: false, permissions: ["partner.read", "tenant.read", ...ticketWork, ...ciWork, ...orderWork] },
  { key: "dispatcher", external: false, permissions: [...partnerRead, ...ticketWork, ...ciWork, ...orderWork, "schedule.write", "time.read", "time.approve"] },
  { key: "sales", external: false, permissions: [...partnerWrite, ...ticketReport, ...ciRead, ...orderRead] },
  { key: "purchasing", external: false, permissions: [...partnerWrite, ...ticketRead, ...ciRead, ...orderRead] },
  { key: "accounting", external: false, permissions: [...partnerWrite, ...ticketRead, ...ciRead, ...orderRead, "time.read"] },
  { key: "auditor", external: false, permissions: [...partnerRead, ...ticketRead, ...ciRead, ...orderRead, "time.read", "audit.read"] },
  { key: "customer_admin", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ticket.approve", "ci.read", "order.read", "order.confirm"] },
  { key: "customer_contact", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ci.read", "order.read"] },
];
