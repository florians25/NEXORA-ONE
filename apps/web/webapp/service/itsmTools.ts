import SelectDialog from "sap/m/SelectDialog";
import StandardListItem from "sap/m/StandardListItem";
import Text from "sap/m/Text";
import type Context from "sap/ui/model/Context";
import JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import type { Option } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { ApiError, request } from "./Api";

const O = "/odata/v4";
/** Nicht als Platzhalter "version" schreiben: den ersetzt der UI5-Build durch die Programmversion */
export const etag = (stand: number) => ({ "If-Match": `W/"${stand}"` });
/** Freitext darf nie als Bindungsausdruck gelesen werden */
export const plain = (value: string, css = "") => { const text = new Text({ renderWhitespace: true }).setText(value); return css ? text.addStyleClass(css) : text; };

export interface TicketRow { id: string; number: string; title: string; status: string; partnerId: string; partnerName: string }
export interface Choice { id: string; title: string; description: string; info?: string }
type Rows<T> = { value: T[] };

/** Auswahldialog mit Suche auf dem Server. Leere Liste bei Abbruch. */
export function pick(owner: BaseController, options: { title: string; multi?: boolean; search: (term: string) => Promise<Choice[]> }): Promise<string[]> {
	return new Promise((resolve) => {
		const model = new JSONModel({ value: [] });
		let latest = 0;
		const find = async (term: string) => {
			// Eine langsame frühere Antwort darf die spätere Suche nicht überschreiben
			const turn = ++latest;
			dialog.setBusy(true);
			try { const value = await options.search(term.trim()); if (turn === latest) model.setProperty("/value", value); }
			catch (e) { owner.showError(e); }
			finally { if (turn === latest) dialog.setBusy(false); }
		};
		let chosen: string[] = [];
		const dialog: SelectDialog = new SelectDialog({
			title: options.title, multiSelect: options.multi ?? false, rememberSelections: false, noDataText: owner.text("itm.nothingFound"), contentWidth: "34rem", draggable: true,
			search: (event) => void find(event.getParameter("value") ?? ""),
			confirm: (event) => { chosen = (event.getParameter("selectedContexts") as Context[] | undefined ?? []).map((c) => c.getProperty("id") as string); close(); },
			cancel: () => close(),
			items: {
				path: "/value", templateShareable: false, factory: (id: string, context: Context) => {
					const c = context.getObject() as Choice;
					return new StandardListItem(id, { wrapping: true }).setTitle(c.title).setDescription(c.description).setInfo(c.info ?? "");
				}
			} as never
		});
		const close = () => { resolve(chosen); setTimeout(() => dialog.destroy(), 500); };
		dialog.setModel(model);
		owner.getView()!.addDependent(dialog);
		dialog.open("");
		void find("");
	});
}

export const searchTickets = (owner: BaseController, filter: { partnerId?: string; exclude?: string; open?: boolean } = {}) => async (q: string): Promise<Choice[]> => {
	const query = new URLSearchParams({ ...(q ? { q } : {}), ...(filter.partnerId ? { partnerId: filter.partnerId } : {}), ...(filter.exclude ? { exclude: filter.exclude } : {}), ...(filter.open ? { open: "true" } : {}) }).toString();
	return (await request<Rows<TicketRow>>("GET", `/api/v1/itsm/ticket-search?${query}`)).value.map((t) => ({ id: t.id, title: t.title, description: `${t.number} · ${t.partnerName}`, info: owner.text(`ticketStatus.${t.status}`) }));
};
const query = (q: string, more: Record<string, string>) => new URLSearchParams({ $top: "50", ...more, ...(q ? { $search: q } : {}) }).toString();
export const searchItems = (owner: BaseController, partnerId?: string) => async (q: string): Promise<Choice[]> =>
	(await request<Rows<{ ID: string; Name: string; Number: string; Type: string; Partner: { Name: string } }>>("GET", `${O}/ConfigurationItems?${query(q, { $select: "ID,Name,Number,Type", $expand: "Partner($select=Name)", $filter: ["Present eq true", partnerId && `PartnerID eq ${partnerId}`].filter(Boolean).join(" and ") })}`))
		.value.map((i) => ({ id: i.ID, title: i.Name, description: `${i.Number} · ${i.Partner.Name}`, info: owner.text(`ciType.${i.Type}`) }));
/** Problems, Changes oder Major Incidents, die noch laufen */
export const searchProcesses = (owner: BaseController, set: "Problems" | "Changes" | "MajorIncidents") => async (q: string): Promise<Choice[]> =>
	(await request<Rows<{ ID: string; Number: string; Title: string; Status: string }>>("GET", `${O}/${set}?${query(q, { $select: "ID,Number,Title,Status", $filter: `Status ne 'closed'${set === "MajorIncidents" ? "" : " and Status ne 'cancelled'"}` })}`))
		.value.map((x) => ({ id: x.ID, title: x.Title, description: x.Number, info: owner.text(`itm.state.${x.Status}`) }));

/** Alle Seiten einer OData-Menge */
export async function readAll<T>(url: string): Promise<T[]> {
	const rows: T[] = [];
	for (let next: string | undefined = url; next;) {
		const page: { value: T[]; "@odata.nextLink"?: string } = await request("GET", next);
		rows.push(...page.value);
		next = page["@odata.nextLink"] && new URL(page["@odata.nextLink"], `${window.location.origin}${O}/`).toString();
	}
	return rows;
}
/** Auswahlliste aus einer OData-Menge; Inaktive fehlen, außer der gerade gesetzte Wert `keep`. */
export async function choices(set: string, none = true, keep?: unknown): Promise<Option[]> {
	const field = set === "Agents" ? "DisplayName" : "Name";
	const value = await readAll<Record<string, string | boolean>>(`${O}/${set}?$select=ID,${field},Active&$orderby=${field}`);
	return [...(none ? [{ key: "", text: "–" }] : []), ...value.filter((x) => x.Active || x.ID === keep).map((x) => ({ key: x.ID as string, text: x[field] as string }))];
}
export const enumOptions = (owner: BaseController, prefix: string, keys: readonly (string | number)[]): Option[] => keys.map((k) => ({ key: String(k), text: owner.text(prefix + k) }));
/** Leere Auswahl als null senden */
/** Fristen werden in Stunden eingegeben und in Minuten gespeichert */
export const hours = (minutes: unknown) => (minutes ? toInput(String(Math.round((minutes as number) / 0.6) / 100)) : "");
export const minutesOf = (value: unknown, target: string, message: string, max = 100_000) => {
	if (!String(value ?? "").trim()) return null;
	const minutes = Math.round(Number(toDecimal(value)) * 60);
	if (!(minutes >= 1 && minutes <= max)) throw new ApiError(422, "VALIDATION", message, [{ code: "INVALID_VALUE", target, message }]);
	return minutes;
};
export const orNull = (value: unknown) => (value === "" || value === undefined ? null : value);

interface ItemProcess { id: string; number: string; title: string; status: string; name?: string; expiresOn?: string | null; ticketId?: string | null; occurrences?: number }
/** Verknüpfte ITSM-Vorgänge eines Geräts als einheitliche Zeilen */
export async function itsmRows(owner: BaseController, itemId: string) {
	const data = await request<Record<"problems" | "changes" | "majors" | "licenses" | "alerts", ItemProcess[]>>("GET", `/api/v1/itsm/items/${itemId}`);
	const row = (kind: string, route: string, x: ItemProcess, prefix = "itm.state.") => ({ kind: owner.text(kind), route, id: x.id, title: x.title ?? x.name, number: x.number ?? "", status: x.status, statusText: x.status ? owner.text(prefix + x.status) : "" });
	return [
		...data.majors.map((x) => row("itm.major", "major", x)), ...data.problems.map((x) => row("itm.problem", "problem", x)), ...data.changes.map((x) => row("itm.change", "change", x)),
		...data.licenses.map((x) => ({ ...row("itm.license", "license", x), title: x.name! })), ...data.alerts.map((x) => ({ ...row("itm.alert", "ticket", x, "itm.alertState."), id: x.ticketId ?? "" }))
	];
}
