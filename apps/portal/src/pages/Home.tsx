import { Button, ProgressBar } from "@carbon/react";
import { Add, CheckmarkFilled, Email, Help, Phone, ShoppingCart, WarningAltFilled } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Actions, Card, Facts, List, Meta, Muted, Page, Showall, Status } from "../components/base";
import { SearchBox } from "../components/form";
import { WAITING } from "../lib/areas";
import { amount, appointment, dateTime, day, money, payState, relative, repairStatus, span, ticketStatus } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may, session } from "../lib/session";
import { usePage } from "../lib/usePage";

interface Home {
  waiting: { kind: string; id: string; title: string; number: string | null; startsAt: string | null; until: string | null }[];
  openTickets: number; tickets?: { id: string; title: string; number: string; status: string; waitReason: string | null; updatedAt: string }[];
  repairs?: { count: number; value: { id: string; number: string; device: string; status: string; progress: number; promisedOn: string | null; waiting: boolean }[] };
  appointments?: { id: string; title: string; startsAt: string; endsAt: string; customerState: string; site: string | null }[];
  invoices?: { count: number; total: string; overdue: string; value: { invoiceId: string | null; number: string; state: string; dueOn: string; open: string }[] };
  provider: { name: string; phone: string; email: string };
  accounts?: { contractId: string; contract: string; name: string; unit: string; free: string; frame: string | null }[];
  expiring?: { id: string; name: string; number: string; warrantyUntil: string }[];
  /** Stand der Dienste; fehlt er, entfällt nur die Zeile */
  overall?: string;
}
const load = async () => {
  const [home, status] = await Promise.all([request<Home>("GET", "/api/v1/portal/home"), request<{ overall: string; components: unknown[]; events: unknown[] }>("GET", "/api/v1/portal/status").catch(() => undefined)]);
  return { ...home, overall: status && status.components.length + status.events.length > 0 ? status.overall : undefined };
};
/** Freier Rest im Verhältnis zum vereinbarten Rahmen; nur für die Länge des Balkens */
const rest = (free: string, frame: string | null) => (frame && Number(free) <= Number(frame) ? Math.max(0, (Number(free) / Number(frame)) * 100) : undefined);

export function HomePage() {
  const page = usePage(load);
  return <Page page={page}>{(m) => {
    const n = m.waiting.length;
    return <>
      <div className="nx-hero">
        <h1>{t("por.hello", [session().displayName])}</h1>
        <p>{t(n === 0 ? "por.leadNone" : n === 1 ? "por.leadOne" : "por.leadMany", [n])}</p>
        <Actions>
          {may("ticket.create") && <Button renderIcon={Add} onClick={() => { go("tickets/new"); }}>{t("por.reportProblem")}</Button>}
          {may("catalog.order") && <Button kind="tertiary" renderIcon={ShoppingCart} onClick={() => { go("catalog"); }}>{t("por.orderService")}</Button>}
          {may("knowledge.read") && <Button kind="tertiary" renderIcon={Help} onClick={() => { go("knowledge"); }}>{t("por.searchHelp")}</Button>}
        </Actions>
        <SearchBox value="" label={t("por.search.label")} onSearch={(q) => { if (q) go("search", { q }); }}/>
      </div>
      {m.overall && <a href="#/status" className={`nx-overall nx-overall-line nx-tone-${m.overall === "operational" ? "success" : m.overall === "maintenance" ? "info" : m.overall === "major" ? "error" : "warning"}`}>{m.overall === "operational" ? <CheckmarkFilled size={20}/> : <WarningAltFilled size={20}/>}<span>{t(`por.status.overall.${m.overall}`)}</span></a>}
      {n > 0 && <Card attention><List title={t("por.waitingTitle")} items={m.waiting} icon={(w) => WAITING[w.kind]?.icon} to={(w) => WAITING[w.kind] && `#/${WAITING[w.kind]!.path}/${w.id}`}>
        {(w) => <><strong>{lookup("por.waiting.", w.kind)}</strong><span>{w.title}</span><Muted>{w.startsAt ? dateTime(w.startsAt) : w.until ? `${w.number} · ${t("por.validUntil", [day(w.until)])}` : w.number}</Muted></>}
      </List></Card>}
      <div className="nx-grid">
        {m.tickets && <Card><List title={`${t("por.openTickets")} (${m.openTickets})`} action={<Showall to="#/tickets" of={t("por.openTickets")}/>} items={m.tickets} empty={t("por.noOpenTickets")} to={(x) => `#/tickets/${x.id}`}>
          {(x) => <><strong>{x.title}</strong><Meta><Status {...ticketStatus(x.status, x.waitReason)}/><Muted>{x.number}</Muted><Muted>{relative(x.updatedAt)}</Muted></Meta></>}
        </List></Card>}
        {m.repairs && m.repairs.count > 0 && <Card><List title={`${t("por.repairsOpen")} (${m.repairs.count})`} action={<Showall to="#/repairs" of={t("por.repairsOpen")}/>} items={m.repairs.value} to={(x) => `#/repairs/${x.id}`}>
          {(x) => <><strong>{x.device}</strong><Meta><Status {...repairStatus(x.status)}/>{x.waiting && x.status !== "waiting_approval" && <Status text={t("por.repair.waiting")} tone="warning"/>}<Muted>{x.number}</Muted>{x.promisedOn && x.status !== "ready" && <Muted>{`${t("por.repair.promised")} ${day(x.promisedOn)}`}</Muted>}</Meta>
            <ProgressBar label={`${x.device}: ${repairStatus(x.status).text}`} hideLabel size="small" value={x.progress}/></>}
        </List></Card>}
        {m.appointments && <Card><List title={t("por.nextVisits")} action={<Showall to="#/visits" of={t("por.nextVisits")}/>} items={m.appointments} empty={t("por.noVisits")} to={(x) => `#/visits/${x.id}`}>
          {(x) => <><strong>{span(x.startsAt, x.endsAt)}</strong><span>{x.title}</span><Meta><Status {...appointment("planned", x.customerState, x.endsAt)}/>{x.site && <Muted>{x.site}</Muted>}</Meta></>}
        </List></Card>}
        {m.invoices && <Card><List title={t("por.openInvoices")} action={<Showall to="#/invoices" of={t("por.openInvoices")}/>} items={m.invoices.value} empty={t("por.noOpenInvoices")} to={(x) => (x.invoiceId ? `#/invoices/${x.invoiceId}` : undefined)}>
          {(x) => <span className="nx-split"><span><strong>{x.number}</strong><Meta><Status {...payState(x.state)}/>{x.state !== "credit" && <Muted>{`${t("por.dueOn")} ${day(x.dueOn)}`}</Muted>}</Meta></span><strong className="nx-amount">{money(x.open)}</strong></span>}
        </List>
        {m.invoices.count > 0 && <Facts row items={[[t("por.openTotal"), <strong key="t">{money(m.invoices.total)}</strong>, "home--openTotal"], [t("por.overdueTotal"), m.invoices.overdue !== "0.00" && <strong key="o">{money(m.invoices.overdue)}</strong>]]}/>}</Card>}
        {m.accounts && m.accounts.length > 0 && <Card><List title={t("por.home.accounts")} action={<Showall to="#/contracts" of={t("por.home.accounts")}/>} items={m.accounts} to={(x) => `#/contracts/${x.contractId}`}>
          {(x) => <><span className="nx-split"><strong>{x.name}</strong><strong>{t("por.home.free", [amount(x.free, x.unit)])}</strong></span>
            {rest(x.free, x.frame) !== undefined && <ProgressBar label={`${x.name}: ${t("por.home.free", [amount(x.free, x.unit)])}`} hideLabel size="small" value={rest(x.free, x.frame)}/>}<Muted>{x.frame && rest(x.free, x.frame) !== undefined ? t("por.home.frame", [x.contract, amount(x.frame, x.unit)]) : x.contract}</Muted></>}
        </List></Card>}
        {m.expiring && m.expiring.length > 0 && <Card><List title={t("por.home.expiring")} items={m.expiring} to={(x) => `#/devices/${x.id}`}>{(x) => <><strong>{x.name}</strong><Muted>{t("por.home.until", [day(x.warrantyUntil), x.number])}</Muted></>}</List></Card>}
        <Card title={t("por.home.contact")}><strong>{m.provider.name}</strong>
          {m.provider.phone && <a className="cds--link nx-contact" href={`tel:${m.provider.phone.replace(/[^+\d]/g, "")}`}><Phone/>{m.provider.phone}</a>}
          {m.provider.email && <a className="cds--link nx-contact" href={`mailto:${m.provider.email}`}><Email/>{m.provider.email}</a>}
        </Card>
      </div>
    </>;
  }}</Page>;
}
