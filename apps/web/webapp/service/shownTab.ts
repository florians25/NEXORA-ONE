import type IconTabBar from "sap/m/IconTabBar";
import type IconTabFilter from "sap/m/IconTabFilter";
import type BaseController from "../controller/BaseController";

const KEY = "nexora.tabs";
const read = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>; } catch { return {}; } };
const watched = new WeakSet<IconTabBar>();
/** Reiter, mit dem eine Seite beginnt: bei Entwürfen `draft` (dort fehlt noch der Inhalt), sonst der zuletzt gewählte dieser Seitenart auf diesem Gerät, sonst der erste („Daten“). */
export function startTab(owner: BaseController, draft?: string): string {
	const tabs = owner.byId("tabs") as IconTabBar, page = owner.getView()!.getControllerName().split(".").pop()!;
	if (!watched.has(tabs)) {
		watched.add(tabs);
		tabs.attachSelect((event) => { try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [page]: event.getParameter("key") })); } catch { /* gesperrter Speicher: gilt nur jetzt */ } });
	}
	const items = (tabs.getItems() as IconTabFilter[]).filter((x) => x.getVisible()), chosen = draft ?? read()[page];
	return (items.find((x) => x.getKey() === chosen) ?? items[0]).getKey();
}
const last = new WeakMap<BaseController, string>();
/** Beim Neuladen bleibt der gewählte Reiter, ein anderer Datensatz beginnt mit `startTab`. */
export function shownTab(owner: BaseController, model: string, id: string, draft?: string): string {
	const start = startTab(owner, draft), same = last.get(owner) === id;
	last.set(owner, id);
	return same ? (owner.json(model).getProperty("/tab") as string | undefined) ?? start : start;
}
/** Weg eines Belegs für die Leiste im Kopf: alles vor `at` ist erledigt, danach offen; `skipped` nennt übersprungene Schritte. */
export function pathSteps(owner: BaseController, prefix: string, steps: string[], at: number, skipped: string[] = [], last = "current") {
	return steps.map((step, i) => ({ name: owner.text(`${prefix}${step}`), state: i === at ? last : i > at ? "open" : skipped.includes(step) ? "skipped" : "done" }));
}
