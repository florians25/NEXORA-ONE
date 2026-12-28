import type BaseController from "../controller/BaseController";
import { ApiError } from "./Api";

export interface BulkItem { id: string; label: string; etag: string }
export interface BulkResult { label: string; ok: boolean; message: string }

/**
 * Führt eine Änderung für viele Einträge einzeln aus und zeigt je Eintrag das tatsächliche Ergebnis.
 * Bei vielen Einträgen stehen nur die einzeln da, die nicht geklappt haben.
 * Jeder Eintrag hat seine eigene Versionsprüfung: ein Konflikt verhindert die übrigen nicht.
 */
export async function runBulk(owner: BaseController, title: string, items: BulkItem[], action: (item: BulkItem) => Promise<unknown>) {
	const results: BulkResult[] = [];
	await owner.run(async () => {
		const queue = items.map((item, index) => ({ item, index }));
		const worker = async () => {
			for (let next = queue.shift(); next; next = queue.shift()) {
				const { item, index } = next;
				try {
					await action(item);
					results[index] = { label: item.label, ok: true, message: owner.text("ls.bulkOk") };
				} catch (e) {
					const message = e instanceof ApiError ? [e.message, ...e.details.map((d) => d.message)].join(" ") : owner.text("networkError");
					results[index] = { label: item.label, ok: false, message };
				}
			}
		};
		await Promise.all([1, 2, 3, 4].map(worker));
	});
	const failed = results.filter((r) => !r.ok).length;
	owner.setJson("bulk", { title, results: [...results.filter((r) => !r.ok), ...(results.length > 20 ? [] : results.filter((r) => r.ok))], failed, summary: owner.text("ls.bulkSummary", [String(results.length - failed), String(results.length)]) });
	await owner.openDialog("BulkResult");
	return results;
}
