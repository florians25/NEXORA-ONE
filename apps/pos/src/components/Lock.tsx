import { Button } from "@carbon/react";
import { ApiError, request } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { Note } from "#portal/components/base";
import { Choose, Dialog, TextField } from "#portal/components/form";
import { announce, confirmed, messageOf, run } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import { session } from "#portal/lib/session";
import { useForm } from "#portal/lib/useForm";
import { api } from "../lib/api";
import { recall, remember } from "../lib/store";
import { Keypad } from "./Keypad";

// Die Sperre schützt die Oberfläche vor Fremden am Tresen; die Anmeldung läuft weiter. Nach fünf falschen Eingaben beendet der Server auch sie.
const LOCK = "locked", IDLE = "lockAfter", TIMES = ["0", "2", "5", "10", "30"];
export const isLocked = () => recall(LOCK, "") === session().id;
export const forgetLock = () => { remember(LOCK, null); };
export const signOut = () => run(() => request("POST", "/api/v1/auth/logout")).then((ok) => { if (ok) { forgetLock(); window.location.reload(); } });

/** Sperrzustand mit Taste F4 und Sperre nach Untätigkeit; ohne eigene PIN bittet er erst um eine */
export function useLock() {
  const [locked, setLocked] = useState(isLocked), [setup, setSetup] = useState(false);
  const lock = async (quiet = false) => {
    let ready = false;
    await run(async () => { ready = (await api.pin()).set; });
    if (ready) { remember(LOCK, session().id); setLocked(true); } else if (!quiet) setSetup(true);
  };
  useEffect(() => {
    let last = Date.now();
    const seen = () => { last = Date.now(); }, press = (e: KeyboardEvent) => { seen(); if (e.key === "F4" && !e.altKey && !e.ctrlKey) { e.preventDefault(); void lock(); } };
    const timer = setInterval(() => { const after = Number(recall(IDLE, "0")); if (after && !isLocked() && Date.now() - last > after * 60_000) { seen(); void lock(true); } }, 5000);
    // Ein zweites Fenster derselben Kasse sperrt und entsperrt mit
    const other = () => { setLocked(isLocked()); };
    window.addEventListener("keydown", press); window.addEventListener("pointerdown", seen); window.addEventListener("storage", other);
    return () => { clearInterval(timer); window.removeEventListener("keydown", press); window.removeEventListener("pointerdown", seen); window.removeEventListener("storage", other); };
  }, []);
  return { locked, lock, open: () => { forgetLock(); setLocked(false); }, setup, setSetup };
}

export function LockPage({ onOpen }: { onOpen: () => void }) {
  const [pin, setPin] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const enter = async () => {
    if (busy || !/^\d{4,8}$/.test(pin)) return;
    setBusy(true);
    try { await api.unlock(pin); onOpen(); return; } catch (e) {
      // Zu oft falsch oder Sitzung abgelaufen: Es geht nur mit neuer Anmeldung weiter
      if (e instanceof ApiError && (e.code === "CASH_PIN_BLOCKED" || e.status === 401)) { forgetLock(); window.location.reload(); return; }
      setMessage(messageOf(e)); setPin("");
    }
    setBusy(false);
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((v) => (v + e.key).slice(0, 8)); else if (e.key === "Backspace") setPin((v) => v.slice(0, -1)); else if (e.key === "Escape") setPin(""); else if (e.key === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) void enter();
    };
    window.addEventListener("keydown", press);
    return () => { window.removeEventListener("keydown", press); };
  });
  return <main className="pos-lock"><div className="pos-lock-box">
    <h1>{t("pos.locked")}</h1><p>{session().displayName}</p>
    <p className="pos-dots" role="status" aria-label={t("pos.pinEntered", [pin.length])}>{Array.from({ length: Math.max(4, pin.length) }, (_, i) => <span key={i} data-on={i < pin.length || undefined}/>)}</p>
    {message && <Note tone="error">{message}</Note>}
    <Keypad plain onDigit={(d) => { setMessage(""); setPin((v) => (v + d).slice(0, 8)); }} top={[{ id: "pinClear", label: "C", name: t("pos.key.clear"), press: () => { setPin(""); } }]}/>
    <Button id="unlock" size="xl" disabled={busy || pin.length < 4} onClick={() => void enter()}>{t("pos.unlock")}</Button>
    <Button kind="ghost" onClick={() => void signOut()}>{t("pos.otherPerson")}</Button>
  </div></main>;
}

/** Eigene PIN und Zeit bis zur Sperre */
export function PinDialog({ onClose, onSet }: { onClose: () => void; onSet?: (() => void) | undefined }) {
  const f = useForm({ pin: "", again: "" }), [known, setKnown] = useState<boolean>(), [idle, setIdle] = useState(() => String(recall(IDLE, "0")));
  useEffect(() => { void run(async () => { setKnown((await api.pin()).set); }); }, []);
  const save = () => {
    remember(IDLE, idle === "0" ? null : idle);
    if (known && !f.values.pin) { onClose(); return; }
    if (f.missing(["pin"])) return;
    if (!/^\d{4,8}$/.test(f.values.pin)) { f.fail("pin", t("pos.pinInvalid")); return; }
    if (f.values.pin !== f.values.again) { f.fail("again", t("pos.pinDiffers")); return; }
    void f.submit(async () => { await api.setPin(f.values.pin); announce(t("pos.pinSaved")); onClose(); onSet?.(); });
  };
  const remove = async () => { if (await confirmed(t("pos.pinRemoveAsk"), t("pos.pinRemove"), true)) await run(async () => { await api.dropPin(); remember(IDLE, null); onClose(); }); };
  return <Dialog title={t("pos.pinTitle")} busy={f.busy} onClose={onClose} action={t("pos.save")} onAction={save}>
    <p>{t(known ? "pos.pinKnown" : "pos.pinHint")}</p>
    <div className="pos-pair"><TextField id="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={8} label={t("pos.pinNew")} required={!known} {...f.bind("pin")}/><TextField id="pinAgain" type="password" inputMode="numeric" autoComplete="off" maxLength={8} label={t("pos.pinAgain")} required={!known} {...f.bind("again")} onEnter={save}/></div>
    <Choose label={t("pos.lockAfter")} options={TIMES.map((m) => ({ id: m, name: m === "0" ? t("pos.lockNever") : t("pos.minutes", [m]) }))} value={idle} onValue={setIdle}/>
    {known && <Button kind="danger--ghost" size="md" onClick={() => void remove()}>{t("pos.pinRemove")}</Button>}
  </Dialog>;
}
