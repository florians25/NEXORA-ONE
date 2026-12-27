import { Button, ProgressBar } from "@carbon/react";
import { Checkmark, DocumentPdf } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useState } from "react";
import { Actions, Back, Card, Facts, Head, List, Meta, Muted, Page, Prose, Status } from "../components/base";
import { Dialog, LongText, Radios, TextField } from "../components/form";
import { announce } from "../lib/feedback";
import { dateTime, day, projectStatus, type Tone } from "../lib/format";
import { t } from "../lib/i18n";
import { openTab } from "../lib/open";
import { session } from "../lib/session";
import { useForm } from "../lib/useForm";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const R = "/api/v1/portal";
interface Row { id: string; number: string; title: string; status: string; start: string; due: string | null; progress: number; lead: string; note: string; openAcceptances: number }
const Progress = ({ value, label }: { value: number; label: string }) => <ProgressBar label={label} helperText={t("por.prj.percent", [value])} value={value}/>;

/** Projekte des Kunden, die der Dienstleister ausdrücklich freigegeben hat. */
export function ProjectsPage() {
  const page = usePage(() => firstPage<Row>(`${R}/projects`));
  const list = (title: string, items: Row[]) => <Card><List title={title} items={items} empty={t("por.prj.none")} to={(p) => `#/projects/${p.id}`}>{(p) => <><strong>{p.title}</strong>
    <Meta><Status {...projectStatus(p.status)}/>{p.openAcceptances > 0 && <Status text={t("por.prj.open", [p.openAcceptances])} tone="warning"/>}<Muted>{p.number}</Muted>{p.due && <Muted>{`${t("por.prj.due")} ${day(p.due)}`}</Muted>}</Meta><Progress label={t("por.prj.progress")} value={p.progress}/></>}</List></Card>;
  return <Page page={page}>{(m) => {
    const { value } = m;
    const done = value.filter((p) => p.status === "completed");
    return <><Head title={t("por.title.projects")}/>{list(t("por.prj.running"), value.filter((p) => p.status !== "completed"))}{done.length > 0 && list(t("por.prj.completed"), done)}<More page={page} url={`${R}/projects`} data={m}/></>;
  }}</Page>;
}

interface Acceptance { result: string; name: string; note: string; at: string }
interface Milestone { id: string; etag: string; name: string; description: string; date: string | null; reached: boolean; acceptanceRequired: boolean; acceptable: boolean; acceptance: Acceptance | null }
interface Data extends Row {
  etag: string; finalAcceptance: boolean; acceptance: Acceptance | null; milestones: Milestone[];
  phases: { id: string; name: string; progress: number; start: string | null; end: string | null }[]; reports: { id: string; number: number; createdAt: string }[];
}
/** `etag` ist der Stand, den der Kunde gesehen hat; der Server lehnt die Abnahme ab, wenn er sich geändert hat. */
interface Subject { name: string; etag: string; itemId?: string }
const accepted = (a: Acceptance | null) => (a ? [t(`por.prj.result.${a.result}`, [a.name, dateTime(a.at)]), a.note].filter(Boolean).join("\n") : "");
const TONES: Record<string, Tone> = { planned: "none", reached: "success", accepted: "success", rejected: "error", waiting: "warning" };
const stateOf = (m: Milestone) => (!m.reached ? "planned" : !m.acceptanceRequired ? "reached" : !m.acceptance ? "waiting" : m.acceptance.result === "rejected" ? "rejected" : "accepted");

export function ProjectPage({ id }: PageProps) {
  const page = usePage(() => request<Data>("GET", `${R}/projects/${id}`), { id, title: (p) => `${p.number}: ${p.title}` });
  const [subject, setSubject] = useState<Subject>();
  return <Page page={page} narrow>{(p) => <>
    <Back to="#/projects">{t("por.prj.back")}</Back>
    <div><h1>{p.title}</h1><Meta><Status {...projectStatus(p.status)}/><Muted>{p.number}</Muted></Meta></div>
    <Prose>{p.note}</Prose>
    <Progress label={t("por.prj.progress")} value={p.progress}/>
    <Facts row items={[[t("por.prj.start"), day(p.start)], [t("por.prj.due"), p.due && day(p.due)], [t("por.prj.lead"), p.lead]]}/>
    {(p.finalAcceptance || p.acceptance) && <Card attention={p.finalAcceptance} title={t("por.prj.final")}>{p.finalAcceptance && <p>{t("por.prj.finalText")}</p>}<Prose>{accepted(p.acceptance)}</Prose>
      {p.finalAcceptance && <Actions><Button renderIcon={Checkmark} onClick={() => { setSubject({ name: p.title, etag: p.etag }); }}>{t("por.prj.acceptProject")}</Button></Actions>}</Card>}
    <Card><List title={t("por.prj.milestones")} items={p.milestones} empty={t("por.prj.noMilestones")}>{(m) => { const state = stateOf(m); return <><strong>{m.name}</strong>
      <Meta><Status text={t(`por.prj.milestone.${state}`)} tone={TONES[state]!}/>{m.date && <Muted>{t(m.reached ? "por.prj.reachedOn" : "por.prj.plannedFor", [day(m.date)])}</Muted>}</Meta>
      <Prose>{m.description}</Prose>{m.acceptance && <span className="nx-muted nx-prose">{accepted(m.acceptance)}</span>}
      {m.acceptable && <Actions><Button size="md" renderIcon={Checkmark} aria-description={m.name} onClick={() => { setSubject({ name: m.name, etag: m.etag, itemId: m.id }); }}>{t("por.prj.accept")}</Button></Actions>}</>; }}</List></Card>
    {p.phases.length > 0 && <Card><List title={t("por.prj.phases")} items={p.phases}>{(x) => <><strong>{x.name}</strong>{x.start && <Muted>{`${day(x.start)} – ${day(x.end)}`}</Muted>}<Progress label={t("por.prj.progress")} value={x.progress}/></>}</List></Card>}
    {p.reports.length > 0 && <Card><List title={t("por.prj.reports")} items={p.reports} tools={(r) => <Button size="md" kind="tertiary" renderIcon={DocumentPdf} aria-description={`${p.number}-S${r.number}`} onClick={() => { openTab(`${R}/project-reports/${r.id}/pdf`); }}>{t("por.prj.openReport")}</Button>}>{(r) => <><strong>{`${p.number}-S${r.number}`}</strong><Muted>{dateTime(r.createdAt)}</Muted></>}</List></Card>}
    {subject && <Accept id={id} subject={subject} onClose={() => { setSubject(undefined); }} reload={page.reload}/>}
  </>}</Page>;
}

function Accept({ id, subject, onClose, reload }: { id: string; subject: Subject; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ result: "accepted", name: session().displayName, note: "" }), { result } = form.values;
  const submit = async () => {
    if (form.missing(result === "accepted" ? ["name"] : ["name", "note"])) return;
    if (!(await form.submit(() => request("POST", `${R}/projects/${id}/acceptances`, { ...(subject.itemId ? { itemId: subject.itemId } : {}), ...form.values }, { "If-Match": subject.etag })))) return;
    onClose();
    announce(t(result === "rejected" ? "por.prj.doneRejected" : "por.prj.doneAccepted"));
    await reload();
  };
  return <Dialog title={`${t("por.prj.accept")}: ${subject.name}`} action={t("por.prj.send")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.prj.meaning")}</p>
    <Radios label={t("por.prj.decision")} value={result} onValue={(v) => { form.set("result", v); }} options={["accepted", "accepted_with_defects", "rejected"].map((r) => ({ id: r, name: t(`por.prj.choice.${r}`) }))}/>
    <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200}/>
    <LongText {...form.bind("note")} label={t("por.prj.note")} required={result !== "accepted"} rows={3} maxLength={5000}/>
  </Dialog>;
}
