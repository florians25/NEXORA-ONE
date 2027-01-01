import { Add, Certificate, CertificateCheck, Close, Edit, Information, Package, Pause, Percentage, PercentageFilled, Printer, Screen, Search as SearchIcon, ShoppingCatalog, UserFollow } from "@carbon/icons-react";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { PageProps } from "../App";
import { Keypad, stay } from "../components/Keypad";
import { printBon } from "../components/Bon";
import { DoneDialog, PayButtons, PayDialog, printPapers, RedeemedRows } from "../components/Pay";
import { CustomerDialog, DiscountDialog, LineDialog, ParkedDialog, SerialDialog } from "../components/SaleDialogs";
import { InfoDialog, OrderDialog, PickupChoice, RedeemDialog, SlipDialog, VoucherSaleDialog } from "../components/ShopDialogs";
import { api, exactProduct, type Discount, type Group, type Method, type Order, type Preview, type Product, type Receipt, type SaleBody, type Slip } from "../lib/api";
import { arrived, bodyOf, cartOf, docOf, emptyCart, fullOf, goTo, hintOf, isFilled, nameOf, offOf, priceOf, quoteOf, serialsMissing, shortOf, titleOf, type Cart, type Line, type Parked } from "../lib/cart";
import { openDisplay, showCart } from "../lib/display";
import { add as plus, cents, pressed, text } from "../lib/money";
import { recall, remember } from "../lib/store";
import { Muted, Note } from "#portal/components/base";
import { TextField } from "#portal/components/form";
import { ApiError } from "nexora/ui/service/Api";
import { confirmed, messageOf, run, showError } from "#portal/lib/feedback";
import { day, money, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";

const isOut = (p: Product) => p.available !== null && !(Number(p.available) > 0);
/** Nummern aus dem Haus, etwa Kaufzettel oder Auftrag, und Gutscheine; alles andere ist die Suche nach einem Artikel */
const isCode = (q: string) => /^([A-Z0-9-]+-)?\d{4,}$/i.test(q.replace(/\s/g, ""));
/** Coupon vom Bon (16 Ziffern ab 97) oder ein gemeinsamer Code wie SOMMER10 */
const isCoupon = (code: string) => /^(97\d{14}|[A-Za-z][A-Za-z0-9]{3,15})$/.test(code);
const couponProblem = (code: string) => t(`pos.coupon.p.${code}`);
const SLIP_STATE = { paid: "pos.slipPaid", cancelled: "pos.slipCancelled" };
const VOUCHER_STATE = { empty: "pos.voucherEmpty", expired: "pos.voucherExpired", blocked: "pos.voucherBlocked" };

/** Zeile auf dem Bon; ohne `press` nur zur Ansicht, etwa aus einem Kundenauftrag */
function Row({ count, name, note, sum, marked = false, press }: { count: string; name: string; note?: string; sum: string; marked?: boolean; press?: () => void }) {
  const cells = <><span className="pos-end">{count}</span><span>{name}{note && <small>{note}</small>}</span><span className="pos-end">{sum}</span></>;
  return <li ref={marked ? (e) => { e?.scrollIntoView({ block: "nearest" }); } : undefined}>{press ? <button type="button" aria-current={marked || undefined} onMouseDown={stay} onClick={press}>{cells}</button> : <div className="pos-line">{cells}</div>}</li>;
}
interface KeyProps { id: string; icon: ComponentType<{ size: number }>; children: ReactNode; press: () => void; disabled?: boolean; on?: boolean; title?: string }
const Key = ({ id, icon: Icon, children, press, disabled, on, title }: KeyProps) => <button type="button" id={id} title={title} disabled={disabled} aria-pressed={on} onMouseDown={stay} onClick={press}><Icon size={20}/><span>{children}</span></button>;

/**
 * Verkauf wie an einer Ladenkasse: Bon mit Ziffernblock, Warengruppen, Artikeltasten. Steuer, Rabatte und Summe rechnet immer der Server.
 * Am Verkäuferplatz (`desk`) dieselbe Maske ohne Zahlung: Auskunft geben, Kaufzettel schreiben, Ware bestellen. Dafür muss keine Kasse geöffnet sein.
 */
export function SalePage({ register, reload, desk = false }: PageProps & { desk?: boolean }) {
  const key = `${desk ? "desk" : "cart"}.${register.id}`, shiftId = register.shift?.id ?? "";
  const [parked, setParked] = useState<Parked[]>(() => recall(`parked.${register.id}`, [])), [showParked, setShowParked] = useState(false);
  const [cart, setCart] = useState<Cart>(() => recall(key, emptyCart())), [query, setQuery] = useState(""), [found, setFound] = useState<Product[]>(), [missing, setMissing] = useState(""), [saved, setSaved] = useState("");
  const [groups, setGroups] = useState<Group[]>([]), [group, setGroup] = useState(""), [entry, setEntry] = useState(""), [times, setTimes] = useState(""), [marked, setMarked] = useState<number>();
  const [total, setTotal] = useState<Preview>(), [problem, setProblem] = useState(""), [rated, setRated] = useState("");
  const [paying, setPaying] = useState<Method>(), [done, setDone] = useState<Receipt>(), [serial, setSerial] = useState<{ product: Product; at?: number }>(), [edit, setEdit] = useState<number>(), [customer, setCustomer] = useState<"choose" | "order">(), [free, setFree] = useState<Line>(), [off, setOff] = useState<number | "all">();
  const [asking, setAsking] = useState(false), [info, setInfo] = useState<string>(), [dialog, setDialog] = useState<"sell" | "redeem" | "pickup" | "slip" | "order">();
  const top = groups.find((g) => g.id === group || g.children?.some((u) => u.id === group)), subs = top?.children ?? [];
  const box = useRef<HTMLDivElement>(null), focus = () => { box.current?.querySelector("input")?.focus(); };
  const body = JSON.stringify(desk ? quoteOf(cart) : bodyOf(cart)), filled = isFilled(cart), goods = cart.lines.length > 0, doc = docOf(cart), /** Gilt die letzte Rechnung noch für diesen Stand? */ fresh = rated === body, sold = cart.sold ?? [], vouchers = cart.vouchers ?? [], waits = !desk && serialsMissing(cart.lines) >= 0;
  const begin = (receiptId: string) => { if (!desk) void api.start(register.id, receiptId).catch(() => undefined); };

  useEffect(() => {
    focus();
    api.groups().then((g) => { setGroups([...g.value, ...(g.ungrouped && g.value.length ? [{ id: "none", name: t("pos.ungrouped") }] : [])]); }, showError);
    // Was eine andere Seite zum Kassieren oder Ändern geschickt hat
    const x = arrived(desk ? "desk" : "sale");
    if (!x) return;
    if ("slipId" in x) void run(async () => { await takeSlip(x.slipId); }); else if ("cart" in x) void load(x.cart); else setDialog("sell");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur beim Öffnen der Seite
  }, []);
  useEffect(() => { remember(key, isFilled(cart) || cart.partner || cart.customer || cart.vouchers?.length || cart.coupon ? cart : null); }, [key, cart]);
  // Treffer zur Eingabe; ohne Eingabe die gewählte Warengruppe oder die meistverkauften
  useEffect(() => {
    let on = true;
    const timer = setTimeout(() => { api.products(query.trim(), query.trim() ? "" : group).then((p) => { if (on) setFound(p); }, showError); }, query ? 200 : 0);
    return () => { on = false; clearTimeout(timer); };
  }, [query, group]);
  useEffect(() => {
    // Ohne Seriennummern lehnt der Server ab; die Maske fragt schon danach
    if (!filled || waits) return;
    let on = true;
    const timer = setTimeout(() => {
      const b = JSON.parse(body) as SaleBody;
      (desk ? api.quote(b) : api.preview(register.id, b)).then((p) => { if (on) { setTotal(p); setProblem(""); setRated(body); } }, (e: unknown) => { if (on) { setTotal(undefined); setProblem(messageOf(e)); setRated(body); } });
    }, 150);
    return () => { on = false; clearTimeout(timer); };
  }, [body, filled, waits, desk, register.id]);

  // Nach den Artikeln stehen die verkauften Gutscheine auf dem Bon
  const rows = cart.lines.length + sold.length, at = marked !== undefined && marked < rows ? marked : rows - 1, current = cart.lines[at], isVoucher = at >= cart.lines.length && at < rows;
  const update = (part: Partial<Cart>) => { setCart({ ...cart, ...part }); };
  const change = (lines: Line[]) => { update({ lines }); };
  /** Am Verkäuferplatz steht noch nicht fest, welches Exemplar der Kunde bekommt */
  const tracked = (p: Product) => p.serial && !desk;
  /** Ein Auftrag oder eine Anzahlung wird allein kassiert */
  const alone = () => { if (doc) setMissing(t("pos.oneKind")); return !!doc; };
  const put = (product: Product, serials: string[] = [], at?: number, count = times || "1") => {
    if (alone()) return;
    // Die TSE erfährt den Beginn sofort; ihr Ausfall hält den Verkauf nicht auf
    if (!filled) begin(cart.receiptId);
    const known = at ?? cart.lines.findIndex((l) => l.product.id === product.id);
    const line = (l?: Line): Line => ({ product, serials: tracked(product) ? serials : [], quantity: tracked(product) ? String(serials.length) : l ? String(Number(l.quantity) + Number(count)) : count, discount: l?.discount ?? "", ...(l?.less ? { less: l.less } : {}), ...(l?.name ? { name: l.name } : {}), ...(l?.price ? { price: l.price } : {}) });
    const lines = known >= 0 ? cart.lines.map((l, i) => (i === known ? line(l) : l)) : [...cart.lines, line()];
    change(lines);
    setMarked(known >= 0 ? known : cart.lines.length); setTimes(""); setEntry("");
    setQuery(""); setMissing(""); setSaved(""); focus(); askSerials(lines);
  };
  /** Ein Kaufzettel bringt Geräte ohne Seriennummer mit: eine nach der anderen abfragen */
  const askSerials = (lines: Line[]) => { const i = desk ? -1 : serialsMissing(lines); setSerial(i >= 0 ? { product: lines[i]!.product, at: i } : undefined); };
  /** Freie Position: Text und Preis von Hand, für alles ohne angelegten Artikel */
  const startFree = () => { if (alone()) return; const price = cents(number || "0") > 0n ? number : ""; setFree({ product: { id: crypto.randomUUID(), number: "", name: "", unit: "Stück", gtin: null, serial: false, available: null, gross: "0", groupId: null }, quantity: times || "1", serials: [], discount: "", price, tax: "standard" }); };
  const addFree = (l: Line) => {
    if (!filled) begin(cart.receiptId);
    change([...cart.lines, l]); setMarked(cart.lines.length); setTimes(""); setEntry(""); setFree(undefined); focus();
  };
  const sell = (amounts: string[]) => {
    if (!filled) begin(cart.receiptId);
    update({ sold: [...sold, ...amounts] }); setMarked(undefined); setEntry(""); setTimes(""); setDialog(undefined); focus();
  };
  const add = (p: Product, count?: string) => {
    if (tracked(p)) { if (alone()) return; const at = cart.lines.findIndex((l) => l.product.id === p.id); setSerial(at >= 0 ? { product: p, at } : { product: p }); } else put(p, [], undefined, count);
  };
  /** Angetippt oder gescannt: an der Kasse gleich auf den Bon, am Verkäuferplatz und bei „Artikelauskunft“ erst ansehen */
  const pick = (p: Product) => { if (desk || asking) { setInfo(p.id); setAsking(false); setQuery(""); setMissing(""); } else add(p); };

  /** Gutschein anrechnen. Ohne Ware auf dem Bon wird er geprüft und vorgemerkt. Liefert den Text, wenn es nicht geht. */
  const redeem = async (input: string): Promise<string> => {
    const code = input.replace(/[\s-]/g, "");
    if (isCoupon(code)) return redeemCoupon(code);
    if (vouchers.includes(code)) return t("pos.voucherTwice");
    const next = { ...cart, vouchers: [...vouchers, code] };
    try {
      if (filled) { const b = bodyOf(next); setTotal(await api.preview(register.id, b)); setProblem(""); setRated(JSON.stringify(b)); } else {
        const v = await api.findVoucher(code);
        if (v.status !== "active") return t(VOUCHER_STATE[v.status]);
        if (v.training !== (register.mode === "training")) return t(v.training ? "pos.voucherTraining" : "pos.voucherLive");
      }
      setCart(next);
      return "";
    } catch (e) { return messageOf(e); }
  };
  /** Ein Coupon senkt den Preis der Ware. Zählt er noch nicht, bleibt er vorgemerkt, außer es wird schon bezahlt. */
  const redeemCoupon = async (code: string): Promise<string> => {
    if (doc) return t("pos.coupon.onlyGoods");
    const next = { ...cart, coupon: code };
    try {
      if (goods) {
        const b = bodyOf(next), p = await api.preview(register.id, b);
        if (paying && p.coupon?.problem) return couponProblem(p.coupon.problem);
        setTotal(p); setProblem(""); setRated(JSON.stringify(b));
      } else { const c = await api.findCoupon(code); if (c.problem) return couponProblem(c.problem); }
      setCart(next);
      return "";
    } catch (e) { return messageOf(e); }
  };
  const dropCoupon = () => { const { coupon: _, ...rest } = cart; setCart(rest); };
  const dropVoucher = (code: string) => { update({ vouchers: vouchers.filter((v) => v !== code) }); };

  /** Setzt einen anderen Vorgang ein; was gerade auf dem Bon steht, wird vorher geparkt */
  const load = async (next: Cart) => {
    if (filled) {
      if (!(await confirmed(t(desk ? "pos.replaceAsk" : "pos.parkAsk"), t(desk ? "pos.replace" : "pos.parkAndGo"), desk))) return;
      if (!desk) store([...parked, snapshot()]);
    }
    clean(next); begin(next.receiptId); askSerials(next.lines);
  };
  const takeSlip = async (id: string) => {
    const s = await api.slip(id);
    if (s.status !== "open") { setMissing(t(SLIP_STATE[s.status], [s.number, s.receipt ?? ""])); return; }
    await load(await cartOf(s));
  };
  /** Kein Artikel: Der Strichcode sagt selbst, was er ist. Liefert false, wenn ihn niemand kennt. */
  const scan = async (q: string): Promise<boolean> => {
    let hit;
    try { hit = await api.scan(q); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; if (e.code === "NOT_FOUND") return false; setMissing(e.message); return true; }
    setQuery(""); setEntry(""); setMissing("");
    if (hit.type === "slip") await takeSlip(hit.id);
    else if (hit.type === "pickup") goTo({ to: "pickups", id: hit.id });
    else if (hit.type === "order") goTo({ to: "orders", id: hit.id });
    else if (hit.type === "receipt") goTo({ to: "receipts", id: hit.id });
    else if (hit.type === "product") setInfo(hit.id);
    else if (hit.type === "coupon" && desk) { const c = await api.findCoupon(q); setMissing(c.problem ? `${c.title}: ${couponProblem(c.problem)}` : t("pos.coupon.is", [c.value, [c.title, ...c.terms].join(", "), day(c.validTo)])); }
    else if (desk) goTo({ to: "vouchers", id: hit.id });
    else { const problem = await redeem(q); if (problem) setMissing(problem); }
    return true;
  };
  /** Eingabetaste und Strichcode-Scanner: Der Artikel kommt sofort auf den Bon, wenn er eindeutig ist. */
  const enter = async (q = query.trim()) => {
    if (!q) return;
    // Strichcode eines Bons: Kürzel der Kasse und Belegnummer
    const own = q.toUpperCase().startsWith(`${register.code}-`) && /^\d+$/.test(q.slice(register.code.length + 1));
    try {
      if (own && await scan(q)) return;
      const hits = own ? [] : await api.products(q), exact = exactProduct(hits, q);
      if (!exact && isCode(q) && await scan(q)) return;
      if (!hits.length && isCoupon(q) && await scan(q)) return;
      // Strichcode einer Rechnung: gleich zum Bezahlen
      if (!hits.length && /^\d{7}$/.test(q) && (await api.invoices(q)).some((i) => i.number === q)) { setQuery(""); setEntry(""); remember("findInvoice", q); window.location.hash = "#/invoice"; return; }
      const only = exact ?? (hits.length === 1 ? hits[0] : undefined);
      setFound(hits); setEntry(""); setMissing(hits.length ? "" : own ? t("pos.receiptUnknown", [q]) : t("pos.notFound", [q]));
      if (only) pick(only); else box.current?.querySelector("input")?.select();
    } catch (e) { showError(e); }
  };
  const clear = async () => {
    if (!(await confirmed(t("pos.clearAsk"), t("pos.clear"), true))) return;
    if (!desk) void api.abort(register.id, cart.receiptId).catch(() => undefined);
    reset();
  };
  const clean = (next: Cart) => { setCart(next); setTotal(undefined); setProblem(""); setEntry(""); setTimes(""); setMarked(undefined); setMissing(""); setSaved(""); focus(); };
  const reset = () => { clean(emptyCart()); };
  /** Zurückstellen: Der Vorgang bleibt bei der TSE begonnen und liegt auf diesem Gerät, bis ihn jemand fortsetzt */
  const store = (list: Parked[]) => { setParked(list); remember(`parked.${register.id}`, list.length ? list : null); };
  const snapshot = (): Parked => ({ cart, gross: total?.due ?? "", at: new Date().toISOString(), shiftId });
  const park = () => { store([...parked, snapshot()]); reset(); };
  const resume = (p: Parked) => {
    // Der Abschluss hat begonnene Vorgänge abgebrochen: An einem neuen Kassentag beginnt er mit neuer Kennung
    const next = p.shiftId === shiftId ? p.cart : { ...p.cart, receiptId: crypto.randomUUID() }, rest = parked.filter((x) => x !== p);
    if (next !== p.cart) begin(next.receiptId);
    store(filled ? [...rest, snapshot()] : rest);
    clean(next); setShowParked(false);
  };
  const drop = async (p: Parked) => {
    if (!(await confirmed(t("pos.parkDropAsk"), t("pos.clear"), true))) return;
    void api.abort(register.id, p.cart.receiptId).catch(() => undefined);
    store(parked.filter((x) => x !== p));
  };
  /** Aus der Kasse oder vom Verkäuferplatz auf einen Zettel; bezahlt wird später */
  const slipDone = (s: Slip) => { setDialog(undefined); if (!desk) void api.abort(register.id, cart.receiptId).catch(() => undefined); reset(); setSaved(t("pos.slipSaved", [s.number])); void printBon(() => api.slipBon(s.id)); };
  const orderDone = async (o: Order) => {
    setDialog(undefined);
    // Der Auftrag ersetzt den Zettel, sonst ließe sich beides kassieren
    if (cart.slip) await api.cancelSlip(cart.slip).catch(showError);
    if (!desk) void api.abort(register.id, cart.receiptId).catch(() => undefined);
    reset(); remember(key, null);
    await printBon(() => api.orderBon(o.id));
    goTo({ to: "orders", id: o.id });
  };
  /** Rabatt auf eine Position oder den ganzen Bon; was er ausmacht, rechnet der Server */
  const reduce = (at: number | "all", d: Discount) => {
    setEntry(""); setOff(undefined); focus();
    if (at === "all") update({ discount: d }); else change(cart.lines.map((l, i) => { if (i !== at) return l; const { less: _, ...rest } = l; return { ...rest, discount: d.percent ?? "", ...(d.gross ? { less: d.gross } : {}) }; }));
  };
  /** Steht schon eine Zahl im Ziffernblock, gilt sie sofort als Prozent */
  const askOff = (at: number | "all") => { if (entry) reduce(at, Number(number) ? { percent: number } : {}); else setOff(at); };
  const again = async () => { try { const r = (await api.receipts(register.id, "")).value.find((x) => x.status === "finished" && ["sale", "return", "void", "invoice_payment"].includes(x.kind)); if (r) await printBon(() => api.receiptBon(r.id, true)); } catch (e) { showError(e); } };
  const alter = (part: Partial<Line>) => { change(cart.lines.map((l, i) => (i === at ? { ...l, ...part } : l))); setEntry(""); };
  const remove = () => { if (rows === 1) void clear(); else { if (isVoucher) update({ sold: sold.filter((_, i) => i !== at - cart.lines.length) }); else change(cart.lines.filter((_, i) => i !== at)); setMarked(undefined); } };
  const number = entry.replace(",", ".").replace(/\.$/, ""), loose = !!current && !tracked(current.product);
  const search = (v: string) => {
    // „3*“ im Suchfeld wirkt wie die Taste ×
    const many = /^(\d{1,4})\*$/.exec(v)?.[1];
    if (many && Number(many) > 0) { setTimes(many); setQuery(""); } else setQuery(v);
  };
  const short = shortOf(cart.lines), noSerial = desk ? -1 : serialsMissing(cart.lines), known = total && fresh ? total : undefined;
  const ready = filled && !!known && !problem && (desk ? goods : noSerial < 0 && !(known.needsCustomer && !cart.partner && !cart.customer)), isFree = !desk && !!known && filled && cents(known.due) === 0n;
  const isOpen = !!paying || !!done || !!serial || edit !== undefined || !!customer || showParked || !!free || off !== undefined || !!info || !!dialog;
  const order = () => { if (nameOf(cart)) setDialog("order"); else setCustomer("order"); };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (isOpen || document.querySelector(".cds--modal.is-visible")) return;
      if ((e.key === "F8" || e.key === "F9") && ready) { e.preventDefault(); if (desk) { if (e.key === "F8") setDialog("slip"); else order(); } else if (e.key === "F8" || !isFree) setPaying(e.key === "F8" ? "cash" : "card"); } else if (e.key === "F2") { e.preventDefault(); focus(); } else if (e.key === "F3" && !desk) { e.preventDefault(); setAsking(!asking); focus(); }
      // Wer nach einem Klick einfach weitertippt oder scannt, landet in der Suche
      else if (document.activeElement === document.body && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) focus();
    };
    window.addEventListener("keydown", press);
    return () => { window.removeEventListener("keydown", press); };
  });

  useEffect(() => {
    if (desk) return;
    const p = total && fresh ? total : undefined;
    showCart({
      lines: [...(docOf(cart) ? p?.lines.map((l) => ({ name: l.name, quantity: l.quantity, gross: plus(l.gross, l.discount), discount: l.discount })) ?? [] : cart.lines.map((l, i) => ({ name: titleOf(l), quantity: l.quantity, gross: p ? fullOf(p, i) : priceOf(l), discount: p ? offOf(p, i) : "0.00" }))), ...(cart.sold ?? []).map((v) => ({ name: t("pos.voucher"), quantity: "1", gross: v, discount: "0.00" }))],
      vouchers: p?.redeemed.map((v) => ({ hint: hintOf(v.code), amount: v.amount })) ?? [], total: p ? plus(p.gross, p.voucherSales) : null, due: p?.due ?? null, discount: p?.discount ?? "0.00",
    });
  }, [cart, total, fresh, desk]);

  const wait = problem ? "–" : "…", hasDue = vouchers.length > 0;
  const noteOf = (l: Line, i: number) => [Number(l.quantity) !== 1 && t("pos.each", [money(priceOf(l))]), l.discount && t("pos.off", [l.discount.replace(".", ",")]), known && cents(offOf(known, i)) > 0n && `−${money(offOf(known, i))}`, l.serials.join(", "), !desk && l.product.serial && l.serials.length !== Number(l.quantity) && t("pos.serialOpen"), desk && shortOf([l]) && (isOut(l.product) ? t("pos.out") : t("pos.onlyLeft", [quantity(l.product.available, l.product.unit)]))].filter(Boolean).join(" · ");
  const facts = [cart.slip && t("pos.slipBy", [cart.slip.number, cart.slip.seller]), cart.slip?.customerName && !cart.partner && cart.slip.customerName, doc && t(cart.deposit ? "pos.depositFor" : "pos.orderOf", [doc.number]), cart.pickup && t("pos.pickupMake")].filter((x): x is string => !!x);
  return <div className="pos-sale">
    <section className="pos-cart" aria-label={t(desk ? "pos.slip" : "pos.bon")}>
      <div className="pos-cart-head"><h1>{t(desk ? "pos.slip" : "pos.bon")}</h1>{!desk && parked.length > 0 && <button type="button" id="parkedList" onClick={() => { setShowParked(true); }}><Pause size={20}/>{t("pos.parked", [parked.length])}</button>}<button type="button" id="customer" disabled={!!doc} onClick={() => { setCustomer("choose"); }}><UserFollow size={20}/>{nameOf(cart) || t(desk ? "pos.customerChoose" : "pos.walkIn")}</button></div>
      {facts.length > 0 && <ul className="pos-facts">{facts.map((x) => <li key={x}>{x}</li>)}</ul>}
      <ul className="pos-lines pos-scroll">
        {doc ? (known?.lines ?? []).map((l, i) => <Row key={i} count={quantity(l.quantity)} name={l.name} sum={money(l.gross)}/>) : cart.lines.map((l, i) => <Row key={l.product.id + String(i)} count={quantity(l.quantity)} name={titleOf(l)} note={noteOf(l, i)} sum={known ? money(fullOf(known, i)) : wait} marked={i === at} press={() => { setMarked(i); }}/>)}
        {sold.map((v, i) => <Row key={`v${i}`} count="1" name={t("pos.voucher")} sum={money(v)} marked={cart.lines.length + i === at} press={() => { setMarked(cart.lines.length + i); }}/>)}
        {!filled && <li className="nx-muted pos-empty">{t(desk ? "pos.emptySlip" : "pos.emptyCart")}</li>}
      </ul>
      <div className="pos-foot">
        {noSerial >= 0 ? <Note tone="warning">{t("pos.serialMissing", [titleOf(cart.lines[noSerial]!)])}</Note> : problem && filled && <Note tone="error">{short && !desk ? t(isOut(short.product) ? "pos.shortOut" : "pos.short", [short.product.name, quantity(short.product.available, short.product.unit)]) : problem}</Note>}
        {!desk && known?.needsCustomer && !cart.partner && !cart.customer && <Note tone="warning">{t("pos.needsCustomer")}</Note>}
        {cart.slip && known && !desk && cents(known.gross) !== cents(cart.slip.gross) && <Note tone="warning">{t("pos.slipDiffers", [money(cart.slip.gross), money(known.gross)])}</Note>}
        <div className="pos-entry" aria-live="polite">{times || entry ? <><span>{times ? t("pos.times", [times]) : t("pos.typed")}</span><strong>{entry}</strong></> : current ? <><button type="button" id="editLine" aria-label={t("pos.editLine", [titleOf(current)])} onClick={() => { setEdit(at); }}><span>{titleOf(current)}</span><Edit size={16}/></button></> : null}</div>
        {goods && total && cents(total.discount) > 0n && <p className="pos-off"><button type="button" id="editOff" aria-label={t("pos.discountEdit")} onClick={() => { setOff("all"); }}><span>{t("pos.discountTotal")}{cart.discount?.percent ? ` (${t("pos.offAll", [cart.discount.percent.replace(".", ",")])})` : ""}</span><Edit size={16}/></button><strong>{fresh ? `−${money(total.discount)}` : "…"}</strong></p>}
        {cart.coupon && <p className="pos-off pos-redeemed"><span>{known?.coupon ? t("pos.coupon.of", [known.coupon.title]) : t("pos.coupon.one")}{known?.coupon?.problem ? <small>{couponProblem(known.coupon.problem)}</small> : !goods && <small>{t("pos.coupon.ready")}</small>}</span>{goods && !known?.coupon?.problem && <strong>{known?.coupon ? `−${money(known.coupon.amount)}` : wait}</strong>}<button type="button" id="couponDrop" aria-label={t("pos.coupon.drop")} title={t("pos.coupon.drop")} onClick={dropCoupon}><Close size={20}/></button></p>}
        {hasDue && filled && <p className="pos-off"><span>{t("pos.sum")}</span><strong>{known ? money(plus(known.gross, known.voucherSales)) : wait}</strong></p>}
        {hasDue && (known && filled ? <RedeemedRows redeemed={known.redeemed} onDrop={dropVoucher}/> : vouchers.map((v) => <p key={v} className="pos-off pos-redeemed"><span>{t("pos.voucherOf", [hintOf(v)])}<small>{t("pos.voucherReady")}</small></span><button type="button" aria-label={t("pos.voucherDrop", [hintOf(v)])} onClick={() => { dropVoucher(v); }}><Close size={20}/></button></p>))}
        <p className="pos-total" aria-live="polite"><span>{t(hasDue ? "pos.due" : "pos.sum")}<Muted>{filled && total?.tax ? t("pos.taxIn", [money(total.tax)]) : ""}</Muted></span><strong>{filled ? (known ? money(known.due) : wait) : money("0.00")}</strong></p>
      </div>
      <Keypad onDigit={(key) => { setEntry((v) => pressed(v, key)); }} top={[
        { id: "keyClear", label: "C", name: t("pos.key.clear"), press: () => { setEntry(""); setTimes(""); } },
        { id: "keyTimes", label: "×", name: t("pos.key.times"), disabled: !(Number(number) > 0) || !!times, press: () => { setTimes(number); setEntry(""); } },
        { id: "keyRemove", label: t("pos.key.remove"), name: t("pos.remove", [current ? titleOf(current) : t("pos.voucher")]), disabled: rows === 0, press: remove },
        { id: "keyNumber", label: t("pos.key.number"), name: t("pos.key.numberName"), disabled: !/^\d+$/.test(entry), press: () => void enter(entry) },
      ]} side={[
        { id: "keySearch", label: "", icon: <SearchIcon size={20}/>, name: t("pos.key.search"), press: focus },
        { id: "keyDiscount", label: "%", name: t("pos.key.discount"), disabled: !current || Number(number) > 100, press: () => { askOff(at); } },
        { id: "keyMore", label: "+1", name: t("pos.more", [current ? titleOf(current) : ""]), disabled: !loose, press: () => { alter({ quantity: String(Number(current!.quantity) + 1) }); } },
        { id: "keyLess", label: "−1", name: t("pos.less", [current ? titleOf(current) : ""]), disabled: !loose || Number(current!.quantity) <= 1, press: () => { alter({ quantity: String(Number(current!.quantity) - 1) }); } },
      ]}/>
    </section>
    <nav className="pos-groups" aria-label={t("pos.groups")}>{[{ id: "", name: t("pos.often") }, ...groups].map((g) => <button key={g.id} type="button" aria-pressed={!query.trim() && (group === g.id || !!g.children?.some((u) => u.id === group))} onMouseDown={stay} onClick={() => { setQuery(""); setMissing(""); setGroup(g.id); }}>{g.name}</button>)}</nav>
    <section className="pos-goods" aria-label={t("pos.goods")}>
      <div ref={box} className="pos-search"><SearchIcon size={20}/><TextField id="find" label={t("pos.find")} placeholder={t("pos.findHint")} autoComplete="off" value={query} onValue={search} onEnter={() => void enter()}/></div>
      {missing && <Note tone="warning">{missing}</Note>}
      {saved && !missing && <Note tone="success">{saved}</Note>}
      {(asking || desk) && !missing && !saved && <Note tone="info">{t(desk ? "pos.deskHint" : "pos.infoHint")}</Note>}
      <h2>{query.trim() ? t("pos.hits") : (top?.id === group ? top?.name : subs.find((u) => u.id === group)?.name) ?? t("pos.often")}</h2>
      {!query.trim() && subs.length > 1 && <nav className="pos-subs" aria-label={t("pos.subgroups")}>{[{ id: top!.id, name: t("pos.allGoods") }, ...subs].map((g) => <button key={g.id} type="button" aria-pressed={group === g.id} onMouseDown={stay} onClick={() => { setGroup(g.id); }}>{g.name}</button>)}</nav>}
      <ul className="pos-tiles pos-scroll" aria-busy={!found}>{found?.map((p) => <li key={p.id}><button type="button" onMouseDown={stay} onClick={() => { pick(p); }}><strong>{p.name}</strong><span><small>{isOut(p) ? t("pos.out") : desk && p.available !== null ? t("pos.left", [quantity(p.available, p.unit)]) : p.plu ? t("pos.pluOf", [p.plu]) : p.number}</small>{p.until && <small className="pos-offer">{t("pos.offerUntil", [day(p.until)])}</small>}<span className="pos-tile-price">{p.regular && <s>{money(p.regular)}</s>}{money(p.gross)}</span></span></button></li>)}
        {found?.length === 0 && <li className="nx-muted pos-empty">{t("pos.noHits")}</li>}</ul>
      <div className={`pos-functions${desk ? " pos-functions-desk" : ""}`} role="group" aria-label={t("pos.functions")}>
        {!desk && <Key id="infoKey" icon={Information} on={asking} press={() => { setAsking(!asking); focus(); }}>{t("pos.info")}</Key>}
        <Key id="freeLine" icon={Add} disabled={!!doc} press={startFree}>{t("pos.free")}</Key>
        {!desk && <><Key id="voucherSell" icon={Certificate} press={() => { setDialog("sell"); }}>{t("pos.voucherSell")}</Key>
          <Key id="voucherRedeem" icon={CertificateCheck} press={() => { setDialog("redeem"); }}>{t("pos.voucherRedeem")}</Key></>}
        <Key id="pickupKey" icon={Package} on={!!cart.pickup} disabled={!goods && !cart.order} press={() => { setDialog("pickup"); }}>{t("pos.pickupMake")}</Key>
        {!desk && <Key id="toSlip" icon={ShoppingCatalog} disabled={!goods || !!sold.length || hasDue || !known} press={() => { setDialog("slip"); }}>{t("pos.toSlip")}</Key>}
        <Key id="discountLine" icon={Percentage} disabled={!current || Number(number) > 100} press={() => { askOff(at); }}>{t("pos.discountLine")}</Key>
        <Key id="discountAll" icon={PercentageFilled} disabled={!goods || Number(number) > 100} title={t("pos.discountAllHint")} press={() => { askOff("all"); }}>{t("pos.discountAll")}</Key>
        {!desk && <><Key id="park" icon={Pause} disabled={!filled && !parked.length} press={() => { if (filled) park(); else setShowParked(true); }}>{filled ? t("pos.park") : t("pos.parked", [parked.length])}</Key>
          <Key id="lastBon" icon={Printer} press={() => void again()}>{t("pos.lastBon")}</Key>
          <Key id="display" icon={Screen} press={openDisplay}>{t("pos.display")}</Key></>}
        <Key id="clearSale" icon={Close} disabled={!filled && !hasDue && !cart.coupon} press={() => void clear()}>{t("pos.clear")}</Key>
      </div>
      {desk ? <div className="pos-pay pos-pay-desk">
        <button type="button" id="makeOrder" disabled={!ready} onMouseDown={stay} onClick={order}><Package size={24}/><strong>{t("pos.orderMake")}</strong><kbd>F9</kbd></button>
        <button type="button" id="makeSlip" disabled={!ready} onMouseDown={stay} onClick={() => { setDialog("slip"); }}><Printer size={24}/><strong>{t("pos.slipPrint")}</strong><kbd>F8</kbd></button>
      </div> : <PayButtons disabled={!ready} free={isFree} onPay={setPaying}/>}
    </section>
    {showParked && <ParkedDialog parked={parked} onTake={resume} onDrop={(p) => void drop(p)} onClose={() => { setShowParked(false); focus(); }}/>}
    {serial && <SerialDialog key={`${serial.product.id}${serial.at ?? ""}`} product={serial.product} chosen={serial.at === undefined ? [] : cart.lines[serial.at]!.serials} need={serial.at !== undefined && serial.at === noSerial ? Number(cart.lines[serial.at]!.quantity) : undefined} onClose={() => { setSerial(undefined); focus(); }} onTake={(numbers) => { put(serial.product, numbers, serial.at); }}/>}
    {edit !== undefined && cart.lines[edit] && <LineDialog line={cart.lines[edit]} fixed={tracked(cart.lines[edit].product)} onClose={() => { setEdit(undefined); focus(); }} onSerials={() => { setSerial({ product: cart.lines[edit]!.product, at: edit }); setEdit(undefined); }} onSave={(line) => { change(cart.lines.map((l, i) => (i === edit ? line : l))); setEdit(undefined); focus(); }}/>}
    {free && <LineDialog line={free} onClose={() => { setFree(undefined); focus(); }} onSave={addFree}/>}
    {off !== undefined && (off === "all" || cart.lines[off]) && <DiscountDialog {...(off === "all" ? { value: cart.discount ?? {} } : { name: titleOf(cart.lines[off]!), value: cart.lines[off]!.less ? { gross: cart.lines[off]!.less } : cart.lines[off]!.discount ? { percent: cart.lines[off]!.discount } : {} })} max={known ? (off === "all" ? text(cents(known.gross) + cents(known.discount)) : fullOf(known, off)) : undefined} onSave={(d) => { reduce(off, d); }} onClose={() => { setOff(undefined); focus(); }}/>}
    {customer && <CustomerDialog hasOne={!!nameOf(cart)} onClose={() => { setCustomer(undefined); focus(); }} onTake={(partner, own) => { setCart({ ...cart, partner, customer: own }); setCustomer(undefined); if (customer === "order") setDialog("order"); else focus(); }}/>}
    {info && <InfoDialog id={info} count={times || "1"} action={t(desk ? "pos.toSlipList" : "pos.toBon")} onTake={(p, count) => { setInfo(undefined); add(p, count); }} onClose={() => { setInfo(undefined); focus(); }}/>}
    {dialog === "sell" && <VoucherSaleDialog typedIn={entry} onTake={sell} onClose={() => { setDialog(undefined); focus(); }}/>}
    {dialog === "redeem" && <RedeemDialog redeem={redeem} onClose={() => { setDialog(undefined); focus(); }}/>}
    {dialog === "pickup" && <PickupChoice cart={cart} onTake={(pickup, pickupNote) => { update({ pickup, pickupNote }); setDialog(undefined); focus(); }} onClose={() => { setDialog(undefined); focus(); }}/>}
    {dialog === "slip" && <SlipDialog cart={cart} onDone={slipDone} onClose={() => { setDialog(undefined); focus(); }}/>}
    {dialog === "order" && <OrderDialog cart={cart} onCustomer={() => { setDialog(undefined); setCustomer("order"); }} onDone={(o) => void orderDone(o)} onClose={() => { setDialog(undefined); focus(); }}/>}
    {paying && total && <PayDialog method={paying} typedIn={entry} bill={{ total: plus(total.gross, total.voucherSales), goods: cents(total.gross) > 0n, redeemed: total.redeemed, due: total.due }} waiting={!fresh} receiptId={cart.receiptId} redeem={redeem} onDrop={dropVoucher} send={(pay) => { const { coupon, ...rest } = bodyOf(cart); return api.sale(register.id, cart.receiptId, { ...rest, ...(coupon && !total.coupon?.problem ? { coupon } : {}), ...pay }); }} onClose={() => { setPaying(undefined); focus(); }} onDone={(r) => { setPaying(undefined); setDone(r); reset(); printPapers(r); }}/>}
    {done && <DoneDialog receipt={done} onClose={() => { setDone(undefined); void reload(); setTimeout(focus); }}/>}
  </div>;
}
/** Verkäuferplatz: Auskunft, Kaufzettel, Bestellung */
export const DeskPage = (p: PageProps) => <SalePage {...p} desk/>;
