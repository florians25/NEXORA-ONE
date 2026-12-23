import Theming from "sap/ui/core/Theming";
import type { Session } from "../model/types";

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

/** Helles oder dunkles Theme; „auto“ folgt dem Gerät, auch wenn es sich später ändert. */
export function applyTheme(theme: Session["theme"]) {
	const set = () => Theming.setTheme(theme === "dark" || (theme === "auto" && darkQuery.matches) ? "sap_fiori_3_dark" : "sap_fiori_3");
	darkQuery.onchange = theme === "auto" ? set : null;
	set();
}
