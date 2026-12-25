import { Button } from "@carbon/react";
import { request } from "nexora/ui/service/Api";
import { Card, Head, List, Page, Status } from "../components/base";
import { Show } from "../components/form";
import { refreshBell } from "../components/Frame";
import { run } from "../lib/feedback";
import { notice, noticeTitle } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { usePage, type PageProps } from "../lib/usePage";

const N = "/api/v1/notifications";
interface Notice { id: string; event: string; ticketId: string | null; readAt: string | null; createdAt: string; data?: Record<string, string> }
/** Seite, um die es in der Benachrichtigung geht */
function target({ event, ticketId, data }: Notice) {
  const id = data?.route?.split("/")[1];
  return ticketId ? `tickets/${ticketId}` : data?.route === "status" ? "status" : event === "visit" ? `visits/${id}` : event === "repair_update" ? `repairs/${id}` : event === "security" ? "account" : undefined;
}

export function NotificationsPage({ query }: PageProps) {
  const filter = query.filter === "unread" ? "unread" : "all";
  const page = usePage(() => request<{ value: Notice[]; unread: number }>("GET", `${N}?limit=100${filter === "unread" ? "&unread=true" : ""}`), { key: filter });
  const read = async (body: object) => { const ok = await run(() => request("POST", `${N}/read`, body)); refreshBell(); return ok; };
  const open = async (n: Notice) => {
    if (!n.readAt && !(await read({ ids: [n.id] }))) return;
    const path = target(n);
    if (path) go(path); else await page.reload();
  };
  return <Page page={page} narrow>{({ value, unread }) => <>
    <Head title={t("por.title.notifications")}><Button kind="tertiary" disabled={!unread} onClick={() => void read({}).then(page.reload)}>{t("por.readAll")}</Button></Head>
    <Show value={filter} onValue={(v) => { go("notifications", { filter: v === "unread" ? v : "" }, true); }} options={[{ id: "all", name: t("por.show.all") }, { id: "unread", name: t("por.show.unread") }]}/>
    <Card><List label={t("por.title.notifications")} items={value} empty={t("por.noNotices")}>{(n) => <button type="button" className="nx-notice" onClick={() => void open(n)}>
      <strong>{noticeTitle(n.data)}</strong><span>{notice(n.event, n.data, n.createdAt)}</span>{!n.readAt && <Status text={t("por.unreadOne")} tone="info"/>}</button>}</List></Card>
    <a className="cds--link" href="#/account">{t("por.notifySettings")}</a>
  </>}</Page>;
}
