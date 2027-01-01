import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { useState } from "react";
import type { PageProps } from "../App";
import { printBon } from "../components/Bon";
import { Browse, useOne } from "../components/Browse";
import { SerialDialog } from "../components/SaleDialogs";
import { api, type Order, type OrderItem, type OrderRow } from "../lib/api";
import { arrived, emptyCart, goTo } from "../lib/cart";
import { cents, text, typed } from "../lib/money";
import { Card, Facts, Muted, Note, Status } from "#portal/components/base";
import { Dialog, TextField } from "#portal/components/form";
import { day, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

const some = (n: string) => Number(n) > 0;
const State = ({ of: o }: { of: OrderRow }) => <Status text={t(!o.goods ? "pos.orderState.service" : o.ready ? "pos.orderState.ready" : "pos.orderState.waiting")} tone={!o.goods ? "none" : o.ready ? "success" : "warning"}/>;

/** Kundenaufträge im Laden: Stand, Bestellschein, Anzahlung und Abholung. Es sind dieselben Aufträge wie im Vertrieb. */
export function OrdersPage(_: PageProps) {
  const [open] = useState(() => arrived("orders")?.id);
  return <Browse title={t("pos.page.orders")} find={t("pos.orderFind")} empty={t("pos.noOrders")} hint={<Muted>{t("pos.orderPick")}</Muted>} action={<Button href="#/desk">{t("pos.orderNew")}</Button>} load={api.orders} open={open}
    first={t("pos.order")} name={(o) => o.number} columns={[
      { title: t("pos.customer"), cell: (o) => <>{o.partnerName}<small>{o.phone}</small></> }, { title: t("pos.date"), cell: (o) => day(o.date) }, { title: t("pos.orderDate"), cell: (o) => day(o.deliveryDate) }, { title: t("pos.state"), cell: (o) => <State of={o}/> }, { title: t("pos.amount"), end: true, cell: (o) => <strong>{money(o.gross)}</strong> },
    ]} detail={(id) => <OrderView key={id} id={id}/>}/>;
}
function OrderView({ id }: { id: string }) {
  const [o] = useOne(id, api.order), [open, setOpen] = useState<"deposit" | "give">();
  if (!o) return null;
  const paid = o.advances.reduce((n, a) => n + cents(a.gross) - cents(a.open), 0n), owed = o.advances.some((a) => cents(a.open) > 0n), goods = o.items.filter((i) => some(i.open));
  return <Card title={t("pos.orderOf", [o.number])} action={<State of={o}/>}>
    <Facts row items={[[t("pos.customer"), o.partnerName], [t("pos.phone"), o.phone], [t("pos.date"), day(o.date)], [t("pos.orderDate"), o.deliveryDate && day(o.deliveryDate)]]}/>
    <table className="pos-table"><thead><tr><th>{t("pos.goods")}</th><th className="pos-end">{t("pos.ordered")}</th><th className="pos-end">{t("pos.delivered")}</th><th className="pos-end">{t("pos.readyNow")}</th></tr></thead>
      <tbody>{o.items.map((i) => <tr key={i.id}><td>{i.name}<small>{[i.number, some(i.onOrder) && t("pos.onOrderFor", [quantity(i.onOrder, i.unit)]), i.expectedOn && t("pos.expectedOn", [day(i.expectedOn)])].filter(Boolean).join(" · ")}</small></td><td className="pos-end">{quantity(i.quantity)}</td><td className="pos-end">{quantity(i.delivered)}</td><td className="pos-end pos-bold">{some(i.open) ? quantity(i.ready) : "–"}</td></tr>)}</tbody></table>
    <div className="pos-sums">
      <p className="pos-due"><span>{t("pos.sum")}</span><strong>{money(o.gross)}</strong></p>
      {o.advances.map((a) => <p key={a.id} className="pos-off"><span>{t("pos.depositNumber", [a.number])}{cents(a.open) > 0n && <small>{t("pos.depositOpen", [money(a.open)])}</small>}</span><strong>−{money(a.gross)}</strong></p>)}
      {paid > 0n && <p className="pos-off pos-bold"><span>{t("pos.orderRest")}</span><strong>{money(text(cents(o.gross) - paid))}</strong></p>}
    </div>
    {owed && <Note tone="warning">{t("pos.depositFirst")}</Note>}
    <div className="nx-actions"><Button id="orderGive" disabled={goods.length > 0 && !goods.some((i) => some(i.ready))} onClick={() => { setOpen("give"); }}>{t("pos.orderGive")}</Button><Button id="orderDeposit" kind="tertiary" disabled={cents(o.gross) - o.advances.reduce((n, a) => n + cents(a.gross), 0n) <= 0n} onClick={() => { setOpen("deposit"); }}>{t("pos.deposit")}</Button><Button kind="ghost" renderIcon={Printer} onClick={() => void printBon(() => api.orderBon(id))}>{t("pos.orderForm")}</Button></div>
    {open === "deposit" && <DepositDialog order={o} onClose={() => { setOpen(undefined); }}/>}
    {open === "give" && <GiveDialog order={o} onClose={() => { setOpen(undefined); }}/>}
  </Card>;
}
/** Anzahlung: Betrag festlegen, bezahlt wird an der Kasse wie jeder Verkauf */
function DepositDialog({ order: o, onClose }: { order: Order; onClose: () => void }) {
  const left = cents(o.gross) - o.advances.reduce((n, a) => n + cents(a.gross), 0n), [amount, setAmount] = useState(""), [error, setError] = useState("");
  const go = () => {
    const gross = typed(amount);
    if (!gross || cents(gross) <= 0n) { setError(t("pos.priceInvalid")); return; }
    if (cents(gross) > left) { setError(t("pos.depositHigh", [money(text(left))])); return; }
    goTo({ to: "sale", cart: { ...emptyCart(), deposit: { orderId: o.id, number: o.number, partnerName: o.partnerName, gross } } });
  };
  return <Dialog title={t("pos.depositFor", [o.number])} onClose={onClose} action={t("pos.takePayment")} onAction={go}>
    <p>{t("pos.depositHint", [money(text(left))])}</p>
    <TextField id="depositAmount" inputMode="decimal" label={t("pos.amount")} value={amount} onValue={(v) => { setAmount(v); setError(""); }} onEnter={go} error={error || undefined}/>
    <div className="pos-notes" role="group" aria-label={t("pos.amount")}>{[["20 %", left / 5n], ["50 %", left / 2n], ["100 %", left]].map(([name, value]) => <button type="button" key={name as string} onClick={() => { setAmount(text(value as bigint).replace(".", ",")); setError(""); }}>{name as string}<small>{money(text(value as bigint))}</small></button>)}</div>
  </Dialog>;
}
/** Abholung: was mitgeht und welche Exemplare; danach kassiert die Kasse den Rest */
function GiveDialog({ order: o, onClose }: { order: Order; onClose: () => void }) {
  const goods = o.items.filter((i) => some(i.ready)), [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(goods.map((i) => [i.id, String(Number(i.ready))]))), [serials, setSerials] = useState<Record<string, string[]>>({}), [pick, setPick] = useState<OrderItem>();
  const countOf = (i: OrderItem) => (counts[i.id] ?? "").trim().replace(",", "."), chosen = goods.filter((i) => countOf(i) !== "" && Number(countOf(i)) !== 0);
  const wrong = chosen.some((i) => !/^\d{1,6}(\.\d{1,3})?$/.test(countOf(i)) || Number(countOf(i)) > Number(i.ready)), missing = chosen.find((i) => i.serial && (serials[i.id] ?? []).length !== Number(countOf(i)));
  const go = () => {
    if (wrong) return;
    if (missing) { setPick(missing); return; }
    goTo({ to: "sale", cart: { ...emptyCart(), order: { id: o.id, number: o.number, partnerName: o.partnerName, items: chosen.map((i) => ({ salesItemId: i.id, quantity: countOf(i), ...(i.serial ? { serials: serials[i.id]! } : {}) })) } } });
  };
  // Die Auswahl der Exemplare tritt an die Stelle dieses Fensters; die Mengen bleiben stehen
  if (pick) return <SerialDialog product={{ id: pick.productId!, name: pick.name }} chosen={serials[pick.id] ?? []} need={Number(countOf(pick))} onClose={() => { setPick(undefined); }} onTake={(numbers) => { setSerials({ ...serials, [pick.id]: numbers }); setCounts({ ...counts, [pick.id]: String(numbers.length) }); setPick(undefined); }}/>;
  return <Dialog title={t("pos.orderGiveTitle", [o.number])} onClose={onClose} action={t(missing ? "pos.serialPick" : "pos.takePayment")} disabled={wrong || (goods.length > 0 && !chosen.length)} onAction={go}>
    <p>{t(goods.length ? "pos.orderGiveHint" : "pos.orderGiveService")}</p>
    {goods.map((i) => <div key={i.id} className="pos-give"><TextField inputMode="decimal" label={t("pos.returnLine", [i.name, quantity(i.ready, i.unit)])} value={counts[i.id] ?? ""} onValue={(v) => { setCounts({ ...counts, [i.id]: v }); }}/>{i.serial && <Button kind="tertiary" size="md" disabled={!some(countOf(i) || "0")} onClick={() => { setPick(i); }}>{(serials[i.id] ?? []).join(", ") || t("pos.serialPick")}</Button>}</div>)}
    {wrong && <Note tone="error">{t("pos.orderGiveTooMany")}</Note>}
  </Dialog>;
}
