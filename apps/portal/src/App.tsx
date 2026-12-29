import type { ComponentType } from "react";
import { Frame } from "./components/Frame";
import { Card } from "./components/base";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { t } from "./lib/i18n";
import { useRoute } from "./lib/routes";
import type { PageProps } from "./lib/usePage";
import { AccountPage } from "./pages/Account";
import { CatalogPage, ServicePage } from "./pages/Catalog";
import { CompanyPage } from "./pages/Company";
import { ContractPage, ContractsPage } from "./pages/Contracts";
import { DevicePage, DevicesPage } from "./pages/Devices";
import { HomePage } from "./pages/Home";
import { InvoicePage, InvoicesPage } from "./pages/Invoices";
import { ArticlePage, KnowledgePage } from "./pages/Knowledge";
import { NotificationsPage } from "./pages/Notifications";
import { DeliveriesPage, DocumentsPage } from "./pages/Papers";
import { ProjectPage, ProjectsPage } from "./pages/Projects";
import { QuotePage, QuotesPage } from "./pages/Quotes";
import { RepairPage, RepairsPage } from "./pages/Repairs";
import { ReportPage } from "./pages/Report";
import { SearchPage } from "./pages/Search";
import { StatusPage } from "./pages/Status";
import { TicketPage } from "./pages/Ticket";
import { TicketNewPage } from "./pages/TicketNew";
import { TicketsPage } from "./pages/Tickets";
import { UsersPage } from "./pages/Users";
import { VisitPage, VisitsPage } from "./pages/Visits";

/** Seite je Route; ein neuer Eintrag gehört auch in lib/routes.ts */
const PAGES: Record<string, ComponentType<PageProps>> = {
  home: HomePage, tickets: TicketsPage, ticket: TicketPage, ticketNew: TicketNewPage, catalog: CatalogPage, service: ServicePage, knowledge: KnowledgePage, article: ArticlePage, devices: DevicesPage, device: DevicePage, company: CompanyPage,
  repairs: RepairsPage, repair: RepairPage, projects: ProjectsPage, project: ProjectPage, visits: VisitsPage, visit: VisitPage, profile: AccountPage, users: UsersPage, notifications: NotificationsPage, quotes: QuotesPage, quote: QuotePage,
  documents: DocumentsPage, search: SearchPage, report: ReportPage, status: StatusPage, deliveries: DeliveriesPage, invoices: InvoicesPage, invoice: InvoicePage, contracts: ContractsPage, contract: ContractPage,
};
const NotFound = () => <div className="nx-page"><Card><h1>{t("por.missing")}</h1><p>{t("por.missingText")}</p><a className="cds--link" href="#/">{t("por.toHome")}</a></Card></div>;

export function App() {
  const route = useRoute(), Current = PAGES[route.name];
  return <Frame route={route}><ErrorBoundary key={`${route.name}/${route.id}`}>{Current ? <Current id={route.id} query={route.query}/> : <NotFound/>}</ErrorBoundary></Frame>;
}
