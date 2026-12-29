import { useSyncExternalStore } from "react";

export interface Route { name: string; id: string; query: Record<string, string> }
/** Adressen wie bisher, damit Lesezeichen und Links aus E-Mails gültig bleiben. Erster Teil → [Liste, Einzelseite]. */
const ROUTES: Record<string, [string, string?]> = {
  "": ["home"], tickets: ["tickets", "ticket"], catalog: ["catalog", "service"], knowledge: ["knowledge", "article"], devices: ["devices", "device"], company: ["company"], repairs: ["repairs", "repair"],
  projects: ["projects", "project"], visits: ["visits", "visit"], account: ["profile"], users: ["users"], notifications: ["notifications"], quotes: ["quotes", "quote"], documents: ["documents"],
  status: ["status"], search: ["search"], report: ["report"], deliveries: ["deliveries"], invoices: ["invoices", "invoice"], contracts: ["contracts", "contract"],
};
export function parse(hash: string): Route {
  const [path = "", search = ""] = hash.replace(/^#\/?/, "").split("?", 2) as [string?, string?];
  const [area = "", id = "", ...rest] = path.split("/");
  const query = Object.fromEntries(new URLSearchParams(search));
  const known = Object.hasOwn(ROUTES, area) ? ROUTES[area]! : undefined;
  if (area === "tickets" && id === "new" && !rest.length) return { name: "ticketNew", id: "", query };
  const name = rest.length ? undefined : id ? known?.[1] : known?.[0];
  return name ? { name, id, query } : { name: "notFound", id: "", query: {} };
}

const listeners = new Set<() => void>();
const tell = () => { listeners.forEach((l) => l()); };
window.addEventListener("hashchange", tell);
let last = "", route = parse("");
function current(): Route {
  if (window.location.hash !== last) { last = window.location.hash; route = parse(last); }
  return route;
}
route = parse(window.location.hash); last = window.location.hash;
export const useRoute = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, current);

/** Adresse einer Seite; leere Werte entfallen */
export function href(path: string, query: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => !!e[1])).toString();
  return `#/${path}${search ? `?${search}` : ""}`;
}
export function go(path: string, query?: Record<string, string | undefined>, replace = false) {
  if (!replace) { window.location.hash = href(path, query); return; }
  window.history.replaceState(null, "", href(path, query));
  tell();
}
/** Bitte an das Team als vorbereitetes Anliegen; der Kunde prüft und sendet es selbst. */
export const askFor = (title: string) => { go("tickets/new", { type: "request", title: title.slice(0, 200) }); };
