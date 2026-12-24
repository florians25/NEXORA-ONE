import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import formatter from "./formatter";

interface Owner { getOwnerComponent(): unknown }
const bundle = (o: Owner) => ((o.getOwnerComponent() as UIComponent).getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? bundle(this).getText(prefix + value)! : ""; };
const states = (map: Record<string, ValueState>) => (value: string | null | undefined) => map[value ?? ""] ?? ValueState.None;
const place = (site: string | null | undefined, room: string | null | undefined) => [site, room].filter(Boolean).join(", ") || "–";

/** Ausgabe für das Inventar; als `inv` am Controller. */
export default {
	place,
	type: code("ciType."),
	status: code("status."),
	statusState: formatter.ciState,
	ownership: code("inv.own."),
	carrier: code("inv.carrier."),
	kind: code("inv.kind."),
	spec: code("inv.spec."),
	countStatus: code("inv.count."),
	countState: states({ open: ValueState.Information, closed: ValueState.Success }),
	result: code("inv.result."),
	resultState: states({ found: ValueState.Success, misplaced: ValueState.Warning, new: ValueState.Information, missing: ValueState.Error }),
	/** Zustandswechsel als Satz; der erste Eintrag hat keinen Vorgänger */
	step(this: Owner, from: string, to: string) { const name = code("status."); return from ? `${name.call(this, from)} → ${name.call(this, to)}` : bundle(this).getText("inv.created", [name.call(this, to)])!; },
	span(this: Owner, since: string | null, until: string | null) { const b = bundle(this), from = since ? formatter.day(since.slice(0, 10)) : b.getText("inv.unknownSince")!; return until ? `${from} – ${formatter.day(until.slice(0, 10))}` : b.getText("inv.since", [from])!; }
};
