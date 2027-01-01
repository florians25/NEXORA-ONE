import { Button } from "@carbon/react";
import { useEffect, useState } from "react";
import { api, type Page, type Purchase } from "../lib/api";
import { today } from "../lib/day";
import { Status } from "#portal/components/base";
import { SearchBox } from "#portal/components/form";
import { run, showError } from "#portal/lib/feedback";
import { day, dayTime, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

/** Kaufnachweis ohne Bon, über alle Kassen: Ein Treffer öffnet den Beleg mit Rückgabe und Nachdruck */
export function Purchases({ onOpen }: { onOpen: (receiptId: string) => void }) {
  const [q, setQ] = useState(""), [page, setPage] = useState<Page<Purchase>>(), ask = q.trim(), long = ask.length >= 2;
  useEffect(() => { if (!long) return; let on = true; api.purchases(ask).then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [ask, long]);
  const shown = long ? page : undefined;
  return <><SearchBox value={q} label={t("pos.purchaseFind")} onSearch={setQ}/>
    {!long && <p className="nx-muted">{t("pos.purchaseHint")}</p>}
    {shown && shown.value.length > 0 && <div className="pos-wide"><table className="pos-table"><thead><tr><th>{t("pos.receipt")}</th><th>{t("pos.date")}</th><th>{t("pos.goods")}</th><th>{t("pos.customer")}</th><th>{t("pos.warrantyUntil")}</th><th className="pos-end">{t("pos.amountSold")}</th><th className="pos-end">{t("pos.amount")}</th></tr></thead>
      <tbody>{shown.value.map((p) => <tr key={`${p.receiptId}.${p.position}`}><td><button type="button" className="pos-pick" onClick={() => { onOpen(p.receiptId); }}><strong>{p.receipt}</strong></button></td><td>{dayTime(p.at)}</td>
        <td>{p.name}<small>{[p.number, p.serials.length > 0 && t("pos.serialsOf", [p.serials.join(", ")])].filter(Boolean).join(" · ")}</small></td><td>{p.customer}<small>{p.invoice}</small></td>
        <td>{p.warrantyUntil ? <>{day(p.warrantyUntil)}{p.warrantyUntil < today() && <small>{t("pos.warrantyOver")}</small>}</> : "–"}</td>
        <td className="pos-end">{quantity(p.quantity, p.unit)}{p.voided ? <small><Status text={t("pos.voided")} tone="none"/></small> : Number(p.left) < Number(p.quantity) && <small>{t("pos.stillLeft", [quantity(p.left) || "0"])}</small>}</td><td className="pos-end pos-bold">{money(p.gross)}{p.training && <small>{t("pos.training")}</small>}</td></tr>)}</tbody></table></div>}
    {shown?.value.length === 0 && <p className="nx-muted">{t("pos.noPurchases")}</p>}
    {shown?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.purchases(ask, shown.value.length); setPage({ value: [...shown.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
  </>;
}
