import { Button } from "@carbon/react";
import { Chat, DocumentPdf, Download, Receipt } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Actions, Back, Card, Empty, Facts, Head, List, Meta, Muted, Page, Prose, Status } from "../components/base";
import { SearchBox, Show } from "../components/form";
import { Sums, type Sum } from "../components/Sums";
import { calculation, day, iban, money, negativeMoney, payState, percent, period, taxLabel } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { download, openTab } from "../lib/open";
import { askFor, go } from "../lib/routes";
import { may } from "../lib/session";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const I = "/api/v1/portal/invoices", OPEN = ["open", "partial", "overdue"];
interface Row { id: string; number: string; title: string; kind: string; date: string; dueOn: string; state: string; gross: string; open: string }
interface OpenItem { invoiceId: string | null; number: string; date: string; dueOn: string; state: string; open: string }

export function InvoicesPage({ query }: PageProps) {
  const show = ["open", "done"].includes(query.show ?? "") ? query.show! : "all", q = query.q ?? "", narrowed = show !== "all" || q !== "";
  const page = usePage(async () => {
    const [first, open] = await Promise.all([firstPage<Row>(I, narrowed), request<{ total: string; overdue: string; value: OpenItem[] }>("GET", "/api/v1/portal/open-items")]);
    return { ...first, open };
  }, { key: String(narrowed) });
  const filter = (values: { show?: string; q?: string }) => { const f = { show, q, ...values }; go("invoices", { show: f.show === "all" ? "" : f.show, q: f.q }, true); };
  return <Page page={page}>{(m) => {
    const { value, open } = m;
    const shown = value.filter((i) => (show === "all" || (show === "done") === (i.state === "settled")) && [i.number, i.title].join(" ").toLowerCase().includes(q.toLowerCase()));
    // Guthaben ohne Beleg, etwa aus einer Überzahlung, stünde sonst nur in der Summe
    const credits = open.value.filter((o) => !o.invoiceId), next = open.value.find((o) => o.state === "open" || o.state === "partial")?.dueOn;
    if (!value.length && !open.value.length) return <><Head title={t("por.title.invoices")}/><Empty icon={Receipt} title={t("por.noInvoices")} text={t("por.noInvoicesText")}/></>;
    return <>
      <Head title={t("por.title.invoices")}>{open.value.length > 0 && <Button kind="tertiary" renderIcon={DocumentPdf} onClick={() => { openTab("/api/v1/portal/open-items/pdf"); }}>{t("por.do.statementPdf")}</Button>}</Head>
      <Card><div className="nx-figures"><Facts row items={[[t("por.openTotal"), money(open.total), "invoices--total"], [t("por.overdueTotal"), <span key="o" className={open.overdue === "0.00" ? undefined : "nx-bad"}>{money(open.overdue)}</span>, "invoices--overdue"], [t("por.nextDue"), next && day(next)]]}/></div></Card>
      {credits.length > 0 && <Card><List title={t("por.credits")} items={credits}>{(c) => <span className="nx-split"><span><strong>{c.number}</strong><Muted>{day(c.date)}</Muted></span><strong className="nx-amount">{money(c.open)}</strong></span>}</List><Muted>{t("por.creditsText")}</Muted></Card>}
      <div className="nx-filter">
        <SearchBox value={q} label={t("por.searchInvoices")} onSearch={(v) => { filter({ q: v }); }}/>
        <Show value={show} onValue={(v) => { filter({ show: v }); }} options={[{ id: "all", name: t("por.show.all") }, { id: "open", name: t("por.show.open") }, { id: "done", name: t("por.show.settled") }]}/>
      </div>
      <Card><List key={`${show} ${q}`} label={t("por.title.invoices")} items={shown} grow={25} empty={t(q ? "por.noMatch" : show === "open" ? "por.noOpenInvoices" : "por.noInvoices")} to={(i) => `#/invoices/${i.id}`}>
        {(i) => <span className="nx-split"><span><strong>{i.title || i.number}</strong><Meta><Status {...payState(i.state)}/>{i.kind !== "invoice" && <Muted>{lookup("por.invoiceKind.", i.kind)}</Muted>}<Muted>{i.number}</Muted><Muted>{OPEN.includes(i.state) ? `${t("por.dueOn")} ${day(i.dueOn)}` : day(i.date)}</Muted></Meta></span>
          <span className="nx-amount"><strong>{money(i.gross)}</strong>{i.open !== "0.00" && i.open !== i.gross && <Muted>{`${t("por.stillOpen")} ${money(i.open)}`}</Muted>}</span></span>}
      </List><More page={page} url={I} data={m}/></Card>
    </>;
  }}</Page>;
}

interface Data {
  number: string; title: string; kind: string; state: string; format: string; open: string; gross: string; net: string; discountTotal: string; date: string; dueOn: string | null; serviceFrom: string | null; serviceTo: string | null; hasPdf: boolean; hasXml: boolean;
  paymentMethod: string; discountOn: string | null; discountPercent: string; corrects: string | null; correctsId: string | null; corrections: { id: string; number: string; kind: string }[]; taxes: { rate: string; base: string; tax: string }[];
  items: { name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; serviceFrom: string | null; serviceTo: string | null; taxNote: string; net: string }[];
  bank: { holder: string; iban: string; bic: string } | null; payments: { kind: string; paidOn: string; discount: string; amount: string }[];
}
function payText(i: Data) {
  if (!OPEN.includes(i.state)) return i.state === "credit" ? t("por.pay.credit") : "";
  const amount = money(i.open), due = day(i.dueOn);
  if (i.paymentMethod === "card") return t("por.pay.card", [amount]);
  if (i.paymentMethod === "direct_debit") return t("por.pay.debit", [amount, due]);
  return [t(i.state === "overdue" ? "por.pay.overdue" : "por.pay.transfer", [amount, due]), i.discountOn && t("por.pay.discount", [day(i.discountOn), percent(i.discountPercent)])].filter(Boolean).join(" ");
}

export function InvoicePage({ id }: PageProps) {
  const page = usePage(() => request<Data>("GET", `${I}/${id}`), { id, title: (i) => i.number });
  return <Page page={page}>{(i) => {
    const pay = payText(i);
    return <>
      <Back to="#/invoices">{t("por.backToInvoices")}</Back>
      <div className="nx-head"><div><h1>{`${lookup("por.invoiceKind.", i.kind)} ${i.number}`}</h1><Meta><Status id="invoice--status" {...payState(i.state)}/>{i.title && <Muted>{i.title}</Muted>}</Meta></div>
        <Actions>{i.hasPdf && <Button renderIcon={DocumentPdf} onClick={() => { openTab(`${I}/${id}/pdf`); }}>{t("por.do.invoicePdf")}</Button>}{i.hasXml && <Button kind="tertiary" renderIcon={Download} onClick={() => { download(`${I}/${id}/xml`); }}>{t("por.do.invoiceXml")}</Button>}</Actions></div>
      {i.hasXml && ["xrechnung", "xrechnung_ubl", "zugferd"].includes(i.format) && <Muted id="invoice--formatHint">{t(`por.format.${i.format}`)}</Muted>}
      {i.corrects && <div className="nx-hint"><p>{t(i.kind === "cancellation" ? "por.cancels" : "por.corrects")} <a className="cds--link" href={`#/invoices/${i.correctsId}`}>{i.corrects}</a></p></div>}
      {i.corrections.length > 0 && <div className="nx-hint"><p>{t("por.correctedBy")}</p><ul>{i.corrections.map((c) => <li key={c.id}><a className="cds--link" href={`#/invoices/${c.id}`}>{`${lookup("por.invoiceKind.", c.kind)} ${c.number}`}</a></li>)}</ul></div>}
      <Card><Facts row items={[[t("por.invoiceDate"), day(i.date)], [t("por.servicePeriod"), period(i.serviceFrom, i.serviceTo)], [t("por.dueDate"), i.dueOn && !["settled", "credit"].includes(i.state) && day(i.dueOn)], [t("por.gross"), <strong key="g">{money(i.gross)}</strong>], [t("por.stillOpen"), <strong key="o">{money(i.open)}</strong>, "invoice--open"]]}/></Card>
      <div className="nx-columns">
        <Card><List title={t("por.positions")} items={i.items}>{(x) => <span className="nx-split"><span><strong>{x.name}</strong><Prose>{x.description}</Prose><Muted>{calculation(x.quantity, x.unit, x.unitPrice, x.discountPercent)}</Muted>{x.serviceFrom && <Muted>{period(x.serviceFrom, x.serviceTo)}</Muted>}{x.taxNote && <Muted>{x.taxNote}</Muted>}</span><strong className="nx-amount">{money(x.net)}</strong></span>}</List>
          <Sums items={[...(i.discountTotal !== "0.00" ? [[t("por.discount"), negativeMoney(i.discountTotal)] as Sum] : []), [t("por.net"), money(i.net)], ...i.taxes.map((x): Sum => [taxLabel(x.rate, x.base), money(x.tax)]), [t("por.gross"), money(i.gross)]]}/></Card>
        <div className="nx-stack">
          {pay && <Card title={t("por.howToPay")}><p>{pay}</p>{i.bank && i.paymentMethod === "transfer" && <Facts items={[[t("por.payee"), i.bank.holder], ["IBAN", iban(i.bank.iban)], ["BIC", i.bank.bic], [t("por.paymentReference"), i.number]]}/>}</Card>}
          <Card><List title={t("por.payments")} items={i.payments} empty={t("por.noPayments")}>{(p) => <span className="nx-split"><span><strong>{lookup("por.paymentKind.", p.kind)}</strong><Muted>{day(p.paidOn)}</Muted>{p.discount !== "0.00" && <Muted>{`${t("por.cashDiscount")} ${money(p.discount)}`}</Muted>}</span><strong className="nx-amount">{money(p.amount)}</strong></span>}</List></Card>
          {may("ticket.create") && <Button kind="ghost" renderIcon={Chat} onClick={() => { askFor(t("por.ask.invoice", [i.number])); }}>{t("por.do.askInvoice")}</Button>}
        </div>
      </div>
    </>;
  }}</Page>;
}
