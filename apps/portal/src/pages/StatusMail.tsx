import { Button, Loading } from "@carbon/react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useCallback, useEffect, useState } from "react";
import { Actions, Card, Muted, Note } from "../components/base";
import { LegalLinks } from "../components/LegalLinks";
import { MaintenanceStrip } from "../components/Maintenance";
import { messageOf } from "../lib/feedback";
import { t } from "../lib/i18n";
import { useForm } from "../lib/useForm";

const S = "/api/v1/status-mail";
/** Statusmeldungen per E-Mail bestätigen oder abbestellen, ohne Anmeldung. Erst die Schaltfläche löst etwas aus, nie schon das Öffnen des Links. */
export function StatusMailPage({ token }: { token: string }) {
  const [data, setData] = useState<{ company: string; confirmed: boolean }>(), [failed, setFailed] = useState(""), [done, setDone] = useState(""), form = useForm({});
  const load = useCallback(async () => {
    try { setData(await request("POST", `${S}/open`, { token })); setFailed(""); } catch (e) { setFailed(e instanceof ApiError && e.code === "LINK_INVALID" ? t("por.smail.invalid") : messageOf(e)); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { document.title = data ? `${t("por.smail.title")} · ${data.company}` : t("por.smail.title"); }, [data]);
  const confirm = async () => { if (await form.submit(() => request("POST", `${S}/confirm`, { token }))) setDone("confirm"); };
  const stop = async () => { if (await form.submit(() => request("POST", `${S}/stop`, { token }))) setDone("stop"); };
  return <main className="nx-page nx-narrow"><MaintenanceStrip/>
    {failed ? <Card><h1>{t("por.smail.title")}</h1><Note tone="error">{failed}</Note></Card> : data ? <>
      <div className="nx-head"><div><Muted>{data.company}</Muted><h1>{t("por.smail.title")}</h1></div></div>
      {done ? <Note tone="success">{t(`por.smail.done.${done}`)}</Note> : <Card>
        <p>{t(data.confirmed ? "por.smail.active" : "por.smail.ask", [data.company])}</p>
        <Actions>{data.confirmed ? <Button kind="tertiary" disabled={form.busy} onClick={() => void stop()}>{t("por.smail.stop")}</Button> : <Button disabled={form.busy} onClick={() => void confirm()}>{t("por.smail.confirm")}</Button>}</Actions>
      </Card>}
    </> : <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}
