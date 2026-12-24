import opsFormatter, { tiles, type SystemState } from "../model/opsFormatter";
import { request } from "../service/Api";
import FinanceBase from "./FinanceBase";

/**
 * Systemzustand: Sicherung, zweiter Ort, Speicher, Aufgaben, Version und Störungen.
 * @namespace nexora.web.controller
 */
export default class System extends FinanceBase {
	of = opsFormatter;
	private poll: ReturnType<typeof setInterval>;

	onInit() {
		this.setJson("d", { loading: true, failed: false, tiles: [], open: [], past: [], jobs: [], mayJobs: this.may("tenant.write") });
		this.onRoute("system", () => {
			void this.load();
			clearInterval(this.poll);
			// Nur nachladen, solange die Seite zu sehen ist
			this.poll = setInterval(() => { if (!document.hidden && this.getView()?.getDomRef()?.getClientRects().length) void this.load(true); }, 60_000);
		});
	}
	async load(quiet = false) {
		const d = this.json("d");
		if (!quiet) d.setProperty("/loading", true);
		const ok = await this.run(async () => {
			const s = await request<SystemState>("GET", "/api/v1/system");
			this.patch(d, { ...s, tiles: tiles(this, s), open: s.alerts.filter((a) => !a.resolvedAt), past: s.alerts.filter((a) => a.resolvedAt) });
		});
		this.patch(d, { loading: false, failed: !ok });
	}
	onRefresh() { void this.load(); }
	onJobs() { this.router().navTo("communication", { tab: "jobs" }); }
	onExit() { clearInterval(this.poll); }
}
