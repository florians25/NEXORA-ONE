import { Button } from "@carbon/react";
import { Notification } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { StatusOverview, type Overview, type StatusService } from "../components/StatusView";
import { Head, Page } from "../components/base";
import { Check, Dialog } from "../components/form";
import { announce } from "../lib/feedback";
import { t } from "../lib/i18n";
import { useForm } from "../lib/useForm";
import { usePage } from "../lib/usePage";

const S = "/api/v1/portal/status";
interface Data extends Overview { byMail: boolean; subscribedAll: boolean; components: (StatusService & { subscribed: boolean })[] }

/** Statusseite: Dienste, laufende Störungen und Wartungen, die den Kunden betreffen, und seine Benachrichtigungen dazu. */
export function StatusPage() {
  const page = usePage(() => request<Data>("GET", S));
  const [editing, setEditing] = useState(false), { patch } = page;
  // Jede Minute nachsehen; ist die Verbindung kurz weg, bleibt der letzte Stand stehen
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) request<Data>("GET", S).then(patch, () => undefined); }, 60_000); return () => { window.clearInterval(timer); }; }, [patch]);
  return <Page page={page}>{(m) => <>
    <Head title={t("por.title.status")}><Button kind="tertiary" renderIcon={Notification} onClick={() => { setEditing(true); }}>{t(m.subscribedAll || m.components.some((k) => k.subscribed) ? "por.status.subscribed" : "por.status.subscribe")}</Button></Head>
    <StatusOverview data={m} base={S}/>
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
