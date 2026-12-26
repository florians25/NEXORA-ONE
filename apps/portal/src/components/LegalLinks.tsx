import { Link } from "@carbon/react";
import { request } from "nexora/ui/service/Api";
import { useEffect, useState } from "react";
import { t } from "../lib/i18n";

interface Links { imprintUrl: string | null; privacyUrl: string | null }
/** Impressum und Datenschutzhinweise des Betreibers, erreichbar auch ohne Anmeldung; ohne hinterlegte Adresse erscheint nichts. */
export function LegalLinks() {
  const [links, setLinks] = useState<Links>();
  useEffect(() => { request<Links>("GET", "/api/v1/auth/methods").then(setLinks, () => undefined); }, []);
  if (!links?.imprintUrl && !links?.privacyUrl) return null;
  return <footer className="nx-legal">
    {links.imprintUrl && <Link href={links.imprintUrl} target="_blank" rel="noopener noreferrer">{t("por.imprint")}</Link>}
    {links.privacyUrl && <Link href={links.privacyUrl} target="_blank" rel="noopener noreferrer">{t("por.privacy")}</Link>}
  </footer>;
}
