import { Button } from "@carbon/react";
import { Copy, UserFollow } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { useState } from "react";
import { Actions, Card, Facts, Head, List, Meta, Muted, Page, Status } from "../components/base";
import { Check, Dialog, TextField } from "../components/form";
import { announce, confirmed, inform, run } from "../lib/feedback";
import { lookup, t } from "../lib/i18n";
import { useForm } from "../lib/useForm";
import { usePage } from "../lib/usePage";

const U = "/api/v1/portal/users";
const etag = (user: User) => ({ "If-Match": `W/"${user.version}"` });
interface User { id: string; email: string; displayName: string; roles: string[]; active: boolean; pending: boolean; self: boolean; version: number }
interface Role { key: string; name: string; text: string }
interface Link { inviteUrl: string; emailed: boolean }

/** Portalzugänge des eigenen Unternehmens; Grenzen und Schutz des letzten Kunden-Admins setzt der Server durch. */
export function UsersPage() {
  const page = usePage(async () => {
    const data = await request<{ roles: string[]; custom: { key: string; name: string; description: string }[]; value: User[] }>("GET", U);
    const role = (key: string): Role => { const own = data.custom.find((r) => r.key === key); return { key, name: own?.name ?? lookup("role.", key), text: own ? own.description : t(`por.role.${key}`) }; };
    return { value: data.value.map((u) => ({ ...u, roleText: u.roles.map((key) => role(key).name).join(", ") })), roles: data.roles.map(role) };
  });
  /** `true`: neuer Zugang */
  const [editing, setEditing] = useState<User | true>(), [link, setLink] = useState<Link>();
  const renew = async (u: User) => {
    if (await confirmed(t("por.newLinkConfirm", [u.displayName]), "OK")) await run(async () => { setLink(await request<Link>("POST", `${U}/${u.id}/invite`)); });
  };
  const lock = async (u: User) => {
    if (u.active && !(await confirmed(t("por.lockConfirm", [u.displayName]), t("por.lock"), true))) return;
    if (await run(() => request("PATCH", `${U}/${u.id}`, { active: !u.active }, etag(u)))) announce(t("por.saved"));
    await page.reload();
  };
  return <Page page={page}>{({ value, roles }) => <>
    <Head title={t("por.title.users")}><Button renderIcon={UserFollow} onClick={() => { setEditing(true); }}>{t("por.inviteUser")}</Button></Head>
    <p>{t("por.usersLead")}</p>
    <Card><List label={t("por.title.users")} items={value}>{(u) => <div className="nx-split"><span><strong>{u.self ? `${u.displayName} (${t("por.you")})` : u.displayName}</strong><span>{u.email}</span>
      <Meta><Muted>{u.roleText}</Muted><Status text={t(!u.active ? "por.user.locked" : u.pending ? "por.user.invited" : "por.user.active")} tone={!u.active ? "error" : u.pending ? "warning" : "success"}/></Meta></span>
      <Actions><Button size="md" kind="tertiary" aria-description={u.displayName} onClick={() => { setEditing(u); }}>{t("por.changeRoles")}</Button>
        {!u.self && u.active && <Button size="md" kind="tertiary" aria-description={u.displayName} onClick={() => void renew(u)}>{t("por.newLink")}</Button>}
        {!u.self && <Button size="md" kind="ghost" aria-description={u.displayName} onClick={() => void lock(u)}>{t(u.active ? "por.lock" : "por.unlock")}</Button>}</Actions></div>}</List></Card>
    <div className="nx-hint"><h2>{t("por.whatRoles")}</h2><Facts items={roles.map((r) => [r.name, r.text])}/></div>
    {editing && <UserDialog user={editing === true ? undefined : editing} roles={roles} onClose={() => { setEditing(undefined); }} onLink={setLink} reload={page.reload}/>}
    {link && <LinkDialog link={link} onClose={() => { setLink(undefined); }}/>}
  </>}</Page>;
}

function UserDialog({ user, roles, onClose, onLink, reload }: { user: User | undefined; roles: Role[]; onClose: () => void; onLink: (link: Link) => void; reload: () => Promise<void> }) {
  const form = useForm({ displayName: "", email: "", roles: user?.roles ?? ["customer_contact"] }), { displayName, email } = form.values;
  const submit = async () => {
    // Nur Rollen senden, die hier zur Wahl stehen
    const chosen = roles.map((r) => r.key).filter((key) => form.values.roles.includes(key));
    if (!user && form.missing(["displayName", "email"])) return;
    if (!chosen.length) { await inform(t("por.roleRequired")); return; }
    let link: Link | undefined;
    if (!(await form.submit(async () => {
      if (user) await request("PATCH", `${U}/${user.id}`, { roles: chosen }, etag(user));
      else link = await request<Link>("POST", U, { displayName, email, roles: chosen });
    }))) return;
    // Wer sich selbst die Verwaltung entzieht, braucht eine neue Navigation
    if (user?.self) { window.location.reload(); return; }
    onClose();
    announce(t(user ? "por.saved" : "por.invited"));
    await reload();
    if (link) onLink(link);
  };
  return <Dialog title={user ? t("por.rolesOf", [user.displayName]) : t("por.inviteUser")} action={t(user ? "save" : "por.inviteUser")} busy={form.busy} onClose={onClose} onAction={() => void submit()}>
    {!user && <><TextField {...form.bind("displayName")} label={t("por.name")} required maxLength={200}/><TextField {...form.bind("email")} type="email" label={t("email")} required maxLength={254}/></>}
    <fieldset className="cds--fieldset nx-stack"><legend className="cds--label">{t("por.roles")}</legend>{roles.map((r) => <div key={r.key}>
      <Check label={r.name} checked={form.values.roles.includes(r.key)} onValue={(on) => { form.set("roles", on ? [...form.values.roles, r.key] : form.values.roles.filter((x) => x !== r.key)); }}/><p className="nx-muted nx-indent">{r.text}</p></div>)}</fieldset>
  </Dialog>;
}

function LinkDialog({ link, onClose }: { link: Link; onClose: () => void }) {
  const copy = async () => { try { await navigator.clipboard.writeText(link.inviteUrl); announce(t("por.copied")); } catch { void inform(t("por.copyFailed")); } };
  return <Dialog title={t("por.inviteLink")} onClose={onClose}>
    <p>{t(link.emailed ? "por.linkEmailed" : "por.linkCopy")}</p>
    <TextField label={t("por.inviteLink")} value={link.inviteUrl} onValue={() => undefined} readOnly/>
    <Muted>{t("por.linkHint")}</Muted>
    <Actions><Button renderIcon={Copy} onClick={() => void copy()}>{t("por.copyLink")}</Button></Actions>
  </Dialog>;
}
