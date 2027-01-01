import { Button } from "@carbon/react";
import { useEffect, useState } from "react";
import { List, Muted, Note } from "#portal/components/base";
import { Check, Dialog, Radios, SearchBox, TextField } from "#portal/components/form";
import { showError } from "#portal/lib/feedback";
import { dayTime, money } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";
import { api, type Customer, type Discount, type NewCustomer, type Product, type TaxClass } from "../lib/api";
import { describe, nameOf, priceOf, titleOf, type Line, type Parked } from "../lib/cart";
import { cents, pressed, text, typed } from "../lib/money";
import { Keypad, stay } from "./Keypad";

/** Exemplare mit Seriennummer: jedes wird einzeln übergeben */
export function SerialDialog({ product, chosen, need, onTake, onClose }: { product: Pick<Product, "id" | "name">; chosen: string[]; /** so viele verlangt der Kaufzettel oder Auftrag */ need?: number | undefined; onTake: (numbers: string[]) => void; onClose: () => void }) {
  const [all, setAll] = useState<{ number: string; location: string }[]>(), [taken, setTaken] = useState(chosen), [text, setText] = useState("");
  useEffect(() => { api.serials(product.id).then(setAll, showError); }, [product.id]);
  const shown = all?.filter((s) => s.number.toLowerCase().includes(text.trim().toLowerCase())) ?? [];
  const toggle = (n: string, on: boolean) => { setTaken(on ? [...taken, n] : taken.filter((x) => x !== n)); };
  // Gescannte Seriennummer: Eingabetaste wählt das eindeutige Exemplar
  const enter = () => { const hit = all?.find((s) => s.number.toLowerCase() === text.trim().toLowerCase()) ?? (shown.length === 1 ? shown[0] : undefined); if (hit) { if (!taken.includes(hit.number)) toggle(hit.number, true); setText(""); } };
  return <Dialog title={t("pos.serialTitle", [product.name])} onClose={onClose} action={t("pos.take")} disabled={!taken.length || (need !== undefined && taken.length > need)} onAction={() => { onTake(taken); }}>
    {need !== undefined && <p>{t("pos.serialNeed", [taken.length, need])}</p>}
    <TextField label={t("pos.serial")} value={text} onValue={setText} onEnter={enter} autoComplete="off"/>
    {all?.length === 0 ? <Note tone="warning">{t("pos.noSerial")}</Note> : <div className="nx-stack pos-choices">{shown.map((s) => <Check key={s.number} label={`${s.number} (${s.location})`} checked={taken.includes(s.number)} onValue={(on) => { toggle(s.number, on); }}/>)}</div>}
  </Dialog>;
}

/** Rabatt auf eine Position oder den ganzen Bon, in Prozent oder Euro. Was es ausmacht, rechnet der Server. */
export function DiscountDialog({ name, value, max, onSave, onClose }: { /** Position; fehlt beim ganzen Bon */ name?: string | undefined; value: Discount; /** höchster Betrag in Euro; fehlt, solange der Server noch rechnet */ max?: string | undefined; onSave: (d: Discount) => void; onClose: () => void }) {
  const [unit, setUnit] = useState(value.gross ? "gross" : "percent"), [entry, setEntry] = useState((value.gross ?? value.percent ?? "").replace(".", ",")), [error, setError] = useState("");
  const save = (input = entry) => {
    const n = typed(input.trim() || "0"), top = unit === "percent" ? 10000n : max === undefined ? undefined : cents(max);
    if (n === undefined || (top !== undefined && cents(n) > top)) { setError(unit === "percent" ? t("pos.discountInvalid") : max ? t("pos.discountHigh", [money(max)]) : t("pos.amountInvalid")); return; }
    onSave(cents(n) === 0n ? {} : unit === "percent" ? { percent: n.replace(/\.?0+$/, "") } : { gross: n });
  };
  const put = (v: string) => { setEntry(v); setError(""); };
  return <Dialog size="md" title={name ? t("pos.discountLine") : t("pos.discountAll")} onClose={onClose} action={t("pos.apply")} onAction={() => { save(); }}>
    <div className="pos-paybox"><div className="nx-stack">
      <p>{name ?? t("pos.discountAllHint")}</p>
      <Radios horizontal label={t("pos.discountAs")} options={[{ id: "percent", name: t("pos.inPercent") }, { id: "gross", name: t("pos.inEuro") }]} value={unit} onValue={(v) => { setUnit(v); put(""); }}/>
      <TextField id="discountValue" inputMode="decimal" label={t(unit === "percent" ? "pos.discount" : "pos.discountEuro")} value={entry} onValue={put} onEnter={() => { save(); }} error={error || undefined}/>
      {unit === "percent" && <div className="pos-notes" role="group" aria-label={t("pos.discount")}>{["5", "10", "15", "20"].map((v) => <button type="button" key={v} onMouseDown={stay} onClick={() => { put(v); }}>{v} %</button>)}</div>}
      {(value.percent || value.gross) && <Button kind="ghost" onClick={() => { onSave({}); }}>{t("pos.noDiscount")}</Button>}
    </div>
    <Keypad onDigit={(key) => { put(pressed(entry, key)); }} top={[{ id: "discountClear", label: "C", name: t("pos.key.clear"), press: () => { put(""); } }]}/></div>
  </Dialog>;
}

/** Text, Menge, Preis und Rabatt einer Position; ohne Artikel ist es eine freie Position mit eigenem Steuersatz */
export function LineDialog({ line, fixed = false, onSave, onSerials, onClose }: { line: Line; /** Menge folgt aus den Seriennummern */ fixed?: boolean; onSave: (line: Line) => void; onSerials?: () => void; onClose: () => void }) {
  const isFree = !!line.tax, isNew = isFree && !line.name, german = (v: string) => text(cents(v || "0")).replace(".", ","), before = isNew && !line.price ? "" : german(priceOf(line));
  const f = useForm({ name: titleOf(line), quantity: line.quantity.replace(".", ","), price: before, discount: (line.less ?? line.discount).replace(".", ","), as: line.less ? "gross" : "percent", unit: line.product.unit, tax: line.tax ?? "standard" });
  const save = () => {
    const v = f.values, n = v.quantity.trim().replace(",", "."), d = v.as === "gross" ? "" : v.discount.trim().replace(",", "."), less = v.as === "gross" ? typed(v.discount.trim() || "0") : "0", price = typed(v.price);
    if (f.missing(["name", "price"])) return;
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(n) || Number(n) <= 0) { f.fail("quantity", t("pos.quantityInvalid")); return; }
    if (price === undefined || (isFree && cents(price) <= 0n)) { f.fail("price", t("pos.priceInvalid")); return; }
    if (d && (!/^\d{1,3}(\.\d{1,2})?$/.test(d) || Number(d) > 100)) { f.fail("discount", t("pos.discountInvalid")); return; }
    if (less === undefined || cents(less) > BigInt(Math.round(Number(cents(price)) * Number(n)))) { f.fail("discount", t("pos.discountHigh", [money(text(BigInt(Math.round(Number(cents(price)) * Number(n)))))])); return; }
    const name = v.name.trim(), { name: _n, price: _p, less: _l, ...rest } = line, own = isFree || name !== line.product.name, changed = isFree || v.price.trim() !== german(line.product.gross);
    onSave({ ...rest, quantity: n, discount: Number(d) ? d : "", ...(cents(less) > 0n ? { less } : {}), ...(own ? { name } : {}), ...(changed ? { price } : {}), ...(isFree ? { tax: v.tax as TaxClass, product: { ...line.product, name, unit: v.unit.trim() || "Stück" } } : {}) });
  };
  return <Dialog title={t(isNew ? "pos.freeTitle" : "pos.lineTitle")} onClose={onClose} action={t("pos.apply")} onAction={save}>
    <TextField id="lineName" label={t("pos.lineText")} required maxLength={200} help={isFree ? undefined : t("pos.lineTextHint")} {...f.bind("name")} onEnter={save}/>
    <div className="pos-pair">
      {fixed ? <div className="nx-stack"><p>{line.serials.join(", ")}</p><Button kind="tertiary" size="md" onClick={onSerials}>{t("pos.serialChange")}</Button></div> : <TextField id="lineQuantity" inputMode="decimal" label={t("pos.quantity", [line.product.unit])} {...f.bind("quantity")} onEnter={save}/>}
      <TextField id="linePrice" inputMode="decimal" required label={t("pos.linePrice")} {...f.bind("price")} onEnter={save}/>
    </div>
    <div className="pos-pair"><TextField id="lineDiscount" inputMode="decimal" label={t(f.values.as === "gross" ? "pos.discountEuro" : "pos.discount")} {...f.bind("discount")} onEnter={save}/><Radios horizontal label={t("pos.discountAs")} options={[{ id: "percent", name: t("pos.inPercent") }, { id: "gross", name: t("pos.inEuro") }]} value={f.values.as} onValue={(v) => { f.set("as", v); f.set("discount", ""); }}/></div>
    <div className="pos-pair">{isFree && <TextField id="lineUnit" label={t("pos.unit")} maxLength={20} {...f.bind("unit")} onEnter={save}/>}</div>
    {isFree && <Radios horizontal label={t("pos.taxRate")} options={[{ id: "standard", name: t("pos.tax.standard") }, { id: "reduced", name: t("pos.tax.reduced") }]} value={f.values.tax} onValue={(v) => { f.set("tax", v as TaxClass); }}/>}
    <Muted>{t("pos.priceNet")}</Muted>
  </Dialog>;
}

/** Kunden suchen, neu erfassen oder wieder entfernen */
export function CustomerDialog({ hasOne, onTake, onClose }: { hasOne: boolean; onTake: (partner?: Customer, own?: NewCustomer) => void; onClose: () => void }) {
  const [q, setQ] = useState(""), [hits, setHits] = useState<Customer[]>(), [isNew, setNew] = useState(false);
  const f = useForm({ kind: "person" as "person" | "company", name: "", firstName: "", lastName: "", phone: "", email: "", street: "", postalCode: "", city: "", separate: false });
  useEffect(() => {
    let on = true;
    if (q.length >= 2) api.customers(q).then((x) => { if (on) setHits(x); }, showError);
    return () => { on = false; };
  }, [q]);
  const take = () => {
    const v = f.values, person = v.kind === "person";
    if (f.missing([...(person ? ["lastName"] as const : ["name"] as const), "street", "postalCode", "city"])) return;
    if (!v.phone.trim() && !v.email.trim()) { f.fail("phone", t("pos.contactNeeded")); return; }
    const { name, firstName, lastName, separate, ...rest } = v;
    onTake(undefined, { ...rest, ...(person ? { firstName, lastName } : { name }), ...(separate ? { separate } : {}) });
  };
  if (isNew) return <Dialog title={t("pos.newCustomer")} onClose={onClose} action={t("pos.apply")} onAction={take}>
    <Radios horizontal label={t("pos.kind")} options={[{ id: "person", name: t("pos.person") }, { id: "company", name: t("pos.company") }]} value={f.values.kind} onValue={(v) => { f.set("kind", v as "person"); }}/>
    {f.values.kind === "company" ? <TextField label={t("pos.companyName")} required {...f.bind("name")}/> : <div className="pos-pair"><TextField label={t("pos.firstName")} {...f.bind("firstName")}/><TextField label={t("pos.lastName")} required {...f.bind("lastName")}/></div>}
    <TextField label={t("pos.street")} required {...f.bind("street")}/>
    <div className="pos-pair"><TextField label={t("pos.postalCode")} required {...f.bind("postalCode")}/><TextField label={t("pos.city")} required {...f.bind("city")}/></div>
    <div className="pos-pair"><TextField label={t("pos.phone")} {...f.bind("phone")}/><TextField label={t("pos.email")} type="email" {...f.bind("email")}/></div>
    <Check label={t("pos.separate")} checked={f.values.separate} onValue={(on) => { f.set("separate", on); }}/>
  </Dialog>;
  return <Dialog title={t("pos.customer")} onClose={onClose}>
    <SearchBox value={q} label={t("pos.customerFind")} onSearch={setQ}/>
    {q.length >= 2 && hits && <List label={t("pos.customer")} items={hits} empty={t("pos.noCustomer")} tools={(c) => <Button size="md" kind="tertiary" aria-label={t("pos.takeCustomer", [c.name])} onClick={() => { onTake(c); }}>{t("pos.take")}</Button>}>{(c) => <><strong>{c.name}</strong><Muted>{[c.number, c.street, `${c.postalCode} ${c.city}`.trim()].filter(Boolean).join(" · ")}</Muted></>}</List>}
    <div className="nx-actions"><Button kind="tertiary" onClick={() => { setNew(true); }}>{t("pos.newCustomer")}</Button>{hasOne && <Button kind="ghost" onClick={() => { onTake(); }}>{t("pos.asWalkIn")}</Button>}</div>
  </Dialog>;
}

/** Zurückgestellte Vorgänge dieses Geräts */
export function ParkedDialog({ parked, onTake, onDrop, onClose }: { parked: Parked[]; onTake: (p: Parked) => void; onDrop: (p: Parked) => void; onClose: () => void }) {
  return <Dialog title={t("pos.parkedTitle")} onClose={onClose}>
    <p>{t("pos.parkedHint")}</p>
    <List label={t("pos.parkedTitle")} items={parked.map((p) => ({ ...p, id: p.cart.receiptId, origin: p }))} empty={t("pos.noneParked")}
      tools={(p) => <><Button size="md" kind="ghost" onClick={() => { onDrop(p.origin); }}>{t("pos.clear")}</Button><Button size="md" kind="tertiary" onClick={() => { onTake(p.origin); }}>{t("pos.resume")}</Button></>}>
      {(p) => <><strong>{nameOf(p.cart) || t("pos.walkIn")}{p.gross && ` · ${money(p.gross)}`}</strong><Muted>{`${dayTime(p.at)} · ${describe(p.cart)}`}</Muted></>}</List>
  </Dialog>;
}
