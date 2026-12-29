import type { MouseEvent, ReactNode } from "react";
import { t } from "#portal/lib/i18n";

export interface FunctionKey { id: string; label: string; name?: string; icon?: ReactNode; disabled?: boolean; press: () => void }
const DIGITS = ["7", "8", "9", "4", "5", "6", "1", "2", "3", "0", "00", ","];
/** Der Zeiger nimmt dem Suchfeld den Fokus nicht weg, damit der Scanner immer dorthin schreibt */
export const stay = (e: MouseEvent) => { e.preventDefault(); };
const Key = ({ k }: { k: FunctionKey }) => <button type="button" id={k.id} className="pos-key pos-key-fn" aria-label={k.name} title={k.name} disabled={k.disabled} onMouseDown={stay} onClick={k.press}>{k.icon}{k.label}</button>;

/** Ziffernblock wie an einer Ladenkasse: oben und rechts Funktionstasten, dazwischen die Ziffern */
export function Keypad({ onDigit, top = [], side = [] }: { onDigit: (key: string) => void; top?: FunctionKey[]; side?: FunctionKey[] }) {
  return <div className={`pos-keypad${side.length ? " pos-keypad-wide" : ""}`} role="group" aria-label={t("pos.keypad")}>
    {top.map((k) => <Key key={k.id} k={k}/>)}
    {[0, 1, 2, 3].flatMap((row) => [
      ...DIGITS.slice(row * 3, row * 3 + 3).map((d) => <button key={d} type="button" className="pos-key" aria-label={d === "," ? t("pos.key.comma") : undefined} onMouseDown={stay} onClick={() => { onDigit(d); }}>{d}</button>),
      ...(side[row] ? [<Key key={side[row].id} k={side[row]}/>] : []),
    ])}
  </div>;
}
