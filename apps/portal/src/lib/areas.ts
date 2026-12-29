import { Building, Calendar, ChartColumn, Chat, CheckmarkOutline, DeliveryTruck, Devices, Document, Gears, Help, Home, Identification, Pen, Receipt, RequestQuote, Roadmap, ShoppingCart, TaskApproved, Tools, UserMultiple, type CarbonIconType } from "@carbon/icons-react";

/**
 * Die Bereiche des Portals in der Reihenfolge der Navigation. Ein neuer Bereich braucht hier einen Eintrag,
 * eine Route in routes.ts, eine Seite in App.tsx, den Text "por.nav.<key>" und den Titel "por.title.<route>".
 */
export interface Area {
  key: string; icon: CarbonIconType; path: string;
  /** nötiges Recht; der Server prüft es unabhängig davon */
  permission?: string;
  /** oder nötige Rolle, wo kein eigenes Recht besteht */
  role?: string;
  /** Routen, bei denen dieser Bereich als aktiv gilt */
  routes: string[];
}

export const AREAS: Area[] = [
  { key: "home", icon: Home, path: "", routes: ["home"] },
  { key: "tickets", icon: Chat, path: "tickets", permission: "ticket.read", routes: ["tickets", "ticket", "ticketNew"] },
  { key: "catalog", icon: ShoppingCart, path: "catalog", permission: "catalog.read", routes: ["catalog", "service"] },
  { key: "knowledge", icon: Help, path: "knowledge", permission: "knowledge.read", routes: ["knowledge", "article"] },
  { key: "visits", icon: Calendar, path: "visits", permission: "order.read", routes: ["visits", "visit"] },
  { key: "repairs", icon: Tools, path: "repairs", permission: "repair.read", routes: ["repairs", "repair"] },
  { key: "report", icon: ChartColumn, path: "report", permission: "ticket.read", routes: ["report"] },
  { key: "projects", icon: Roadmap, path: "projects", permission: "project.read", routes: ["projects", "project"] },
  { key: "invoices", icon: Receipt, path: "invoices", permission: "invoice.read", routes: ["invoices", "invoice"] },
  { key: "quotes", icon: RequestQuote, path: "quotes", permission: "sales.read", routes: ["quotes", "quote"] },
  { key: "contracts", icon: Identification, path: "contracts", permission: "contract.read", routes: ["contracts", "contract"] },
  { key: "deliveries", icon: DeliveryTruck, path: "deliveries", permission: "order.read", routes: ["deliveries"] },
  { key: "documents", icon: Document, path: "documents", permission: "document.read", routes: ["documents"] },
  { key: "devices", icon: Devices, path: "devices", permission: "ci.read", routes: ["devices", "device"] },
  { key: "status", icon: Gears, path: "status", permission: "partner.read", routes: ["status"] },
  { key: "company", icon: Building, path: "company", permission: "partner.read", routes: ["company"] },
  { key: "users", icon: UserMultiple, path: "users", role: "customer_admin", routes: ["users"] },
];

/** Was auf den Kunden wartet: Symbol und Ziel je Art. Gegenstück zu WAITING in apps/api/src/modules/portal.ts; Text "por.waiting.<kind>". */
export const WAITING: Record<string, { icon: CarbonIconType; path: string }> = {
  answer: { icon: Chat, path: "tickets" }, approval: { icon: TaskApproved, path: "tickets" }, ticket_approval: { icon: TaskApproved, path: "tickets" }, confirm: { icon: CheckmarkOutline, path: "tickets" },
  appointment: { icon: Calendar, path: "visits" }, report: { icon: Pen, path: "visits" }, repair: { icon: Tools, path: "repairs" }, quote: { icon: RequestQuote, path: "quotes" }, cost_estimate: { icon: RequestQuote, path: "quotes" },
};
