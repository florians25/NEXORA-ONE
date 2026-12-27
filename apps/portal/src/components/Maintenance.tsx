import { ActionableNotification, ComposedModal, InlineNotification, Loading, ModalBody, ModalHeader } from "@carbon/react";
import { maintenance, maintenanceTime, subscribeMaintenance } from "nexora/ui/service/maintenance";
import { useSyncExternalStore } from "react";
import { t } from "../lib/i18n";
import Localization from "../lib/localization";

const useMaintenance = () => useSyncExternalStore(subscribeMaintenance, maintenance);

/** Gelbe Warnleiste vor einer Wartung; nach einem Update die Bitte, neu zu laden */
export function MaintenanceStrip() {
  const m = useMaintenance();
  if (m.state === "updated") return <ActionableNotification inline lowContrast hideCloseButton hasFocus={false} kind="info" role="status" subtitle={t("por.mnt.updated")} statusIconDescription="" actionButtonLabel={t("por.mnt.reload")} onActionButtonClick={() => { window.location.reload(); }} className="nx-maintenance"/>;
  if (m.state !== "planned") return null;
  const text = m.at ? t("por.mnt.planned", [maintenanceTime(m.at, Localization.getLanguage())]) : t("por.mnt.soon");
  return <InlineNotification kind="warning" lowContrast hideCloseButton subtitle={[text, m.text].filter(Boolean).join(" ")} statusIconDescription="" className="nx-maintenance"/>;
}

/** Wartefenster, solange die Wartung läuft; Eingaben auf der Seite dahinter bleiben stehen */
export function MaintenanceWait() {
  const { state } = useMaintenance();
  if (state !== "now" && state !== "down") return null;
  const name = state === "down" ? "por.mnt.down" : "por.mnt.now";
  return <ComposedModal open size="xs" preventCloseOnClickOutside aria-label={t(name)} onClose={() => false}>
    <ModalHeader title={t(name)} className="nx-no-close"/>
    <ModalBody tabIndex={0}><div className="nx-wait"><Loading small withOverlay={false} description={t("por.loading")}/><p>{t(`${name}Text`)}</p></div></ModalBody>
  </ComposedModal>;
}
