/** Berechtigungskatalog. Neue Rechte hier ergänzen und in docs/05-rollenmatrix.md dokumentieren. */
export const PERMISSIONS = [
  "partner.read",
  "partner.write",
  "partner.walkin", // bei der Annahme Laufkundschaft anlegen, ohne Stammdaten zu pflegen
  "partner.internal", // interne Notizen, Steuernummern und Zahlungsbedingungen sehen
  "partner.merge", // Dubletten prüfen und Geschäftspartner zusammenführen; zeigt Umfang und Belegnummern aller Bereiche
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
  "order.read", // Serviceaufträge und eigene Termine sehen
  "order.write", // Aufträge anlegen, bearbeiten, Status ändern, Leistungsnachweis erstellen
  "order.internal", // interne Notizen, Checklisten, Kosten und Zuständigkeit sehen
  "order.confirm", // als Kunde Termine und Leistungsnachweise bestätigen
  "schedule.write", // Termine planen, Arbeitszeiten, Abwesenheiten und Qualifikationen pflegen
  "time.track", // eigene Zeiten erfassen
  "time.read", // Zeiten aller Personen sehen
  "time.approve", // Zeiten freigeben oder zurückweisen
  "worktime.own", // eigene Arbeitszeit stempeln, nachtragen und den Monat bestätigen
  "worktime.manage", // Arbeitszeit aller Personen sehen, korrigieren und Monate abschließen
  "product.read", // Artikel und Verkaufspreise sehen; Einkaufspreise verlangen sales.internal oder purchase.read
  "product.write",
  "sales.read", // Angebote und Kundenaufträge sehen; Kunden nur eigene, versendete
  "sales.internal", // Kosten, Margen, Leads und Verkaufschancen sehen
  "sales.write",
  "sales.accept", // als Kunde Angebote annehmen oder ablehnen
  "purchase.read", // Bestellungen und Eingangsrechnungen sehen
  "purchase.write",
  "purchase.approve", // Bestellungen, Abweichungen und Eingangsrechnungen freigeben
  "stock.read",
  "stock.write", // Bestand bewegen
  "contract.read", // Verträge und Kontingente sehen; Kunden nur eigene
  "contract.internal", // Kosten und Margen von Verträgen sehen
  "contract.write",
  "billing.run", // Abrechnungsläufe starten und freigeben
  "invoice.read", // Ausgangsrechnungen sehen; Kunden nur eigene, festgeschriebene
  "invoice.internal", // Entwürfe, Fakturavorrat und interne Vermerke sehen
  "invoice.write",
  "invoice.issue", // Rechnungen festschreiben und stornieren
  "finance.read", // offene Posten, Zahlungen, Mahnungen, Auswertungen sehen
  "finance.write",
  "receipt.submit", // Belege einreichen und die eigenen sehen
  "cash.sell", // an der Kasse verkaufen, kassieren, stornieren und den Kassentag abschließen
  "cash.manage", // Kassen und TSE einrichten, in Betrieb nehmen und für die Kassen-Nachschau ausgeben
  "problem.read",
  "problem.write",
  "change.read",
  "change.write",
  "change.approve", // Changes genehmigen
  "workflow.read", // Abläufe, Ausführungen und Protokolle sehen
  "workflow.write", // Abläufe und Genehmigungsketten pflegen und veröffentlichen
  "ai.use", // KI-Hilfe am Ticket verwenden, sofern der Mandant sie eingeschaltet hat
  "repair.read", // Reparaturen sehen; Kunden nur eigene mit fester Spaltenliste
  "repair.write", // annehmen, bearbeiten, Teile buchen, Wartungsprotokolle erstellen
  "repair.release", // Qualitätsprüfung freigeben
  "repair.accept", // als Kunde Voranschläge und Datenlöschung entscheiden
  "document.read", // Dokumentenablage sehen; Kunden nur eigene, freigegebene
  "document.write", // Dokumente ablegen, beschreiben, freigeben
  "document.admin", // Aufbewahrungsregeln, Sperren und Löschläufe
  "document.audit", // Prüfläufe, Prüfexporte und Verfahrensdokumentation
  "privacy.manage", // Datenschutzzentrale: Betroffenenanfragen, Vorfälle, Verzeichnis
  "security.manage", // Anmelderegeln, eigene Rollen, fremde Sitzungen, Firmenanmeldung und Funktionsschalter
  "project.read", // Projekte sehen; Kunden nur eigene, freigegebene Angaben
  "project.write", // Projekte planen, steuern und Raten abrechnen
  "project.internal", // Budget, Kosten, interne Sätze und Erlöse sehen
  "project.accept", // als Kunde Meilensteine und Projekte abnehmen
  "controlling.read", // Kennzahlen, Margen, Cashflow-Vorschau und Berichte sehen
  "controlling.write", // Planwerte, Annahmen und wiederkehrende Kosten pflegen
  "controlling.rates", // interne Kostensätze und einzeln bewertete Zeiten sehen
  "controlling.people", // Auswertungen je Person sehen; Mitbestimmung und Datenschutz beachten
  "system.read", // Systemzustand sehen und Störungsmeldungen erhalten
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
const orderRead = ["order.read", "order.internal"] as const;
const orderWork = [...orderRead, "order.write", "time.track"] as const;

/** Standardrollen, die jeder neue Mandant erhält. */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: "owner", external: false, permissions: PERMISSIONS },
  { key: "service_desk", external: false, permissions: ["receipt.submit", "cash.sell", "worktime.own", "partner.walkin", ...partnerWrite, ...ticketWork, ...ciWork, ...knowledgeLead, ...orderWork, "schedule.write", "product.read", "sales.read", "stock.read", "stock.write", "contract.read", "problem.read", "problem.write", "change.read", "change.write", "workflow.read", "ai.use", "project.read", "repair.read", "repair.write", "repair.release", "document.read", "document.write"] },
  { key: "technician", external: false, permissions: ["receipt.submit", "worktime.own", "partner.walkin", "partner.read", "tenant.read", ...ticketWork, ...ciWork, ...knowledgeWork, ...orderWork, "product.read", "stock.read", "stock.write", "contract.read", "problem.read", "problem.write", "change.read", "change.write", "ai.use", "project.read", "repair.read", "repair.write", "repair.release", "document.read", "document.write"] },
  { key: "dispatcher", external: false, permissions: ["receipt.submit", "worktime.own", "partner.walkin", ...partnerRead, ...ticketWork, ...ciWork, ...knowledgeWork, ...orderWork, "schedule.write", "time.read", "time.approve", "product.read", "sales.read", "stock.read", "stock.write", "contract.read", "problem.read", "change.read", "change.write", "ai.use", "project.read", "project.write", "repair.read", "repair.write", "repair.release", "document.read", "document.write"] },
  { key: "sales", external: false, permissions: ["receipt.submit", "cash.sell", "worktime.own", ...partnerWrite, ...ticketReport, ...ciRead, ...selfService, ...orderRead, "product.read", "product.write", "sales.read", "sales.internal", "sales.write", "stock.read", "contract.read", "contract.internal", "contract.write", "invoice.read", "invoice.internal", "project.read", "project.write", "project.internal", "repair.read", "document.read", "document.write"] },
  { key: "purchasing", external: false, permissions: ["receipt.submit", "worktime.own", ...partnerWrite, ...ticketRead, ...ciRead, ...catalogRead, ...orderRead, "product.read", "product.write", "sales.read", "purchase.read", "purchase.write", "stock.read", "stock.write", "contract.read", "project.read", "repair.read", "document.read", "document.write"] },
  { key: "accounting", external: false, permissions: ["receipt.submit", "cash.sell", "cash.manage", "worktime.own", ...partnerWrite, ...ticketRead, ...ciRead, ...catalogRead, ...orderRead, "time.read", "product.read", "sales.read", "sales.internal", "purchase.read", "purchase.write", "purchase.approve", "stock.read", "contract.read", "contract.internal", "billing.run", "invoice.read", "invoice.internal", "invoice.write", "invoice.issue", "finance.read", "finance.write", "project.read", "project.internal", "controlling.read", "controlling.write", "controlling.rates", "repair.read", "document.read", "document.write", "document.admin", "document.audit"] },
  { key: "auditor", external: false, permissions: [...partnerRead, ...ticketRead, ...ciRead, "audit.read", ...catalogRead, ...orderRead, "time.read", "product.read", "sales.read", "sales.internal", "purchase.read", "stock.read", "contract.read", "contract.internal", "invoice.read", "invoice.internal", "finance.read", "problem.read", "change.read", "workflow.read", "project.read", "project.internal", "controlling.read", "repair.read", "document.read", "document.audit"] },
  { key: "customer_admin", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ticket.approve", "ci.read", "knowledge.read", "catalog.read", "catalog.order", "order.read", "order.confirm", "sales.read", "sales.accept", "contract.read", "invoice.read", "project.read", "project.accept", "repair.read", "repair.accept", "document.read"] },
  { key: "customer_contact", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ci.read", "knowledge.read", "catalog.read", "catalog.order", "order.read", "project.read", "repair.read"] },
  { key: "customer_orderer", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ci.read", "knowledge.read", "catalog.read", "catalog.order", "order.read", "repair.read"] },
  { key: "customer_approver", external: true, permissions: ["partner.read", "ticket.read", "ticket.create", "ticket.approve", "ci.read", "knowledge.read", "catalog.read", "catalog.order", "order.read", "order.confirm", "sales.read", "sales.accept", "contract.read", "project.read", "project.accept", "repair.read", "repair.accept"] },
  { key: "customer_billing", external: true, permissions: ["partner.read", "knowledge.read", "sales.read", "contract.read", "invoice.read", "document.read"] },
];

/** Was ein Kundenzugang höchstens darf: die Vereinigung der Kundenrollen. Eigene Kundenrollen bleiben in diesem Rahmen. */
export const EXTERNAL_PERMISSIONS: readonly Permission[] = PERMISSIONS.filter((p) => ROLE_TEMPLATES.some((r) => r.external && r.permissions.includes(p)));
