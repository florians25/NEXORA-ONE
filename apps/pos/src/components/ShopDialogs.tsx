import { Button } from "@carbon/react";
import { useEffect, useState } from "react";
import { Facts, Muted, Note } from "#portal/components/base";
import { Check, Dialog, LongText, TextField } from "#portal/components/form";
import { showError } from "#portal/lib/feedback";
import { day, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";
import { api, type Order, type Product, type ProductInfo, type Slip } from "../lib/api";
import { itemsOf, nameOf, quoteOf, type Cart } from "../lib/cart";
import { cents, pressed, text, typed } from "../lib/money";
import { Keypad, stay } from "./Keypad";
import { VoucherEntry } from "./Pay";

const some = (n: string | null) => n !== null && Number(n) > 0;
/** Artikelauskunft fürs Kundengespräch: Preis, Bestand je Lagerplatz, erwarteter Zulauf */
export function InfoDialog({ id: first, count, action, onTake, onClose }: { id: string; count: string; action: string; onTake: (p: Product, count: string) => void; onClose: () => void }) {
  const [id, setId] = useState(first), [loaded, setP] = useState<ProductInfo>(), [n, setN] = useState(count), [error, setError] = useState(""), p = loaded?.id === id ? loaded : undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- geladen wird je Artikel
  useEffect(() => { let on = true; api.product(id).then((x) => { if (on) setP(x); }, (e: unknown) => { showError(e); onClose(); }); return () => { on = false; }; }, [id]);
  const take = () => {
    const value = n.trim().replace(",", ".");
    if (!p?.forShop) return;
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(value) || Number(value) <= 0) { setError(t("pos.quantityInvalid")); return; }
    onTake({ id: p.id, number: p.number, name: p.name, unit: p.unit, gtin: p.gtin || null, serial: p.serial, available: p.available, gross: p.gross, groupId: null, regular: p.regular, until: p.until }, String(Number(value)));
  };
  return <Dialog size="md" title={p?.name ?? t("pos.info")} onClose={onClose} action={action} disabled={!p?.forShop} onAction={take}>
    {p && <div className="pos-paybox"><div className="nx-stack">
      <p className="pos-due pos-change"><span>{t("pos.price")}</span><strong>{money(p.gross)}</strong></p>
      {p.until && <p className="pos-offer">{t("pos.offerUntil", [day(p.until)])}{p.regular && <> · {t("pos.insteadOf")} <s>{money(p.regular)}</s></>}</p>}
      {!p.forShop && <Note tone="warning">{t("pos.notForShop")}</Note>}
      <Facts row items={[[t("pos.articleNumber"), p.number], [t("pos.gtin"), p.gtin], [t("pos.group"), p.group], [t("pos.manufacturer"), p.manufacturer], [t("pos.manufacturerNumber"), p.manufacturerNumber], [t("pos.unit"), p.unit], [t("pos.warranty"), p.warrantyMonths !== null && p.warrantyMonths > 0 && t("pos.months", [p.warrantyMonths])]]}/>
      {p.description && <p className="nx-prose">{p.description}</p>}
      {p.components.length > 0 && <div><h3>{t("pos.components")}</h3><ul className="pos-plain">{p.components.map((c) => <li key={c.number}>{quantity(c.quantity, c.unit)} {c.name}</li>)}</ul></div>}
      {p.forShop && <TextField id="infoQuantity" inputMode="decimal" label={t("pos.quantity", [p.unit])} value={n} onValue={(v) => { setN(v); setError(""); }} onEnter={take} error={error || undefined}/>}
    </div><div className="nx-stack">
      {p.stocked ? <>
        <p className={`pos-due pos-stock${some(p.available) ? "" : " pos-none"}`}><span>{t("pos.available")}</span><strong>{some(p.available) ? quantity(p.available, p.unit) : t("pos.out")}</strong></p>
        {p.locations.length > 0 && <table className="pos-table"><thead><tr><th>{t("pos.location")}</th><th className="pos-end">{t("pos.inStock")}</th></tr></thead><tbody>{p.locations.map((l) => <tr key={l.code}><td><strong>{l.code}</strong> <Muted>{l.name}</Muted></td><td className="pos-end">{quantity(l.quantity)}</td></tr>)}</tbody></table>}
        <Facts row items={[[t("pos.reserved"), some(p.reserved) && quantity(p.reserved, p.unit)], [t("pos.onOrder"), some(p.onOrder) && quantity(p.onOrder, p.unit)]]}/>
        {p.incoming.length > 0 && <table className="pos-table"><thead><tr><th>{t("pos.incoming")}</th><th className="pos-end">{t("pos.amountSold")}</th></tr></thead><tbody>{p.incoming.map((x, i) => <tr key={i}><td>{x.expectedOn ? day(x.expectedOn) : t("pos.noDate")}</td><td className="pos-end">{quantity(x.quantity)}</td></tr>)}</tbody></table>}
      </> : <p>{t("pos.notStocked")}</p>}
      {p.alternatives.length > 0 && <div><h3>{t("pos.alternatives")}</h3><table className="pos-table"><tbody>{p.alternatives.map((a) => <tr key={a.id}><td><button type="button" className="pos-pick" onClick={() => { setId(a.id); setError(""); }}>{a.name}</button></td><td className="pos-end">{quantity(a.available, a.unit)}</td><td className="pos-end pos-bold">{money(a.gross)}</td></tr>)}</tbody></table></div>}
    </div></div>}
  </Dialog>;
}

/** Neue Gutscheine: Betrag und Anzahl, gedruckt wird nach dem Bezahlen */
export function VoucherSaleDialog({ typedIn, onTake, onClose }: { typedIn: string; onTake: (amounts: string[]) => void; onClose: () => void }) {
  const [amount, setAmount] = useState(typedIn), [count, setCount] = useState("1"), [error, setError] = useState("");
  const put = (v: string) => { setAmount(v); setError(""); };
  const take = () => {
    const value = typed(amount), n = Number(count);
    if (!value || cents(value) <= 0n) { setError(t("pos.priceInvalid")); return; }
    if (/^\d{1,2}$/.test(count) && n >= 1 && n <= 20) onTake(Array.from({ length: n }, () => value));
  };
  return <Dialog size="md" title={t("pos.voucherSell")} onClose={onClose} action={t("pos.apply")} onAction={take} disabled={!/^([1-9]|1\d|20)$/.test(count)}>
    <div className="pos-paybox"><div className="nx-stack">
      <p>{t("pos.voucherSellHint")}</p>
      <TextField id="voucherAmount" inputMode="decimal" label={t("pos.voucherAmount")} value={amount} onValue={put} onEnter={take} error={error || undefined}/>
      <div className="pos-notes" role="group" aria-label={t("pos.voucherAmount")}>{["1000", "2500", "5000", "10000"].map((v) => <button type="button" key={v} onMouseDown={stay} onClick={() => { put(text(BigInt(v)).replace(",00", "").replace(".00", "")); }}>{money(text(BigInt(v)))}</button>)}</div>
      <TextField id="voucherCount" inputMode="numeric" label={t("pos.voucherCount")} help={t("pos.voucherCountHint")} value={count} onValue={(v) => { setCount(v.replace(/\D/g, "").slice(0, 2)); }} onEnter={take}/>
    </div><Keypad onDigit={(key) => { put(pressed(amount, key)); }} top={[{ id: "voucherClear", label: "C", name: t("pos.key.clear"), press: () => { put(""); } }]}/></div>
  </Dialog>;
}
export const RedeemDialog = ({ redeem, onClose }: { redeem: (code: string) => Promise<string>; onClose: () => void }) => <Dialog title={t("pos.voucherRedeem")} onClose={onClose}><p>{t("pos.voucherRedeemHint")}</p><VoucherEntry redeem={redeem} onDone={onClose}/></Dialog>;

/** Die Ware gibt die Warenausgabe heraus; der Kunde bekommt mit dem Bon einen Abholschein */
export function PickupChoice({ cart, onTake, onClose }: { cart: Cart; onTake: (pickup: boolean, note: string) => void; onClose: () => void }) {
  const [note, setNote] = useState(cart.pickupNote ?? "");
  return <Dialog title={t("pos.pickupMake")} onClose={onClose} action={t("pos.apply")} onAction={() => { onTake(true, note.trim()); }}>
    <p>{t("pos.pickupHint")}</p>
    <TextField id="pickupNote" label={t("pos.pickupNote")} maxLength={500} value={note} onValue={setNote} onEnter={() => { onTake(true, note.trim()); }}/>
    {cart.pickup && <Button kind="ghost" onClick={() => { onTake(false, ""); }}>{t("pos.pickupNot")}</Button>}
  </Dialog>;
}

/** Kaufzettel schreiben oder ändern. Er hält Preise und Verkäufer fest; gebucht wird erst an der Kasse. */
export function SlipDialog({ cart, onDone, onClose }: { cart: Cart; onDone: (s: Slip) => void; onClose: () => void }) {
  const own = nameOf(cart), f = useForm({ customerName: own || (cart.slip?.customerName ?? ""), pickup: !!cart.pickup, note: cart.slip?.note || (cart.pickupNote ?? "") });
  const save = () => void f.submit(async () => { onDone(await api.saveSlip({ ...quoteOf(cart), ...(f.values.customerName.trim() ? { customerName: f.values.customerName.trim() } : {}), pickup: f.values.pickup, note: f.values.note.trim() }, cart.slip)); });
  return <Dialog title={cart.slip ? t("pos.slipChange", [cart.slip.number]) : t("pos.slipMake")} busy={f.busy} onClose={onClose} action={t("pos.slipPrint")} onAction={save}>
    <p>{t("pos.slipHint")}</p>
    {cart.partner ? <Facts items={[[t("pos.customer"), cart.partner.name]]}/> : <TextField id="slipName" label={t("pos.slipName")} maxLength={200} {...f.bind("customerName")} onEnter={save}/>}
    <TextField id="slipNote" label={t("pos.note")} maxLength={500} {...f.bind("note")} onEnter={save}/>
    <Check label={t("pos.pickupMake")} checked={f.values.pickup} onValue={(on) => { f.set("pickup", on); }}/>
  </Dialog>;
}

/** Ware für einen Kunden bestellen: Der Auftrag reserviert, was da ist, und meldet den Rest dem Einkauf */
export function OrderDialog({ cart, onCustomer, onDone, onClose }: { cart: Cart; onCustomer: () => void; onDone: (o: Order) => void; onClose: () => void }) {
  const f = useForm({ partnerId: "", deliveryDate: "", note: cart.slip?.note ?? "" }), name = nameOf(cart);
  const save = () => void f.submit(async () => {
    const { partner, customer, discount } = cart;
    onDone(await api.createOrder({
      // Seriennummern stehen erst bei der Abholung fest
      items: itemsOf(cart).map(({ serials: _, ...i }) => i), ...(discount?.percent || discount?.gross ? { discount } : {}), ...(partner ? { partnerId: partner.id } : customer ? { customer } : {}), ...(f.values.deliveryDate ? { deliveryDate: f.values.deliveryDate } : {}), note: f.values.note.trim(),
    }));
  });
  return <Dialog title={t("pos.orderMake")} busy={f.busy} onClose={onClose} action={t("pos.orderPrint")} disabled={!name} onAction={save}>
    <p>{t("pos.orderHint")}</p>
    {name ? <Facts items={[[t("pos.customer"), name]]}/> : <Note tone="warning">{t("pos.orderNeedsCustomer")}</Note>}
    <div className="nx-actions"><Button id="orderCustomer" kind="tertiary" size="md" onClick={onCustomer}>{t(name ? "pos.customerChange" : "pos.customerChoose")}</Button></div>
    <TextField id="orderDate" type="date" label={t("pos.orderDate")} help={t("pos.orderDateHint")} {...f.bind("deliveryDate")}/>
    <LongText id="orderNote" rows={2} label={t("pos.orderNote")} maxLength={500} {...f.bind("note")}/>
  </Dialog>;
}
