import { Button } from "@carbon/react";
import { Money, Wallet } from "@carbon/icons-react";
import { ApiError } from "nexora/ui/service/Api";
import { useState } from "react";
import { Note } from "#portal/components/base";
import { Check, Dialog, TextField } from "#portal/components/form";
import { messageOf } from "#portal/lib/feedback";
import { money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { api, type Method, type Receipt } from "../lib/api";
import { cents, likely, pressed, text, typed } from "../lib/money";
import { recall, remember } from "../lib/store";
import { BonView, printBon } from "./Bon";
import { Keypad, stay } from "./Keypad";

interface PayProps { method: Method; gross: string; receiptId: string; /** am Ziffernblock schon eingetippt */ typedIn?: string; send: (pay: { payment: Method; tendered?: string }) => Promise<Receipt>; onDone: (r: Receipt) => void; onClose: () => void }
/** Bezahlen. Bricht die Verbindung ab, bucht ein zweiter Versuch mit derselben Kennung nicht doppelt. */
export function PayDialog({ method, gross, receiptId, typedIn = "", send, onDone, onClose }: PayProps) {
  const [given, setGiven] = useState(typedIn), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const amount = given.trim() ? typed(given) : gross, change = amount === undefined ? undefined : cents(amount) - cents(gross), enough = change !== undefined && change >= 0n;
  const pay = async (tendered = amount) => {
    if (busy || (method === "cash" && !tendered)) return;
    setBusy(true); setMessage("");
    try { onDone(await send({ payment: method, ...(method === "cash" && given.trim() ? { tendered } : {}) })); return; } catch (e) {
      // Der erste Versuch kam doch an: seinen Beleg zeigen
      if (e instanceof ApiError && e.code === "OPERATION_REUSED") { const r = await api.receipt(receiptId).catch(() => undefined); if (r?.status === "finished") { onDone(r); return; } }
      setMessage(messageOf(e));
    }
    setBusy(false);
  };
  return <Dialog title={t(method === "cash" ? "pos.payCash" : "pos.payCard")} busy={busy} onClose={onClose} action={t(method === "cash" ? "pos.book" : "pos.cardBook")} onAction={() => void pay()} disabled={method === "cash" && !enough}>
    <p className="pos-due"><span>{t("pos.due")}</span><strong>{money(gross)}</strong></p>
    {message && <Note tone="error">{message}</Note>}
    {method === "card" ? <p>{t("pos.cardHint")}</p> : <>
      <TextField id="given" label={t("pos.given")} help={t("pos.givenHint")} value={given} onValue={setGiven} onEnter={() => { if (enough) void pay(); }} error={given.trim() && amount === undefined ? t("pos.amountInvalid") : undefined}/>
      <div className="nx-actions" role="group" aria-label={t("pos.given")}>{likely(gross).map((v) => <Button key={v} kind="tertiary" size="md" onClick={() => { setGiven(text(cents(v)).replace(".", ",").replace(",00", "")); }}>{money(v)}</Button>)}</div>
      <p className="pos-due" aria-live="polite"><span>{t("pos.change")}</span><strong>{change === undefined || change < 0n ? "–" : money(text(change))}</strong></p>
      <Keypad onDigit={(key) => { setGiven((v) => pressed(v, key)); }} top={[{ id: "givenClear", label: "C", name: t("pos.key.clear"), press: () => { setGiven(""); } }]}/>
    </>}
  </Dialog>;
}

const AUTO = "autoPrint";
/** Nach dem Buchen: Rückgeld, Bon und weiter */
export function DoneDialog({ receipt: r, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [auto, setAuto] = useState(() => recall(AUTO, false));
  return <Dialog title={t("pos.done", [r.number])} cancel={t("close")} action={t("pos.next")} onAction={onClose} onClose={onClose}>
    {r.training && <Note tone="warning">{t("pos.trainingBon")}</Note>}
    {!r.training && r.tse.state === "failed" && <Note tone="warning">{t("pos.tseFailed")}</Note>}
    {r.change !== null && <p className="pos-due pos-change"><span>{t("pos.change")}</span><strong>{money(r.change)}</strong></p>}
    <BonView id={r.id} load={() => api.receiptBon(r.id, false)}/>
    <Check label={t("pos.auto")} checked={auto} onValue={(on) => { setAuto(on); remember(AUTO, on); }}/>
  </Dialog>;
}
export const printIfWanted = (r: Receipt) => { if (recall(AUTO, false)) void printBon(() => api.receiptBon(r.id, false)); };
export const PayButtons = ({ disabled, onPay }: { disabled: boolean; onPay: (m: Method) => void }) => <div className="pos-pay">
  <button type="button" id="payCard" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("card"); }}><Wallet size={24}/><strong>{t("pos.card")}</strong><kbd>F9</kbd></button>
  <button type="button" id="payCash" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("cash"); }}><Money size={24}/><strong>{t("pos.cash")}</strong><kbd>F8</kbd></button>
</div>;
