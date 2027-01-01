import MessageToast from "sap/m/MessageToast";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import HashChanger from "sap/ui/core/routing/HashChanger";
import type JSONModel from "sap/ui/model/json/JSONModel";
import salesFormatter, { parseDecimal, showDecimal } from "../model/salesFormatter";
import { ApiError, request, type FieldError } from "../service/Api";
import { LEAD_SOURCES } from "../service/listFields";
import OrderBase, { O, R, type List } from "./OrderBase";
import { openRecord, toInstant, toLocal, type Field, type Option, type Values } from "./RecordDialog";

export type Row = Record<string, unknown> & { ID: string; "@odata.etag": string };
export interface Stage { ID: string; Name: string; Kind: "open" | "won" | "lost"; Probability: number; Position: number; Active: boolean; "@odata.etag": string }
export const LOST = ["price", "competitor", "no_budget", "no_need", "timing", "no_answer", "other"];
export const SOURCES = LEAD_SOURCES;
export const ACTIVITIES = ["call", "meeting", "task", "note", "email"];
export const UNITS = [["C62", "Stück"], ["HUR", "Stunde"], ["DAY", "Tag"], ["MON", "Monat"], ["ANN", "Jahr"], ["LS", "pauschal"], ["MTR", "Meter"], ["KMT", "Kilometer"], ["KGM", "Kilogramm"], ["SET", "Set"], ["XPK", "Packung"], ["XRO", "Rolle"]];
const NONE: Option = { key: "", text: "–" };
const EXACT = { Accept: "application/json;IEEE754Compatible=true" };
export const isId = (id: string | undefined) => /^[0-9a-f-]{36}$/i.test(id ?? "");

/**
 * Gemeinsames für den Vertrieb: exaktes Lesen, Dialoge für Belegkopf, Chance, Lead, Aktivität.
 * @namespace nexora.web.controller
 */
export default abstract class SalesBase extends OrderBase {
	sf = salesFormatter;

	/** Liest OData mit Dezimalzahlen als Zeichenkette. */
	protected read<T = Row>(path: string) { return request<T>("GET", `${O}/${path}`, undefined, EXACT); }
	protected async rows<T = Row>(path: string) { return (await this.read<List<T>>(path)).value; }
	protected goTo(hash: string) { HashChanger.getInstance().setHash(hash); }
	protected rowOf<T>(event: { getSource(): unknown }, model = "o") { return (event.getSource() as Control).getBindingContext(model)!.getObject() as T; }
	/** Wandelt Zahlenfelder um; Unlesbares meldet der Dialog am Feld. */
	decimals(values: Values, names: string[]): Record<string, string | null> {
		const bad: FieldError[] = [];
		const result = Object.fromEntries(names.map((name) => {
			const value = parseDecimal(values[name]);
			if (value === null) bad.push({ target: name, code: "INVALID_VALUE", message: this.text("sal.invalidNumber") });
			return [name, value || null];
		}));
		if (bad.length) throw new ApiError(422, "VALIDATION", this.text("order.checkInput"), bad);
		return result;
	}
	needed(values: Values, ...names: string[]) {
		const missing = names.filter((n) => !String(values[n] ?? "").trim()).map((target) => ({ target, code: "REQUIRED", message: this.text("order.required") }));
		if (missing.length) throw new ApiError(422, "VALIDATION", this.text("order.checkInput"), missing);
	}
	protected people() { return this.pickList("SalesPeople", "DisplayName"); }
	protected stages() { return this.rows<Stage>("PipelineStages?$orderby=Position"); }
	protected async partnerLists(partner: string) {
		if (!isId(partner)) return { ContactID: [NONE], SiteID: [NONE], OpportunityID: [NONE] };
		const [contacts, sites, chances] = await Promise.all([
			this.rows(`BusinessPartners(${partner})/Contacts?$select=ID,FirstName,LastName`), this.rows(`BusinessPartners(${partner})/Sites?$select=ID,Name,City`), this.rows(`Opportunities?$select=ID,Number,Title&$filter=PartnerID eq ${partner} and ClosedAt eq null`)
		]);
		const list = (rows: Row[], text: (r: Row) => string): Option[] => [NONE, ...rows.map((r) => ({ key: r.ID, text: text(r) }))];
		return {
			ContactID: list(contacts, (k) => [k.FirstName, k.LastName].filter(Boolean).join(" ")), SiteID: list(sites, (s) => [s.Name, s.City].filter(Boolean).join(", ")), OpportunityID: list(chances, (o) => `${o.Number as string} · ${o.Title as string}`)
		};
	}
	private follow(lists: string[]) {
		return async (name: string, model: JSONModel) => {
			if (name !== "PartnerID") return;
			const own = await this.partnerLists(model.getProperty("/PartnerID") as string) as Record<string, Option[]>;
			for (const key of lists) { model.setProperty(`/${key}`, ""); model.setProperty(`/options/${key}`, own[key]); }
		};
	}
	/** Vorhandenes Objekt ändern oder neues anlegen; liefert die Kennung. */
	protected async write(set: string, body: object, existing?: Row): Promise<string> {
		if (!existing) return (await request<Row>("POST", `${O}/${set}`, body)).ID;
		await request("PATCH", `${O}/${set}(${existing.ID})`, body, { "If-Match": existing["@odata.etag"] });
		return existing.ID;
	}
	protected remove(set: string, row: Row) { return request("DELETE", `${O}/${set}(${row.ID})`, undefined, { "If-Match": row["@odata.etag"] }); }

	// ── Belegkopf ──
	protected async editDocument(kind: "quote" | "order", existing?: Row, preset: { PartnerID?: string; OpportunityID?: string; Estimate?: boolean } = {}): Promise<string | undefined> {
		let id: string | undefined, lists: Record<string, Option[]> = {}, data: Values = {};
		const quote = kind === "quote", internal = this.may("sales.internal");
		if (!(await this.run(async () => {
			let partnerId = (existing?.PartnerID as string | undefined) ?? preset.PartnerID ?? "", title = (existing?.Title as string | undefined) ?? "", contact = (existing?.ContactID as string | undefined) ?? "";
			if (preset.OpportunityID) {
				const o = await this.read(`Opportunities(${preset.OpportunityID})`);
				[partnerId, title, contact] = [o.PartnerID as string, o.Title as string, (o.ContactID as string | null) ?? ""];
			}
			const [own, owners, terms, partner] = await Promise.all([
				this.partnerLists(partnerId), this.people(), this.pickList("PaymentTerms"), partnerId ? this.read(`BusinessPartners(${partnerId})?$select=Name`) : undefined
			]);
			lists = { ...own, OwnerID: [NONE, ...owners], PaymentTermID: [NONE, ...terms] };
			// Eine bereits geschlossene Chance bleibt wählbar, solange sie am Beleg steht
			const chance = existing?.Opportunity as Row | null | undefined;
			if (chance && !lists.OpportunityID.some((x) => x.key === chance.ID)) lists.OpportunityID.push({ key: chance.ID, text: `${chance.Number as string} · ${chance.Title as string}` });
			data = {
				PartnerID: partnerId, partnerName: partner?.Name ?? "", isNew: !existing, free: !existing && !preset.OpportunityID, form: preset.Estimate ? "estimate" : "quote", formHint: this.text("sal.formHint"), Title: title, ContactID: contact, SiteID: existing?.SiteID ?? "", OpportunityID: existing?.OpportunityID ?? preset.OpportunityID ?? "",
				OwnerID: existing?.OwnerID ?? this.session().id, PaymentTermID: existing?.PaymentTermID ?? "", DocumentDate: existing?.DocumentDate ?? "", ValidUntil: existing?.ValidUntil ?? "", DeliveryDate: existing?.DeliveryDate ?? "",
				CustomerReference: existing?.CustomerReference ?? "", DiscountPercent: showDecimal(existing?.DiscountPercent as string), Intro: existing?.Intro ?? "", Closing: existing?.Closing ?? "", InternalNote: existing?.InternalNote ?? ""
			};
		}))) return undefined;
		const fields: Field[] = [
			{ name: "Title", label: "sal.subject", required: true, group: "ma.g.what" }, { name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/free}" },
			...(quote && !existing ? [{ name: "form", label: "sal.form", type: "select" as const, options: this.options("sal.form.", ["quote", "estimate"]) }, { name: "formHint", label: "sal.form", type: "strip" as const, hint: "info", visible: "${r>/form} === 'estimate'" }] : []),
			{ name: "ContactID", label: "contact", type: "select", options: lists.ContactID, visible: "!!${r>/PartnerID}" }, { name: "SiteID", label: "sal.deliverySite", type: "select", options: lists.SiteID, visible: "!!${r>/PartnerID}" },
			...(existing ? [{ name: "DocumentDate", label: "sal.documentDate", type: "date" as const, required: true, group: "ma.g.terms" }] : []),
			{ ...(quote ? { name: "ValidUntil", label: "sal.validUntil", hint: "ma.validHint" } : { name: "DeliveryDate", label: "sal.deliveryDate" }), type: "date", ...(existing ? {} : { group: "ma.g.terms" }) },
			...(existing ? [{ name: "PaymentTermID", label: "sal.paymentTerm", type: "select" as const, options: lists.PaymentTermID }, { name: "DiscountPercent", label: "sal.documentDiscount", type: "number" as const }] : []),
			{ name: "CustomerReference", label: "sal.reference" }, { name: "OwnerID", label: "sal.owner", type: "select", options: lists.OwnerID }, { name: "OpportunityID", label: "sal.opportunity", type: "select", options: lists.OpportunityID, visible: "!!${r>/PartnerID}" },
			{ name: "Intro", label: "sal.intro", type: "area", maxLength: 5000, group: "ma.g.texts" }, { name: "Closing", label: "sal.closing", type: "area", maxLength: 5000 },
			...(internal ? [{ name: "InternalNote", label: "sal.internalNote", type: "area" as const, maxLength: 5000, hint: "sal.internalNoteHint" }] : [])
		];
		const saved = await openRecord(this, {
			title: this.text(existing ? "sal.editHeader" : quote ? (preset.Estimate ? "sal.estimate.create" : "sal.quote.create") : "sal.order.create"), data, fields, saveText: this.text(existing ? "save" : "create"), changed: this.follow(["ContactID", "SiteID", "OpportunityID"]),
			save: async (v) => {
				this.needed(v, "PartnerID", "Title");
				const ref = (name: string) => (v[name] as string) || null;
				const { DiscountPercent } = this.decimals(v, ["DiscountPercent"]);
				id = await this.write("SalesDocuments", {
					Title: v.Title, SiteID: ref("SiteID"), OpportunityID: ref("OpportunityID"), OwnerID: ref("OwnerID"), CustomerReference: v.CustomerReference, Intro: v.Intro, Closing: v.Closing, ...(internal ? { InternalNote: v.InternalNote } : {}),
					// Ohne Auswahl ergänzt der Server beim Anlegen Hauptansprechpartner, Datum und Gültigkeit
					...(existing || v.ContactID ? { ContactID: ref("ContactID") } : {}), ...(quote ? (existing || v.ValidUntil ? { ValidUntil: ref("ValidUntil") } : {}) : { DeliveryDate: ref("DeliveryDate") }),
					...(existing ? { DocumentDate: ref("DocumentDate"), PaymentTermID: ref("PaymentTermID"), DiscountPercent: DiscountPercent ?? "0" } : { Kind: kind, PartnerID: v.PartnerID, ...(quote ? { Estimate: v.form === "estimate" } : {}) })
				}, existing);
			}
		});
		if (saved) this.toast();
		return saved ? id : undefined;
	}

	// ── Verkaufschance ──
	protected async editOpportunity(existing?: Row, preset: { PartnerID?: string; StageID?: string } = {}): Promise<string | undefined> {
		let id: string | undefined, lists: Record<string, Option[]> = {}, data: Values = {}, stages: Stage[] = [];
		const internal = this.may("sales.internal");
		if (!(await this.run(async () => {
			const partnerId = (existing?.PartnerID as string | undefined) ?? preset.PartnerID ?? "";
			const [own, owners, all, partner] = await Promise.all([this.partnerLists(partnerId), this.people(), this.stages(), partnerId ? this.read(`BusinessPartners(${partnerId})?$select=Name`) : undefined]);
			stages = all.filter((s) => (s.Active && s.Kind === "open") || s.ID === existing?.StageID);
			lists = { ...own, OwnerID: [NONE, ...owners], StageID: stages.map((s) => ({ key: s.ID, text: s.Name })) };
			data = {
				PartnerID: partnerId, partnerName: partner?.Name ?? "", isNew: !existing, Title: existing?.Title ?? "", ContactID: existing?.ContactID ?? "", StageID: existing?.StageID ?? preset.StageID ?? stages[0]?.ID, Probability: String(existing?.Probability ?? stages[0]?.Probability ?? 0),
				ExpectedValue: showDecimal(existing?.ExpectedValue as string, 2), ExpectedOn: existing?.ExpectedOn ?? "", OwnerID: existing?.OwnerID ?? this.session().id, Source: existing?.Source ?? "other", Description: existing?.Description ?? "",
				open: !existing || stages.find((s) => s.ID === existing.StageID)?.Kind === "open"
			};
		}))) return undefined;
		const saved = await openRecord(this, {
			title: this.text(existing ? "sal.opportunity.edit" : "sal.opportunity.create"), data, saveText: this.text(existing ? "save" : "create"),
			fields: [
				{ name: "Title", label: "sal.subject", required: true, group: "ma.g.what" }, { name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/isNew}" },
				{ name: "ContactID", label: "contact", type: "select", options: lists.ContactID, visible: "!!${r>/PartnerID}" }, { name: "Description", label: "description", type: "area", maxLength: 5000 },
				...(internal ? [{ name: "ExpectedValue", label: "sal.expectedValue", type: "number" as const, group: "ma.g.value" }] : []), { name: "ExpectedOn", label: "sal.expectedOn", type: "date", ...(internal ? {} : { group: "ma.g.value" }) },
				{ name: "StageID", label: "sal.stage", type: "select", options: lists.StageID, visible: "!!${r>/open}" }, { name: "Probability", label: "sal.probability", type: "number", visible: "!!${r>/open}" },
				{ name: "OwnerID", label: "sal.owner", type: "select", options: lists.OwnerID, group: "ma.g.who" }, { name: "Source", label: "sal.leadSource", type: "select", options: this.options("sal.source.", SOURCES) }
			],
			changed: async (name, model) => {
				if (name === "StageID") model.setProperty("/Probability", String(stages.find((s) => s.ID === model.getProperty("/StageID"))?.Probability ?? 0));
				await this.follow(["ContactID"])(name, model);
			},
			save: async (v) => {
				this.needed(v, "PartnerID", "Title");
				const { ExpectedValue, Probability } = this.decimals(v, ["ExpectedValue", "Probability"]);
				if (Probability && !/^\d+$/.test(Probability)) throw new ApiError(422, "VALIDATION", "", [{ target: "Probability", code: "INVALID_VALUE", message: this.text("sal.invalidNumber") }]);
				id = await this.write("Opportunities", {
					...(existing ? {} : { PartnerID: v.PartnerID }), Title: v.Title, ContactID: v.ContactID || null, ...(v.open ? { StageID: v.StageID, Probability: Number(Probability ?? 0) } : {}), ...(internal ? { ExpectedValue: ExpectedValue ?? "0" } : {}),
					ExpectedOn: v.ExpectedOn || null, OwnerID: v.OwnerID || null, Source: v.Source, Description: v.Description
				}, existing);
			}
		});
		if (saved) this.toast();
		return saved ? id : undefined;
	}
	/** Phase wechseln; verlorene Chancen brauchen einen Grund. Das Ziehen auf dem Board nutzt denselben Weg. */
	protected async moveOpportunity(row: Row, stage: Stage): Promise<boolean> {
		const patch = (more: object = {}) => this.write("Opportunities", { StageID: stage.ID, ...more }, row);
		if (stage.Kind !== "lost") {
			if (!(await this.run(() => patch()))) return false;
			MessageToast.show(this.text("sal.movedTo", [row.Title as string, stage.Name]));
			return true;
		}
		return openRecord(this, {
			title: `${stage.Name}: ${row.Title as string}`, data: { LostReason: "", LostNote: "" }, saveText: this.text("sal.markLost"),
			fields: [{ name: "LostReason", label: "sal.lostReason", type: "select", required: true, options: this.options("sal.lost.", LOST) }, { name: "LostNote", label: "sal.lostNote", type: "area" }],
			save: (v) => patch({ LostReason: v.LostReason || null, LostNote: v.LostNote })
		});
	}

	// ── Aktivitäten ──
	protected async editActivity(preset: { PartnerID?: string; LeadID?: string; OpportunityID?: string; DocumentID?: string; Kind?: string }, existing?: Row): Promise<boolean> {
		let owners: Option[] = [];
		if (!(await this.run(async () => { owners = [NONE, ...(await this.people())]; }))) return false;
		const free = !existing && !Object.keys(preset).some((k) => k.endsWith("ID"));
		const saved = await openRecord(this, {
			title: this.text(existing ? "sal.activity.edit" : "sal.activity.create"), saveText: this.text(existing ? "save" : "create"),
			data: {
				Kind: existing?.Kind ?? preset.Kind ?? "call", Subject: existing?.Subject ?? "", Body: existing?.Body ?? "", PartnerID: "", partnerName: "", DueAt: existing?.DueAt ? toLocal(existing.DueAt as string) : "", OwnerID: existing?.OwnerID ?? this.session().id,
				done: !!existing?.DoneAt, Result: existing?.Result ?? ""
			},
			fields: [
				{ name: "Subject", label: "sal.subject", required: true, group: "ma.g.what" }, { name: "Kind", label: "sal.activityKind", type: "select", options: this.options("sal.activity.", ACTIVITIES) },
				...(free ? [{ name: "PartnerID", label: "customer", type: "partner" as const, required: true }] : []), { name: "Body", label: "sal.notes", type: "area", maxLength: 10_000 },
				{ name: "OwnerID", label: "sal.owner", type: "select", options: owners, group: "ma.g.who" }, { name: "DueAt", label: "sal.dueAt", type: "datetime", visible: "${r>/Kind} !== 'note'" },
				{ name: "done", label: "sal.done", type: "check", hint: "sal.doneHint", visible: "${r>/Kind} !== 'note'" }, { name: "Result", label: "sal.result", type: "area", maxLength: 5000, visible: "!!${r>/done} && ${r>/Kind} !== 'note'" }
			],
			save: async (v) => {
				this.needed(v, "Subject", ...(free ? ["PartnerID"] : []));
				const { Kind: _kind, ...refs } = preset;
				const note = v.Kind === "note";
				await this.write("Activities", {
					...(existing ? {} : refs), ...(free ? { PartnerID: v.PartnerID } : {}), Kind: v.Kind, Subject: v.Subject, Body: v.Body, OwnerID: v.OwnerID || null, DueAt: note ? null : (toInstant(v.DueAt) ?? null),
					...(note ? {} : { DoneAt: v.done ? ((existing?.DoneAt as string | null) ?? new Date().toISOString()) : null, Result: v.done ? v.Result : "" })
				}, existing);
			},
			...(existing ? { remove: { text: this.text("delete"), action: () => this.remove("Activities", existing) } } : {})
		});
		if (saved) this.toast();
		return saved;
	}
	protected async completeActivity(row: Row): Promise<boolean> {
		const saved = await openRecord(this, {
			title: `${this.text("sal.complete")}: ${row.Subject as string}`, saveText: this.text("sal.complete"), data: { Result: row.Result ?? "", next: "" },
			fields: [{ name: "Result", label: "sal.result", type: "area", maxLength: 5000 }, { name: "next", label: "sal.nextFollowUp", type: "datetime", hint: "sal.nextFollowUpHint" }],
			save: async (v) => {
				const next = toInstant(v.next);
				await this.write("Activities", { DoneAt: new Date().toISOString(), Result: v.Result }, row);
				if (next) await this.write("Activities", {
					Kind: row.Kind, Subject: row.Subject, DueAt: next, OwnerID: row.OwnerID, ...Object.fromEntries(["PartnerID", "LeadID", "OpportunityID", "DocumentID", "ContactID"].filter((k) => row[k]).map((k) => [k, row[k]]))
				});
			}
		});
		if (saved) this.toast();
		return saved;
	}

	// ── Lead ──
	protected async editLead(existing?: Row): Promise<string | undefined> {
		let id: string | undefined, owners: Option[] = [];
		const internal = this.may("sales.internal");
		if (!(await this.run(async () => { owners = [NONE, ...(await this.people())]; }))) return undefined;
		const names = ["Company", "FirstName", "LastName", "JobTitle", "Email", "Phone", "Website", "City", "Need"];
		const saved = await openRecord(this, {
			title: this.text(existing ? "sal.lead.edit" : "sal.lead.create"), saveText: this.text(existing ? "save" : "create"),
			data: { ...Object.fromEntries(names.map((n) => [n, existing?.[n] ?? ""])), Source: existing?.Source ?? "phone", OwnerID: existing?.OwnerID ?? this.session().id, ExpectedValue: showDecimal(existing?.ExpectedValue as string, 2) },
			fields: [
				{ name: "Company", label: "sal.company", group: "ma.g.customer" }, { name: "FirstName", label: "sal.firstName" }, { name: "LastName", label: "sal.lastName", hint: "sal.leadNameHint" }, { name: "JobTitle", label: "sal.jobTitle" }, { name: "City", label: "city" },
				{ name: "Email", label: "email", group: "ma.g.reach" }, { name: "Phone", label: "phone" }, { name: "Website", label: "website" },
				{ name: "Need", label: "sal.need", type: "area", maxLength: 5000, group: "sal.need" }, ...(internal ? [{ name: "ExpectedValue", label: "sal.expectedValue", type: "number" as const }] : []),
				{ name: "Source", label: "sal.leadSource", type: "select", options: this.options("sal.source.", SOURCES) }, { name: "OwnerID", label: "sal.owner", type: "select", options: owners }
			],
			save: async (v) => {
				const { ExpectedValue } = this.decimals(v, ["ExpectedValue"]);
				id = await this.write("Leads", { ...Object.fromEntries(names.map((n) => [n, v[n]])), Source: v.Source, OwnerID: v.OwnerID || null, ...(internal ? { ExpectedValue } : {}) }, existing);
			}
		});
		if (saved) this.toast();
		return saved ? id : undefined;
	}

	// ── Sprünge aus gemeinsamen Listen ──
	onOpenDocument(event: ListItemBase$PressEvent) {
		const row = this.rowOf<{ ID?: string; id?: string; Kind?: string; kind?: string }>(event);
		this.router().navTo((row.Kind ?? row.kind) === "order" ? "salesOrder" : "quote", { id: row.ID ?? row.id });
	}
	protected overview<T>() { return request<T>("GET", `${R}/sales/overview`); }
}
