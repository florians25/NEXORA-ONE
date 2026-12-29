import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { showError } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import type { Bon } from "../lib/api";

export function BonPaper({ bon }: { bon: Bon }) {
  return <div className="pos-bon">{bon.lines.map((l, i) => (l.rule ? <hr key={i}/> : l.space ? <div key={i} className="pos-gap"/>
    : l.qr ? <svg key={i} viewBox={`-2 -2 ${l.qr.size + 4} ${l.qr.size + 4}`} role="img" aria-label={t("pos.qr")}><path d={l.qr.path} shapeRendering="crispEdges"/></svg>
    : <div key={i} className={[l.bold && "pos-bold", l.big && "pos-big", l.center && "pos-center"].filter(Boolean).join(" ")}><span>{l.text}</span>{l.right && <span>{l.right}</span>}</div>))}</div>;
}

/** Druckt nur den Bon, 80 mm breit und so lang wie sein Inhalt. Startet der Browser mit --kiosk-printing, erscheint kein Druckfenster. */
export async function printBon(load: () => Promise<Bon>): Promise<void> {
  let bon: Bon;
  try { bon = await load(); } catch (e) { showError(e); return; }
  document.querySelector(".pos-print")?.remove();
  const paper = document.createElement("div"), sheet = new CSSStyleSheet(), before = document.adoptedStyleSheets, title = document.title;
  paper.className = "pos-print";
  document.body.append(paper);
  const root = createRoot(paper);
  flushSync(() => { root.render(<BonPaper bon={bon}/>); });
  sheet.replaceSync(`@page { size: 80mm ${Math.ceil(paper.offsetHeight / 96 * 25.4) + 8}mm; margin: 0; }`);
  document.adoptedStyleSheets = [...before, sheet];
  document.title = bon.title;
  window.addEventListener("afterprint", () => { document.adoptedStyleSheets = before; document.title = title; root.unmount(); paper.remove(); }, { once: true });
  window.print();
}

/** Bon ansehen und drucken */
export function BonView({ load, id }: { load: () => Promise<Bon>; id: string }) {
  const [bon, setBon] = useState<Bon>();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- geladen wird je Beleg, nicht je Zeichnung
  useEffect(() => { let on = true; load().then((b) => { if (on) setBon(b); }).catch(showError); return () => { on = false; }; }, [id]);
  return <div className="nx-stack">
    <Button kind="tertiary" renderIcon={Printer} disabled={!bon} onClick={() => void printBon(() => Promise.resolve(bon!))}>{t("pos.print")}</Button>
    <div className="pos-bon-frame" tabIndex={0} role="region" aria-label={t("pos.bon")} aria-busy={!bon}>{bon && <BonPaper bon={bon}/>}</div>
  </div>;
}
