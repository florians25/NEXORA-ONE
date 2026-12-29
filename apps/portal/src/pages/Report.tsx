import { request } from "nexora/ui/service/Api";
import { Card, Facts, Head, List, Muted, Page } from "../components/base";
import { Show } from "../components/form";
import { decimal, month } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { usePage, type PageProps } from "../lib/usePage";

interface Kept { met: number; total: number }
interface Month { month: string; received: number; resolved: number }
interface Data {
  from: string; to: string; visits?: number; repairs?: number; devices?: { id: string; name: string; number: string; count: number }[];
  tickets?: { received: number; resolved: number; incidents: number; requests: number; open: number; medianMinutes: number | null; rating: { average: string | null; count: number }; response: Kept; resolution: Kept; months: Month[] };
}
/** Anteil in ganzen Prozent, abgerundet: 100 % heißt wirklich immer */
const share = ({ met, total }: Kept) => (total ? t("por.report.share", [Math.floor((met / total) * 100), met, total]) : t("por.report.noData"));
function time(minutes: number) {
  return minutes < 60 ? t("por.report.minutes", [minutes]) : minutes < 2880 ? t("por.report.hours", [Math.round(minutes / 60)]) : t("por.report.days", [Math.round(minutes / 1440)]);
}
const short = (value: string) => month(value).replace(/^(\p{L}{3})\p{L}*.*$/u, "$1");

/** Zwei Säulen je Monat; dieselben Zahlen stehen darunter als Tabelle. */
function Months({ items }: { items: Month[] }) {
  const top = Math.max(1, ...items.flatMap((m) => [m.received, m.resolved]));
  return <figure className="nx-chart">
    <figcaption><span className="nx-key nx-key-in"/>{t("por.report.received")}<span className="nx-key nx-key-out"/>{t("por.report.resolved")}</figcaption>
    <div className="nx-bars" aria-hidden="true">{items.map((m) => <div key={m.month} className="nx-bar-group" title={`${month(m.month)}: ${t("por.report.pair", [m.received, m.resolved])}`}>
      <div className="nx-bar-pair"><span className="nx-bar nx-bar-in" style={{ blockSize: `${(m.received / top) * 100}%` }}/><span className="nx-bar nx-bar-out" style={{ blockSize: `${(m.resolved / top) * 100}%` }}/></div>
      <span className="nx-bar-label">{short(m.month)}</span>
    </div>)}</div>
    <details><summary>{t("por.report.asTable")}</summary>
      <table className="nx-table"><thead><tr><th scope="col">{t("por.report.month")}</th><th scope="col">{t("por.report.received")}</th><th scope="col">{t("por.report.resolved")}</th></tr></thead>
        <tbody>{[...items].reverse().map((m) => <tr key={m.month}><th scope="row">{month(m.month)}</th><td>{m.received}</td><td>{m.resolved}</td></tr>)}</tbody></table>
    </details>
  </figure>;
}

/** Was der Dienstleister für den Kunden getan hat: Anliegen, eingehaltene Zusagen, Einsätze */
export function ReportPage({ query }: PageProps) {
  const months = ["3", "6"].includes(query.months ?? "") ? query.months! : "12";
  const page = usePage(() => request<Data>("GET", `/api/v1/portal/report?months=${months}`), { key: months });
  return <Page page={page}>{(m) => <>
    <Head title={t("por.title.report")}/>
    <p className="nx-lead">{t("por.report.lead", [month(m.from), month(m.to)])}</p>
    <div className="nx-filter"><Show value={months} onValue={(v) => { go("report", { months: v === "12" ? "" : v }, true); }} options={["3", "6", "12"].map((id) => ({ id, name: t("por.report.last", [id]) }))}/></div>
    {m.tickets && <>
      <Card title={t("por.report.tickets")}>
        <div className="nx-figures"><Facts row items={[[t("por.report.received"), String(m.tickets.received), "report--received"], [t("por.report.resolved"), String(m.tickets.resolved)], [t("por.report.stillOpen"), String(m.tickets.open)], [t("por.report.median"), m.tickets.medianMinutes !== null && time(m.tickets.medianMinutes)]]}/></div>
        <Months items={m.tickets.months}/>
        <Muted>{t("por.report.kinds", [m.tickets.incidents, m.tickets.requests])}</Muted>
      </Card>
      <Card title={t("por.report.promises")}>
        <Facts row items={[[t("por.report.response"), share(m.tickets.response)], [t("por.report.resolution"), share(m.tickets.resolution)], [t("por.report.rating"), m.tickets.rating.average ? t("por.report.stars", [decimal(m.tickets.rating.average), m.tickets.rating.count]) : t("por.report.noRating")]]}/>
        <Muted>{t("por.report.promisesHint")}</Muted>
      </Card>
    </>}
    {(m.visits !== undefined || m.repairs !== undefined) && <Card title={t("por.report.work")}><div className="nx-figures"><Facts row items={[[t("por.report.visits"), m.visits === undefined ? undefined : String(m.visits)], [t("por.report.repairs"), m.repairs === undefined ? undefined : String(m.repairs)]]}/></div></Card>}
    {m.devices && m.devices.length > 0 && <Card><List title={t("por.report.devices")} items={m.devices} to={(x) => `#/devices/${x.id}`}>{(x) => <span className="nx-split"><span><strong>{x.name}</strong> <Muted>{x.number}</Muted></span><span>{t(x.count === 1 ? "por.report.oneTicket" : "por.report.manyTickets", [x.count])}</span></span>}</List></Card>}
  </>}</Page>;
}
