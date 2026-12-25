import type { Session } from "nexora/ui/model/types";

let current: Session | undefined;
export const setSession = (value: Session) => { current = value; };
/** Angemeldete Person; steht fest, bevor die erste Seite erscheint. */
export const session = (): Session => current!;
/** Blendet nur aus: Der Server prüft jedes Recht selbst. */
export const may = (permission: string) => session().permissions.includes(permission);
export const setTitle = (title: string) => { document.title = `${title} – ${session().tenant.name}`; };

const dark = window.matchMedia("(prefers-color-scheme: dark)");
/** Carbon-Farbwelten Gray 10 und Gray 100; „auto“ folgt dem Gerät, auch wenn es sich später ändert. */
export function applyTheme(theme: Session["theme"]) {
  const set = () => { document.documentElement.className = theme === "dark" || (theme === "auto" && dark.matches) ? "cds--g100" : "cds--g10"; };
  dark.onchange = theme === "auto" ? set : null;
  set();
}
