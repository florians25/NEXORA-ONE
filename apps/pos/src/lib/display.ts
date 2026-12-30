import { add } from "./money";
import type { Qr, Receipt } from "./api";

/** Was der zweite Bildschirm zeigt. Er läuft im selben Browser und bekommt nur Artikel, Preise und Summe, nie Kundendaten. */
export interface Shown {
  /** Betrag vor dem Nachlass; der Nachlass steht daneben */
  lines: { name: string; quantity: string; gross: string; discount: string }[]; total: string | null; discount: string; change: string | null; paid: boolean; /** Bon aufs Handy */ qr: Qr | null;
}
const NAME = "nexora.pos.display", channel = "BroadcastChannel" in window ? new BroadcastChannel(NAME) : null, blank: Shown = { lines: [], total: null, discount: "0.00", change: null, paid: false, qr: null };
let last = blank, paidId = "", timer: ReturnType<typeof setTimeout> | undefined;
const send = (next: Shown) => { clearTimeout(timer); last = next; channel?.postMessage(next); };
/** Der bezahlte Beleg bleibt stehen, bis der nächste Verkauf beginnt */
export const showCart = (lines: Shown["lines"], total: string | null, discount: string) => { if (!last.paid || lines.length) send({ ...blank, lines, total, discount }); };
export function showChange(r: Receipt) {
  paidId = r.id;
  send({ lines: r.lines.map((l) => ({ name: l.name, quantity: l.quantity, gross: add(l.gross, l.discount), discount: l.discount })), total: r.gross, discount: r.discount, change: r.change, paid: true, qr: null });
}
export const showQr = (id: string, qr: Qr) => { if (last.paid && paidId === id) send({ ...last, qr }); };
/** Zeit genug, den Code noch zu scannen, dann wieder die Begrüßung */
export const releaseChange = () => { clearTimeout(timer); timer = setTimeout(() => { if (last.paid) send(blank); }, 60_000); };
/** Ein frisch geöffnetes Anzeigefenster fragt nach dem Stand */
channel?.addEventListener("message", (e: MessageEvent<Shown | "hello">) => { if (e.data === "hello") channel.postMessage(last); });
export function listen(take: (s: Shown) => void): () => void {
  if (!("BroadcastChannel" in window)) return () => undefined;
  const own = new BroadcastChannel(NAME);
  own.onmessage = (e: MessageEvent<Shown | "hello">) => { if (e.data !== "hello") take(e.data); };
  own.postMessage("hello");
  return () => { own.close(); };
}
export const openDisplay = () => { window.open(`${window.location.pathname}#/display`, "nexora-pos-display", "popup,width=1024,height=768"); };
