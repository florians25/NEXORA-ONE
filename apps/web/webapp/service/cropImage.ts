import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import CropArea from "../control/CropArea";
import type BaseController from "../controller/BaseController";

/** Zeigt ein Foto vor dem Hochladen zum Zuschneiden und Drehen. Unverändert bleibt die Originaldatei; null heißt abgebrochen. */
export async function cropImage(owner: BaseController, file: File): Promise<File | null> {
	let image: ImageBitmap;
	// Was der Browser nicht lesen kann, beurteilt der Server
	try { image = await createImageBitmap(file); } catch { return file; }
	return new Promise((resolve) => {
		let result: File | null = null;
		const area = new CropArea();
		area.setProperty("label", owner.text("crop.area")).setProperty("corners", ["lt", "rt", "lb", "rb"].map((c) => owner.text(`crop.${c}`)));
		const dialog = new Dialog({
			title: owner.text("crop.title"), contentWidth: "40rem",
			content: [new VBox({ renderType: "Bare", items: [new Text({ text: owner.text("crop.hint") }), area, new Button({ text: owner.text("crop.turn"), icon: "sap-icon://redo", press: () => area.turn() })] }).addStyleClass("nxStack sapUiSmallMargin")],
			buttons: [
				new Button({ text: owner.text("crop.use"), type: "Emphasized", press: () => void owner.run(async () => {
					const cut = await area.result();
					result = cut ? new File([cut], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: "image/jpeg" }) : file;
					dialog.close();
				}, dialog) }),
				new Button({ text: owner.text("cancel"), press: () => dialog.close() })
			],
			afterClose: () => { image.close(); dialog.destroy(); resolve(result); }
		});
		area.setImage(image);
		owner.getView()!.addDependent(dialog);
		dialog.open();
	});
}
