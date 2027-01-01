import { useEffect, useState } from "react";
import type { PageProps } from "../App";
import { DoneDialog, PayButtons, PayDialog, printPapers } from "../components/Pay";
import { api, type Method, type OpenInvoice, type Receipt, type Redeemed } from "../lib/api";
import { cents, text, typed } from "../lib/money";
import { recall, remember } from "../lib/store";
import { Card, Note } from "#portal/components/base";
import { SearchBox, TextField } from "#portal/components/form";
import { messageOf, showError } from "#portal/lib/feedback";
import { day, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

const VOUCHER_STATE = { empty: "pos.voucherEmpty", expired: "pos.voucherExpired", blocked: "pos.voucherBlocked" };
/** Eine Rechnung, die schon geschrieben ist, bar oder mit Karte bezahlen, zum Beispiel bei der Abholung einer Reparatur */
export function InvoicePage({ register, reload }: PageProps) {
  const [q, setQ] = useState(() => recall("findInvoice", "")), [hits, setHits] = useState<OpenInvoice[]>(), [chosen, setChosen] = useState<OpenInvoice & { receiptId: string }>(), [part, setPart] = useState("");
  const [paying, setPaying] = useState<Method>(), [done, setDone] = useState<Receipt>(), [vouchers, setVouchers] = useState<{ code: string; balance: string }[]>([]);
  useEffect(() => {
    let on = true;
    // Gescannte Rechnung: gefunden heißt gewählt, es fehlt nur noch die Zahlart
    const scanned = recall("findInvoice", "") === q && !!q;
    if (q.length !== 1) api.invoices(q).then((x) => { if (!on) return; setHits(x); const hit = scanned ? x.find((i) => i.number === q) : undefined; if (scanned) remember("findInvoice", null); if (hit) { setChosen({ ...hit, receiptId: crypto.randomUUID() }); setVouchers([]); } }, showError);
    return () => { on = false; };
  }, [q]);
  const amount = part.trim() ? typed(part) : chosen?.open, ok = !!chosen && amount !== undefined && cents(amount) > 0n && cents(amount) <= cents(chosen.open);
  // Gutscheine in der Reihenfolge der Eingabe bis zum offenen Betrag, wie der Server sie anrechnet
  let rest = ok ? cents(amount) : 0n;
  const redeemed = vouchers.map((v): Redeemed => { const used = cents(v.balance) < rest ? cents(v.balance) : rest; rest -= used; return { ...v, amount: text(used), left: text(cents(v.balance) - used) }; }), due = text(rest);
  const redeem = async (input: string): Promise<string> => {
    const code = input.replace(/[\s-]/g, "");
    if (vouchers.some((v) => v.code === code)) return t("pos.voucherTwice");
    try {
      const v = await api.findVoucher(code);
      if (v.status !== "active") return t(VOUCHER_STATE[v.status]);
      if (v.training !== (register.mode === "training")) return t(v.training ? "pos.voucherTraining" : "pos.voucherLive");
      setVouchers([...vouchers, { code, balance: v.balance }]);
      return "";
    } catch (e) { return messageOf(e); }
  };
  const choose = (i: OpenInvoice) => { setChosen({ ...i, receiptId: crypto.randomUUID() }); setPart(""); setVouchers([]); };
  return <div className="nx-page"><h1>{t("pos.page.invoice")}</h1>
    <SearchBox value={q} label={t("pos.invoiceFind")} onSearch={(v) => { setQ(v); setHits(undefined); setChosen(undefined); }}/>
    {!q && hits && hits.length > 0 && <h2>{t("pos.openInvoices")}</h2>}
    {hits && (hits.length ? <table className="pos-table"><thead><tr><th>{t("pos.invoice")}</th><th>{t("pos.customer")}</th><th>{t("pos.date")}</th><th className="pos-end">{t("pos.openAmount")}</th></tr></thead>
      <tbody>{hits.map((i) => <tr key={i.id} aria-current={chosen?.id === i.id || undefined}><td><button type="button" className="pos-pick" onClick={() => { choose(i); }}><strong>{i.number}</strong></button></td><td>{i.partnerName}</td><td>{day(i.date)}</td><td className="pos-end pos-bold">{money(i.open)}</td></tr>)}</tbody></table>
      : <Note tone="info">{t("pos.noInvoice")}</Note>)}
    {chosen && <Card title={t("pos.payInvoice", [chosen.number])}>
      <TextField label={t("pos.part")} help={t("pos.partHint", [money(chosen.open)])} value={part} onValue={(v) => { setPart(v); setChosen({ ...chosen, receiptId: crypto.randomUUID() }); }} error={part.trim() && !ok ? t("pos.amountInvalid") : undefined}/>
      <PayButtons disabled={!ok} free={ok && rest === 0n} onPay={setPaying}/>
    </Card>}
    {paying && chosen && ok && <PayDialog method={paying} bill={{ total: amount, goods: true, redeemed, due }} receiptId={chosen.receiptId} redeem={redeem} onDrop={(code) => { setVouchers(vouchers.filter((v) => v.code !== code)); }} send={(pay) => api.payInvoice(register.id, chosen.receiptId, { invoiceId: chosen.id, amount, ...(vouchers.length ? { vouchers: vouchers.map((v) => v.code) } : {}), ...pay })} onClose={() => { setPaying(undefined); }} onDone={(r) => { setPaying(undefined); setDone(r); setChosen(undefined); setHits(undefined); setQ(""); printPapers(r); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); void reload(); }}/>}
  </div>;
}
