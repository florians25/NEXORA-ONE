import type BaseController from "../controller/BaseController";

const last = new WeakMap<BaseController, string>();
/** Beim Neuladen bleibt der gewählte Reiter, ein anderer Datensatz beginnt vorn. */
export function shownTab(owner: BaseController, model: string, id: string, first: string): string {
	const same = last.get(owner) === id;
	last.set(owner, id);
	return same ? (owner.json(model).getProperty("/tab") as string | undefined) ?? first : first;
}
/** Weg eines Belegs für die Leiste im Kopf: alles vor `at` ist erledigt, danach offen; `skipped` nennt übersprungene Schritte. */
export function pathSteps(owner: BaseController, prefix: string, steps: string[], at: number, skipped: string[] = [], last = "current") {
	return steps.map((step, i) => ({ name: owner.text(`${prefix}${step}`), state: i === at ? last : i > at ? "open" : skipped.includes(step) ? "skipped" : "done" }));
}
