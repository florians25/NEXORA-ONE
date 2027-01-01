import { useEffect, useState } from "react";
import type { PageProps } from "../App";
import { api, type Report } from "../lib/api";
import { cents } from "../lib/money";
import { Card, Facts, Muted, Note } from "#portal/components/base";
import { Choose, TextField } from "#portal/components/form";
import { showError } from "#portal/lib/feedback";
import { day, money, quantity } from "#portal/lib/format";
import { dayOf } from "../lib/day";
import { t } from "#portal/lib/i18n";

const back = (n: number) => dayOf(new Date(Date.now() - n * 86_400_000));
const RANGES: Record<string, () => [string, string]> = { today: () => [back(0), back(0)], yesterday: () => [back(1), back(1)], week: () => [back(6), back(0)], month: () => [`${back(0).slice(0, 8)}01`, back(0)] };

/** Tabelle mit einem schmalen Balken je Zeile; die Zahl daneben trägt die Aussage, der Balken nur den Vergleich */
function Bars({ title, first, rows, extra }: { title: string; first: string; rows: { name: string; gross: string; more?: string | undefined }[]; extra?: string }) {
  const top = rows.reduce((n, r) => (cents(r.gross) > n ? cents(r.gross) : n), 1n);
  return <Card title={title}>{rows.length ? <table className="pos-table"><thead><tr><th>{first}</th>{extra && <th className="pos-end">{extra}</th>}<th className="pos-end">{t("pos.revenue")}</th></tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}><td>{r.name}<span className="pos-meter" aria-hidden="true"><span style={{ inlineSize: `${cents(r.gross) > 0n ? Number(cents(r.gross) * 100n / top) : 0}%` }}/></span></td>{extra && <td className="pos-end">{r.more}</td>}<td className="pos-end pos-bold">{money(r.gross)}</td></tr>)}</tbody></table> : <Muted>{t("pos.reportEmpty")}</Muted>}</Card>;
}

/** Was lief wann: Umsatz nach Stunde oder Tag, Artikel, Warengruppe und Person */
export function ReportPage({ register: r }: PageProps) {
  const [range, setRange] = useState("today"), [[from, to], setSpan] = useState(RANGES.today!()), [data, setData] = useState<Report>();
  const ok = !!from && !!to && from <= to;
  useEffect(() => {
    let on = true;
    if (ok) api.report(r.id, from, to).then((x) => { if (on) setData(x); }, showError);
    return () => { on = false; };
  }, [r.id, from, to, ok]);
  return <div className="nx-page"><h1>{t("pos.page.report")}</h1>
    <div className="pos-filter">
      <Choose label={t("pos.period")} options={[...Object.keys(RANGES), "own"].map((k) => ({ id: k, name: t(`pos.range.${k}`) }))} value={range} onValue={(k) => { setRange(k); if (RANGES[k]) setSpan(RANGES[k]()); }}/>
      {range === "own" && <><TextField type="date" label={t("pos.from")} value={from} onValue={(v) => { setSpan([v, to]); }}/><TextField type="date" label={t("pos.to")} value={to} onValue={(v) => { setSpan([from, v]); }}/></>}
    </div>
    {!ok && <Note tone="warning">{t("pos.rangeInvalid")}</Note>}
    {ok && data && <>
      {r.mode === "training" && <Note tone="info">{t("pos.reportTraining")}</Note>}
      <Card><Facts row items={[[t("pos.revenue"), <strong key="r" className="pos-big">{money(data.revenue)}</strong>, "reportRevenue"], [t("pos.netRevenue"), money(data.net)], [t("pos.sales"), String(data.sales)], [t("pos.average"), money(data.average)], [t("pos.cash"), money(data.cash)], [t("pos.card"), money(data.card)], [t("pos.returned"), money(data.returns)], [t("pos.vouchersOpen"), t("pos.vouchersOpenValue", [data.vouchers.count, money(data.vouchers.balance)]), "vouchersOpen"]]}/></Card>
      <div className="pos-report">
        {from === to ? <Bars title={t("pos.byHour")} first={t("pos.hour")} extra={t("pos.sales")} rows={data.hours.map((h) => ({ name: t("pos.hourOf", [h.hour, h.hour + 1]), gross: h.gross, more: String(h.sales) }))}/>
          : <Bars title={t("pos.byDay")} first={t("pos.date")} extra={t("pos.sales")} rows={data.days.map((d) => ({ name: day(d.day), gross: d.gross, more: String(d.sales) }))}/>}
        <Bars title={t("pos.byProduct")} first={t("pos.goods")} extra={t("pos.amountSold")} rows={data.products.map((p) => ({ name: p.name, gross: p.gross, more: quantity(p.quantity, p.unit) }))}/>
        <Bars title={t("pos.byGroup")} first={t("pos.group")} rows={data.groups.map((g) => ({ name: g.name || t("pos.ungrouped"), gross: g.gross }))}/>
        <Bars title={t("pos.byOperator")} first={t("pos.operator")} extra={t("pos.sales")} rows={data.operators.map((o) => ({ name: o.name, gross: o.gross, more: String(o.sales) }))}/>
        {data.sellers.length > 0 && <Bars title={t("pos.bySeller")} first={t("pos.seller")} extra={t("pos.slipsPaid")} rows={data.sellers.map((o) => ({ name: o.name, gross: o.gross, more: String(o.sales) }))}/>}
      </div>
    </>}
  </div>;
}
