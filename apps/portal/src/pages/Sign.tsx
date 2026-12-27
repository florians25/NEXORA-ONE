import { Button, Checkbox, Loading } from "@carbon/react";
import { Checkmark, DocumentPdf } from "@carbon/icons-react";
import { ApiError, request, requestFile } from "nexora/ui/service/Api";
import { useCallback, useEffect, useRef, useState } from "react";
import { Actions, Card, List, Meta, Muted, Note, Prose } from "../components/base";
import { Dialog, LongText, TextField } from "../components/form";
import { LegalLinks } from "../components/LegalLinks";
import { SignatureField, type Signature } from "../components/SignaturePad";
import { Sums } from "../components/Sums";
import { MaintenanceStrip } from "../components/Maintenance";
import { messageOf, run } from "../lib/feedback";
import { day, decimal, money } from "../lib/format";
import { t } from "../lib/i18n";
import { save } from "../lib/open";
import { useForm } from "../lib/useForm";

const S = "/api/v1/sign";
interface Item { id: string; name: string; description: string; quantity: string; unit: string; net: string; optional: boolean }
interface Sum { net: string; tax: string; gross: string }
interface Data extends Sum { company: string; phone: string; email: string; state: "open" | "signed" | "declined" | "expired" | "closed"; name: string; document: string; number: string; title: string; validUntil: string; sha256: string; items: Item[] }

/** Dokument ansehen, unterschreiben oder ablehnen, ohne Anmeldung. Das Geheimnis des Links geht nur im Rumpf an den Server. */
export function SignPage({ token }: { token: string }) {
  const [data, setData] = useState<Data>(), [failed, setFailed] = useState("");
  const load = useCallback(async () => {
    try { setData(await request<Data>("POST", `${S}/open`, { token })); setFailed(""); } catch (e) { setFailed(e instanceof ApiError && e.code === "LINK_INVALID" ? t("por.sign.invalid") : messageOf(e)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { document.title = data ? `${data.number} · ${data.company}` : t("por.appTitle"); }, [data]);
  return <main className="nx-page nx-narrow"><MaintenanceStrip/>
    {failed ? <Card><h1>{t("por.appTitle")}</h1><Note tone="error">{failed}</Note></Card> : data ? <Paper token={token} data={data} reload={load}/> : <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}

function Paper({ token, data: d, reload }: { token: string; data: Data; reload: () => Promise<void> }) {
  const form = useForm({ name: d.name, note: "" }), pad = useRef<Signature>(null);
  const [chosen, setChosen] = useState<string[]>([]), [sum, setSum] = useState<Sum>(d), [counting, setCounting] = useState(false), [missing, setMissing] = useState(false), [declining, setDeclining] = useState(false);
  const turn = useRef(0), counted = useRef<string[]>([]), open = d.state === "open", type = t(d.document === "Angebot" ? "por.sign.quote" : "por.sign.estimate");
  const pick = async (id: string, on: boolean) => {
    const mine = ++turn.current, ids = d.items.filter((i) => i.optional && (i.id === id ? on : chosen.includes(i.id))).map((i) => i.id);
    setChosen(ids); setCounting(true);
    const ok = await run(async () => { const next = await request<Sum>("POST", `${S}/total`, { token, selectedItemIds: ids }); if (mine === turn.current) { counted.current = ids; setSum(next); } });
    if (mine !== turn.current) return;
    // Auswahl und Summe dürfen nie auseinanderlaufen
    if (!ok) setChosen(counted.current);
    setCounting(false);
  };
  const send = async (decision: "accept" | "reject") => {
    const signature = decision === "accept" ? pad.current?.image() : undefined;
    setMissing(decision === "accept" && !signature);
    if (form.missing(["name"]) || (decision === "accept" && !signature)) return;
    if (!(await form.submit(() => request("POST", `${S}/decision`, { token, decision, name: form.values.name, note: form.values.note, sha256: d.sha256, ...(signature ? { signature, selectedItemIds: chosen } : {}) })))) return;
    setDeclining(false);
    await reload();
    window.scrollTo(0, 0);
  };
  const pdf = <Button id="sign--pdf" kind="tertiary" renderIcon={DocumentPdf} onClick={() => void run(async () => { save(await requestFile(`${S}/document`, { token }), `${d.number}.pdf`); })}>{t(d.state === "signed" ? "por.do.viewSigned" : "por.sign.download")}</Button>;
  return <>
    <div className="nx-head"><div><Muted>{t("por.sign.from", [d.company])}</Muted><h1>{`${type} ${d.number}`}</h1><Meta><span>{d.title}</span>{open && <Muted>{t("por.validUntil", [day(d.validUntil)])}</Muted>}</Meta></div>{d.state !== "closed" && pdf}</div>
    {d.state === "signed" ? <><Note tone="success">{t("por.sign.signed")}</Note><p>{t("por.sign.signedText")}</p></> : !open && <Note tone="info">{t(`por.sign.${d.state}`)}</Note>}
    {(open || d.state === "expired") && <Card>
      <List title={t("por.sign.positions")} items={d.items}>{(i) => <span className="nx-split"><span>
        {i.optional && open ? <Checkbox id={`option-${i.id}`} labelText={i.name} checked={chosen.includes(i.id)} aria-description={t("por.optionalItem")} onChange={(_, { checked }) => void pick(i.id, checked)}/> : <strong>{i.name}</strong>}
        <Prose>{i.description}</Prose><Muted>{`${decimal(i.quantity)} ${i.unit}`}</Muted></span>
        <span className="nx-amount"><strong>{money(i.net)}</strong>{i.optional && <Muted>{t("por.optional")}</Muted>}</span></span>}</List>
      <Sums items={[[t("por.net"), money(sum.net)], [t("por.estimate.tax"), money(sum.tax)], [t(d.document === "Angebot" ? "por.gross" : "por.estimateGross"), money(sum.gross), "sign--gross"]]} busy={counting}/>
    </Card>}
    {open && <Card title={t("por.sign.do")}>
      <p>{t("por.sign.meaning", [d.company])}</p>
      <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200} autoComplete="name"/>
      <SignatureField ref={pad} required error={missing ? t("por.sign.missing") : undefined}/>
      <Actions><Button renderIcon={Checkmark} disabled={form.busy || counting} onClick={() => void send("accept")}>{t("por.sign.do")}</Button><Button kind="ghost" disabled={form.busy} onClick={() => { setDeclining(true); }}>{t("por.sign.decline")}</Button></Actions>
    </Card>}
    {(d.phone || d.email) && <Muted>{t("por.sign.contact", [[d.phone, d.email].filter(Boolean).join(", ")])}</Muted>}
    {declining && <Dialog title={t("por.sign.decline")} action={t("por.sign.decline")} danger busy={form.busy} onClose={() => { setDeclining(false); }} onAction={() => void send("reject")}>
      <p>{t("por.sign.declineText", [`${type} ${d.number}`])}</p>
      <TextField {...form.bind("name")} label={t("por.name")} required maxLength={200}/>
      <LongText {...form.bind("note")} label={t("por.rejectWhy")} rows={3} maxLength={2000}/>
    </Dialog>}
  </>;
}
