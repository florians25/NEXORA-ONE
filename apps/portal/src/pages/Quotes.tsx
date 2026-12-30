import { Button, Checkbox } from "@carbon/react";
import { Chat, Checkmark, DocumentPdf, RequestQuote } from "@carbon/icons-react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useRef, useState } from "react";
import { Actions, Back, Card, Empty, Facts, Head, List, Meta, Muted, Note, Page, Prose, Status } from "../components/base";
import { Dialog, LongText, TextField } from "../components/form";
import { SignatureField, type Signature } from "../components/SignaturePad";
import { Sums, type Sum } from "../components/Sums";
import { announce, showError } from "../lib/feedback";
import { calculation, dateTime, day, money, negativeMoney, percent, quoteStatus, taxLabel } from "../lib/format";
import { t } from "../lib/i18n";
import { openTab } from "../lib/open";
import { askFor } from "../lib/routes";
import { may, session } from "../lib/session";
import { useForm } from "../lib/useForm";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const Q = "/api/v1/portal/quotes";
interface Row { id: string; number: string; estimate: boolean; title: string; status: string; decidable: boolean; validUntil: string; documentDate: string; gross: string }

export function QuotesPage() {
  const page = usePage(() => firstPage<Row>(Q));
  const row = (q: Row) => <span className="nx-split"><span><strong>{q.title}</strong><Meta><Status {...quoteStatus(q.status, q.decidable)}/>{q.estimate && <Muted>{t("por.estimate")}</Muted>}<Muted>{q.number}</Muted><Muted>{q.status === "sent" ? t("por.validUntil", [day(q.validUntil)]) : day(q.documentDate)}</Muted></Meta></span>
    <span className="nx-amount"><strong>{money(q.gross)}</strong><Muted>{t("por.inclTax")}</Muted></span></span>;
  return <Page page={page}>{(m) => {
    const { value } = m, open = value.filter((q) => q.status === "sent").sort((a, b) => a.validUntil.localeCompare(b.validUntil)), past = value.filter((q) => q.status !== "sent");
    return <>
      <Head title={t("por.title.quotes")}/>
      {!value.length && <Empty icon={RequestQuote} title={t("por.noQuotes")} text={t("por.noQuotesText")}/>}
      {open.length > 0 && <Card attention={open.some((q) => q.decidable)}><List title={t("por.quotesOpen")} items={open} to={(q) => `#/quotes/${q.id}`}>{row}</List></Card>}
      {past.length > 0 && <Card><List title={t("por.quotesPast")} items={past} to={(q) => `#/quotes/${q.id}`}>{row}</List></Card>}
      <More page={page} url={Q} data={m}/>
    </>;
  }}</Page>;
}

interface Item { id: string; name: string; description: string; bundle: string | null; kind: string; optional: boolean; selected: boolean; quantity: string; unit: string; unitPrice: string; discountPercent: string; net: string }
interface Totals { subtotal: string; discount: string; net: string; tax: string; gross: string; taxes: { rate: string; net: string; tax: string }[] }
interface Data extends Totals {
  number: string; estimate: boolean; title: string; status: string; validUntil: string; decidable: boolean; acceptable: boolean; consumer: boolean; signed: boolean; smallBusiness: boolean; sha256: string; items: Item[]; intro: string; closing: string; discountPercent: string; documentDate: string; deliveryDate: string | null;
  customerReference: string | null; contact: string | null; decision: { decision: "accept" | "reject"; name: string; at: string; note: string } | null;
}

export function QuotePage({ id }: PageProps) {
  const loads = useRef(0);
  const page = usePage(async () => ({ quote: await request<Data>("GET", `${Q}/${id}`), load: ++loads.current }), { id, title: ({ quote }) => `${quote.number}: ${quote.title}` });
  return <Page page={page}>{({ quote, load }) => <Quote key={load} id={id} quote={quote} reload={page.reload}/>}</Page>;
}

/** Angebot oder Kostenvoranschlag ansehen, optionale Positionen wählen und entscheiden. Jede Summe kommt vom Server: dieselbe Rechnung gilt bei der Annahme. */
function Quote({ id, quote: q, reload }: { id: string; quote: Data; reload: () => Promise<void> }) {
  const initial = q.items.filter((i) => i.optional && i.selected).map((i) => i.id);
  const [chosen, setChosen] = useState(initial), [totals, setTotals] = useState<Totals>(q), [calculating, setCalculating] = useState(false), [spoken, setSpoken] = useState("");
  const [deciding, setDeciding] = useState<"accept" | "reject">();
  const turn = useRef(0), counted = useRef(initial);

  const select = async (item: string, on: boolean) => {
    const mine = ++turn.current, ids = q.items.filter((i) => i.optional && (i.id === item ? on : chosen.includes(i.id))).map((i) => i.id);
    setChosen(ids); setCalculating(true);
    try {
      const next = await request<Totals>("POST", `${Q}/${id}/totals`, { selectedItemIds: ids });
      if (mine !== turn.current) return;
      counted.current = ids;
      setTotals(next); setSpoken(t("por.totalNow", [money(next.gross)]));
    } catch (e) {
      if (mine !== turn.current) return;
      // Auswahl und Summe dürfen nie auseinanderlaufen
      setChosen(counted.current); showError(e);
    }
    setCalculating(false);
  };
  const hint = q.status === "expired" ? { tone: "warning" as const, text: t(q.estimate ? "por.estimateExpired" : "por.quoteExpired", [day(q.validUntil)]) } : q.status === "superseded" ? { tone: "info" as const, text: t(q.estimate ? "por.estimateSuperseded" : "por.quoteSuperseded") }
    : q.status === "sent" && !q.decidable ? { tone: "info" as const, text: t("por.quoteNoRight") } : undefined;
  const reduced = totals.discount !== "0.00";
  const sums: Sum[] = [
    ...(reduced ? [[t("por.subtotal"), money(totals.subtotal)], [`${t("por.discount")} (${percent(q.discountPercent)})`, negativeMoney(totals.discount)]] as Sum[] : []),
    ...(q.smallBusiness ? [] : [[t("por.net"), money(totals.net)]] as Sum[]), ...totals.taxes.map((x): Sum => [taxLabel(x.rate, x.net), money(x.tax)]), [t(q.estimate ? "por.estimateGross" : "por.gross"), money(totals.gross), "quote--gross"],
  ];
  const names = q.items.filter((i) => chosen.includes(i.id)).map((i) => i.name), optional = q.items.some((i) => i.optional);

  return <>
    <Back to="#/quotes">{t("por.backToQuotes")}</Back>
    <div className="nx-head"><div><h1>{q.title}</h1><Meta><Status id="quote--status" {...quoteStatus(q.status, q.decidable)}/>{q.estimate && <Muted>{t("por.estimate")}</Muted>}<Muted>{q.number}</Muted>{q.status === "sent" && <Muted>{t("por.validUntil", [day(q.validUntil)])}</Muted>}</Meta></div>
      <Button kind="tertiary" renderIcon={DocumentPdf} onClick={() => { openTab(`${Q}/${id}/pdf`); }}>{t(q.estimate ? "por.do.viewEstimate" : "por.do.viewQuote")}</Button></div>
    {q.estimate && q.status === "sent" && <Note tone="info">{t("por.estimateHint")}</Note>}
    {hint && <Note tone={hint.tone}>{hint.text}</Note>}
    {q.decision && <Card title={t("por.yourDecision")}><strong id="quote--decided">{t(q.decision.decision === "accept" ? "por.acceptedBy" : "por.rejectedBy", [q.decision.name, dateTime(q.decision.at)])}</strong><Prose>{q.decision.note}</Prose>{q.signed && <Actions><Button kind="tertiary" renderIcon={DocumentPdf} onClick={() => { openTab(`${Q}/${id}/signed.pdf`); }}>{t("por.do.viewSigned")}</Button></Actions>}</Card>}
    <div className="nx-columns">
      <div className="nx-stack">
        <Prose>{q.intro}</Prose>
        <Card><List title={t("por.scope")} items={q.items}>{(i) => <span className="nx-split"><span>
          {i.optional ? <Checkbox id={`option-${i.id}`} labelText={i.name} checked={chosen.includes(i.id)} disabled={!q.decidable} aria-description={t("por.optionalItem")} onChange={(_, { checked }) => void select(i.id, checked)}/> : <strong>{i.name}</strong>}
          <Prose>{i.description}</Prose>{i.bundle && <Muted>{`${t("por.partOf")} ${i.bundle}`}</Muted>}{i.kind === "item" && <Muted>{calculation(i.quantity, i.unit, i.unitPrice, i.discountPercent)}</Muted>}
        </span>{i.kind === "item" && <span className="nx-amount"><strong>{money(i.net)}</strong>{i.optional && <Muted>{t("por.optional")}</Muted>}</span>}</span>}</List></Card>
        <Prose>{q.closing}</Prose>
        <Facts row items={[[t(q.estimate ? "por.estimateDate" : "por.quoteDate"), day(q.documentDate)], [t("por.deliveryDate"), q.deliveryDate && day(q.deliveryDate)], [t("por.yourReference"), q.customerReference], [t("por.contact"), q.contact]]}/>
      </div>
      <div className="nx-sticky"><Card title={t("por.total")}>
        <Sums items={sums} busy={calculating}/>
        <span className="cds--visually-hidden" role="status">{spoken}</span>
        {q.smallBusiness && <Muted>{t("por.smallBusiness")}</Muted>}
        {q.decidable && optional && <Muted>{t("por.optionalHint")}</Muted>}
        {q.decidable && !q.acceptable && <Note tone="info">{t("por.consumerAccept")}</Note>}
        {q.decidable && <Actions>{q.acceptable && <Button renderIcon={Checkmark} disabled={calculating} onClick={() => { setDeciding("accept"); }}>{t(q.estimate ? "por.do.acceptEstimate" : "por.do.acceptQuote")}</Button>}<Button kind="tertiary" onClick={() => { setDeciding("reject"); }}>{t("por.do.reject")}</Button></Actions>}
        {may("ticket.create") && <Button kind="ghost" renderIcon={Chat} onClick={() => { askFor(t(q.estimate ? "por.ask.estimate" : "por.ask.quote", [q.number, q.title])); }}>{t(q.estimate ? "por.do.askEstimate" : "por.do.askQuote")}</Button>}
      </Card></div>
    </div>
    {deciding && <Decision decision={deciding} quote={q} gross={totals.gross} onClose={() => { setDeciding(undefined); }} reload={reload}
      chosen={names.length ? t("por.withOptions", [names.join(", ")]) : t(optional ? "por.withoutOptions" : "por.asOffered")}
      send={(body) => request("POST", `${Q}/${id}/decision`, { ...body, decision: deciding, sha256: q.sha256, selectedItemIds: deciding === "accept" ? chosen : [] })}/>}
  </>;
}

function Decision({ decision, quote, gross, chosen, send, onClose, reload }: { decision: "accept" | "reject"; quote: Data; gross: string; chosen: string; send: (body: object) => Promise<unknown>; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ name: session().displayName, note: "" }), pad = useRef<Signature>(null);
  const accept = decision === "accept", title = quote.estimate ? t(accept ? "por.do.acceptEstimate" : "por.do.rejectEstimate") : t(accept ? "por.do.acceptQuote" : "por.do.rejectQuote");
  const submit = async () => {
    if (form.missing(["name"])) return;
    let conflict = false;
    const done = await form.submit(async () => { const signature = pad.current?.image(); try { await send({ ...form.values, ...(signature ? { signature } : {}) }); } catch (e) { conflict = e instanceof ApiError && e.status === 409; throw e; } });
    // Inzwischen entschieden, abgelaufen oder ersetzt: den neuen Stand zeigen
    if (!done && !conflict) return;
    onClose();
    if (done) announce(t(accept ? "por.done.quoteAccepted" : quote.estimate ? "por.done.estimateRejected" : "por.done.quoteRejected"));
    await reload();
  };
  return <Dialog title={title} action={accept && quote.consumer ? t("por.do.orderPaid") : title} danger={!accept} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{quote.estimate ? t(accept ? "por.acceptEstimateMeaning" : "por.rejectEstimateMeaning", [quote.number]) : t(accept ? "por.acceptMeaning" : "por.rejectMeaning", [quote.number])}</p>
    {accept && quote.consumer && <p>{t("por.withdrawal")}</p>}
    {accept && <div className="nx-hint"><Sums items={[[t(quote.estimate ? "por.estimateGross" : "por.gross"), money(gross), "quote--decisionGross"]]}/><p>{chosen}</p></div>}
    <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200}/>
    <LongText {...form.bind("note")} label={t(accept ? "por.note" : "por.rejectWhy")} rows={3} maxLength={2000}/>
    {accept && <SignatureField ref={pad}/>}
    <div><Muted>{t("por.checksum")}</Muted><code id="quote--checksum" className="nx-code">{quote.sha256}</code></div>
  </Dialog>;
}
