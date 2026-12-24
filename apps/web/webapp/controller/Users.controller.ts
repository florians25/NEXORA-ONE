import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { SegmentedButtonItem$PressEvent } from "sap/m/SegmentedButtonItem";
import { request } from "../service/Api";
import BaseController from "./BaseController";

interface User { id: string; displayName: string; email: string; active: boolean; version: number; roles: { id: string }[]; partnerId: string | null; pending: boolean }
interface Role { id: string; key: string; name: string; external: boolean }

/**
 * @namespace nexora.web.controller
 */
export default class Users extends BaseController {
	private roles: Role[] = [];

	onInit() {
		this.setJson("users", { value: [], loading: true });
		this.setJson("edit", {});
		this.setJson("link", {});
		this.router().getRoute("users")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		try {
			const [users, roles] = await Promise.all([request<{ value: User[] }>("GET", "/api/v1/users"), request<{ value: Role[] }>("GET", "/api/v1/roles")]);
			this.roles = roles.value.map((r) => ({ ...r, name: r.name || this.text(`role.${r.key}`) }));
			this.json("users").setData({ value: users.value });
		} catch (e) { this.showError(e); }
		this.json("users").setProperty("/loading", false);
	}

	async onInvite() {
		let partners: object[] = [];
		if (!(await this.run(async () => {
			partners = (await request<{ value: object[] }>("GET", "/odata/v4/BusinessPartners?$select=ID,Name,Number&$filter=IsCustomer eq true and Status eq 'active'")).value;
		}))) return;
		this.json("edit").setData({ isNew: true, external: false, displayName: "", email: "", active: true, roleIds: [], partnerId: "", partners, roles: this.roles.filter((r) => !r.external) });
		void this.openDialog("User");
	}
	onAudience(event: SegmentedButtonItem$PressEvent) {
		const external = event.getSource().data("external") === "true";
		this.json("edit").setData({ external, roleIds: [], partnerId: "", roles: this.roles.filter((r) => r.external === external) }, true);
	}
	onOpen(event: ListItemBase$PressEvent) {
		const user = event.getSource().getBindingContext("users")!.getObject() as User;
		this.json("edit").setData({ ...user, isNew: false, external: !!user.partnerId, roleIds: user.roles.map((r) => r.id), roles: this.roles.filter((r) => r.external === !!user.partnerId) });
		void this.openDialog("User");
	}
	async onSaveUser() {
		const e = this.json("edit").getData() as User & { isNew: boolean; external: boolean; roleIds: string[] };
		const dialog = this.byId("userDialog") as Dialog;
		if (!e.roleIds.length || (e.isNew && e.external && !e.partnerId)) { MessageBox.error(this.text(e.roleIds.length ? "customerRequired" : "roleRequired")); return; }
		let link: { inviteUrl: string; emailed: boolean } | undefined;
		const ok = await this.run(async () => {
			if (e.isNew) {
				link = await request<{ inviteUrl: string; emailed: boolean }>("POST", "/api/v1/users", {
					email: e.email, displayName: e.displayName, roleIds: e.roleIds, ...(e.external ? { partnerId: e.partnerId } : {})
				});
			} else await request("PATCH", `/api/v1/users/${e.id}`, { version: e.version, active: e.active, roleIds: e.roleIds });
		}, dialog);
		if (!ok) return;
		dialog.close();
		if (link) this.showLink(link); else MessageToast.show(this.text("saved"));
		void this.load();
	}
	onMfaReset() {
		const e = this.json("edit").getData() as User;
		MessageBox.confirm(this.text("sec.mfaResetConfirm", [e.displayName]), {
			onClose: async (action: string | null) => {
				if (action !== (MessageBox.Action.OK as string) || !(await this.run(() => request("POST", `/api/v1/users/${e.id}/mfa-reset`)))) return;
				(this.byId("userDialog") as Dialog).close();
				MessageToast.show(this.text("sec.mfaResetDone"));
				void this.load();
			}
		});
	}
	onReset() {
		const e = this.json("edit").getData() as User;
		MessageBox.confirm(this.text("resetConfirm", [e.displayName]), {
			onClose: async (action: string | null) => {
				if (action !== (MessageBox.Action.OK as string)) return;
				let link: { inviteUrl: string; emailed: boolean };
				if (await this.run(async () => { link = await request("POST", `/api/v1/users/${e.id}/invite`); })) {
					(this.byId("userDialog") as Dialog).close();
					this.showLink(link!);
				}
			}
		});
	}
	private showLink(link: { inviteUrl: string; emailed: boolean }) { this.json("link").setData({ url: link.inviteUrl, emailed: link.emailed }); void this.openDialog("InviteLink"); }
	async onCopyLink() {
		try {
			await navigator.clipboard.writeText(this.json("link").getProperty("/url") as string);
			MessageToast.show(this.text("copied"));
		} catch { MessageToast.show(this.text("copyFailed")); }
	}
}
