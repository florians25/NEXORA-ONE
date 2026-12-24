/** Liest den Einmal-Link aus der Adresse und entfernt ihn sofort aus Adresszeile und Verlauf. */
export function takeInvite(): string | undefined {
	const invite = /^#\/?invite\/([\w-]+)$/.exec(window.location.hash);
	if (invite) window.history.replaceState(null, "", window.location.pathname);
	return invite?.[1];
}

const UUID = "[0-9a-f-]{36}";
/** Alte Lesezeichen und Links von Kunden auf die interne Anwendung: gleiche Sache im Portal, sonst dessen Startseite. */
export function portalAddress(hash: string): string {
	const path = hash.replace(/^#\/?/, "").split("?")[0]!;
	const rules: [RegExp, string][] = [
		[new RegExp(`^tickets/(${UUID})`), "tickets/$1"], [/^tickets$/, "tickets"], [new RegExp(`^assets/(${UUID})$`), "devices/$1"], [/^assets$/, "devices"],
		[new RegExp(`^orders/(${UUID})$`), "visits/$1"], [/^orders$/, "visits"], [new RegExp(`^knowledge/article/(${UUID})$`), "knowledge/$1"], [/^knowledge$/, "knowledge"],
		[new RegExp(`^catalog/service/(${UUID})$`), "catalog/$1"], [/^catalog(\/orders)?$/, "catalog"], [new RegExp(`^(quotes|contracts)/(${UUID})$`), "$1/$2"], [/^(quotes|contracts)$/, "$1"],
		[new RegExp(`^finance/invoices/(${UUID})$`), "invoices/$1"], [/^finance\/invoices$/, "invoices"], [/^my-deliveries$/, "deliveries"], [/^profile$/, "account"], [/^notifications$/, "notifications"]
	];
	const rule = rules.find(([from]) => from.test(path));
	return `/portal/${rule ? `#/${path.replace(rule[0], rule[1]).split("/").slice(0, 2).join("/")}` : ""}`;
}
