import { Button } from "@carbon/react";
import { useEffect, useState } from "react";
import { List, Muted, Note } from "#portal/components/base";
import { Check, Dialog, Radios, SearchBox, TextField } from "#portal/components/form";
import { showError } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";
import { api, type Customer, type NewCustomer, type Product } from "../lib/api";
import type { Line } from "../pages/Sale";

/** Exemplare mit Seriennummer: jedes wird einzeln übergeben */
export function SerialDialog({ product, chosen, onTake, onClose }: { product: Product; chosen: string[]; onTake: (numbers: string[]) => void; onClose: () => void }) {
  const [all, setAll] = useState<{ number: string; location: string }[]>(), [taken, setTaken] = useState(chosen), [text, setText] = useState("");
  useEffect(() => { api.serials(product.id).then(setAll, showError); }, [product.id]);
  const shown = all?.filter((s) => s.number.toLowerCase().includes(text.trim().toLowerCase())) ?? [];
  const toggle = (n: string, on: boolean) => { setTaken(on ? [...taken, n] : taken.filter((x) => x !== n)); };
  // Gescannte Seriennummer: Eingabetaste wählt das eindeutige Exemplar
  const enter = () => { const hit = all?.find((s) => s.number.toLowerCase() === text.trim().toLowerCase()) ?? (shown.length === 1 ? shown[0] : undefined); if (hit) { if (!taken.includes(hit.number)) toggle(hit.number, true); setText(""); } };
  return <Dialog title={t("pos.serialTitle", [product.name])} onClose={onClose} action={t("pos.take")} disabled={!taken.length} onAction={() => { onTake(taken); }}>
    <TextField label={t("pos.serial")} value={text} onValue={setText} onEnter={enter} autoComplete="off"/>
    {all?.length === 0 ? <Note tone="warning">{t("pos.noSerial")}</Note> : <div className="nx-stack pos-choices">{shown.map((s) => <Check key={s.number} label={`${s.number} (${s.location})`} checked={taken.includes(s.number)} onValue={(on) => { toggle(s.number, on); }}/>)}</div>}
  </Dialog>;
}

/** Menge und Rabatt einer Position */
export function LineDialog({ line, onSave, onSerials, onClose }: { line: Line; onSave: (line: Line) => void; onSerials: () => void; onClose: () => void }) {
  const f = useForm({ quantity: line.quantity.replace(".", ","), discount: line.discount.replace(".", ",") });
  const save = () => {
    const n = f.values.quantity.trim().replace(",", "."), d = f.values.discount.trim().replace(",", ".");
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(n) || Number(n) <= 0) { f.fail("quantity", t("pos.quantityInvalid")); return; }
    if (d && (!/^\d{1,3}(\.\d{1,2})?$/.test(d) || Number(d) > 100)) { f.fail("discount", t("pos.discountInvalid")); return; }
    onSave({ ...line, quantity: n, discount: Number(d) ? d : "" });
  };
  return <Dialog title={line.product.name} onClose={onClose} action={t("pos.apply")} onAction={save}>
    {line.product.serial ? <><p>{line.serials.join(", ")}</p><Button kind="tertiary" size="md" onClick={onSerials}>{t("pos.serialChange")}</Button></> : <TextField label={t("pos.quantity", [line.product.unit])} {...f.bind("quantity")} onEnter={save}/>}
    <TextField label={t("pos.discount")} {...f.bind("discount")} onEnter={save}/>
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
