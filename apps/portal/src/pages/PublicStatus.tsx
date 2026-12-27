import { Loading } from "@carbon/react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useCallback, useEffect, useState } from "react";
import { Card, Muted, Note } from "../components/base";
import { LegalLinks } from "../components/LegalLinks";
import { MaintenanceStrip } from "../components/Maintenance";
import { messageOf } from "../lib/feedback";
import { dateTime } from "../lib/format";
import { t } from "../lib/i18n";
import { StatusOverview, type Overview } from "./Status";

type Data = Overview & { company: string; checkedAt: string };

/** Statusseite ohne Anmeldung. Die Adresse bleibt stehen, damit man sie merken und neu laden kann. */
export function PublicStatusPage({ token }: { token: string }) {
  const url = `/api/v1/public/status/${token}`, [data, setData] = useState<Data>(), [failed, setFailed] = useState("");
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
  return <main className="nx-page nx-narrow"><MaintenanceStrip/>
    {data ? <>
      <div className="nx-head"><div><Muted>{data.company}</Muted><h1>{t("por.pub.title")}</h1><Muted>{t("por.pub.lead")}</Muted></div></div>
      {failed && <Note tone="warning">{t("por.pub.stale")}</Note>}
      <StatusOverview data={data}/>
      {data.events.length === 0 && <Muted>{t("por.pub.quiet")}</Muted>}
      <Muted>{t("por.pub.checked", [dateTime(data.checkedAt)])}</Muted>
      <a href={url}>{t("por.pub.json")}</a>
    </> : failed ? <Card><h1>{t("por.pub.title")}</h1><Note tone="error">{failed}</Note></Card> : <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}
