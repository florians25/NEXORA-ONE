import { Button, Header, HeaderGlobalAction, HeaderGlobalBar } from "@carbon/react";
import { Bullhorn, Calendar, CutOut, CertificateCheck, ChartBar, Document, InventoryManagement, Locked, Logout, Package, Receipt, Settings, ShoppingCart, Store, Tag, Task } from "@carbon/icons-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Card, Note } from "#portal/components/base";
import { ErrorBoundary } from "#portal/components/ErrorBoundary";
import { Choose } from "#portal/components/form";
import { MaintenanceStrip } from "#portal/components/Maintenance";
import { run, showError } from "#portal/lib/feedback";
import { dayTime } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { may, session } from "#portal/lib/session";
import { api, type Register } from "./lib/api";
import { LockPage, PinDialog, signOut, useLock } from "./components/Lock";
import { recall, remember } from "./lib/store";
import { DayPage } from "./pages/Day";
import { InvoicePage } from "./pages/Invoice";
import { OrdersPage } from "./pages/Orders";
import { PickupsPage } from "./pages/Pickups";
import { PricesPage } from "./pages/Prices";
import { PromotionsPage } from "./pages/Promotions";
import { ReceiptsPage } from "./pages/Receipts";
import { ReportPage } from "./pages/Report";
import { DeskPage, SalePage } from "./pages/Sale";
import { SetupPage } from "./pages/Setup";
import { CouponsPage } from "./pages/Coupons";
import { SlipsPage } from "./pages/Slips";
import { VouchersPage } from "./pages/Vouchers";

export const NoAccess = () => <main className="nx-entry"><div className="nx-entry-box nx-stack"><h1>{t("por.appTitle")}</h1><p>{t("pos.noAccess")}</p><Button onClick={() => void signOut()}>{t("signOut")}</Button></div></main>;

export interface PageProps { register: Register; reload: () => Promise<void> }
const PAGES = [["sale", SalePage], ["desk", DeskPage], ["slips", SlipsPage], ["orders", OrdersPage], ["pickups", PickupsPage], ["vouchers", VouchersPage], ["prices", PricesPage], ["promotions", PromotionsPage], ["coupons", CouponsPage], ["invoice", InvoicePage], ["receipts", ReceiptsPage], ["report", ReportPage], ["day", DayPage]] as const;
const ICONS: Record<string, typeof Receipt> = { sale: ShoppingCart, desk: Store, slips: Task, orders: InventoryManagement, pickups: Package, vouchers: CertificateCheck, prices: Tag, promotions: Bullhorn, coupons: CutOut, invoice: Document, receipts: Receipt, report: ChartBar, day: Calendar, setup: Settings };
const place = () => window.location.hash.replace(/^#\//, "") || "sale";

/** Rahmen: schmale Kopfzeile, die ganze Fläche für die Arbeit und unten die Leiste mit den Funktionen */
export function App() {
  const [registers, setRegisters] = useState<Register[]>(), [chosen, setChosen] = useState(() => recall("register", "")), [page, setPage] = useState(place), lock = useLock();
  const load = useCallback(async () => { try { setRegisters(await api.registers()); } catch (e) { showError(e); } }, []);
  useEffect(() => {
    const go = () => { setPage(place()); }, back = () => { if (!document.hidden) void load(); };
    // Erstes Laden; danach, wenn die Kasse wieder in den Vordergrund kommt: Eine andere Person kann sie geschlossen haben
    void api.registers().then(setRegisters, showError);
    window.addEventListener("hashchange", go);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("hashchange", go); document.removeEventListener("visibilitychange", back); };
  }, [load]);
  const active = registers?.filter((r) => r.active) ?? [], register = active.find((r) => r.id === chosen) ?? (active.length === 1 ? active[0] : undefined);
  const choose = (id: string) => { setChosen(id); remember("register", id); };
  useEffect(() => { document.title = `${t(`pos.page.${page}`)} – ${register?.name ?? t("por.appTitle")}`; }, [page, register?.name]);
  const setup = page === "setup" && may("cash.manage"), Current = PAGES.find(([key]) => key === page)?.[1] ?? SalePage;
  let content: ReactNode = null;
  if (registers) {
    if (setup) content = <SetupPage registers={registers} chosen={register?.id} reload={load} onUse={choose}/>;
    else if (!active.length) content = <div className="nx-page nx-narrow"><Card title={t("pos.none")}><p>{t(may("cash.manage") ? "pos.noneManage" : "pos.noneSell")}</p>{may("cash.manage") && <Button href="#/setup">{t("pos.page.setup")}</Button>}</Card></div>;
    else if (!register) content = <div className="nx-page nx-narrow"><Card title={t("pos.which")}><p>{t("pos.whichHint")}</p><Choose label={t("pos.register")} choose={t("pos.pick")} options={active.map((r) => ({ id: r.id, name: `${r.code} ${r.name}` }))} value="" onValue={choose}/></Card></div>;
    else if (!register.shift && ["sale", "invoice"].includes(PAGES.find(([key]) => key === page)?.[0] ?? "sale")) content = <Closed register={register} reload={load}/>;
    else content = <Current key={register.id} register={register} reload={load}/>;
  }
  if (lock.locked) return <LockPage onOpen={() => { lock.open(); void load(); }}/>;
  return <>
    <Header aria-label={`${session().tenant.name} ${t("por.appTitle")}`} className="cds--g100 pos-header">
      <a href="#/sale" className="cds--header__name nx-brand"><img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="28" height="28"/><span className="nx-brand-text"><strong>{session().tenant.name}</strong><span>{register ? `${register.code} ${register.name}` : t("por.appTitle")}</span></span></a>
      <HeaderGlobalBar><button type="button" id="ownPin" className="pos-person" title={t("pos.pinTitle")} onClick={() => { lock.setSetup(true); }}>{session().displayName}</button><Clock/><HeaderGlobalAction id="lock" aria-label={t("pos.lock")} onClick={() => void lock.lock()}><Locked size={20}/></HeaderGlobalAction><HeaderGlobalAction aria-label={t("signOut")} tooltipAlignment="end" onClick={() => void signOut()}><Logout size={20}/></HeaderGlobalAction></HeaderGlobalBar>
    </Header>
    <main className="cds--content pos-main">
      <MaintenanceStrip/>
      {register?.mode === "training" && !setup && <div className="pos-training"><strong>{t("pos.training")}</strong> {t("pos.trainingHint")}</div>}
      <ErrorBoundary key={page}>{content}</ErrorBoundary>
    </main>
    <div className="pos-bar">
      <nav aria-label={t("pos.nav")}>{[...PAGES.map(([key]) => key as string), ...(may("cash.manage") ? ["setup"] : [])].map((key) => { const Icon = ICONS[key]!; return <a key={key} href={`#/${key}`} aria-current={page === key ? "page" : undefined}><Icon size={20}/>{t(`pos.page.${key}`)}</a>; })}</nav>
    </div>
    {lock.setup && <PinDialog onClose={() => { lock.setSetup(false); }}/>}
  </>;
}

function Clock() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => { const timer = setInterval(() => { setNow(new Date().toISOString()); }, 10_000); return () => { clearInterval(timer); }; }, []);
  return <span className="pos-person">{dayTime(now)}</span>;
}
function Closed({ register: r, reload }: PageProps) {
  const [busy, setBusy] = useState(false);
  const open = async () => { setBusy(true); if (await run(() => api.open(r.id))) await reload(); setBusy(false); };
  return <div className="nx-page nx-narrow"><Card title={t("pos.closedTitle", [r.name])}><p>{t("pos.closedHint")}</p>
    {r.mode === "live" && !r.reportedOn && <Note tone="warning">{t("pos.reportMissing")}</Note>}
    <Button size="xl" disabled={busy} onClick={() => void open()}>{t("pos.openRegister")}</Button></Card></div>;
}
export const since = (r: Register) => (r.shift ? t("pos.since", [r.shift.number, dayTime(r.shift.openedAt), r.shift.openedBy]) : "");
