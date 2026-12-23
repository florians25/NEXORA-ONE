/** Antwortentwürfe bleiben nur in diesem Browser, je Benutzer und Ticket. Die Sichtbarkeit gehört dazu: eine interne Notiz darf nie als Antwort wieder auftauchen. */
export interface Draft { Body: string; Visibility: string }
const PREFIX = "nexora.draft.";
const key = (userId: string, ticketId: string) => `${PREFIX}${userId}.${ticketId}`;

export function readDraft(userId: string, ticketId: string): Draft | null {
	try { return JSON.parse(localStorage.getItem(key(userId, ticketId)) ?? "null") as Draft | null; } catch { return null; }
}
export function writeDraft(userId: string, ticketId: string, draft: Draft) {
	try {
		if (draft.Body.trim()) localStorage.setItem(key(userId, ticketId), JSON.stringify(draft));
		else localStorage.removeItem(key(userId, ticketId));
	} catch { /* Speicher gesperrt oder voll: der Entwurf bleibt dann nur auf der Seite */ }
}
/** Beim Abmelden: am gemeinsam genutzten Rechner bleibt nichts zurück. */
export function clearDrafts() {
	try { for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k); } catch { /* kein Speicher */ }
}
