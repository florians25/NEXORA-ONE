import type { Button$PressEvent } from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import InvisibleMessage from "sap/ui/core/InvisibleMessage";
import { InvisibleMessageMode } from "sap/ui/core/library";
import JSONModel from "sap/ui/model/json/JSONModel";
import { request } from "../service/Api";
import type BaseController from "./BaseController";

const FAST = 3_000, IDLE = 300_000;
interface Incoming { id: string; number: string; name: string; contact: string }

/** Baustein der Kopfleiste: klingelnder Anruf und Wählen über die Telefonanlage. Ohne Anlage bleiben Rufnummern gewöhnliche Links. */
export default class PhoneLine {
	private host: BaseController;
	private model = new JSONModel({ text: "", label: "" });
	private timer: ReturnType<typeof setTimeout> | undefined;
	private current: Incoming | undefined;
	private dials = false;

	constructor(host: BaseController) { this.host = host; }

	start() {
		this.host.getOwnerComponent()!.setModel(this.model, "phone");
		if (!this.host.session().permissions.includes("ticket.internal")) return;
		document.addEventListener("click", this.onLink, true);
		document.addEventListener("visibilitychange", () => { if (!document.hidden) void this.poll(); });
		void this.poll();
	}
	private async poll() {
		clearTimeout(this.timer);
		let enabled: boolean;
		try {
			const state = await request<{ enabled: boolean; dial: boolean; value: Incoming[] }>("GET", "/api/v1/desk/incoming");
			enabled = state.enabled;
			this.dials = state.dial;
			this.show(state.value);
		} catch { enabled = !!this.current || this.dials; /* Die nächste bewusste Aktion meldet eine fehlende Verbindung */ }
		clearTimeout(this.timer);
		if (!document.hidden) this.timer = setTimeout(() => void this.poll(), enabled ? FAST : IDLE);
	}
	private show(calls: Incoming[]) {
		const call = calls[0], before = this.current?.id;
		this.current = call;
		const who = call ? call.name || call.number || this.host.text("ph.unknown") : "", more = calls.length > 1 ? ` +${calls.length - 1}` : "";
		this.model.setData({ text: call ? who + more : "", label: call ? this.host.text("ph.take", [[who, call.contact].filter(Boolean).join(", ") + more]) : "" });
		if (call && call.id !== before) InvisibleMessage.getInstance().announce(this.host.text("ph.incoming", [who]), InvisibleMessageMode.Assertive);
	}
	onTake = async (_event: Button$PressEvent) => {
		const call = this.current;
		if (!call) return;
		await this.host.run(async () => {
			await request("POST", `/api/v1/desk/incoming/${call.id}/take`);
			this.host.router().navTo("desk", { "?query": { number: call.number || "?" } });
		});
		await this.poll();
	};
	private readonly onLink = (event: MouseEvent) => {
		const link = (event.target as Element | null)?.closest?.("a[href^='tel:']");
		if (!link || !this.dials || event.ctrlKey || event.metaKey || event.shiftKey) return;
		event.preventDefault();
		const number = decodeURIComponent(link.getAttribute("href")!.slice(4));
		void this.host.run(async () => {
			const { extension } = await request<{ extension: string }>("POST", "/api/v1/desk/dial", { number });
			MessageToast.show(this.host.text("ph.dialling", [extension]), { duration: 6000 });
		});
	};
}
