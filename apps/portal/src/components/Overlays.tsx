import { Button, Loading, Modal, ToastNotification } from "@carbon/react";
import { Password } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { leaveFor } from "nexora/ui/service/entry";
import { passkeysSupported, usePasskey as askPasskey, type PasskeyRequest } from "nexora/ui/service/passkey";
import { useEffect, useState, useSyncExternalStore } from "react";
import { closeToast, feedback, messageOf, showError, type Message } from "../lib/feedback";
import { t } from "../lib/i18n";
import { Note } from "./base";
import { Dialog, TextField } from "./form";
import { MaintenanceWait } from "./Maintenance";

function MessageBox({ message: m }: { message: Message }) {
  if (m.kind === "confirm") return <Dialog alert title={m.title} action={m.action} danger={m.danger} size="xs" onClose={() => { m.done(false); }} onAction={() => { m.done(true); }}><p>{m.text}</p></Dialog>;
  // Eine Schaltfläche genügt: alertdialog verlangt aber mehr als ein passives Fenster
  return <Modal open alert size="xs" modalHeading={m.title} aria-label={m.title} closeButtonLabel={t("por.closeDialog")} primaryButtonText="OK" onRequestSubmit={() => { m.done(true); }} onRequestClose={() => { m.done(false); }}>
    <p className="nx-prose">{m.text}</p>
  </Modal>;
}

interface Means { fresh: boolean; minutes: number; password: boolean; code: boolean; passkey: boolean; sso: { id: string; name: string }[] }
/** Erneute Bestätigung der Person vor heiklen Aktionen */
function Confirm({ done }: { done: (ok: boolean) => void }) {
  const [means, setMeans] = useState<Means>();
  const [pass, setPass] = useState(""), [code, setCode] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { request<Means>("GET", "/api/v1/me/confirm").then(setMeans).catch((e: unknown) => { showError(e); done(false); }); }, [done]);
  if (!means) return null;
  const send = async (body: () => Promise<object>) => {
    setBusy(true); setMessage("");
    try { await request("POST", "/api/v1/me/confirm", await body()); done(true); } catch (e) { setMessage(messageOf(e)); setCode(""); setBusy(false); }
  };
  const confirm = () => void send(() => Promise.resolve({ ...(pass ? { password: pass } : {}), ...(code.trim() ? { code: code.trim() } : {}) }));
  const company = async (id: string) => { try { leaveFor((await request<{ location: string }>("POST", "/api/v1/me/confirm/sso", { id })).location); } catch (e) { setMessage(messageOf(e)); } };
  const typed = means.password || means.code;
  return <Dialog title={t("sec.confirmTitle")} busy={busy} onClose={() => { done(false); }} {...(typed ? { action: t("sec.confirm"), onAction: confirm } : {})}>
    <p>{t("sec.confirmHint", [means.minutes])}</p>
    {message && <Note tone="error">{message}</Note>}
    {means.passkey && passkeysSupported() && <Button kind="tertiary" renderIcon={Password} onClick={() => void send(async () => ({ passkey: await askPasskey(await request<PasskeyRequest>("POST", "/api/v1/me/confirm/passkey")) }))}>{t("sec.usePasskey")}</Button>}
    {means.password && <TextField type="password" label={t("password")} required autoComplete="current-password" value={pass} onValue={setPass} onEnter={confirm}/>}
    {means.code && <TextField label={t("mfaCodeOrRecovery")} required autoComplete="one-time-code" maxLength={20} value={code} onValue={setCode} onEnter={confirm}/>}
    {means.sso.map((p) => <Button key={p.id} kind="tertiary" onClick={() => void company(p.id)}>{`${t("sec.continueWith")} ${p.name}`}</Button>)}
    {means.sso.length > 0 && <p>{t("sec.confirmReturn")}</p>}
  </Dialog>;
}

/** Meldungen, Rückfragen und Wartezustand der ganzen Anwendung; einmal ganz außen eingebaut. */
export function Overlays() {
  const { messages, toasts, busy, confirm } = useSyncExternalStore(feedback.subscribe, feedback.get);
  const [slow, setSlow] = useState(false);
  const waiting = busy > 0 && !confirm && !messages.length;
  // Erst nach kurzer Wartezeit abdunkeln, sonst flackert jede schnelle Aktion
  useEffect(() => {
    const timer = setTimeout(() => { setSlow(waiting); }, waiting ? 300 : 0);
    return () => { clearTimeout(timer); };
  }, [waiting]);
  return <>
    <MaintenanceWait/>
    {confirm && <Confirm done={confirm.done}/>}
    {messages.map((m) => <MessageBox key={m.id} message={m}/>)}
    {waiting && slow && <Loading description={t("por.loading")}/>}
    <div className="nx-toasts" aria-live="polite">{toasts.map((x) => <ToastNotification key={x.id} kind="success" lowContrast title={x.text} statusIconDescription="" aria-label={t("close")} onCloseButtonClick={() => { closeToast(x.id); }}/>)}</div>
  </>;
}
