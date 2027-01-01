import { Button } from "@carbon/react";
import { Add } from "@carbon/icons-react";
import { useCallback, useEffect, useState } from "react";
import type { PageProps } from "../App";
import { api, type Page, type Product, type ShopPrice } from "../lib/api";
import { today } from "../lib/day";
import { cents, typed } from "../lib/money";
import { Facts, Head, Note, Status } from "#portal/components/base";
import { Dialog, SearchBox, Show, TextField } from "#portal/components/form";
import { confirmed, run, showError } from "#portal/lib/feedback";
import { day, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { may } from "#portal/lib/session";
import { useForm } from "#portal/lib/useForm";

const STATES = { active: "pos.priceState.active", planned: "pos.priceState.planned", ended: "pos.priceState.ended" };

/** Ladenpreise und Aktionen: gelten an Kasse, Verkäuferplatz und auf dem Preisetikett */
export function PricesPage(_: PageProps) {
  const [q, setQ] = useState(""), [status, setStatus] = useState("active"), [page, setPage] = useState<Page<ShopPrice>>(), [adding, setAdding] = useState(false), [note, setNote] = useState(""), write = may("sales.write");
  const load = useCallback(() => api.prices(q, status), [q, status]);
  useEffect(() => { let on = true; load().then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [load]);
  const end = async (p: ShopPrice) => {
    if (!(await confirmed(t(p.status === "planned" ? "pos.priceDropAsk" : "pos.priceEndAsk", [p.name, money(p.gross)]), t(p.status === "planned" ? "pos.priceDrop" : "pos.priceEnd"), true))) return;
    await run(async () => { await api.endPrice(p); setPage(await load()); });
  };
  const added = (p: ShopPrice, wanted: string) => {
    setAdding(false); setQ("");
    // Nicht jeder Endpreis ist auf den Cent erreichbar; der Server nennt den, den die Kasse berechnet
    setNote(cents(p.gross) === cents(wanted) ? t("pos.priceSaved", [p.name, money(p.gross)]) : t("pos.priceRounded", [p.name, money(p.gross), money(wanted)]));
    if (status === p.status && !q) void load().then(setPage, showError); else setStatus(p.status);
  };
  return <div className="nx-page pos-full"><Head title={t("pos.page.prices")}>{write && <Button id="priceNew" renderIcon={Add} onClick={() => { setNote(""); setAdding(true); }}>{t("pos.priceNew")}</Button>}</Head>
    {note && <Note tone="success">{note}</Note>}
    <div className="nx-filter"><SearchBox value={q} label={t("pos.priceFind")} onSearch={setQ}/><Show value={status} options={[{ id: "active", name: t("pos.priceState.active") }, { id: "planned", name: t("pos.priceState.planned") }, { id: "ended", name: t("pos.priceState.ended") }, { id: "", name: t("pos.all") }]} onValue={setStatus}/></div>
    <div className="pos-wide" aria-busy={!page}><table className="pos-table"><thead><tr><th>{t("pos.articleNumber")}</th><th>{t("pos.goods")}</th><th className="pos-end">{t("pos.price")}</th><th className="pos-end">{t("pos.regular")}</th><th>{t("pos.validFrom")}</th><th>{t("pos.validTo")}</th><th>{t("pos.state")}</th><th>{t("pos.note")}</th>{write && <th/>}</tr></thead>
      <tbody>{page?.value.map((p) => <tr key={p.id}><td>{p.number}</td><td><strong>{p.name}</strong></td><td className="pos-end pos-bold">{money(p.gross)}</td><td className="pos-end">{money(p.regular)}</td><td>{day(p.validFrom)}</td><td>{p.validTo ? day(p.validTo) : t("pos.openEnd")}</td><td><Status text={t(STATES[p.status])} tone={p.status === "active" ? "success" : p.status === "planned" ? "info" : "none"}/></td><td>{p.note}<small>{p.createdBy}</small></td>
        {write && <td className="pos-end">{!p.promotionId && p.status !== "ended" && p.validTo !== today() && <Button kind="ghost" size="sm" aria-label={`${t(p.status === "planned" ? "pos.priceDrop" : "pos.priceEnd")}: ${p.name}`} onClick={() => void end(p)}>{t(p.status === "planned" ? "pos.priceDrop" : "pos.priceEnd")}</Button>}</td>}</tr>)}</tbody></table></div>
    {page && !page.value.length && <p className="nx-muted">{t("pos.noPrices")}</p>}
    {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.prices(q, status, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    {adding && <PriceDialog onDone={added} onClose={() => { setAdding(false); }}/>}
  </div>;
}
/** Neuer Preis: Artikel suchen oder scannen, dann Betrag und Zeitraum */
function PriceDialog({ onDone, onClose }: { onDone: (p: ShopPrice, wanted: string) => void; onClose: () => void }) {
  const [q, setQ] = useState(""), [hits, setHits] = useState<Product[]>(), [product, setProduct] = useState<Product>();
  const f = useForm({ gross: "", validFrom: today(), validTo: "", note: "" });
  useEffect(() => { let on = true; if (q.length >= 2) api.products(q).then((x) => { if (on) setHits(x); }, showError); return () => { on = false; }; }, [q]);
  const save = () => {
    if (!product || f.missing(["gross", "validFrom"])) return;
    const gross = typed(f.values.gross), { validFrom, validTo, note } = f.values;
    if (!gross || cents(gross) <= 0n) { f.fail("gross", t("pos.priceInvalid")); return; }
    void f.submit(async () => { onDone(await api.addPrice({ productId: product.id, gross, validFrom, ...(validTo ? { validTo } : {}), ...(note.trim() ? { note: note.trim() } : {}) }), gross); });
  };
  if (!product) return <Dialog title={t("pos.priceNew")} onClose={onClose}><SearchBox value={q} label={t("pos.find")} onSearch={setQ}/>
    <ul className="pos-plain pos-choices">{q.length >= 2 && hits?.map((p) => <li key={p.id}><button type="button" className="pos-pick pos-choice" onClick={() => { setProduct(p); }}><strong>{p.name}</strong><span className="nx-muted">{p.number} · {money(p.gross)}</span></button></li>)}</ul>{q.length >= 2 && hits?.length === 0 && <p className="nx-muted">{t("pos.noHits")}</p>}</Dialog>;
  return <Dialog title={t("pos.priceNew")} busy={f.busy} onClose={onClose} action={t("pos.priceSave")} onAction={save}>
    <Facts row items={[[t("pos.goods"), `${product.number} ${product.name}`], [t("pos.priceNow"), money(product.gross)]]}/>
    <TextField id="priceGross" inputMode="decimal" required label={t("pos.priceGross")} {...f.bind("gross")} onEnter={save}/>
    <div className="pos-pair"><TextField id="priceFrom" type="date" required label={t("pos.validFrom")} {...f.bind("validFrom")}/><TextField id="priceTo" type="date" label={t("pos.validTo")} help={t("pos.validToHint")} {...f.bind("validTo")}/></div>
    <TextField id="priceNote" label={t("pos.note")} maxLength={200} {...f.bind("note")} onEnter={save}/>
  </Dialog>;
}
