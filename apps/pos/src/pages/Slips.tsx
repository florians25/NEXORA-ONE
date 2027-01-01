import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { useState } from "react";
import type { PageProps } from "../App";
import { printBon } from "../components/Bon";
import { Browse, useOne } from "../components/Browse";
import { api, type SlipRow } from "../lib/api";
import { arrived, goTo } from "../lib/cart";
import { Card, Facts, Muted, Note, Status } from "#portal/components/base";
import { confirmed, run } from "#portal/lib/feedback";
import { dayTime, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

const STATES = { open: "pos.slipState.open", paid: "pos.slipState.paid", cancelled: "pos.slipState.cancelled" };
const State = ({ of }: { of: SlipRow["status"] }) => <Status text={t(STATES[of])} tone={of === "open" ? "info" : of === "paid" ? "success" : "none"}/>;

/** Kaufzettel vom Verkäuferplatz: kassieren, ändern, nachdrucken, verwerfen */
export function SlipsPage(_: PageProps) {
  const [open] = useState(() => arrived("slips")?.id);
  return <Browse title={t("pos.page.slips")} find={t("pos.slipFind")} empty={t("pos.noSlips")} hint={<Muted>{t("pos.slipPick")}</Muted>} action={<Button href="#/desk">{t("pos.slipNew")}</Button>} load={api.slips} open={open}
    states={[{ id: "open", name: t("pos.slipState.open") }, { id: "paid", name: t("pos.slipState.paid") }, { id: "cancelled", name: t("pos.slipState.cancelled") }, { id: "", name: t("pos.all") }]}
    first={t("pos.dayNumber")} name={(s) => s.number} columns={[
      { title: t("pos.date"), cell: (s) => dayTime(s.createdAt) }, { title: t("pos.customer"), cell: (s) => s.customerName }, { title: t("pos.seller"), cell: (s) => s.seller }, { title: t("pos.state"), cell: (s) => <State of={s.status}/> }, { title: t("pos.amount"), end: true, cell: (s) => <strong>{money(s.gross)}</strong> },
    ]} detail={(id, changed) => <SlipView key={id} id={id} changed={changed}/>}/>;
}
function SlipView({ id, changed }: { id: string; changed: () => void }) {
  const [s, setS] = useOne(id, api.slip), print = () => void printBon(() => api.slipBon(id));
  if (!s) return null;
  const short = s.status === "open" && s.items.some((i) => i.available !== null && Number(i.available) < Number(i.quantity));
  const cancel = async () => { if (await confirmed(t("pos.slipCancelAsk", [s.number]), t("pos.slipCancel"), true)) await run(async () => { setS(await api.cancelSlip(s)); changed(); }); };
  return <Card title={t("pos.slipTitle", [s.number])} action={<State of={s.status}/>}>
    <Facts row items={[[t("pos.customer"), s.customerName], [t("pos.seller"), s.seller], [t("pos.date"), dayTime(s.createdAt)], [t("pos.receipt"), s.receipt], [t("pos.goodsFrom"), s.pickup && t("pos.pickupMake")], [t("pos.note"), s.note]]}/>
    <table className="pos-table"><thead><tr><th className="pos-end">{t("pos.amountSold")}</th><th>{t("pos.goods")}</th><th className="pos-end">{t("pos.amount")}</th></tr></thead>
      <tbody>{s.items.map((i) => <tr key={i.position}><td className="pos-end">{quantity(i.quantity)}</td><td>{i.name}<small>{[i.number, i.location && t("pos.at", [i.location]), i.available !== null && t("pos.left", [quantity(i.available, i.unit)])].filter(Boolean).join(" · ")}</small></td><td className="pos-end">{money(i.gross)}</td></tr>)}</tbody></table>
    <p className="pos-due"><span>{t("pos.sum")}</span><strong>{money(s.gross)}</strong></p>
    {short && <Note tone="warning">{t("pos.slipShort")}</Note>}
    <div className="nx-actions">{s.status === "open" && <><Button id="slipPay" onClick={() => { goTo({ to: "sale", slipId: id }); }}>{t("pos.takePayment")}</Button><Button id="slipEdit" kind="tertiary" onClick={() => { goTo({ to: "desk", slipId: id }); }}>{t("pos.slipEdit")}</Button></>}
      <Button kind="ghost" renderIcon={Printer} onClick={print}>{t("pos.reprint")}</Button>{s.status === "open" && <Button id="slipCancel" kind="danger--ghost" onClick={() => void cancel()}>{t("pos.slipCancel")}</Button>}</div>
  </Card>;
}
