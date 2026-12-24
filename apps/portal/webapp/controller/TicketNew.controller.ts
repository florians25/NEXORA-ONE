import type { Button$PressEvent } from "sap/m/Button";
import type Input from "sap/m/Input";
import type InputBase from "sap/m/InputBase";
import type VBox from "sap/m/VBox";
import { ValueState } from "sap/ui/core/library";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import { ApiError, request } from "nexora/ui/service/Api";
import type Component from "../Component";
import PortalController, { O } from "./PortalController";

interface Form {
	step: number; type: number; title: string; description: string; siteId: string; deviceIds: string[]; impact: number; urgency: number;
	files: File[]; sites: { id: string; name: string }[]; devices: { ID: string; Name: string }[]; suggestions: object[]; review: object[];
}

/**
 * Melden in drei Schritten: worum es geht, was betroffen ist, prüfen und absenden.
 * @namespace nexora.portal.controller
 */
export default class TicketNew extends PortalController {
	private timer: ReturnType<typeof setTimeout>;
	private asked = "";

	onInit() {
		this.page("ticketNew", async () => {
			const list = async <T>(may: boolean, url: string) => (may ? (await request<{ value: T[] }>("GET", url)).value : []);
			const [sites, devices] = await Promise.all([
				list<{ ID: string; Name: string }>(this.may("partner.read"), `${O}/Sites?$select=ID,Name&$orderby=Name&$top=200`),
				list<{ ID: string; Name: string }>(this.may("ci.read"), `${O}/ConfigurationItems?$select=ID,Name&$filter=Status ne 'retired'&$orderby=Name&$top=500`)
			]);
			const device = devices.find((d) => d.ID === this.query.device);
			return {
				step: 0, steps: [this.text("por.new.step0"), this.text("por.new.step1"), this.text("por.new.step2")], type: this.query.type === "request" ? 1 : 0, title: (this.query.title ?? "").slice(0, 200), description: "",
				siteId: "", deviceIds: device ? [device.ID] : [], impact: 0, urgency: 0, files: [], suggestions: [], review: [],
				sites: sites.length ? [{ id: "", name: this.text("por.noChoice") }, ...sites.map((s) => ({ id: s.ID, name: s.Name }))] : [], devices
			};
		});
	}
	onExit() { clearTimeout(this.timer); }
	private form() { return this.json("m").getData() as Form; }

	/** Passende Hilfe schon beim Tippen: oft ist das Anliegen damit erledigt. */
	onTitle() {
		(this.byId("title") as Input).setValueState(ValueState.None);
		clearTimeout(this.timer);
		if (!this.may("knowledge.read")) return;
		this.timer = setTimeout(async () => {
			const q = this.form().title.trim();
			this.asked = q;
			try {
				const { value } = q.length < 3 ? { value: [] } : await request<{ value: object[] }>("GET", `/api/v1/knowledge/suggest?${new URLSearchParams({ q }).toString()}`);
				if (q === this.asked) this.json("m").setProperty("/suggestions", value.slice(0, 3));
			} catch { /* Vorschläge sind eine Hilfe; ohne sie lässt sich trotzdem melden */ }
		}, 350);
	}

	private go(step: number) {
		this.json("m").setProperty("/step", step);
		// Fokus auf die Überschrift des Schritts: sie sagt, was jetzt zu tun ist
		setTimeout(() => { const title = this.byId(`step${step}`)?.getDomRef() as HTMLElement | null; title?.setAttribute("tabindex", "-1"); title?.focus(); });
	}
	private missing(): boolean {
		const empty = (["title", "description"] as const).filter((name) => {
			const none = !this.form()[name].trim();
			(this.byId(name) as InputBase).setValueState(none ? ValueState.Error : ValueState.None).setValueStateText(this.text("por.required"));
			return none;
		});
		if (empty[0]) (this.byId(empty[0]) as InputBase).focus();
		return empty.length > 0;
	}
	onNext() {
		const form = this.form();
		if (form.step === 0) { if (!this.missing()) this.go(1); return; }
		const name = (id: string) => form.devices.find((d) => d.ID === id)?.Name ?? "";
		const row = (label: string, value: string) => ({ label: this.text(label), value });
		this.json("m").setProperty("/review", [
			row("por.new.kind", this.text(form.type ? "por.type.request" : "por.type.incident")), row("por.new.title", form.title.trim()), row("por.new.description", form.description.trim()),
			...(form.siteId ? [row("por.new.site", form.sites.find((s) => s.id === form.siteId)?.name ?? "")] : []),
			...(form.deviceIds.length ? [row("por.new.devices", form.deviceIds.map(name).join(", "))] : []),
			row("por.new.impact", this.text(`por.impact.${3 - form.impact}`)), row("por.new.urgency", this.text(`por.urgency.${3 - form.urgency}`)),
			...(form.files.length ? [row("por.new.files", form.files.map((f) => f.name).join(", "))] : [])
		]);
		this.go(2);
	}
	onBack() { this.go(this.form().step - 1); }
	onCancel() { this.router().navTo("tickets"); }

	onPick(event: FileUploader$ChangeEvent) {
		const files = [...((event.getParameter("files") ?? []) as unknown as Iterable<File>)];
		(event.getSource() as FileUploader).clear();
		this.json("m").setProperty("/files", [...this.form().files, ...files]);
	}
	onRemoveFile(event: Button$PressEvent) {
		const file = event.getSource().getBindingContext("m")!.getObject() as File;
		this.json("m").setProperty("/files", this.form().files.filter((f) => f !== file));
	}
	async onSend() {
		const f = this.form();
		const form = this.byId("form") as VBox;
		form.setBusy(true);
		try {
			const { id, number } = await request<{ id: string; number: string }>("POST", "/api/v1/portal/tickets", {
				type: f.type ? "request" : "incident", title: f.title, description: f.description, siteId: f.siteId || null, deviceIds: f.deviceIds, impact: 3 - f.impact, urgency: 3 - f.urgency
			});
			(this.getOwnerComponent() as Component).handover = { ticketId: id, files: f.files };
			this.announce(this.text("por.new.sent", [number]));
			this.router().navTo("ticket", { id }, true);
		} catch (e) {
			// Beanstandungen zu Titel und Beschreibung stehen im ersten Schritt, alle übrigen im zweiten
			if (e instanceof ApiError && e.status === 422 && e.details.length) this.go(e.details.some((d) => ["title", "description"].includes(d.target)) ? 0 : 1);
			this.showError(e);
		} finally { form.setBusy(false); }
	}
}
