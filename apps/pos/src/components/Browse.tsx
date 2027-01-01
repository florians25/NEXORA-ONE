import { Button } from "@carbon/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Head } from "#portal/components/base";
import { SearchBox, Show } from "#portal/components/form";
import { run, showError } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import type { Page } from "../lib/api";

interface Props<T> {
  title: string; find: string; empty: string; /** Hinweis rechts, solange nichts gewählt ist */ hint: ReactNode; action?: ReactNode;
  load: (q: string, status: string, skip?: number) => Promise<Page<T>>;
  /** Zustände zum Umschalten; der erste gilt beim Öffnen, "" zeigt alle */ states?: { id: string; name: string }[];
  /** Spalten nach der ersten; die erste ist der Knopf der Zeile */ columns: { title: string; end?: boolean; cell: (x: T) => ReactNode }[]; first: string; name: (x: T) => string;
  /** vom Scanner oder einer anderen Seite gleich geöffnet */ open?: string | undefined; detail: (id: string, changed: () => void) => ReactNode;
}
/** Liste links, der gewählte Vorgang mit seinen Aktionen rechts */
export function Browse<T extends { id: string }>({ title, find, empty, hint, action, load, states, columns, first, name, open, detail }: Props<T>) {
  const [q, setQ] = useState(""), [status, setStatus] = useState(states?.[0]?.id ?? ""), [page, setPage] = useState<Page<T>>(), [chosen, setChosen] = useState(open), side = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load ist je Seite fest
  const fetch = useCallback(() => load(q, status), [q, status]);
  useEffect(() => { let on = true; fetch().then((p) => { if (on) setPage(p); }, showError); return () => { on = false; }; }, [fetch]);
  // Auf schmalen Geräten steht der Vorgang unter der Liste
  const choose = (id: string) => { setChosen(id); if (window.innerWidth < 1056) setTimeout(() => side.current?.scrollIntoView({ block: "start" })); };
  return <div className="nx-page pos-full"><Head title={title}>{action}</Head>
    <div className="pos-split"><div className="nx-stack">
      <div className="nx-filter"><SearchBox value={q} label={find} onSearch={setQ}/>{states && <Show value={status} options={states} onValue={setStatus}/>}</div>
      <div className="pos-wide" aria-busy={!page}><table className="pos-table"><thead><tr><th>{first}</th>{columns.map((c) => <th key={c.title} className={c.end ? "pos-end" : undefined}>{c.title}</th>)}</tr></thead>
        <tbody>{page?.value.map((x) => <tr key={x.id} aria-current={x.id === chosen || undefined}><td><button type="button" className="pos-pick" onClick={() => { choose(x.id); }}><strong>{name(x)}</strong></button></td>{columns.map((c) => <td key={c.title} className={c.end ? "pos-end" : undefined}>{c.cell(x)}</td>)}</tr>)}</tbody></table></div>
      {page && !page.value.length && <p className="nx-muted">{empty}</p>}
      {page?.more && <Button kind="ghost" onClick={() => void run(async () => { const next = await load(q, status, page.value.length); setPage({ value: [...page.value, ...next.value], more: next.more }); })}>{t("por.loadOlder")}</Button>}
    </div><div ref={side} className="pos-side">{chosen ? detail(chosen, () => void fetch().then(setPage, showError)) : hint}</div></div>
  </div>;
}
/** Lädt den gewählten Vorgang und behält, was eine Aktion zurückgibt */
export function useOne<T extends { id: string }>(id: string, load: (id: string) => Promise<T>): [T | undefined, (x: T) => void] {
  const [x, setX] = useState<T>();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load ist je Seite fest
  useEffect(() => { let on = true; load(id).then((v) => { if (on) setX(v); }, showError); return () => { on = false; }; }, [id]);
  return [x?.id === id ? x : undefined, setX];
}
