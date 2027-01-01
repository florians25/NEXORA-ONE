import HashChanger from "sap/ui/core/routing/HashChanger";
import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import List from "sap/m/List";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MenuButton from "sap/m/MenuButton";
import MenuItem from "sap/m/MenuItem";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import Icon from "sap/ui/core/Icon";
import type BaseController from "../controller/BaseController";
import { foldCard } from "./foldCard";

/** Nächster sinnvoller Schritt aus diesem Vorgang heraus, z. B. „Rechnung erstellen“; `path` nennt eine Eigenschaft, die ihn sichtbar macht. */
export interface NextStep { id: string; text: string; model: string; path: string; press: () => void }

/** Ein verbundener Vorgang: Art und Stand klein darüber, darunter Nummer und Betreff */
export const relatedRow = (model: string, press: (event: ListItemBase$PressEvent) => void) => new CustomListItem({
	type: model === "flow" ? "{= ${flow>route} ? 'Active' : 'Inactive' }" : "Active", tooltip: `{${model}>heading}`,
	press,
	content: [new HBox({ renderType: "Bare", items: [
		new Icon({ src: `{${model}>icon}`, decorative: true }).addStyleClass("nxRelIcon"),
		new VBox({ renderType: "Bare", items: [
			new HBox({ renderType: "Bare", items: [new Text({ text: `{${model}>typeText}`, wrapping: false }), new Text({ text: `{${model}>statusText}`, wrapping: false }).addStyleClass("nxRelState")] }).addStyleClass("nxRelTop"),
			new Text({ text: `{${model}>heading}`, maxLines: 2 }).addStyleClass("nxRelName")
		] }).addStyleClass("nxRelText")
	] }).addStyleClass("nxRel")]
});

/**
 * Bereich „Zusammenhang“: alle verbundenen Vorgänge aus dem Belegfluss, anklickbar, darunter die nächsten Schritte.
 * Er steht in der schmalen Spalte `rail`, auf Seiten ohne Reiter in `side`. Gibt es nichts zu zeigen, entfällt er samt Spalte.
 * Die Daten kommen mit `loadDocumentFlow`.
 */
export function addRelated(owner: BaseController, at: number, steps: NextStep[] = []) {
	const rail = owner.byId("rail") as VBox | undefined, step = steps.map((s) => `!!\${${s.model}>${s.path}}`);
	const card = new VBox(owner.createId("relatedCard"), { renderType: "Bare", visible: `{= ${["${flow>/related/length} > 0", ...step].join(" || ")} }` }).addStyleClass("nxCard");
	const list = new List(owner.createId("related"), { showSeparators: "None", visible: "{= ${flow>/related/length} > 0 }", ariaLabelledBy: [owner.createId("relatedTitle")!] });
	list.bindItems({ path: "flow>/shown", templateShareable: false, template: relatedRow("flow", (event) => { const route = event.getSource().getBindingContext("flow")!.getProperty("route") as string | null; if (route) HashChanger.getInstance().setHash(route); }) });
	card.addItem(new Title(owner.createId("relatedTitle"), { text: owner.text("rel.title"), level: "H2" }));
	card.addItem(list);
	card.addItem(new Button(owner.createId("relatedAll"), {
		text: owner.text("rel.all", ["{flow>/related/length}"]), icon: "sap-icon://slim-arrow-down", type: "Transparent", visible: "{= ${flow>/related/length} > ${flow>/shown/length} }",
		press: () => { const model = owner.json("flow"); model.setProperty("/shown", model.getProperty("/related")); }
	}).addStyleClass("nxRelAll"));
	card.addItem(new Text({ text: "{i18n>flow.truncated}", visible: "{= !!${flow>/truncated} }" }).addStyleClass("nxMuted"));
	const [only] = steps;
	if (steps.length === 1) card.addItem(new Button(owner.createId(only.id), { text: only.text, press: only.press, visible: `{= ${step[0]} }` }).addStyleClass("nxRelStep"));
	else if (steps.length) card.addItem(new MenuButton(owner.createId("nextSteps"), {
		text: owner.text("rel.next"), icon: "sap-icon://add", visible: `{= ${step.join(" || ")} }`,
		menu: new Menu({ items: steps.map((s, i) => new MenuItem(owner.createId(s.id), { text: s.text, press: s.press, visible: `{= ${step[i]} }` })) })
	}).addStyleClass("nxRelStep"));
	(rail ?? owner.byId("side") as VBox).insertItem(card, at);
	if (!rail || owner.byId("board")) foldCard(owner, "related", card, true);
}
