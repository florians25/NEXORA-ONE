import { Button } from "@carbon/react";
import { CertificateCheck, Close, Email, Gift, Money, Printer, Wallet } from "@carbon/icons-react";
import { ApiError } from "nexora/ui/service/Api";
import { useEffect, useRef, useState } from "react";
import { Note } from "#portal/components/base";
import { Check, Dialog, TextField } from "#portal/components/form";
import { messageOf } from "#portal/lib/feedback";
import { day, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { api, type Method, type Pay, type Qr, type Receipt, type Redeemed } from "../lib/api";
import { hintOf } from "../lib/cart";
import { releaseChange, showChange, showQr } from "../lib/display";
import { cents, changePieces, pressed, tenderSuggestions, text, typed } from "../lib/money";
import { recall, remember } from "../lib/store";
import { BonView, printAll, printBon, QrCode } from "./Bon";
import { Keypad, stay } from "./Keypad";

/** Was zu bezahlen ist: Summe, abgezogene Gutscheine und der Betrag, der bar oder mit Karte kommt */
export interface Bill { total: string; /** Ist Ware dabei? Gutscheine bezahlen keine Gutscheine */ goods: boolean; redeemed: Redeemed[]; due: string }
/** Eingelöste Gutscheine als Zeilen zwischen Summe und Zahlbetrag */
export const RedeemedRows = ({ redeemed, onDrop }: { redeemed: Redeemed[]; onDrop?: ((code: string) => void) | undefined }) => <>{redeemed.map((r) => <p key={r.code} className="pos-off pos-redeemed"><span>{t("pos.voucherOf", [hintOf(r.code)])}<small>{t("pos.voucherLeft", [money(r.left)])}</small></span><strong>−{money(r.amount)}</strong>{onDrop && <button type="button" aria-label={t("pos.voucherDrop", [hintOf(r.code)])} title={t("pos.voucherDrop", [hintOf(r.code)])} onClick={() => { onDrop(r.code); }}><Close size={20}/></button>}</p>)}</>;
const COIN = (value: number) => (value >= 100 ? `${value / 100}\u00a0€` : `${value}\u00a0ct`);
/** Rückgeld in Scheinen und Münzen, damit niemand im Kopf rechnet */
export const Pieces = ({ amount }: { amount: string }) => { const all = changePieces(amount); return all.length ? <ul className="pos-pieces" aria-label={t("pos.pieces")}>{all.map((p) => <li key={p.value}><span>{p.count} ×</span><strong>{COIN(p.value)}</strong></li>)}</ul> : null; };

/** Gutschein scannen oder eintippen. Der Scanner schließt mit der Eingabetaste ab, damit ist er angerechnet. */
export function VoucherEntry({ redeem, onDone }: { redeem: (code: string) => Promise<string>; onDone?: () => void }) {
  const [code, setCode] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (!code.trim()) { setMessage(t("pos.voucherScan")); return; }
    setBusy(true);
    const problem = await redeem(code);
    setBusy(false); setMessage(problem);
    if (!problem) { setCode(""); onDone?.(); }
  };
  return <div className="pos-inline"><TextField id="voucherCode" inputMode="numeric" autoComplete="off" maxLength={40} label={t("pos.voucherCode")} help={t("pos.voucherCodeHint")} value={code} onValue={(v) => { setCode(v); setMessage(""); }} onEnter={() => void go()} error={message || undefined}/><Button id="voucherTake" kind="tertiary" size="md" disabled={busy} onClick={() => void go()}>{t("pos.redeem")}</Button></div>;
}

interface PayProps { method: Method; bill: Bill; /** neuer Zahlbetrag wird noch gerechnet */ waiting?: boolean; receiptId: string; /** am Ziffernblock schon eingetippt */ typedIn?: string; redeem: (code: string) => Promise<string>; onDrop: (code: string) => void; send: (pay: Pay) => Promise<Receipt>; onDone: (r: Receipt) => void; onClose: () => void }
/** Bezahlen. Bricht die Verbindung ab, bucht ein zweiter Versuch mit derselben Kennung nicht doppelt. */
export function PayDialog({ method, bill, waiting = false, receiptId, typedIn = "", redeem, onDrop, send, onDone, onClose }: PayProps) {
  const [given, setGiven] = useState(typedIn), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [split, setSplit] = useState(false), [part, setPart] = useState(""), [voucher, setVoucher] = useState(false);
  const gross = bill.due, free = cents(gross) === 0n, cash = method === "cash" && !free;
  // Geteilt: ein Teil am Kartengerät, der Rest bar
  const byCard = split ? typed(part) : "0.00", cardOk = !split || (byCard !== undefined && cents(byCard) > 0n && cents(byCard) < cents(gross)), due = cardOk ? text(cents(gross) - cents(byCard!)) : gross;
  const amount = given.trim() ? typed(given) : due, change = amount === undefined ? undefined : cents(amount) - cents(due), enough = cardOk && change !== undefined && change >= 0n, ready = !waiting && (!cash || enough);
  const pay = async () => {
    if (busy || !ready) return;
    setBusy(true); setMessage("");
    try { onDone(await send({ payment: free ? "cash" : method, ...(cash && given.trim() ? { tendered: amount! } : {}), ...(cash && split ? { card: byCard! } : {}) })); return; } catch (e) {
      // Der erste Versuch kam doch an: seinen Beleg zeigen
      if (e instanceof ApiError && e.code === "OPERATION_REUSED") { const r = await api.receipt(receiptId).catch(() => undefined); if (r?.status === "finished") { onDone(r); return; } }
      setMessage(messageOf(e));
    }
    setBusy(false);
  };
  /** Mit dem Gutschein ändert sich der Zahlbetrag: Gegeben beginnt von vorn */
  const again = () => { setGiven(""); setSplit(false); setPart(""); setVoucher(false); };
  const sums = <>
    {bill.redeemed.length > 0 && <><p className="pos-off"><span>{t("pos.sum")}</span><strong>{money(bill.total)}</strong></p><RedeemedRows redeemed={bill.redeemed} onDrop={(code) => { again(); onDrop(code); }}/></>}
    <p className="pos-due pos-change pos-topay"><span>{t("pos.due")}</span><strong>{waiting ? "…" : money(gross)}</strong></p>
    {message && <Note tone="error">{message}</Note>}
  </>;
  const more = !free && bill.goods && (voucher ? <VoucherEntry redeem={redeem} onDone={again}/> : <Button id="payVoucher" kind="ghost" size="md" renderIcon={CertificateCheck} onClick={() => { setVoucher(true); }}>{t("pos.voucherRedeem")}</Button>);
  return <Dialog size={cash ? "md" : "sm"} title={t(free ? "pos.payNone" : cash ? "pos.payCash" : "pos.payCard")} busy={busy} onClose={onClose} action={t(free ? "pos.finish" : cash ? "pos.book" : "pos.cardBook")} onAction={() => void pay()} disabled={!ready}>
    {!cash ? <>{sums}<p>{t(free ? "pos.payNoneHint" : "pos.cardHint")}</p>{more}</> : <div className="pos-paybox"><div className="nx-stack">
      {sums}
      <TextField id="given" inputMode="decimal" label={t("pos.given")} help={t("pos.givenHint")} value={given} onValue={setGiven} onEnter={() => void pay()} error={given.trim() && amount === undefined ? t("pos.amountInvalid") : undefined}/>
      <div className="pos-back"><p className="pos-due" aria-live="polite"><span>{t("pos.change")}</span><strong>{change === undefined || change < 0n ? "–" : money(text(change))}</strong></p>{change !== undefined && change > 0n && <Pieces amount={text(change)}/>}</div>
      <Check label={t("pos.split")} checked={split} onValue={(on) => { setSplit(on); setPart(""); setGiven(""); }}/>
      {split && <><TextField id="cardPart" inputMode="decimal" label={t("pos.splitCard")} help={t("pos.splitHint")} value={part} onValue={setPart} error={part.trim() && !cardOk ? t("pos.splitInvalid", [money(gross)]) : undefined}/>{cardOk && <p className="pos-off"><span>{t("pos.splitCash")}</span><strong>{money(due)}</strong></p>}</>}
      {more}
    </div><div className="nx-stack">
      <div className="pos-notes" role="group" aria-label={t("pos.given")}>{tenderSuggestions(due).map((v, i) => <button type="button" key={v} onMouseDown={stay} onClick={() => { setGiven(v.replace(".", ",").replace(",00", "")); }}>{money(v)}{i === 0 && <small>{t("pos.exact")}</small>}</button>)}</div>
      <Keypad onDigit={(key) => { setGiven((v) => pressed(v, key)); }} top={[{ id: "givenClear", label: "C", name: t("pos.key.clear"), press: () => { setGiven(""); } }]}/>
    </div></div>}
  </Dialog>;
}

const AUTO = "autoPrint";
/** Papiere, die zum Beleg gehören: verkaufte Gutscheine und der Abholschein */
const papersOf = (r: Receipt) => [...r.vouchers.filter((v) => v.sold).map((v) => () => api.voucherBon(v.id)), ...(r.pickup?.status === "open" ? [() => api.pickupBon(r.pickup!.id)] : [])];
/** Ohne Gutschein und Abholschein geht der Kunde nicht: Sie werden immer gedruckt, der Bon auf Wunsch */
export const printPapers = (r: Receipt) => { void printAll([...(recall(AUTO, false) ? [() => api.receiptBon(r.id, false)] : []), ...papersOf(r)]); };
/** Weitere Ausdrucke zum Beleg */
export function MorePapers({ receipt: r }: { receipt: Receipt }) {
  const gift = r.kind === "sale" && r.voidedBy === null && r.lines.some((l) => l.businessCase === "Umsatz");
  return <>{gift && <Button id="giftBon" kind="ghost" renderIcon={Gift} onClick={() => void printBon(() => api.giftBon(r.id))}>{t("pos.giftBon")}</Button>}
    {r.vouchers.filter((v) => v.sold).map((v) => <Button key={v.id} kind="ghost" renderIcon={Printer} onClick={() => void printBon(() => api.voucherBon(v.id))}>{t("pos.voucherPrint", [v.hint, money(v.amount)])}</Button>)}
    {r.pickup && r.pickup.status !== "cancelled" && <Button id="pickupBon" kind="ghost" renderIcon={Printer} onClick={() => void printBon(() => api.pickupBon(r.pickup!.id))}>{t("pos.pickupPrint", [r.pickup.number])}</Button>}</>;
}

/** Nach dem Buchen: Rückgeld, Bon und weiter */
export function DoneDialog({ receipt: r, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [auto, setAuto] = useState(() => recall(AUTO, false)), [qr, setQr] = useState<Qr>(), top = useRef<HTMLDivElement>(null), used = r.vouchers.filter((v) => !v.sold), sold = r.vouchers.filter((v) => v.sold), isSale = r.kind === "sale" || r.kind === "invoice_payment";
  // Das Rückgeld steht oben und muss zu sehen sein; das Fenster selbst spränge zum ersten Eingabefeld darunter
  useEffect(() => { const timer = setTimeout(() => { top.current?.focus(); top.current?.closest(".cds--modal-content")?.scrollTo(0, 0); }, 50); return () => { clearTimeout(timer); }; }, []);
  useEffect(() => {
    showChange(r);
    // Ohne Link bleibt nur der Code weg; der Verkauf ist längst gebucht
    api.link(r.id).then((x) => { setQr(x.qr); showQr(r.id, x.qr); }, () => undefined);
    return releaseChange;
  }, [r]);
  return <Dialog size="md" title={t("pos.done", [r.number])} cancel={t("close")} action={t("pos.next")} onAction={onClose} onClose={onClose}>
    <div className="pos-paybox"><div ref={top} tabIndex={-1} className="nx-stack pos-top">
      {r.change !== null && <div className="pos-back"><p className="pos-due"><span>{t("pos.change")}</span><strong>{money(r.change)}</strong></p>{cents(r.change) > 0n && <Pieces amount={r.change}/>}</div>}
      {r.training && <Note tone="warning">{t("pos.trainingBon")}</Note>}
      {!r.training && r.tse.state === "failed" && <Note tone="warning">{t("pos.tseFailed")}</Note>}
      <div className="pos-sums">
        {cents(r.discount) > 0n && <p className="pos-off"><span>{t("pos.discountTotal")}</span><strong>−{money(r.discount)}</strong></p>}
        {isSale && used.length > 0 && <><p className="pos-off"><span>{t("pos.sum")}</span><strong>{money(r.total)}</strong></p>{used.map((v) => <p key={v.id} className="pos-off"><span>{t("pos.voucherOf", [v.hint])}<small>{t("pos.voucherLeft", [money(v.balance)])}</small></span><strong>{money(v.amount)}</strong></p>)}</>}
        <p className="pos-due"><span>{t(!isSale ? "pos.payout" : used.length ? "pos.paid" : "pos.sum")}</span><strong>{money(r.gross)}</strong></p>
        {r.tendered !== null && <p className="pos-off"><span>{t("pos.given")}</span><strong>{money(r.tendered)}</strong></p>}
      </div>
      {sold.map((v) => <p key={v.id}>{t("pos.voucherIssued", [v.hint, money(v.amount), day(v.expiresOn)])}</p>)}
      {r.pickup && <p>{t("pos.pickupIssued", [r.pickup.number])}</p>}
      {qr && <div className="pos-phone"><QrCode qr={qr} label={t("pos.toPhone")}/><p><strong>{t("pos.toPhone")}</strong><span className="nx-muted">{t("pos.toPhoneHint")}</span></p></div>}
      <Check label={t("pos.auto")} checked={auto} onValue={(on) => { setAuto(on); remember(AUTO, on); }}/></div>
    <div className="nx-stack"><BonView id={r.id} load={() => api.receiptBon(r.id, false)}/><div className="pos-papers"><MorePapers receipt={r}/><MailBon receipt={r}/></div></div></div>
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
/** Nichts zu zahlen heißt: Gutscheine oder Anzahlungen decken alles, es fließt kein Geld */
export const PayButtons = ({ disabled, free = false, onPay }: { disabled: boolean; free?: boolean; onPay: (m: Method) => void }) => (free ? <div className="pos-pay pos-pay-one"><button type="button" id="payNone" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("cash"); }}><strong>{t("pos.payNone")}</strong><kbd>F8</kbd></button></div> : <div className="pos-pay">
  <button type="button" id="payCard" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("card"); }}><Wallet size={24}/><strong>{t("pos.card")}</strong><kbd>F9</kbd></button>
  <button type="button" id="payCash" disabled={disabled} onMouseDown={stay} onClick={() => { onPay("cash"); }}><Money size={24}/><strong>{t("pos.cash")}</strong><kbd>F8</kbd></button>
</div>);
