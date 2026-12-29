import { Search as Icon } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Card, Empty, Head, List, Meta, Muted, Page, Status } from "../components/base";
import { SearchBox } from "../components/form";
import { AREAS } from "../lib/areas";
import { dateTime, repairStatus, projectStatus, ticketStatus } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { usePage, type PageProps } from "../lib/usePage";

interface Hit { id: string; number: string; title: string; status: string; at: string | null }
interface Found { groups: { kind: string; more: boolean; hits: Hit[] }[] }
/** Art des Treffers → Bereich des Portals */
const PLACES: Record<string, string> = { ticket: "tickets", device: "devices", visit: "visits", repair: "repairs", quote: "quotes", invoice: "invoices", contract: "contracts", project: "projects" };
const state = (kind: string, status: string) => (!status ? undefined
  : kind === "ticket" ? ticketStatus(status === "waiting_customer" ? "waiting" : status, status === "waiting_customer" ? "customer" : null)
  : kind === "repair" ? repairStatus(status) : kind === "project" ? projectStatus(status) : undefined);

/** Suche über alles, was der Kunde lesen darf, nach Bereichen geordnet */
export function SearchPage({ query }: PageProps) {
  const q = (query.q ?? "").trim();
  const page = usePage(() => (q.length < 2 ? Promise.resolve<Found>({ groups: [] }) : request<Found>("GET", `/api/v1/portal/search?${new URLSearchParams({ q }).toString()}`)), { key: q });
  return <Page page={page}>{(m) => <>
    <Head title={t("por.title.search")}/>
    <SearchBox value={q} label={t("por.search.label")} onSearch={(v) => { go("search", { q: v }, true); }}/>
    <div role="status" className="cds--visually-hidden">{q.length > 1 ? t("por.search.count", [m.groups.reduce((n, g) => n + g.hits.length, 0)]) : ""}</div>
    {m.groups.map((g) => { const area = PLACES[g.kind]!; return <Card key={g.kind}>
      <List title={t(`por.nav.${area}`)} items={g.hits} icon={() => AREAS.find((a) => a.key === area)?.icon} to={(x) => `#/${area}/${x.id}`}>
        {(x) => { const s = state(g.kind, x.status); return <><strong>{x.title || x.number}</strong><Meta>{s && <Status {...s}/>}<Muted>{x.number}</Muted>{x.at && g.kind !== "device" && <Muted>{dateTime(x.at)}</Muted>}</Meta></>; }}
      </List>
      {g.more && <Muted>{t("por.search.more")}</Muted>}
    </Card>; })}
    {!m.groups.length && <Empty icon={Icon} title={t(q.length > 1 ? "por.search.none" : "por.search.start")} text={t(q.length > 1 ? "por.search.noneText" : "por.search.startText")}/>}
  </>}</Page>;
}
