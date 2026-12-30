import { Button, RadioButton, RadioButtonGroup } from "@carbon/react";
import { Attachment as AttachmentIcon, Chat, Checkmark, CloseOutline, DocumentPdf, Send, WarningAlt, Star, StarFilled } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { readDraft, writeDraft } from "nexora/ui/service/drafts";
import { useState } from "react";
import { Actions, Back, Card, Facts, List, Meta, Muted, Page, Prose, Status, Steps } from "../components/base";
import { Chosen, DropZone, FileList, FileName } from "../components/Files";
import { Dialog, LongText, PickFiles } from "../components/form";
import { useFiles, type Attachment } from "../components/useFiles";
import { announce, run } from "../lib/feedback";
import { openTab } from "../lib/open";
import { dateTime, day, decimal, repairStatus, ticketStatus } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { may, session } from "../lib/session";
import { useForm } from "../lib/useForm";
import { usePage, type PageProps } from "../lib/usePage";

const O = "/odata/v4", FINAL = ["closed", "rejected", "cancelled"];
interface Data {
  ID: string; Number: string; Title: string; Description: string; Resolution: string | null; Status: string; WaitReason: string | null; Type: string; CreatedAt: string; CreatedByName: string; "@odata.etag": string;
  Site: { Name: string } | null; Messages: { ID: string; CreatedAt: string; AuthorName: string; Body: string; FromCustomer: boolean }[];
}
interface Event { at: string; actor: string; status: { old: string; new: string } | null; waitReason: string | null }
interface Entry { at: string; actor: string; text: string; kind: "own" | "team" | "event"; id?: string }
interface Extras { order: { serviceName: string; answers: { label: string; display: string }[] } | null; articles: { id: string; title: string }[] }
interface Rating { possible: boolean; rating: { score: number; comment: string } | null }
interface Approval { id: string; question: string; status: "open" | "approved" | "declined"; note: string; contactName: string | null; askedByName: string; askedAt: string; decidedByName: string; decidedAt: string | null; canDecide: boolean }
interface Urgent { possible: boolean; open: { at: string; name: string } | null }
interface Repair { id: string; number: string; device: string; status: string; promisedOn: string | null; finishedAt: string | null; waiting: boolean }
interface Reason { action: string; status: string }

async function load(id: string) {
  const [ticket, transitions, timeline, devices, extras, rating, custom, approvals, urgent, materials, repairs] = await Promise.all([
    request<Data>("GET", `${O}/Tickets(${id})?$expand=Site($select=Name),Messages,Request`),
    request<{ value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`),
    request<{ value: Event[] }>("GET", `/api/v1/tickets/${id}/timeline`),
    may("ci.read") ? request<{ value: { Ci: { ID: string; Name: string } | null }[] }>("GET", `${O}/Tickets(${id})/Items?$expand=Ci($select=ID,Name)`) : { value: [] },
    request<Extras>("GET", `/api/v1/tickets/${id}/catalog`),
    request<Rating>("GET", `/api/v1/portal/tickets/${id}/rating`),
    request<{ fields: { label: string; type: string; value: string }[] }>("GET", `/api/v1/custom-values/ticket/${id}`),
    request<{ value: Approval[] }>("GET", `/api/v1/portal/tickets/${id}/approvals`),
    request<Urgent>("GET", `/api/v1/portal/tickets/${id}/escalation`),
    request<{ value: { ID: string; Name: string; Quantity: string; Unit: string; Ci: { Name: string } | null }[] }>("GET", `${O}/Tickets(${id})/Materials?$expand=Ci($select=Name)`),
    may("repair.read") ? request<{ value: Repair[] }>("GET", `/api/v1/portal/tickets/${id}/repairs`) : { value: [] },
  ]);
  const open = approvals.value.filter((a) => a.status === "open");
  const { Status: status } = ticket, can = (to: string) => transitions.value.includes(to), create = may("ticket.create");
  return {
    ticket, extras, rating, urgent, materials: materials.value, repairs: repairs.value, approvals: approvals.value, events: timeline.value, devices: devices.value.flatMap((d) => d.Ci ?? []), fields: custom.fields.filter((f) => f.value),
    canReply: !FINAL.includes(status) && create, canWithdraw: can("cancelled"),
    todo: status === "resolved" && can("closed") ? "confirm" : status === "approval" && can("in_progress") ? "approval" : status === "waiting" && ticket.WaitReason === "customer" && create && !open.length ? "answer" : "",
  };
}
/** Vier Stationen; die Genehmigung erscheint nur, wenn es eine gab. Abgelehnt und zurückgezogen haben keinen Fortschritt. */
function progress(status: string, events: Event[]) {
  if (status === "rejected" || status === "cancelled") return { steps: [], current: 0 };
  const approval = status === "approval" || events.some((e) => e.status?.new === "approval" || e.status?.old === "approval");
  const steps = ["new", ...(approval ? ["approval"] : []), "in_progress", "resolved", "closed"];
  return { steps: steps.map((s) => t(`por.step.${s}`)), current: status === "closed" ? steps.length : steps.indexOf(status === "waiting" ? "in_progress" : status) };
}
function entries(ticket: Data, events: Event[]): Entry[] {
  const changes = events.filter((e) => e.status).map((e): Entry => ({ at: e.at, actor: e.actor, kind: "event", text: t("por.statusNow", [ticketStatus(e.status!.new, e.waitReason).text]) }));
  const messages = ticket.Messages.map((m): Entry => ({ id: m.ID, at: m.CreatedAt, actor: m.AuthorName, text: m.Body, kind: m.FromCustomer ? "own" : "team" }));
  return [{ at: ticket.CreatedAt, actor: ticket.CreatedByName, text: ticket.Description, kind: "own" }, ...[...changes, ...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))];
}
const custom = (f: { type: string; value: string }) => (f.type === "boolean" ? t(f.value === "true" ? "wf.yes" : "wf.no") : f.type === "date" ? day(f.value) : f.type === "number" ? f.value.replace(".", ",") : f.value);

/** Dateien, die mit einer Nachricht kamen */
const Attached = ({ files }: { files: Attachment[] | undefined }) => (files?.length ? <ul className="nx-attached" role="list" aria-label={t("comm.files")}>{files.map((f) => <li key={f.id}><AttachmentIcon aria-hidden/><FileName file={f}/></li>)}</ul> : null);

function RatingCard({ id, data, onDone }: { id: string; data: Rating; onDone: () => Promise<void> }) {
  const [score, setScore] = useState(0), [comment, setComment] = useState("");
  if (data.rating) return <Card title={t("por.rate.thanks")}>
    <span role="img" aria-label={t("por.rate.stars", [data.rating.score])} className="nx-stars">{[1, 2, 3, 4, 5].map((n) => (n <= data.rating!.score ? <StarFilled key={n} size={24}/> : <Star key={n} size={24}/>))}</span>
    <Prose>{data.rating.comment}</Prose>
  </Card>;
  if (!data.possible) return null;
  const send = async () => {
    if (await run(() => request("POST", `/api/v1/portal/tickets/${id}/rating`, { score, comment }))) announce(t("por.rate.thanks"));
    await onDone();
  };
  return <Card title={t("por.rate.title")} titleId="rate-title">
    <RadioButtonGroup name="rating" legendText={<span className="cds--visually-hidden">{t("por.rate.title")}</span>} orientation="horizontal" valueSelected={score || undefined} onChange={(v) => { setScore(Number(v)); }}>
      {[1, 2, 3, 4, 5].map((n) => <RadioButton key={n} id={`rating-${n}`} value={n} labelText={<span className="nx-star">{n <= score ? <StarFilled size={24}/> : <Star size={24}/>}<span className="cds--visually-hidden">{t("por.rate.stars", [n])}</span></span>}/>)}
    </RadioButtonGroup>
    <LongText label={t("por.rate.comment")} value={comment} onValue={setComment} rows={2} maxLength={2000}/>
    <Actions><Button kind="tertiary" disabled={!score} onClick={() => void send()}>{t("por.rate.send")}</Button></Actions>
  </Card>;
}

/** Offene Bitte um Freigabe mit Ja und Nein; Entschiedenes bleibt nachlesbar */
function Approvals({ id, items, onDone }: { id: string; items: Approval[]; onDone: () => Promise<void> }) {
  const [declining, setDeclining] = useState<Approval>();
  const decide = (a: Approval, approved: boolean, note = "") => request("POST", `/api/v1/portal/tickets/${id}/approvals/${a.id}/decision`, { approved, note });
  const approve = async (a: Approval) => {
    if (await run(() => decide(a, true))) announce(t("por.done.approve"));
    await onDone();
  };
  const past = items.filter((a) => a.status !== "open");
  return <>
    {items.filter((a) => a.status === "open").map((a) => <Card key={a.id} attention title={t("por.waiting.ticket_approval")}>
      <Prose>{a.question}</Prose>
      <Muted>{t("por.approval.asked", [a.askedByName, dateTime(a.askedAt)])}</Muted>
      {a.canDecide ? <Actions>
        <Button renderIcon={Checkmark} onClick={() => void approve(a)}>{t("por.do.approve")}</Button>
        <Button kind="tertiary" onClick={() => { setDeclining(a); }}>{t("por.do.reject")}</Button>
      </Actions> : <p>{a.contactName ? t("por.approval.other", [a.contactName]) : t("por.approval.nobody")}</p>}
    </Card>)}
    {past.length > 0 && <Card><List title={t("por.approval.past")} items={past}>{(a) => <><Prose>{a.question}</Prose><Muted>{[t(`por.approval.${a.status}`), a.decidedByName, dateTime(a.decidedAt!), a.note].filter(Boolean).join(" · ")}</Muted></>}</List></Card>}
    {declining && <ReasonDialog reason={{ action: "reject", status: "" }} onClose={() => { setDeclining(undefined); }} send={async (note) => { await decide(declining, false, note); }} onDone={async () => { setDeclining(undefined); announce(t("por.done.reject")); await onDone(); }}/>}
  </>;
}

export function TicketPage({ id }: PageProps) {
  const page = usePage(() => load(id), { id, title: ({ ticket }) => `${ticket.Number}: ${ticket.Title}` });
  const files = useFiles(id, page.state === "ready");
  const [body, setBody] = useState(() => readDraft(session().id, id)?.Body ?? "");
  const [reason, setReason] = useState<Reason>();
  const write = (Body: string) => { setBody(Body); writeDraft(session().id, id, { Body, Visibility: "public" }); };

  const send = async () => {
    if (!body.trim()) return;
    const sent = await run(async () => files.sendPending((await request<{ ID: string }>("POST", `${O}/Tickets(${id})/Messages`, { Body: body })).ID));
    if (!sent) return;
    write("");
    announce(t("por.replySent"));
    await page.reload();
  };
  const change = (status: string, note?: string) => request("POST", `/api/v1/tickets/${id}/status`, { status, ...(note ? { note } : {}) }, { "If-Match": page.data!.ticket["@odata.etag"] });
  const decide = async (status: string, message: string) => {
    if (await run(() => change(status))) announce(t(message));
    // Auch nach einem Fehler neu laden: meist hat inzwischen jemand anderes den Stand geändert
    await page.reload();
  };

  return <Page page={page}>{({ ticket, extras, rating, urgent, materials, repairs, approvals, events, devices, fields, canReply, canWithdraw, todo }) => <>
    <Back to="#/tickets">{t("por.backToTickets")}</Back>
    <div><h1>{ticket.Title}</h1><Meta><Status id="ticket--status" {...ticketStatus(ticket.Status, ticket.WaitReason)}/><Muted>{ticket.Number}</Muted><Muted>{lookup("por.type.", ticket.Type)}</Muted></Meta></div>
    <Steps {...progress(ticket.Status, events)}/>
    {urgent.open && <p className="nx-hint">{t("por.urgent.open", [urgent.open.name, dateTime(urgent.open.at)])}</p>}
    <Approvals id={id} items={approvals} onDone={page.reload}/>
    {todo && <Card attention title={t(`por.waiting.${todo}`)}>
      {todo === "confirm" && <Prose>{ticket.Resolution}</Prose>}
      <p>{t(`por.todo.${todo}`)}</p>
      <Actions>
        {todo === "confirm" && <><Button renderIcon={Checkmark} onClick={() => void decide("closed", "por.done.confirm")}>{t("por.do.confirm")}</Button><Button kind="tertiary" onClick={() => { setReason({ action: "reopen", status: "in_progress" }); }}>{t("por.do.reopen")}</Button></>}
        {todo === "approval" && <><Button renderIcon={Checkmark} onClick={() => void decide("in_progress", "por.done.approve")}>{t("por.do.approve")}</Button><Button kind="tertiary" onClick={() => { setReason({ action: "reject", status: "rejected" }); }}>{t("por.do.reject")}</Button></>}
        {todo === "answer" && <Button renderIcon={Chat} onClick={() => { document.getElementById("ticket--reply")?.focus(); }}>{t("por.do.answer")}</Button>}
      </Actions>
    </Card>}
    {todo !== "confirm" && ticket.Resolution && <Card title={t("por.resolution")}><Prose>{ticket.Resolution}</Prose></Card>}
    <RatingCard id={id} data={rating} onDone={page.reload}/>
    <div className="nx-columns">
      <div className="nx-stack">
        {materials.length > 0 && <Card><List title={t("por.materials")} items={materials.map((m) => ({ ...m, id: m.ID }))}>{(m) => <><span>{`${decimal(m.Quantity)} ${m.Unit} ${m.Name}`.replace(/ +/g, " ")}</span>{m.Ci && <Muted>{m.Ci.Name}</Muted>}</>}</List></Card>}
        <Card title={t("por.conversation")} titleId="talk-title">
          <ul className="nx-talk" role="list" aria-labelledby="talk-title">{entries(ticket, events).map((e, i) => (e.kind === "event"
            ? <li key={i} className="nx-event">{`${e.text} (${dateTime(e.at)})`}</li>
            : <li key={i} className={e.kind === "own" ? "nx-bubble nx-own" : "nx-bubble"}><Muted>{`${e.actor}, ${dateTime(e.at)}`}</Muted><Prose>{e.text}</Prose><Attached files={e.id ? files.stored?.value.filter((f) => f.messageId === e.id) : undefined}/></li>))}</ul>
          {canReply ? <DropZone enabled onFiles={files.addPending}>
            <LongText id="ticket--reply" label={t("por.reply")} value={body} onValue={write} maxLength={10_000}/>
            <Chosen label={t("comm.pending")} items={files.pending.map((u) => ({ id: u.id, name: u.file.name, error: u.error }))} onRemove={files.removePending}/>
            <Actions><Button renderIcon={Send} disabled={!body.trim()} onClick={() => void send()}>{t("por.sendReply")}</Button><PickFiles id="ticket--pendingPicker" label={t("comm.attach")} kind="ghost" onFiles={files.addPending}/></Actions>
          </DropZone> : <Muted>{t("por.closedHint")}</Muted>}
        </Card>
        <Card><FileList files={files} canUpload={canReply}/></Card>
      </div>
      <div className="nx-stack">
        {repairs.length > 0 && <Card><List title={t("por.ticket.repairs")} items={repairs} to={(r) => `#/repairs/${r.id}`}>{(r) => <><strong>{r.device}</strong>
          <Meta><Status {...repairStatus(r.status)}/><Muted>{r.number}</Muted>{r.promisedOn && !r.finishedAt && <Muted>{`${t("por.repair.promised")} ${day(r.promisedOn)}`}</Muted>}{r.waiting && <Status text={t("por.repair.waiting")} tone="warning"/>}</Meta></>}</List></Card>}
        <Card title={t("por.details")}>
          <Facts items={[[t("por.reportedAt"), dateTime(ticket.CreatedAt)], [t("por.new.site"), ticket.Site?.Name]]}/>
          {devices.length > 0 && <div><Muted id="ticket--devices">{t("por.title.devices")}</Muted><ul role="list" aria-labelledby="ticket--devices">{devices.map((d) => <li key={d.ID}><a className="cds--link" href={`#/devices/${d.ID}`}>{d.Name}</a></li>)}</ul></div>}
          {extras.order && <Facts items={[[t("por.orderedService"), extras.order.serviceName], ...extras.order.answers.map((a): [string, string] => [a.label, a.display])]}/>}
          <Facts items={fields.map((f) => [f.label, custom(f)])}/>
          <Actions>
            <Button kind="ghost" renderIcon={DocumentPdf} onClick={() => { openTab(`/api/v1/portal/tickets/${id}/report.pdf`); }}>{t("por.ticket.pdf")}</Button>
            {urgent.possible && <Button kind="ghost" renderIcon={WarningAlt} onClick={() => { setReason({ action: "urgent", status: "" }); }}>{t("por.do.urgent")}</Button>}
          </Actions>
          {canWithdraw && <Button kind="danger--ghost" renderIcon={CloseOutline} onClick={() => { setReason({ action: "withdraw", status: "cancelled" }); }}>{t("por.do.withdraw")}</Button>}
        </Card>
        {extras.articles.length > 0 && <Card><List title={t("por.articles")} items={extras.articles} to={(a) => `#/knowledge/${a.id}`}>{(a) => a.title}</List></Card>}
      </div>
    </div>
    {reason && <ReasonDialog reason={reason} onClose={() => { setReason(undefined); }} send={async (note) => { await (reason.action === "urgent" ? request("POST", `/api/v1/portal/tickets/${id}/escalation`, { reason: note }) : change(reason.status, note)); }} onDone={async () => { setReason(undefined); announce(t(`por.done.${reason.action}`)); await page.reload(); }}/>}
  </>}</Page>;
}

function ReasonDialog({ reason, onClose, send, onDone }: { reason: Reason; onClose: () => void; send: (note: string) => Promise<void>; onDone: () => Promise<void> }) {
  const form = useForm({ note: "" });
  return <Dialog title={t(`por.do.${reason.action}`)} action={t(`por.do.${reason.action}`)} busy={form.busy} onClose={onClose} onAction={() => void form.submit(() => send(form.values.note.trim())).then((ok) => (ok ? onDone() : undefined))}>
    <LongText {...form.bind("note")} label={t(`por.why.${reason.action}`)} required maxLength={10_000}/>
  </Dialog>;
}
