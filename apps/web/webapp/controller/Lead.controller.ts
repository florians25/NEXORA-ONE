import type { Button$PressEvent } from "sap/m/Button";
import { showDecimal } from "../model/salesFormatter";
import { loadDocumentFlow } from "../service/documentFlow";
import { pathOf } from "../service/workPage";
import { request } from "../service/Api";
import { R } from "./OrderBase";
import { openRecord, type Option, type Values } from "./RecordDialog";
import { LOST } from "./SalesBase";
import SalesObject from "./SalesObject";

/**
 * @namespace nexora.web.controller
 */
export default class Lead extends SalesObject {
	onInit() { this.startWork(["lead"], ["contactCard"], [["sales.read", "SalesActivities", "activityHost"]], []); }
	protected shown() { void this.run(() => loadDocumentFlow(this, "lead", this.id)); }
	protected activityOf() { return { LeadID: this.id }; }
	protected async fetch(id: string) {
		const [lead, activities, history] = await Promise.all([
			this.read(`Leads(${id})?$expand=Owner($select=DisplayName),Opportunity($select=ID,Number,Title)${this.may("partner.read") ? ",Partner($select=ID,Name,Number)" : ""}`), this.activities("LeadID", id), this.history(id)
		]);
		const open = !["converted", "lost"].includes(lead.Status as string), write = this.may("sales.write");
		const ended = lead.Status === "lost", steps = ended ? ["new", "lost"] : ["new", "contacted", "qualified", "converted"], at = steps.indexOf(lead.Status as string);
		return { ...lead, activities, history, path: pathOf(steps.map((s) => this.sf.leadStatus.call(this, s)), at, ended ? "ended" : at === 3 ? "done" : "current"), name: lead.Company || [lead.FirstName, lead.LastName].filter(Boolean).join(" "), person: [lead.FirstName, lead.LastName].filter(Boolean).join(" "), internal: this.may("sales.internal"), editable: open && write, reopen: lead.Status === "lost" && write };
	}
	onNavBack() { this.router().navTo("leads"); }
	onEdit() { if (this.json("o").getProperty("/editable")) void this.after(this.editLead(this.data())); }
	onStatus(event: Button$PressEvent) {
		const status = event.getSource().data("to") as string;
		if (status !== "lost") { void this.run(() => this.write("Leads", { Status: status }, this.data())).then(() => this.load()); return; }
		void this.after(openRecord(this, {
			title: this.text("sal.markLost"), saveText: this.text("sal.markLost"), data: { LostReason: "" }, fields: [{ name: "LostReason", label: "sal.lostReason", type: "select", required: true, options: this.options("sal.lost.", LOST) }],
			save: (v) => this.write("Leads", { Status: "lost", LostReason: v.LostReason || null }, this.data())
		}));
	}
	/** Mögliche Dubletten stehen zur Wahl, bevor ein neuer Partner entsteht. */
	async onConvert() {
		const lead = this.data();
		let matches: { id: string; name: string; number: string }[] = [], result: { partnerId?: string; opportunityId?: string | null } = {};
		const partners = this.may("partner.write");
		if (!(await this.run(async () => {
			if (partners) matches = (await request<{ value: typeof matches }>("GET", `${R}/partners/duplicates?${new URLSearchParams({ name: (lead as unknown as { name: string }).name, ...(lead.Email ? { email: lead.Email as string } : {}) }).toString()}`)).value;
		}))) return;
		const targets: Option[] = [...(partners ? [{ key: "new", text: this.text("sal.convert.new") }] : []), ...matches.map((m) => ({ key: m.id, text: `${m.name} (${m.number})` })), { key: "other", text: this.text("sal.convert.other") }];
		const internal = this.may("sales.internal");
		const saved = await openRecord(this, {
			title: this.text("sal.convert"), saveText: this.text("sal.convert"),
			data: { hint: matches.length ? this.text("sal.convert.duplicates", [String(matches.length)]) : "", target: matches[0]?.id ?? targets[0].key, PartnerID: "", partnerName: "", createContact: true, chance: true, title: (lead.Need as string).split("\n")[0].slice(0, 200) || (lead as unknown as { name: string }).name, value: showDecimal(lead.ExpectedValue as string, 2), expectedOn: "" },
			fields: [
				{ name: "hint", label: "sal.state", type: "strip", visible: "!!${r>/hint}" }, { name: "target", label: "sal.convert.target", type: "select", options: targets, group: "ma.g.customer" }, { name: "PartnerID", label: "customer", type: "partner", required: true, visible: "${r>/target} === 'other'" },
				{ name: "createContact", label: "contact", type: "check", hint: "sal.convert.contactHint", visible: "${r>/target} !== 'new'" }, { name: "chance", label: "sal.opportunity", type: "check", hint: "sal.convert.chanceHint", group: "sal.opportunity" },
				{ name: "title", label: "sal.subject", required: true, visible: "!!${r>/chance}" }, ...(internal ? [{ name: "value", label: "sal.expectedValue", type: "number" as const, visible: "!!${r>/chance}" }] : []), { name: "expectedOn", label: "sal.expectedOn", type: "date", visible: "!!${r>/chance}" }
			],
			save: async (v: Values) => {
				this.needed(v, ...(v.target === "other" ? ["PartnerID"] : []), ...(v.chance ? ["title"] : []));
				const { value } = internal ? this.decimals(v, ["value"]) : { value: null };
				result = await request("POST", `${R}/sales/leads/${lead.ID}/convert`, {
					...(v.target === "new" ? {} : { partnerId: v.target === "other" ? v.PartnerID : v.target, createContact: v.createContact }), ...(v.chance ? { opportunity: { title: v.title, ...(value ? { expectedValue: value } : {}), expectedOn: v.expectedOn || null } } : {})
				}, { "If-Match": lead["@odata.etag"] });
			}
		});
		if (!saved) return;
		this.toast();
		if (result.opportunityId) this.router().navTo("opportunity", { id: result.opportunityId }); else await this.load();
	}
	onOpenPartner() { this.router().navTo("partner", { id: this.data().PartnerID as string }); }
}
