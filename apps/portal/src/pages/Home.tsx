import { Button } from "@carbon/react";
import { Add, Help, ShoppingCart } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Actions, Card, Facts, List, Meta, Muted, Page, Showall, Status } from "../components/base";
import { WAITING } from "../lib/areas";
import { appointment, dateTime, day, money, payState, relative, span, ticketStatus } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may, session } from "../lib/session";
import { usePage } from "../lib/usePage";

interface Home {
  waiting: { kind: string; id: string; title: string; number: string | null; startsAt: string | null; until: string | null }[];
  openTickets: number; tickets?: { id: string; title: string; number: string; status: string; waitReason: string | null; updatedAt: string }[];
  appointments?: { id: string; title: string; startsAt: string; endsAt: string; customerState: string; site: string | null }[];
  invoices?: { count: number; total: string; overdue: string; value: { invoiceId: string | null; number: string; state: string; dueOn: string; open: string }[] };
}

export function HomePage() {
  const page = usePage(() => request<Home>("GET", "/api/v1/portal/home"));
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
      </div>
      {n > 0 && <Card attention><List title={t("por.waitingTitle")} items={m.waiting} icon={(w) => WAITING[w.kind]?.icon} to={(w) => WAITING[w.kind] && `#/${WAITING[w.kind]!.path}/${w.id}`}>
        {(w) => <><strong>{lookup("por.waiting.", w.kind)}</strong><span>{w.title}</span><Muted>{w.startsAt ? dateTime(w.startsAt) : w.until ? `${w.number} · ${t("por.validUntil", [day(w.until)])}` : w.number}</Muted></>}
      </List></Card>}
      <div className="nx-grid">
        {m.tickets && <Card><List title={`${t("por.openTickets")} (${m.openTickets})`} action={<Showall to="#/tickets" of={t("por.openTickets")}/>} items={m.tickets} empty={t("por.noOpenTickets")} to={(x) => `#/tickets/${x.id}`}>
          {(x) => <><strong>{x.title}</strong><Meta><Status {...ticketStatus(x.status, x.waitReason)}/><Muted>{x.number}</Muted><Muted>{relative(x.updatedAt)}</Muted></Meta></>}
        </List></Card>}
        {m.appointments && <Card><List title={t("por.nextVisits")} action={<Showall to="#/visits" of={t("por.nextVisits")}/>} items={m.appointments} empty={t("por.noVisits")} to={(x) => `#/visits/${x.id}`}>
          {(x) => <><strong>{span(x.startsAt, x.endsAt)}</strong><span>{x.title}</span><Meta><Status {...appointment("planned", x.customerState, x.endsAt)}/>{x.site && <Muted>{x.site}</Muted>}</Meta></>}
        </List></Card>}
        {m.invoices && <Card><List title={t("por.openInvoices")} action={<Showall to="#/invoices" of={t("por.openInvoices")}/>} items={m.invoices.value} empty={t("por.noOpenInvoices")} to={(x) => (x.invoiceId ? `#/invoices/${x.invoiceId}` : undefined)}>
          {(x) => <span className="nx-split"><span><strong>{x.number}</strong><Meta><Status {...payState(x.state)}/>{x.state !== "credit" && <Muted>{`${t("por.dueOn")} ${day(x.dueOn)}`}</Muted>}</Meta></span><strong className="nx-amount">{money(x.open)}</strong></span>}
        </List>
        {m.invoices.count > 0 && <Facts row items={[[t("por.openTotal"), <strong key="t">{money(m.invoices.total)}</strong>, "home--openTotal"], [t("por.overdueTotal"), m.invoices.overdue !== "0.00" && <strong key="o">{money(m.invoices.overdue)}</strong>]]}/>}</Card>}
      </div>
    </>;
  }}</Page>;
}
