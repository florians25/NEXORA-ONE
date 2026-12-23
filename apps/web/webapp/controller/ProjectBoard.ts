import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import Link from "sap/m/Link";
import List from "sap/m/List";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import Toolbar from "sap/m/Toolbar";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import DragInfo from "sap/ui/core/dnd/DragInfo";
import DropInfo from "sap/ui/core/dnd/DropInfo";
import type { TaskCard } from "../model/projectTypes";
import type ProjectBase from "./ProjectBase";

const COLUMNS = ["open", "in_progress", "blocked", "done"];
export interface BoardOptions { open: (card: TaskCard) => void; changed: () => Promise<void>; showProject: boolean; timer: boolean }

/** Aufgabenboard nach Stand. Karten lassen sich ziehen oder über „Stand ändern“ bewegen; beides nutzt denselben Befehl. */
export default class ProjectBoard {
	private readonly lists: { status: string; list: List; title: Title }[] = [];

	constructor(private readonly owner: ProjectBase, box: HBox, private readonly options: BoardOptions) {
		for (const status of COLUMNS) {
			const title = new Title({ level: "H3", titleStyle: "H6" });
			const list = new List({
				showSeparators: "None", noDataText: owner.text("prj.board.empty"), backgroundDesign: "Transparent", headerToolbar: new Toolbar({ design: "Transparent", content: [title] }),
				dragDropConfig: [new DragInfo({ sourceAggregation: "items", groupName: "projectTask" }), new DropInfo({ groupName: "projectTask", dropEffect: "Move", drop: (e) => void this.move((e.getParameter("dragSession")!.getDragControl() as Control).data("card") as TaskCard, status) })]
			}).addStyleClass("nxBoardColumn");
			this.lists.push({ status, list, title });
			box.addItem(list);
		}
	}
	load(cards: TaskCard[]) {
		for (const { status, list, title } of this.lists) {
			const own = cards.filter((c) => c.status === status);
			title.setText(`${this.owner.text(`prj.item.${status}`)} (${own.length})`);
			list.destroyItems();
			for (const card of own) list.addItem(this.card(card));
		}
	}
	private async move(card: TaskCard, to: string) {
		if (!this.owner.mayReport(card)) { MessageToast.show(this.owner.text("prj.board.notMine")); return; }
		if (await this.owner.moveCard(card, to) || card.status !== to) await this.options.changed();
	}
	private card(card: TaskCard) {
		const { owner } = this, may = owner.mayReport(card);
		const title = new Link({ text: card.name, wrapping: true, emphasized: true, press: () => this.options.open(card) });
		// Browser ziehen sonst den Link statt der Karte
		title.addEventDelegate({ onAfterRendering: () => title.getDomRef()?.setAttribute("draggable", "false") });
		return new CustomListItem({
			content: [new VBox({
				renderType: "Bare",
				items: [
					title, ...(this.options.showProject ? [new Text({ text: `${card.projectNumber} ${card.projectTitle}` }).addStyleClass("nxMuted")] : card.parent ? [new Text({ text: card.parent, wrapping: false }).addStyleClass("nxMuted")] : []),
					...(card.status === "blocked" && card.statusNote ? [new ObjectStatus({ text: card.statusNote, state: "Error", icon: "sap-icon://stop" })] : []), ...(card.waiting ? [new ObjectStatus({ text: owner.text("prj.waiting", [String(card.waiting)]), icon: "sap-icon://pending" })] : []),
					new HBox({ renderType: "Bare", wrap: "Wrap", items: [
						new ObjectStatus({ icon: "sap-icon://calendar", text: owner.pf.day(card.end), state: card.late ? "Error" : "None", ...(card.late ? { stateAnnouncementText: owner.text("prj.overdue") } : {}) }), ...(card.critical && card.status !== "done" ? [new ObjectStatus({ text: owner.text("prj.critical"), state: "Error" })] : []),
						...(card.priority < 3 ? [new ObjectStatus({ text: owner.text(`priority.${card.priority}`), state: card.priority === 1 ? "Error" : "Warning" })] : [])
					] }).addStyleClass("nxRow"),
					new HBox({ justifyContent: "SpaceBetween", alignItems: "Center", renderType: "Bare", items: [
						new Text({ text: [`${card.progress} %`, owner.pf.hoursOf.call(owner, card.actualMinutes, card.effortMinutes), this.options.showProject ? "" : card.assignee ?? owner.text("unassigned")].filter(Boolean).join(" · ") }).addStyleClass("nxMuted"),
						new HBox({ renderType: "Bare", items: [
							...(this.options.timer && card.status !== "done" ? [new Button({ icon: "sap-icon://media-play", type: "Transparent", tooltip: `${owner.text("timer.start")}: ${card.name}`, press: () => owner.trackTask(card) })] : []),
							...(may ? [new Button({ icon: "sap-icon://move", type: "Transparent", tooltip: `${owner.text("prj.board.move")}: ${card.name}`, ariaHasPopup: "Menu", press: (e) => owner.cardMenu(e.getSource(), COLUMNS.filter((s) => s !== card.status), (to) => void this.move(card, to)) })] : [])
						] })
					] })
				]
			}).addStyleClass("nxCardBody")]
		}).data("card", card).addStyleClass("nxTicketCard");
	}
}
