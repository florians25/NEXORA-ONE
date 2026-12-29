import Button from "sap/m/Button";
import HBox from "sap/m/HBox";
import List from "sap/m/List";
import StandardListItem from "sap/m/StandardListItem";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type BaseController from "../controller/BaseController";
import { foldCard } from "./foldCard";

/** Nächster sinnvoller Schritt aus diesem Vorgang heraus, z. B. „Rechnung erstellen“; `path` nennt eine Eigenschaft, die ihn sichtbar macht. */
export interface NextStep { id: string; text: string; model: string; path: string; press: () => void }

/**
 * Bereich „Zusammenhang“ der rechten Spalte: alle verbundenen Vorgänge aus dem Belegfluss, anklickbar, darunter die nächsten Schritte.
 * Die Daten kommen mit `loadDocumentFlow`; die Seite braucht dafür einen Platz `side`.
 */
export function addRelated(owner: BaseController, at: number, steps: NextStep[] = []) {
	const card = new VBox(owner.createId("relatedCard"), { renderType: "Bare" }).addStyleClass("nxCard");
	const list = new List(owner.createId("related"), { showSeparators: "None", growing: true, growingThreshold: 8, noDataText: owner.text("rel.none"), ariaLabelledBy: [owner.createId("relatedTitle")!] });
	list.bindItems({
		path: "flow>/related", templateShareable: false,
		template: new StandardListItem({
			title: "{flow>heading}", description: "{flow>typeText}", info: "{flow>statusText}", icon: "{flow>icon}", wrapping: true, type: "{= ${flow>route} ? 'Navigation' : 'Inactive' }",
			press: (event) => owner.onFlowNode({ getParameter: () => (event.getSource() as StandardListItem).getBindingContext("flow")!.getProperty("key") as string } as never)
		})
	});
	card.addItem(new Title(owner.createId("relatedTitle"), { text: owner.text("rel.title"), level: "H2" }));
	card.addItem(list);
	if (steps.length) card.addItem(new HBox({ renderType: "Bare", wrap: "Wrap", items: steps.map((s) => new Button(owner.createId(s.id), { text: s.text, press: s.press, visible: `{= !!\${${s.model}>${s.path}} }` })) }).addStyleClass("nxRow"));
	card.addItem(new Text({ text: "{i18n>flow.truncated}", visible: "{= !!${flow>/truncated} }" }).addStyleClass("nxMuted"));
	(owner.byId("side") as VBox).insertItem(card, at);
	foldCard(owner, "related", card, true);
}
