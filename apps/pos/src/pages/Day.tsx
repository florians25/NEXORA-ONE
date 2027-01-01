import { Button } from "@carbon/react";
import { useEffect, useRef, useState } from "react";
import { since, type PageProps } from "../App";
import { BonView } from "../components/Bon";
import { api, type Page, type Shift, type ShiftRow } from "../lib/api";
import { cents, COINS, text, typed } from "../lib/money";
import { Card, Facts, Muted, Status } from "#portal/components/base";
import { Choose, Dialog, TextField } from "#portal/components/form";
import { run, showError } from "#portal/lib/feedback";
import { dayTime, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";

const VOUCHER_CASES = [["MehrzweckgutscheinKauf", "pos.vouchersSold"], ["MehrzweckgutscheinEinloesung", "pos.vouchersRedeemed"]] as const;
/** Kassentag: Stand, Einlagen und Entnahmen, Zählen und Abschließen, frühere Abschlüsse */
export function DayPage({ register: r, reload }: PageProps) {
  const [shift, setShift] = useState<Shift>(), [past, setPast] = useState<Page<ShiftRow>>(), [again, setAgain] = useState(0), [open, setOpen] = useState<"move" | "close">(), [bon, setBon] = useState<string>();
  const current = r.shift?.id;
  useEffect(() => {
    let on = true;
    if (current) api.shift(current).then((s) => { if (on) setShift(s); }, showError);
    api.shifts(r.id).then((p) => { if (on) setPast(p); }, showError);
    return () => { on = false; };
  }, [r.id, current, again]);
  const refresh = () => { setAgain(again + 1); void reload(); }, s = current && shift?.id === current ? shift : undefined;
  return <div className="nx-page"><h1>{t("pos.page.day")}</h1>
    {!r.shift && <Card><p>{t("pos.closedHint")}</p><div className="nx-actions"><Button onClick={() => void run(async () => { await api.open(r.id); refresh(); })}>{t("pos.openRegister")}</Button></div></Card>}
    {s && <Card title={t("pos.today", [s.number])} action={<Button kind="ghost" size="md" onClick={() => { setBon(s.id); }}>{t("pos.interim")}</Button>}>
      <Muted>{since(r)}</Muted>
      <Facts row items={[[t("pos.revenue"), <strong key="r" className="pos-big">{money(s.summary.revenue)}</strong>, "revenue"], [t("pos.inRegister"), <strong key="c" className="pos-big">{money(s.summary.cash)}</strong>, "inRegister"], [t("pos.card"), money(s.summary.card)], [t("pos.sales"), String(s.counts.sales)], [t("pos.voids"), String(s.counts.voids)], ...VOUCHER_CASES.flatMap(([kind, label]) => { const n = s.summary.cases.filter((c) => c.businessCase === kind).reduce((n, c) => n + cents(c.gross), 0n); return n ? [[t(label), money(text(n < 0n ? -n : n))] as [string, string]] : []; }), ...(s.counts.unsigned && !s.training ? [[t("pos.noTse"), String(s.counts.unsigned)] as [string, string]] : [])]}/>
      <div className="nx-actions"><Button id="closeDay" onClick={() => { setOpen("close"); }}>{t("pos.closeDay")}</Button><Button id="move" kind="tertiary" onClick={() => { setOpen("move"); }}>{t("pos.move")}</Button></div>
    </Card>}
    <h2>{t("pos.past")}</h2>
    <div className="pos-wide"><table className="pos-table"><thead><tr><th>{t("pos.dayNumber")}</th><th>{t("pos.opened")}</th><th>{t("pos.closed")}</th><th>{t("pos.by")}</th><th className="pos-end">{t("pos.revenue")}</th><th className="pos-end">{t("pos.counted")}</th><th className="pos-end">{t("pos.difference")}</th></tr></thead>
      <tbody>{past?.value.filter((x) => x.closedAt).map((x) => <tr key={x.id}><td><button type="button" className="pos-pick" onClick={() => { setBon(x.id); }}><strong>{x.number}</strong></button></td><td><span className="nx-meta">{dayTime(x.openedAt)}{x.training && r.mode === "live" && <Status text={t("pos.training")} tone="none"/>}</span></td><td>{dayTime(x.closedAt)}</td><td>{x.closedBy}</td><td className="pos-end pos-bold">{money(x.revenue)}</td><td className="pos-end">{money(x.counted)}</td><td className="pos-end">{money(text(cents(x.counted!) - cents(x.expected)))}</td></tr>)}</tbody></table></div>
    {past?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await api.shifts(r.id, past.value.length); setPast({ value: [...past.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    {bon && <Dialog title={t("pos.dayBon")} onClose={() => { setBon(undefined); }}><BonView id={bon} load={() => api.shiftBon(bon)}/></Dialog>}
    {open === "move" && <MoveDialog registerId={r.id} onClose={() => { setOpen(undefined); }} onDone={() => { setOpen(undefined); refresh(); }}/>}
    {open === "close" && s && <CloseDialog registerId={r.id} expected={s.summary.cash} onClose={() => { setOpen(undefined); }} onDone={(id) => { setOpen(undefined); setBon(id); refresh(); }}/>}
  </div>;
}

function MoveDialog({ registerId, onDone, onClose }: { registerId: string; onDone: () => void; onClose: () => void }) {
  const f = useForm({ type: "", amount: "", note: "" }), [id, setId] = useState(() => crypto.randomUUID());
  const save = () => {
    if (f.missing(["type", "amount", ...(f.values.type === "expense" ? ["note"] as const : [])])) return;
    const amount = typed(f.values.amount);
    if (!amount || amount === "0.00") { f.fail("amount", t("pos.amountInvalid")); return; }
    void f.submit(async () => { await api.move(registerId, id, { type: f.values.type, amount, note: f.values.note.trim() }); onDone(); });
  };
  const bind = (key: "type" | "amount" | "note") => { const b = f.bind(key); return { ...b, onValue: (v: string) => { b.onValue(v); setId(crypto.randomUUID()); } }; };
  return <Dialog title={t("pos.move")} busy={f.busy} onClose={onClose} action={t("pos.book")} onAction={save}>
    <Choose label={t("pos.moveType")} required choose={t("pos.pick")} options={["transit_in", "transit_out", "private_in", "private_out", "expense"].map((k) => ({ id: k, name: t(`pos.moveType.${k}`) }))} {...bind("type")}/>
    <TextField label={t("pos.amount")} required {...bind("amount")} onEnter={save}/>
    <TextField label={t("pos.note")} required={f.values.type === "expense"} help={f.values.type === "expense" ? t("pos.expenseHint") : undefined} maxLength={500} {...bind("note")} onEnter={save}/>
  </Dialog>;
}

/** Kassensturz: Stückzahlen je Schein und Münze oder gleich der Gesamtbetrag */
function CloseDialog({ registerId, expected, onDone, onClose }: { registerId: string; expected: string; onDone: (shiftId: string) => void; onClose: () => void }) {
  const [pieces, setPieces] = useState<Record<number, string>>({}), [byPiece, setByPiece] = useState(true), list = useRef<HTMLDivElement>(null);
  const f = useForm({ counted: "", note: "" });
  const worth = (c: number) => BigInt(c) * BigInt(pieces[c] || "0"), sum = text(COINS.reduce((n, c) => n + worth(c), 0n)), counted = byPiece ? sum : typed(f.values.counted), difference = counted === undefined ? undefined : cents(counted) - cents(expected);
  const save = () => {
    if (counted === undefined) { f.fail("counted", t("pos.amountInvalid")); return; }
    if (difference !== 0n && f.missing(["note"])) return;
    void f.submit(async () => { onDone((await api.close(registerId, { counted, note: f.values.note.trim(), ...(byPiece ? { denominations: Object.fromEntries(COINS.flatMap((c) => (Number(pieces[c]) ? [[c, Number(pieces[c])]] : []))) } : {}) })).id); });
  };
  /** Eingabetaste springt zum nächsten Wert, wie man die Kasse durchzählt */
  const next = (c: number) => { const all = [...list.current?.querySelectorAll("input") ?? []]; all[COINS.indexOf(c) + 1]?.focus(); };
  const half = (coins: number[], title: string) => <div className="pos-count"><h3>{title}</h3>{coins.map((c) => <div key={c} className="pos-count-row"><span aria-hidden="true">{money(text(BigInt(c)))}</span><TextField inputMode="numeric" autoComplete="off" label={money(text(BigInt(c)))} value={pieces[c] ?? ""} onValue={(v) => { setPieces({ ...pieces, [c]: v.replace(/\D/g, "").slice(0, 5) }); }} onEnter={() => { next(c); }}/><strong>{worth(c) ? money(text(worth(c))) : "–"}</strong></div>)}</div>;
  return <Dialog size={byPiece ? "md" : "sm"} title={t("pos.closeDay")} busy={f.busy} onClose={onClose} action={t("pos.closeNow")} onAction={save}>
    <p>{t("pos.closeHint")}</p>
    {byPiece ? <div ref={list} className="pos-counts">{half(COINS.filter((c) => c >= 500), t("pos.notes"))}{half(COINS.filter((c) => c < 500), t("pos.coins"))}</div>
      : <TextField id="counted" label={t("pos.countedCash")} required {...f.bind("counted")} onEnter={save}/>}
    <Button kind="ghost" size="md" onClick={() => { setByPiece(!byPiece); }}>{t(byPiece ? "pos.bySum" : "pos.byPiece")}</Button>
    <Facts row items={[[t("pos.expected"), money(expected)], [t("pos.counted"), counted === undefined ? "–" : money(counted)], [t("pos.difference"), difference === undefined ? "–" : <strong key="d" className={difference === 0n ? undefined : "nx-bad"}>{money(text(difference))}</strong>, "difference"]]}/>
    {difference !== undefined && difference !== 0n && <TextField label={t("pos.differenceNote")} required maxLength={500} {...f.bind("note")} onEnter={save}/>}
    {counted !== undefined && <p>{t("pos.closeNext", [money(counted)])}</p>}
  </Dialog>;
}
