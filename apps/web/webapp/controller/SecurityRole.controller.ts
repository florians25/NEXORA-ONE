import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { Select$ChangeEvent } from "sap/m/Select";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import securityFormatter from "../model/securityFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const R = "/api/v1/roles";
interface Role { id: string; key: string; name: string; description: string; external: boolean; system: boolean; permissions: string[]; version: number; members: number }
interface Permission { key: string; area: string; external: boolean; grantable: boolean }
interface Line extends Permission { on: boolean; compared: boolean; shown: boolean }
interface Effect { displayName: string; email: string; gains: string[]; losses: string[] }

/**
 * Rolle mit Berechtigungsmatrix, Vergleich und Wirkung auf die Personen, die sie haben.
 * @namespace nexora.web.controller
 */
export default class SecurityRole extends BaseController {
	sf = securityFormatter;
	private roles: Role[] = [];
	private catalogue: Permission[] = [];
	private id = "";

	onInit() {
		this.setJson("r", { loading: true, areas: [], options: [], effects: [], role: {}, compare: "", differences: false });
		this.router().getRoute("securityRole")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const args = event.getParameter("arguments") as { id: string; "?query"?: { from?: string } };
			this.id = args.id;
			void this.load(args["?query"]?.from);
		});
	}
	private async load(from?: string) {
		const model = this.json("r");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [roles, permissions] = await Promise.all([request<{ value: Role[] }>("GET", R), request<{ value: Permission[] }>("GET", "/api/v1/permissions")]);
			this.roles = roles.value;
			this.catalogue = permissions.value;
			const source = this.roles.find((r) => r.id === (from ?? this.id)), isNew = this.id === "new";
			if (!isNew && !source) { void this.router().getTargets()!.display("notFound"); return; }
			const role = isNew
				? { id: "", key: "", name: source ? this.text("sec.copyOf", [this.title(source)]) : "", description: source?.description ?? "", external: source?.external ?? false, system: false, permissions: source?.permissions ?? [], version: 0, members: 0 }
				: { ...source!, name: this.title(source!) };
			// Wer weniger darf als die Rolle, kann sie ansehen, aber nicht ändern
			const editable = !role.system && this.session().permissions.includes("security.manage") && (isNew || role.permissions.every((k) => this.catalogue.find((p) => p.key === k)?.grantable));
			model.setData({ loading: false, isNew, editable, role, differences: false, compare: source && isNew ? source.id : "", effects: null, options: [{ id: "", text: "–" }, ...this.roles.filter((r) => r.id !== role.id).map((r) => ({ id: r.id, text: this.title(r) }))] });
			this.build(new Set(role.permissions.filter((k) => !isNew || this.catalogue.find((p) => p.key === k)?.grantable)));
		});
		model.setProperty("/loading", false);
	}
	private title(role: Role) { return this.sf.roleName.call(this, role.key, role.name); }
	/** Matrix nach Bereich; für Kundenrollen nur Rechte, die Kunden überhaupt haben können */
	private build(on: Set<string>) {
		const { role, compare, differences } = this.json("r").getData() as { role: Role; compare: string; differences: boolean };
		const other = new Set(this.roles.find((r) => r.id === compare)?.permissions);
		const lines: Line[] = this.catalogue.filter((p) => !role.external || p.external).map((p) => ({ ...p, on: on.has(p.key), compared: other.has(p.key), shown: !differences || on.has(p.key) !== other.has(p.key) }));
		const areas = [...new Set(lines.map((l) => l.area))].map((area) => { const own = lines.filter((l) => l.area === area); return { area, lines: own.filter((l) => l.shown), count: `${own.filter((l) => l.on).length} / ${own.length}` }; });
		this.json("r").setProperty("/areas", areas.filter((a) => a.lines.length));
		this.json("r").setProperty("/all", lines);
	}
	private selected(): Set<string> {
		const model = this.json("r"), all = new Map((model.getProperty("/all") as Line[]).map((l) => [l.key, l.on]));
		for (const a of model.getProperty("/areas") as { lines: Line[] }[]) for (const l of a.lines) all.set(l.key, l.on);
		return new Set([...all].filter(([, v]) => v).map(([k]) => k));
	}
	onChanged() { this.build(this.selected()); this.json("r").setProperty("/effects", null); }
	onAudience(event: Select$ChangeEvent) {
		this.json("r").setProperty("/role/external", event.getParameter("selectedItem")!.getKey() === "x");
		this.onChanged();
	}
	onBack() { this.router().navTo("security", { tab: "roles" }); }
	onCopy() { this.router().navTo("securityRole", { id: "new", "?query": { from: this.id } }); }

	async onPreview() {
		await this.run(async () => {
			const { value } = await request<{ value: Effect[] }>("POST", `${R}/${this.id}/preview`, { permissions: [...this.selected()] });
			this.json("r").setProperty("/effects", value);
			await this.openDialog("SecurityEffect");
		});
	}
	/** Vorhandene Rollen zeigen erst die Wirkung; gespeichert wird im Dialog */
	async onSave() {
		const { role, isNew } = this.json("r").getData() as { role: Role; isNew: boolean };
		if (!role.name.trim()) { MessageBox.error(this.text("sec.roleNameNeeded")); return; }
		if (!this.selected().size) { MessageBox.error(this.text("sec.permissionNeeded")); return; }
		if (!isNew) { await this.onPreview(); return; }
		let id = "";
		if (!(await this.run(async () => { id = (await request<{ id: string }>("POST", R, { name: role.name, description: role.description, external: role.external, permissions: [...this.selected()] })).id; }))) return;
		MessageToast.show(this.text("saved"));
		this.router().navTo("securityRole", { id }, true);
	}
	async onApply() {
		const role = this.json("r").getProperty("/role") as Role, dialog = this.byId("effectDialog") as Dialog;
		if (!(await this.run(() => request("PATCH", `${R}/${this.id}`, { name: role.name, description: role.description, permissions: [...this.selected()] }, { "If-Match": `W/"${role.version}"` }), dialog))) return;
		dialog.close();
		MessageToast.show(this.text("saved"));
		await this.load();
	}
	onDelete() {
		const role = this.json("r").getProperty("/role") as Role, action = this.text("delete");
		MessageBox.confirm(this.text("sec.roleDeleteConfirm", [role.name]), { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: async (chosen: string | null) => {
			if (chosen === action && await this.run(() => request("DELETE", `${R}/${role.id}`, undefined, { "If-Match": `W/"${role.version}"` }))) this.onBack();
		} });
	}
}
