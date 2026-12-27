import { Button, ClickableTile } from "@carbon/react";
import { Application, Box, Cloud, DataBase, Earth, Education, Email, Laptop, Password, Phone, Printer, Security, ServerProxy, ShoppingCart, Tools, UserMultiple, type CarbonIconType } from "@carbon/icons-react";
import { visibleKeys, type Choices, type FormField } from "nexora/ui/model/orderForm";
import { ApiError, request } from "nexora/ui/service/Api";
import { useRef, useState } from "react";
import { Actions, Back, Card, Facts, Head, List, Meta, Muted, Note, Page, Status } from "../components/base";
import { Check, Choose, LongText, SearchBox, TextField } from "../components/form";
import { announce } from "../lib/feedback";
import { dateTime, day, duration, price, ticketStatus } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may } from "../lib/session";
import { useForm } from "../lib/useForm";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const C = "/api/v1/catalog";
/** Die Symbolauswahl im Katalog trägt interne Namen (apps/web/webapp/model/catalogIcons.ts); hier das Gegenstück aus Carbon. */
const ICONS: Record<string, CarbonIconType> = {
  product: Box, laptop: Laptop, "it-host": ServerProxy, key: Password, shield: Security, email: Email, phone: Phone, print: Printer, cloud: Cloud, database: DataBase, globe: Earth, group: UserMultiple, wrench: Tools, cart: ShoppingCart, education: Education,
};
type PriceBasis = "net" | "gross" | "final";
const basis = (s: { price: string | null; priceBasis: PriceBasis }) => (s.price && s.priceBasis !== "final" ? t(`por.price.${s.priceBasis}`) : null);
interface Entry { priceBasis: PriceBasis; id: string; name: string; summary: string; category: string | null; icon: string; price: string | null; durationDays: number | null }
interface Order { ticketId: string; serviceName: string; status: string; number: string; orderedBy: string; createdAt: string }

export function CatalogPage() {
  const page = usePage(async () => {
    const [{ services }, orders] = await Promise.all([request<{ services: Entry[] }>("GET", C), firstPage<Order>(`${C}/orders`)]);
    return { services, ...orders };
  });
  const [q, setQ] = useState("");
  const meta = (s: Entry) => [s.category, price(s.price, basis(s)), duration(s.durationDays)].filter(Boolean).join(" · ");
  return <Page page={page}>{({ services, value: orders, more }) => {
    const shown = services.filter((s) => `${s.name} ${s.summary} ${meta(s)}`.toLowerCase().includes(q.toLowerCase()));
    return <>
      <Head title={t("por.title.catalog")}/>
      <p>{t("por.catalogLead")}</p>
      <SearchBox value={q} onSearch={setQ} label={t("por.searchCatalog")}/>
      {shown.length ? <ul className="nx-tiles" role="list" aria-label={t("por.title.catalog")}>{shown.map((s) => { const Icon = ICONS[s.icon.replace("sap-icon://", "")] ?? Application; return <li key={s.id}>
        <ClickableTile href={`#/catalog/${s.id}`}><Icon size={32}/><strong>{s.name}</strong><span>{s.summary}</span><Muted>{meta(s)}</Muted></ClickableTile></li>; })}</ul> : <p>{t("por.noServices")}</p>}
      {orders.length > 0 && <Card><List title={t("por.myOrders")} items={orders} to={(o) => `#/tickets/${o.ticketId}`}>{(o) => <><strong>{o.serviceName}</strong><Meta><Status {...ticketStatus(o.status, null)}/><Muted>{o.number}</Muted><Muted>{o.orderedBy}</Muted><Muted>{dateTime(o.createdAt)}</Muted></Meta></>}</List><More page={page} url={`${C}/orders`} data={{ value: orders, more }}/></Card>}
    </>;
  }}</Page>;
}

interface Service { orderable: boolean; priceBasis: PriceBasis; name: string; summary: string; description: string; durationDays: number | null; price: string | null; priceNote: string; approvalCustomer: boolean; form: FormField[]; formVersion: number }

export function ServicePage({ id }: PageProps) {
  const page = usePage(async () => {
    const [service, choices] = await Promise.all([request<Service>("GET", `${C}/services/${id}`), may("catalog.order") ? request<Choices>("GET", `${C}/choices`) : { sites: [], devices: [] }]);
    return { service, choices };
  }, { id, title: ({ service }) => service.name });
  return <Page page={page} narrow>{({ service: s, choices }) => <>
    <Back to="#/catalog">{t("por.backToCatalog")}</Back>
    <h1>{s.name}</h1>
    <p className="nx-prose">{s.description || s.summary}</p>
    <Facts row items={[[t("por.duration"), duration(s.durationDays)], [t("por.price"), price(s.price, [basis(s), s.priceNote].filter(Boolean).join(" · "))]]}/>
    {s.approvalCustomer && <Note tone="info">{t("por.needsApproval")}</Note>}
    {may("catalog.order") && !s.orderable && <Note tone="info">{t("por.consumerOrder")}</Note>}
    {may("catalog.order") && s.orderable && <OrderForm key={s.formVersion} id={id} service={s} choices={choices} reload={page.reload}/>}
  </>}</Page>;
}

/** Bestellformular aus der Definition des Service; dieselbe Sichtbarkeitsregel gilt auf dem Server. */
function OrderForm({ id, service, choices, reload }: { id: string; service: Service; choices: Choices; reload: () => Promise<void> }) {
  const fields = service.form;
  const form = useForm<Record<string, string>>(Object.fromEntries(fields.map((f) => [f.key, f.type === "boolean" ? "false" : ""])));
  const [note, setNote] = useState(""), [checking, setChecking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { values: v } = form, shown = visibleKeys(fields, v), visible = fields.filter((f) => shown.has(f.key));
  const show = (on: boolean) => { setChecking(on); setTimeout(() => heading.current?.focus()); };
  const optionsOf = (f: FormField) => (f.type === "select" ? f.options.map((o) => ({ id: o, name: o })) : f.type === "ci" ? choices.devices : choices.sites);
  const answer = (f: FormField) => { const value = v[f.key] ?? ""; return (f.type === "boolean" ? t(value === "true" ? "por.yes" : "por.no") : f.type === "ci" || f.type === "site" ? optionsOf(f).find((o) => o.id === value)?.name : f.type === "date" && value ? day(value) : value) || "–"; };

  const input = (f: FormField) => {
    const common = { ...form.bind(f.key), label: f.label, required: f.required, help: f.help || undefined };
    if (f.type === "textarea") return <LongText key={f.key} {...common} rows={4} maxLength={4000}/>;
    if (f.type === "boolean") return <fieldset key={f.key} className="cds--fieldset" data-field={f.key}><legend className="cds--label">{f.label}</legend><Check label={t("por.yes")} checked={v[f.key] === "true"} onValue={(on) => { form.set(f.key, String(on)); }}/>{f.help && <Muted>{f.help}</Muted>}</fieldset>;
    if (f.type === "select" || f.type === "ci" || f.type === "site") return <Choose key={f.key} {...common} choose={t("por.choose")} options={optionsOf(f)}/>;
    return <TextField key={f.key} {...common} type={f.type === "date" ? "date" : "text"} maxLength={f.type === "text" ? 200 : 20}/>;
  };
  const submit = async () => {
    let failed: unknown, ticketId = "";
    const done = await form.submit(async () => {
      try {
        const answers = Object.fromEntries(visible.filter((f) => v[f.key] !== "").map((f) => [f.key, v[f.key]]));
        ({ ticketId } = await request<{ ticketId: string }>("POST", `${C}/services/${id}/orders`, { formVersion: service.formVersion, answers, note }));
      } catch (e) { if (e instanceof ApiError && e.status === 422) setChecking(false); failed = e; throw e; }
    });
    if (done) { announce(t("por.ordered")); go(`tickets/${ticketId}`, {}, true); } else if (failed instanceof ApiError && failed.code === "FORM_CHANGED") await reload();
  };
  return <Card>
    <h2 ref={heading} tabIndex={-1}>{t(checking ? "por.checkOrder" : "por.orderDetails")}</h2>
    {checking ? <>
      <List label={t("por.checkOrder")} items={[...visible.map((f) => ({ label: f.label, value: answer(f) })), ...(note.trim() ? [{ label: t("por.orderNote"), value: note.trim() }] : [])]} empty={t("por.noAnswers")}>{(r) => <><Muted>{r.label}</Muted><span className="nx-prose">{r.value}</span></>}</List>
      <Actions><Button disabled={form.busy} onClick={() => void submit()}>{t("por.submitOrder")}</Button><Button kind="tertiary" onClick={() => { show(false); }}>{t("por.back")}</Button></Actions>
    </> : <>
      {visible.map(input)}
      <LongText label={t("por.orderNote")} value={note} onValue={setNote} rows={3} maxLength={2000}/>
      <Actions><Button onClick={() => { if (!form.missing(visible.filter((f) => f.required).map((f) => f.key))) show(true); }}>{t("por.checkOrder")}</Button></Actions>
    </>}
  </Card>;
}
