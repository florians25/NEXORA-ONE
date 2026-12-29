import { Button, IconButton } from "@carbon/react";
import { Add, Search as SearchIcon, Subtract, TrashCan, UserFollow } from "@carbon/icons-react";
import { useEffect, useRef, useState } from "react";
import type { PageProps } from "../App";
import { DoneDialog, PayButtons, PayDialog, printIfWanted } from "../components/Pay";
import { CustomerDialog, LineDialog, SerialDialog } from "../components/SaleDialogs";
import { api, type Customer, type Method, type NewCustomer, type Preview, type Product, type Receipt, type SaleBody } from "../lib/api";
import { cents, text } from "../lib/money";
import { recall, remember } from "../lib/store";
import { Muted, Note } from "#portal/components/base";
import { TextField } from "#portal/components/form";
import { confirmed, messageOf, showError } from "#portal/lib/feedback";
import { money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

export interface Line { product: Product; quantity: string; serials: string[]; discount: string }
interface Cart { receiptId: string; lines: Line[]; partner?: Customer | undefined; customer?: NewCustomer | undefined }
const empty = (): Cart => ({ receiptId: crypto.randomUUID(), lines: [] });
const bodyOf = (c: Cart): SaleBody => ({
  items: c.lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, ...(l.serials.length ? { serials: l.serials } : {}), ...(l.discount ? { discountPercent: l.discount } : {}) })),
  ...(c.partner ? { partnerId: c.partner.id } : c.customer ? { customer: c.customer } : {}),
});
const isOut = (p: Product) => p.available !== null && !(Number(p.available) > 0);
/** Mehr verlangt, als da ist: gleich beim Namen nennen, statt auf die Absage des Servers zu warten */
const shortOf = (lines: Line[]) => lines.find((l) => l.product.available !== null && lines.filter((x) => x.product.id === l.product.id).reduce((n, x) => n + Number(x.quantity), 0) > Number(l.product.available));
const grossOf = (p: Preview, at: number) => text(p.lines.filter((l) => l.item === at).reduce((n, l) => n + cents(l.gross), 0n));
const nameOf = (c: Cart) => c.partner?.name ?? c.customer?.name ?? (c.customer ? `${c.customer.firstName ?? ""} ${c.customer.lastName ?? ""}`.trim() : "");

/** Verkauf: links suchen oder scannen, rechts der Bon. Steuer, Rabatte und Summe rechnet immer der Server. */
export function SalePage({ register, reload }: PageProps) {
  const key = `cart.${register.id}`;
  const [cart, setCart] = useState<Cart>(() => recall(key, empty())), [query, setQuery] = useState(""), [found, setFound] = useState<Product[]>(), [missing, setMissing] = useState("");
  const [total, setTotal] = useState<Preview>(), [problem, setProblem] = useState(""), [fresh, setFresh] = useState(true);
  const [paying, setPaying] = useState<Method>(), [done, setDone] = useState<Receipt>(), [serial, setSerial] = useState<{ product: Product; at?: number }>(), [edit, setEdit] = useState<number>(), [customer, setCustomer] = useState(false);
  const box = useRef<HTMLDivElement>(null), focus = () => { box.current?.querySelector("input")?.focus(); };
  const body = JSON.stringify(bodyOf(cart)), filled = cart.lines.length > 0;

  useEffect(() => { focus(); }, []);
  useEffect(() => { remember(key, cart.lines.length || cart.partner || cart.customer ? cart : null); }, [key, cart]);
  // Treffer zur Eingabe; ohne Eingabe die meistverkauften Artikel
  useEffect(() => {
    let on = true;
    const timer = setTimeout(() => { api.products(query.trim()).then((p) => { if (on) setFound(p); }, showError); }, query ? 200 : 0);
    return () => { on = false; clearTimeout(timer); };
  }, [query]);
  useEffect(() => {
    if (!filled) return;
    let on = true;
    const timer = setTimeout(() => {
      api.preview(JSON.parse(body) as SaleBody).then((p) => { if (on) { setTotal(p); setProblem(""); setFresh(true); } }, (e: unknown) => { if (on) { setTotal(undefined); setProblem(messageOf(e)); setFresh(true); } });
    }, 150);
    return () => { on = false; clearTimeout(timer); };
  }, [body, filled]);

  const change = (lines: Line[]) => { setFresh(false); setCart({ ...cart, lines }); };
  const put = (product: Product, serials: string[] = [], at?: number) => {
    // Die TSE erfährt den Beginn sofort; ihr Ausfall hält den Verkauf nicht auf
    if (!filled) void api.start(register.id, cart.receiptId).catch(() => undefined);
    const known = at ?? cart.lines.findIndex((l) => l.product.id === product.id);
    const line = (l?: Line): Line => (product.serial ? { product, serials, quantity: String(serials.length), discount: l?.discount ?? "" } : { product, serials: [], quantity: l ? String(Number(l.quantity) + 1) : "1", discount: l?.discount ?? "" });
    change(known >= 0 ? cart.lines.map((l, i) => (i === known ? line(l) : l)) : [...cart.lines, line()]);
    setQuery(""); setMissing(""); focus();
  };
  const add = (p: Product) => { if (p.serial) { const at = cart.lines.findIndex((l) => l.product.id === p.id); setSerial(at >= 0 ? { product: p, at } : { product: p }); } else put(p); };
  /** Eingabetaste und Strichcode-Scanner: Der Artikel kommt sofort auf den Bon, wenn er eindeutig ist. */
  const enter = async () => {
    const q = query.trim();
    if (!q) return;
    try {
      const hits = await api.products(q), exact = hits.find((p) => p.gtin === q || p.number.toLowerCase() === q.toLowerCase()) ?? (hits.length === 1 ? hits[0] : undefined);
      setFound(hits); setMissing(hits.length ? "" : t("pos.notFound", [q]));
      if (exact) add(exact); else box.current?.querySelector("input")?.select();
    } catch (e) { showError(e); }
  };
  const clear = async () => {
    if (!(await confirmed(t("pos.clearAsk"), t("pos.clear"), true))) return;
    void api.abort(register.id, cart.receiptId).catch(() => undefined);
    reset();
  };
  const reset = () => { setCart(empty()); setTotal(undefined); setProblem(""); setFresh(true); focus(); };
  const short = shortOf(cart.lines);
  const ready = filled && !!total && fresh && !problem && !(total.needsCustomer && !cart.partner && !cart.customer), isOpen = !!paying || !!done || !!serial || edit !== undefined || customer;
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (isOpen || document.querySelector(".cds--modal.is-visible")) return;
      if ((e.key === "F8" || e.key === "F9") && ready) { e.preventDefault(); setPaying(e.key === "F8" ? "cash" : "card"); } else if (e.key === "F2") { e.preventDefault(); focus(); }
      // Wer nach einem Klick einfach weitertippt oder scannt, landet in der Suche
      else if (document.activeElement === document.body && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) focus();
    };
    window.addEventListener("keydown", press);
    return () => { window.removeEventListener("keydown", press); };
  }, [isOpen, ready]);

  return <div className="pos-sale">
    <section className="pos-goods" aria-label={t("pos.goods")}>
      <div ref={box} className="pos-search"><SearchIcon size={20}/><TextField id="find" label={t("pos.find")} placeholder={t("pos.findHint")} autoComplete="off" value={query} onValue={setQuery} onEnter={() => void enter()}/></div>
      {missing && <Note tone="warning">{missing}</Note>}
      <div className="pos-scroll" aria-busy={!found}>
        <table className="pos-table"><thead><tr><th>{query.trim() ? t("pos.hits") : t("pos.often")}</th><th className="pos-end">{t("pos.stock")}</th><th className="pos-end">{t("pos.price")}</th></tr></thead>
          <tbody>{found?.map((p) => <tr key={p.id}><td><button type="button" className="pos-pick" onClick={() => { add(p); }}><strong>{p.name}</strong><Muted>{p.number}{p.serial ? ` · ${t("pos.withSerial")}` : ""}</Muted></button></td><td className="pos-end">{p.available === null ? "" : isOut(p) ? <Muted>{t("pos.out")}</Muted> : quantity(p.available, p.unit)}</td><td className="pos-end pos-bold">{money(p.gross)}</td></tr>)}</tbody></table>
        {found?.length === 0 && <p className="nx-muted pos-empty">{t("pos.noHits")}</p>}
      </div>
    </section>
    <section className="pos-cart" aria-label={t("pos.bon")}>
      <div className="pos-cart-head"><h1>{t("pos.bon")}</h1><Button id="customer" kind="ghost" size="md" renderIcon={UserFollow} onClick={() => { setCustomer(true); }}>{nameOf(cart) || t("pos.walkIn")}</Button></div>
      <ul className="pos-lines pos-scroll">
        {cart.lines.map((l, i) => <li key={l.product.id + String(i)}>
          <button type="button" className="pos-pick" onClick={() => { setEdit(i); }}><strong>{l.product.name}</strong><Muted>{[`${quantity(l.quantity, l.product.unit)} × ${money(l.product.gross)}`, l.discount && t("pos.off", [l.discount.replace(".", ",")]), l.serials.join(", ")].filter(Boolean).join(" · ")}</Muted></button>
          <span className="pos-tools">
            {!l.product.serial && <><IconButton kind="ghost" size="md" label={t("pos.less", [l.product.name])} disabled={Number(l.quantity) <= 1} onClick={() => { change(cart.lines.map((x, j) => (j === i ? { ...x, quantity: String(Number(x.quantity) - 1) } : x))); }}><Subtract/></IconButton>
              <IconButton kind="ghost" size="md" label={t("pos.more", [l.product.name])} onClick={() => { change(cart.lines.map((x, j) => (j === i ? { ...x, quantity: String(Number(x.quantity) + 1) } : x))); }}><Add/></IconButton></>}
            <IconButton kind="ghost" size="md" align="top-end" label={t("pos.remove", [l.product.name])} onClick={() => { if (cart.lines.length === 1) void clear(); else change(cart.lines.filter((_, j) => j !== i)); }}><TrashCan/></IconButton>
          </span>
          <strong className="pos-end">{fresh && total ? money(grossOf(total, i)) : problem ? "–" : "…"}</strong>
        </li>)}
        {!filled && <li className="nx-muted pos-empty">{t("pos.emptyCart")}</li>}
      </ul>
      <div className="pos-foot">
        {problem && filled && <Note tone="error">{short ? t(isOut(short.product) ? "pos.shortOut" : "pos.short", [short.product.name, quantity(short.product.available, short.product.unit)]) : problem}</Note>}
        {total?.needsCustomer && !cart.partner && !cart.customer && <Note tone="warning">{t("pos.needsCustomer")}</Note>}
        <p className="pos-total" aria-live="polite"><span>{t("pos.sum")}<Muted>{filled && total ? t("pos.taxIn", [money(total.tax)]) : ""}</Muted></span><strong>{filled ? (total && fresh ? money(total.gross) : problem ? "–" : "…") : money("0.00")}</strong></p>
        <PayButtons disabled={!ready} onPay={setPaying}/>
        <Button kind="ghost" size="md" disabled={!filled} onClick={() => void clear()}>{t("pos.clear")}</Button>
      </div>
    </section>
    {serial && <SerialDialog product={serial.product} chosen={serial.at === undefined ? [] : cart.lines[serial.at]!.serials} onClose={() => { setSerial(undefined); focus(); }} onTake={(numbers) => { put(serial.product, numbers, serial.at); setSerial(undefined); }}/>}
    {edit !== undefined && cart.lines[edit] && <LineDialog line={cart.lines[edit]} onClose={() => { setEdit(undefined); focus(); }} onSerials={() => { setSerial({ product: cart.lines[edit]!.product, at: edit }); setEdit(undefined); }} onSave={(line) => { change(cart.lines.map((l, i) => (i === edit ? line : l))); setEdit(undefined); focus(); }}/>}
    {customer && <CustomerDialog hasOne={!!nameOf(cart)} onClose={() => { setCustomer(false); focus(); }} onTake={(partner, own) => { setFresh(!filled); setCart({ ...cart, partner, customer: own }); setCustomer(false); focus(); }}/>}
    {paying && total && <PayDialog method={paying} gross={total.gross} receiptId={cart.receiptId} send={(pay) => api.sale(register.id, cart.receiptId, { ...bodyOf(cart), ...pay })} onClose={() => { setPaying(undefined); focus(); }} onDone={(r) => { setPaying(undefined); setDone(r); reset(); printIfWanted(r); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); void reload(); setTimeout(focus); }}/>}
  </div>;
}
