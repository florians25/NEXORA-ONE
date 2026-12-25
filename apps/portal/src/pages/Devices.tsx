import { Button } from "@carbon/react";
import { Add, Application, Box, Certificate, Cloud, DocumentPdf, Earth, Gears, Mobile, NetworkEnterprise, Printer, Screen, ServerProxy, type CarbonIconType } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useState } from "react";
import { Actions, Back, Card, Facts, Head, List, Meta, Muted, Page, Status } from "../components/base";
import { Check, Choose, Dialog, LongText, SearchBox, TextField } from "../components/form";
import { announce } from "../lib/feedback";
import { day, money, ticketStatus } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { openTab } from "../lib/open";
import { go } from "../lib/routes";
import { may } from "../lib/session";
import { useForm } from "../lib/useForm";
import { usePage, type PageProps } from "../lib/usePage";

const I = "/api/v1/portal/inventory", GONE = ["lost", "retired", "disposed"];
const ICONS: Record<string, CarbonIconType> = { workstation: Screen, server: ServerProxy, vm: ServerProxy, network: NetworkEnterprise, printer: Printer, mobile: Mobile, cloud_service: Cloud, domain: Earth, certificate: Certificate, software: Application, service: Gears };
interface Row { id: string; name: string; number: string; type: string; status: string; manufacturer: string; model: string; serial: string; inventory: string; site: string | null; room: string; person: string | null }

export function DevicesPage() {
  const page = usePage(async () => (await request<{ value: Row[] }>("GET", I)).value);
  const [q, setQ] = useState(""), [site, setSite] = useState(""), [gone, setGone] = useState(false);
  const text = (d: Row) => [d.name, d.number, lookup("ciType.", d.type), d.manufacturer, d.model, d.serial, d.inventory, d.site, d.room, d.person].join(" ").toLowerCase();
  return <Page page={page}>{(value) => {
    const sites = [...new Set(value.map((d) => d.site).filter((s) => !!s))].sort() as string[];
    const shown = value.filter((d) => (gone || !GONE.includes(d.status)) && (!site || d.site === site) && text(d).includes(q.toLowerCase()));
    return <>
      <Head title={t("por.title.devices")}/>
      <div className="nx-filter">
        <SearchBox value={q} onSearch={setQ} label={t("por.searchDevices")}/>
        {sites.length > 1 && <Choose label={t("por.inv.site")} hideLabel value={site} onValue={setSite} choose={t("por.inv.allSites")} options={sites.map((s) => ({ id: s, name: s }))}/>}
        {value.some((d) => GONE.includes(d.status)) && <Check label={t("por.inv.gone")} checked={gone} onValue={setGone}/>}
      </div>
      <Card><List key={`${q} ${site} ${gone}`} label={t("por.title.devices")} items={shown} grow={100} empty={t("por.noDevices")} icon={(d) => ICONS[d.type] ?? Box} to={(d) => `#/devices/${d.id}`}>
        {(d) => <><strong>{d.name}</strong><Meta><Muted>{lookup("ciType.", d.type)}</Muted><Muted>{d.number}</Muted>{(d.site || d.room) && <Muted>{[d.site, d.room].filter(Boolean).join(", ")}</Muted>}{d.person && <Muted>{d.person}</Muted>}{d.status !== "active" && <Status text={lookup("por.ciStatus.", d.status)} tone={d.status === "lost" ? "error" : "info"}/>}</Meta></>}
      </List></Card>
    </>;
  }}</Page>;
}

interface Ref { ID: string; Name: string }
interface Ticket { ID: string; Number: string; Title: string; Status: string; WaitReason: string | null; UpdatedAt: string }
interface Data extends Omit<Row, "id"> {
  ownership: string; ownershipUntil: string | null; purchasedOn: string | null; warrantyUntil: string | null; expiresOn: string | null; replaceOn: string | null; value: string | null; specs: Record<string, string>;
  protocols: { id: string; number: string; kind: string; person: string; at: string }[];
}

export function DevicePage({ id }: PageProps) {
  const page = usePage(async () => {
    const list = async <T,>(path: string) => (await request<{ value: T[] }>("GET", `/odata/v4/ConfigurationItems(${id})/${path}`)).value;
    const [device, links, relations, dependents] = await Promise.all([
      request<Data>("GET", `${I}/${id}`), may("ticket.read") ? list<{ Ticket: Ticket | null }>("TicketLinks?$expand=Ticket($select=ID,Number,Title,Status,WaitReason,UpdatedAt)&$top=200") : [],
      list<{ Target: Ref | null }>("Relations?$expand=Target($select=ID,Name)"), list<{ Source: Ref | null }>("Dependents?$expand=Source($select=ID,Name)"),
    ]);
    const linked = new Map([...relations.map((r) => r.Target), ...dependents.map((r) => r.Source)].filter((d) => d !== null).map((d) => [d.ID, d]));
    return { device, linked: [...linked.values()], tickets: links.map((l) => l.Ticket).filter((x) => x !== null).sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt)).slice(0, 10) };
  }, { id, title: ({ device }) => device.name });
  const [reporting, setReporting] = useState(false);
  const on = (value: string | null) => value && day(value);
  return <Page page={page}>{({ device: d, linked, tickets }) => <>
    <Back to="#/devices">{t("por.backToDevices")}</Back>
    <Head title={d.name}>{may("ticket.create") && <Actions><Button renderIcon={Add} onClick={() => { go("tickets/new", { device: id }); }}>{t("por.reportDevice")}</Button><Button kind="tertiary" onClick={() => { setReporting(true); }}>{t("por.inv.report")}</Button></Actions>}</Head>
    <Card title={t("por.details")}><Facts row items={[
      [t("por.device.type"), lookup("ciType.", d.type)], [t("por.device.number"), d.number], [t("por.device.status"), lookup("por.ciStatus.", d.status)], [t("por.new.site"), d.site], [t("por.inv.room"), d.room], [t("por.inv.person"), d.person],
      [t("por.device.model"), [d.manufacturer, d.model].filter(Boolean).join(" ")], [t("por.device.serial"), d.serial], [t("por.device.inventory"), d.inventory],
      [t("por.inv.ownership"), d.ownership !== "customer" && [t(`por.inv.own.${d.ownership}`), d.ownershipUntil && t("por.inv.until", [day(d.ownershipUntil)])].filter(Boolean).join(", ")], [t("por.inv.purchased"), on(d.purchasedOn)],
      [t("por.device.warranty"), on(d.warrantyUntil)], [t("por.device.expires"), on(d.expiresOn)], [t("por.inv.replace"), on(d.replaceOn)], [t("por.inv.value"), d.value && money(d.value)],
    ]}/></Card>
    {Object.values(d.specs).some(Boolean) && <Card title={t("por.inv.specs")}><Facts row items={Object.entries(d.specs).map(([key, value]) => [t(`por.inv.spec.${key}`), value])}/></Card>}
    <div className="nx-grid">
      {d.protocols.length > 0 && <Card><List title={t("por.inv.protocols")} items={d.protocols} tools={(x) => <Button kind="tertiary" size="md" renderIcon={DocumentPdf} aria-label={`PDF ${x.number}`} onClick={() => { openTab(`/api/v1/portal/inventory-protocols/${x.id}/pdf`); }}>PDF</Button>}>
        {(x) => <><strong>{t(`por.inv.kind.${x.kind}`, [x.person])}</strong><Muted>{`${day(x.at)} · ${x.number}`}</Muted></>}</List></Card>}
      <Card><List title={t("por.deviceTickets")} items={tickets} empty={t("por.noTickets")} to={(x) => `#/tickets/${x.ID}`}>{(x) => <><strong>{x.Title}</strong><Meta><Status {...ticketStatus(x.Status, x.WaitReason)}/><Muted>{x.Number}</Muted></Meta></>}</List></Card>
      {linked.length > 0 && <Card><List title={t("por.linkedDevices")} items={linked} to={(x) => `#/devices/${x.ID}`}>{(x) => x.Name}</List></Card>}
    </div>
    {reporting && <Report id={id} onClose={() => { setReporting(false); }} reload={page.reload}/>}
  </>}</Page>;
}

/** Eine Meldung ändert das Gerät nicht; das Team prüft sie als Anliegen. */
function Report({ id, onClose, reload }: { id: string; onClose: () => void; reload: () => Promise<void> }) {
  const form = useForm({ kind: "holder", person: "", note: "" }), { kind, person, note } = form.values;
  const submit = async () => {
    if (form.missing(kind === "holder" ? ["person"] : kind === "other" ? ["note"] : [])) return;
    let number = "";
    if (!(await form.submit(async () => { ({ number } = await request<{ number: string }>("POST", `${I}/${id}/report`, { kind, note, ...(kind === "holder" ? { person } : {}) })); }))) return;
    onClose();
    announce(t("por.inv.sent", [number]));
    await reload();
  };
  return <Dialog title={t("por.inv.report")} action={t("por.inv.send")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.inv.reportHint")}</p>
    <Choose {...form.bind("kind")} label={t("por.inv.what")} options={["holder", "lost", "returned", "other"].map((k) => ({ id: k, name: t(`por.inv.report.${k}`) }))}/>
    {kind === "holder" && <TextField {...form.bind("person")} label={t("por.inv.newPerson")} required maxLength={200}/>}
    <LongText {...form.bind("note")} label={t("por.inv.note")} required={kind === "other"} maxLength={5000}/>
  </Dialog>;
}
