import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { showError } from "#portal/lib/feedback";
import { t } from "#portal/lib/i18n";
import type { Bon, BonLine, Qr } from "../lib/api";

const Bars = ({ text, widths }: { text: string; widths: number[] }) => {
  let x = 0;
  const path = widths.map((w, i) => { const from = x; x += w; return i % 2 ? "" : `M${from} 0h${w}v1h${-w}z`; }).join("");
  return <div className="pos-code"><svg viewBox={`0 0 ${x} 1`} preserveAspectRatio="none" aria-hidden="true"><path d={path}/></svg><span>{text}</span></div>;
};
export const QrCode = ({ qr, label }: { qr: Qr; label: string }) => <svg viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`} role="img" aria-label={label}><path d={qr.path} shapeRendering="crispEdges"/></svg>;
const Row = ({ l }: { l: BonLine }) => {
  if (l.rule) return <hr className={l.double ? "pos-double" : undefined}/>;
  if (l.space) return <div className="pos-gap"/>;
  if (l.logo) return <img className="pos-logo" src={l.logo} alt=""/>;
  if (l.barcode) return <Bars {...l.barcode}/>;
  if (l.cells) return <div className={`pos-cells${l.bold ? " pos-bold" : ""}`}>{l.cells.map((c, i) => <span key={i}>{c}</span>)}</div>;
  if (l.qr) return <div className="pos-qr"><QrCode qr={l.qr} label={l.caption ?? t("pos.qr")}/>{l.caption && <span>{l.caption}</span>}</div>;
  return <div className={[l.bold && "pos-bold", l.big && "pos-big", l.center && "pos-center"].filter(Boolean).join(" ")}><span>{l.text}</span>{l.right && <span>{l.right}</span>}</div>;
};
export const BonPaper = ({ bon }: { bon: Bon }) => <div className="pos-bon">{bon.lines.map((l, i) => <Row key={i} l={l}/>)}</div>;

/** Druckt nur den Bon, 80 mm breit und so lang wie sein Inhalt. Startet der Browser mit --kiosk-printing, erscheint kein Druckfenster. Fertig ist er, wenn das Druckfenster zu ist. */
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
  await new Promise<void>((done) => {
    window.addEventListener("afterprint", () => { document.adoptedStyleSheets = before; document.title = title; root.unmount(); paper.remove(); done(); }, { once: true });
    window.print();
  });
}
/** Mehrere Papiere eines Vorgangs nacheinander */
export async function printAll(loads: (() => Promise<Bon>)[]): Promise<void> { for (const load of loads) await printBon(load); }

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
