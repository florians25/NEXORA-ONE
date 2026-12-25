import { ApiError } from "nexora/ui/service/Api";
import { useCallback, useEffect, useRef, useState } from "react";
import { showError } from "./feedback";
import { t } from "./i18n";
import { setTitle } from "./session";

const UUID = /^[0-9a-f-]{36}$/i;
export interface PageState<T> {
  state: "loading" | "ready" | "missing" | "failed"; data: T | undefined; message: string;
  reload: () => Promise<void>; retry: () => void; patch: (values: Partial<T>) => void;
}
export interface PageProps { id: string; query: Record<string, string> }

/**
 * Daten einer Seite mit vier Zuständen. `key` steht für alles, wovon die Abfrage abhängt: Ändert es sich, lädt die Seite neu
 * und zeigt bis zur Antwort den alten Stand. Überholte Antworten verfallen.
 */
export function usePage<T>(load: () => Promise<T>, { key = "", id = "", title }: { key?: string; id?: string; title?: (data: T) => string } = {}): PageState<T> {
  const [view, setView] = useState<Pick<PageState<T>, "state" | "data" | "message">>({ state: "loading", data: undefined, message: "" });
  const turn = useRef(0), latest = useRef({ load, title });
  useEffect(() => { latest.current = { load, title }; });
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      if (id && !UUID.test(id)) throw new ApiError(404, "NOT_FOUND", "");
      const data = await latest.current.load();
      if (mine !== turn.current) return;
      setView({ state: "ready", data, message: "" });
      if (latest.current.title) setTitle(latest.current.title(data));
    } catch (e) {
      if (mine !== turn.current) return;
      if (e instanceof ApiError && e.status === 401) showError(e);
      setView({ state: e instanceof ApiError && (e.status === 404 || e.status === 403) ? "missing" : "failed", data: undefined, message: e instanceof ApiError ? e.message : t("networkError") });
    }
  }, [id]);
  useEffect(() => { const running = turn; void reload(); return () => { running.current++; }; }, [reload, key]);
  return {
    ...view, reload,
    retry: () => { setView({ state: "loading", data: undefined, message: "" }); void reload(); },
    patch: (values) => { setView((v) => (v.data ? { ...v, data: { ...v.data, ...values } } : v)); },
  };
}
