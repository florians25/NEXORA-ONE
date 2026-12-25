import { Button, ProgressBar } from "@carbon/react";
import { Identification } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Back, Card, Empty, Facts, Head, List, Meta, Muted, Page, Prose, Status } from "../components/base";
import { amount, calculation, contractStatus, day, hours, interval, money, month, period, quantity, signed, type Tone } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { askFor } from "../lib/routes";
import { may } from "../lib/session";
import { usePage, type PageProps } from "../lib/usePage";

const K = "/api/v1/portal/contracts", MONTHS = 12;
interface Row { id: string; number: string; title: string; kind: string; status: string; startDate: string; endDate: string | null; renewsOn: string | null; accounts: { name: string; free: string; unit: string }[] }

export function ContractsPage() {
  const page = usePage(async () => (await request<{ value: Row[] }>("GET", K)).value);
  const term = (k: Row) => (k.endDate ? t(k.status === "ended" ? "por.endedOn" : "por.runsUntil", [day(k.endDate)]) : k.renewsOn ? t("por.renewsOn", [day(k.renewsOn)]) : t("por.since", [day(k.startDate)]));
  return <Page page={page}>{(value) => <>
    <Head title={t("por.title.contracts")}/>
    {!value.length ? <Empty icon={Identification} title={t("por.noContracts")} text={t("por.noContractsText")}/>
      : <Card><List label={t("por.title.contracts")} items={value} to={(k) => `#/contracts/${k.id}`}>{(k) => <><strong>{k.title}</strong>
        <Meta><Status {...contractStatus(k.status)}/><Muted>{lookup("por.contractKind.", k.kind)}</Muted><Muted>{k.number}</Muted><Muted>{term(k)}</Muted></Meta>
        <Meta>{k.accounts.map((a, i) => <span key={i}><Muted>{a.name}</Muted> {`${amount(a.free, a.unit)} ${t("por.available")}`}</span>)}</Meta></>}</List></Card>}
  </>}</Page>;
}

interface Account {
  id: string; name: string; unit: string; free: string; reserved: string; plannedAmount: string | null; grantAmount: string | null; grantIntervalMonths: number | null; validTo: string | null; overdraftRule: string; rolloverRule: string; rolloverLimit: string | null; rolloverClause: string;
}
interface Entry { accountId: string; amount: string; reserved: string; type: string; subject: string; bookedOn: string; serviceFrom: string | null; serviceTo: string | null; document: string; balanceAfter: string }
interface Item {
  name: string; description: string; active: boolean; unit: string; quantity: string; unitPrice: string | null; discountPercent: string; minQuantity: string; priceModel: string; intervalMonths: number; settlement: string;
  changes: { validFrom: string; quantity: string; unitPrice: string | null }[];
}
interface Data {
  number: string; title: string; kind: string; description: string; status: string; startDate: string; endDate: string | null; termEnd: string | null; noticeBy: string | null; earliestEnd: string; renewsOn: string | null; renewalMonths: number; noticeCount: number; noticeUnit: string;
  customerReference: string | null; options: { renewal?: boolean }; accounts: Account[]; entries: Entry[]; items: Item[]; usage: { accountId: string; period: string; consumed: string }[];
  services: { day: string; state: string; document: string | null; minutes: number }[]; periods: { name: string; description: string; settlement: string; amount: string }[];
}
/** Laufzeit in Worten: was gilt, wann es sich verlängert, bis wann eine Kündigung zugehen muss */
function termText(k: Data) {
  if (k.endDate) return k.status === "terminated" ? t("por.terminatedText") : "";
  const notice = t(`por.notice.${k.noticeUnit}.${k.noticeCount === 1 ? "one" : "many"}`, [k.noticeCount]);
  return [k.renewsOn ? t("por.renewalText", [day(k.renewsOn), k.renewalMonths]) : t("por.openEndText"), t("por.noticePeriod", [notice])].join(" ");
}
/** Balken nur, wo ein festes Budget vereinbart ist. Der Prozentwert steuert allein die Länge; die Beträge stehen unverändert daneben. */
function used(a: Account, k: Data) {
  if (!a.plannedAmount) return undefined;
  const sum = k.usage.filter((u) => u.accountId === a.id).reduce((all, u) => all + BigInt(u.consumed.replace(".", "")), 0n), planned = BigInt(a.plannedAmount.replace(".", ""));
  return planned > 0n ? Number((sum * 100n) / planned) : undefined;
}
const rules = (a: Account) => [
  t(`por.overdraft.${a.overdraftRule}`), t(`por.rollover.${a.rolloverRule}`, [a.rolloverLimit ? amount(a.rolloverLimit, a.unit) : ""]), a.rolloverRule !== "keep" && a.rolloverClause && `(${a.rolloverClause})`,
].filter(Boolean).join(" ");
const itemText = (i: Item) => [
  i.priceModel === "agreed" ? calculation(i.quantity, i.unit, i.unitPrice, i.discountPercent) : t("por.byUsage"), interval(i.intervalMonths), i.settlement === "account" && t("por.fromAccount"),
  !/^0*(\.0*)?$/.test(i.minQuantity) && t("por.minimum", [quantity(i.minQuantity, i.unit)]),
].filter(Boolean).join(" · ");
const SERVICE: Record<string, Tone> = { included: "success", over_quota: "warning" };

export function ContractPage({ id }: PageProps) {
  const page = usePage(() => request<Data>("GET", `${K}/${id}`), { id, title: (k) => `${k.number}: ${k.title}` });
  return <Page page={page}>{(k) => {
    const account = Object.fromEntries(k.accounts.map((a) => [a.id, a])), several = k.accounts.length > 1, end = k.endDate ?? k.termEnd, term = termText(k);
    const change = (e: Entry) => (e.type === "reserve" || e.type === "release" ? e.reserved : e.amount);
    const meta = (e: Entry) => [several && account[e.accountId]?.name, e.serviceFrom ? period(e.serviceFrom, e.serviceTo) : day(e.bookedOn), e.document !== k.number && e.document].filter(Boolean).join(" · ");
    return <>
      <Back to="#/contracts">{t("por.backToContracts")}</Back>
      <div><h1>{k.title}</h1><Meta><Status id="contract--status" {...contractStatus(k.status)}/><Muted>{lookup("por.contractKind.", k.kind)}</Muted><Muted>{k.number}</Muted></Meta></div>
      <Prose>{k.description}</Prose>
      <Card title={t("por.term")}>
        <Facts row items={[[t("por.startDate"), day(k.startDate)], [t("por.endDate"), end && day(end), "contract--termEnd"], [t("por.noticeBy"), !k.endDate && k.status !== "ended" && k.noticeBy && t("por.noticeText", [day(k.noticeBy), day(k.earliestEnd)]), "contract--noticeBy"], [t("por.yourReference"), k.customerReference]]}/>
        {term && <Muted>{term}</Muted>}
        {k.options.renewal && may("ticket.create") && <Button kind="tertiary" onClick={() => { askFor(t("por.ask.renewal", [k.number])); }}>{t("por.do.askRenewal")}</Button>}
      </Card>
      {k.accounts.length > 0 && <div className="nx-grid">{k.accounts.map((a) => {
        const share = used(a, k), usage = k.usage.filter((u) => u.accountId === a.id && u.consumed !== "0.00").slice(0, MONTHS);
        return <Card key={a.id} title={a.name}>
          <div><span className="nx-figure">{amount(a.free, a.unit)}</span><Muted>{t("por.available")}</Muted></div>
          {share !== undefined && <ProgressBar label={t("por.usedLabel")} helperText={t("por.usedOf", [share])} value={Math.max(0, Math.min(100, share))}/>}
          <Facts row items={[[t("por.planned"), a.plannedAmount && amount(a.plannedAmount, a.unit)], [t("por.granted"), a.grantAmount && [amount(a.grantAmount, a.unit), interval(a.grantIntervalMonths)].filter(Boolean).join(", ")], [t("por.reserved"), a.reserved !== "0.00" && amount(a.reserved, a.unit)], [t("por.usableUntil"), a.validTo && day(a.validTo)]]}/>
          <Muted>{rules(a)}</Muted>
          {usage.length > 0 && <><h3>{t("por.usage")}</h3><dl className="nx-sums">{usage.map((u) => <div key={u.period}><dt>{month(u.period)}</dt><dd>{amount(u.consumed, a.unit)}</dd></div>)}</dl></>}
          {a.unit === "money" && k.status !== "ended" && may("ticket.create") && <Button kind="tertiary" onClick={() => { askFor(t("por.ask.refill", [a.name, k.number])); }}>{t("por.do.askRefill")}</Button>}
        </Card>;
      })}</div>}
      {k.items.length > 0 && <Card><List title={t("por.contractItems")} items={k.items}>{(i) => <><strong>{i.name}</strong><Prose>{i.description}</Prose><Muted>{itemText(i)}</Muted>
        {i.changes.map((c, n) => <span key={n}>{t("por.changesOn", [day(c.validFrom), calculation(c.quantity, i.unit, c.unitPrice, null)])}</span>)}{!i.active && <Status text={t("por.itemInactive")} tone="none"/>}</>}</List></Card>}
      {k.accounts.length > 0 && <Card><List title={t("por.movements")} items={k.entries} grow={10} empty={t("por.noMovements")}>{(e) => { const unit = account[e.accountId]?.unit; return <span className="nx-split"><span><strong>{lookup("por.entry.", e.type)}{e.subject && `: ${e.subject}`}</strong><Muted>{meta(e)}</Muted></span><span className="nx-amount"><strong>{signed(change(e), unit)}</strong><Muted>{`${t("por.balance")} ${amount(e.balanceAfter, unit)}`}</Muted></span></span>; }}</List></Card>}
      {k.services.length > 0 && <Card><List title={t("por.services")} items={k.services} grow={10}>{(s) => <span className="nx-split"><span><strong>{day(s.day)}</strong><Meta><Status text={lookup("por.serviceState.", s.state)} tone={SERVICE[s.state] ?? "info"}/>{s.document && <Muted>{s.document}</Muted>}</Meta></span><span className="nx-amount">{hours(String(s.minutes))}</span></span>}</List></Card>}
      {k.periods.length > 0 && <Card><List title={t("por.billed")} items={k.periods} grow={10}>{(p) => <span className="nx-split"><span><strong>{p.name}</strong><Muted>{p.description}</Muted>{p.settlement === "account" && <Muted>{t("por.fromAccount")}</Muted>}</span><strong className="nx-amount">{money(p.amount)}</strong></span>}</List></Card>}
    </>;
  }}</Page>;
}
