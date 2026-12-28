import Button from "sap/m/Button";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Dialog from "sap/m/Dialog";
import HBox from "sap/m/HBox";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import type BaseController from "../controller/BaseController";
import { openRecord, type Option } from "../controller/RecordDialog";
import { ApiError, request } from "./Api";
import { countView, LISTS, listAllowed } from "./listFields";
import type { State } from "./ListSupport";

/** Eigene Kennzahl: Treffer einer gespeicherten Ansicht. `view` fehlt, wenn die Ansicht gelöscht oder nicht mehr geteilt ist. */
export interface Tile { id: string; list: string; title: string; threshold: number | null; version: number; view: { id: string; name: string; state: State } | null }
export interface TileKpi { id: string; label: string; value: string; hint: string; state: string; tile: Tile; open: boolean }
interface View { id: string; list: string; name: string }
const TILES = "/api/v1/me/home-tiles";
const match = (tile: Tile) => ({ "If-Match": `W/"${tile.version}"` });

export const loadTiles = () => request<{ value: Tile[]; limit: number }>("GET", TILES);
const listName = (owner: BaseController, list: string) => (LISTS[list] ? owner.text(LISTS[list].label) : list);

/** Anzeige vor dem Zählen: Zahl offen oder, wenn es nichts zu zählen gibt, der Grund in Worten */
export function tileKpi(owner: BaseController, tile: Tile, value = "…"): TileKpi {
	const problem = !listAllowed(owner, tile.list) ? "hm.tile.forbidden" : !tile.view ? "hm.tile.missing" : "";
	return { id: tile.id, label: tile.title, value: problem ? "–" : value, hint: problem ? owner.text(problem) : listName(owner, tile.list), state: "None", tile, open: !problem };
}
/** Zählt mit den Rechten der Person. Die Schwelle steht zusätzlich in Worten da, nicht nur als Farbe. */
export async function countTile(owner: BaseController, kpi: TileKpi): Promise<TileKpi> {
	if (!kpi.open) return kpi;
	const { tile } = kpi, name = listName(owner, tile.list);
	try {
		const count = await countView(owner, tile.list, tile.view!.state), reached = tile.threshold !== null && count >= tile.threshold;
		return { ...kpi, value: count.toLocaleString(document.documentElement.lang || "de"), hint: reached ? owner.text("hm.tile.reached", [name, String(tile.threshold)]) : name, state: reached ? "Warning" : "None" };
	} catch (e) {
		return { ...kpi, value: "–", hint: owner.text(e instanceof ApiError && e.status === 403 ? "hm.tile.forbidden" : "hm.tile.failed"), state: "None" };
	}
}
/** Ziel eines Klicks: die Liste mit genau dieser Ansicht, immer als Tabelle, damit Zahl und Treffer übereinstimmen */
export function openTile(owner: BaseController, { list, view }: Tile) {
	const { route, modes } = LISTS[list];
	owner.router().navTo(route, { "?query": { ...view!.state, ...(modes ? { mode: "table" } : {}), v: view!.id } });
}

/** Verwaltung: anlegen, ändern, umordnen, entfernen. Jeder Schritt gilt sofort; `changed` lädt die Startseite neu. */
export async function manageTiles(owner: BaseController, changed: () => void): Promise<void> {
	let tiles: Tile[] = [], limit = 0, touched = false;
	const table = new Table({
		autoPopinMode: true, noDataText: owner.text("hm.tile.none"),
		columns: [["hm.tile.title", ""], ["hm.tile.threshold", "8rem"]].map(([label, width]) => new Column({ importance: "High", width, header: new Text({ text: owner.text(label) }) }))
			// Der Spaltenkopf steht in einer HBox, sonst benennt UI5 die Schaltflächen nach ihm
			.concat(new Column({ importance: "High", width: "12rem", hAlign: "End", header: new HBox({ items: [new Text({ text: owner.text("actions") })] }) }))
	});
	const add = new Button({ text: owner.text("hm.tile.add"), press: () => void edit() });
	const dialog = new Dialog({
		title: owner.text("hm.tile.manage"), contentWidth: "44rem", content: [table],
		buttons: [add, new Button({ text: owner.text("close"), press: () => dialog.close() })], afterClose: () => { dialog.destroy(); if (touched) changed(); }
	});
	const show = (result: { value: Tile[]; limit: number }) => {
		({ value: tiles, limit } = result);
		add.setEnabled(tiles.length < limit).setTooltip(tiles.length < limit ? "" : owner.text("hm.tile.limit", [String(limit)]));
		table.destroyItems();
		tiles.forEach((tile, i) => {
			const button = (icon: string, label: string, press: () => void, enabled = true) => new Button({ icon: `sap-icon://${icon}`, type: "Transparent", tooltip: `${owner.text(label)}: ${tile.title}`, press, enabled });
			table.addItem(new ColumnListItem({
				cells: [
					new ObjectIdentifier().setTitle(tile.title).setText(`${listName(owner, tile.list)} · ${tile.view?.name ?? owner.text("hm.tile.missing")}`), new Text({ text: tile.threshold === null ? "–" : String(tile.threshold) }),
					new HBox({
						justifyContent: "End", items: [
							button("slim-arrow-up", "wf.moveUp", () => void move(i, -1), i > 0), button("slim-arrow-down", "wf.moveDown", () => void move(i, 1), i < tiles.length - 1),
							button("edit", "edit", () => void edit(tile)), button("delete", "hm.tile.remove", () => void act(() => request("DELETE", `${TILES}/${tile.id}`, undefined, match(tile))))
						]
					})
				]
			}));
		});
	};
	const act = async (action: () => Promise<unknown>) => {
		// Auch nach einem Konflikt den gültigen Stand zeigen
		if (await owner.run(action, dialog)) touched = true;
		await owner.run(async () => show(await loadTiles()), dialog);
	};
	const move = async (index: number, by: number) => {
		const next = [...tiles], id = tiles[index].id;
		next.splice(index + by, 0, ...next.splice(index, 1));
		await act(() => request("POST", `${TILES}/order`, { tiles: next.map(({ id: tileId, version }) => ({ id: tileId, version })) }));
		// Der Fokus bleibt bei der verschobenen Zeile
		const at = tiles.findIndex((t) => t.id === id), buttons = ((table.getItems()[at] as ColumnListItem | undefined)?.getCells()[2] as HBox | undefined)?.getItems() as Button[] | undefined;
		const wanted = buttons?.[by < 0 ? 0 : 1];
		setTimeout(() => (wanted?.getEnabled() ? wanted : buttons?.[by < 0 ? 1 : 0])?.focus());
	};
	const edit = async (tile?: Tile) => {
		let views: View[] = [];
		if (!(await owner.run(async () => { views = (await request<{ value: View[] }>("GET", "/api/v1/views")).value.filter((v) => listAllowed(owner, v.list)); }, dialog))) return;
		const options: Option[] = views.map((v) => ({ key: v.id, text: `${listName(owner, v.list)}: ${v.name}` })).sort((a, b) => a.text.localeCompare(b.text));
		const suggested = (id: unknown) => views.find((v) => v.id === id)?.name.slice(0, 60) ?? "", first = tile?.view?.id ?? (tile ? "" : options[0]?.key ?? "");
		let last = tile ? "" : suggested(first);
		if (await openRecord(owner, {
			title: owner.text(tile ? "hm.tile.edit" : "hm.tile.add"), data: { viewId: first, title: tile?.title ?? last, threshold: tile?.threshold?.toString() ?? "", hint: owner.text("hm.tile.noViews") },
			fields: [
				...(options.length ? [] : [{ name: "hint", label: "rep.note", type: "strip" as const, hint: "info" }]),
				{ name: "viewId", label: "hm.tile.view", type: "select", required: true, options }, { name: "title", label: "hm.tile.title", required: true, maxLength: 60 },
				{ name: "threshold", label: "hm.tile.threshold", type: "number", maxLength: 7, hint: "hm.tile.thresholdHint" }
			],
			// Solange niemand selbst einen Titel schreibt, folgt er der Ansicht
			changed: (name, model) => { if (name === "viewId" && model.getProperty("/title") === last) { last = suggested(model.getProperty("/viewId")); model.setProperty("/title", last); } },
			save: async (v) => {
				const threshold = (v.threshold as string).trim(), wrong = (target: string, key: string) => new ApiError(422, "INVALID", owner.text(key), [{ target, code: "INVALID", message: owner.text(key) }]);
				if (!v.viewId) throw wrong("viewId", "hm.tile.chooseView");
				if (threshold && !/^[1-9]\d{0,5}$/.test(threshold)) throw wrong("threshold", "hm.tile.thresholdInvalid");
				const body = { title: v.title, viewId: v.viewId, threshold: threshold ? Number(threshold) : null };
				await (tile ? request("PUT", `${TILES}/${tile.id}`, body, match(tile)) : request("POST", TILES, body));
			}
		})) { touched = true; await owner.run(async () => show(await loadTiles()), dialog); }
	};
	if (!(await owner.run(async () => show(await loadTiles())))) { dialog.destroy(); return; }
	owner.getView()!.addDependent(dialog);
	dialog.open();
}
