import "./styles.scss";
import "./lib/texts";
import { FeatureFlags } from "@carbon/react";
import { ApiError, onStepUp, request } from "nexora/ui/service/Api";
import { takeSso } from "nexora/ui/service/entry";
import { startMaintenance } from "nexora/ui/service/maintenance";
import type { Session } from "nexora/ui/model/types";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "#portal/components/ErrorBoundary";
import { Overlays } from "#portal/components/Overlays";
import { announce, confirmPerson, inform, ssoError } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import Localization from "#portal/lib/localization";
import { applyTheme, may, setSession } from "#portal/lib/session";
import { EnrollPage, LoginPage } from "#portal/pages/Entry";
import { App, NoAccess } from "./App";
import { forgetLock } from "./components/Lock";
import { DisplayPage } from "./pages/Display";

/** Kasse für den Arbeitsplatz im Laden. Anmeldung und Rechte sind die der Mitarbeitenden, gebucht wird immer auf dem Server. */
const show = (page: ReactNode) => { createRoot(document.getElementById("app")!).render(<FeatureFlags enableFocusWrapWithoutSentinels><ErrorBoundary>{page}<Overlays/></ErrorBoundary></FeatureFlags>); };

async function open(): Promise<boolean> {
  document.documentElement.lang = Localization.getLanguage();
  let session: Session;
  try { session = await request<Session>("GET", "/api/v1/me"); } catch (e) {
    applyTheme("auto");
    forgetLock();
    show(<LoginPage unavailable={!(e instanceof ApiError && e.status === 401)}/>);
    return false;
  }
  const returned = takeSso();
  Localization.setLanguage(session.language);
  applyTheme(session.theme);
  setSession(session);
  onStepUp(confirmPerson);
  show(session.mfaEnroll ? <EnrollPage/> : session.external || !may("cash.sell") ? <NoAccess/> : window.location.hash === "#/display" ? <DisplayPage/> : <App/>);
  if (returned === "confirmed") announce(t("sec.confirmed")); else if (returned) void inform(t(ssoError(returned)));
  return true;
}
let signedIn = false;
void open().then((ok) => { signedIn = ok; }).finally(() => { void startMaintenance(signedIn); });
