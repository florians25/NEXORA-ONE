import { Button, CodeSnippet, Loading } from "@carbon/react";
import { Email } from "@carbon/icons-react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useCallback, useEffect, useState } from "react";
import { Card, Muted, Note } from "../components/base";
import { Dialog, TextField } from "../components/form";
import { LegalLinks } from "../components/LegalLinks";
import { MaintenanceStrip } from "../components/Maintenance";
import { StatusOverview, type Overview } from "../components/StatusView";
import { messageOf } from "../lib/feedback";
import { dateTime } from "../lib/format";
import { t } from "../lib/i18n";
import Localization from "../lib/localization";
import { useForm } from "../lib/useForm";

type Data = Overview & { company: string; checkedAt: string; subscribe: boolean };

/** Statusseite ohne Anmeldung. Die Adresse bleibt stehen, damit man sie merken und neu laden kann. */
export function PublicStatusPage({ token }: { /** Schlüssel aus dem Link oder „main“ für die feste Adresse /status */ token: string }) {
  const url = `/api/v1/public/status/${token}`, badge = `${window.location.origin}${url}/badge.svg`, [data, setData] = useState<Data>(), [failed, setFailed] = useState(""), [mailing, setMailing] = useState(false), [asked, setAsked] = useState(false);
  const load = useCallback(async () => {
    try { setData(await request<Data>("GET", url)); setFailed(""); } catch (e) {
      const gone = e instanceof ApiError && e.code === "LINK_INVALID";
      // Abgeschaltet: nichts Altes stehen lassen. Sonst bleibt der letzte Stand sichtbar.
      if (gone) setData(undefined);
      setFailed(gone ? t("por.pub.invalid") : messageOf(e));
    }
  }, [url]);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 60_000); return () => { window.clearInterval(timer); }; }, [load]);
  useEffect(() => { document.title = data ? `${t("por.pub.title")} · ${data.company}` : t("por.pub.title"); }, [data]);
  return <main className="nx-page nx-status"><MaintenanceStrip/>
    {data ? <>
      <div className="nx-head"><div><p className="nx-status-company">{data.company}</p><h1>{t("por.pub.title")}</h1><Muted>{t("por.pub.lead")}</Muted></div>{data.subscribe && <Button kind="tertiary" renderIcon={Email} onClick={() => { setMailing(true); }}>{t("por.pub.mail")}</Button>}</div>
      {asked && <Note tone="success">{t("por.pub.asked")}</Note>}
      {failed && <Note tone="warning">{t("por.pub.stale")}</Note>}
      <StatusOverview data={data} base={url}/>
      {data.events.length === 0 && <Muted>{t("por.pub.quiet")}</Muted>}
      <Muted>{t("por.pub.checked", [dateTime(data.checkedAt)])}</Muted>
      <nav className="nx-actions" aria-label={t("por.pub.more")}><a className="cds--link" href={`${url}/feed`}>{t("por.pub.feed")}</a><a className="cds--link" href={`${url}/calendar`}>{t("por.pub.calendar")}</a><a className="cds--link" href={url}>{t("por.pub.json")}</a></nav>
      <details className="nx-status-embed"><summary>{t("por.pub.embed")}</summary><p>{t("por.pub.embedLead")}</p><img src={`${url}/badge.svg`} alt={t("por.pub.embed")} height={24}/><CodeSnippet type="multi" feedback={t("por.pub.copied")} copyButtonDescription={t("por.pub.copy")} wrapText>{`<a href="${window.location.href}"><img src="${badge}" alt="Status"></a>`}</CodeSnippet></details>
      {mailing && <Subscribe url={url} onClose={() => { setMailing(false); }} onDone={() => { setMailing(false); setAsked(true); window.scrollTo(0, 0); }}/>}
    </> : failed ? <Card><h1>{t("por.pub.title")}</h1><Note tone="error">{failed}</Note></Card> : <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}

/** Die Antwort ist immer dieselbe: Ob eine Adresse schon angemeldet ist, erfährt hier niemand. */
function Subscribe({ url, onClose, onDone }: { url: string; onClose: () => void; onDone: () => void }) {
  const form = useForm({ email: "" });
  const submit = async () => { if (!form.missing(["email"]) && await form.submit(() => request("POST", `${url}/subscription`, { email: form.values.email.trim(), language: Localization.getLanguage() === "en" ? "en" : "de" }))) onDone(); };
  return <Dialog title={t("por.pub.mail")} action={t("por.pub.order")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("por.pub.mailLead")}</p>
    <TextField {...form.bind("email")} type="email" label={t("por.pub.address")} autoComplete="email" maxLength={254} required onEnter={() => void submit()}/>
  </Dialog>;
}
