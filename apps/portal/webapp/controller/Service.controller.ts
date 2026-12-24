import type Dialog from "sap/m/Dialog";
import type VBox from "sap/m/VBox";
import { type Choices, type FormField, renderForm, visibleKeys } from "nexora/ui/controller/CatalogForm";
import { ApiError, request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const C = "/api/v1/catalog";
interface Definition { form: FormField[]; formVersion: number }

/**
 * @namespace nexora.portal.controller
 */
export default class Service extends PortalController {
	private service: Definition;
	private answers: Record<string, string> = {};
	private choices: Choices = { sites: [], devices: [] };

	onInit() {
		this.page("service", async () => {
			const [service, choices] = await Promise.all([
				request<Definition>("GET", `${C}/services/${this.id}`), this.may("catalog.order") ? request<Choices>("GET", `${C}/choices`) : { sites: [], devices: [] }
			]);
			this.service = service;
			this.choices = choices;
			this.answers = {};
			renderForm(this.byId("fields") as VBox, service.form, this.answers, choices, { choose: this.text("por.choose"), yes: this.text("por.yes") });
			return { ...service, note: "", checking: false, review: [] };
		}, (s) => s.name!);
	}
	private show(checking: boolean) {
		this.json("m").setProperty("/checking", checking);
		setTimeout(() => (this.byId(checking ? "submitOrder" : "toReview")?.getDomRef() as HTMLElement | null)?.focus());
	}
	private visibleAnswers() {
		const shown = visibleKeys(this.service.form, this.answers);
		return Object.fromEntries(Object.entries(this.answers).filter(([k, v]) => shown.has(k) && v !== ""));
	}
	onReview() {
		const shown = visibleKeys(this.service.form, this.answers);
		const missing = this.service.form.filter((f) => f.required && shown.has(f.key) && !(this.answers[f.key] ?? "").trim());
		if (missing.length) {
			this.markMissing(this.byId("orderForm") as VBox, missing.map((f) => f.key));
			return;
		}
		const names = [...this.choices.sites, ...this.choices.devices];
		const note = (this.json("m").getProperty("/note") as string).trim();
		const review = this.service.form.filter((f) => shown.has(f.key)).map((f) => {
			const value = this.answers[f.key] ?? "";
			const display = f.type === "boolean" ? this.text(value === "true" ? "por.yes" : "por.no") : f.type === "ci" || f.type === "site" ? names.find((n) => n.id === value)?.name : f.type === "date" && value ? this.fmt.day(value) : value;
			return { label: f.label, value: display || "–" };
		});
		this.json("m").setProperty("/review", note ? [...review, { label: this.text("por.orderNote"), value: note }] : review);
		this.show(true);
	}
	onEdit() { this.show(false); }
	async onSubmit() {
		let failed: unknown, ticketId = "";
		const done = await this.run(async () => {
			try {
				({ ticketId } = await request<{ ticketId: string }>("POST", `${C}/services/${this.id}/orders`, { formVersion: this.service.formVersion, answers: this.visibleAnswers(), note: this.json("m").getProperty("/note") as string }));
			} catch (e) {
				if (e instanceof ApiError && e.status === 422) this.json("m").setProperty("/checking", false);
				failed = e;
				throw e;
			}
		}, this.byId("orderForm") as unknown as Dialog);
		if (done) {
			this.announce(this.text("por.ordered"));
			this.router().navTo("ticket", { id: ticketId }, true);
		} else if (failed instanceof ApiError && failed.code === "FORM_CHANGED") await this.reload();
	}
}
