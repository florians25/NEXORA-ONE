import type BaseController from "../controller/BaseController";
import { ApiError } from "./Api";

export interface BulkItem { id: string; label: string; etag: string }
/** Worte für das Ergebnis, wenn nichts geändert, sondern z. B. gesendet wurde */
export interface BulkWords { ok: string; failed: string; summary: string }
export interface BulkResult { label: string; ok: boolean; message: string }

const CHANGED: BulkWords = { ok: "ls.bulkOk", failed: "ls.bulkFailed", summary: "ls.bulkSummary" };
const PAUSE_MS = 5000, MAX_PAUSES = 24;
/** Der Server begrenzt Anfragen je Minute und Adresse, im Büro oft für alle gemeinsam. Abgelehntes ist nicht ausgeführt: warten und wiederholen. */
async function patiently(action: () => Promise<unknown>) {
	for (let pauses = 0; ; pauses++) {
		try { await action(); return; } catch (e) {
			if (!(e instanceof ApiError) || e.code !== "RATE_LIMITED" || pauses >= MAX_PAUSES) throw e;
			await new Promise((done) => { setTimeout(done, PAUSE_MS); });
		}
	}
}

/**
 * Führt eine Änderung für viele Einträge einzeln aus und zeigt je Eintrag das tatsächliche Ergebnis.
 * Bei vielen Einträgen stehen nur die einzeln da, die nicht geklappt haben.
 * Jeder Eintrag hat seine eigene Versionsprüfung: ein Konflikt verhindert die übrigen nicht.
 */
export async function runBulk(owner: BaseController, title: string, items: BulkItem[], action: (item: BulkItem) => Promise<unknown>, words: BulkWords = CHANGED) {
	const results: BulkResult[] = [];
	await owner.run(async () => {
		const queue = items.map((item, index) => ({ item, index }));
		const worker = async () => {
			for (let next = queue.shift(); next; next = queue.shift()) {
				const { item, index } = next;
				try {
					await patiently(() => action(item));
					results[index] = { label: item.label, ok: true, message: owner.text(words.ok) };
				} catch (e) {
					const message = e instanceof ApiError ? [e.message, ...e.details.map((d) => d.message)].join(" ") : owner.text("networkError");
					results[index] = { label: item.label, ok: false, message };
				}
			}
		};
		await Promise.all([1, 2, 3, 4].map(worker));
	});
	const failed = results.filter((r) => !r.ok).length;
	owner.setJson("bulk", { title, results: [...results.filter((r) => !r.ok), ...(results.length > 20 ? [] : results.filter((r) => r.ok))], failed, ok: owner.text(words.ok), notOk: owner.text(words.failed), summary: owner.text(words.summary, [String(results.length - failed), String(results.length)]) });
	await owner.openDialog("BulkResult");
	return results;
}
