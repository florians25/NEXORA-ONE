import { Button } from "@carbon/react";
import { Checkmark, DocumentPdf } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useRef, useState } from "react";
import { Actions, Back, Card, Facts, Head, List, Meta, Muted, Page, Prose, Status, Steps } from "../components/base";
import { Dialog, LongText, TextField } from "../components/form";
import { SignatureField, type Signature } from "../components/SignaturePad";
import { announce } from "../lib/feedback";
import { dateTime, day, decimal, money, repairStatus, type Tone } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { openTab } from "../lib/open";
import { may, session } from "../lib/session";
import { useForm } from "../lib/useForm";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const R = "/api/v1/portal";
interface Row { id: string; number: string; device: string; status: string; promisedOn: string | null; finishedAt: string | null; waiting: boolean }

export function RepairsPage() {
  const page = usePage(() => firstPage<Row>(`${R}/repairs`));
  const list = (title: string, items: Row[]) => <Card><List title={title} items={items} empty={t("por.noRepairs")} to={(r) => `#/repairs/${r.id}`}>{(r) => <><strong>{r.device}</strong>
    <Meta><Status {...repairStatus(r.status)}/><Muted>{r.number}</Muted>{r.promisedOn && !r.finishedAt && <Muted>{`${t("por.repair.promised")} ${day(r.promisedOn)}`}</Muted>}{r.waiting && <Status text={t("por.repair.waiting")} tone="warning"/>}</Meta></>}</List></Card>;
  return <Page page={page}>{(m) => {
    const { value } = m;
    const done = (r: Row) => ["handed_over", "closed", "cancelled"].includes(r.status), past = value.filter(done);
    return <><Head title={t("por.title.repairs")}/>{list(t("por.repairsOpen"), value.filter((r) => !done(r)))}{past.length > 0 && list(t("por.repairsDone"), past)}<More page={page} url={`${R}/repairs`} data={m}/></>;
  }}</Page>;
}

/** Schritte aus Kundensicht; alles zwischen Freigabe und Fertigmeldung ist „in Reparatur“. */
const STEPS = ["received", "diagnosis", "waiting_approval", "in_repair", "ready"];
const AT: Record<string, number> = { registered: 0, parts: 3, external: 3, quality: 3, handed_over: STEPS.length, closed: STEPS.length };
interface Estimate { consumer: boolean; signed: boolean; id: string; sha256: string; revision: number; net: string; tax: string; gross: string; note: string; status: string; validUntil: string; decidable: boolean; decidedBy: string | null; decidedAt: string | null; covered: boolean; items: { name: string; description: string; quantity: string; unit: string; net: string }[] }
interface Erasure { id: string; subject: string; action: string; method: string; status: string; decidable: boolean }
interface Data {
  ticket: { id: string; number: string; title: string } | null;
  number: string; device: string; status: string; outcome: string | null; hasIntake: boolean; hasReport: boolean; estimate: Estimate | null; files: { id: string; fileName: string }[]; steps: { status: string; at: string }[]; erasures: Erasure[];
  symptom: string; diagnosis: string; workSummary: string; serialNumber: string; accessories: string; condition: string; promisedOn: string | null; backupDuty: string | null; loan: { product: string; serial: string; dueOn: string } | null;
}
interface Ask { /** Privatkunde: Die Schaltfläche nennt die Zahlungspflicht */ pay?: boolean; decision: "accept" | "reject"; path: string; body: object; title: string; hint: string; signable?: boolean }
const ERASURE: Record<string, Tone> = { requested: "warning", done: "success" };
const estimateText = (e: Estimate) => (e.covered ? t("por.estimate.covered", [dateTime(e.decidedAt)]) : e.decidedBy ? t(`por.estimate.${e.status}By`, [e.decidedBy, dateTime(e.decidedAt)]) : t(e.status === "sent" && !e.decidable && may("repair.accept") ? "por.estimate.expired" : `por.estimate.${e.status}`, [day(e.validUntil)]));

export function RepairPage({ id }: PageProps) {
  const page = usePage(() => request<Data>("GET", `${R}/repairs/${id}`), { id, title: (o) => `${o.number}: ${o.device}` });
  const [ask, setAsk] = useState<Ask>();
  const askEstimate = (e: Estimate, decision: Ask["decision"]) => { setAsk({ decision, path: `repairs/${id}/estimate-decision`, body: { estimateId: e.id, sha256: e.sha256 }, title: t("por.estimate.title", [e.revision]), hint: t(decision === "accept" ? "por.estimate.acceptHint" : "por.estimate.rejectHint", [money(e.gross)]), signable: decision === "accept", pay: decision === "accept" && e.consumer }); };
  const askErasure = (x: Erasure, decision: Ask["decision"]) => { setAsk({ decision, path: `repair-erasures/${x.id}/decision`, body: {}, title: x.subject, hint: t(decision === "accept" ? "por.erasure.acceptHint" : "por.erasure.rejectHint") }); };
  const pdf = (label: string, path: string) => <Button kind="tertiary" renderIcon={DocumentPdf} onClick={() => { openTab(`${R}/${path}`); }}>{label}</Button>;
  const long = (value: string) => value && <span className="nx-prose">{value}</span>;
  return <Page page={page} narrow>{(o) => { const e = o.estimate; return <>
    <Back to="#/repairs">{t("por.backToRepairs")}</Back>
    <div><h1>{o.device}</h1><Meta><Status id="repair--status" {...repairStatus(o.status)}/><Muted>{o.number}</Muted>{o.outcome && <span>{lookup("por.repairOutcome.", o.outcome)}</span>}</Meta></div>
    {o.status !== "cancelled" && <Steps steps={STEPS.map((s) => t(`por.repairStep.${s}`))} current={AT[o.status] ?? STEPS.indexOf(o.status)}/>}
    {e && <Card attention={e.decidable} title={t("por.estimate")}>
      <Status text={estimateText(e)} tone={e.status === "accepted" ? "success" : e.status === "sent" ? "warning" : "none"}/>
      <List label={t("por.estimate")} items={e.items}>{(i) => <span className="nx-split"><span>{`${decimal(i.quantity)} ${i.unit} ${i.name}`}{i.description && <Muted> {i.description}</Muted>}</span><span className="nx-amount">{money(i.net)}</span></span>}</List>
      <Facts row items={[[t("por.estimate.net"), money(e.net)], [t("por.estimate.tax"), money(e.tax)], [t("por.estimate.gross"), <strong key="g">{money(e.gross)}</strong>]]}/>
      <Prose>{e.note}</Prose>
      <Actions>{e.decidable && <><Button renderIcon={Checkmark} onClick={() => { askEstimate(e, "accept"); }}>{t("por.do.repair.accept")}</Button><Button kind="tertiary" onClick={() => { askEstimate(e, "reject"); }}>{t("por.do.repair.reject")}</Button></>}
        <Button kind="ghost" renderIcon={DocumentPdf} onClick={() => { openTab(`${R}/repair-estimates/${e.id}/pdf`); }}>{t("por.estimate.pdf")}</Button>{e.signed && <Button kind="ghost" renderIcon={DocumentPdf} onClick={() => { openTab(`${R}/repair-estimates/${e.id}/signed.pdf`); }}>{t("por.do.viewSigned")}</Button>}</Actions>
    </Card>}
    {o.erasures.length > 0 && <Card><List title={t("por.erasures")} items={o.erasures} tools={(x) => x.decidable && <><Button size="md" onClick={() => { askErasure(x, "accept"); }}>{t("por.do.repair.accept")}</Button><Button size="md" kind="tertiary" onClick={() => { askErasure(x, "reject"); }}>{t("por.do.repair.reject")}</Button></>}>
      {(x) => <><strong>{`${lookup("por.erasure.", x.action)}: ${x.subject}`}</strong>{x.method && <Muted>{x.method}</Muted>}<Meta><Status text={lookup("por.erasureStatus.", x.status)} tone={ERASURE[x.status] ?? "none"}/></Meta></>}</List></Card>}
    <Card title={t("por.repair.details")}><Facts items={[
      [t("por.repair.ticket"), o.ticket && <a key="t" className="cds--link" href={`#/tickets/${o.ticket.id}`}>{`${o.ticket.number}: ${o.ticket.title}`}</a>],
      [t("por.repair.symptom"), long(o.symptom)], [t("por.repair.diagnosis"), long(o.diagnosis)], [t("por.workDone"), long(o.workSummary)], [t("por.repair.serial"), o.serialNumber], [t("por.repair.accessories"), long(o.accessories)], [t("por.repair.condition"), long(o.condition)],
      [t("por.repair.promised"), o.promisedOn && day(o.promisedOn)], [t("por.repair.backup"), lookup("por.repairBackup.", o.backupDuty)], [t("por.repair.loan"), o.loan && `${o.loan.product} (${o.loan.serial}), ${t("por.repair.loanDue")} ${day(o.loan.dueOn)}`],
    ]}/></Card>
    {(o.hasIntake || o.hasReport || o.files.length > 0) && <Card title={t("por.repair.papers")}>
      <Actions>{o.hasIntake && pdf(t("por.repair.intake"), `repairs/${id}/intake.pdf`)}{o.hasReport && pdf(t("por.repair.report"), `repairs/${id}/report.pdf`)}</Actions>
      {o.files.length > 0 && <List label={t("por.repair.papers")} items={o.files}>{(f) => <a className="cds--link" href={`${R}/repair-files/${f.id}/content`} target="_blank" rel="noopener">{f.fileName}</a>}</List>}</Card>}
    <Card><List title={t("por.repair.history")} items={o.steps} empty="–">{(s) => <span className="nx-split"><span>{lookup("por.repairStatus.", s.status)}</span><Muted>{dateTime(s.at)}</Muted></span>}</List></Card>
    {ask && <Decide ask={ask} onClose={() => { setAsk(undefined); }} reload={page.reload}/>}
  </>; }}</Page>;
}

function Decide({ ask, onClose, reload }: { ask: Ask; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ name: session().displayName, note: "" }), pad = useRef<Signature>(null), action = t(ask.pay ? "por.do.orderPaid" : `por.do.repair.${ask.decision}`);
  const submit = async () => {
    const signature = pad.current?.image();
    if (form.missing(["name"]) || !(await form.submit(() => request("POST", `${R}/${ask.path}`, { ...ask.body, decision: ask.decision, ...form.values, ...(signature ? { signature } : {}) })))) return;
    onClose();
    announce(t("por.done.repair"));
    await reload();
  };
  return <Dialog title={`${action}: ${ask.title}`} action={action} danger={ask.decision === "reject"} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{ask.hint}</p>
    {ask.pay && <p>{t("por.withdrawal")}</p>}
    <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200}/>
    <LongText {...form.bind("note")} label={t("por.note")} rows={3} maxLength={2000}/>
    {ask.signable && <SignatureField ref={pad}/>}
  </Dialog>;
}
