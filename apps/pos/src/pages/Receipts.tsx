import { Button } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import type { PageProps } from "../App";
import { BonView } from "../components/Bon";
import { DoneDialog } from "../components/Pay";
import { api, type Page, type Receipt, type ReceiptRow } from "../lib/api";
import { Note, Status } from "#portal/components/base";
import { Dialog, Radios, SearchBox, TextField } from "#portal/components/form";
import { run, showError } from "#portal/lib/feedback";
import { dayTime, money } from "#portal/lib/format";
import { lookup, t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";

export function ReceiptsPage({ register, reload }: PageProps) {
  const [q, setQ] = useState(""), [page, setPage] = useState<Page<ReceiptRow>>(), [shown, setShown] = useState<Receipt>(), [voiding, setVoiding] = useState<Receipt>(), [done, setDone] = useState<Receipt>();
  const load = useCallback(() => api.receipts(register.id, q).then(setPage, showError), [register.id, q]);
  useEffect(() => { let on = true; api.receipts(register.id, q).then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [register.id, q]);
  return <div className="nx-page"><h1>{t("pos.page.receipts")}</h1>
    <SearchBox value={q} label={t("pos.receiptFind")} onSearch={setQ}/>
    <div className="pos-wide"><table className="pos-table"><thead><tr><th>{t("pos.receipt")}</th><th>{t("pos.date")}</th><th>{t("pos.kind")}</th><th>{t("pos.customer")}</th><th>{t("pos.invoice")}</th><th>{t("pos.method")}</th><th className="pos-end">{t("pos.amount")}</th></tr></thead>
      <tbody>{page?.value.map((r) => <tr key={r.id}><td><button type="button" className="pos-pick" onClick={() => void run(async () => { setShown(await api.receipt(r.id)); })}><strong>{r.number}</strong></button></td><td>{dayTime(r.finishedAt)}</td>
        <td><span className="nx-meta">{lookup("pos.receiptKind.", r.status === "aborted" ? "aborted" : r.kind)}{r.voided && <Status text={t("pos.voided")} tone="none"/>}{!r.training && r.tseState === "failed" && <Status text={t("pos.noTse")} tone="warning"/>}</span></td><td>{r.partnerName}</td><td>{r.invoiceNumber}</td><td>{lookup("pos.", r.method)}</td><td className="pos-end pos-bold">{r.status === "aborted" ? "" : money(r.gross)}</td></tr>)}</tbody></table></div>
    {page && !page.value.length && <p className="nx-muted">{t("pos.noReceipts")}</p>}
    {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.receipts(register.id, q, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    {shown && <Dialog title={t("pos.receiptTitle", [shown.number])} onClose={() => { setShown(undefined); }}>
      {shown.voidedBy !== null && <Note tone="info">{t("pos.voidedBy", [shown.voidedBy])}</Note>}
      <BonView id={shown.id} load={() => api.receiptBon(shown.id, true)}/>
      {shown.voidable && (register.shift ? <Button kind="danger--tertiary" onClick={() => { setVoiding(shown); setShown(undefined); }}>{t("pos.void")}</Button> : <p className="nx-muted">{t("pos.voidClosed")}</p>)}
    </Dialog>}
    {voiding && <VoidDialog receipt={voiding} registerId={register.id} onClose={() => { setVoiding(undefined); }} onDone={(r) => { setVoiding(undefined); setDone(r); void load(); void reload(); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); }}/>}
  </div>;
}
function VoidDialog({ receipt: r, registerId, onDone, onClose }: { receipt: Receipt; registerId: string; onDone: (r: Receipt) => void; onClose: () => void }) {
  const f = useForm({ reason: "", goods: "available" }), [id] = useState(() => crypto.randomUUID()), hasGoods = r.lines.some((l) => l.productId);
  const send = () => { if (!f.missing(["reason"])) void f.submit(async () => { onDone(await api.void(registerId, id, { receiptId: r.id, ...f.values })); }); };
  return <Dialog title={t("pos.voidTitle", [r.number])} danger busy={f.busy} onClose={onClose} action={t("pos.void")} onAction={send}>
    <p>{t(r.payments[0]?.method === "card" ? "pos.voidCard" : "pos.voidCash", [money(r.gross)])}</p>
    <TextField label={t("pos.reason")} required {...f.bind("reason")} maxLength={500} onEnter={send}/>
    {hasGoods && <Radios label={t("pos.goodsBack")} options={[{ id: "available", name: t("pos.goodsOk") }, { id: "defective", name: t("pos.goodsBad") }]} value={f.values.goods} onValue={(v) => { f.set("goods", v); }}/>}
  </Dialog>;
}
