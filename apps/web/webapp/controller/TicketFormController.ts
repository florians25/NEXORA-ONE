import type { ComboBox$ChangeEvent } from "sap/m/ComboBox";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type { Input$SuggestEvent } from "sap/m/Input";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import JSONModel from "sap/ui/model/json/JSONModel";
import type FormPage from "../control/FormPage";
import formatter from "../model/formatter";
import { toDecimal } from "../model/supplyFormatter";
import type { Ticket } from "../model/types";
import { invalid, request, upload } from "../service/Api";
import CustomerPanel, { type CustomerContext } from "../service/CustomerPanel";
import { searchDevices, takeCustomer } from "../service/DeviceSearch";
import { choices, hours, minutesOf } from "../service/itsmTools";
import linesEditor from "../service/LinesEditor";
import { createCustomer, mayCreateCustomer } from "../service/newCustomer";
import BaseController from "./BaseController";

const O = "/odata/v4", MATERIALS = "Materials";
type List = { value: Record<string, unknown>[] };
type Line = { Name: string; NameId: string; Quantity: string; Unit: string; CiID: string };
interface Form {
	ID?: string; etag?: string; Type: string; PartnerID: string; partnerName: string; Title: string; Description: string; Impact: string; Urgency: string;
	SiteID: string; ContactID: string; CategoryID: string; AssigneeID: string; QueueID: string; TemplateID: string; StepsID: string; hours: string; note: string; filled: string;
	ciIds: string[]; tagIds: string[]; files: File[]; internal: boolean; write: boolean; templates: Record<string, string | number | null>[]; matrix: number[] | null;
}
const NONE = { ID: "", Name: "–" }, NOTHING = { own: [], others: [], majors: [], knownErrors: [] };
const line = (): Line => ({ Name: "", NameId: "", Quantity: "1", Unit: "", CiID: "" });
const priorityOf = (matrix: number[] | null, impact: string, urgency: string) => matrix?.[(Number(impact) - 1) * 3 + Number(urgency) - 1] ?? 0;

/**
 * Gemeinsames Formular zum Melden und Bearbeiten von Tickets.
 * @namespace nexora.web.controller
 */
export default abstract class TicketFormController extends BaseController {
	private suggestTimer: ReturnType<typeof setTimeout>;
	private articleTimer: ReturnType<typeof setTimeout>;
	private customerPanel: CustomerPanel | undefined;
	private lines: JSONModel | undefined;
	protected abstract ticketSaved(id: string): void;
	/** Ein Ticket ist angelegt, die Maske bleibt für das nächste offen */
	protected ticketAdded() { /* Listen laden sich neu, wo es welche gibt */ }
	protected may(permission: string) { return this.session().permissions.includes(permission); }

	/** Vorbelegung einer neuen Maske; nach „Anlegen und nächstes erfassen“ bleibt der Kunde stehen */
	private blank(ticket?: Ticket, partnerId = "", partnerName = ""): Form & Record<string, unknown> {
		return {
			ID: ticket?.ID, etag: ticket?.["@odata.etag"], Type: ticket?.Type ?? "incident", PartnerID: ticket?.PartnerID ?? partnerId, partnerName: ticket?.Partner?.Name ?? partnerName,
			Title: ticket?.Title ?? "", Description: ticket?.Description ?? "", Impact: String(ticket?.Impact ?? 3), Urgency: String(ticket?.Urgency ?? 3),
			SiteID: ticket?.SiteID ?? "", ContactID: ticket?.ContactID ?? "", CategoryID: ticket?.CategoryID ?? "", AssigneeID: ticket?.AssigneeID ?? "", QueueID: "", TemplateID: "", StepsID: "",
			hours: hours((ticket as { EstimatedMinutes?: number } | undefined)?.EstimatedMinutes), note: "", filled: "", ciIds: [], tagIds: [], files: [], suggestions: [], similar: NOTHING
		} as unknown as Form & Record<string, unknown>;
	}

	async openTicketForm(partnerId?: string, ticket?: Ticket, preset: { ciIds?: string[] } = {}) {
		const internal = this.may("ticket.internal"), write = this.may("ticket.write"), fresh = this.blank(ticket, partnerId);
		const model = this.setJson("form", {
			...fresh, ...preset, internal, write, me: this.session().id, mayDevices: !ticket && this.may("ci.write") && this.may("ci.read"), mayCustomer: !ticket && mayCreateCustomer(this),
			templates: [], partners: [], sites: [NONE], contacts: [NONE], categories: [NONE], agents: [NONE], devices: [], queues: [], tags: [], stepTemplates: [], matrix: null, sla: null
		});
		await this.run(async () => {
			if (partnerId && !ticket) model.setProperty("/partnerName", (await request<{ Name: string }>("GET", `${O}/BusinessPartners(${partnerId})?$select=Name`)).Name);
			if (internal) {
				// Ausgeschiedene Einträge bleiben nur wählbar, wenn sie bereits eingetragen sind
				const usable = (list: List, current: string) => [NONE, ...list.value.filter((x) => x.Active || x.ID === current).map((x) => ({ ID: x.ID, Name: x.Name ?? x.DisplayName }))];
				const [categories, agents, settings, templates, queues, tags, steps] = await Promise.all([
					request<List>("GET", `${O}/TicketCategories?$select=ID,Name,Active&$orderby=Name`), request<List>("GET", `${O}/Agents?$select=ID,DisplayName,Active&$orderby=DisplayName`),
					request<{ priorityMatrix: number[] }>("GET", "/api/v1/itsm/settings"),
					ticket ? { value: [] } : request<List>("GET", `${O}/TicketTemplates?$filter=Active eq true&$orderby=Name`),
					...(ticket || !write ? [[], [], []] : [choices("TicketQueues"), choices("TicketTags", false), choices("StepTemplates")])
				]);
				model.setData({ categories: usable(categories, fresh.CategoryID), agents: usable(agents, fresh.AssigneeID), matrix: settings.priorityMatrix, templates: templates.value, queues, tags, stepTemplates: steps }, true);
			}
			await this.loadPartnerLists();
			await this.preparePage(internal && !!CustomerPanel.possible(this));
			await this.openDialog("TicketForm");
		});
	}

	/** Einmal je Seite: Positionen für Material und rechts die Kundenübersicht */
	private async preparePage(panel: boolean) {
		// Lädt das Fragment, ohne es zu öffnen
		if (!this.lines) {
			this.lines = new JSONModel({ [MATERIALS]: [line()], products: [], supply: false });
			const dialog = await this.openDialog("TicketForm");
			dialog.setModel(this.lines, "r");
			(this.byId("ticketMaterials") as VBox).addItem(linesEditor(this, {
				path: MATERIALS, title: "tn.materials", heading: "{r>Name}", removable: true,
				fields: [
					{ name: "Name", label: "tn.material", type: this.may("product.read") && this.may("ticket.internal") ? "product" : "text", allProducts: true, required: true, wide: true, hint: "tn.materialHint" },
					{ name: "Quantity", label: "pur.quantity", type: "number", required: true },
					{ name: "CiID", label: "tn.forDevice", type: "select" }
				],
				add: { text: this.text("tn.addMaterial"), line: () => ({ ...line(), CiIDOptions: this.deviceOptions() }) }
			}));
		}
		this.lines.setData({ [MATERIALS]: [{ ...line(), CiIDOptions: this.deviceOptions() }], products: [], supply: false });
		if (panel && !this.customerPanel) {
			this.customerPanel = new CustomerPanel(this, (context) => this.onCustomerLoaded(context));
			(this.byId("ticketCustomer") as VBox).addItem(this.customerPanel.control);
		}
		void this.customerPanel?.show(this.json("form").getProperty("/PartnerID") as string);
	}
	private deviceOptions() { return [{ key: "", text: "–" }, ...(this.json("form").getProperty("/devices") as { key: string; text: string }[])]; }
	private onCustomerLoaded(context: CustomerContext | null) { this.json("form").setProperty("/sla", context?.sla ?? null); }

	private async loadPartnerLists() {
		const model = this.json("form");
		const partner = model.getProperty("/PartnerID") as string;
		if (!partner) { model.setData({ sites: [NONE], contacts: [NONE], devices: [] }, true); this.offerDevices(); return; }
		const [sites, contacts, devices] = await Promise.all([
			request<List>("GET", `${O}/BusinessPartners(${partner})/Sites?$select=ID,Name`),
			model.getProperty("/internal") ? request<List>("GET", `${O}/BusinessPartners(${partner})/Contacts?$select=ID,FirstName,LastName`) : { value: [] },
			!model.getProperty("/ID") && this.may("ci.read") ? request<List>("GET", `${O}/ConfigurationItems?${new URLSearchParams({ $select: "ID,Name,Number", $filter: `PartnerID eq ${partner} and Status ne 'retired' and Status ne 'disposed'`, $orderby: "Name", $top: "200" }).toString()}`) : { value: [] }
		]);
		if (model.getProperty("/PartnerID") !== partner) return; // inzwischen anderer Kunde gewählt
		model.setProperty("/sites", [NONE, ...sites.value]);
		model.setProperty("/contacts", [NONE, ...contacts.value.map((k) => ({ ID: k.ID, Name: [k.FirstName, k.LastName].filter(Boolean).join(" ") }))]);
		model.setProperty("/devices", devices.value.map((d) => ({ key: d.ID, text: d.Name, number: d.Number })));
		this.offerDevices();
	}
	private offerDevices() {
		const lines = this.lines?.getProperty(`/${MATERIALS}`) as (Line & { CiIDOptions?: object[] })[] | undefined;
		lines?.forEach((_, i) => { this.lines!.setProperty(`/${MATERIALS}/${i}/CiID`, ""); this.lines!.setProperty(`/${MATERIALS}/${i}/CiIDOptions`, this.deviceOptions()); });
	}

	/** Vorlage füllt Betreff, Leitfragen und Einordnung; eine schon geschriebene Beschreibung bleibt stehen */
	onTemplate(_event?: ComboBox$ChangeEvent) {
		const model = this.json("form"), f = model.getData() as Form;
		const t = f.templates.find((x) => x.ID === f.TemplateID);
		const questions = t ? String(t.Questions ?? "").split("\n").filter((x) => x.trim()).map((x) => `${x}\n`).join("\n") : "";
		const untouched = !f.Description.trim() || f.Description === f.filled;
		model.setData({
			...f, ...(untouched ? { Description: questions, filled: questions } : {}),
			...(t ? { Type: t.Type, Title: t.Title, Impact: String(t.Impact), Urgency: String(t.Urgency), CategoryID: t.CategoryID ?? "", QueueID: t.QueueID ?? "", StepsID: t.StepTemplateID ?? "" } : { QueueID: "", StepsID: "" })
		});
		this.onTitleInput();
	}
	onTicketType() { this.onTitleInput(); }

	/** Zum Betreff passende Wissensartikel, ähnliche Tickets und bekannte Fehler anbieten, noch bevor das Ticket entsteht. */
	onTitleInput(_event?: unknown) {
		const model = this.json("form");
		clearTimeout(this.articleTimer);
		if (model.getProperty("/ID")) return;
		this.articleTimer = setTimeout(async () => {
			const { Title, PartnerID, CategoryID, internal } = model.getData() as Form, q = Title.trim().slice(0, 200);
			if (q.length < 4) { model.setData({ suggestions: [], similar: NOTHING }, true); return; }
			try {
				const [articles, similar] = await Promise.all([
					this.may("knowledge.read") ? request<List>("GET", `/api/v1/knowledge/suggest?q=${encodeURIComponent(q)}`) : { value: [] },
					internal ? request<object>("GET", `/api/v1/desk/similar?${new URLSearchParams({ title: q, ...(PartnerID ? { partnerId: PartnerID } : {}), ...(CategoryID ? { categoryId: CategoryID } : {}) }).toString()}`) : NOTHING
				]);
				if ((model.getProperty("/Title") as string).trim().slice(0, 200) === q) { model.setProperty("/suggestions", articles.value); model.setProperty("/similar", similar); }
			} catch (e) { this.showError(e); }
		}, 350);
	}

	onSuggestPartner(event: Input$SuggestEvent) {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestTimer);
		this.suggestTimer = setTimeout(async () => {
			try {
				const query = new URLSearchParams({ $select: "ID,Name,Number", $top: "20", $filter: "Status ne 'archived'", ...(term ? { $search: term } : {}) }).toString();
				this.json("form").setProperty("/partners", (await request<List>("GET", `${O}/BusinessPartners?${query}`)).value);
			} catch (e) { this.showError(e); }
		}, 250);
	}
	onPartnerChange(_event?: InputBase$ChangeEvent) {
		const model = this.json("form");
		for (const [k, v] of Object.entries({ SiteID: "", ContactID: "", ciIds: [] })) model.setProperty(`/${k}`, v);
		void this.customerPanel?.show(this.json("form").getProperty("/PartnerID") as string);
		void this.run(() => this.loadPartnerLists(), this.byId("ticketForm") as FormPage);
		this.onTitleInput();
	}
	async onNewCustomer() {
		const made = await createCustomer(this);
		if (!made) return;
		this.json("form").setData({ PartnerID: made.id, partnerName: made.name, partners: [{ ID: made.id, Name: made.name }] }, true);
		this.onPartnerChange();
	}
	/** Gerät über alle Kunden suchen: der Kunde kommt mit */
	async onFindDevices() {
		const model = this.json("form"), had = model.getProperty("/PartnerID") as string;
		const found = await searchDevices(this, { partnerId: had, partnerName: model.getProperty("/partnerName") as string, multiple: true }), [first] = found;
		if (!first) return;
		const own = found.filter((d) => d.PartnerID === first.PartnerID);
		if (own.length < found.length) MessageToast.show(this.text("dvs.oneCustomer", [first.Partner.Name]), { duration: 6000 });
		if (takeCustomer(model, "PartnerID", first)) {
			for (const [k, v] of Object.entries({ SiteID: "", ContactID: "", ciIds: [] })) model.setProperty(`/${k}`, v);
			void this.customerPanel?.show(first.PartnerID);
			if (!(await this.run(() => this.loadPartnerLists(), this.byId("ticketForm") as FormPage))) return;
			this.onTitleInput();
		}
		const known = model.getProperty("/devices") as { key: string }[];
		model.setProperty("/devices", [...known, ...own.filter((d) => !known.some((x) => x.key === d.ID)).map((d) => ({ key: d.ID, text: d.Name, number: d.Number }))]);
		model.setProperty("/ciIds", [...new Set([...(model.getProperty("/ciIds") as string[]), ...own.map((d) => d.ID)])]);
		// Standort und Ansprechpartner des Geräts sind ein guter Vorschlag, überschreiben aber nichts
		if (!model.getProperty("/SiteID") && first.SiteID) model.setProperty("/SiteID", first.SiteID);
		if (!model.getProperty("/ContactID") && first.ContactID) model.setProperty("/ContactID", first.ContactID);
	}
	onFormMine() { this.json("form").setProperty("/AssigneeID", this.session().id); }

	// ── Priorität und Fristen, wie der Server sie aus der Matrix ableitet ──
	formPriority(matrix: number[] | null, impact: string, urgency: string) { const p = priorityOf(matrix, impact, urgency); return p ? `${this.text("priority")} ${this.text(`priority.${p}`)}` : ""; }
	formPriorityState(matrix: number[] | null, impact: string, urgency: string) { return ["None", "Error", "Warning", "Information", "None"][priorityOf(matrix, impact, urgency)]; }
	formTarget(matrix: number[] | null, impact: string, urgency: string, minutes?: number[]) { return formatter.duration(minutes?.[priorityOf(matrix, impact, urgency) - 1] ?? null) || "–"; }

	// ── Dateien ──
	formFiles(files: File[] | null) { return (files ?? []).map((f) => f.name).join("\n"); }
	onFormFiles(event: FileUploader$ChangeEvent) {
		const model = this.json("form"), picked = Array.from((event.getParameter("files") as unknown as File[] | undefined) ?? []);
		model.setProperty("/files", [...(model.getProperty("/files") as File[]), ...picked]);
		(event.getSource() as FileUploader).clear();
	}
	onClearFormFiles() { this.json("form").setProperty("/files", []); }

	private materialLines(): object[] {
		const rows = (this.lines!.getProperty(`/${MATERIALS}`) as Line[]).filter((x, i, all) => x.Name.trim() || all.length === 1);
		if (!rows.some((x) => x.Name.trim())) throw invalid(this, `${MATERIALS}/0/Name`);
		return rows.map((x) => ({ Name: x.Name.trim(), Quantity: toDecimal(x.Quantity), ...(x.NameId ? { ProductID: x.NameId } : {}), ...(x.CiID ? { CiID: x.CiID } : {}) }));
	}
	/** Ohne eigenen Betreff nennt das Ticket die erste Position */
	private materialTitle() { const name = (this.lines!.getProperty(`/${MATERIALS}`) as Line[]).find((x) => x.Name.trim())?.Name.trim(); return name ? this.text("tn.materialTitle", [name]).slice(0, 200) : ""; }
	private async save(): Promise<string | undefined> {
		const f = this.json("form").getData() as Form, dialog = this.byId("ticketForm") as FormPage;
		let id = f.ID;
		const saved = await this.run(async () => {
			if (!id && f.internal && !f.PartnerID) throw invalid(this, "PartnerID");
			const body = {
				Title: f.Title.trim() || (f.Type === "material" && !f.ID ? this.materialTitle() : ""), Description: f.Description, Impact: Number(f.Impact), Urgency: Number(f.Urgency), SiteID: f.SiteID || null,
				...(f.internal ? { ContactID: f.ContactID || null, CategoryID: f.CategoryID || null } : {}),
				...(f.write ? { AssigneeID: f.AssigneeID || null, EstimatedMinutes: minutesOf(f.hours, "EstimatedMinutes", this.text("tn.effortInvalid"), 60_000) } : {}),
				...(f.ID ? {} : {
					Type: f.Type, ...(f.QueueID && f.write ? { QueueID: f.QueueID } : {}), ...(f.PartnerID ? { PartnerID: f.PartnerID } : {}),
					...(f.ciIds.length ? { Items: f.ciIds.map((CiID) => ({ CiID })) } : {}), ...(f.Type === "material" ? { [MATERIALS]: this.materialLines() } : {})
				})
			};
			if (id) await request("PATCH", `${O}/Tickets(${id})`, body, { "If-Match": f.etag! });
			else id = (await request<{ ID: string }>("POST", `${O}/Tickets`, body)).ID;
		}, dialog);
		if (!saved) return undefined;
		if (!f.ID) await this.complete(id!, f);
		return id;
	}
	/** Das Ticket steht schon: Scheitert ein Zusatz, sagt es die Meldung, statt ein zweites Ticket anzulegen. */
	private async complete(id: string, f: Form) {
		const step = async (action: () => Promise<unknown>) => { try { await action(); } catch (e) { this.showError(e); } };
		await this.run(async () => {
			if (f.StepsID && f.write) await step(() => request("POST", `/api/v1/tickets/${id}/steps/from-template`, { templateId: f.StepsID }));
			if (f.tagIds.length && f.write) await step(() => request("POST", `/api/v1/tickets/${id}/tags`, { add: f.tagIds }));
			if (f.note.trim() && f.internal) await step(() => request("POST", `${O}/TicketMessages`, { TicketID: id, Visibility: "internal", Body: f.note.trim() }));
			for (const file of f.files) await step(() => upload(`/api/v1/tickets/${id}/attachments?fileName=${encodeURIComponent(file.name)}`, file, () => undefined));
		}, this.byId("ticketForm") as FormPage);
	}
	async onSaveTicket() {
		const isNew = !this.json("form").getProperty("/ID"), id = await this.save();
		if (!id) return;
		const page = this.byId("ticketForm") as FormPage;
		page.settled();
		page.close();
		MessageToast.show(this.text(isNew ? "tn.created" : "saved"));
		this.ticketSaved(id);
	}
	/** Mehrere Meldungen eines Kunden nacheinander: Kunde bleibt, alles andere beginnt neu */
	async onSaveTicketNext() {
		if (!(await this.save())) return;
		const model = this.json("form"), f = model.getData() as Form;
		model.setData({ ...f, ...this.blank(undefined, f.PartnerID, f.partnerName), Type: f.Type, ContactID: f.ContactID, SiteID: f.SiteID });
		this.lines!.setData({ [MATERIALS]: [{ ...line(), CiIDOptions: this.deviceOptions() }], products: [], supply: false });
		const page = this.byId("ticketForm") as FormPage;
		page.settled();
		page.getDomRef()?.querySelector(".nxMaskBody")?.scrollTo({ top: 0 });
		MessageToast.show(this.text("tn.createdNext"));
		this.ticketAdded();
	}
}
