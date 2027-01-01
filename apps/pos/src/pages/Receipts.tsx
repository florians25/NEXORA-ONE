import { Button } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import type { PageProps } from "../App";
import { BonView } from "../components/Bon";
import { DoneDialog, MailBon, MorePapers, printPapers } from "../components/Pay";
import { Purchases } from "../components/Purchases";
import { api, type Method, type Page, type Receipt, type ReceiptRow } from "../lib/api";
import { arrived } from "../lib/cart";
import { cents, text } from "../lib/money";
import { Note, Status } from "#portal/components/base";
import { Check, Dialog, Radios, SearchBox, Show, TextField } from "#portal/components/form";
import { run, showError } from "#portal/lib/feedback";
import { dayTime, money, quantity } from "#portal/lib/format";
import { lookup, t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";

export function ReceiptsPage({ register, reload }: PageProps) {
  const [q, setQ] = useState(""), [page, setPage] = useState<Page<ReceiptRow>>(), [shown, setShown] = useState<Receipt>(), [voiding, setVoiding] = useState<Receipt>(), [returning, setReturning] = useState<Receipt>(), [done, setDone] = useState<Receipt>(), [view, setView] = useState("receipts");
  const load = useCallback(() => api.receipts(register.id, q).then(setPage, showError), [register.id, q]);
  useEffect(() => { let on = true; api.receipts(register.id, q).then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [register.id, q]);
  // Kommt der Beleg vom Scanner im Verkauf, geht er gleich auf
  useEffect(() => {
    const scanned = arrived("receipts");
    if (scanned) api.receipt(scanned.id).then(setShown, showError);
  }, []);
  return <div className="nx-page"><h1>{t("pos.page.receipts")}</h1>
    <div className="pos-view"><Show value={view} options={[{ id: "receipts", name: t("pos.receiptsHere") }, { id: "purchases", name: t("pos.purchases") }]} onValue={setView}/></div>
    {view === "purchases" ? <Purchases onOpen={(id) => void run(async () => { setShown(await api.receipt(id)); })}/> : <>
    <SearchBox value={q} label={t("pos.receiptFind")} onSearch={setQ}/>
    <div className="pos-wide"><table className="pos-table"><thead><tr><th>{t("pos.receipt")}</th><th>{t("pos.date")}</th><th>{t("pos.kind")}</th><th>{t("pos.customer")}</th><th>{t("pos.invoice")}</th><th>{t("pos.method")}</th><th className="pos-end">{t("pos.amount")}</th></tr></thead>
      <tbody>{page?.value.map((r) => <tr key={r.id}><td><button type="button" className="pos-pick" onClick={() => void run(async () => { setShown(await api.receipt(r.id)); })}><strong>{r.number}</strong></button></td><td>{dayTime(r.finishedAt)}</td>
        <td><span className="nx-meta">{lookup("pos.receiptKind.", r.status === "aborted" ? "aborted" : r.kind)}{r.voided && <Status text={t("pos.voided")} tone="none"/>}{!r.training && r.tseState === "failed" && <Status text={t("pos.noTse")} tone="warning"/>}</span></td><td>{r.partnerName}</td><td>{r.invoiceNumber}</td><td>{r.method === "split" ? t("pos.method.split") : lookup("pos.", r.method)}</td><td className="pos-end pos-bold">{r.status === "aborted" ? "" : money(r.gross)}</td></tr>)}</tbody></table></div>
    {page && !page.value.length && <p className="nx-muted">{t("pos.noReceipts")}</p>}
    {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.receipts(register.id, q, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}</>}
    {shown && <Dialog title={t("pos.receiptTitle", [shown.number])} onClose={() => { setShown(undefined); }}>
      {shown.voidedBy !== null && <Note tone="info">{t("pos.voidedBy", [shown.voidedBy])}</Note>}
      <BonView id={shown.id} load={() => api.receiptBon(shown.id, true)}/>
      {shown.status === "finished" && <div className="pos-papers"><MorePapers receipt={shown}/><MailBon receipt={shown}/></div>}
      {(shown.voidable || shown.returnable) && (shown.registerId !== register.id ? <p className="nx-muted">{t("pos.otherRegister", [shown.registerCode])}</p> : register.shift ? <div className="nx-actions">{shown.returnable && <Button kind="tertiary" onClick={() => { setReturning(shown); setShown(undefined); }}>{t("pos.return")}</Button>}{shown.voidable && <Button kind="danger--tertiary" onClick={() => { setVoiding(shown); setShown(undefined); }}>{t("pos.void")}</Button>}</div> : <p className="nx-muted">{t("pos.voidClosed")}</p>)}
    </Dialog>}
    {voiding && <VoidDialog receipt={voiding} registerId={register.id} onClose={() => { setVoiding(undefined); }} onDone={(r) => { setVoiding(undefined); setDone(r); void load(); void reload(); }}/>}
    {returning && <ReturnDialog receipt={returning} registerId={register.id} onClose={() => { setReturning(undefined); }} onDone={(r) => { setReturning(undefined); setDone(r); printPapers(r); void load(); void reload(); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); }}/>}
  </div>;
}
function VoidDialog({ receipt: r, registerId, onDone, onClose }: { receipt: Receipt; registerId: string; onDone: (r: Receipt) => void; onClose: () => void }) {
  const f = useForm({ reason: "", goods: "available" }), [id] = useState(() => crypto.randomUUID()), hasGoods = r.lines.some((l) => l.productId);
  const send = () => { if (!f.missing(["reason"])) void f.submit(async () => { onDone(await api.void(registerId, id, { receiptId: r.id, ...f.values })); }); };
  return <Dialog title={t("pos.voidTitle", [r.number])} danger busy={f.busy} onClose={onClose} action={t("pos.void")} onAction={send}>
    {r.payments.filter((p) => cents(p.amount) > 0n).map((p) => <p key={p.method}>{t(p.method === "card" ? "pos.voidCard" : "pos.voidCash", [money(p.amount)])}</p>)}
    {r.vouchers.map((v) => <p key={v.id}>{t(v.sold ? "pos.voidSold" : "pos.voidRedeemed", [v.hint, money(text(v.sold ? cents(v.amount) : -cents(v.amount)))])}</p>)}
    <p>{t("pos.voidHint")}</p>
    <TextField label={t("pos.reason")} required {...f.bind("reason")} maxLength={500} onEnter={send}/>
    {hasGoods && <Radios label={t("pos.goodsBack")} options={[{ id: "available", name: t("pos.goodsOk") }, { id: "defective", name: t("pos.goodsBad") }]} value={f.values.goods} onValue={(v) => { f.set("goods", v); }}/>}
  </Dialog>;
}

/** Einzelne Positionen zurücknehmen; was der Kunde behält, bleibt verkauft. Den Betrag nennt der Beleg, gerechnet wird auf dem Server. */
function ReturnDialog({ receipt: r, registerId, onDone, onClose }: { receipt: Receipt; registerId: string; onDone: (r: Receipt) => void; onClose: () => void }) {
  const f = useForm({ reason: "", goods: "available", payment: r.payments.some((p) => p.method === "cash") ? "cash" : r.payments.length ? "card" : "voucher" }), [id, setId] = useState(() => crypto.randomUUID()), [counts, setCounts] = useState<Record<number, string>>({}), [serials, setSerials] = useState<Record<number, string[]>>({});
  const open = r.lines.filter((l) => Number(l.left) > 0);
  const chosen = open.flatMap((l) => {
    const own = serials[l.position] ?? [], n = (counts[l.position] ?? "").trim().replace(",", ".");
    return l.serials.length ? (own.length ? [{ position: l.position, quantity: String(own.length), serials: own }] : []) : n && Number(n) !== 0 ? [{ position: l.position, quantity: n }] : [];
  });
  const wrong = chosen.some((c) => !/^\d{1,6}(\.\d{1,3})?$/.test(c.quantity) || Number(c.quantity) > Number(open.find((l) => l.position === c.position)!.left));
  const send = () => { if (chosen.length && !wrong && !f.missing(["reason"])) void f.submit(async () => { onDone(await api.giveBack(registerId, id, { receiptId: r.id, reason: f.values.reason, goods: f.values.goods, payment: f.values.payment as Method | "voucher", items: chosen })); }); };
  const touch = () => { setId(crypto.randomUUID()); };
  return <Dialog title={t("pos.returnTitle", [r.number])} busy={f.busy} onClose={onClose} action={t("pos.returnBook")} disabled={!chosen.length || wrong} onAction={send}>
    <p>{t("pos.returnHint")}</p>
    <div className="nx-stack pos-choices">{open.map((l) => (l.serials.length ? <div key={l.position}><strong>{l.name}</strong>{l.serials.map((n) => <Check key={n} label={n} checked={(serials[l.position] ?? []).includes(n)} onValue={(on) => { touch(); setSerials({ ...serials, [l.position]: on ? [...(serials[l.position] ?? []), n] : (serials[l.position] ?? []).filter((x) => x !== n) }); }}/>)}</div>
      : <TextField key={l.position} inputMode="decimal" label={t("pos.returnLine", [l.name, quantity(l.left, l.unit)])} value={counts[l.position] ?? ""} onValue={(v) => { touch(); setCounts({ ...counts, [l.position]: v }); }}/>))}</div>
    {wrong && <Note tone="error">{t("pos.returnTooMany")}</Note>}
    <TextField label={t("pos.reason")} required maxLength={500} {...f.bind("reason")} onEnter={send}/>
    <Radios horizontal label={t("pos.payout")} options={[{ id: "cash", name: t("pos.cash") }, { id: "card", name: t("pos.card") }, { id: "voucher", name: t("pos.asVoucher") }]} value={f.values.payment} onValue={(v) => { touch(); f.set("payment", v); }}/>
    <Radios label={t("pos.goodsBack")} options={[{ id: "available", name: t("pos.goodsOk") }, { id: "defective", name: t("pos.goodsBad") }]} value={f.values.goods} onValue={(v) => { touch(); f.set("goods", v); }}/>
  </Dialog>;
}
