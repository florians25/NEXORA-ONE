import { Button } from "@carbon/react";
import { Component, type ReactNode } from "react";
import { t } from "../lib/i18n";
import { Card } from "./base";

/** Fehlerseite statt leerem Bildschirm, wenn sich eine Seite nicht anzeigen lässt; Kopf und Menü bleiben bedienbar */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div className="nx-page nx-narrow"><Card><div className="nx-stack" role="alert"><h1>{t("por.err.title")}</h1><p>{t("por.err.text")}</p>
      <div className="nx-actions"><Button onClick={() => { window.location.reload(); }}>{t("por.mnt.reload")}</Button><Button kind="ghost" href="/portal/" onClick={() => { window.location.hash = "#/"; }}>{t("por.toHome")}</Button></div></div></Card></div>;
  }
}
