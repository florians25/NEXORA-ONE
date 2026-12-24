import type { Button$PressEvent } from "sap/m/Button";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import type ResponsivePopover from "sap/m/ResponsivePopover";
import type UIComponent from "sap/ui/core/UIComponent";
import type JSONModel from "sap/ui/model/json/JSONModel";
import orderFormatter from "../model/orderFormatter";
import { request } from "../service/Api";
import { bookingTargets, targetOf } from "../service/bookingTargets";
import Timer from "../service/Timer";
import type BaseController from "./BaseController";
import { toInstant, toLocal } from "./RecordDialog";

interface OpenOrder { id: string; number: string; title: string; partner: string }

/** Bedienfeld des Timers in der Kopfleiste; lädt sein Fragment erst beim ersten Öffnen. */
export default class TimerPanel {
	of = orderFormatter;
	private owner: BaseController;
	private timer: Timer;
	private popover: Promise<ResponsivePopover> | undefined;

	constructor(owner: BaseController) {
		this.owner = owner;
		this.timer = Timer.of(owner.getOwnerComponent() as UIComponent);
		void this.timer.refresh().catch(() => undefined);
	}
	getOwnerComponent() { return this.owner.getOwnerComponent(); }
	private form() { return this.owner.json("timerForm") as JSONModel; }

	async open(button: Control) {
		await this.owner.run(async () => {
			const [mine, activities, , targets] = await Promise.all([
				request<{ appointments: { orderId: string; number: string; title: string; partner: string; orderStatus: string }[]; open: OpenOrder[] }>("GET", "/api/v1/my-day"),
				this.timer.activities(), this.timer.refresh(), bookingTargets((key) => this.owner.text(key))
			]);
			const orders = new Map<string, OpenOrder>();
			for (const a of mine.appointments) if (!["completed", "closed", "cancelled"].includes(a.orderStatus)) orders.set(a.orderId, { ...a, id: a.orderId });
			for (const o of mine.open) orders.set(o.id, o);
			const active = this.timer.active();
			this.owner.setJson("timerForm", {
				orders: [{ key: "", text: this.owner.text("time.internal") }, ...[...orders.values()].map((o) => ({ key: o.id, text: `${o.number} ${o.title} · ${o.partner}` })), ...targets],
				activities, orderId: "", activityTypeId: active?.activityTypeId ?? await this.timer.defaultActivity(false), description: active?.description ?? "", end: toLocal(active?.segmentStartedAt ?? Date.now()), nextOrderId: ""
			});
			this.popover ??= Fragment.load({ name: "nexora.web.fragment.TimerPanel", controller: this as object as never, id: this.owner.getView()!.createId("timerPanel") }) as Promise<ResponsivePopover>;
			const popover = await this.popover;
			this.owner.getView()!.addDependent(popover);
			popover.openBy(button);
		});
	}
	private async close() { (await this.popover!).close(); }
	private act(action: () => Promise<unknown>, close = false) { void this.owner.run(async () => { await action(); if (close) await this.close(); }); }

	/** Bei Auftragswahl eine passende Leistungsart vorschlagen */
	onOrderChange() { void this.timer.defaultActivity(!!this.form().getProperty("/orderId") && !String(this.form().getProperty("/orderId")).startsWith("center:")).then((id) => this.form().setProperty("/activityTypeId", id)); }
	onStart(event: Button$PressEvent) {
		const f = this.form().getData() as Record<string, string>;
		const kind = event.getSource().data("kind") as "work" | "travel";
		this.act(() => this.timer.start({ ...targetOf(f.orderId), activityTypeId: f.activityTypeId, kind, description: f.description }), true);
	}
	onPause() { this.act(() => (this.timer.active()?.paused ? this.timer.resume() : this.timer.pause())); }
	onStop() { this.act(() => this.timer.stop({ description: this.form().getProperty("/description") as string }), true); }
	onStopAt() { this.act(() => this.timer.stop({ occurredAt: toInstant(this.form().getProperty("/end")), description: this.form().getProperty("/description") as string }), true); }
	/** Anfahrt ↔ Arbeit am selben Auftrag */
	onToggleKind() {
		const a = this.timer.active()!;
		this.act(() => this.timer.start({ ...(a.orderId ? { orderId: a.orderId } : a.taskId ? { taskId: a.taskId } : a.projectId ? { projectId: a.projectId, ...(a.projectItemId ? { projectItemId: a.projectItemId } : {}) } : {}), activityTypeId: a.activityTypeId, kind: a.kind === "travel" ? "work" : "travel" }));
	}
	onSwitch() {
		const id = this.form().getProperty("/nextOrderId") as string;
		this.act(() => this.timer.start({ ...targetOf(id), kind: "work" }), true);
	}
	/** Angaben am laufenden Timer sofort sichern */
	onDetails() {
		const a = this.timer.active();
		if (!a) return;
		const f = this.form().getData() as Record<string, string>;
		this.act(async () => {
			await request("PATCH", `/api/v1/time-entries/${a.id}`, { description: f.description, activityTypeId: f.activityTypeId }, { "If-Match": `W/"${a.version}"` });
			await this.timer.refresh();
		});
	}
	onOpenTarget() {
		const a = this.timer.active()!;
		void this.close();
		if (a.orderId) this.owner.router().navTo("order", { id: a.orderId });
		else if (a.taskId) this.owner.router().navTo("ticket", { id: a.taskId });
		else if (a.projectId) this.owner.router().navTo("project", { id: a.projectId });
	}
	onAllTimes() { void this.close(); this.owner.router().navTo("times"); }
}
