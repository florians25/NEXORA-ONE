import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Wizard from "sap/m/Wizard";
import type WizardStep from "sap/m/WizardStep";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";
import { type Choices, type FormField, renderForm, visibleKeys } from "./CatalogForm";

const C = "/api/v1/catalog";
interface Service { id: string; name: string; form: FormField[]; formVersion: number }
type Partners = Choices & { partnerId: string | null; partners: { id: string; name: string }[] };

/**
 * @namespace nexora.web.controller
 */
export default class CatalogService extends BaseController {
	kb = knowledgeFormatter;
	private id = "";
	private service: Service | undefined;
	private answers: Record<string, string> = {};
	private choices: Choices = { sites: [], devices: [] };

	onInit() {
		this.setJson("m", { state: "loading", partnerId: "", partners: [], note: "", review: [] });
		this.router().getRoute("catalogService")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.id = (event.getParameter("arguments") as { id: string }).id;
			void this.load();
		});
	}
	private async load() {
		const model = this.json("m");
		const id = this.id;
		model.setData({ state: "loading", partnerId: "", partners: [], note: "", review: [] });
		this.answers = {};
		this.restart();
		try {
			if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, "NOT_FOUND", "");
			const service = await request<Service>("GET", `${C}/services/${id}`);
			const choices = this.session().permissions.includes("catalog.order") ? await request<Partners>("GET", `${C}/choices`) : undefined;
			if (id !== this.id) return;
			this.service = service;
			model.setData({ ...service, state: "ready", partnerId: choices?.partnerId ?? "", partners: choices?.partners ?? [], note: "", review: [] });
			this.choices = choices ?? { sites: [], devices: [] };
			this.render();
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) model.setProperty("/state", "missing");
			else this.showError(e);
		}
	}
	private render() {
		renderForm(this.byId("fields") as VBox, this.service!.form, this.answers, this.choices, { choose: this.text("cat.choose"), yes: this.text("bool.true") });
	}
	private restart() {
		const wizard = this.byId("wizard") as Wizard;
		const first = this.byId("stepDetails") as WizardStep;
		if (wizard.getCurrentStep() !== first.getId()) wizard.discardProgress(first, false);
		first.setValidated(false);
	}
	/** Standorte und Geräte gehören zum gewählten Kunden. */
	async onPartner() {
		const partnerId = this.json("m").getProperty("/partnerId") as string;
		await this.run(async () => {
			this.choices = await request<Partners>("GET", `${C}/choices${partnerId ? `?partnerId=${partnerId}` : ""}`);
			for (const f of this.service!.form) if (f.type === "ci" || f.type === "site") delete this.answers[f.key];
			this.render();
		});
	}
	private visibleAnswers() {
		const shown = visibleKeys(this.service!.form, this.answers);
		return Object.fromEntries(Object.entries(this.answers).filter(([k, v]) => shown.has(k) && v !== ""));
	}
	onNote() {
		(this.byId("stepDetails") as WizardStep).setValidated(true);
		(this.byId("wizard") as Wizard).nextStep();
	}
	onReview() {
		const shown = visibleKeys(this.service!.form, this.answers);
		const note = this.json("m").getProperty("/note") as string;
		const names = [...this.choices.sites, ...this.choices.devices];
		const review = this.service!.form.filter((f) => shown.has(f.key)).map((f) => {
			const value = this.answers[f.key] ?? "";
			const display = f.type === "boolean" ? this.text(`bool.${value || "false"}`) : f.type === "ci" || f.type === "site" ? names.find((n) => n.id === value)?.name ?? "" : value;
			return { label: f.label, value: display || "–" };
		});
		if (note.trim()) review.push({ label: this.text("cat.note"), value: note.trim() });
		this.json("m").setProperty("/review", review);
		(this.byId("stepNote") as WizardStep).setValidated(true);
		(this.byId("wizard") as Wizard).nextStep();
	}
	onEditAgain() { this.restart(); }
	async onSubmit() {
		const { partnerId, note } = this.json("m").getData() as { partnerId: string; note: string };
		let ticketId = "";
		let failed: unknown;
		const form = this.byId("orderForm") as unknown as Dialog;
		const done = await this.run(async () => {
			try {
				ticketId = (await request<{ ticketId: string }>("POST", `${C}/services/${this.id}/orders`, {
					formVersion: this.service!.formVersion, answers: this.visibleAnswers(), note,
					...(!this.session().external && partnerId ? { partnerId } : {})
				})).ticketId;
			} catch (e) {
				// Feldfehler stehen im ersten Schritt
				if (e instanceof ApiError && e.status === 422) this.restart();
				failed = e;
				throw e;
			}
		}, form);
		if (done) {
			MessageToast.show(this.text("cat.ordered"));
			this.router().navTo("ticket", { id: ticketId });
		} else if (failed instanceof ApiError && failed.code === "FORM_CHANGED") await this.load();
	}
	onBack() { this.router().navTo("catalog"); }
}
