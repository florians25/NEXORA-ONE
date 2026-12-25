import { Button } from "@carbon/react";
import { Add } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Card, Head, List, Meta, Muted, Page, Status } from "../components/base";
import { SearchBox, Show } from "../components/form";
import { run } from "../lib/feedback";
import { relative, ticketStatus } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may } from "../lib/session";
import { usePage, type PageProps } from "../lib/usePage";

const PAGE = 25;
const DONE = ["resolved", "closed", "rejected", "cancelled"];
const FILTER: Record<string, string> = { open: DONE.map((s) => `Status ne '${s}'`).join(" and "), done: DONE.map((s) => `Status eq '${s}'`).join(" or ") };
interface Row { ID: string; Number: string; Title: string; Status: string; WaitReason: string | null; UpdatedAt: string }

async function fetchPage(show: string, q: string, skip: number) {
  const query = new URLSearchParams({
    $select: "ID,Number,Title,Status,WaitReason,UpdatedAt", $orderby: "UpdatedAt desc", $top: String(PAGE), $skip: String(skip), $count: "true",
    ...(FILTER[show] ? { $filter: FILTER[show] } : {}), ...(q ? { $search: q } : {}),
  });
  const list = await request<{ value: Row[]; "@odata.count": number }>("GET", `/odata/v4/Tickets?${query.toString()}`);
  return { value: list.value, more: skip + list.value.length < list["@odata.count"] };
}

export function TicketsPage({ query }: PageProps) {
  const show = ["done", "all"].includes(query.show ?? "") ? query.show! : "open", q = query.q ?? "";
  const page = usePage(() => fetchPage(show, q, 0), { key: `${show} ${q}` });
  const filter = (values: { show?: string; q?: string }) => { const f = { show, q, ...values }; go("tickets", { show: f.show === "open" ? "" : f.show, q: f.q }, true); };
  return <Page page={page}>{(m) => <>
    <Head title={t("por.title.tickets")}>{may("ticket.create") && <Button renderIcon={Add} onClick={() => { go("tickets/new"); }}>{t("por.reportProblem")}</Button>}</Head>
    <div className="nx-filter">
      <SearchBox value={q} label={t("por.searchTickets")} onSearch={(v) => { filter({ q: v }); }}/>
      <Show value={show} onValue={(v) => { filter({ show: v }); }} options={[{ id: "open", name: t("por.show.open") }, { id: "done", name: t("por.show.done") }, { id: "all", name: t("por.show.all") }]}/>
    </div>
    <Card>
      <List label={t("por.title.tickets")} items={m.value} empty={t("por.noTickets")} to={(x) => `#/tickets/${x.ID}`}>
        {(x) => <><strong>{x.Title}</strong><Meta><Status {...ticketStatus(x.Status, x.WaitReason)}/><Muted>{x.Number}</Muted><Muted>{relative(x.UpdatedAt)}</Muted></Meta></>}
      </List>
      {m.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await fetchPage(show, q, m.value.length); page.patch({ value: [...m.value, ...next.value], more: next.more }); })}>{t("por.loadMore")}</Button>}
    </Card>
  </>}</Page>;
}
