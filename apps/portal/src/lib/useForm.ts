import { ApiError } from "nexora/ui/service/Api";
import { useState } from "react";
import { run, showError } from "./feedback";
import { t } from "./i18n";

/** Eingaben eines Formulars. Schlüssel heißen wie das Feld in der Antwort des Servers: So findet jede Beanstandung ihr Eingabefeld. */
export function useForm<T extends object>(initial: T) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  type Key = keyof T & string;
  const set = (key: Key, value: T[Key]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => (key in e ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== key)) : e));
  };
  const focus = (key: string) => { setTimeout(() => document.querySelector<HTMLElement>(`[data-field="${key}"] :is(input, textarea, select), :is(input, textarea, select)[data-field="${key}"]`)?.focus()); };
  return {
    values, errors, busy, set,
    /** Eigenschaften für ein Text- oder Auswahlfeld */
    bind: (key: Key) => ({ value: values[key] as string, field: key, error: errors[key], onValue: (value: string) => { set(key, value as T[Key]); } }),
    /** Beanstandet ein Feld selbst, bevor etwas gesendet wird */
    fail(key: Key, message: string) { setErrors({ [key]: message }); focus(key); },
    /** Kennzeichnet leere Pflichtfelder und springt zum ersten; true, wenn etwas fehlt */
    missing(keys: Key[]): boolean {
      const empty = keys.filter((k) => { const v = values[k]; return typeof v === "string" ? !v.trim() : !v; });
      setErrors(Object.fromEntries(empty.map((k) => [k, t("por.required")])));
      if (empty[0]) focus(empty[0]);
      return empty.length > 0;
    },
    /** Sendet; Beanstandungen erscheinen am Feld, alles andere als Meldung */
    async submit(action: () => Promise<unknown>, onError: (error: unknown) => void = showError): Promise<boolean> {
      setErrors({}); setBusy(true);
      const ok = await run(action, (error) => {
        const details = error instanceof ApiError ? error.details : [];
        const own = details.filter((d) => d.target in values);
        if (own.length) { setErrors(Object.fromEntries(own.map((d) => [d.target, d.message]))); focus(own[0]!.target); }
        if (!details.length || own.length < details.length) onError(error);
      });
      setBusy(false);
      return ok;
    },
  };
}
