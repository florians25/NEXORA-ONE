import { Button } from "@carbon/react";
import { Add, Printer, TrashCan } from "@carbon/icons-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { PageProps } from "../App";
import { api, file, type Group, type Page, type Product, type Promotion, type PromotionFull, type PromotionItem, type PromotionReport } from "../lib/api";
import { today } from "../lib/day";
import { typed } from "../lib/money";
import { Facts, Head, Muted, Note, Status } from "#portal/components/base";
import { Check, Choose, Dialog, SearchBox, TextField } from "#portal/components/form";
import { confirmed, run, showError } from "#portal/lib/feedback";
import { day, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { may } from "#portal/lib/session";
import { useForm } from "#portal/lib/useForm";

const TONES = { draft: "warning", planned: "info", active: "success", ended: "none" } as const, STATES = ["active", "planned", "draft", "ended"] as const;
const State = ({ of }: { of: Promotion["status"] }) => <Status text={t(`pos.promo.${of}`)} tone={TONES[of]}/>;
const span = (from: string, to: string) => (from === to ? day(from) : `${day(from)} – ${day(to)}`);
const show = (url: string) => { window.open(url, "_blank", "noopener"); };

/** Aktionen und Angebote: ansehen, vorbereiten, freigeben und auswerten; dazu die Scanliste für den Tresen */
export function PromotionsPage(_: PageProps) {
  const [open, setOpen] = useState<string>();
  if (open === "report") return <PeriodReport onBack={() => { setOpen(undefined); }} onOpen={setOpen}/>;
  return open ? <One key={open} id={open} onBack={() => { setOpen(undefined); }} onOpen={setOpen}/> : <List onOpen={setOpen}/>;
}
const Back = ({ onBack }: { onBack: () => void }) => <Button id="back" kind="ghost" size="sm" onClick={onBack}>{t("pos.promo.all")}</Button>;

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState(""), [status, setStatus] = useState(""), [page, setPage] = useState<Page<Promotion>>(), [dialog, setDialog] = useState<"new" | "scan">();
  useEffect(() => { let on = true; api.promotions(q, status).then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [q, status]);
  return <div className="nx-page pos-full"><Head title={t("pos.page.promotions")}><div className="pos-actions">
    <Button id="scanList" kind="tertiary" renderIcon={Printer} onClick={() => { setDialog("scan"); }}>{t("pos.scanList")}</Button><Button id="promoReport" kind="tertiary" onClick={() => { onOpen("report"); }}>{t("pos.promo.report")}</Button>
    {may("cash.manage") && <Button id="promoNew" renderIcon={Add} onClick={() => { setDialog("new"); }}>{t("pos.promo.new")}</Button>}</div></Head>
    <div className="nx-filter"><SearchBox value={q} label={t("pos.promo.find")} onSearch={setQ}/><Choose size="md" hideLabel label={t("pos.state")} value={status} options={[{ id: "", name: t("pos.all") }, ...STATES.map((id) => ({ id, name: t(`pos.promo.${id}`) }))]} onValue={setStatus}/></div>
    <div className="pos-wide" aria-busy={!page}><table className="pos-table"><thead><tr><th>{t("pos.promo.one")}</th><th>{t("pos.period")}</th><th className="pos-end">{t("pos.goods")}</th><th>{t("pos.state")}</th><th>{t("pos.note")}</th></tr></thead>
      <tbody>{page?.value.map((a) => <tr key={a.id}><td><button type="button" className="pos-pick" onClick={() => { onOpen(a.id); }}><strong>{a.title}</strong></button></td><td>{span(a.validFrom, a.validTo)}</td><td className="pos-end">{a.count}</td><td><State of={a.status}/></td><td>{a.note}</td></tr>)}</tbody></table></div>
    {page && !page.value.length && <Muted>{t("pos.promo.none")}</Muted>}
    {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.promotions(q, status, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    {dialog === "new" && <HeadDialog onDone={(a) => { onOpen(a.id); }} onClose={() => { setDialog(undefined); }}/>}
    {dialog === "scan" && <ScanDialog onClose={() => { setDialog(undefined); }}/>}
  </div>;
}
/** Bezeichnung, Zeitraum und Notiz; nach der Freigabe steht der Zeitraum fest */
function HeadDialog({ of: a, copy, onDone, onClose }: { of?: Promotion; copy?: Promotion; onDone: (a: PromotionFull) => void; onClose: () => void }) {
  const f = useForm({ title: a?.title ?? copy?.title ?? "", validFrom: a?.validFrom ?? today(), validTo: a?.validTo ?? "", note: a?.note ?? copy?.note ?? "" }), fixed = !!a && a.status !== "draft";
  const save = () => {
    if (f.missing(fixed ? ["title"] : ["title", "validFrom", "validTo"])) return;
    const { title, note, validFrom, validTo } = f.values, body = { title, note, ...(fixed ? {} : { validFrom, validTo }) };
    void f.submit(async () => { onDone(a ? await api.changePromotion(a, body) : await api.addPromotion({ ...body, ...(copy ? { copyOf: copy.id } : {}) })); });
  };
  return <Dialog title={t(a ? "pos.promo.edit" : copy ? "pos.promo.copy" : "pos.promo.new")} busy={f.busy} onClose={onClose} action={t(a ? "save" : "pos.priceSave")} onAction={save}>
    <TextField id="promoTitle" required label={t("pos.promo.title")} maxLength={100} {...f.bind("title")} onEnter={save}/>
    {!fixed && <div className="pos-pair"><TextField id="promoFrom" type="date" required label={t("pos.validFrom")} {...f.bind("validFrom")}/><TextField id="promoTo" type="date" required label={t("pos.validTo")} {...f.bind("validTo")}/></div>}
    <TextField id="promoNote" label={t("pos.note")} maxLength={1000} {...f.bind("note")} onEnter={save}/>
  </Dialog>;
}
function ScanDialog({ onClose }: { onClose: () => void }) {
  const [groups, setGroups] = useState<Group[]>([]), [group, setGroup] = useState(""), [bare, setBare] = useState(false);
  useEffect(() => { api.groups().then((g) => { setGroups([...g.value, ...(g.ungrouped ? [{ id: "none", name: t("pos.ungrouped") }] : [])]); }, showError); }, []);
  return <Dialog title={t("pos.scanList")} onClose={onClose} action={t("pos.scanListShow")} onAction={() => { show(file.scanList({ ...(group ? { groupId: group } : {}), ...(bare ? { withoutGtin: "true" } : {}) })); onClose(); }}>
    <p>{t("pos.scanListHint")}</p>
    <Choose label={t("pos.group")} options={[{ id: "", name: t("pos.allGoods") }, ...groups]} value={group} onValue={setGroup}/>
    <Check label={t("pos.withoutGtin")} checked={bare} onValue={setBare}/>
  </Dialog>;
}

function One({ id, onBack, onOpen }: { id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const [a, setA] = useState<PromotionFull>(), [report, setReport] = useState<PromotionReport>(), [dialog, setDialog] = useState<"edit" | "copy" | PromotionItem>();
  const load = useCallback(() => api.promotion(id), [id]);
  useEffect(() => {
    let on = true;
    load().then((x) => { if (!on) return; setA(x); if (x.status === "active" || x.status === "ended") api.promotionReport({ id }).then((r) => { if (on) setReport(r); }, showError); }, (e: unknown) => { showError(e); onBack(); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onBack wechselt bei jedem Zeichnen
  }, [load, id]);
  if (!a) return <div className="nx-page pos-full"><Back onBack={onBack}/></div>;
  const draft = a.status === "draft", manage = may("cash.manage"), edit = draft && manage, problems = a.items.filter((i) => i.problem);
  /** Nach einem Fehler steht der tatsächliche Stand da, zum Beispiel nach einer Änderung an einem anderen Platz */
  const act = async (ask: string, button: string, action: () => Promise<PromotionFull | undefined>, danger = false) => {
    if (ask && !(await confirmed(ask, button, danger))) return;
    if (!(await run(async () => { const next = await action(); if (next) setA(next); else onBack(); }))) setA(await load());
  };
  return <div className="nx-page pos-full"><Back onBack={onBack}/>
    <Head title={a.title}><div className="pos-actions">
      {a.items.length > 0 && <Button id="ownScanList" kind="tertiary" renderIcon={Printer} onClick={() => { show(file.scanList({ promotionId: a.id })); }}>{t("pos.scanList")}</Button>}
      {manage && <Button id="promoCopy" kind="ghost" onClick={() => { setDialog("copy"); }}>{t("pos.promo.copy")}</Button>}
      {manage && <Button id="promoEdit" kind="ghost" onClick={() => { setDialog("edit"); }}>{t("pos.promo.alter")}</Button>}
      {edit && <Button id="promoDelete" kind="ghost" onClick={() => void act(t("pos.promo.dropAsk", [a.title]), t("pos.promo.remove"), async () => { await api.dropPromotion(a); return undefined; }, true)}>{t("pos.promo.remove")}</Button>}
      {manage && (a.status === "active" || a.status === "planned") && <Button id="promoEnd" kind="tertiary" onClick={() => void act(t(a.status === "active" ? "pos.promo.endAsk" : "pos.promo.withdrawAsk"), t(a.status === "active" ? "pos.promo.end" : "pos.promo.withdraw"), () => api.endPromotion(a))}>{t(a.status === "active" ? "pos.promo.end" : "pos.promo.withdraw")}</Button>}
      {edit && <Button id="promoRelease" disabled={!a.items.length} onClick={() => void act(t("pos.promo.releaseAsk", [String(a.items.length), span(a.validFrom, a.validTo)]), t("pos.promo.release"), () => api.releasePromotion(a))}>{t("pos.promo.release")}</Button>}</div></Head>
    <Facts row items={[[t("pos.period"), span(a.validFrom, a.validTo)], [t("pos.state"), <State key="s" of={a.status}/>], [t("pos.promo.releasedBy"), a.releasedBy || "–"], [t("pos.note"), a.note || "–"]]}/>
    {edit && problems.length > 0 && <Note tone="warning">{t("pos.promo.problems", [String(problems.length)])}</Note>}
    {edit && <AddBar a={a} onDone={setA}/>}
    <div className="pos-wide"><table className="pos-table"><thead><tr><th>{t("pos.plu")}</th><th>{t("pos.articleNumber")}</th><th>{t("pos.goods")}</th><th className="pos-end">{t("pos.promo.price")}</th><th className="pos-end">{t("pos.regular")}</th><th className="pos-end">{t("pos.promo.percent")}</th><th className="pos-end">{t("pos.promo.lowest")}</th><th className="pos-end">{t("pos.promo.stock")}</th>{edit && <th/>}</tr></thead>
      <tbody>{a.items.map((i) => <tr key={i.id}><td>{i.plu || "–"}</td><td>{i.number}</td><td><strong>{i.name}</strong>{i.problem && <small className="pos-warn">{t(`pos.promo.${i.problem}`)}{i.conflict ? ` (${i.conflict})` : ""}</small>}</td><td className="pos-end pos-bold">{money(i.gross)}</td><td className="pos-end">{money(i.regular)}</td><td className="pos-end">{quantity(i.percent)} %</td><td className="pos-end">{money(i.lowest)}</td>
        <td className="pos-end">{i.available === null ? "–" : quantity(i.available, i.unit)}{i.planned && <small>{t("pos.promo.plannedOf", [quantity(i.planned, i.unit)])}</small>}</td>
        {edit && <td className="pos-end pos-nowrap"><Button kind="ghost" size="sm" aria-label={`${t("pos.promo.alter")}: ${i.name}`} onClick={() => { setDialog(i); }}>{t("pos.promo.alter")}</Button><Button kind="ghost" size="sm" hasIconOnly renderIcon={TrashCan} iconDescription={`${t("pos.promo.remove")}: ${i.name}`} onClick={() => void act("", "", () => api.dropPromotionItem(a, i.id))}/></td>}</tr>)}</tbody></table></div>
    {!a.items.length && <Muted>{t("pos.promo.noItems")}</Muted>}
    {report && <ReportView r={report} url={{ id }}/>}
    {dialog === "edit" && <HeadDialog of={a} onDone={(x) => { setA(x); setDialog(undefined); }} onClose={() => { setDialog(undefined); }}/>}
    {dialog === "copy" && <HeadDialog copy={a} onDone={(x) => { onOpen(x.id); }} onClose={() => { setDialog(undefined); }}/>}
    {typeof dialog === "object" && <ItemDialog a={a} item={dialog} onDone={(x) => { setA(x); setDialog(undefined); }} onClose={() => { setDialog(undefined); }}/>}
  </div>;
}
/** Artikel aufnehmen: scannen oder tippen, der Nachlass bleibt für den nächsten stehen; oder eine ganze Warengruppe */
function AddBar({ a, onDone }: { a: PromotionFull; onDone: (a: PromotionFull) => void }) {
  const [groups, setGroups] = useState<Group[]>([]), [hits, setHits] = useState<Product[]>([]), f = useForm({ code: "", groupId: "", kind: "percent", percent: "10", gross: "", ending: "99" });
  const { code, groupId, kind, percent, gross, ending } = f.values;
  useEffect(() => { api.groups().then((g) => { setGroups(g.value); }, showError); }, []);
  const pricing = () => (kind === "gross" ? { gross: typed(gross) } : { percent: typed(percent), ...(ending ? { ending } : {}) });
  const add = (what: object) => {
    if (f.missing([kind === "gross" ? "gross" : "percent"])) return;
    void f.submit(async () => {
      onDone(await api.addPromotionItems(a, { ...what, ...pricing() }));
      f.set("code", ""); setHits([]);
      document.querySelector<HTMLInputElement>("#promoCode")?.focus();
    });
  };
  /** Erst der genaue Code; sonst die Treffer zur Auswahl */
  const enter = async () => {
    if (f.missing(["code"])) return;
    const q = code.trim(), found = await api.products(q).catch((e: unknown) => { showError(e); return [] as Product[]; }), exact = found.find((p) => p.plu === q || p.gtin === q || p.number.toLowerCase() === q.toLowerCase()) ?? (found.length === 1 ? found[0] : undefined);
    if (exact || !found.length) add(exact ? { productIds: [exact.id] } : { code: q }); else setHits(found);
  };
  return <section className="pos-addbar" aria-label={t("pos.promo.add")}>
    <div className="pos-addline">
      <TextField id="promoCode" label={t("pos.promo.code")} {...f.bind("code")} onEnter={() => void enter()}/>
      <Choose label={t("pos.promo.kind")} options={[{ id: "percent", name: t("pos.promo.percent") }, { id: "gross", name: t("pos.promo.price") }]} value={kind} onValue={(v) => { f.set("kind", v); }}/>
      {kind === "gross" ? <TextField id="promoGross" inputMode="decimal" label={t("pos.promo.price")} {...f.bind("gross")} onEnter={() => void enter()}/> : <>
        <TextField id="promoPercent" inputMode="decimal" label={t("pos.promo.percent")} {...f.bind("percent")} onEnter={() => void enter()}/>
        <Choose label={t("pos.promo.ending")} options={["", "99", "95", "90", "00"].map((id) => ({ id, name: id ? t("pos.promo.endingAt", [id]) : t("pos.promo.endingNone") }))} value={ending} onValue={(v) => { f.set("ending", v); }}/></>}
      <Button id="promoAdd" size="md" disabled={f.busy} onClick={() => void enter()}>{t("pos.promo.add")}</Button>
    </div>
    {hits.length > 0 && <ul className="pos-plain pos-choices">{hits.slice(0, 8).map((p) => <li key={p.id}><button type="button" className="pos-pick pos-choice" onClick={() => { add({ productIds: [p.id] }); }}><strong>{p.name}</strong><span className="nx-muted">{[p.plu && `PLU ${p.plu}`, p.number, money(p.gross)].filter(Boolean).join(" · ")}</span></button></li>)}</ul>}
    {kind === "percent" && groups.length > 0 && <div className="pos-addline"><Choose label={t("pos.promo.group")} choose={t("pos.pick")} options={groups} value={groupId} onValue={(v) => { f.set("groupId", v); }}/><Button id="promoAddGroup" kind="tertiary" size="md" disabled={!groupId || f.busy} onClick={() => { add({ groupId }); }}>{t("pos.promo.addGroup")}</Button></div>}
  </section>;
}
function ItemDialog({ a, item: i, onDone, onClose }: { a: PromotionFull; item: PromotionItem; onDone: (a: PromotionFull) => void; onClose: () => void }) {
  const f = useForm({ gross: i.gross.replace(".", ","), planned: i.planned ? quantity(i.planned) : "" });
  const save = () => { if (!f.missing(["gross"])) void f.submit(async () => { onDone(await api.changePromotionItem(a, i.id, { gross: typed(f.values.gross), planned: f.values.planned.trim() ? typed(f.values.planned) : null })); }); };
  return <Dialog title={i.name} busy={f.busy} onClose={onClose} action={t("save")} onAction={save}>
    <Facts row items={[[t("pos.regular"), money(i.regular)], [t("pos.promo.lowest"), money(i.lowest)]]}/>
    <div className="pos-pair"><TextField id="itemGross" inputMode="decimal" required label={t("pos.promo.price")} {...f.bind("gross")} onEnter={save}/><TextField id="itemPlanned" inputMode="decimal" label={t("pos.promo.plannedCount")} {...f.bind("planned")} onEnter={save}/></div>
  </Dialog>;
}

type Scope = { id: string } | { from: string; to: string };
/** Der Bericht als Tabelle; Rohertrag nur, wenn der Server ihn liefert */
function ReportView({ r, url, onOpen }: { r: PromotionReport; url: Scope; onOpen?: (id: string) => void }) {
  const inside = r.totals.margin !== undefined;
  const margin = (x: { margin?: string | null; marginPercent?: string | null }): ReactNode => (x.margin ? <>{money(x.margin)}{x.marginPercent && <small>{quantity(x.marginPercent)} %</small>}</> : "–");
  return <section className="nx-stack" aria-label={t("pos.promo.report")}><div className="nx-head"><h2>{t("pos.promo.report")}</h2><div className="pos-actions"><Button id="reportPdf" kind="ghost" size="md" renderIcon={Printer} onClick={() => { show(file.promotionReport(url, "pdf")); }}>PDF</Button><Button id="reportCsv" kind="ghost" size="md" onClick={() => { window.location.assign(file.promotionReport(url, "csv")); }}>CSV</Button></div></div>
    <Muted>{t("pos.promo.reportInfo", [span(r.from, r.until), span(r.beforeFrom, r.beforeTo)])}</Muted>
    <div className="pos-wide"><table className="pos-table" id="promoTable"><thead><tr><th>{t("pos.goods")}</th>{onOpen && <th>{t("pos.promo.one")}</th>}<th className="pos-end">{t("pos.promo.price")}</th><th className="pos-end">{t("pos.amountSold")}</th><th className="pos-end">{t("pos.revenue")}</th><th className="pos-end">{t("pos.promo.saved")}</th><th className="pos-end">{t("pos.promo.before")}</th><th className="pos-end">{t("pos.promo.change")}</th><th className="pos-end">{t("pos.promo.stock")}</th>{inside && <th className="pos-end">{t("pos.promo.margin")}</th>}</tr></thead>
      <tbody>{r.rows.map((x) => <tr key={`${x.promotionId} ${x.number}`}><td><strong>{x.name}</strong><small>{[x.plu && `PLU ${x.plu}`, x.number].filter(Boolean).join(" · ")}</small></td>{onOpen && <td><button type="button" className="pos-pick" onClick={() => { onOpen(x.promotionId); }}>{x.promotion}</button></td>}<td className="pos-end">{money(x.gross)}<small>{t("pos.promo.insteadOf", [money(x.regular)])}</small></td>
        <td className="pos-end pos-bold">{quantity(x.quantity)}{x.planned && <small>{t("pos.promo.plannedOf", [quantity(x.planned)])}</small>}</td><td className="pos-end">{money(x.revenue)}</td><td className="pos-end">{money(x.saved)}</td><td className="pos-end">{quantity(x.before)}</td><td className="pos-end">{x.change === null ? "–" : `${Number(x.change) > 0 ? "+" : ""}${quantity(x.change)} %`}</td><td className="pos-end">{x.available === null ? "–" : quantity(x.available)}</td>{inside && <td className="pos-end">{margin(x)}</td>}</tr>)}</tbody>
      {r.rows.length > 0 && <tfoot><tr><th colSpan={onOpen ? 3 : 2}>{t("pos.promo.receipts", [String(r.receipts)])}</th><th className="pos-end">{quantity(r.totals.quantity)}</th><th className="pos-end">{money(r.totals.revenue)}</th><th className="pos-end">{money(r.totals.saved)}</th><th className="pos-end">{quantity(r.totals.before)}</th><th/><th/>{inside && <th className="pos-end">{margin(r.totals)}</th>}</tr></tfoot>}</table></div>
    {!r.rows.length && <Muted>{t("pos.promo.reportNone")}</Muted>}
  </section>;
}
function PeriodReport({ onBack, onOpen }: { onBack: () => void; onOpen: (id: string) => void }) {
  const [[from, to], setSpan] = useState([`${today().slice(0, 8)}01`, today()]), [r, setR] = useState<PromotionReport>(), ok = !!from && !!to && from <= to;
  useEffect(() => { let on = true; if (ok) api.promotionReport({ from: from!, to: to! }).then((x) => { if (on) setR(x); }, showError); return () => { on = false; }; }, [from, to, ok]);
  return <div className="nx-page pos-full"><Back onBack={onBack}/><div className="pos-filter"><TextField id="reportFrom" type="date" label={t("pos.from")} value={from!} onValue={(v) => { setSpan([v, to!]); }}/><TextField id="reportTo" type="date" label={t("pos.to")} value={to!} onValue={(v) => { setSpan([from!, v]); }}/></div>
    {!ok && <Note tone="warning">{t("pos.rangeInvalid")}</Note>}{ok && r && <ReportView r={r} url={{ from: from!, to: to! }} onOpen={onOpen}/>}</div>;
}
