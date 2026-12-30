import { Add, Close, Edit, Pause, Percentage, PercentageFilled, Printer, Screen, Search as SearchIcon, UserFollow } from "@carbon/icons-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PageProps } from "../App";
import { Keypad, stay } from "../components/Keypad";
import { printBon } from "../components/Bon";
import { DoneDialog, PayButtons, PayDialog, printIfWanted } from "../components/Pay";
import { CustomerDialog, DiscountDialog, LineDialog, ParkedDialog, SerialDialog } from "../components/SaleDialogs";
import { api, type Customer, type Discount, type Group, type Method, type NewCustomer, type Preview, type Product, type Receipt, type SaleBody, type TaxClass } from "../lib/api";
import { openDisplay, showCart } from "../lib/display";
import { cents, pressed, text } from "../lib/money";
import { recall, remember } from "../lib/store";
import { Muted, Note } from "#portal/components/base";
import { TextField } from "#portal/components/form";
import { confirmed, messageOf, showError } from "#portal/lib/feedback";
import { money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

export interface Line { product: Product; quantity: string; serials: string[]; /** Prozent */ discount: string; /** oder Betrag auf die ganze Position */ less?: string; /** eigener Text und Preis dieser Position */ name?: string; price?: string; /** nur bei freien Positionen */ tax?: TaxClass }
export const titleOf = (l: Line) => l.name ?? l.product.name;
export const priceOf = (l: Line) => l.price ?? l.product.gross;
export interface Parked { cart: Cart; gross: string; at: string; shiftId: string }
export interface Cart { receiptId: string; lines: Line[]; partner?: Customer | undefined; customer?: NewCustomer | undefined; /** auf den ganzen Bon */ discount?: Discount }
const empty = (): Cart => ({ receiptId: crypto.randomUUID(), lines: [] });
const bodyOf = (c: Cart): SaleBody => ({
  items: c.lines.map((l) => ({ ...(l.tax ? { taxClass: l.tax, unit: l.product.unit } : { productId: l.product.id }), quantity: l.quantity, ...(l.name ? { name: l.name } : {}), ...(l.price ? { gross: l.price } : {}), ...(l.serials.length ? { serials: l.serials } : {}), ...(l.less ? { discountGross: l.less } : l.discount ? { discountPercent: l.discount } : {}) })),
  ...(c.discount?.percent || c.discount?.gross ? { discount: c.discount } : {}),
  ...(c.partner ? { partnerId: c.partner.id } : c.customer ? { customer: c.customer } : {}),
});
const isOut = (p: Product) => p.available !== null && !(Number(p.available) > 0);
/** Mehr verlangt, als da ist: gleich beim Namen nennen, statt auf die Absage des Servers zu warten */
const shortOf = (lines: Line[]) => lines.find((l) => l.product.available !== null && lines.filter((x) => x.product.id === l.product.id).reduce((n, x) => n + Number(x.quantity), 0) > Number(l.product.available));
const sumOf = (p: Preview, at: number, of: (l: Preview["lines"][number]) => bigint) => text(p.lines.filter((l) => l.item === at).reduce((n, l) => n + of(l), 0n));
/** Betrag der Position vor dem Rabatt, wie auf dem Bon; der Rabatt steht darunter */
const fullOf = (p: Preview, at: number) => sumOf(p, at, (l) => cents(l.gross) + cents(l.discount)), offOf = (p: Preview, at: number) => sumOf(p, at, (l) => cents(l.discount));
/** Farben der Warengruppen, reihum aus den Carbon-Farben für Kennzeichnungen */
const TONES = ["blue", "teal", "purple", "cyan", "magenta", "green"];
export const nameOf = (c: Cart) => c.partner?.name ?? c.customer?.name ?? (c.customer ? `${c.customer.firstName ?? ""} ${c.customer.lastName ?? ""}`.trim() : "");

/** Verkauf wie an einer Ladenkasse: Bon mit Ziffernblock, Warengruppen, Artikeltasten. Steuer, Rabatte und Summe rechnet immer der Server. */
export function SalePage({ register, reload }: PageProps) {
  const key = `cart.${register.id}`;
  const [parked, setParked] = useState<Parked[]>(() => recall(`parked.${register.id}`, [])), [showParked, setShowParked] = useState(false);
  const [cart, setCart] = useState<Cart>(() => recall(key, empty())), [query, setQuery] = useState(""), [found, setFound] = useState<Product[]>(), [missing, setMissing] = useState("");
  const [groups, setGroups] = useState<Group[]>([]), [group, setGroup] = useState(""), [entry, setEntry] = useState(""), [times, setTimes] = useState(""), [marked, setMarked] = useState<number>();
  const [total, setTotal] = useState<Preview>(), [problem, setProblem] = useState(""), [fresh, setFresh] = useState(true);
  const [paying, setPaying] = useState<Method>(), [done, setDone] = useState<Receipt>(), [serial, setSerial] = useState<{ product: Product; at?: number }>(), [edit, setEdit] = useState<number>(), [customer, setCustomer] = useState(false), [free, setFree] = useState<Line>(), [off, setOff] = useState<number | "all">();
  const box = useRef<HTMLDivElement>(null), focus = () => { box.current?.querySelector("input")?.focus(); };
  const body = JSON.stringify(bodyOf(cart)), filled = cart.lines.length > 0;

  useEffect(() => {
    focus();
    api.groups().then((g) => { setGroups([...g.value, ...(g.ungrouped && g.value.length ? [{ id: "none", name: t("pos.ungrouped") }] : [])]); }, showError);
  }, []);
  useEffect(() => { remember(key, cart.lines.length || cart.partner || cart.customer ? cart : null); }, [key, cart]);
  // Treffer zur Eingabe; ohne Eingabe die gewählte Warengruppe oder die meistverkauften
  useEffect(() => {
    let on = true;
    const timer = setTimeout(() => { api.products(query.trim(), query.trim() ? "" : group).then((p) => { if (on) setFound(p); }, showError); }, query ? 200 : 0);
    return () => { on = false; clearTimeout(timer); };
  }, [query, group]);
  useEffect(() => {
    if (!filled) return;
    let on = true;
    const timer = setTimeout(() => {
      api.preview(JSON.parse(body) as SaleBody).then((p) => { if (on) { setTotal(p); setProblem(""); setFresh(true); } }, (e: unknown) => { if (on) { setTotal(undefined); setProblem(messageOf(e)); setFresh(true); } });
    }, 150);
    return () => { on = false; clearTimeout(timer); };
  }, [body, filled]);

  const at = marked !== undefined && marked < cart.lines.length ? marked : cart.lines.length - 1, current = cart.lines[at];
  const change = (lines: Line[]) => { setFresh(false); setCart({ ...cart, lines }); };
  const put = (product: Product, serials: string[] = [], at?: number) => {
    // Die TSE erfährt den Beginn sofort; ihr Ausfall hält den Verkauf nicht auf
    if (!filled) void api.start(register.id, cart.receiptId).catch(() => undefined);
    const known = at ?? cart.lines.findIndex((l) => l.product.id === product.id);
    const line = (l?: Line): Line => (product.serial ? { product, serials, quantity: String(serials.length), discount: l?.discount ?? "", ...(l?.less ? { less: l.less } : {}) } : { product, serials: [], quantity: l ? String(Number(l.quantity) + Number(times || 1)) : times || "1", discount: l?.discount ?? "", ...(l?.less ? { less: l.less } : {}), ...(l?.name ? { name: l.name } : {}), ...(l?.price ? { price: l.price } : {}) });
    change(known >= 0 ? cart.lines.map((l, i) => (i === known ? line(l) : l)) : [...cart.lines, line()]);
    setMarked(known >= 0 ? known : cart.lines.length); setTimes(""); setEntry("");
    setQuery(""); setMissing(""); focus();
  };
  /** Freie Position: Text und Preis von Hand, für alles ohne angelegten Artikel */
  const startFree = () => { const price = cents(number || "0") > 0n ? number : ""; setFree({ product: { id: crypto.randomUUID(), number: "", name: "", unit: "Stück", gtin: null, serial: false, available: null, gross: "0", groupId: null }, quantity: times || "1", serials: [], discount: "", price, tax: "standard" }); };
  const addFree = (l: Line) => {
    if (!filled) void api.start(register.id, cart.receiptId).catch(() => undefined);
    change([...cart.lines, l]); setMarked(cart.lines.length); setTimes(""); setEntry(""); setFree(undefined); focus();
  };
  const add = (p: Product) => { if (p.serial) { const at = cart.lines.findIndex((l) => l.product.id === p.id); setSerial(at >= 0 ? { product: p, at } : { product: p }); } else put(p); };
  /** Eingabetaste und Strichcode-Scanner: Der Artikel kommt sofort auf den Bon, wenn er eindeutig ist. */
  const enter = async (q = query.trim()) => {
    if (!q) return;
    // Strichcode eines Bons: Kürzel der Kasse und Belegnummer
    if (q.toUpperCase().startsWith(`${register.code}-`) && /^\d+$/.test(q.slice(register.code.length + 1))) { setQuery(""); remember("findReceipt", q.slice(register.code.length + 1)); window.location.hash = "#/receipts"; return; }
    try {
      const hits = await api.products(q), exact = hits.find((p) => p.gtin === q || p.number.toLowerCase() === q.toLowerCase()) ?? (hits.length === 1 ? hits[0] : undefined);
      // Strichcode einer Rechnung: gleich zum Bezahlen
      if (!hits.length && /^\d{7}$/.test(q) && (await api.invoices(q)).some((i) => i.number === q)) { setQuery(""); setEntry(""); remember("findInvoice", q); window.location.hash = "#/invoice"; return; }
      setFound(hits); setEntry(""); setMissing(hits.length ? "" : t("pos.notFound", [q]));
      if (exact) add(exact); else box.current?.querySelector("input")?.select();
    } catch (e) { showError(e); }
  };
  const clear = async () => {
    if (!(await confirmed(t("pos.clearAsk"), t("pos.clear"), true))) return;
    void api.abort(register.id, cart.receiptId).catch(() => undefined);
    reset();
  };
  const reset = () => { setCart(empty()); setTotal(undefined); setProblem(""); setFresh(true); setEntry(""); setTimes(""); setMarked(undefined); focus(); };
  /** Zurückstellen: Der Vorgang bleibt bei der TSE begonnen und liegt auf diesem Gerät, bis ihn jemand fortsetzt */
  const store = (list: Parked[]) => { setParked(list); remember(`parked.${register.id}`, list.length ? list : null); };
  const park = () => { store([...parked, { cart, gross: total?.gross ?? "", at: new Date().toISOString(), shiftId: register.shift!.id }]); reset(); };
  const resume = (p: Parked) => {
    // Der Abschluss hat begonnene Vorgänge abgebrochen: An einem neuen Kassentag beginnt er mit neuer Kennung
    const next = p.shiftId === register.shift!.id ? p.cart : { ...p.cart, receiptId: crypto.randomUUID() }, rest = parked.filter((x) => x !== p);
    if (next !== p.cart) void api.start(register.id, next.receiptId).catch(() => undefined);
    store(filled ? [...rest, { cart, gross: total?.gross ?? "", at: new Date().toISOString(), shiftId: register.shift!.id }] : rest);
    setFresh(false); setTotal(undefined); setCart(next); setMarked(undefined); setShowParked(false);
  };
  const drop = async (p: Parked) => {
    if (!(await confirmed(t("pos.parkDropAsk"), t("pos.clear"), true))) return;
    void api.abort(register.id, p.cart.receiptId).catch(() => undefined);
    store(parked.filter((x) => x !== p));
  };
  /** Rabatt auf eine Position oder den ganzen Bon; was er ausmacht, rechnet der Server */
  const reduce = (at: number | "all", d: Discount) => {
    setFresh(false); setEntry(""); setOff(undefined); focus();
    if (at === "all") setCart({ ...cart, discount: d }); else setCart({ ...cart, lines: cart.lines.map((l, i) => { if (i !== at) return l; const { less: _, ...rest } = l; return { ...rest, discount: d.percent ?? "", ...(d.gross ? { less: d.gross } : {}) }; }) });
  };
  /** Steht schon eine Zahl im Ziffernblock, gilt sie sofort als Prozent */
  const askOff = (at: number | "all") => { if (entry) reduce(at, Number(number) ? { percent: number } : {}); else setOff(at); };
  const again = async () => { try { const r = (await api.receipts(register.id, "")).value.find((x) => x.status === "finished" && ["sale", "return", "void", "invoice_payment"].includes(x.kind)); if (r) await printBon(() => api.receiptBon(r.id, true)); } catch (e) { showError(e); } };
  const alter = (part: Partial<Line>) => { change(cart.lines.map((l, i) => (i === at ? { ...l, ...part } : l))); setEntry(""); };
  const remove = () => { if (cart.lines.length === 1) void clear(); else { change(cart.lines.filter((_, i) => i !== at)); setMarked(undefined); } };
  const number = entry.replace(",", ".").replace(/\.$/, ""), loose = !!current && !current.product.serial;
  const search = (v: string) => {
    // „3*“ im Suchfeld wirkt wie die Taste ×
    const many = /^(\d{1,4})\*$/.exec(v)?.[1];
    if (many && Number(many) > 0) { setTimes(many); setQuery(""); } else setQuery(v);
  };
  const short = shortOf(cart.lines);
  const ready = filled && !!total && fresh && !problem && !(total.needsCustomer && !cart.partner && !cart.customer), isOpen = !!paying || !!done || !!serial || edit !== undefined || customer || showParked || !!free || off !== undefined;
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

  useEffect(() => { showCart(cart.lines.map((l, i) => ({ name: titleOf(l), quantity: l.quantity, gross: total && fresh ? fullOf(total, i) : priceOf(l), discount: total && fresh ? offOf(total, i) : "0.00" })), total && fresh ? total.gross : null, total && fresh ? total.discount : "0.00"); }, [cart, total, fresh]);

  const toneOf = (id: string | null) => { const i = groups.findIndex((g) => g.id === (id ?? "none")); return i < 0 || groups[i]!.id === "none" ? "gray" : TONES[i % TONES.length]!; };
  const bar = document.getElementById("saleActions");
  return <div className="pos-sale">
    <section className="pos-cart" aria-label={t("pos.bon")}>
      <div className="pos-cart-head"><h1>{t("pos.bon")}</h1>{parked.length > 0 && <button type="button" id="parkedList" onClick={() => { setShowParked(true); }}><Pause size={20}/>{t("pos.parked", [parked.length])}</button>}<button type="button" id="customer" onClick={() => { setCustomer(true); }}><UserFollow size={20}/>{nameOf(cart) || t("pos.walkIn")}</button></div>
      <ul className="pos-lines pos-scroll">
        {cart.lines.map((l, i) => <li key={l.product.id + String(i)} ref={i === at ? (e) => { e?.scrollIntoView({ block: "nearest" }); } : undefined}><button type="button" aria-current={i === at || undefined} onMouseDown={stay} onClick={() => { setMarked(i); }}>
          <span className="pos-end">{quantity(l.quantity)}</span>
          <span>{titleOf(l)}{(Number(l.quantity) !== 1 || l.discount || l.less || l.serials.length > 0 || (total && cents(offOf(total, i)) > 0n)) && <small>{[Number(l.quantity) !== 1 && t("pos.each", [money(priceOf(l))]), l.discount && t("pos.off", [l.discount.replace(".", ",")]), fresh && total && cents(offOf(total, i)) > 0n && `−${money(offOf(total, i))}`, l.serials.join(", ")].filter(Boolean).join(" · ")}</small>}</span>
          <span className="pos-end">{fresh && total ? money(fullOf(total, i)) : problem ? "–" : "…"}</span>
        </button></li>)}
        {!filled && <li className="nx-muted pos-empty">{t("pos.emptyCart")}</li>}
      </ul>
      <div className="pos-foot">
        {problem && filled && <Note tone="error">{short ? t(isOut(short.product) ? "pos.shortOut" : "pos.short", [short.product.name, quantity(short.product.available, short.product.unit)]) : problem}</Note>}
        {total?.needsCustomer && !cart.partner && !cart.customer && <Note tone="warning">{t("pos.needsCustomer")}</Note>}
        <div className="pos-entry" aria-live="polite">{times || entry ? <><span>{times ? t("pos.times", [times]) : t("pos.typed")}</span><strong>{entry}</strong></> : current ? <><button type="button" id="editLine" aria-label={t("pos.editLine", [titleOf(current)])} onClick={() => { setEdit(at); }}><span>{titleOf(current)}</span><Edit size={16}/></button></> : null}</div>
        {filled && total && cents(total.discount) > 0n && <p className="pos-off"><button type="button" id="editOff" aria-label={t("pos.discountEdit")} onClick={() => { setOff("all"); }}><span>{t("pos.discountTotal")}{cart.discount?.percent ? ` (${t("pos.offAll", [cart.discount.percent.replace(".", ",")])})` : ""}</span><Edit size={16}/></button><strong>{fresh ? `−${money(total.discount)}` : "…"}</strong></p>}
        <p className="pos-total" aria-live="polite"><span>{t("pos.sum")}<Muted>{filled && total ? t("pos.taxIn", [money(total.tax)]) : ""}</Muted></span><strong>{filled ? (total && fresh ? money(total.gross) : problem ? "–" : "…") : money("0.00")}</strong></p>
      </div>
      <Keypad onDigit={(key) => { setEntry((v) => pressed(v, key)); }} top={[
        { id: "keyClear", label: "C", name: t("pos.key.clear"), press: () => { setEntry(""); setTimes(""); } },
        { id: "keyTimes", label: "×", name: t("pos.key.times"), disabled: !(Number(number) > 0) || !!times, press: () => { setTimes(number); setEntry(""); } },
        { id: "keyRemove", label: t("pos.key.remove"), name: current && t("pos.remove", [titleOf(current)]), disabled: !current, press: remove },
        { id: "keyNumber", label: t("pos.key.number"), name: t("pos.key.numberName"), disabled: !/^\d+$/.test(entry), press: () => void enter(entry) },
      ]} side={[
        { id: "keySearch", label: "", icon: <SearchIcon size={20}/>, name: t("pos.key.search"), press: focus },
        { id: "keyDiscount", label: "%", name: t("pos.key.discount"), disabled: !current || Number(number) > 100, press: () => { askOff(at); } },
        { id: "keyMore", label: "+1", name: current && t("pos.more", [titleOf(current)]), disabled: !loose, press: () => { alter({ quantity: String(Number(current!.quantity) + 1) }); } },
        { id: "keyLess", label: "−1", name: current && t("pos.less", [titleOf(current)]), disabled: !loose || Number(current!.quantity) <= 1, press: () => { alter({ quantity: String(Number(current!.quantity) - 1) }); } },
      ]}/>
    </section>
    <nav className="pos-groups" aria-label={t("pos.groups")}>{[{ id: "", name: t("pos.often") }, ...groups].map((g) => <button key={g.id} type="button" className={`pos-tone-${g.id ? toneOf(g.id) : "gray"}`} aria-pressed={!query.trim() && group === g.id} onMouseDown={stay} onClick={() => { setQuery(""); setMissing(""); setGroup(g.id); }}>{g.name}</button>)}</nav>
    <section className="pos-goods" aria-label={t("pos.goods")}>
      <div ref={box} className="pos-search"><SearchIcon size={20}/><TextField id="find" label={t("pos.find")} placeholder={t("pos.findHint")} autoComplete="off" value={query} onValue={search} onEnter={() => void enter()}/></div>
      {missing && <Note tone="warning">{missing}</Note>}
      <h2>{query.trim() ? t("pos.hits") : groups.find((g) => g.id === group)?.name ?? t("pos.often")}</h2>
      <ul className="pos-tiles pos-scroll" aria-busy={!found}>{found?.map((p) => <li key={p.id}><button type="button" className={`pos-tone-${toneOf(p.groupId)}`} onMouseDown={stay} onClick={() => { add(p); }}><strong>{p.name}</strong><span><small>{isOut(p) ? t("pos.out") : p.number}</small>{money(p.gross)}</span></button></li>)}
        {found?.length === 0 && <li className="nx-muted pos-empty">{t("pos.noHits")}</li>}</ul>
      <PayButtons disabled={!ready} onPay={setPaying}/>
    </section>
    {bar && createPortal(<>
      <button type="button" id="freeLine" onMouseDown={stay} onClick={startFree}><Add size={20}/>{t("pos.free")}</button>
      <button type="button" id="display" onClick={openDisplay}><Screen size={20}/>{t("pos.display")}</button>
      <button type="button" id="lastBon" onClick={() => void again()}><Printer size={20}/>{t("pos.lastBon")}</button>
      <button type="button" id="discountLine" disabled={!filled || Number(number) > 100} onMouseDown={stay} onClick={() => { askOff(at); }}><Percentage size={20}/>{t("pos.discountLine")}</button>
      <button type="button" id="discountAll" disabled={!filled || Number(number) > 100} title={t("pos.discountAllHint")} onMouseDown={stay} onClick={() => { askOff("all"); }}><PercentageFilled size={20}/>{t("pos.discountAll")}</button>
      <button type="button" id="park" disabled={!filled && !parked.length} onClick={() => { if (filled) park(); else setShowParked(true); }}><Pause size={20}/>{filled ? t("pos.park") : t("pos.parked", [parked.length])}</button>
      <button type="button" id="clearSale" disabled={!filled} onClick={() => void clear()}><Close size={20}/>{t("pos.clear")}</button></>, bar)}
    {showParked && <ParkedDialog parked={parked} onTake={resume} onDrop={(p) => void drop(p)} onClose={() => { setShowParked(false); focus(); }}/>}
    {serial && <SerialDialog product={serial.product} chosen={serial.at === undefined ? [] : cart.lines[serial.at]!.serials} onClose={() => { setSerial(undefined); focus(); }} onTake={(numbers) => { put(serial.product, numbers, serial.at); setSerial(undefined); }}/>}
    {edit !== undefined && cart.lines[edit] && <LineDialog line={cart.lines[edit]} onClose={() => { setEdit(undefined); focus(); }} onSerials={() => { setSerial({ product: cart.lines[edit]!.product, at: edit }); setEdit(undefined); }} onSave={(line) => { change(cart.lines.map((l, i) => (i === edit ? line : l))); setEdit(undefined); focus(); }}/>}
    {free && <LineDialog line={free} onClose={() => { setFree(undefined); focus(); }} onSave={addFree}/>}
    {off !== undefined && (off === "all" || cart.lines[off]) && <DiscountDialog {...(off === "all" ? { value: cart.discount ?? {} } : { name: titleOf(cart.lines[off]!), value: cart.lines[off]!.less ? { gross: cart.lines[off]!.less } : cart.lines[off]!.discount ? { percent: cart.lines[off]!.discount } : {} })} max={total && fresh ? (off === "all" ? text(cents(total.gross) + cents(total.discount)) : fullOf(total, off)) : undefined} onSave={(d) => { reduce(off, d); }} onClose={() => { setOff(undefined); focus(); }}/>}
    {customer && <CustomerDialog hasOne={!!nameOf(cart)} onClose={() => { setCustomer(false); focus(); }} onTake={(partner, own) => { setFresh(!filled); setCart({ ...cart, partner, customer: own }); setCustomer(false); focus(); }}/>}
    {paying && total && <PayDialog method={paying} typedIn={entry} gross={total.gross} receiptId={cart.receiptId} send={(pay) => api.sale(register.id, cart.receiptId, { ...bodyOf(cart), ...pay })} onClose={() => { setPaying(undefined); focus(); }} onDone={(r) => { setPaying(undefined); setDone(r); reset(); printIfWanted(r); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); void reload(); setTimeout(focus); }}/>}
  </div>;
}
