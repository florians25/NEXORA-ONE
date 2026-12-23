/** Liest den Einmal-Link aus der Adresse und entfernt ihn sofort aus Adresszeile und Verlauf. */
export function takeInvite(): string | undefined {
	const invite = /^#\/?invite\/([\w-]+)$/.exec(window.location.hash);
	if (invite) window.history.replaceState(null, "", window.location.pathname);
	return invite?.[1];
}
