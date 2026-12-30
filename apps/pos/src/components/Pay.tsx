import { Button } from "@carbon/react";
import { Email, Money, Wallet } from "@carbon/icons-react";
import { ApiError } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { Note } from "#portal/components/base";
import { Check, Dialog, TextField } from "#portal/components/form";
import { messageOf } from "#portal/lib/feedback";
import { money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { api, type Method, type Pay, type Qr, type Receipt } from "../lib/api";
import { releaseChange, showChange, showQr } from "../lib/display";
import { cents, likely, pressed, text, typed } from "../lib/money";
import { recall, remember } from "../lib/store";
import { BonView, printBon, QrCode } from "./Bon";
import { Keypad, stay } from "./Keypad";

interface PayProps { method: Method; gross: string; receiptId: string; /** am Ziffernblock schon eingetippt */ typedIn?: string; send: (pay: Pay) => Promise<Receipt>; onDone: (r: Receipt) => void; onClose: () => void }
/** Bezahlen. Bricht die Verbindung ab, bucht ein zweiter Versuch mit derselben Kennung nicht doppelt. */
export function PayDialog({ method, gross, receiptId, typedIn = "", send, onDone, onClose }: PayProps) {
  const [given, setGiven] = useState(typedIn), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [split, setSplit] = useState(false), [part, setPart] = useState("");
  // Geteilt: ein Teil am Kartengerät, der Rest bar
  const byCard = split ? typed(part) : "0.00", cardOk = !split || (byCard !== undefined && cents(byCard) > 0n && cents(byCard) < cents(gross)), due = cardOk ? text(cents(gross) - cents(byCard!)) : gross;
  const amount = given.trim() ? typed(given) : due, change = amount === undefined ? undefined : cents(amount) - cents(due), enough = cardOk && change !== undefined && change >= 0n;
  const pay = async (tendered = amount) => {
    if (busy || (method === "cash" && !tendered)) return;
    setBusy(true); setMessage("");
    try { onDone(await send({ payment: method, ...(method === "cash" && given.trim() ? { tendered } : {}), ...(method === "cash" && split ? { card: byCard! } : {}) })); return; } catch (e) {
      // Der erste Versuch kam doch an: seinen Beleg zeigen
      if (e instanceof ApiError && e.code === "OPERATION_REUSED") { const r = await api.receipt(receiptId).catch(() => undefined); if (r?.status === "finished") { onDone(r); return; } }
      setMessage(messageOf(e));
    }
    setBusy(false);
  };
  return <Dialog size={method === "cash" ? "md" : "sm"} title={t(method === "cash" ? "pos.payCash" : "pos.payCard")} busy={busy} onClose={onClose} action={t(method === "cash" ? "pos.book" : "pos.cardBook")} onAction={() => void pay()} disabled={method === "cash" && !enough}>
    <div className={method === "cash" ? "pos-paybox" : "nx-stack"}><div className="nx-stack">
      <p className="pos-due pos-change"><span>{t("pos.due")}</span><strong>{money(gross)}</strong></p>
      {message && <Note tone="error">{message}</Note>}
      {method === "card" ? <p>{t("pos.cardHint")}</p> : <>
        <Check label={t("pos.split")} checked={split} onValue={(on) => { setSplit(on); setPart(""); setGiven(""); }}/>
        {split && <><TextField id="cardPart" inputMode="decimal" label={t("pos.splitCard")} help={t("pos.splitHint")} value={part} onValue={setPart} error={part.trim() && !cardOk ? t("pos.splitInvalid", [money(gross)]) : undefined}/>{cardOk && <p className="pos-due"><span>{t("pos.splitCash")}</span><strong>{money(due)}</strong></p>}</>}
        <TextField id="given" inputMode="decimal" label={t("pos.given")} help={t("pos.givenHint")} value={given} onValue={setGiven} onEnter={() => { if (enough) void pay(); }} error={given.trim() && amount === undefined ? t("pos.amountInvalid") : undefined}/>
        <p className="pos-due pos-change pos-back" aria-live="polite"><span>{t("pos.change")}</span><strong>{change === undefined || change < 0n ? "–" : money(text(change))}</strong></p>
      </>}
    </div>
    {method === "cash" && <div className="nx-stack">
      <div className="pos-notes" role="group" aria-label={t("pos.given")}>{likely(due).map((v) => <button type="button" key={v} onMouseDown={stay} onClick={() => { setGiven(text(cents(v)).replace(".", ",").replace(",00", "")); }}>{money(v)}</button>)}</div>
      <Keypad onDigit={(key) => { setGiven((v) => pressed(v, key)); }} top={[{ id: "givenClear", label: "C", name: t("pos.key.clear"), press: () => { setGiven(""); } }]}/>
    </div>}</div>
  </Dialog>;
}

const AUTO = "autoPrint";
/** Nach dem Buchen: Rückgeld, Bon und weiter */
export function DoneDialog({ receipt: r, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [auto, setAuto] = useState(() => recall(AUTO, false)), [qr, setQr] = useState<Qr>();
  useEffect(() => {
    showChange(r);
    // Ohne Link bleibt nur der Code weg; der Verkauf ist längst gebucht
    api.link(r.id).then((x) => { setQr(x.qr); showQr(r.id, x.qr); }, () => undefined);
    return releaseChange;
  }, [r]);
  return <Dialog size="md" title={t("pos.done", [r.number])} cancel={t("close")} action={t("pos.next")} onAction={onClose} onClose={onClose}>
    <div className="pos-paybox"><div className="nx-stack">{r.training && <Note tone="warning">{t("pos.trainingBon")}</Note>}
    {!r.training && r.tse.state === "failed" && <Note tone="warning">{t("pos.tseFailed")}</Note>}
    {cents(r.discount) > 0n && <p className="nx-split"><span>{t("pos.discountTotal")}</span><strong>−{money(r.discount)}</strong></p>}
    <p className="pos-due"><span>{t("pos.sum")}</span><strong>{money(r.gross)}</strong></p>
    {r.change !== null && <p className="pos-due pos-change pos-back"><span>{t("pos.change")}</span><strong>{money(r.change)}</strong></p>}
    {qr && <div className="pos-phone"><QrCode qr={qr} label={t("pos.toPhone")}/><p><strong>{t("pos.toPhone")}</strong><span className="nx-muted">{t("pos.toPhoneHint")}</span></p></div>}
    <MailBon receipt={r}/>
    <Check label={t("pos.auto")} checked={auto} onValue={(on) => { setAuto(on); remember(AUTO, on); }}/></div>
    <BonView id={r.id} load={() => api.receiptBon(r.id, false)}/></div>
  </Dialog>;
}
/** Bon als PDF an eine E-Mail-Adresse; zwei Klicks senden nicht doppelt */
export function MailBon({ receipt: r }: { receipt: Receipt }) {
  const [open, setOpen] = useState(false), [to, setTo] = useState(r.email), [id, setId] = useState(() => crypto.randomUUID()), [note, setNote] = useState<{ tone: "success" | "error" | "warning"; text: string }>(), [busy, setBusy] = useState(false), [unsure, setUnsure] = useState(false);
  const send = async () => {
    if (busy) return;
    setBusy(true); setNote(undefined);
    try {
      const sent = await api.mail(r.id, { operationId: id, recipient: to.trim(), ...(unsure ? { confirmUndeliverable: true } : {}) });
      setNote({ tone: !["queued", "sent"].includes(sent.status) ? "warning" : "success", text: t(!["queued", "sent"].includes(sent.status) ? "pos.mailTest" : "pos.mailQueued", [sent.recipient]) }); setOpen(false); setUnsure(false); setId(crypto.randomUUID());
    } catch (e) { setUnsure(e instanceof ApiError && e.code === "MAIL_UNDELIVERABLE"); setNote({ tone: "error", text: messageOf(e) }); }
    setBusy(false);
  };
  return <div className="nx-stack">
    {note && <Note tone={note.tone}>{note.text}</Note>}
    {open ? <><TextField id="bonMail" type="email" label={t("pos.mailTo")} value={to} onValue={(v) => { setTo(v); setUnsure(false); }} onEnter={() => void send()}/><div className="nx-actions"><Button size="md" disabled={busy || !to.trim()} onClick={() => void send()}>{t(unsure ? "pos.mailAnyway" : "pos.mailSend")}</Button></div></>
      : <Button kind="ghost" renderIcon={Email} onClick={() => { setOpen(true); }}>{t("pos.mail")}</Button>}
  </div>;
}
export const printIfWanted = (r: Receipt) => { if (recall(AUTO, false)) void printBon(() => api.receiptBon(r.id, false)); };
export const PayButtons = ({ disabled, onPay }: { disabled: boolean; onPay: (m: Method) => void }) => <div className="pos-pay">
  <button type="button" id="payCard" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("card"); }}><Wallet size={24}/><strong>{t("pos.card")}</strong><kbd>F9</kbd></button>
  <button type="button" id="payCash" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("cash"); }}><Money size={24}/><strong>{t("pos.cash")}</strong><kbd>F8</kbd></button>
</div>;
