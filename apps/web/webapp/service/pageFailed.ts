import type UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import { request } from "./Api";

const KEY = "nexora.pageRetry", PAUSE = 120_000;

/** Einmal je Seite und Pause; ohne Speicher lieber gar nicht, sonst lädt die Seite endlos neu */
function mayRetry(): boolean {
	try {
		const last = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { page: string; at: number } | null, page = window.location.hash;
		if (last?.page === page && Date.now() - last.at < PAUSE) return false;
		sessionStorage.setItem(KEY, JSON.stringify({ page, at: Date.now() }));
		return true;
	} catch { return false; }
}

/**
 * Eine Seite ließ sich nicht aufbauen. Häufig fehlte nur eine Datei, etwa bei wackliger Verbindung oder während eines Updates:
 * Dann hilft ein erneutes Laden, das hier von selbst geschieht. Scheitert es wieder, nennt die Fehlerseite den Grund, und der Server protokolliert ihn.
 */
export async function pageFailed(component: UIComponent, message: string) {
	if (mayRetry()) { window.location.reload(); return; }
	const [, name = "", reason = message] = /routing target with name '([^']*)': ([^]*)/.exec(message) ?? [];
	component.setModel(new JSONModel({ detail: `${name}: ${reason}`.slice(0, 400) }), "failure");
	void component.getTargets()!.display("failed");
	// Kennungen in der Adresse gehören nicht ins Protokoll
	const page = window.location.hash.replace(/\?.*$/, "").replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "{id}");
	await request("POST", "/api/v1/client-errors", { page: page.slice(0, 200) || "#/", message: `${name}: ${reason}`.slice(0, 1000) }).catch(() => undefined);
}
