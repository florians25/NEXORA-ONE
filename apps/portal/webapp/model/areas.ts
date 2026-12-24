/**
 * Die Bereiche des Portals in der Reihenfolge der Navigation. Erweiterungspunkt: ein neuer Bereich braucht hier einen Eintrag,
 * eine Route gleichen Namens in manifest.json, den Text "por.nav.<key>" und den Titel "por.title.<route>".
 */
export interface Area {
	key: string; icon: string; hash: string;
	/** nötiges Recht; der Server prüft es unabhängig davon */
	permission?: string;
	/** oder nötige Rolle, wo kein eigenes Recht besteht */
	role?: string;
	/** Routen, bei denen dieser Bereich als aktiv gilt */
	routes: string[];
}

export const AREAS: Area[] = [
	{ key: "home", icon: "home", hash: "#/", routes: ["home"] },
	{ key: "tickets", icon: "discussion-2", hash: "#/tickets", permission: "ticket.read", routes: ["tickets", "ticket", "ticketNew"] },
	{ key: "catalog", icon: "cart", hash: "#/catalog", permission: "catalog.read", routes: ["catalog", "service"] },
	{ key: "knowledge", icon: "sys-help", hash: "#/knowledge", permission: "knowledge.read", routes: ["knowledge", "article"] },
	{ key: "visits", icon: "appointment-2", hash: "#/visits", permission: "order.read", routes: ["visits", "visit"] },
	{ key: "projects", icon: "gantt-bars", hash: "#/projects", permission: "project.read", routes: ["projects", "project"] },
	{ key: "invoices", icon: "receipt", hash: "#/invoices", permission: "invoice.read", routes: ["invoices", "invoice"] },
	{ key: "quotes", icon: "sales-quote", hash: "#/quotes", permission: "sales.read", routes: ["quotes", "quote"] },
	{ key: "contracts", icon: "document-text", hash: "#/contracts", permission: "contract.read", routes: ["contracts", "contract"] },
	{ key: "deliveries", icon: "shipping-status", hash: "#/deliveries", permission: "order.read", routes: ["deliveries"] },
	{ key: "documents", icon: "documents", hash: "#/documents", permission: "document.read", routes: ["documents"] },
	{ key: "devices", icon: "it-host", hash: "#/devices", permission: "ci.read", routes: ["devices", "device"] },
	{ key: "status", icon: "status-in-process", hash: "#/status", permission: "partner.read", routes: ["status"] },
	{ key: "company", icon: "building", hash: "#/company", permission: "partner.read", routes: ["company"] },
	{ key: "users", icon: "group", hash: "#/users", role: "customer_admin", routes: ["users"] },
	{ key: "repairs", icon: "wrench", hash: "#/repairs", permission: "repair.read", routes: ["repairs", "repair"] }
];

/** Was auf den Kunden wartet: Symbol und Ziel je Art. Gegenstück zu WAITING in apps/api/src/modules/portal.ts; Text "por.waiting.<kind>". */
export const WAITING: Record<string, { icon: string; route: string }> = {
	answer: { icon: "discussion-2", route: "ticket" },
	approval: { icon: "approvals", route: "ticket" },
	confirm: { icon: "accept", route: "ticket" },
	appointment: { icon: "appointment-2", route: "visit" },
	report: { icon: "signature", route: "visit" },
	repair: { icon: "wrench", route: "repair" },
	quote: { icon: "sales-quote", route: "quote" }
};
