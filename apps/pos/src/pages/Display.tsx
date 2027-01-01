import { useEffect, useRef, useState } from "react";
import { Muted } from "#portal/components/base";
import { money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { session } from "#portal/lib/session";
import { QrCode } from "../components/Bon";
import { listen, type Shown } from "../lib/display";
import { cents } from "../lib/money";

/** Zweiter Bildschirm für den Kunden: Artikel, Rabatt und Summe; nach dem Bezahlen Rückgeld und der Bon als QR-Code */
export function DisplayPage() {
  const [shown, setShown] = useState<Shown>(), end = useRef<HTMLLIElement>(null);
  useEffect(() => { document.title = t("pos.display"); return listen(setShown); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [shown]);
  const lines = shown?.lines ?? [], some = (v: string) => cents(v) > 0n;
  return <main className="pos-display">
    <h1>{session().tenant.name}</h1>
    {shown && lines.length ? <>
      <div className="pos-display-main">
        <ul>{lines.map((l, i) => <li key={i} ref={i === lines.length - 1 ? end : undefined}><span className="pos-end">{quantity(l.quantity)}</span><span>{l.name}{some(l.discount) && <Muted>{t("pos.discountOf", [money(l.discount)])}</Muted>}</span><span className="pos-end">{money(l.gross)}</span></li>)}</ul>
        {shown.paid && shown.qr && <div className="pos-display-qr"><QrCode qr={shown.qr} label={t("pos.toPhone")}/><strong>{t("pos.toPhone")}</strong><Muted>{t("pos.toPhoneHint")}</Muted></div>}
      </div>
      <div className="pos-display-sum" aria-live="polite">
        {some(shown.discount) && <p className="pos-display-off"><span>{t("pos.discountTotal")}</span><strong>−{money(shown.discount)}</strong></p>}
        {shown.vouchers.length > 0 && <><p className="pos-display-off"><span>{t("pos.sum")}</span><strong>{shown.total ? money(shown.total) : "…"}</strong></p>{shown.vouchers.map((v) => <p key={v.hint} className="pos-display-off"><span>{t("pos.voucherOf", [v.hint])}</span><strong>−{money(v.amount)}</strong></p>)}</>}
        <p><span>{t(shown.vouchers.length ? "pos.due" : "pos.sum")}<Muted>{t("pos.displayTax")}</Muted></span><strong>{shown.due ? money(shown.due) : "…"}</strong></p>
        {shown.paid && (shown.change ? <p><span>{t("pos.change")}</span><strong>{money(shown.change)}</strong></p> : <p>{t("pos.thanks")}</p>)}
      </div></> : <p className="pos-welcome">{t("pos.welcome")}</p>}
  </main>;
}
