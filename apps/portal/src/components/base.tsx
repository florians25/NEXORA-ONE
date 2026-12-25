import { Button, InlineNotification, Loading, Tag, Tile } from "@carbon/react";
import { ArrowLeft, CheckmarkFilled, ChevronRight, CircleDash, Incomplete, type CarbonIconType } from "@carbon/icons-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { Tone } from "../lib/format";
import { t } from "../lib/i18n";
import type { PageState } from "../lib/usePage";
import { pageReady } from "../lib/place";

const TAGS = { success: "green", info: "blue", error: "red", none: "gray" } as const;
/** Zustand in Worten und Farbe; die Farbe trägt nie allein die Bedeutung. */
export const Status = ({ text, tone, id }: { text: string; tone: Tone; id?: string }) => (text
  ? <Tag id={id} size="md" type={tone === "warning" ? "gray" : TAGS[tone]} className={tone === "warning" ? "nx-warning" : undefined}>{text}</Tag> : null);

export const Muted = ({ children, id }: { children: ReactNode; id?: string }) => <span className="nx-muted" id={id}>{children}</span>;
/** Zeile mit kleinen Angaben */
export const Meta = ({ children }: { children: ReactNode }) => <div className="nx-meta">{children}</div>;
export const Note = ({ tone, children }: { tone: "error" | "warning" | "info" | "success"; children: string }) => <InlineNotification kind={tone} lowContrast hideCloseButton subtitle={children} statusIconDescription="" className="nx-note"/>;

interface CardProps { title?: ReactNode; titleId?: string; action?: ReactNode; children: ReactNode; attention?: boolean; id?: string }
export function Card({ title, titleId, action, children, attention, id }: CardProps) {
  return <Tile id={id} className={attention ? "nx-card nx-attention cds--layer-two" : "nx-card cds--layer-two"}>
    {title && <div className="nx-card-head"><h2 id={titleId}>{title}</h2>{action}</div>}
    {children}
  </Tile>;
}

interface ListProps<T> {
  /** Überschrift über der Liste (sichtbar) oder nur für Vorleser */
  title?: ReactNode; label?: string; labelledBy?: string; action?: ReactNode;
  items: readonly T[]; empty?: string; id?: string;
  children: (item: T, index: number) => ReactNode;
  /** Ziel der ganzen Zeile; ohne Ziel ist die Zeile nur Text */
  to?: (item: T) => string | undefined;
  icon?: (item: T) => CarbonIconType | undefined;
  /** Schaltflächen am Ende der Zeile, nur für Zeilen ohne Ziel */
  tools?: (item: T) => ReactNode;
  className?: string;
  /** Anfangs höchstens so viele Zeilen; der Rest erscheint auf Wunsch */
  grow?: number;
}
/** Carbon Contained List mit echten Links: Jede Zeile lässt sich in einem neuen Tab öffnen und mit der Tastatur erreichen. */
export function List<T>({ title, label, labelledBy, action, items, empty, id, children, to, icon, tools, className, grow = Infinity }: ListProps<T>) {
  const own = useId();
  const [limit, setLimit] = useState(grow);
  const row = (item: T, i: number) => {
    const Icon = icon?.(item), href = to?.(item);
    const content = <>{Icon && <span className="nx-row-icon"><Icon size={20}/></span>}<span className="nx-row-text">{children(item, i)}</span>{href && <ChevronRight className="nx-row-go"/>}</>;
    return <li key={i} className={`cds--contained-list-item${href ? " cds--contained-list-item--clickable" : ""}`}>
      {href ? <a href={href} className="cds--contained-list-item__content nx-row">{content}</a> : <div className="cds--contained-list-item__content nx-row">{content}{tools && <span className="nx-row-tools">{tools(item)}</span>}</div>}
    </li>;
  };
  return <div id={id} className={`cds--contained-list cds--contained-list--on-page nx-list ${className ?? ""}`}>
    {title && <div className="nx-card-head"><h2 id={own}>{title}</h2>{action}</div>}
    {items.length > 0 ? <ul role="list" aria-label={title || labelledBy ? undefined : label} aria-labelledby={title ? own : labelledBy}>{items.slice(0, limit).map(row)}</ul> : empty && <p className="nx-muted nx-empty-row">{empty}</p>}
    {items.length > limit && <Button kind="ghost" onClick={() => { setLimit(limit + grow); }}>{t("por.loadMore")}</Button>}
  </div>;
}

/** Bezeichnung und Wert untereinander; leere Werte entfallen */
export function Facts({ items, row }: { items: [label: string, value: ReactNode, id?: string][]; row?: boolean }) {
  const shown = items.filter(([, value]) => value !== undefined && value !== null && value !== "" && value !== false);
  return shown.length ? <dl className={row ? "nx-facts nx-facts-row" : "nx-facts"}>{shown.map(([label, value, id], i) => <div key={i}><dt>{label}</dt><dd id={id}>{value}</dd></div>)}</dl> : null;
}

/** Fortschritt als geordnete Liste: erledigt, aktuell, offen. Der Zustand steht auch als Text für Vorleser. */
export function Steps({ steps, current, label = t("por.progress") }: { steps: string[]; current: number; label?: string }) {
  if (!steps.length) return null;
  return <ol className="cds--progress nx-steps" aria-label={label}>{steps.map((text, i) => {
    const Icon = i < current ? CheckmarkFilled : i === current ? Incomplete : CircleDash;
    return <li key={i} aria-current={i === current ? "step" : undefined} className={`nx-step ${i < current ? "nx-step-done" : i === current ? "nx-step-now" : ""}`}>
      <Icon size={16}/><span>{text}</span>{i < current && <span className="cds--visually-hidden"> ({t("por.stepDone")})</span>}
    </li>;
  })}</ol>;
}

export const Empty = ({ icon: Icon, title, text }: { icon: CarbonIconType; title: string; text: string }) => <Tile className="nx-card nx-empty"><Icon size={48}/><h2>{title}</h2><p>{text}</p></Tile>;
export const Back = ({ to, children }: { to: string; children: string }) => <a href={to} className="cds--link nx-back"><ArrowLeft/>{children}</a>;
export const Head = ({ title, children }: { title: string; children?: ReactNode }) => <div className="nx-head"><h1>{title}</h1>{children}</div>;
export const Actions = ({ children }: { children: ReactNode }) => <div className="nx-actions">{children}</div>;
/** Text mit Zeilenumbrüchen, wie eingegeben */
export const Prose = ({ children, id }: { children: ReactNode; id?: string }) => (children ? <p className="nx-prose" id={id}>{children}</p> : null);
export const Showall = ({ to, of }: { to: string; of: string }) => <a href={to} className="cds--link" aria-label={`${t("por.showAll")}: ${of}`}>{t("por.showAll")}</a>;

/** Rahmen jeder Seite mit den Zuständen Laden, Nicht vorhanden und Fehler */
export function Page<T>({ page, narrow, children }: { page: PageState<T>; narrow?: boolean; children: (data: T) => ReactNode }) {
  const { state, data } = page;
  useEffect(() => { if (state !== "loading") pageReady(); }, [state]);
  return <div className={narrow ? "nx-page nx-narrow" : "nx-page"}>
    {state === "loading" ? <div className="nx-loading"><Loading withOverlay={false} description={t("por.loading")}/></div>
      : state === "ready" ? children(data as T)
      : <Tile className="nx-card">
        <h1>{t(state === "missing" ? "por.missing" : "por.failed")}</h1>
        <p>{state === "missing" ? t("por.missingText") : page.message}</p>
        {state === "missing" ? <a href="#/" className="cds--link">{t("por.toHome")}</a> : <Button kind="tertiary" onClick={page.retry}>{t("por.retry")}</Button>}
      </Tile>}
  </div>;
}
