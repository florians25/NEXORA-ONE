import type Dialog from "sap/m/Dialog";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type { Input$SuggestEvent } from "sap/m/Input";
import MessageToast from "sap/m/MessageToast";
import type { Ticket } from "../model/types";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const O = "/odata/v4";
type List = { value: Record<string, unknown>[] };
const NONE = { ID: "", Name: "–" };

/**
 * Gemeinsames Formular zum Melden und Bearbeiten von Tickets.
 * @namespace nexora.web.controller
 */
export default abstract class TicketFormController extends BaseController {
	private suggestTimer: ReturnType<typeof setTimeout>;
	private articleTimer: ReturnType<typeof setTimeout>;
	protected abstract ticketSaved(id: string): void;
	protected may(permission: string) { return this.session().permissions.includes(permission); }

	async openTicketForm(partnerId?: string, ticket?: Ticket) {
		const internal = this.may("ticket.internal");
		const data = {
			ID: ticket?.ID, etag: ticket?.["@odata.etag"], Type: ticket?.Type ?? "incident", PartnerID: ticket?.PartnerID ?? partnerId ?? "", partnerName: ticket?.Partner?.Name ?? "",
			Title: ticket?.Title ?? "", Description: ticket?.Description ?? "", Impact: String(ticket?.Impact ?? 3), Urgency: String(ticket?.Urgency ?? 3),
			SiteID: ticket?.SiteID ?? "", ContactID: ticket?.ContactID ?? "", CategoryID: ticket?.CategoryID ?? "", AssigneeID: ticket?.AssigneeID ?? "",
			templates: [] as object[], TemplateID: "", QueueID: "", internal, write: this.may("ticket.write"), partners: [] as object[], sites: [NONE], contacts: [NONE], categories: [NONE], agents: [NONE], suggestions: [] as object[]
		};
		const model = this.setJson("form", data);
		await this.run(async () => {
			if (partnerId && !ticket) model.setProperty("/partnerName", (await request<{ Name: string }>("GET", `${O}/BusinessPartners(${partnerId})?$select=Name`)).Name);
			if (internal) {
				// Ausgeschiedene Einträge bleiben nur wählbar, wenn sie bereits eingetragen sind
				const lists = await Promise.all(["TicketCategories?$select=ID,Name,Active", "Agents?$select=ID,DisplayName,Active"].map((u) => request<List>("GET", `${O}/${u}`)));
				const usable = (list: List, current: string) => [NONE, ...list.value.filter((x) => x.Active || x.ID === current).map((x) => ({ ID: x.ID, Name: x.Name ?? x.DisplayName }))];
				model.setProperty("/categories", usable(lists[0], data.CategoryID));
				model.setProperty("/agents", usable(lists[1], data.AssigneeID));
				if (!ticket) model.setProperty("/templates", (await request<List>("GET", `${O}/TicketTemplates?$filter=Active eq true&$orderby=Name`)).value);
			}
			await this.loadPartnerLists();
			await this.openDialog("TicketForm");
		});
	}

	private async loadPartnerLists() {
		const model = this.json("form");
		const partner = model.getProperty("/PartnerID") as string;
		if (!partner) { model.setProperty("/sites", [NONE]); model.setProperty("/contacts", [NONE]); return; }
		const [sites, contacts] = await Promise.all([
			request<List>("GET", `${O}/BusinessPartners(${partner})/Sites?$select=ID,Name`),
			model.getProperty("/internal") ? request<List>("GET", `${O}/BusinessPartners(${partner})/Contacts?$select=ID,FirstName,LastName`) : { value: [] }
		]);
		if (model.getProperty("/PartnerID") !== partner) return; // inzwischen anderer Kunde gewählt
		model.setProperty("/sites", [NONE, ...sites.value]);
		model.setProperty("/contacts", [NONE, ...contacts.value.map((k) => ({ ID: k.ID, Name: [k.FirstName, k.LastName].filter(Boolean).join(" ") }))]);
	}

	/** Vorlage füllt Betreff, Leitfragen und Einordnung; eine schon geschriebene Beschreibung bleibt stehen */
	onTemplate() {
		const model = this.json("form"), f = model.getData() as { templates: Record<string, string | number | null>[]; TemplateID: string; Description: string; filled?: string };
		const t = f.templates.find((x) => x.ID === f.TemplateID);
		const questions = t ? String(t.Questions ?? "").split("\n").filter((x) => x.trim()).map((x) => `${x}\n`).join("\n") : "";
		const untouched = !f.Description.trim() || f.Description === f.filled;
		model.setData({ ...f, ...(untouched ? { Description: questions, filled: questions } : {}), ...(t ? { Type: t.Type, Title: t.Title, Impact: String(t.Impact), Urgency: String(t.Urgency), CategoryID: t.CategoryID ?? "", QueueID: t.QueueID ?? "" } : { QueueID: "" }) });
	}

	/** Passende Wissensartikel zum Betreff anbieten, noch bevor das Ticket entsteht. */
	onTitleInput(event: InputBase$ChangeEvent) {
		const model = this.json("form");
		const q = ((event.getSource() as unknown as { getValue(): string }).getValue() ?? "").trim();
		clearTimeout(this.articleTimer);
		if (model.getProperty("/ID") || !this.may("knowledge.read")) return;
		if (q.length < 4) { model.setProperty("/suggestions", []); return; }
		this.articleTimer = setTimeout(async () => {
			try {
				model.setProperty("/suggestions", (await request<List>("GET", `/api/v1/knowledge/suggest?q=${encodeURIComponent(q.slice(0, 200))}`)).value);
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
	onPartnerChange(_event: InputBase$ChangeEvent) {
		const model = this.json("form");
		model.setProperty("/SiteID", "");
		model.setProperty("/ContactID", "");
		void this.run(() => this.loadPartnerLists());
	}

	async onSaveTicket() {
		const f = this.json("form").getData() as Record<string, string> & { internal: boolean; write: boolean };
		const body = {
			Title: f.Title, Description: f.Description, Impact: Number(f.Impact), Urgency: Number(f.Urgency), SiteID: f.SiteID || null,
			...(f.internal ? { ContactID: f.ContactID || null, CategoryID: f.CategoryID || null } : {}),
			...(f.write ? { AssigneeID: f.AssigneeID || null } : {}),
			...(f.ID ? {} : { Type: f.Type, ...(f.QueueID && f.write ? { QueueID: f.QueueID } : {}), ...(f.PartnerID ? { PartnerID: f.PartnerID } : {}) })
		};
		const dialog = this.byId("ticketForm") as Dialog;
		let id = f.ID;
		const saved = await this.run(async () => {
			if (id) await request("PATCH", `${O}/Tickets(${id})`, body, { "If-Match": f.etag });
			else {
				id = (await request<{ ID: string }>("POST", `${O}/Tickets`, body)).ID;
				const steps = (f.templates as unknown as { ID: string; StepTemplateID: string | null }[]).find((x) => x.ID === f.TemplateID)?.StepTemplateID;
				// Das Ticket steht schon: Fehlt nur die Checkliste, sagt es die Meldung, statt ein zweites anzulegen
				if (steps && f.write) try { await request("POST", `/api/v1/tickets/${id}/steps/from-template`, { templateId: steps }); } catch (e) { this.showError(e); }
			}
		}, dialog);
		if (!saved) return;
		dialog.close();
		MessageToast.show(this.text("saved"));
		this.ticketSaved(id);
	}
}
