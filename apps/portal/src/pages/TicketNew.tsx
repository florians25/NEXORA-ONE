import { Button, FilterableMultiSelect } from "@carbon/react";
import { ApiError, request } from "nexora/ui/service/Api";
import { Add, TrashCan } from "@carbon/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Actions, Back, Card, Facts, Muted, Page, Steps } from "../components/base";
import { Chosen } from "../components/Files";
import { Choose, LongText, PickFiles, Radios, TextField } from "../components/form";
import { handOver } from "../components/useFiles";
import { announce } from "../lib/feedback";
import { listBoxTexts, t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may } from "../lib/session";
import { useForm } from "../lib/useForm";
import { usePage, type PageProps } from "../lib/usePage";

const O = "/odata/v4";
interface Named { ID: string; Name: string }
interface Line { id: number; name: string; quantity: string; deviceId: string }
const toDecimal = (value: string) => { const s = value.replace(/\s/g, ""); return s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s; };
const KINDS = ["incident", "request", "material"];
interface Options { sites: Named[]; devices: Named[] }
const list = async (allowed: boolean, url: string) => (allowed ? (await request<{ value: Named[] }>("GET", url)).value : []);

export function TicketNewPage({ query }: PageProps) {
  const page = usePage<Options>(async () => {
    const [sites, devices] = await Promise.all([
      list(may("partner.read"), `${O}/Sites?$select=ID,Name&$orderby=Name&$top=200`),
      list(may("ci.read"), `${O}/ConfigurationItems?$select=ID,Name&$filter=Present eq true&$orderby=Name&$top=500`),
    ]);
    return { sites, devices };
  });
  return <Page page={page} narrow>{(options) => <Wizard options={options} query={query}/>}</Page>;
}

/** Melden in drei Schritten: worum es geht, was betroffen ist, prüfen und absenden. */
function Wizard({ options, query }: { options: Options; query: Record<string, string> }) {
  const [step, setStep] = useState(0);
  const form = useForm({
    type: KINDS.includes(query.type ?? "") ? query.type! : "incident", title: (query.title ?? "").slice(0, 200), description: "", siteId: "", deviceIds: options.devices.filter((d) => d.ID === query.device).map((d) => d.ID),
    impact: "3", urgency: "3", lines: [{ id: 0, name: "", quantity: "1", deviceId: query.device ?? "" }] as Line[], files: [] as { id: number; name: string; error: string; file: File }[],
  });
  const { values: v } = form;
  const material = v.type === "material", lines = v.lines.filter((l) => l.name.trim());
  const suggestions = useSuggestions(v.title);
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const setLine = (id: number, change: Partial<Line>) => { setLineErrors((e) => Object.fromEntries(Object.entries(e).filter(([key]) => !Object.keys(change).some((c) => key === `${c}${id}`)))); form.set("lines", v.lines.map((l) => (l.id === id ? { ...l, ...change } : l))); };
  /** Erster Schritt: Betreff und Beschreibung, beim Material stattdessen die Positionen */
  const firstDone = () => {
    if (!material) return !form.missing(["title", "description"]);
    const wrong: Record<string, string> = {};
    for (const l of v.lines) {
      if (!l.name.trim() && (l.id === v.lines[0]!.id || l.quantity !== "1")) wrong[`name${l.id}`] = t("por.required");
      if (l.name.trim() && !(Number(toDecimal(l.quantity)) > 0)) wrong[`quantity${l.id}`] = t("por.new.quantityWrong");
    }
    setLineErrors(wrong);
    const first = Object.keys(wrong)[0];
    if (first) setTimeout(() => document.getElementById(`ticketNew--${first}`)?.focus());
    return !first;
  };
  const heading = useRef<HTMLHeadingElement>(null), count = useRef(0);

  // Fokus auf die Überschrift des Schritts: sie sagt, was jetzt zu tun ist
  const goTo = (n: number) => { setStep(n); setTimeout(() => heading.current?.focus()); };
  const send = () => form.submit(async () => {
    const { id, number } = await request<{ id: string; number: string }>("POST", "/api/v1/portal/tickets", {
      type: v.type, title: material ? v.title.trim() || t("por.new.materialTitle", [lines[0]?.name.trim() ?? ""]).slice(0, 200) : v.title, description: v.description, ...(material ? { materials: lines.map((l) => ({ name: l.name.trim(), quantity: toDecimal(l.quantity), deviceId: l.deviceId || null })) } : {}), siteId: v.siteId || null, deviceIds: material ? [...new Set(lines.map((l) => l.deviceId).filter(Boolean))] : v.deviceIds, impact: Number(v.impact), urgency: Number(v.urgency),
    }).catch((e: unknown) => {
      // Beanstandungen zu Titel und Beschreibung stehen im ersten Schritt, alle übrigen im zweiten
      if (e instanceof ApiError && e.status === 422 && e.details.length) setStep(e.details.some((d) => ["title", "description"].includes(d.target) || d.target.startsWith("materials")) ? 0 : 1);
      throw e;
    });
    handOver(id, v.files.map((f) => f.file));
    announce(t("por.new.sent", [number]));
    go(`tickets/${id}`, {}, true);
  });
  const names = (ids: string[], from: Named[]) => from.filter((x) => ids.includes(x.ID)).map((x) => x.Name).join(", ");
  const choice = (key: string) => ["3", "2", "1"].map((n) => ({ id: n, name: t(`por.${key}.${n}`) }));

  return <>
    <Back to="#/tickets">{t("por.backToTickets")}</Back>
    <h1>{t("por.title.ticketNew")}</h1>
    <Steps steps={[t("por.new.step0"), t("por.new.step1"), t("por.new.step2")]} current={step}/>
    <Card>
      <h2 ref={heading} tabIndex={-1} id="step-title">{t(["por.new.what", material ? "por.new.delivery" : "por.new.where", "por.new.check"][step]!)}</h2>
      {step === 0 && <>
        <Radios label={t("por.new.what")} hideLegend value={v.type} onValue={(x) => { form.set("type", x); }} options={KINDS.map((id) => ({ id, name: t(`por.new.${id}`) }))}/>
        {material ? <>
          <ul role="list" className="nx-materials" aria-label={t("por.materials")}>{v.lines.map((l, i) => <li key={l.id}>
            <TextField id={`ticketNew--name${l.id}`} label={t("por.new.article")} required maxLength={200} value={l.name} onValue={(x) => { setLine(l.id, { name: x }); }} error={lineErrors[`name${l.id}`]}/>
            <TextField id={`ticketNew--quantity${l.id}`} label={t("por.new.quantity")} required maxLength={12} inputMode="decimal" value={l.quantity} onValue={(x) => { setLine(l.id, { quantity: x }); }} error={lineErrors[`quantity${l.id}`]}/>
            {options.devices.length > 0 && <Choose id={`ticketNew--device${l.id}`} label={t("por.new.forDevice")} choose={t("por.noChoice")} options={options.devices.map((d) => ({ id: d.ID, name: d.Name }))} value={l.deviceId} onValue={(x) => { setLine(l.id, { deviceId: x }); }}/>}
            {v.lines.length > 1 && <Button kind="ghost" hasIconOnly renderIcon={TrashCan} iconDescription={t("por.new.removeLine", [i + 1])} tooltipAlignment="end" onClick={() => { form.set("lines", v.lines.filter((x) => x.id !== l.id)); }}/>}
          </li>)}</ul>
          {v.lines.length < 20 && <div><Button kind="tertiary" size="md" renderIcon={Add} onClick={() => { const id = ++count.current; form.set("lines", [...v.lines, { id, name: "", quantity: "1", deviceId: "" }]); setTimeout(() => document.getElementById(`ticketNew--name${id}`)?.focus()); }}>{t("por.new.addLine")}</Button></div>}
          <LongText {...form.bind("description")} label={t("por.new.remark")} help={t("por.new.remarkHint")} rows={3} maxLength={10_000}/>
        </> : <>
        <TextField {...form.bind("title")} label={t("por.new.title")} required maxLength={200}/>
        {suggestions.length > 0 && <div className="nx-hint"><h3 id="suggest-title">{t("por.new.suggest")}</h3>
          <ul role="list" className="nx-stack" aria-labelledby="suggest-title">{suggestions.map((s) => <li key={s.id}><a className="cds--link" href={`#/knowledge/${s.id}`} target="_blank" rel="noopener">{s.title}<span className="cds--visually-hidden"> ({t("por.newTab")})</span></a><br/><Muted>{s.summary}</Muted></li>)}</ul></div>}
        <LongText {...form.bind("description")} label={t("por.new.description")} help={t("por.new.descriptionHint")} required rows={6} maxLength={10_000}/>
        </>}
        <Actions><Button onClick={() => { if (firstDone()) goTo(1); }}>{t("por.next")}</Button><Button kind="ghost" onClick={() => { go("tickets"); }}>{t("cancel")}</Button></Actions>
      </>}
      {step === 1 && <>
        {options.sites.length > 0 && <Choose {...form.bind("siteId")} label={t("por.new.site")} choose={t("por.noChoice")} options={options.sites.map((s) => ({ id: s.ID, name: s.Name }))}/>}
        {!material && options.devices.length > 0 && <FilterableMultiSelect id="ticketNew--devices" titleText={t("por.new.devices")} placeholder={t("por.new.devicesHint")} items={options.devices} itemToString={(d) => d?.Name ?? ""} initialSelectedItems={options.devices.filter((d) => v.deviceIds.includes(d.ID))}
          invalid={!!form.errors.deviceIds} invalidText={form.errors.deviceIds} translateWithId={listBoxTexts} clearSelectionDescription="" clearSelectionText={t("por.clearChoice")} selectionFeedback="top-after-reopen" onChange={({ selectedItems }) => { form.set("deviceIds", selectedItems.map((d) => d.ID)); }}/>}
        {!material && <Radios label={t("por.new.impact")} value={v.impact} onValue={(x) => { form.set("impact", x); }} options={choice("impact")}/>}
        <Radios label={t("por.new.urgency")} value={v.urgency} onValue={(x) => { form.set("urgency", x); }} options={choice("urgency")}/>
        <div className="nx-stack"><strong>{t("por.new.files")}</strong>
          <PickFiles id="ticketNew--picker" label={t("comm.chooseFiles")} onFiles={(files) => { form.set("files", [...v.files, ...files.map((file) => ({ id: ++count.current, name: file.name, error: "", file }))]); }}/>
          <Chosen label={t("por.new.files")} items={v.files} onRemove={(id) => { form.set("files", v.files.filter((f) => f.id !== id)); }}/></div>
        <Actions><Button onClick={() => { goTo(2); }}>{t("por.next")}</Button><Button kind="tertiary" onClick={() => { goTo(0); }}>{t("por.back")}</Button></Actions>
      </>}
      {step === 2 && <>
        <Facts items={[
          [t("por.new.kind"), t(`por.type.${v.type}`)], ...(material ? [[t("por.materials"), <ul key="m" role="list">{lines.map((l) => <li key={l.id}>{[`${l.quantity} × ${l.name.trim()}`, names([l.deviceId], options.devices)].filter(Boolean).join(" · ")}</li>)}</ul>] as [string, ReactNode]] : [[t("por.new.title"), v.title.trim()] as [string, ReactNode]]), [t(material ? "por.new.remark" : "por.new.description"), <span key="d" className="nx-prose">{v.description.trim()}</span>], [t("por.new.site"), names([v.siteId], options.sites)],
          [t("por.new.devices"), material ? "" : names(v.deviceIds, options.devices)], [t("por.new.impact"), material ? "" : t(`por.impact.${v.impact}`)], [t("por.new.urgency"), t(`por.urgency.${v.urgency}`)], [t("por.new.files"), v.files.map((f) => f.name).join(", ")],
        ]}/>
        <Actions><Button disabled={form.busy} onClick={() => void send()}>{t("por.new.send")}</Button><Button kind="tertiary" onClick={() => { goTo(1); }}>{t("por.back")}</Button></Actions>
      </>}
    </Card>
  </>;
}

/** Passende Hilfe schon beim Tippen: oft ist das Anliegen damit erledigt. */
function useSuggestions(title: string) {
  const [found, setFound] = useState<{ q: string; value: { id: string; title: string; summary: string }[] }>({ q: "", value: [] });
  const q = title.trim();
  useEffect(() => {
    if (q.length < 3 || !may("knowledge.read")) return;
    let current = true;
    const timer = setTimeout(() => {
      // Vorschläge sind eine Hilfe; ohne sie lässt sich trotzdem melden
      request<{ value: { id: string; title: string; summary: string }[] }>("GET", `/api/v1/knowledge/suggest?${new URLSearchParams({ q }).toString()}`).then(({ value }) => { if (current) setFound({ q, value: value.slice(0, 3) }); }).catch(() => undefined);
    }, 350);
    return () => { current = false; clearTimeout(timer); };
  }, [q]);
  return q.length < 3 ? [] : found.value;
}
