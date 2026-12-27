import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import type HBox from "sap/m/HBox";
import HBoxControl from "sap/m/HBox";
import Link from "sap/m/Link";
import List from "sap/m/List";
import type ListItemBase from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import Toolbar from "sap/m/Toolbar";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import DragInfo from "sap/ui/core/dnd/DragInfo";
import DropInfo from "sap/ui/core/dnd/DropInfo";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type Sorter from "sap/ui/model/Sorter";
import type Context from "sap/ui/model/odata/v4/Context";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import { all } from "../service/ListSupport";
import type { TicketRef } from "./TicketActions";
import type Tickets from "./Tickets.controller";

const COLUMNS = ["new", "approval", "in_progress", "waiting", "resolved"];
const raw = (path: string) => ({ path, targetType: "any" });

/** Board nach Status. Karten lassen sich ziehen oder über „Verschieben“ bewegen; beides nutzt denselben Statusbefehl. */
export default class TicketBoard {
	private readonly lists: { status: string; list: List; title: Title }[] = [];
	private readonly owner: Tickets;

	constructor(owner: Tickets, box: HBox, internal: boolean) {
		this.owner = owner;
		for (const status of COLUMNS) {
			const title = new Title({ level: "H3", titleStyle: "H6" });
			const list = new List({
				growing: true, growingThreshold: 20, showSeparators: "None", noDataText: owner.text("tk.boardEmpty"), backgroundDesign: "Transparent",
				headerToolbar: new Toolbar({ design: "Transparent", content: [title] }),
				dragDropConfig: [
					new DragInfo({ sourceAggregation: "items", groupName: "ticket" }),
					new DropInfo({ groupName: "ticket", dropEffect: "Move", drop: (event) => void this.drop(event.getParameter("dragSession")!.getDragControl() as ListItemBase, status) })
				],
				items: {
					path: "/Tickets", suspended: true, parameters: { $count: true, $select: "ID,Type,Status" }, templateShareable: false, template: this.card(internal),
					events: { dataReceived: (event: { getParameter(name: string): unknown }) => { const error = event.getParameter("error"); if (error) owner.showError(error); } }
				} as never,
				updateFinished: () => this.updateTitles()
			});
			list.addStyleClass("nxBoardColumn").data("status", status);
			this.lists.push({ status, list, title });
			box.addItem(list);
		}
		this.updateTitles();
	}

	private card(internal: boolean) {
		const { owner } = this;
		const { formatter } = owner;
		const row = (e: { getSource(): unknown }) => (e.getSource() as Button).getBindingContext() as Context;
		const title = new Link({ text: { path: "Title" }, wrapping: true, emphasized: true, press: (e) => owner.openTicket(row(e).getProperty("ID") as string) });
		// Browser ziehen sonst den Link statt der Karte; die Ergänzung geht auf jede Kopie der Vorlage über
		title.addEventDelegate({ onAfterRendering: (e: { srcControl: Control }) => e.srcControl.getDomRef()?.setAttribute("draggable", "false") });
		return new CustomListItem({
			content: [new VBox({
				renderType: "Bare",
				items: [
					new HBoxControl({ justifyContent: "SpaceBetween", renderType: "Bare", items: [
						new Text({ text: { path: "Number" }, wrapping: false }),
						new ObjectStatus({ text: { ...raw("Priority"), formatter: formatter.priority.bind(owner) }, state: { ...raw("Priority"), formatter: formatter.priorityState } })
					] }),
					title,
					new Text({ text: { path: "Partner/Name" }, wrapping: false }).addStyleClass("nxMuted"),
					new ObjectStatus({ state: "Warning", visible: { parts: [raw("WaitReason"), ...(internal ? [raw("StateName")] : [])], formatter: (reason: string | null, own?: string) => !!(reason || own) }, text: { parts: ["Status", "WaitReason", ...(internal ? ["StateName"] : [])], formatter: formatter.ownStatus.bind(owner) } }),
					new HBoxControl({ justifyContent: "SpaceBetween", alignItems: "Center", renderType: "Bare", items: [
						...(internal ? [new VBox({ renderType: "Bare", items: [
							new ObjectStatus({ icon: "sap-icon://history", text: { parts: [raw("DueAt"), raw("Status")], formatter: formatter.due.bind(owner) }, state: { ...raw("DueAt"), formatter: formatter.dueState } }),
							new Text({ text: { path: "Assignee/DisplayName", formatter: (n: string | null) => n ?? owner.text("unassigned") }, wrapping: false }).addStyleClass("nxMuted")
						] })] : [new Text({ text: { ...raw("CreatedAt"), formatter: formatter.dateTime } }).addStyleClass("nxMuted")]),
						new Button({ icon: "sap-icon://move", type: "Transparent", tooltip: owner.text("tk.move"), ariaHasPopup: "Menu", press: (e) => void this.menu(e.getSource(), row(e)) })
					] })
				]
			}).addStyleClass("nxCardBody")]
		}).addStyleClass("nxTicketCard");
	}

	private bindings() { return this.lists.map(({ list }) => list.getBinding("items") as ODataListBinding); }
	load(filters: Filter[], { sorters, extra }: { sorters: Sorter[]; extra: Filter[] }, search: string | undefined) {
		this.bindings().forEach((binding, i) => {
			if (!binding.isSuspended()) binding.suspend();
			binding.changeParameters({ $search: search });
			binding.filter(all([...filters, ...extra, new Filter("Status", FilterOperator.EQ, COLUMNS[i])]));
			binding.sort(sorters.slice(-1)); // Gruppieren entfällt: die Spalten sind die Gruppen
			binding.resume();
		});
	}
	refresh() { for (const b of this.bindings()) if (!b.isSuspended()) void b.refresh(); }
	private updateTitles() {
		if (!this.lists.every(({ list }) => list.getBinding("items"))) return;
		let sum = 0;
		for (const { status, list, title } of this.lists) {
			const binding = list.getBinding("items") as ODataListBinding | undefined;
			const count = binding?.isSuspended() ? 0 : (binding?.getCount() ?? 0);
			title.setText(`${this.owner.text(`ticketStatus.${status}`)} (${count})`);
			sum += count;
		}
		if (this.lists.length === COLUMNS.length) this.owner.setCount(sum);
	}

	private ref(row: Context): TicketRef { return { ID: row.getProperty("ID") as string, Type: row.getProperty("Type") as string, Status: row.getProperty("Status") as string, "@odata.etag": row.getProperty("@odata.etag") as string }; }
	private async drop(item: ListItemBase, to: string) {
		const ticket = this.ref(item.getBindingContext() as Context);
		if (ticket.Status === to) return;
		await this.owner.run(async () => {
			if ((await this.owner.transitions(ticket.ID)).includes(to)) this.owner.moveTicket(ticket, to);
			else MessageToast.show(this.owner.text("tk.moveImpossible", [this.owner.text(`ticketStatus.${ticket.Status}`), this.owner.text(`ticketStatus.${to}`)]), { duration: 5000 });
		});
	}
	private async menu(source: Button, row: Context) {
		const ticket = this.ref(row);
		await this.owner.run(async () => {
			const allowed = await this.owner.transitions(ticket.ID);
			if (!allowed.length) { MessageToast.show(this.owner.text("tk.noMoves")); return; }
			const menu = new Menu({
				items: allowed.map((to) => new MenuItem({ text: this.owner.transitionLabel(ticket.Status, to), press: () => this.owner.moveTicket(ticket, to) })),
				closed: () => setTimeout(() => menu.destroy())
			});
			source.addDependent(menu);
			menu.openBy(source);
		});
	}
}
