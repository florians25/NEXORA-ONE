import { Header, HeaderGlobalAction, HeaderGlobalBar, HeaderMenuButton, SideNav, SideNavItems, SideNavLink } from "@carbon/react";
import { Logout, Notification, Search, User } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { clearDrafts } from "nexora/ui/service/drafts";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LegalLinks } from "./LegalLinks";
import { MaintenanceStrip } from "./Maintenance";
import { AREAS } from "../lib/areas";
import { run } from "../lib/feedback";
import { t } from "../lib/i18n";
import { expectPage, focusTitle, pageReady } from "../lib/place";
import type { Route } from "../lib/routes";
import { may, session, setTitle } from "../lib/session";

let refresh = () => {};
/** Zähler der Glocke neu holen, nachdem etwas gelesen wurde */
export const refreshBell = () => { refresh(); };

async function signOut() {
  if (!(await run(() => request("POST", "/api/v1/auth/logout")))) return;
  clearDrafts();
  window.location.href = window.location.pathname;
}

/** Rahmen des Portals nach dem Carbon UI Shell: Kopf, Navigation links (schmale Geräte: hinter der Menüschaltfläche) und Hauptbereich. */
export function Frame({ route, children }: { route: Route; children: ReactNode }) {
  const { roles, tenant, partner, displayName } = session();
  const [unread, setUnread] = useState(0);
  const main = useRef<HTMLElement>(null);
  const place = `${route.name}/${route.id}`, shown = useRef(place);
  const areas = AREAS.filter((a) => (!a.permission || may(a.permission)) && (!a.role || roles.includes(a.role)));

  // Die Glocke ist Beiwerk: Fehler zeigt die Seite selbst
  const count = useCallback(() => { request<{ unread: number }>("GET", "/api/v1/notifications/unread").then((r) => { setUnread(r.unread); }).catch(() => undefined); }, []);
  useEffect(() => {
    refresh = count;
    // Verlängert die Sitzung nicht; ruht, solange die Seite im Hintergrund liegt
    const timer = setInterval(() => { if (!document.hidden) count(); }, 60_000);
    return () => { clearInterval(timer); };
  }, [count]);
  useEffect(() => { count(); }, [count, place]);
  useEffect(() => {
    // Einzelseiten setzen nach dem Laden einen genaueren Titel
    setTitle(t(`por.title.${route.name}`));
    // Beim ersten Aufruf und beim Filtern derselben Liste bleibt der Fokus, wo er ist
    if (shown.current === place) return;
    shown.current = place;
    window.scrollTo(0, 0);
    expectPage();
    pageReady();
  }, [place, route.name]);

  // Nicht mit HeaderContainer von Carbon: Der baut bei jeder Änderung hier den ganzen Inhalt neu auf, samt Verlust offener Eingaben
  const [isSideNavExpanded, setExpanded] = useState(false);
  const onClickSideNavExpand = () => { setExpanded((open) => !open); }, close = () => { setExpanded(false); };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("keydown", escape); };
  }, []);
  return <>
    <button type="button" className="nx-skip" onClick={() => { if (!focusTitle()) main.current?.focus(); }}>{t("por.skip")}</button>
    <Header aria-label={`${tenant.name} ${t("por.appTitle")}`} className="cds--g100">
      <HeaderMenuButton aria-label={t(isSideNavExpanded ? "por.closeMenu" : "por.openMenu")} onClick={onClickSideNavExpand} isActive={isSideNavExpanded} aria-expanded={isSideNavExpanded}/>
      <a href="#/" className="cds--header__name nx-brand"><img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="28" height="28"/><span className="nx-brand-text"><strong>{tenant.name}</strong><span>{partner?.name}</span></span></a>
      <HeaderGlobalBar>
        <a href="#/search" className="cds--header__action nx-tool" title={t("por.title.search")} aria-label={t("por.title.search")} aria-current={route.name === "search" ? "page" : undefined}><Search size={20}/></a>
        <a href="#/notifications" className="cds--header__action nx-tool" title={t("por.title.notifications")} aria-label={unread ? t("por.unread", [unread]) : t("por.title.notifications")} aria-current={route.name === "notifications" ? "page" : undefined}>
          <Notification size={20}/>{unread > 0 && <span className="nx-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
        </a>
        <a href="#/account" className="cds--header__action nx-tool nx-account" title={t("por.title.profile")} aria-label={`${t("por.title.profile")}: ${displayName}`} aria-current={route.name === "profile" ? "page" : undefined}><User size={20}/><span>{displayName}</span></a>
        <HeaderGlobalAction aria-label={t("signOut")} tooltipAlignment="end" onClick={() => void signOut()}><Logout size={20}/></HeaderGlobalAction>
      </HeaderGlobalBar>
    </Header>
    <SideNav aria-label={t("por.navigation")} expanded={isSideNavExpanded} onOverlayClick={close} onSideNavBlur={close}>
      <SideNavItems>
        {areas.map((a) => { const here = a.routes.includes(route.name); return <SideNavLink key={a.key} href={`#/${a.path}`} renderIcon={a.icon} large isActive={here} aria-current={here ? "page" : undefined} onClick={close}>{t(`por.nav.${a.key}`)}</SideNavLink>; })}
      </SideNavItems>
    </SideNav>
    <main ref={main} tabIndex={-1} className="cds--content nx-main"><MaintenanceStrip/>{children}<LegalLinks/></main>
  </>;
}
