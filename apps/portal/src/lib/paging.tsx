import { Button } from "@carbon/react";
import { request } from "nexora/ui/service/Api";
import { run } from "./feedback";
import { t } from "./i18n";
import type { PageState } from "./usePage";

/** Lange Listen kommen seitenweise vom Server; `more` sagt, ob noch etwas folgt. */
export interface Paged<R> { value: R[]; more: boolean }
const load = <D,>(url: string, skip: number) => request<D>("GET", `${url}?skip=${skip}`);
/** Lädt die erste Seite; mit `all` alles, damit Suche und Filter nichts verschweigen. */
export async function firstPage<R, D extends Paged<R> = Paged<R>>(url: string, all = false): Promise<D> {
  const first = await load<D>(url, 0);
  while (all && first.more) { const next = await load<Paged<R>>(url, first.value.length); first.value.push(...next.value); first.more = next.more && next.value.length > 0; }
  return first;
}
export function More<R, D extends Paged<R>>({ page, url, data }: { page: PageState<D>; url: string; data: Paged<R> }) {
  if (!data.more) return null;
  return <Button kind="ghost" onClick={() => void run(async () => {
    const next = await load<Paged<R>>(url, data.value.length);
    page.patch({ value: [...data.value, ...next.value], more: next.more } as Partial<D>);
  })}>{t("por.loadOlder")}</Button>;
}
