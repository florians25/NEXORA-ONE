import type IconTabBar from "sap/m/IconTabBar";
import type IconTabFilter from "sap/m/IconTabFilter";
import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import DocBase from "./DocBase";

export interface Tab { key: string; permission: string; fragment: string }

/**
 * Seite aus Registern: jedes Register ist ein Fragment, das nur mit dem passenden Recht geladen wird; Daten lädt allein das sichtbare.
 * @namespace nexora.web.controller
 */
export default abstract class DocTabs extends DocBase {
	protected abstract route: string;
	protected abstract tabs: Tab[];
	/** Lädt die Daten eines Registers in das Modell `d`; liefert true, solange eine Aufgabe im Hintergrund läuft. */
	protected abstract fetch(tab: string): Promise<boolean>;
	private ready: Promise<void>;
	private poll: ReturnType<typeof setTimeout>;

	protected start(data: object) {
		this.setJson("d", { tab: "", loading: true, ...data });
		this.ready = this.addTabs();
		this.onRoute(this.route, (_a, q) => void this.ready.then(() => {
			const open = this.tabs.filter((t) => this.may(t.permission)).map((t) => t.key);
			this.json("d").setProperty("/tab", open.includes(q.tab) ? q.tab : open[0]);
			return this.load();
		}));
	}
	private async addTabs() {
		const bar = this.byId("tabs") as IconTabBar;
		for (const t of this.tabs) if (this.may(t.permission)) bar.addItem(await this.loadFragment({ name: `nexora.web.fragment.${t.fragment}`, addToDependents: false }) as unknown as IconTabFilter);
	}
	protected tab() { return this.json("d").getProperty("/tab") as string; }
	protected set(values: object) { this.patch(this.json("d"), values); }
	protected async load(quiet = false) {
		clearTimeout(this.poll);
		const tab = this.tab();
		if (!quiet) this.json("d").setProperty("/loading", true);
		let busy = false;
		await this.run(async () => { busy = await this.fetch(tab); });
		this.json("d").setProperty("/loading", false);
		// Laufende Aufgaben nachladen, solange die Seite offen ist
		if (busy && tab === this.tab()) this.poll = setTimeout(() => { if (this.getView()?.getDomRef()?.getClientRects().length) void this.load(true); }, 3000);
	}
	/** Nach einem Dialog: Rückmeldung und neuer Stand */
	protected after(done: Promise<boolean>, message = "saved") { void done.then((ok) => { if (ok) { this.toast(message); void this.load(); } }); }
	onTab(event: IconTabBar$SelectEvent) { this.router().navTo(this.route, { "?query": { tab: event.getParameter("key")! } }); }
	onExit() { clearTimeout(this.poll); }
}
