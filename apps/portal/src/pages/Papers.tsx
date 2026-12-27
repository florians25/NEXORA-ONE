import { Button } from "@carbon/react";
import { DeliveryTruck, Document, DocumentPdf, Download } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useState } from "react";
import { Card, Empty, Head, List, Meta, Muted, Page, Status } from "../components/base";
import { fileIcon } from "../components/Files";
import { SearchBox } from "../components/form";
import { dateTime, day, quantity, size } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { download, openTab } from "../lib/open";
import { go } from "../lib/routes";
import { firstPage, More } from "../lib/paging";
import { usePage, type PageProps } from "../lib/usePage";

const L = "/api/v1/portal/deliveries", D = "/api/v1/portal/documents";
interface Delivery {
  id: string; number: string; kind: string; deliveredOn: string; orderNumber: string | null; customerReference: string | null; carrier: string; trackingNumber: string; receiver: string | null; handedOverAt: string | null;
  items: { name: string; orderNumber: string | null; quantity: string; unit: string; serials: string[] }[];
}
interface Outstanding { number: string; title: string; customerReference: string | null; expectedOn: string | null; items: { name: string; unit: string; ordered: string; open: string }[] }
/** Sammellieferung: Jede Position nennt ihren Auftrag */
const several = (d: Delivery) => new Set(d.items.map((i) => i.orderNumber)).size > 1;
const text = (d: Delivery) => [d.number, d.orderNumber, d.customerReference, d.trackingNumber, ...d.items.flatMap((i) => [i.name, ...i.serials])].join(" ").toLowerCase();

interface Deliveries { value: Delivery[]; more: boolean; outstanding: Outstanding[] }
export function DeliveriesPage() {
  const [q, setQ] = useState("");
  const page = usePage(() => firstPage<Delivery, Deliveries>(L, q !== ""), { key: String(q !== "") });
  const reference = (value: string | null) => value && <Muted>{`${t("por.yourReference")}: ${value}`}</Muted>;
  return <Page page={page}>{({ value, more, outstanding }) => <>
    <Head title={t("por.title.deliveries")}/>
    {!value.length && !outstanding.length && <Empty icon={DeliveryTruck} title={t("por.noDeliveries")} text={t("por.noDeliveriesText")}/>}
    {outstanding.length > 0 && <Card><List title={t("por.outstanding")} items={outstanding}>{(o) => <><strong>{o.title || o.number}</strong><Meta><Muted>{o.number}</Muted>{reference(o.customerReference)}{o.expectedOn && <Muted>{`${t("por.expectedOn")} ${day(o.expectedOn)}`}</Muted>}</Meta>
      {o.items.map((i, n) => <span key={n}>{t("por.openOf", [quantity(i.open), quantity(i.ordered, i.unit), i.name])}</span>)}</>}</List></Card>}
    {value.length > 0 && <>
      <SearchBox value={q} onSearch={setQ} label={t("por.searchDeliveries")}/>
      <Card><List title={t("por.delivered")} items={value.filter((d) => text(d).includes(q.toLowerCase()))} empty={t("por.noMatch")} tools={(d) => <Button kind="tertiary" size="md" renderIcon={DocumentPdf} aria-description={t("por.newTab")} onClick={() => { openTab(`${L}/${d.id}/pdf`); }}>{t("por.deliveryNote")}</Button>}>
        {(d) => <><strong>{d.number}</strong><Meta><Status text={lookup("por.deliveryKind.", d.kind)} tone={d.kind === "return" ? "warning" : "success"}/><Muted>{day(d.deliveredOn)}</Muted>{d.orderNumber && <Muted>{`${t("por.order")} ${d.orderNumber}`}</Muted>}{reference(d.customerReference)}</Meta>
          {d.items.map((i, n) => <div key={n}>{`${quantity(i.quantity, i.unit)} ${i.name}`}{several(d) && <><br/><Muted>{`${t("por.order")} ${i.orderNumber ?? ""}`}</Muted></>}{i.serials.length > 0 && <><br/><Muted>{`${t("por.device.serial")}: ${i.serials.join(", ")}`}</Muted></>}</div>)}
          {(d.carrier || d.trackingNumber) && <Muted>{`${t("por.shipment")} ${d.carrier} ${d.trackingNumber}`}</Muted>}{d.receiver && <Muted>{`${t("por.receivedBy")} ${d.receiver}, ${dateTime(d.handedOverAt)}`}</Muted>}</>}
      </List><More page={page} url={L} data={{ value, more }}/></Card>
    </>}
  </>}</Page>;
}

interface Shared { source: string; id: string; number: string; title: string; className: string; documentDate: string; fileName: string; mimeType: string; size: number }
/** Freigegebene Dateien des eigenen Unternehmens; die Suche läuft auf dem Server und umfasst den Text der Dateien. */
export function DocumentsPage({ query }: PageProps) {
  const q = query.q ?? "";
  const page = usePage(async () => (await request<{ value: Shared[] }>("GET", q ? `${D}?q=${encodeURIComponent(q)}` : D)).value, { key: q });
  return <Page page={page}>{(value) => <>
    <Head title={t("por.title.documents")}/>
    {!value.length && !q ? <Empty icon={Document} title={t("por.noDocuments")} text={t("por.noDocumentsText")}/> : <>
      <SearchBox value={q} label={t("por.searchDocuments")} onSearch={(v) => { go("documents", { q: v }); }}/>
      <Card><List title={`${t("por.sharedFiles")} (${value.length})`} items={value} grow={50} empty={t("por.noMatch")} icon={(f) => fileIcon(f.mimeType)} tools={(f) => <Button kind="tertiary" size="md" renderIcon={Download} title={f.fileName} onClick={() => { download(`${D}/${f.source}/${f.id}/content`); }}>{t("por.download")}</Button>}>
        {(f) => <><strong>{f.title || f.fileName}</strong><Meta><Muted>{f.className}</Muted>{f.number && <Muted>{f.number}</Muted>}<Muted>{day(f.documentDate)}</Muted><Muted>{size(f.size)}</Muted></Meta></>}
      </List></Card>
    </>}
  </>}</Page>;
}
