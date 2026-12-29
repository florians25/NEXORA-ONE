import { Button, InlineLoading } from "@carbon/react";
import { CalendarAdd, CheckmarkFilled, ChevronDown, ChevronLeft, ChevronRight, Tools, WarningAltFilled } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useEffect, useId, useState, type ReactNode } from "react";
import { messageOf } from "../lib/feedback";
import { dateTime, dayTime, lasting, month, span, type Tone } from "../lib/format";
import { t } from "../lib/i18n";
import { Trend, Uptime, type Slot, type UptimeData } from "./Uptime";
import { Card, Meta, Muted, Note, Prose, Status } from "./base";
import { Show } from "./form";

export interface StatusService { id: string; name: string; description: string; group: string | null; state: string; uptime: UptimeData | null }
export interface Notice {
  id: string; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; components: { id: string; name: string }[]; updates: { state: string; body: string; at: string }[];
  review: { cause: string; measures: string } | null;
}
export interface Overview { overall: string; components: StatusService[]; events: Notice[] }
interface Detail { uptime: UptimeData | null; response: { day: Slot[]; week: Slot[] } | null; outages: { startedAt: string; endedAt: string | null }[]; events: Notice[] }
interface History { months: { month: string; incidents: number; maintenance: number }[]; month: string | null; events: Notice[] }

const TONES: Record<string, Tone> = {
  operational: "success", maintenance: "info", degraded: "warning", partial: "warning", major: "error", investigating: "error", identified: "warning", monitoring: "info", resolved: "success", scheduled: "info", in_progress: "warning", completed: "success",
};
const State = ({ value }: { value: string }) => <Status text={t(`por.status.service.${value}`)} tone={TONES[value] ?? "none"}/>;
const minutes = (from: string, to: string | null) => (Date.parse(to ?? new Date().toISOString()) - Date.parse(from)) / 60_000;
const berlinDay = (value: string | number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(value));
const period = (from: string, to: string | null) => (to ? span(from, to) : dayTime(from));

/** Überschrift, die ihren Inhalt auf- und zuklappt. Ohne `onToggle` ist sie fest offen; `lead` steht immer da. */
function Fold({ title, side, lead, open, onToggle, children, level: Level = "h3" }: { title: string; side?: ReactNode; lead?: ReactNode; open: boolean; onToggle?: (() => void) | undefined; children: ReactNode; level?: "h3" | "h4" }) {
  const id = useId();
  return <div className="nx-fold">
    <div className="nx-fold-head"><Level>{onToggle ? <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}><ChevronDown className={open ? "nx-fold-open" : undefined}/><span>{title}</span></button> : title}</Level>{side}</div>
    {lead}
    {open && <div id={id} className="nx-fold-body">{children}</div>}
  </div>;
}

const Updates = ({ items }: { items: Notice["updates"] }) => <ol className="nx-updates">{items.map((u, i) => <li key={i}><Meta><strong>{t(`por.status.service.${u.state}`)}</strong><Muted>{dateTime(u.at)}</Muted></Meta><Prose>{u.body}</Prose></li>)}</ol>;
const Review = ({ value }: { value: Notice["review"] }) => (value ? <div className="nx-hint"><strong>{t("por.status.review")}</strong><div><Muted>{t("por.status.cause")}</Muted><Prose>{value.cause}</Prose></div>{value.measures && <div><Muted>{t("por.status.measures")}</Muted><Prose>{value.measures}</Prose></div>}</div> : null);
const about = (e: Notice) => [period(e.startsAt, e.endsAt), e.endsAt && lasting(minutes(e.startsAt, e.endsAt)), e.components.map((k) => k.name).join(", ")].filter(Boolean).join(" · ");

/** Laufende Meldung mit vollständigem Verlauf */
const Running = ({ notice: e }: { notice: Notice }) => <Card attention>
  <h3>{e.title}</h3>
  <Meta><State value={e.state}/>{e.kind === "incident" && <State value={e.severity}/>}<Muted>{about(e)}</Muted></Meta>
  <Updates items={e.updates}/>
</Card>;
/** Abgeschlossene Meldung: eine Zeile, der Verlauf auf Wunsch */
const Past = ({ notice: e }: { notice: Notice }) => <li>
  <span className="nx-split"><span><strong>{e.title}</strong><Muted>{about(e)}</Muted></span><State value={e.state}/></span>
  <Review value={e.review}/>
  <details><summary>{t("por.status.course")}<span className="cds--visually-hidden">: {e.title}</span></summary><Updates items={e.updates}/></details>
</li>;

/** Ein Dienst: Verfügbarkeit in der Liste, Antwortzeiten, Ausfälle und Meldungen nach einem Klick */
function Service({ service: k, base, stamp }: { service: StatusService; base: string; stamp: unknown }) {
  const [open, setOpen] = useState(false), [data, setData] = useState<Detail>(), [failed, setFailed] = useState(""), [range, setRange] = useState("day");
  // `stamp` wechselt mit jeder Aktualisierung der Seite
  useEffect(() => {
    if (!open) return;
    let current = true;
    request<Detail>("GET", `${base}/components/${k.id}`).then((d) => { if (current) { setData(d); setFailed(""); } }, (e: unknown) => { if (current) setFailed(messageOf(e)); });
    return () => { current = false; };
  }, [open, base, k.id, stamp]);
  return <li>
    <Fold level="h4" title={k.name} side={<State value={k.state}/>} open={open} onToggle={() => { setOpen(!open); }} lead={(k.description || k.uptime) && <>{k.description && <Muted>{k.description}</Muted>}{k.uptime && <Uptime data={k.uptime} name={k.name}/>}</>}>
      {data ? <div className="nx-stack">
        {data.response && <section className="nx-stack"><div className="nx-card-head"><h5>{t("por.status.response")}</h5><Show value={range} onValue={setRange} options={[{ id: "day", name: t("por.uptime.day") }, { id: "week", name: t("por.uptime.week") }]}/></div><Trend slots={data.response[range === "week" ? "week" : "day"]} name={k.name}/></section>}
        {data.uptime && <section className="nx-stack-small"><h5>{t("por.status.outages")}</h5>{data.outages.length ? <ul className="nx-plain">{data.outages.map((o) => <li key={o.startedAt}>{o.endedAt ? period(o.startedAt, o.endedAt) : t("por.status.since", [dayTime(o.startedAt)])}<Muted> · {lasting(minutes(o.startedAt, o.endedAt))}</Muted></li>)}</ul> : <Muted>{t("por.status.noOutages")}</Muted>}</section>}
        <section className="nx-stack-small"><h5>{t("por.status.notices")}</h5>{data.events.length ? <ul className="nx-plain nx-lines">{data.events.map((e) => <Past key={e.id} notice={e}/>)}</ul> : <Muted>{t("por.status.noNotices")}</Muted>}</section>
      </div> : failed ? <Note tone="error">{failed}</Note> : <InlineLoading description={t("por.loading")}/>}
    </Fold>
  </li>;
}

const CLOSED = "nx-status-closed";
const readClosed = (): string[] => { try { const v: unknown = JSON.parse(localStorage.getItem(CLOSED) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
/** Dienste nach Gruppen. Eine Gruppe mit Störung bleibt offen, auch wenn sie zugeklappt wurde. */
function Services({ data, base }: { data: Overview; base: string }) {
  const [closed, setClosed] = useState(readClosed);
  const groups: { name: string | null; items: StatusService[] }[] = [];
  for (const k of data.components) { const last = groups.at(-1); if (last?.name === k.group) last.items.push(k); else groups.push({ name: k.group, items: [k] }); }
  const toggle = (name: string) => { const next = closed.includes(name) ? closed.filter((x) => x !== name) : [...closed, name]; setClosed(next); try { localStorage.setItem(CLOSED, JSON.stringify(next)); } catch { /* ohne Speicher gilt es bis zum Neuladen */ } };
  const list = (items: StatusService[]) => <ul className="nx-plain nx-lines">{items.map((k) => <Service key={k.id} service={k} base={base} stamp={data}/>)}</ul>;
  return <section className="nx-stack"><h2>{t("por.status.services")}</h2>
    {groups.map((g) => {
      const name = g.name ?? t("por.status.more"), bad = g.items.filter((k) => k.state !== "operational").length, count = t(g.items.length === 1 ? "por.status.oneService" : "por.status.countServices", [g.items.length]);
      return <Card key={name}>{groups.length === 1 && !g.name ? list(g.items)
        : <Fold title={name} side={<Muted>{bad ? t("por.status.affected", [bad, g.items.length]) : count}</Muted>} open={bad > 0 || !closed.includes(name)} onToggle={bad ? undefined : () => { toggle(name); }}>{list(g.items)}</Fold>}</Card>;
    })}
  </section>;
}

const shift = (value: string, by: number) => { const [y = 0, m = 1] = value.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };
const weekday = (style: "short" | "long", date: Date) => new Intl.DateTimeFormat(document.documentElement.lang || "de", { weekday: style, timeZone: "UTC" }).format(date);
/** Geplante Wartungen als Monatsblatt und Liste, jede einzeln für den eigenen Kalender */
function Maintenance({ items, base }: { items: Notice[]; base: string }) {
  const days = items.map((e) => ({ title: e.title, from: berlinDay(e.startsAt), to: berlinDay(Date.parse(e.endsAt ?? e.startsAt) - (e.endsAt ? 1 : 0)) }));
  const today = berlinDay(new Date().toISOString()), first = today.slice(0, 7), last = days.map((d) => d.to.slice(0, 7)).sort().at(-1) ?? first;
  const [shown, setShown] = useState(() => days.map((d) => d.from.slice(0, 7)).sort().find((m) => m >= first) ?? first);
  const start = new Date(`${shown}-01T00:00:00Z`), offset = (start.getUTCDay() + 6) % 7, length = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, i) => (i < offset || i >= offset + length ? null : `${shown}-${String(i - offset + 1).padStart(2, "0")}`));
  const names = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)));
  return <section className="nx-stack"><h2>{t("por.status.upcoming")}</h2><Card><div className="nx-plan">
    <div>
      <div className="nx-month-head"><Button hasIconOnly kind="ghost" size="md" renderIcon={ChevronLeft} iconDescription={t("por.status.previousMonth")} disabled={shown <= first} onClick={() => { setShown(shift(shown, -1)); }}/><strong aria-live="polite">{month(shown)}</strong><Button hasIconOnly kind="ghost" size="md" renderIcon={ChevronRight} iconDescription={t("por.status.nextMonth")} disabled={shown >= last} onClick={() => { setShown(shift(shown, 1)); }}/></div>
      <table className="nx-month"><caption className="cds--visually-hidden">{t("por.status.upcoming")}, {month(shown)}</caption>
        <thead><tr>{names.map((n) => <th key={n.getTime()} scope="col"><abbr title={weekday("long", n)}>{weekday("short", n)}</abbr></th>)}</tr></thead>
        <tbody>{Array.from({ length: cells.length / 7 }, (_, w) => <tr key={w}>{cells.slice(w * 7, w * 7 + 7).map((d, i) => {
          const planned = d ? days.filter((x) => x.from <= d && x.to >= d).map((x) => x.title).join(", ") : "";
          return <td key={i} aria-current={d === today ? "date" : undefined} className={planned ? "nx-month-planned" : undefined} title={planned || undefined}>{d && Number(d.slice(8))}{planned && <span className="cds--visually-hidden">: {planned}</span>}</td>;
        })}</tr>)}</tbody></table>
    </div>
    <ul className="nx-plain nx-lines">{items.map((e) => <li key={e.id}>
      <span className="nx-split"><span><strong>{e.title}</strong><Muted>{about(e)}</Muted></span><State value={e.state}/></span>
      {e.updates[0] && <Prose>{e.updates[0].body}</Prose>}
      <a className="cds--link nx-icon-link" href={`${base}/events/${e.id}/calendar`} download><CalendarAdd/>{t("por.status.toCalendar")}<span className="cds--visually-hidden">: {e.title}</span></a>
    </li>)}</ul>
  </div></Card></section>;
}

/** Vergangene Störungen und Wartungen nach Monaten; der jüngste Monat ist offen, ältere laden beim Aufklappen */
function Archive({ base, stamp }: { base: string; stamp: string }) {
  const [months, setMonths] = useState<History["months"]>([]), [loaded, setLoaded] = useState<Record<string, Notice[]>>({}), [open, setOpen] = useState<string[]>([]), [failed, setFailed] = useState("");
  const take = (h: History) => { setMonths(h.months); setFailed(""); if (h.month) setLoaded((l) => ({ ...l, [h.month!]: h.events })); };
  // Neu laden, sobald sich an den abgeschlossenen Meldungen etwas ändert
  useEffect(() => { let current = true; request<History>("GET", `${base}/history`).then((h) => { if (!current) return; take(h); setOpen((o) => (o.length || !h.month ? o : [h.month])); }, (e: unknown) => { if (current) setFailed(messageOf(e)); }); return () => { current = false; }; }, [base, stamp]);
  const toggle = (m: string) => {
    if (open.includes(m)) { setOpen(open.filter((x) => x !== m)); return; }
    setOpen([...open, m]);
    if (!loaded[m]) request<History>("GET", `${base}/history?month=${m}`).then(take, (e: unknown) => { setFailed(messageOf(e)); });
  };
  if (!months.length && !failed) return null;
  return <section className="nx-stack"><h2>{t("por.status.archive")}</h2>{failed && <Note tone="warning">{failed}</Note>}
    {months.length > 0 && <Card>{months.map((m) => <Fold key={m.month} title={month(m.month)} open={open.includes(m.month)} onToggle={() => { toggle(m.month); }}
      side={<Muted>{[m.incidents && t(m.incidents === 1 ? "por.status.oneIncident" : "por.status.countIncidents", [m.incidents]), m.maintenance && t(m.maintenance === 1 ? "por.status.oneMaintenance" : "por.status.countMaintenance", [m.maintenance])].filter(Boolean).join(", ")}</Muted>}>
      {loaded[m.month] ? <ul className="nx-plain nx-lines">{loaded[m.month]!.map((e) => <Past key={e.id} notice={e}/>)}</ul> : <InlineLoading description={t("por.loading")}/>}
    </Fold>)}</Card>}
  </section>;
}

/** Ganze Statusseite, für Kunden mit Zugang und öffentlich gleich; `base` ist die Adresse der Schnittstelle, unter der beide dieselben Aufrufe anbieten. */
export function StatusOverview({ data: m, base }: { data: Overview; base: string }) {
  const Icon = m.overall === "operational" ? CheckmarkFilled : m.overall === "maintenance" ? Tools : WarningAltFilled;
  const current = m.events.filter((e) => !e.final && e.state !== "scheduled"), planned = m.events.filter((e) => e.state === "scheduled").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return <>
    <div className={`nx-overall nx-tone-${TONES[m.overall] ?? "none"}`}><Icon size={32}/><h2 id="status--overall">{t(`por.status.overall.${m.overall}`)}</h2></div>
    {current.length > 0 && <section className="nx-stack"><h2>{t("por.status.current")}</h2>{current.map((e) => <Running key={e.id} notice={e}/>)}</section>}
    {m.components.length > 0 && <Services data={m} base={base}/>}
    {planned.length > 0 && <Maintenance key={planned.map((e) => e.id).join()} items={planned} base={base}/>}
    <Archive base={base} stamp={m.events.filter((e) => e.final).map((e) => `${e.id}${e.review ? "+" : ""}`).join()}/>
  </>;
}
