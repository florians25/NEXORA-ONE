import { Button } from "@carbon/react";
import { Add, Printer } from "@carbon/icons-react";
import { useCallback, useEffect, useState } from "react";
import type { PageProps } from "../App";
import { printBon } from "../components/Bon";
import { api, flatGroups, type Coupon, type Page, type Register } from "../lib/api";
import { typed } from "../lib/money";
import { Facts, Head, Muted, Note, Status } from "#portal/components/base";
import { Check, Choose, Dialog, LongText, SearchBox, TextField } from "#portal/components/form";
import { confirmed, run, showError } from "#portal/lib/feedback";
import { day, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { may } from "#portal/lib/session";
import { useForm } from "#portal/lib/useForm";

const TONES = { planned: "info", active: "success", ended: "none", blocked: "error" } as const, STATES = ["active", "planned", "ended", "blocked"] as const;
const State = ({ of }: { of: Coupon["state"] }) => <Status text={t(`pos.coupon.${of}`)} tone={TONES[of]}/>;
const kind = (a: Coupon) => t(a.kind === "coupon" ? "pos.coupon.one" : "pos.coupon.advert");
const comma = (v: string) => v.replace(".", ",").replace(/,0+$/, "");
const worth = (a: Coupon) => (a.percent ? `${comma(a.percent)} %` : a.amount ? money(a.amount) : "");
const validity = (a: Coupon) => (a.validTo ? t("pos.coupon.until", [day(a.validTo)]) : a.validDays ? t("pos.coupon.daysOf", [a.validDays]) : "");
const period = (a: Coupon) => (a.printFrom && a.printTo ? `${day(a.printFrom)} – ${day(a.printTo)}` : t("pos.coupon.notOnBons"));

/** Werbetexte und Coupons für den Bon: pflegen, einzeln ausgeben, auswerten */
export function CouponsPage(_: PageProps) {
  const [open, setOpen] = useState<string>();
  return open ? <One key={open} id={open} onBack={() => { setOpen(undefined); }}/> : <List onOpen={setOpen}/>;
}
function List({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState(""), [status, setStatus] = useState(""), [page, setPage] = useState<Page<Coupon>>(), [adding, setAdding] = useState(false), [registers, setRegisters] = useState<Register[]>([]);
  const loadRegisters = async () => { setRegisters((await api.registers()).filter((r) => r.active)); };
  useEffect(() => { if (may("cash.manage")) loadRegisters().catch(showError); }, []);
  useEffect(() => { let on = true; api.coupons(q, status).then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [q, status]);
  return <div className="nx-page pos-full"><Head title={t("pos.coupon.title")}>{may("cash.manage") && <Button id="couponNew" renderIcon={Add} onClick={() => { setAdding(true); }}>{t("pos.coupon.new")}</Button>}</Head>
    <div className="nx-filter"><SearchBox value={q} label={t("pos.coupon.find")} onSearch={setQ}/><Choose size="md" hideLabel label={t("pos.state")} value={status} options={[{ id: "", name: t("pos.all") }, ...STATES.map((id) => ({ id, name: t(`pos.coupon.${id}`) }))]} onValue={setStatus}/>
      {registers.map((r) => <Choose key={r.id} size="md" hideLabel label={`${t("pos.couponAt")} ${r.code}`} value={r.couponCut ? "apart" : "bon"} options={[{ id: "bon", name: `${r.code}: ${t("pos.couponBon")}` }, { id: "apart", name: `${r.code}: ${t("pos.couponApart")}` }]} onValue={(v) => void run(async () => { await api.change(r, { couponCut: v === "apart" }); await loadRegisters(); })}/>)}</div>
    <div className="pos-wide" aria-busy={!page}><table className="pos-table"><thead><tr><th>{t("pos.coupon.head")}</th><th>{t("pos.coupon.kind")}</th><th className="pos-end">{t("pos.coupon.value")}</th><th>{t("pos.coupon.onBons")}</th><th className="pos-end">{t("pos.coupon.printed")}</th><th className="pos-end">{t("pos.coupon.used")}</th><th>{t("pos.state")}</th></tr></thead>
      <tbody>{page?.value.map((a) => <tr key={a.id}><td><button type="button" className="pos-pick" onClick={() => { onOpen(a.id); }}><strong>{a.title}</strong></button></td><td>{kind(a)}</td><td className="pos-end">{worth(a)}</td><td>{period(a)}</td><td className="pos-end">{a.printed}</td><td className="pos-end">{a.kind === "coupon" ? a.used : ""}</td><td><State of={a.state}/></td></tr>)}</tbody></table></div>
    {page && !page.value.length && <Muted>{t("pos.coupon.none")}</Muted>}
    {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.coupons(q, status, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    {adding && <EditDialog onDone={(a) => { onOpen(a.id); }} onClose={() => { setAdding(false); }}/>}
  </div>;
}
/** Nach der ersten Ausgabe stehen Wert und Bedingungen fest: Der Kunde hält sie schon in der Hand */
function EditDialog({ of: a, onDone, onClose }: { of?: Coupon; onDone: (a: Coupon) => void; onClose: () => void }) {
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api.groups().then((g) => { setGroups(flatGroups(g.value)); }, showError); }, []);
  const zero = (v?: string) => (v && Number(v) ? comma(v) : "");
  const f = useForm({
    kind: a?.kind ?? "coupon" as string, title: a?.title ?? "", text: a?.text ?? "", off: a?.percent ? `${comma(a.percent)}%` : a?.amount ? comma(a.amount) : "", minimum: zero(a?.minimum), groupId: a?.groupId ?? "", excludesReduced: a?.excludesReduced ?? false,
    use: a && !a.singleUse ? "shared" : "single", code: a?.code ?? "", validDays: String(a?.validDays ?? 60), validTo: a?.validTo ?? "", printFrom: a?.printFrom ?? "", printTo: a?.printTo ?? "", printMinimum: zero(a?.printMinimum),
  }), v = f.values, coupon = v.kind === "coupon", terms = coupon && !a?.fixed, shared = v.use === "shared";
  const save = () => {
    if (f.missing(["title", ...(terms ? ["off", ...(shared ? ["code", "validTo"] as const : ["validDays"] as const)] as const : [])])) return;
    const off = v.off.replace(/\s/g, "").replace("€", ""), percent = off.endsWith("%") ? typed(off.slice(0, -1)) : undefined, amount = off.endsWith("%") ? undefined : typed(off);
    if (terms && !percent && !amount) { f.fail("off", t("pos.coupon.offInvalid")); return; }
    const body = {
      ...(a ? {} : { kind: v.kind }), title: v.title, text: v.text, printFrom: v.printFrom || null, printTo: v.printTo || null, printMinimum: typed(v.printMinimum) ?? "0",
      ...(terms ? { percent: percent ?? null, amount: amount ?? null, minimum: typed(v.minimum) ?? "0", groupId: v.groupId || null, excludesReduced: v.excludesReduced, singleUse: !shared, code: shared ? v.code : null, validDays: shared ? null : Number(v.validDays), validTo: shared ? v.validTo : null } : a?.validTo ? { validTo: v.validTo } : {}),
    };
    void f.submit(async () => { onDone(a ? await api.changeCoupon(a, body) : await api.addCoupon(body)); });
  };
  return <Dialog title={t(a ? "pos.coupon.edit" : "pos.coupon.newTitle")} busy={f.busy} onClose={onClose} action={t(a ? "save" : "pos.coupon.new")} onAction={save}>
    {a?.fixed && <Note tone="info">{t("pos.coupon.fixed")}</Note>}
    {!a && <Choose id="couponKind" label={t("pos.coupon.kind")} options={[{ id: "coupon", name: t("pos.coupon.kindCoupon") }, { id: "advert", name: t("pos.coupon.advert") }]} {...f.bind("kind")}/>}
    <TextField id="couponTitle" required label={t("pos.coupon.head")} maxLength={60} {...f.bind("title")}/>
    <LongText id="couponText" label={t("pos.coupon.text")} help={t("pos.coupon.textHint")} maxLength={500} rows={3} {...f.bind("text")}/>
    {terms && <>
      <div className="pos-pair"><TextField id="couponOff" required label={t("pos.coupon.off")} help={t("pos.coupon.offHint")} maxLength={12} {...f.bind("off")}/><TextField id="couponMinimum" inputMode="decimal" label={t("pos.coupon.minimum")} help={t("pos.coupon.minimumHint")} {...f.bind("minimum")}/></div>
      <Choose label={t("pos.coupon.scope")} options={[{ id: "", name: t("pos.allGoods") }, ...groups]} {...f.bind("groupId")}/>
      <Check label={t("pos.coupon.excludes")} checked={v.excludesReduced} onValue={(on) => { f.set("excludesReduced", on); }}/>
      <Choose id="couponUse" label={t("pos.coupon.use")} options={[{ id: "single", name: t("pos.coupon.single") }, { id: "shared", name: t("pos.coupon.shared") }]} {...f.bind("use")}/>
      {shared ? <div className="pos-pair"><TextField id="couponCode" required label={t("pos.coupon.code")} help={t("pos.coupon.codeHint")} maxLength={16} {...f.bind("code")} onValue={(x) => { f.set("code", x.toUpperCase()); }}/><TextField type="date" required label={t("pos.validTo")} {...f.bind("validTo")}/></div>
        : <TextField id="couponDays" inputMode="numeric" required label={t("pos.coupon.days")} help={t("pos.coupon.daysHint")} maxLength={4} {...f.bind("validDays")}/>}
    </>}
    {a?.fixed && a.validTo && <TextField type="date" required label={t("pos.validTo")} {...f.bind("validTo")}/>}
    <div className="pos-pair"><TextField id="couponFrom" type="date" label={t("pos.coupon.printFrom")} help={t("pos.coupon.printHint")} {...f.bind("printFrom")}/><TextField id="couponTo" type="date" label={t("pos.coupon.printTo")} {...f.bind("printTo")}/></div>
    <TextField inputMode="decimal" label={t("pos.coupon.printMinimum")} {...f.bind("printMinimum")}/>
  </Dialog>;
}
function One({ id, onBack }: { id: string; onBack: () => void }) {
  const [a, setA] = useState<Coupon>(), [edit, setEdit] = useState(false), load = useCallback(() => api.coupon(id), [id]);
  useEffect(() => {
    let on = true;
    load().then((x) => { if (on) setA(x); }, (e: unknown) => { showError(e); onBack(); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onBack wechselt bei jedem Zeichnen
  }, [load]);
  if (!a) return <div className="nx-page" aria-busy="true"/>;
  const coupon = a.kind === "coupon", manage = may("cash.manage"), set = (status: Coupon["status"]) => run(async () => { setA(await api.couponStatus(a, status)); });
  const hand = async () => { if (await confirmed(t("pos.coupon.printAsk"), t("pos.coupon.print"))) { await printBon(async () => api.couponBon((await api.handOutCoupon(a.id)).id)); await run(async () => { setA(await load()); }); } };
  const end = async () => { if (await confirmed(t("pos.coupon.endAsk"), t("pos.coupon.end"))) await set("ended"); };
  const block = async () => { if (await confirmed(t("pos.coupon.blockAsk"), t("pos.coupon.block"), true)) await set("blocked"); };
  const drop = async () => { if (await confirmed(t("pos.coupon.dropsAsk", [a.title]), t("pos.coupon.drops"), true)) await run(async () => { await api.dropCoupon(a); onBack(); }); };
  return <div className="nx-page pos-full"><Button id="back" kind="ghost" size="sm" onClick={onBack}>{t("pos.coupon.all")}</Button>
    <Head title={a.title}><State of={a.state}/>{manage && <div className="pos-actions">
      {!a.fixed && <Button id="couponDelete" kind="danger--ghost" onClick={() => void drop()}>{t("pos.coupon.drops")}</Button>}
      {coupon && a.status !== "blocked" && <Button id="couponBlock" kind="danger--ghost" onClick={() => void block()}>{t("pos.coupon.block")}</Button>}
      {a.status === "active" ? <Button id="couponEnd" kind="tertiary" onClick={() => void end()}>{t("pos.coupon.end")}</Button> : <Button id="couponStart" kind="tertiary" onClick={() => void set("active")}>{t("pos.coupon.start")}</Button>}
      <Button id="couponEdit" kind="tertiary" onClick={() => { setEdit(true); }}>{t("pos.coupon.edit")}</Button>
      {coupon && a.status === "active" && <Button id="couponPrint" renderIcon={Printer} onClick={() => void hand()}>{t("pos.coupon.print")}</Button>}
    </div>}</Head>
    {a.text && <p>{a.text}</p>}
    <Facts row items={[
      [t("pos.coupon.kind"), kind(a)],
      ...(coupon ? [[t("pos.coupon.value"), worth(a)], ...(Number(a.minimum) ? [[t("pos.coupon.minimum"), money(a.minimum)]] : []), [t("pos.coupon.scope"), [a.group || t("pos.allGoods"), a.excludesReduced && t("pos.coupon.excluded")].filter(Boolean).join(", ")], [t("pos.coupon.use"), t(a.singleUse ? "pos.coupon.single" : "pos.coupon.shared")], ...(a.code ? [[t("pos.coupon.code"), a.code]] : []), [t("pos.coupon.validity"), validity(a)]] as [string, string][] : []),
      [t("pos.coupon.onBons"), period(a)], ...(Number(a.printMinimum) ? [[t("pos.coupon.printMinimum"), money(a.printMinimum)]] as [string, string][] : []), [t("pos.coupon.printed"), String(a.printed)],
      ...(coupon ? [[t("pos.coupon.used"), String(a.used)], [t("pos.coupon.granted"), money(a.granted)], [t("pos.coupon.revenue"), money(a.revenue)]] as [string, string][] : []),
    ]}/>
    {edit && <EditDialog of={a} onDone={(x) => { setA(x); setEdit(false); }} onClose={() => { setEdit(false); }}/>}
  </div>;
}
