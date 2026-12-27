import { Button } from "@carbon/react";
import { Calendar, Checkmark, DocumentPdf, Pen } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useRef, useState } from "react";
import { Actions, Back, Card, Facts, Head, List, Meta, Muted, Page, Prose, Status } from "../components/base";
import { Dialog, LongText, TextField } from "../components/form";
import { SignatureField, type Signature } from "../components/SignaturePad";
import { announce, run } from "../lib/feedback";
import { appointment, dateTime, fromBerlin, span } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { download, openTab } from "../lib/open";
import { may, session } from "../lib/session";
import { useForm } from "../lib/useForm";
import { usePage, type PageProps } from "../lib/usePage";

const O = "/odata/v4", R = "/api/v1", DONE = ["completed", "closed", "cancelled"];
interface Slot { ID: string; StartsAt: string; EndsAt: string; Status: string; CustomerState: string; Note: string; ProposedStartsAt: string | null; ProposedEndsAt: string | null; Technicians: { Name: string }[]; "@odata.etag": string }
interface Report { ID: string; Number: string; ReportVersion: number; Sha256: string; CreatedAt: string; Confirmation: { Name: string; CreatedAt: string } | null }
interface Order { ID: string; Number: string; Title: string; Description: string; WorkSummary: string; Status: string; Site: { Name: string } | null; TicketID: string | null; Ticket: { Number: string } | null; Appointments: Slot[]; Reports: Report[] }
const early = (a: Slot, b: Slot) => Date.parse(a.StartsAt) - Date.parse(b.StartsAt);

const PAGE = 100;
async function fetchVisits(skip: number) {
  const { value, "@odata.count": count } = await request<{ value: Order[]; "@odata.count": number }>("GET", `${O}/ServiceOrders?$expand=Appointments,Reports($expand=Confirmation),Site($select=Name)&$orderby=CreatedAt desc&$count=true&$top=${PAGE}&$skip=${skip}`);
  return {
    more: skip + value.length < count,
    value: value.map((o) => {
        const planned = o.Appointments.filter((a) => a.Status === "planned").sort(early), next = planned.find((a) => Date.parse(a.EndsAt) > Date.now()), shown = next ?? planned.at(-1);
        return { ...o, finished: DONE.includes(o.Status), at: next ? Date.parse(next.StartsAt) : Infinity, when: shown ? span(shown.StartsAt, shown.EndsAt) : "", state: next ? appointment(next.Status, next.CustomerState, next.EndsAt) : { text: lookup("por.visitStatus.", o.Status), tone: "none" as const } };
    }),
  };
}

export function VisitsPage() {
  const page = usePage(() => fetchVisits(0));
  return <Page page={page}>{(m) => {
    const rows = m.value;
    const list = (title: string, items: typeof rows) => <Card><List title={title} items={items} empty={t("por.noVisits")} to={(o) => `#/visits/${o.ID}`}>{(o) => <>{o.when && <strong>{o.when}</strong>}<span>{o.Title}</span><Meta><Status {...o.state}/><Muted>{o.Number}</Muted>{o.Site && <Muted>{o.Site.Name}</Muted>}</Meta></>}</List></Card>;
    const done = rows.filter((o) => o.finished);
    return <><Head title={t("por.title.visits")}/>{list(t("por.visitsOpen"), rows.filter((o) => !o.finished).sort((a, b) => (a.at === b.at ? 0 : a.at - b.at)))}{done.length > 0 && list(t("por.visitsDone"), done)}
      {m.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await fetchVisits(rows.length); page.patch({ value: [...rows, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}</>;
  }}</Page>;
}

const answer = (slot: Slot, body: object) => request("POST", `${R}/appointments/${slot.ID}/response`, body, { "If-Match": slot["@odata.etag"] });

export function VisitPage({ id }: PageProps) {
  const page = usePage(() => request<Order>("GET", `${O}/ServiceOrders(${id})?$expand=Appointments($expand=Technicians($select=Name)),Reports($expand=Confirmation),Site($select=Name),Ticket($select=Number)`), { id, title: (o) => `${o.Number}: ${o.Title}` });
  const [slot, setSlot] = useState<Slot>(), [signing, setSigning] = useState<Report>();
  const confirm = may("order.confirm");
  const accept = async (a: Slot) => { if (await run(() => answer(a, { answer: "confirm" }))) announce(t("por.done.visit")); await page.reload(); };
  return <Page page={page} narrow>{(o) => {
    const answerable = (a: Slot) => confirm && !DONE.includes(o.Status) && a.Status === "planned" && Date.parse(a.EndsAt) > Date.now();
    const latest = Math.max(0, ...o.Reports.map((r) => r.ReportVersion)), open = (r: Report) => !r.Confirmation && r.ReportVersion === latest;
    return <>
      <Back to="#/visits">{t("por.backToVisits")}</Back>
      <div><h1>{o.Title}</h1><Meta><Status text={lookup("por.visitStatus.", o.Status)} tone="info"/><Muted>{o.Number}</Muted></Meta></div>
      <Prose>{o.Description}</Prose>
      <Facts row items={[[t("por.new.site"), o.Site?.Name], [t("por.ticket"), o.Ticket && <a key="t" className="cds--link" href={`#/tickets/${o.TicketID}`}>{o.Ticket.Number}</a>]]}/>
      <Card><List title={t("por.appointments")} items={[...o.Appointments].sort(early)} empty={t("por.noAppointments")}>{(a) => <>
        <strong>{span(a.StartsAt, a.EndsAt)}</strong><Meta><Status {...appointment(a.Status, a.CustomerState, a.EndsAt)}/></Meta>
        {a.Technicians.length > 0 && <span>{`${t("por.comes")} ${a.Technicians.map((x) => x.Name).join(", ")}`}</span>}<Prose>{a.Note}</Prose>
        {a.CustomerState === "proposed" && <span>{`${t("por.yourProposal")} ${span(a.ProposedStartsAt, a.ProposedEndsAt)}`}</span>}
        <Actions>
          {answerable(a) && a.CustomerState !== "confirmed" && <Button size="md" renderIcon={Checkmark} onClick={() => void accept(a)}>{t("por.do.confirmVisit")}</Button>}
          {answerable(a) && <Button size="md" kind="tertiary" onClick={() => { setSlot(a); }}>{t("por.do.propose")}</Button>}
          {a.Status === "planned" && <Button size="md" kind="ghost" renderIcon={Calendar} onClick={() => { download(`${R}/appointments/${a.ID}/calendar`); }}>{t("por.do.calendar")}</Button>}
        </Actions></>}</List></Card>
      {o.WorkSummary && <Card title={t("por.workDone")}><Prose>{o.WorkSummary}</Prose></Card>}
      {o.Reports.length > 0 && <Card><List title={t("por.reports")} items={[...o.Reports].sort((a, b) => b.ReportVersion - a.ReportVersion)}>{(r) => <>
        <strong>{r.Number}</strong><Muted>{dateTime(r.CreatedAt)}</Muted>
        <Meta><Status text={r.Confirmation ? t("por.report.confirmed", [r.Confirmation.Name, dateTime(r.Confirmation.CreatedAt)]) : t(open(r) ? "por.report.open" : "por.report.replaced")} tone={r.Confirmation ? "success" : open(r) ? "warning" : "none"}/></Meta>
        <Actions><Button size="md" kind="tertiary" renderIcon={DocumentPdf} onClick={() => { openTab(`${R}/service-reports/${r.ID}/pdf`); }}>{t("por.do.viewReport")}</Button>
          {confirm && open(r) && <Button size="md" renderIcon={Pen} onClick={() => { setSigning(r); }}>{t("por.do.confirmReport")}</Button>}</Actions></>}</List></Card>}
      {slot && <Proposal slot={slot} onClose={() => { setSlot(undefined); }} reload={page.reload}/>}
      {signing && <Sign report={signing} onClose={() => { setSigning(undefined); }} reload={page.reload}/>}
    </>;
  }}</Page>;
}

function Proposal({ slot, onClose, reload }: { slot: Slot; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ startsAt: "", note: "" });
  const submit = async () => {
    if (form.missing(["startsAt"])) return;
    // Gleiche Dauer wie geplant: der Kunde kennt nur den Beginn, nicht den Aufwand
    const from = fromBerlin(form.values.startsAt), length = Date.parse(slot.EndsAt) - Date.parse(slot.StartsAt);
    if (!(await form.submit(() => answer(slot, { answer: "propose", startsAt: from.toISOString(), endsAt: new Date(from.getTime() + length).toISOString(), note: form.values.note })))) return;
    onClose();
    announce(t("por.done.propose"));
    await reload();
  };
  return <Dialog title={t("por.do.propose")} action={t("por.sendProposal")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.proposalLead")}</p>
    <TextField {...form.bind("startsAt")} type="datetime-local" label={t("por.proposalStart")} required/>
    <LongText {...form.bind("note")} label={t("por.note")} rows={3} maxLength={2000}/>
  </Dialog>;
}

function Sign({ report, onClose, reload }: { report: Report; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ name: session().displayName, note: "" }), pad = useRef<Signature>(null);
  const submit = async () => {
    const signature = pad.current?.image();
    if (form.missing(["name"]) || !(await form.submit(() => request("POST", `${R}/service-reports/${report.ID}/confirmation`, { ...form.values, sha256: report.Sha256, ...(signature ? { signature } : {}) })))) return;
    onClose();
    announce(t("por.done.report"));
    await reload();
  };
  return <Dialog title={`${t("por.do.confirmReport")}: ${report.Number}`} action={t("por.do.confirmReport")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.confirmMeaning")}</p>
    <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200}/>
    <LongText {...form.bind("note")} label={t("por.note")} rows={2} maxLength={2000}/>
    <SignatureField ref={pad}/>
  </Dialog>;
}
