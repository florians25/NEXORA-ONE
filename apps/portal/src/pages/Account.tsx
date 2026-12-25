import { request } from "nexora/ui/service/Api";
import type { Session } from "nexora/ui/model/types";
import { useState } from "react";
import { Card, Facts, Head, List, Page } from "../components/base";
import { Check, Choose } from "../components/form";
import { Security } from "../components/Security";
import { run } from "../lib/feedback";
import { roles } from "../lib/format";
import { lookup, t } from "../lib/i18n";
import { applyTheme, session } from "../lib/session";
import { usePage } from "../lib/usePage";

const P = "/api/v1/me/notification-preferences";
interface Preference { event: string; app: boolean; email: boolean; mailable: boolean }

export function AccountPage() {
  const me = session();
  const page = usePage(() => request<{ value: Preference[] }>("GET", P));
  const [theme, setTheme] = useState(me.theme);
  const look = async (value: string) => { me.theme = value as Session["theme"]; setTheme(me.theme); applyTheme(me.theme); await run(() => request("PATCH", "/api/v1/me", { theme: value })); };
  const language = async (value: string) => { if (await run(() => request("PATCH", "/api/v1/me", { language: value }))) window.location.reload(); };
  const tenant = async (tenantId: string) => { if (await run(() => request("POST", "/api/v1/auth/switch-tenant", { tenantId }))) window.location.href = window.location.pathname; };
  const save = async (p: Preference, value: Partial<Preference>) => {
    const next = { ...p, ...value };
    page.patch({ value: page.data!.value.map((x) => (x.event === p.event ? next : x)) });
    if (!(await run(() => request("PUT", `${P}/${p.event}`, { app: next.app, email: next.email })))) await page.reload();
  };
  return <Page page={page} narrow>{({ value }) => <>
    <Head title={t("por.title.profile")}/>
    <Card title={t("por.me")}>
      <Facts row items={[[t("por.name"), me.displayName], [t("email"), me.email], [t("por.roles"), roles(me.roles, me.roleNames)]]}/>
      <div className="nx-fields">
        <Choose label={t("language")} value={me.language} onValue={(v) => void language(v)} options={[{ id: "de", name: "Deutsch" }, { id: "en", name: "English" }]}/>
        <Choose label={t("theme")} value={theme} onValue={(v) => void look(v)} options={["auto", "light", "dark"].map((x) => ({ id: x, name: t(`theme.${x}`) }))}/>
        {me.tenants.length > 1 && <Choose label={t("por.provider")} value={me.tenant.id} onValue={(v) => void tenant(v)} options={me.tenants}/>}
      </div>
    </Card>
    <Security/>
    {value.length > 0 && <Card><List title={t("por.notifyMe")} items={value} tools={(p) => <><Check label={t("por.inPortal")} checked={p.app} onValue={(app) => void save(p, { app })}/>{p.mailable && <Check label={t("por.byEmail")} checked={p.email} onValue={(email) => void save(p, { email })}/>}</>}>{(p) => <strong>{lookup("comm.event.", p.event)}</strong>}</List></Card>}
  </>}</Page>;
}
