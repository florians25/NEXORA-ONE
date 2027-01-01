import type { Button$PressEvent } from "sap/m/Button";
import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SalesBase, { type Row, type Stage } from "./SalesBase";
import { editMaster, editPriceList } from "./SalesSettingsForms";

/**
 * Preislisten, Pipeline-Phasen, Segmente und Warengruppen.
 * @namespace nexora.web.controller
 */
export default class SalesSettings extends SalesBase {
	onInit() {
		this.setJson("s", { tab: "prices", lists: [], stages: [], segments: [], groups: [], loading: true, writable: this.may("sales.write"), products: this.may("product.write"), internal: this.may("sales.internal") });
		this.router().getRoute("salesSettings")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.json("s").setProperty("/tab", (event.getParameter("arguments") as { tab?: string }).tab ?? "prices");
			void this.load();
		});
	}
	private async load() {
		await this.run(async () => {
			const [lists, stages, segments, groups] = await Promise.all([
				this.may("sales.internal") ? this.rows("PriceLists?$expand=Customers($select=ID),Prices($select=ID)&$orderby=Name") : [], this.stages(), this.rows("Segments?$expand=Members($select=ID)&$orderby=Name"), this.groupTree()
			]);
			this.patchModel("s", { lists, stages, segments, groups });
		});
		this.json("s").setProperty("/loading", false);
	}
	/** Untergruppen stehen unter ihrer Warengruppe */
	private async groupTree() {
		const all: Row[] = [];
		for (let skip = 0; ; skip += 200) { const part = await this.rows(`ProductGroups?$expand=Products($select=ID)&$orderby=Name&$top=200&$skip=${skip}`); all.push(...part); if (part.length < 200) break; }
		const below = (id: string) => all.filter((g) => g.ParentID === id).map((g) => ({ ...g, Title: `\u2003\u2003${g.Name as string}`, Count: (g.Products as Row[]).length }));
		return all.filter((g) => !g.ParentID).flatMap((g) => { const own = below(g.ID); return [{ ...g, Title: g.Name, Count: (g.Products as Row[]).length + own.reduce((n, x) => n + x.Count, 0) }, ...own]; });
	}
	private changed(change: Promise<unknown>) { void change.then((ok) => { if (ok) void this.load(); }); }
	onTab(event: IconTabBar$SelectEvent) { this.router().navTo("salesSettings", { tab: event.getParameter("key") }, true); }

	onAddList() { this.changed(editPriceList(this)); }
	onOpenList(event: ListItemBase$PressEvent) { this.router().navTo("priceList", { id: this.rowOf<Row>(event, "s").ID }); }

	private stage(existing?: Stage) {
		const open = !existing || existing.Kind === "open";
		return editMaster(this, "PipelineStages", { create: "sal.stage.create", edit: "sal.stage.edit" }, [
			{ name: "Name", label: "name", required: true }, ...(open ? [{ name: "Probability", label: "sal.probability", type: "number" as const, required: true, hint: "sal.stage.probabilityHint" }] : []), { name: "Position", label: "sal.position", type: "number", required: true }, ...(open && existing ? [{ name: "Active", label: "sal.active", type: "check" as const }] : [])
		], { Name: existing?.Name ?? "", Probability: String(existing?.Probability ?? 50), Position: String(existing?.Position ?? this.suggestPosition()), Active: existing?.Active ?? true }, (v) => {
			const whole = (name: string) => { if (!/^\d{1,4}$/.test(String(v[name]).trim())) throw new ApiError(422, "VALIDATION", "", [{ target: name, code: "INVALID_VALUE", message: this.text("sal.invalidNumber") }]); return Number(v[name]); };
			return { Name: v.Name, Position: whole("Position"), ...(open ? { Probability: whole("Probability"), Active: v.Active } : {}) };
		}, existing as unknown as Row | undefined, false);
	}
	/** Neue Phasen gehören vor Gewonnen und Verloren. */
	private suggestPosition() { return Math.max(1, ...(this.json("s").getProperty("/stages") as Stage[]).filter((s) => s.Kind === "open").map((s) => s.Position)); }
	onAddStage() { this.changed(this.stage()); }
	onEditStage(event: Button$PressEvent) { this.changed(this.stage(this.rowOf<Stage>(event, "s"))); }
	/** Chancen der Phase ziehen erst um, dann wird sie gelöscht. */
	async onRemoveStage(event: Button$PressEvent) {
		const row = this.rowOf<Stage>(event, "s"), others = (this.json("s").getProperty("/stages") as Stage[]).filter((s) => s.Kind === "open" && s.Active && s.ID !== row.ID);
		if (!others.length) { this.showError(new ApiError(409, "", this.text("sal.stage.last"))); return; }
		this.changed(openRecord(this, {
			title: `${this.text("sal.stage.remove")}: ${row.Name}`, saveText: this.text("delete"), data: { target: others[0].ID }, fields: [{ name: "target", label: "sal.stage.moveTo", type: "select", options: others.map((s) => ({ key: s.ID, text: s.Name })) }],
			save: async (v) => { await request("POST", `${R}/sales/stages/${row.ID}/move`, { targetId: v.target }); await this.remove("PipelineStages", row as unknown as Row); }
		}));
	}
	private simple(set: string, key: string, existing?: Row) {
		const described = set === "Segments";
		return editMaster(this, set, { create: `sal.${key}.create`, edit: `sal.${key}.edit` }, [{ name: "Name", label: "name", required: true }, ...(described ? [{ name: "Description", label: "description", type: "area" as const, maxLength: 1000 }] : []), { name: "Active", label: "sal.active", type: "check" }],
			{ Name: existing?.Name ?? "", Description: existing?.Description ?? "", Active: existing?.Active ?? true }, (v) => ({ Name: v.Name, Active: v.Active, ...(described ? { Description: v.Description } : {}) }), existing, described);
	}
	onAddSegment() { this.changed(this.simple("Segments", "segment")); }
	onEditSegment(event: ListItemBase$PressEvent) { if (this.may("sales.write")) this.changed(this.simple("Segments", "segment", this.rowOf<Row>(event, "s"))); }
	/** Warengruppe oder Untergruppe; eine Gruppe mit Untergruppen bleibt oben */
	private group(existing?: Row) {
		const all = this.json("s").getProperty("/groups") as Row[], parents = all.filter((g) => !g.ParentID && g.ID !== existing?.ID && g.Active), top = existing && all.some((g) => g.ParentID === existing.ID);
		return editMaster(this, "ProductGroups", { create: "sal.group.create", edit: "sal.group.edit" }, [
			{ name: "Name", label: "name", required: true, maxLength: 100 }, ...(top ? [] : [{ name: "ParentID", label: "sal.group.parent", type: "select" as const, options: [{ key: "", text: this.text("sal.group.top") }, ...parents.map((g) => ({ key: g.ID, text: g.Name as string }))] }]), { name: "Active", label: "sal.active", type: "check" }
		], { Name: existing?.Name ?? "", ParentID: existing?.ParentID ?? "", Active: existing?.Active ?? true }, (v) => ({ Name: v.Name, Active: v.Active, ...(top ? {} : { ParentID: v.ParentID || null }) }), existing);
	}
	onAddGroup() { this.changed(this.group()); }
	onEditGroup(event: ListItemBase$PressEvent) { if (this.may("product.write")) this.changed(this.group(this.rowOf<Row>(event, "s"))); }
}
