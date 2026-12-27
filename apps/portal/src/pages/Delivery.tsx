import { Button, Loading } from "@carbon/react";
import { Delivery } from "@carbon/icons-react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useCallback, useEffect, useRef, useState } from "react";
import { Actions, Card, List, Meta, Muted, Note } from "../components/base";
import { LongText, TextField } from "../components/form";
import { LegalLinks } from "../components/LegalLinks";
import { MaintenanceStrip } from "../components/Maintenance";
import { messageOf } from "../lib/feedback";
import { day, decimal } from "../lib/format";
import { t } from "../lib/i18n";
import { useForm } from "../lib/useForm";

const S = "/api/v1/supplier-notice";
interface Item { id: string; position: number; supplierNumber: string; name: string; unit: string; quantity: string; free: string }
interface Data { company: string; phone: string; email: string; number: string; orderDate: string; expectedOn: string | null; open: boolean; items: Item[]; reported: { number: string; expectedOn: string | null; supplierNote: string; trackingNumber: string; received: boolean }[] }
/** „2,5“ wie „2.5“; leer heißt: kommt nicht mit */
const quantity = (text: string) => { const v = text.trim().replace(",", "."); return v === "" ? "0" : /^\d{1,9}(\.\d{1,3})?$/.test(v) ? v : null; };
const plain = (text: string) => decimal(text).replace(/\./g, "");

/** Lieferant meldet eine Lieferung zur Bestellung, ohne Anmeldung. Das Geheimnis des Links geht nur im Rumpf an den Server. */
export function DeliveryPage({ token }: { token: string }) {
  const [data, setData] = useState<Data>(), [failed, setFailed] = useState(""), [sent, setSent] = useState("");
  const load = useCallback(async () => {
    try { setData(await request<Data>("POST", `${S}/open`, { token })); setFailed(""); } catch (e) { setFailed(e instanceof ApiError && e.code === "LINK_INVALID" ? t("por.sign.invalid") : messageOf(e)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { document.title = data ? `${data.number} · ${data.company}` : t("por.appTitle"); }, [data]);
  return <main className="nx-page nx-narrow"><MaintenanceStrip/>
    {failed ? <Card><h1>{t("por.appTitle")}</h1><Note tone="error">{failed}</Note></Card> : data ? <>
      <div className="nx-head"><div><Muted>{t("por.dlv.for", [data.company])}</Muted><h1>{t("por.dlv.title", [data.number])}</h1><Meta><span>{t("por.dlv.ordered", [day(data.orderDate)])}</span>{data.expectedOn && <Muted>{t("por.dlv.wanted", [day(data.expectedOn)])}</Muted>}</Meta></div></div>
      {sent && <Note tone="success">{t("por.dlv.sent", [sent])}</Note>}
      {!data.open ? <Note tone="info">{t("por.dlv.closed")}</Note> : data.items.length ? <Report key={data.reported.length} token={token} data={data} done={async (number) => { setSent(number); await load(); window.scrollTo(0, 0); }}/> : <Note tone="info">{t("por.dlv.all")}</Note>}
      {data.reported.length > 0 && <Card><List title={t("por.dlv.reported")} items={data.reported.map((r) => ({ ...r, id: r.number }))}>{(r) => <span className="nx-split"><span><strong>{r.expectedOn ? day(r.expectedOn) : "–"}</strong><Muted>{[r.supplierNote, r.trackingNumber].filter(Boolean).join(", ") || r.number}</Muted></span><Muted>{t(r.received ? "por.dlv.received" : "por.dlv.waiting")}</Muted></span>}</List></Card>}
      {(data.phone || data.email) && <Muted>{t("por.sign.contact", [[data.phone, data.email].filter(Boolean).join(", ")])}</Muted>}
    </> : <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}

function Report({ token, data, done }: { token: string; data: Data; done: (number: string) => Promise<void> }) {
  const form = useForm<Record<string, string>>({ expectedOn: "", supplierNote: "", carrier: "", trackingNumber: "", packages: "", note: "", ...Object.fromEntries(data.items.map((i) => [i.id, plain(i.free)])) });
  // Bleibt bei einem zweiten Versuch gleich, damit eine verlorene Antwort keine zweite Lieferung erzeugt
  const reportId = useRef(crypto.randomUUID());
  const send = async () => {
    if (form.missing(["expectedOn"])) return;
    const items: { orderItemId: string; quantity: string }[] = [];
    for (const i of data.items) {
      const q = quantity(form.values[i.id] ?? "");
      if (q === null || Number(q) > Number(i.free)) { form.fail(i.id, t("por.dlv.quantityWrong", [decimal(i.free)])); return; }
      if (Number(q) > 0) items.push({ orderItemId: i.id, quantity: q });
    }
    if (!items.length) { form.fail(data.items[0]!.id, t("por.dlv.nothing")); return; }
    const { supplierNote, carrier, trackingNumber, note, expectedOn } = form.values, packages = /^[1-9]\d{0,3}$/.test(form.values.packages!.trim()) ? Number(form.values.packages) : null;
    if (form.values.packages!.trim() && !packages) { form.fail("packages", t("por.dlv.packagesWrong")); return; }
    let number = "";
    if (await form.submit(async () => { ({ number } = await request<{ number: string }>("POST", `${S}/report`, { token, reportId: reportId.current, expectedOn, supplierNote, carrier, trackingNumber, packages, note, items })); })) await done(number);
  };
  return <Card title={t("por.dlv.report")}>
    <TextField {...form.bind("expectedOn")} type="date" label={t("por.dlv.day")} required/>
    <p>{t("por.dlv.quantityHint")}</p>
    {data.items.map((i) => <TextField key={i.id} {...form.bind(i.id)} label={`${i.position}. ${i.name}${i.supplierNumber ? ` (${i.supplierNumber})` : ""}: ${t("por.dlv.quantity", [decimal(i.free), i.unit])}`}/>)}
    <TextField {...form.bind("supplierNote")} label={t("por.dlv.note")} maxLength={100}/>
    <TextField {...form.bind("carrier")} label={t("por.dlv.carrier")} maxLength={100}/>
    <TextField {...form.bind("trackingNumber")} label={t("por.dlv.tracking")} maxLength={100}/>
    <TextField {...form.bind("packages")} label={t("por.dlv.packages")} inputMode="numeric" maxLength={4}/>
    <LongText {...form.bind("note")} label={t("por.note")} rows={3} maxLength={500}/>
    <Actions><Button renderIcon={Delivery} disabled={form.busy} onClick={() => void send()}>{t("por.dlv.send")}</Button></Actions>
  </Card>;
}
