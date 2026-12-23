import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import icons from "../model/catalogIcons";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";
import { type FormField, renderForm } from "./CatalogForm";

const C = "/api/v1/catalog";
const TYPES = ["text", "textarea", "number", "date", "select", "boolean", "ci", "site"];
interface Row {
	key: string; label: string; type: string; required: boolean; help: string; optionText: string; ifField: string; ifValue: string;
	sources?: { key: string; text: string }[]; values?: { key: string; text: string }[];
}
interface Step { title: string; description: string; assigneeId: string }
const EMPTY = {
	id: "", version: 0, name: "", summary: "", description: "", icon: "sap-icon://product", categoryId: "", active: false, visibility: "internal", partnerIds: [] as string[],
	durationDays: "", price: "", priceNote: "", pricePublic: false, approvalCustomer: false, approvalInternal: false, form: [] as Row[], fulfillment: [] as Step[], tab: "general"
};
type Data = typeof EMPTY;
const options = (row: Row) => row.optionText.split("\n").map((o) => o.trim()).filter(Boolean);

/**
 * @namespace nexora.web.controller
 */
export default class CatalogEditor extends BaseController {
	private id = "";

	onInit() {
		this.setJson("m", { ...EMPTY, loading: true, categories: [], customers: [], agents: [], icons, types: [] });
		this.router().getRoute("catalogEdit")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.id = (event.getParameter("arguments") as { id: string }).id;
			this.patch(this.json("m"), { ...EMPTY, form: [], fulfillment: [], partnerIds: [], loading: true });
			void this.load();
		});
	}
	private data() { return this.json("m").getData() as Data; }
	private async load() {
		const model = this.json("m");
		const id = this.id;
		await this.run(async () => {
			model.setProperty("/types", TYPES.map((key) => ({ key, text: this.text(`cat.type.${key}`) })));
			const [catalog, customers, agents] = await Promise.all([
				request<{ categories: object[] }>("GET", C),
				request<{ value: object[] }>("GET", "/odata/v4/BusinessPartners?$select=ID,Name&$filter=IsCustomer eq true&$orderby=Name&$top=200"),
				this.session().permissions.includes("ticket.internal") ? request<{ value: { ID: string; DisplayName: string; Active: boolean }[] }>("GET", "/odata/v4/Agents?$select=ID,DisplayName,Active") : { value: [] }
			]);
			this.patch(model, {
				categories: [{ id: "", name: "–" }, ...catalog.categories], customers: customers.value,
				agents: [{ id: "", name: "–" }, ...agents.value.filter((a) => a.Active).map((a) => ({ id: a.ID, name: a.DisplayName }))]
			});
			if (id !== "new") {
				const s = await request<Record<string, unknown> & { form: FormField[]; fulfillment: { title: string; description?: string; assigneeId?: string | null }[] }>("GET", `${C}/manage/services/${id}`);
				if (id !== this.id) return;
				this.patch(model, {
					...s, categoryId: s.categoryId ?? "", durationDays: s.durationDays === null ? "" : String(s.durationDays), price: s.price ?? "",
					form: s.form.map((f) => ({ ...f, optionText: f.options.join("\n"), ifField: f.showIf?.field ?? "", ifValue: f.showIf?.equals ?? "" })),
					fulfillment: s.fulfillment.map((t) => ({ title: t.title, description: t.description ?? "", assigneeId: t.assigneeId ?? "" }))
				});
			}
			this.onFormChange();
		});
		model.setProperty("/loading", false);
	}
	private definition(): FormField[] {
		return this.data().form.map((r) => ({
			key: r.key, label: r.label, type: r.type, required: r.required, help: r.help, options: r.type === "select" ? options(r) : [],
			showIf: r.ifField ? { field: r.ifField, equals: r.ifValue } : null
		}));
	}
	/** Bedingungen dürfen sich nur auf frühere Auswahl- und Ja/Nein-Felder beziehen; danach Vorschau neu bauen. */
	onFormChange() {
		const rows = this.data().form;
		rows.forEach((row, i) => {
			const sources = rows.slice(0, i).filter((r) => r.type === "select" || r.type === "boolean");
			row.sources = [{ key: "", text: this.text("cat.always") }, ...sources.map((r) => ({ key: r.key, text: r.label || r.key }))];
			const source = sources.find((r) => r.key === row.ifField);
			if (!source) row.ifField = "";
			row.values = !source ? [] : source.type === "boolean" ? ["true", "false"].map((key) => ({ key, text: this.text(`bool.${key}`) })) : options(source).map((o) => ({ key: o, text: o }));
			if (source && !row.values.some((v) => v.key === row.ifValue)) row.ifValue = row.values[0]?.key ?? "";
		});
		this.json("m").refresh();
		renderForm(this.byId("previewForm") as VBox, this.definition(), {}, { sites: [], devices: [] }, { choose: this.text("cat.choose"), yes: this.text("bool.true") });
	}
	onTab() { this.onFormChange(); }
	onAddField() {
		const rows = this.data().form;
		let n = rows.length + 1;
		while (rows.some((r) => r.key === `feld_${n}`)) n++;
		rows.push({ key: `feld_${n}`, label: "", type: "text", required: false, help: "", optionText: "", ifField: "", ifValue: "" });
		this.onFormChange();
	}
	onAddTask() { this.data().fulfillment.push({ title: "", description: "", assigneeId: "" }); this.json("m").refresh(); }
	private entry(event: Event) {
		const source = event.getSource() as Control;
		const list = this.data()[source.data("list") as "form" | "fulfillment"] as unknown[];
		return { source, list, index: Number(source.getBindingContext("m")!.getPath().split("/").pop()) };
	}
	onMove(event: Event) {
		const { source, list, index } = this.entry(event);
		const to = index + Number(source.data("step"));
		if (to < 0 || to >= list.length) return;
		[list[index], list[to]] = [list[to], list[index]];
		this.onFormChange();
	}
	onRemove(event: Event) {
		const { list, index } = this.entry(event);
		list.splice(index, 1);
		this.onFormChange();
	}
	async onSave() {
		const d = this.data();
		const body = {
			name: d.name, summary: d.summary, description: d.description, icon: d.icon, categoryId: d.categoryId || null, active: d.active, visibility: d.visibility,
			partnerIds: d.visibility === "selected" ? d.partnerIds : [], durationDays: String(d.durationDays).trim() === "" ? null : Number(d.durationDays),
			price: d.price.trim().replace(",", ".") || null, priceNote: d.priceNote, pricePublic: d.pricePublic, approvalCustomer: d.approvalCustomer, approvalInternal: d.approvalInternal,
			form: this.definition(), fulfillment: d.fulfillment.map((t) => ({ title: t.title, description: t.description, assigneeId: t.assigneeId || null }))
		};
		let id = this.id;
		const done = await this.run(async () => {
			try {
				if (id === "new") id = (await request<{ id: string }>("POST", `${C}/manage/services`, body)).id;
				else await request("PUT", `${C}/manage/services/${id}`, body, { "If-Match": `W/"${d.version}"` });
			} catch (e) {
				// Feldbezogene Meldungen mit Ort benennen, damit sie ohne sichtbares Feld auffindbar sind
				if (e instanceof ApiError) for (const detail of e.details) {
					const [area, index] = detail.target.split("/");
					if (index !== undefined) detail.message = `${this.text(area === "form" ? "cat.orderForm" : "cat.tasks")} ${Number(index) + 1}: ${detail.message}`;
				}
				throw e;
			}
		}, this.byId("page") as unknown as Dialog);
		if (!done) return;
		MessageToast.show(this.text("saved"));
		if (this.id === "new") this.router().navTo("catalogEdit", { id }, true);
		else await this.load();
	}
	onBack() { this.router().navTo("catalogManage"); }
	onCatalog() { this.router().navTo("catalog"); }
}
