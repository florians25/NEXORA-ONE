import { Button } from "@carbon/react";
import { CheckmarkFilled, Notification, Tools, WarningAltFilled } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { Uptime, type UptimeData } from "../components/Uptime";
import { Card, Facts, Head, List, Meta, Muted, Page, Prose, Status } from "../components/base";
import { Check, Dialog } from "../components/form";
import { announce } from "../lib/feedback";
import { dateTime, type Tone } from "../lib/format";
import { t } from "../lib/i18n";
import { useForm } from "../lib/useForm";
import { usePage } from "../lib/usePage";

const S = "/api/v1/portal/status";
interface Service { id: string; name: string; description: string; state: string; subscribed: boolean; uptime: UptimeData | null }
interface Notice { id: string; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; components: { name: string }[]; updates: { state: string; body: string; at: string }[] }
interface Data { overall: string; byMail: boolean; subscribedAll: boolean; components: Service[]; events: Notice[] }
const TONES: Record<string, Tone> = {
  operational: "success", maintenance: "info", degraded: "warning", partial: "warning", major: "error", investigating: "error", identified: "warning", monitoring: "info", resolved: "success", scheduled: "info", in_progress: "warning", completed: "success",
};
const State = ({ value }: { value: string }) => <Status text={t(`por.status.service.${value}`)} tone={TONES[value] ?? "none"}/>;

export type Overview = Pick<Data, "overall"> & { components: Omit<Service, "id" | "subscribed">[]; events: (Omit<Notice, "id" | "components"> & { components: { name: string }[] })[] };
/** Gesamtstand, Dienste und Meldungen; auch für die öffentliche Statusseite */
export function StatusOverview({ data: m }: { data: Overview }) {
  const Icon = m.overall === "operational" ? CheckmarkFilled : m.overall === "maintenance" ? Tools : WarningAltFilled;
  // Leere Abschnitte entfallen; ob etwas vorliegt, sagt die Zeile ganz oben
  const groups = ([["current", (e) => !e.final && e.state !== "scheduled"], ["upcoming", (e) => e.state === "scheduled"], ["past", (e) => e.final]] as [string, (e: Overview["events"][number]) => boolean][]).map(([key, filter]) => ({ key, events: m.events.filter(filter) })).filter((g) => g.events.length);
  return <>
    <div className={`nx-overall nx-tone-${TONES[m.overall] ?? "none"}`}><Icon size={32}/><h2 id="status--overall">{t(`por.status.overall.${m.overall}`)}</h2></div>
    {m.components.length > 0 && <Card><List title={t("por.status.services")} items={m.components.map((k, i) => ({ ...k, id: String(i) }))}>{(k) => <span className="nx-service"><span className="nx-split"><span><strong>{k.name}</strong>{k.description && <Muted>{k.description}</Muted>}</span><State value={k.state}/></span>{k.uptime && <Uptime data={k.uptime} name={k.name}/>}</span>}</List></Card>}
    {groups.map((g) => <section key={g.key} className="nx-stack"><h2>{t(`por.status.${g.key}`)}</h2>{g.events.map((e) => <Card key={`${e.startsAt} ${e.title}`} attention={g.key === "current"}>
      <h3>{e.title}</h3>
      <Meta><State value={e.state}/>{e.kind === "incident" && !e.final && <State value={e.severity}/>}<Muted>{[e.startsAt, e.endsAt].filter(Boolean).map((x) => dateTime(x)).join(" – ")}</Muted></Meta>
      <Facts items={[[t("por.status.services"), e.components.map((k) => k.name).join(", ")]]}/>
      {e.updates.map((u, i) => <div key={i}><Meta><strong>{t(`por.status.service.${u.state}`)}</strong><Muted>{dateTime(u.at)}</Muted></Meta><Prose>{u.body}</Prose></div>)}
    </Card>)}</section>)}
  </>;
}

/** Statusseite: Dienste, laufende Störungen und Wartungen, die den Kunden betreffen, und seine Benachrichtigungen dazu. */
export function StatusPage() {
  const page = usePage(() => request<Data>("GET", S));
  const [editing, setEditing] = useState(false), { patch } = page;
  // Jede Minute nachsehen; ist die Verbindung kurz weg, bleibt der letzte Stand stehen
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) request<Data>("GET", S).then(patch, () => undefined); }, 60_000); return () => { window.clearInterval(timer); }; }, [patch]);
  return <Page page={page}>{(m) => <>
    <Head title={t("por.title.status")}><Button kind="tertiary" renderIcon={Notification} onClick={() => { setEditing(true); }}>{t(m.subscribedAll || m.components.some((k) => k.subscribed) ? "por.status.subscribed" : "por.status.subscribe")}</Button></Head>
    <StatusOverview data={m}/>
    {editing && <Subscription data={m} onClose={() => { setEditing(false); }} reload={page.reload}/>}
  </>}</Page>;
}

function Subscription({ data, onClose, reload }: { data: Data; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ all: data.subscribedAll, componentIds: data.components.filter((k) => k.subscribed).map((k) => k.id), byMail: data.byMail }), { all, componentIds, byMail } = form.values;
  const submit = async () => {
    if (!(await form.submit(() => request("PUT", `${S}/subscription`, { all, componentIds: all ? [] : componentIds, byMail })))) return;
    onClose();
    announce(t("por.status.saved"));
    await reload();
  };
  return <Dialog title={t("por.status.subscribe")} action={t("save")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.status.subscribeLead")}</p>
    <Check label={t("por.status.all")} checked={all} onValue={(on) => { form.set("all", on); }}/>
    {data.components.map((k) => <Check key={k.id} label={k.name} checked={componentIds.includes(k.id)} disabled={all} onValue={(on) => { form.set("componentIds", on ? [...componentIds, k.id] : componentIds.filter((x) => x !== k.id)); }}/>)}
    {(all || componentIds.length > 0) && <Check label={t("por.status.byMail")} checked={byMail} onValue={(on) => { form.set("byMail", on); }}/>}
  </Dialog>;
}
