import "./styles.scss";
import { FeatureFlags } from "@carbon/react";
import { ApiError, onStepUp, request } from "nexora/ui/service/Api";
import { takeInvite, takeDelivery, takeSignature, takeSso } from "nexora/ui/service/entry";
import { startMaintenance } from "nexora/ui/service/maintenance";
import type { Session } from "nexora/ui/model/types";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Overlays } from "./components/Overlays";
import { announce, confirmPerson, inform, ssoError } from "./lib/feedback";
import { t } from "./lib/i18n";
import Localization from "./lib/localization";
import { applyTheme, setSession } from "./lib/session";
import { EnrollPage, InvitePage, LoginPage } from "./pages/Entry";
import { DeliveryPage } from "./pages/Delivery";
import { PublicStatusPage } from "./pages/PublicStatus";
import { ReceiptLinkPage } from "./pages/ReceiptLink";
import { SignPage } from "./pages/Sign";
import { StatusMailPage } from "./pages/StatusMail";

/** Kundenportal: eigene Oberfläche für externe Benutzer. Sitzung und Schnittstelle teilt es mit der internen Anwendung. */
const show = (page: ReactNode) => { createRoot(document.getElementById("app")!).render(<FeatureFlags enableFocusWrapWithoutSentinels><ErrorBoundary>{page}<Overlays/></ErrorBoundary></FeatureFlags>); };

async function start() {
  let signedIn = false;
  try { signedIn = await open(); } finally { void startMaintenance(signedIn); }
}
/** Zeigt die passende Seite; true, wenn jemand angemeldet ist */
async function open(): Promise<boolean> {
  document.documentElement.lang = Localization.getLanguage();
  const token = takeInvite();
  if (token) { applyTheme("auto"); show(<InvitePage token={token}/>); return false; }
  const signing = takeSignature();
  if (signing) { applyTheme("auto"); show(<SignPage token={signing}/>); return false; }
  const delivery = takeDelivery();
  if (delivery) { applyTheme("auto"); show(<DeliveryPage token={delivery}/>); return false; }
  // Derselbe Tab öffnet einen solchen Link: Die Adresse ändert sich dann nur hinter dem #
  window.addEventListener("hashchange", () => { if (/^#\/(sign|delivery|status-page|status-mail|receipt)\/[\w-]{43}$/.test(window.location.hash)) window.location.reload(); });
  const status = /^#\/status-page\/([\w-]{43})$/.exec(window.location.hash);
  if (status) { applyTheme("auto"); show(<PublicStatusPage token={status[1]!}/>); return false; }
  if (/\/status$/.test(window.location.pathname)) { applyTheme("auto"); show(<PublicStatusPage token="main"/>); return false; }
  const mail = /^#\/status-mail\/([\w-]{43})$/.exec(window.location.hash);
  if (mail) { applyTheme("auto"); show(<StatusMailPage token={mail[1]!}/>); return false; }
  const bon = /^#\/receipt\/([\w-]{43})$/.exec(window.location.hash);
  if (bon) { applyTheme("auto"); show(<ReceiptLinkPage token={bon[1]!}/>); return false; }
  let session: Session;
  try { session = await request<Session>("GET", "/api/v1/me"); } catch (e) {
    applyTheme("auto");
    show(<LoginPage unavailable={!(e instanceof ApiError && e.status === 401)}/>);
    return false;
  }
  // Interne arbeiten in der Hauptanwendung
  if (!session.external && window.location.pathname.startsWith("/portal/")) { window.location.replace("/"); return false; }
  const returned = takeSso();
  Localization.setLanguage(session.language);
  document.documentElement.lang = session.language;
  applyTheme(session.theme);
  setSession(session);
  onStepUp(confirmPerson);
  show(session.mfaEnroll ? <EnrollPage/> : <App/>);
  if (returned === "confirmed") announce(t("sec.confirmed")); else if (returned) void inform(t(ssoError(returned)));
  return true;
}
void start();
