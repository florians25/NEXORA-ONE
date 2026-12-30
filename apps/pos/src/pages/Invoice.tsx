import { useEffect, useState } from "react";
import type { PageProps } from "../App";
import { DoneDialog, PayButtons, PayDialog, printIfWanted } from "../components/Pay";
import { api, type Method, type OpenInvoice, type Receipt } from "../lib/api";
import { cents, typed } from "../lib/money";
import { recall, remember } from "../lib/store";
import { Card, Note } from "#portal/components/base";
import { SearchBox, TextField } from "#portal/components/form";
import { showError } from "#portal/lib/feedback";
import { day, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

/** Eine Rechnung, die schon geschrieben ist, bar oder mit Karte bezahlen, zum Beispiel bei der Abholung einer Reparatur */
export function InvoicePage({ register, reload }: PageProps) {
  const [q, setQ] = useState(() => recall("findInvoice", "")), [hits, setHits] = useState<OpenInvoice[]>(), [chosen, setChosen] = useState<OpenInvoice & { receiptId: string }>(), [part, setPart] = useState("");
  const [paying, setPaying] = useState<Method>(), [done, setDone] = useState<Receipt>();
  useEffect(() => {
    let on = true;
    // Gescannte Rechnung: gefunden heißt gewählt, es fehlt nur noch die Zahlart
    const scanned = recall("findInvoice", "") === q && !!q;
    if (q.length !== 1) api.invoices(q).then((x) => { if (!on) return; setHits(x); const hit = scanned ? x.find((i) => i.number === q) : undefined; if (scanned) remember("findInvoice", null); if (hit) setChosen({ ...hit, receiptId: crypto.randomUUID() }); }, showError);
    return () => { on = false; };
  }, [q]);
  const amount = part.trim() ? typed(part) : chosen?.open, ok = !!chosen && amount !== undefined && cents(amount) > 0n && cents(amount) <= cents(chosen.open);
  return <div className="nx-page"><h1>{t("pos.page.invoice")}</h1>
    <SearchBox value={q} label={t("pos.invoiceFind")} onSearch={(v) => { setQ(v); setHits(undefined); setChosen(undefined); }}/>
    {!q && hits && hits.length > 0 && <h2>{t("pos.openInvoices")}</h2>}
    {hits && (hits.length ? <table className="pos-table"><thead><tr><th>{t("pos.invoice")}</th><th>{t("pos.customer")}</th><th>{t("pos.date")}</th><th className="pos-end">{t("pos.openAmount")}</th></tr></thead>
      <tbody>{hits.map((i) => <tr key={i.id} aria-current={chosen?.id === i.id || undefined}><td><button type="button" className="pos-pick" onClick={() => { setChosen({ ...i, receiptId: crypto.randomUUID() }); setPart(""); }}><strong>{i.number}</strong></button></td><td>{i.partnerName}</td><td>{day(i.date)}</td><td className="pos-end pos-bold">{money(i.open)}</td></tr>)}</tbody></table>
      : <Note tone="info">{t("pos.noInvoice")}</Note>)}
    {chosen && <Card title={t("pos.payInvoice", [chosen.number])}>
      <TextField label={t("pos.part")} help={t("pos.partHint", [money(chosen.open)])} value={part} onValue={(v) => { setPart(v); setChosen({ ...chosen, receiptId: crypto.randomUUID() }); }} error={part.trim() && !ok ? t("pos.amountInvalid") : undefined}/>
      <PayButtons disabled={!ok} onPay={setPaying}/>
    </Card>}
    {paying && chosen && ok && <PayDialog method={paying} gross={amount} receiptId={chosen.receiptId} send={(pay) => api.payInvoice(register.id, chosen.receiptId, { invoiceId: chosen.id, amount, ...pay })} onClose={() => { setPaying(undefined); }} onDone={(r) => { setPaying(undefined); setDone(r); setChosen(undefined); setHits(undefined); setQ(""); printIfWanted(r); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); void reload(); }}/>}
  </div>;
}
