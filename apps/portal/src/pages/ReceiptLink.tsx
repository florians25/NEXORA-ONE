import { Button, Loading } from "@carbon/react";
import { Download } from "@carbon/icons-react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { Actions, Card, Muted, Note } from "../components/base";
import { LegalLinks } from "../components/LegalLinks";
import { MaintenanceStrip } from "../components/Maintenance";
import { messageOf } from "../lib/feedback";
import { dayTime, money, quantity } from "../lib/format";
import { t } from "../lib/i18n";
import { save } from "../lib/open";

const S = "/api/v1/receipt-link";
interface Data { company: string; number: string; finishedAt: string; gross: string; discount: string; training: boolean; lines: { name: string; quantity: string; unit: string; gross: string }[] }

/** Kassenbon vom QR-Code der Kundenanzeige, ohne Anmeldung. Das Geheimnis des Links geht nur im Rumpf an den Server. */
export function ReceiptLinkPage({ token }: { token: string }) {
  const [data, setData] = useState<Data>(), [failed, setFailed] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { request<Data>("POST", `${S}/open`, { token }).then(setData, (e: unknown) => { setFailed(e instanceof ApiError && e.code === "LINK_INVALID" ? t("por.bon.invalid") : messageOf(e)); }); }, [token]);
  useEffect(() => { document.title = data ? `${t("por.bon.title")} · ${data.company}` : t("por.appTitle"); }, [data]);
  const load = async () => {
    setBusy(true); setFailed("");
    try {
      const file = await fetch(`${S}/file`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
      if (!file.ok) throw new Error(t("por.bon.failed"));
      save(await file.blob(), `${t("por.bon.title")} ${data!.number}.pdf`);
    } catch { setFailed(t("por.bon.failed")); }
    setBusy(false);
  };
  return <main className="nx-page nx-narrow"><MaintenanceStrip/>
    {failed && <Card>{!data && <h1>{t("por.appTitle")}</h1>}<Note tone="error">{failed}</Note></Card>}
    {data ? <>
      <div className="nx-head"><div><Muted>{data.company}</Muted><h1>{t("por.bon.title")}</h1><Muted>{t("por.bon.from", [data.number, dayTime(data.finishedAt)])}</Muted></div></div>
      {data.training && <Note tone="warning">{t("por.bon.training")}</Note>}
      <Card>
        <ul className="nx-bon">{data.lines.map((l, i) => <li key={i} className="nx-split"><span>{l.name}<Muted>{quantity(l.quantity, l.unit)}</Muted></span><span>{money(l.gross)}</span></li>)}</ul>
        {Number(data.discount) > 0 && <p className="nx-split"><span>{t("por.bon.discount")}</span><span>{money(data.discount)}</span></p>}
        <p className="nx-split nx-bon-sum"><strong>{t("por.bon.sum")}</strong><strong>{money(data.gross)}</strong></p>
        <Actions><Button renderIcon={Download} disabled={busy} onClick={() => void load()}>{t("por.bon.load")}</Button></Actions>
      </Card>
    </> : !failed && <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>}
    <LegalLinks/>
  </main>;
}
