import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const U = "/api/v1/portal/users";
// Nicht als Platzhalter ${…} schreiben: der UI5-Build ersetzt „version“ darin durch die Paketversion
const etag = (value: number) => `W/"${value}"`;
interface User { id: string; email: string; displayName: string; roles: string[]; active: boolean; self: boolean; version: number }
interface Custom { key: string; name: string; description: string }
interface Link { inviteUrl: string; emailed: boolean }

/**
 * Portalzugänge des eigenen Unternehmens; Grenzen und Schutz des letzten Kunden-Admins setzt der Server durch.
 * @namespace nexora.portal.controller
 */
export default class Users extends PortalController {
	private custom: Custom[] = [];
	onInit() {
		this.setJson("user", {});
		this.setJson("link", {});
		this.page("users", async () => {
			const data = await request<{ roles: string[]; custom: Custom[]; value: User[] }>("GET", U);
			this.custom = data.custom;
			return { ...data, value: data.value.map((u) => ({ ...u, roleText: u.roles.map((key) => this.role(key).name).join(", ") })), roleInfo: data.roles.map((key) => this.role(key)) };
		});
	}
	private role(key: string) {
		const own = this.custom.find((r) => r.key === key);
		return { key, name: own?.name ?? this.fmt.role.call(this, key), text: own ? own.description : this.text(`por.role.${key}`) };
	}
	private user(event: Button$PressEvent) { return event.getSource().getBindingContext("m")!.getObject() as User; }
	private edit(title: string, user: Partial<User>) {
		const own = user.roles ?? [];
		this.json("user").setData({ title, id: user.id ?? "", version: user.version, displayName: "", email: "", roles: (this.json("m").getProperty("/roles") as string[]).map((key) => ({ ...this.role(key), selected: own.includes(key) })) });
		void this.openDialog("PortalUser");
	}
	onInvite() { this.edit(this.text("por.inviteUser"), { roles: ["customer_contact"] }); }
	onRoles(event: Button$PressEvent) { const user = this.user(event); this.edit(this.text("por.rolesOf", [user.displayName]), user); }
	private showLink(link: Link) { this.json("link").setData(link); void this.openDialog("PortalInvite"); }

	async onSaveUser() {
		const { id, version, displayName, email, roles: all } = this.json("user").getData() as { id: string; version: number; displayName: string; email: string; roles: { key: string; selected: boolean }[] };
		const roles = all.filter((r) => r.selected).map((r) => r.key);
		if (!roles.length) { MessageBox.error(this.text("por.roleRequired")); return; }
		const dialog = this.byId("userDialog") as Dialog;
		let link: Link | undefined;
		const done = await this.run(async () => {
			if (id) await request("PATCH", `${U}/${id}`, { roles }, { "If-Match": etag(version) });
			else link = await request<Link>("POST", U, { displayName, email, roles });
		}, dialog);
		if (!done) return;
		dialog.close();
		// Wer sich selbst die Verwaltung entzieht, braucht eine neue Navigation
		if (id && (this.json("m").getProperty("/value") as User[]).find((u) => u.id === id)?.self) { window.location.reload(); return; }
		this.announce(this.text(id ? "por.saved" : "por.invited"));
		await this.reload();
		if (link) this.showLink(link);
	}
	onNewLink(event: Button$PressEvent) {
		const { id, displayName } = this.user(event);
		MessageBox.confirm(this.text("por.newLinkConfirm", [displayName]), {
			onClose: async (action: string | null) => {
				if (action !== (MessageBox.Action.OK as string)) return;
				let link: Link | undefined;
				if (await this.run(async () => { link = await request<Link>("POST", `${U}/${id}/invite`); })) this.showLink(link!);
			}
		});
	}
	onLock(event: Button$PressEvent) {
		const { id, version, active, displayName } = this.user(event);
		const save = async () => {
			if (await this.run(() => request("PATCH", `${U}/${id}`, { active: !active }, { "If-Match": etag(version) }))) this.announce(this.text("por.saved"));
			await this.reload();
		};
		if (!active) { void save(); return; }
		const lock = this.text("por.lock");
		MessageBox.confirm(this.text("por.lockConfirm", [displayName]), { actions: [lock, MessageBox.Action.CANCEL], emphasizedAction: lock, onClose: (action: string | null) => { if (action === lock) void save(); } });
	}
	async onCopyLink() {
		try {
			await navigator.clipboard.writeText(this.json("link").getProperty("/inviteUrl") as string);
			this.announce(this.text("por.copied"));
		} catch { MessageBox.information(this.text("por.copyFailed")); }
	}
}
