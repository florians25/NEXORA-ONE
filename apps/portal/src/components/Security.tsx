import { Button } from "@carbon/react";
import { Copy, Edit, Password, TrashCan } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { leaveFor } from "nexora/ui/service/entry";
import { createPasskey, passkeysSupported, type PasskeyCreation } from "nexora/ui/service/passkey";
import { useCallback, useEffect, useState } from "react";
import { announce, confirmed, run, showError } from "../lib/feedback";
import { dateTime } from "../lib/format";
import { t } from "../lib/i18n";
import { useForm } from "../lib/useForm";
import { Card, List, Muted, Note, Status } from "./base";
import { Dialog, LongText, TextField } from "./form";

const ME = "/api/v1/me";
interface Setup { qrCode: string; secret: string }
interface Codes { codes: string[]; message: string }

/** Authenticator-App einrichten; danach erscheinen einmalig die Wiederherstellungscodes. */
export function useFactors(changed: () => void) {
  const [setup, setSetup] = useState<Setup>(), [codes, setCodes] = useState<Codes>(), [passkey, setPasskey] = useState<{ id?: string; name: string }>();
  return {
    showCodes: (list: string[], message: string) => { setCodes({ codes: list, message }); },
    start: () => run(async () => { setSetup(await request<Setup>("POST", `${ME}/mfa/setup`, {})); }),
    editPasskey: setPasskey,
    dialogs: <>
      {setup && <SetupDialog setup={setup} onClose={() => { setSetup(undefined); }} onDone={(list) => { setSetup(undefined); setCodes({ codes: list, message: "mfaDone" }); }}/>}
      {passkey && <PasskeyDialog passkey={passkey} onClose={() => { setPasskey(undefined); }} onDone={(list) => { setPasskey(undefined); if (list) setCodes({ codes: list, message: "sec.passkeyDone" }); else { announce(t("saved")); changed(); } }}/>}
      {codes && <CodesDialog {...codes} onClose={() => { setCodes(undefined); changed(); }}/>}
    </>,
  };
}
function SetupDialog({ setup, onClose, onDone }: { setup: Setup; onClose: () => void; onDone: (codes: string[]) => void }) {
  const form = useForm({ code: "" });
  const submit = async () => {
    let codes: string[] = [];
    if (await form.submit(async () => { codes = (await request<{ recoveryCodes: string[] }>("POST", `${ME}/mfa/activate`, form.values)).recoveryCodes; })) onDone(codes);
  };
  return <Dialog title={t("sec.totp")} action={t("sec.activate")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("mfaScanHint")}</p>
    <img src={setup.qrCode} alt={t("mfaQrAlt")} width="220" height="220"/>
    <TextField label={t("mfaSecret")} value={setup.secret} onValue={() => undefined} readOnly/>
    <TextField {...form.bind("code")} id="mfaCode" label={t("mfaCode")} required maxLength={10} autoComplete="one-time-code" onEnter={() => void submit()}/>
  </Dialog>;
}
function CodesDialog({ codes, message, onClose }: Codes & { onClose: () => void }) {
  const text = codes.join("\n");
  const copy = async () => { try { await navigator.clipboard.writeText(text); announce(t("copied")); } catch { announce(t("copyFailed")); } };
  return <Dialog title={t("recoveryCodes")} action={t("sec.codesKept")} cancel="" onClose={onClose} onAction={onClose}>
    <Note tone="success">{t(message)}</Note>
    <LongText label={t("recoveryCodes")} value={text} onValue={() => undefined} rows={10} readOnly/>
    <Button kind="tertiary" size="md" renderIcon={Copy} onClick={() => void copy()}>{t("sec.copyCodes")}</Button>
  </Dialog>;
}
function PasskeyDialog({ passkey: { id, name }, onClose, onDone }: { passkey: { id?: string; name: string }; onClose: () => void; onDone: (codes?: string[]) => void }) {
  const form = useForm({ name });
  const submit = async () => {
    if (form.missing(["name"])) return;
    let codes: string[] | undefined;
    if (await form.submit(async () => {
      if (id) { await request("PATCH", `${ME}/passkeys/${id}`, form.values); return; }
      const created = await createPasskey(await request<PasskeyCreation>("POST", `${ME}/passkeys/options`));
      codes = (await request<{ recoveryCodes?: string[] }>("POST", `${ME}/passkeys`, { ...created, ...form.values })).recoveryCodes;
    })) onDone(codes);
  };
  return <Dialog title={t(id ? "sec.passkeyRename" : "sec.passkeyAdd")} action={t(id ? "save" : "sec.continue")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    {!id && <p>{t("sec.passkeyAddHint")}</p>}
    <TextField {...form.bind("name")} label={t("sec.passkeyName")} required maxLength={60} placeholder={t("sec.passkeyExample")} onEnter={() => void submit()}/>
  </Dialog>;
}
function PasswordDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const form = useForm({ currentPassword: "", newPassword: "", repeat: "" });
  const submit = async () => {
    const { currentPassword, newPassword, repeat } = form.values;
    if (form.missing(["currentPassword", "newPassword", "repeat"])) return;
    if (newPassword !== repeat) { form.fail("repeat", t("passwordMismatch")); return; }
    if (await form.submit(() => request("POST", `${ME}/password`, { currentPassword, newPassword }))) onDone();
  };
  return <Dialog title={t("changePassword")} action={t("save")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    <p>{t("passwordRules")}</p>
    <TextField {...form.bind("currentPassword")} type="password" autoComplete="current-password" label={t("currentPassword")} required/>
    <TextField {...form.bind("newPassword")} type="password" autoComplete="new-password" label={t("newPassword")} required/>
    <TextField {...form.bind("repeat")} type="password" autoComplete="new-password" label={t("repeatPassword")} required onEnter={() => void submit()}/>
  </Dialog>;
}

interface Own {
  password: boolean; totp: boolean; recoveryCodes: number; deadline: string | null; mandatory: boolean; passkeys: { id: string; name: string; lastUsedAt: string | null; createdAt: string }[];
  providers: { id: string; name: string; linked: boolean; email: string | null }[]; devices: { id: string; name: string; app: string; lastUsedAt: string | null }[];
}
interface Login { id: string; device: string; lastSeenAt: string; createdAt: string; current: boolean }

/** Anmeldung und Sicherheit des eigenen Kontos */
export function Security() {
  const [own, setOwn] = useState<Own>(), [sessions, setSessions] = useState<Login[]>([]), [password, setPassword] = useState(false);
  const load = useCallback(async () => {
    try {
      const [list, security] = await Promise.all([request<{ value: Login[] }>("GET", `${ME}/sessions`), request<Own>("GET", `${ME}/security`)]);
      setSessions(list.value); setOwn(security);
    } catch (e) { showError(e); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const factors = useFactors(() => void load());
  if (!own) return null;

  /** Aktion ausführen und den Stand neu laden */
  const change = async (action: () => Promise<unknown>, done?: string) => { if (!(await run(action))) return; if (done) announce(t(done)); await load(); };
  const totp = async () => {
    if (!own.totp) { await factors.start(); return; }
    if (await confirmed(t("sec.totpOffConfirm"), t("mfaDisable"), true)) await change(() => request("POST", `${ME}/mfa/disable`, {}));
  };
  const renew = async () => {
    if (await confirmed(t("sec.codesConfirm"), t("sec.codesRenew"))) await run(async () => { factors.showCodes((await request<{ recoveryCodes: string[] }>("POST", `${ME}/mfa/recovery-codes`)).recoveryCodes, "sec.codesNew"); });
  };
  const provider = async (p: Own["providers"][number]) => {
    if (!p.linked) { await run(async () => { leaveFor((await request<{ location: string }>("POST", `${ME}/sso/${p.id}/link`)).location); }); return; }
    if (await confirmed(t("sec.unlinkConfirm", [p.name]), t("sec.unlink"), true)) await change(() => request("DELETE", `${ME}/sso/${p.id}`));
  };
  const remove = async (question: string, path: string) => { if (await confirmed(question, t("sec.remove"), true)) await change(() => request("DELETE", `${ME}/${path}`)); };
  const button = (text: string, action: () => void, id?: string) => <Button id={id} size="md" kind="tertiary" onClick={action}>{text}</Button>;
  const supported = passkeysSupported();
  const means = [
    { name: t("password"), text: t(own.password ? "sec.set" : "sec.notSet"), ok: own.password, tool: own.password && button(t("changePassword"), () => { setPassword(true); }, "changePassword") },
    { name: t("sec.totp"), text: t(own.totp ? "mfaOn" : "mfaOff"), ok: own.totp, tool: button(t(own.totp ? "sec.totpOff" : "sec.totpSetup"), () => void totp(), "mfaButton") },
    ...(own.totp || own.passkeys.length ? [{ name: t("recoveryCodes"), text: `${own.recoveryCodes} ${t("sec.codesLeft")}`, ok: own.recoveryCodes > 2, warn: true, tool: button(t("sec.codesRenew"), () => void renew(), "recoveryButton") }] : []),
  ];
  return <>
    <Card>
      {own.deadline ? <Note tone="warning">{`${t("sec.deadline")} ${dateTime(own.deadline)}`}</Note> : own.mandatory && <Note tone="info">{t("sec.mandatory")}</Note>}
      <List title={t("sec.signIn")} items={means} tools={(m) => m.tool}>{(m) => <><strong>{m.name}</strong><span><Status text={m.text} tone={m.ok ? "success" : "warn" in m ? "warning" : "none"}/></span></>}</List>
    </Card>
    <Card><List title={t("sec.passkeys")} action={<Button id="addPasskey" size="md" kind="tertiary" renderIcon={Password} disabled={!supported} onClick={() => { factors.editPasskey({ name: "" }); }}>{t("sec.passkeyAdd")}</Button>} items={own.passkeys} empty={t("sec.noPasskeys")}
      tools={(p) => <><Button size="md" kind="ghost" hasIconOnly renderIcon={Edit} iconDescription={`${t("sec.passkeyRename")}: ${p.name}`} tooltipPosition="left" onClick={() => { factors.editPasskey({ id: p.id, name: p.name }); }}/>
        <Button size="md" kind="ghost" hasIconOnly renderIcon={TrashCan} iconDescription={`${t("sec.remove")}: ${p.name}`} tooltipPosition="left" onClick={() => void remove(t("sec.passkeyRemoveConfirm", [p.name]), `passkeys/${p.id}`)}/></>}>
      {(p) => <><strong>{p.name}</strong><Muted>{`${t("sec.lastUsed")}: ${dateTime(p.lastUsedAt)} · ${t("sec.added")}: ${dateTime(p.createdAt)}`}</Muted></>}</List><Muted>{t(supported ? "sec.passkeysHint" : "sec.passkeysUnsupported")}</Muted></Card>
    {own.providers.length > 0 && <Card><List title={t("sec.companyAccounts")} items={own.providers} tools={(p) => button(t(p.linked ? "sec.unlink" : "sec.link"), () => void provider(p))}>{(p) => <><strong>{p.name}</strong><Muted>{p.linked ? p.email : t("sec.notLinked")}</Muted></>}</List></Card>}
    {own.devices.length > 0 && <Card><List title={t("sec.apps")} items={own.devices} tools={(d) => button(t("sec.disconnect"), () => void remove(t("sec.deviceRemoveConfirm", [d.name || "App"]), `devices/${d.id}`))}>{(d) => <><strong>{d.name || d.app}</strong><Muted>{`${d.app} · ${t("sec.lastUsed")}: ${dateTime(d.lastUsedAt)}`}</Muted></>}</List></Card>}
    <Card><List title={t("sessions")} action={<Button id="endOthers" size="md" kind="tertiary" disabled={sessions.length < 2} onClick={() => void change(() => request("POST", `${ME}/sessions/end-others`), "sec.othersEnded")}>{t("sec.endOthers")}</Button>} items={sessions}
      tools={(s) => (s.current ? <Status text={t("currentSession")} tone="success"/> : button(t("endSession"), () => void change(() => request("DELETE", `${ME}/sessions/${s.id}`))))}>
      {(s) => <><strong>{s.device}</strong><Muted>{`${t("lastSeen")}: ${dateTime(s.lastSeenAt)} · ${t("sec.since")}: ${dateTime(s.createdAt)}`}</Muted></>}</List></Card>
    {password && <PasswordDialog onClose={() => { setPassword(false); }} onDone={() => { setPassword(false); announce(t("passwordChanged")); void load(); }}/>}
    {factors.dialogs}
  </>;
}
