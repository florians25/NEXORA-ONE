import { ApiError, REPEAT } from "nexora/ui/service/Api";
import { hasText, t } from "./i18n";

export interface Message { id: number; title: string; text: string; kind: "error" | "info" | "confirm"; action?: string; danger?: boolean; done: (confirmed: boolean) => void }
export interface Toast { id: number; text: string }
interface State { messages: Message[]; toasts: Toast[]; busy: number; confirm?: { done: (confirmed: boolean) => void } }

let state: State = { messages: [], toasts: [], busy: 0 };
let next = 1;
const listeners = new Set<() => void>();
const set = (values: Partial<State>) => { state = { ...state, ...values }; listeners.forEach((l) => { l(); }); };
export const feedback = { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, get: () => state };

function show(message: Omit<Message, "id" | "done">): Promise<boolean> {
  return new Promise((resolve) => {
    const id = next++;
    set({ messages: [...state.messages, { ...message, id, done: (confirmed) => { set({ messages: state.messages.filter((m) => m.id !== id) }); resolve(confirmed); } }] });
  });
}
/** Rückfrage vor einer Aktion; `action` beschriftet die Schaltfläche. */
export const confirmed = (text: string, action: string, danger = false) => show({ kind: "confirm", title: t("sec.confirmTitle"), text, action, danger });
export const inform = (text: string) => show({ kind: "info", title: t("por.appTitle"), text });
/** Kurze Rückmeldung, wird vorgelesen */
export function announce(text: string) {
  const id = next++;
  set({ toasts: [...state.toasts, { id, text }] });
  setTimeout(() => { closeToast(id); }, 6000);
}
export const closeToast = (id: number) => { set({ toasts: state.toasts.filter((x) => x.id !== id) }); };

/** Meldung zu einem Fehler für Stellen ohne Meldungsfenster (Anmeldung, Einladung, Bestätigung) */
export function messageOf(error: unknown): string {
  if (!(error instanceof ApiError)) return t("networkError");
  if (error.code === REPEAT) return t("mnt.again");
  return error.code === "PASSKEY_ABORTED" ? t("sec.passkeyAborted") : error.details[0]?.message ?? error.message;
}
/** Meldet Fehler verständlich; bei abgelaufener Sitzung geht es zur Anmeldung. */
export function showError(error: unknown) {
  if ((error as { canceled?: boolean }).canceled) return;
  if (error instanceof ApiError && error.status === 401 && error.code === "AUTH_REQUIRED") { void inform(t("sessionExpired")).then(() => { window.location.reload(); }); return; }
  if (error instanceof ApiError && (error.code === "PASSKEY_ABORTED" || error.code === REPEAT)) { void inform(messageOf(error)); return; }
  const text = error instanceof ApiError ? [error.message, ...new Set(error.details.map((d) => d.message))].join("\n") : t("networkError");
  void show({ kind: "error", title: t("por.failed"), text });
}
/** Führt eine Aktion mit Wartezustand aus und zeigt Fehler an. Liefert false bei Misserfolg. */
export async function run(action: () => Promise<unknown>, onError: (error: unknown) => void = showError): Promise<boolean> {
  set({ busy: state.busy + 1 });
  try { await action(); return true; } catch (error) { onError(error); return false; } finally { set({ busy: state.busy - 1 }); }
}

let running: Promise<boolean> | undefined;
/** Fragt vor heiklen Aktionen erneut nach der Person. Mehrere gleichzeitige Anfragen teilen sich einen Dialog. */
export const confirmPerson = (): Promise<boolean> => (running ??= new Promise<boolean>((resolve) => {
  set({ confirm: { done: (ok) => { set({ confirm: undefined }); resolve(ok); } } });
}).finally(() => { running = undefined; }));

/** Textschlüssel zu einem Fehler der Firmenanmeldung */
export const ssoError = (code: string) => (hasText(`sec.sso.${code}`) ? `sec.sso.${code}` : "sec.sso.SSO_REJECTED");
