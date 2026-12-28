import { Accordion, AccordionItem, Button, InlineLoading } from "@carbon/react";
import { Add, ThumbsDown, ThumbsUp } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useState } from "react";
import { Actions, Back, Card, Head, List, Muted, Page } from "../components/base";
import { LongText, SearchBox } from "../components/form";
import { run } from "../lib/feedback";
import { dateTime, size } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may } from "../lib/session";
import { usePage, type PageProps } from "../lib/usePage";

const K = "/api/v1/knowledge";
interface Hit { id: string; title: string; summary: string }
interface Article { title: string; summary: string; html: string; publishedAt: string; files: { id: string; fileName: string; size: number; url: string }[]; related: { id: string; title: string }[] }
const vote = (id: string, helpful: boolean, comment = "") => run(() => request("POST", `${K}/articles/${id}/feedback`, { helpful, ...(comment ? { comment } : {}) }));
/** Der Server erzeugt das HTML aus Markdown und maskiert dabei jede Eingabe (packages/domain/src/markdown.ts). */
const Html = ({ html }: { html: string }) => <div className="nx-article" dangerouslySetInnerHTML={{ __html: html }}/>;
const YesNo = ({ onVote }: { onVote: (helpful: boolean) => void }) => <><Button size="md" kind="tertiary" renderIcon={ThumbsUp} onClick={() => { onVote(true); }}>{t("por.yes")}</Button><Button size="md" kind="tertiary" renderIcon={ThumbsDown} onClick={() => { onVote(false); }}>{t("por.no")}</Button></>;
const Report = () => <Button kind="tertiary" renderIcon={Add} onClick={() => { go("tickets/new"); }}>{t("por.reportProblem")}</Button>;

/** Hilfe als Fragen und Antworten: Der Artikel klappt an Ort und Stelle auf und wird erst dann geladen. */
export function KnowledgePage({ query }: PageProps) {
  const { q = "", category = "" } = query;
  const page = usePage(async () => {
    const [home, found, faq] = await Promise.all([
      request<{ categories: { id: string; name: string; count: number }[] }>("GET", `${K}/home`),
      request<{ value: Hit[] }>("GET", `${K}/search?${new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}) }).toString()}`),
      q || category ? { value: [] } : request<{ value: Hit[] }>("GET", `${K}/faq`),
    ]);
    const often = new Set(faq.value.map((a) => a.id));
    return { value: found.value.filter((a) => !often.has(a.id)), faq: faq.value, categories: home.categories.filter((c) => c.count > 0) };
  }, { key: `${q} ${category}` });
  const filter = (values: { q?: string; category?: string }) => { go("knowledge", { q, category, ...values }, true); };
  return <Page page={page} narrow>{({ value, faq, categories }) => <>
    <Head title={t("por.title.knowledge")}/>
    <p>{t("por.knowledgeLead")}</p>
    <SearchBox value={q} label={t("por.searchKnowledge")} onSearch={(v) => { filter({ q: v }); }}/>
    {categories.length > 0 && <div className="nx-chips">{[{ id: "", name: t("por.show.all") }, ...categories].map((c) => <Button key={c.id} size="sm" kind={c.id === category ? "primary" : "tertiary"} aria-pressed={c.id === category} onClick={() => { filter({ category: c.id }); }}>{c.name}</Button>)}</div>}
    {faq.length > 0 && <section className="nx-stack" id="knowledge--faq"><h2>{t("por.faq")}</h2><Accordion size="lg">{faq.map((a) => <Answer key={a.id} hit={a}/>)}</Accordion></section>}
    {faq.length > 0 && value.length > 0 && <h2>{t("por.moreHelp")}</h2>}
    {faq.length === 0 && <p className="nx-muted" id="knowledge--count" role="status">{value.length ? t(value.length === 1 ? "por.foundOne" : "por.found", [value.length]) : t("por.foundNone")}</p>}
    <Accordion size="lg">{value.map((a) => <Answer key={a.id} hit={a}/>)}</Accordion>
    {may("ticket.create") && <div className="nx-hint"><p>{t("por.notFoundHelp")}</p><Report/></div>}
  </>}</Page>;
}

function Answer({ hit }: { hit: Hit }) {
  const [open, setOpen] = useState(false), [html, setHtml] = useState(""), [answered, setAnswered] = useState(false);
  const toggle = async (next: boolean) => {
    setOpen(next);
    if (next && !html && !(await run(async () => { setHtml((await request<Article>("GET", `${K}/articles/${hit.id}`)).html); }))) setOpen(false);
  };
  return <AccordionItem title={hit.title} open={open} onHeadingClick={({ isOpen }) => void toggle(isOpen)}>
    {open && <div className="nx-stack"><Muted>{hit.summary}</Muted>
      {html ? <><Html html={html}/><Actions><span>{t(answered ? "por.thanks" : "por.helpful")}</span>{!answered && <YesNo onVote={(helpful) => void vote(hit.id, helpful).then((ok) => { if (ok) setAnswered(true); })}/>}<a className="cds--link" href={`#/knowledge/${hit.id}`}>{t("por.openArticle")}</a></Actions></> : <InlineLoading description={t("por.loading")}/>}</div>}
  </AccordionItem>;
}

export function ArticlePage({ id }: PageProps) {
  const page = usePage(() => request<Article>("GET", `${K}/articles/${id}`), { id, title: (a) => a.title });
  return <Page page={page} narrow>{(a) => <>
    <Back to="#/knowledge">{t("por.backToKnowledge")}</Back>
    <h1>{a.title}</h1>
    <p>{a.summary}</p>
    <Card title={t("por.guide")}><Html html={a.html}/><Muted>{`${t("por.updated")} ${dateTime(a.publishedAt)}`}</Muted></Card>
    {a.files.length > 0 && <Card title={t("por.files")}><ul className="nx-stack">{a.files.map((f) => <li key={f.id}><a className="cds--link" href={f.url}>{f.fileName}</a> <Muted>{size(f.size)}</Muted></li>)}</ul></Card>}
    <Feedback id={id}/>
    {a.related.length > 0 && <Card><List title={t("por.related")} items={a.related} to={(r) => `#/knowledge/${r.id}`}>{(r) => r.title}</List></Card>}
  </>}</Page>;
}

function Feedback({ id }: { id: string }) {
  const [answered, setAnswered] = useState<"" | "yes" | "no">(""), [comment, setComment] = useState("");
  const send = async (helpful: boolean, text = "") => { if (await vote(id, helpful, text)) setAnswered(helpful || text ? "yes" : "no"); };
  return <div className="nx-hint"><h2>{t(answered ? "por.thanks" : "por.helpful")}</h2>
    {!answered && <Actions><YesNo onVote={(helpful) => void send(helpful)}/></Actions>}
    {answered === "no" && <><LongText label={t("por.whatMissing")} value={comment} onValue={setComment} rows={3} maxLength={1000}/>
      <Actions><Button size="md" disabled={!comment.trim()} onClick={() => void send(false, comment.trim())}>{t("por.sendComment")}</Button>{may("ticket.create") && <Report/>}</Actions></>}
  </div>;
}
