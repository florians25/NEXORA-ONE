import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { useState } from "react";
import type { PageProps } from "../App";
import { printBon } from "../components/Bon";
import { Browse, useOne } from "../components/Browse";
import { api, type VoucherRow } from "../lib/api";
import { arrived } from "../lib/cart";
import { dayOf } from "../lib/day";
import { remember } from "../lib/store";
import { Card, Facts, Note, Status } from "#portal/components/base";
import { Dialog, TextField } from "#portal/components/form";
import { messageOf } from "#portal/lib/feedback";
import { day, dayTime, money } from "#portal/lib/format";
import { lookup, t } from "#portal/lib/i18n";
import { may } from "#portal/lib/session";
import { useForm } from "#portal/lib/useForm";

const STATES = { active: "pos.voucherState.active", empty: "pos.voucherState.empty", expired: "pos.voucherState.expired", blocked: "pos.voucherState.blocked" };
const State = ({ of }: { of: VoucherRow["status"] }) => <Status text={t(STATES[of])} tone={of === "active" ? "success" : of === "blocked" ? "error" : "none"}/>;

/** Gutscheine: Guthaben prüfen, Verlauf, Nachdruck und Sperre. Den ganzen Code zeigt nur der gedruckte Gutschein. */
export function VouchersPage(_: PageProps) {
  const [found, setFound] = useState<{ id?: string | undefined; n: number }>(() => ({ id: arrived("vouchers")?.id, n: 0 })), show = (id: string) => { setFound({ id, n: found.n + 1 }); };
  return <div className="pos-stacked"><Browse key={found.n} title={t("pos.page.vouchers")} find={t("pos.voucherFind")} empty={t("pos.noVouchers")} hint={<Balance onFound={show}/>} action={<Button id="newVoucher" href="#/sale" onClick={() => { remember("handover", { to: "sale", voucher: true }); }}>{t("pos.voucherSell")}</Button>} load={api.vouchers} open={found.id}
    first={t("pos.voucher")} name={(v) => v.hint} columns={[
      { title: t("pos.issued"), cell: (v) => day(dayOf(v.createdAt)) }, { title: t("pos.receipt"), cell: (v) => <>{v.receipt}{v.training && <small>{t("pos.training")}</small>}</> }, { title: t("pos.validTo"), cell: (v) => day(v.expiresOn) }, { title: t("pos.state"), cell: (v) => <State of={v.status}/> },
      { title: t("pos.amount"), end: true, cell: (v) => money(v.amount) }, { title: t("pos.balance"), end: true, cell: (v) => <strong>{money(v.balance)}</strong> },
    ]} detail={(id, changed) => <><Balance onFound={show}/><VoucherView key={id} id={id} changed={changed}/></>}/></div>;
}
/** Guthaben zu einem gescannten oder eingetippten Code */
function Balance({ onFound }: { onFound: (id: string) => void }) {
  const [code, setCode] = useState(""), [message, setMessage] = useState("");
  const go = async () => { if (!code.trim()) { setMessage(t("pos.voucherScan")); return; } try { onFound((await api.findVoucher(code)).id); setCode(""); } catch (e) { setMessage(messageOf(e)); } };
  return <Card title={t("pos.balanceCheck")}><div className="pos-inline"><TextField id="balanceCode" inputMode="numeric" autoComplete="off" maxLength={40} label={t("pos.voucherCode")} help={t("pos.voucherCodeHint")} value={code} onValue={(v) => { setCode(v); setMessage(""); }} onEnter={() => void go()} error={message || undefined}/><Button id="balanceGo" kind="tertiary" size="md" onClick={() => void go()}>{t("pos.check")}</Button></div></Card>;
}
function VoucherView({ id, changed }: { id: string; changed: () => void }) {
  const [v, setV] = useOne(id, api.voucher), [ask, setAsk] = useState(false), f = useForm({ note: "" });
  if (!v) return null;
  const block = () => void f.submit(async () => { setV(await api.changeVoucher(v, { blocked: !v.blocked, note: f.values.note.trim() })); setAsk(false); changed(); });
  return <Card title={t("pos.voucherOf", [v.hint])} action={<State of={v.status}/>}>
    <p className="pos-due pos-change"><span>{t("pos.balance")}</span><strong id="voucherBalance">{money(v.balance)}</strong></p>
    {v.training && <Note tone="warning">{t("pos.voucherTraining")}</Note>}
    <Facts row items={[[t("pos.voucherAmount"), money(v.amount)], [t("pos.validTo"), day(v.expiresOn)], [t("pos.origin"), t(v.origin === "sale" ? "pos.voucherSold" : "pos.voucherRefund")], [t("pos.receipt"), v.receipt], [t("pos.note"), v.note]]}/>
    <table className="pos-table"><thead><tr><th>{t("pos.date")}</th><th>{t("pos.receipt")}</th><th className="pos-end">{t("pos.amount")}</th></tr></thead>
      <tbody>{v.entries.map((e, i) => <tr key={i}><td>{dayTime(e.at)}<small>{e.operator}</small></td><td>{e.receipt}<small>{lookup("pos.receiptKind.", e.kind)}</small></td><td className="pos-end pos-bold">{money(e.amount)}</td></tr>)}</tbody></table>
    <div className="nx-actions">{(v.status === "active" || v.status === "blocked") && <Button id="voucherPrint" kind="tertiary" renderIcon={Printer} disabled={v.blocked} onClick={() => void printBon(() => api.voucherBon(id))}>{t("pos.reprint")}</Button>}
      {may("cash.manage") && <Button id="voucherBlock" kind={v.blocked ? "ghost" : "danger--ghost"} onClick={() => { f.set("note", v.note); setAsk(true); }}>{t(v.blocked ? "pos.voucherUnblock" : "pos.voucherBlock")}</Button>}</div>
    {ask && <Dialog title={t(v.blocked ? "pos.voucherUnblock" : "pos.voucherBlock")} danger={!v.blocked} busy={f.busy} onClose={() => { setAsk(false); }} action={t(v.blocked ? "pos.voucherUnblock" : "pos.voucherBlock")} onAction={block}>
      <p>{t(v.blocked ? "pos.voucherUnblockHint" : "pos.voucherBlockHint")}</p><TextField id="voucherNote" label={t("pos.note")} maxLength={500} {...f.bind("note")} onEnter={block}/></Dialog>}
  </Card>;
}
