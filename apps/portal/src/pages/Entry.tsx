import { Button } from "@carbon/react";
import { Building, MobileCheck, Password } from "@carbon/icons-react";
import { ApiError, request } from "nexora/ui/service/Api";
import { takeSso } from "nexora/ui/service/entry";
import { passkeysSupported, usePasskey as askPasskey, type PasskeyRequest } from "nexora/ui/service/passkey";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Note } from "../components/base";
import { TextField } from "../components/form";
import { LegalLinks } from "../components/LegalLinks";
import { useFactors } from "../components/Security";
import { MaintenanceStrip } from "../components/Maintenance";
import { inform, messageOf, run, ssoError } from "../lib/feedback";
import { t } from "../lib/i18n";

const A = "/api/v1/auth";
/** Seiten vor der Anmeldung: Anmelden, Einladung annehmen, zweiten Faktor einrichten */
const Box = ({ children }: { children: ReactNode }) => <main className="nx-entry"><div className="nx-entry-box nx-stack"><div className="nx-entry-head"><img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="48" height="48"/><h1>{t("por.appTitle")}</h1></div><MaintenanceStrip/>{children}<LegalLinks/></div></main>;

interface Factor { code: boolean; passkey: boolean; request?: PasskeyRequest }

/** Anmeldung mit Passwort und zweitem Faktor, mit Passkey oder über das Firmenkonto. */
export function LoginPage({ unavailable }: { unavailable: boolean }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [code, setCode] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [factor, setFactor] = useState<Factor>(), [company, setCompany] = useState(false), [sso, setSso] = useState(false), [info, setInfo] = useState("");
  /** offene Aufforderung an den Passkey; jede gilt einmal */
  const pending = useRef<PasskeyRequest>(undefined);
  const ask = (f: Factor) => { pending.current = f.request; setFactor(f); setTimeout(() => document.getElementById("login--code")?.focus()); };

  useEffect(() => {
    const returned = takeSso();
    void (async () => {
      try {
        if (returned === "MFA_REQUIRED") { setCompany(true); ask(await request<Factor>("POST", `${A}/sso/pending`)); } else if (returned) setMessage(t(ssoError(returned)));
        setSso((await request<{ sso: boolean }>("GET", `${A}/methods`)).sso);
      } catch (e) { if (returned) setMessage(messageOf(e)); }
    })();
  }, []);
  /** Führt einen Schritt aus; gelingt er, lädt die Seite mit der neuen Sitzung. */
  const attempt = async (step: () => Promise<unknown>) => {
    setBusy(true); setMessage("");
    try { await step(); window.location.reload(); } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.code === "MFA_REQUIRED") ask(e.data.factor as Factor); else setMessage(messageOf(e));
    }
  };
  const login = () => {
    if (company) void attempt(() => request("POST", `${A}/sso/complete`, { code }));
    else if (!email || !password) setMessage(t("loginIncomplete"));
    else void attempt(() => request("POST", `${A}/login`, { email, password, ...(code ? { code } : {}) }));
  };
  const renew = async (): Promise<PasskeyRequest> => {
    if (company) return (await request<Factor>("POST", `${A}/sso/pending`)).request!;
    try { await request("POST", `${A}/login`, { email, password }); } catch (e) {
      const open = e instanceof ApiError && e.code === "MFA_REQUIRED" ? (e.data.factor as Factor).request : undefined;
      if (open) return open;
      throw e;
    }
    throw new ApiError(400, "PASSKEY_ABORTED", "PASSKEY_ABORTED");
  };
  const passkey = () => void attempt(async () => {
    if (!factor) return request("POST", `${A}/passkey`, await askPasskey(await request<PasskeyRequest>("POST", `${A}/passkey/options`)));
    const open = pending.current ?? await renew();
    pending.current = undefined;
    const answer = await askPasskey(open);
    return company ? request("POST", `${A}/sso/complete`, { passkey: answer }) : request("POST", `${A}/login`, { email, password, passkey: answer });
  });
  /** Einmal-Link für ein neues Passwort an die eingetragene Adresse */
  const forgot = async () => {
    setInfo(""); setMessage(email ? "" : t("sec.companyNeedsEmail"));
    if (!email) { document.getElementById("login--email")?.focus(); return; }
    try { await request("POST", `${A}/forgot`, { email }); setInfo(t("forgotSent")); } catch (e) { setMessage(messageOf(e)); }
  };
  const viaCompany = async () => {
    if (!email) { setMessage(t("sec.companyNeedsEmail")); document.getElementById("login--email")?.focus(); return; }
    setMessage("");
    try { window.location.assign((await request<{ location: string }>("POST", `${A}/sso/lookup`, { email })).location); } catch (e) { setMessage(messageOf(e)); }
  };
  return <Box>
    {unavailable && <Note tone="error">{t("serviceUnavailable")}</Note>}
    {message && <Note tone="error">{message}</Note>}
    {info && <Note tone="info">{info}</Note>}
    {company && <Note tone="info">{t("sec.companyFactor")}</Note>}
    {!factor && !company && <><TextField id="login--email" type="email" autoComplete="username" label={t("email")} required value={email} onValue={setEmail} onEnter={login}/><TextField id="login--password" type="password" autoComplete="current-password" label={t("password")} required value={password} onValue={setPassword} onEnter={login}/></>}
    {factor && <TextField id="login--code" label={t("mfaCodeOrRecovery")} required autoComplete="one-time-code" maxLength={20} value={code} onValue={setCode} onEnter={login}/>}
    <Button className="nx-wide" disabled={busy} onClick={login}>{t("signIn")}</Button>
    {passkeysSupported() && (!factor || factor.passkey) && <Button kind="tertiary" className="nx-wide" renderIcon={Password} onClick={passkey}>{t("sec.usePasskey")}</Button>}
    {sso && !factor && <Button kind="tertiary" className="nx-wide" renderIcon={Building} onClick={() => void viaCompany()}>{t("sec.useCompany")}</Button>}
    {!factor && !company && <Button kind="ghost" className="nx-wide" onClick={() => void forgot()}>{t("forgot")}</Button>}
    <p className="nx-muted">{t("por.forgotHint")}</p>
  </Box>;
}

export function InvitePage({ token }: { token: string }) {
  const [password, setPassword] = useState(""), [repeat, setRepeat] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [providers, setProviders] = useState<{ id: string; name: string }[]>([]);
  // Ist der Link ungültig, sagt es die Antwort beim Absenden
  useEffect(() => { request<{ value: { id: string; name: string }[] }>("POST", `${A}/sso/invite`, { token }).then(({ value }) => { setProviders(value); }).catch(() => undefined); }, [token]);
  const submit = async () => {
    if (password !== repeat) { setMessage(t("passwordMismatch")); return; }
    setBusy(true); setMessage("");
    try { await request("POST", `${A}/accept-invite`, { token, password }); void inform(t("passwordSet")).then(() => { window.location.reload(); }); } catch (e) { setMessage(messageOf(e)); }
    setBusy(false);
  };
  /** Einladung ohne Passwort über das Firmenkonto annehmen */
  const viaCompany = async (id: string) => { setMessage(""); try { window.location.assign((await request<{ location: string }>("POST", `${A}/sso/${id}/invite`, { token })).location); } catch (e) { setMessage(messageOf(e)); } };
  return <Box>
    <h2>{t("setPassword")}</h2>
    <p>{t("passwordRules")}</p>
    {message && <Note tone="error">{message}</Note>}
    <TextField type="password" autoComplete="new-password" label={t("newPassword")} required value={password} onValue={setPassword}/>
    <TextField type="password" autoComplete="new-password" label={t("repeatPassword")} required value={repeat} onValue={setRepeat} onEnter={() => void submit()}/>
    <Button className="nx-wide" disabled={busy} onClick={() => void submit()}>{t("setPassword")}</Button>
    {providers.map((p) => <Button key={p.id} kind="tertiary" className="nx-wide" renderIcon={Building} onClick={() => void viaCompany(p.id)}>{`${t("sec.continueWith")} ${p.name}`}</Button>)}
  </Box>;
}

/** Nur noch die Einrichtung eines zweiten Faktors ist möglich: Die Übergangsfrist ist abgelaufen. */
export function EnrollPage() {
  // Sind die Wiederherstellungscodes gesehen, geht es zur Anwendung weiter
  const factors = useFactors(() => { window.location.reload(); });
  const logout = async () => { if (await run(() => request("POST", `${A}/logout`))) window.location.reload(); };
  return <Box>
    <h2>{t("sec.enrollTitle")}</h2>
    <p>{t("sec.enrollHint")}</p>
    <Button className="nx-wide" renderIcon={MobileCheck} onClick={() => void factors.start()}>{t("sec.totpSetup")}</Button>
    {passkeysSupported() && <Button kind="tertiary" className="nx-wide" renderIcon={Password} onClick={() => { factors.editPasskey({ name: "" }); }}>{t("sec.passkeyAdd")}</Button>}
    <Button kind="ghost" className="nx-wide" onClick={() => void logout()}>{t("signOut")}</Button>
    {factors.dialogs}
  </Box>;
}
