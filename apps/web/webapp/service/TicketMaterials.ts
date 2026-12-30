import type { Button$PressEvent } from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "./Api";
import { orNull } from "./itsmTools";

const O = "/odata/v4", M = `${O}/TicketMaterials`;
interface Material {
	"@odata.etag": string; ID: string; ProductID: string | null; Name: string; Quantity: string; Unit: string; CiID: string | null; OrderID: string | null;
	Product?: { Number: string } | null; Ci?: { Name: string } | null; Order?: { Number: string } | null;
}

/** Angefordertes Material am Ticket: Positionen pflegen, Artikel zuordnen und alles mit einem Klick besorgen. Fragment „TicketMaterials“, Modell „mt“. */
export default class TicketMaterials {
	private ticketId = "";
	private partnerId = "";
	private host: Promise<void> | undefined;
	constructor(private readonly owner: BaseController, private readonly box: VBox, private readonly changed: () => Promise<void>) { owner.setJson("mt", { rows: [] }); }
	private may(permission: string) { return this.owner.session().permissions.includes(permission); }

	async load(ticket: { id: string; partnerId: string; type: string; editable: boolean }) {
		Object.assign(this, { ticketId: ticket.id, partnerId: ticket.partnerId });
		const expand = [["product.read", "Product($select=Number)"], ["ci.read", "Ci($select=Name)"], ["sales.read", "Order($select=Number)"]].filter(([right]) => this.may(right!)).map(([, part]) => part).join(",");
		try {
			const { value } = await request<{ value: Material[] }>("GET", `${O}/Tickets(${ticket.id})/Materials${expand ? `?$expand=${expand}` : ""}`);
			if (this.ticketId !== ticket.id) return;
			this.box.setVisible(ticket.type === "material" || value.length > 0);
			const open = value.filter((x) => !x.OrderID), t = (key: string) => this.owner.text(key);
			this.owner.json("mt").setData({
				rows: value.map((x) => ({
					...x, editable: ticket.editable && !x.OrderID, amount: `${toInput(x.Quantity)} ${x.Unit}`.trim(), detail: [x.Product?.Number, x.Ci?.Name].filter(Boolean).join(" · "),
					statusText: x.OrderID ? t("tn.mat.ordered") : x.ProductID ? t("tn.mat.ready") : t("tn.mat.noArticle"), state: x.OrderID ? "Success" : x.ProductID ? "Information" : "Warning"
				})),
				count: value.length, editable: ticket.editable, missing: open.some((x) => !x.ProductID), ready: open.some((x) => x.ProductID), maySupply: ticket.editable && this.may("stock.write") && this.may("sales.write")
			});
			if (this.box.getVisible()) await (this.host ??= this.create());
		} catch (e) { this.owner.showError(e); }
	}
	private async create() { this.box.addItem(await this.owner.loadFragment({ name: "nexora.web.fragment.TicketMaterials" }) as Control); }
	private row(event: Button$PressEvent) { return (event.getSource() as Control).getBindingContext("mt")!.getObject() as Material; }

	async edit(row?: Material) {
		const t = (key: string) => this.owner.text(key);
		const devices = this.may("ci.read") ? (await request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/ConfigurationItems?${new URLSearchParams({ $select: "ID,Name", $filter: `PartnerID eq ${this.partnerId}`, $orderby: "Name", $top: "200" }).toString()}`)).value : [];
		const saved = await openRecord(this.owner, {
			title: t(row ? "tn.mat.edit" : "tn.mat.add"), page: false,
			fields: [
				{ name: "ProductID", label: "tn.material", type: this.may("product.read") ? "product" : "text", nameIn: "Name", required: true, hint: "tn.materialHint" }, { name: "Quantity", label: "pur.quantity", type: "number", required: true },
				{ name: "CiID", label: "tn.forDevice", type: "select", options: [{ key: "", text: "–" }, ...devices.map((d) => ({ key: d.ID, text: d.Name }))] }
			],
			data: { ProductID: row?.ProductID ?? "", Name: row?.Name ?? "", Quantity: row ? toInput(row.Quantity) : "1", CiID: row?.CiID ?? "" },
			save: (v) => {
				const body = { Name: String(v.Name).trim(), ProductID: orNull(v.ProductID), Quantity: toDecimal(v.Quantity), CiID: orNull(v.CiID) };
				return row ? request("PATCH", `${M}(${row.ID})`, body, { "If-Match": row["@odata.etag"] }) : request("POST", M, { TicketID: this.ticketId, ...body });
			}
		});
		if (saved) await this.changed();
	}
	onAdd = () => { void this.owner.run(() => Promise.resolve()).then(() => this.edit()).catch((e: unknown) => this.owner.showError(e)); };
	onEdit = (event: Button$PressEvent) => { const row = this.row(event); void this.edit(row).catch((e: unknown) => this.owner.showError(e)); };
	onDelete = (event: Button$PressEvent) => {
		const row = this.row(event), remove = this.owner.text("delete");
		MessageBox.confirm(this.owner.text("tn.mat.deleteConfirm", [row.Name]), {
			actions: [remove, MessageBox.Action.CANCEL], emphasizedAction: remove,
			onClose: (action: string | null) => { if (action === remove) void this.owner.run(() => request("DELETE", `${M}(${row.ID})`, undefined, { "If-Match": row["@odata.etag"] })).then(() => this.changed()); }
		});
	};
	/** Legt den Kundenauftrag an und reserviert oder meldet Bedarf; bestellt und eingebucht wird danach im Reiter „Teile“ */
	onSupply = () => {
		void this.owner.run(() => request("POST", `/api/v1/tickets/${this.ticketId}/materials/supply`, { operationId: crypto.randomUUID() })).then(async (ok) => {
			if (!ok) return;
			MessageToast.show(this.owner.text("tn.mat.supplied"));
			this.owner.json("t").setProperty("/tab", "parts");
			await this.changed();
		});
	};
	onOrder = (event: Button$PressEvent) => { this.owner.router().navTo("salesOrder", { id: this.row(event).OrderID! }); };
}
