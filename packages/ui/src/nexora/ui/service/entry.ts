/** Liest den Einmal-Link aus der Adresse und entfernt ihn sofort aus Adresszeile und Verlauf. */
export function takeInvite(): string | undefined {
	const invite = /^#\/?invite\/([\w-]+)$/.exec(window.location.hash);
	if (invite) window.history.replaceState(null, "", window.location.pathname);
	return invite?.[1];
}

/** Geheimnis eines persönlichen Links. Es verlässt sofort Adresszeile und Verlauf; bis der Tab schließt, übersteht es ein Neuladen. */
function takeLink(page: "sign" | "delivery"): string | undefined {
	const link = new RegExp(`^#/${page}/([\\w-]{43})$`).exec(window.location.hash), key = `nexora.${page}`;
	if (link) {
		sessionStorage.setItem(key, link[1]!);
		window.history.replaceState(null, "", `${window.location.pathname}#/${page}`);
	}
	return window.location.hash === `#/${page}` ? sessionStorage.getItem(key) ?? undefined : undefined;
}
/** Link zum Unterschreiben */
export const takeSignature = () => takeLink("sign");
/** Link, über den ein Lieferant seine Lieferung meldet */
export const takeDelivery = () => takeLink("delivery");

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

/** Ergebnis der Firmenanmeldung aus der Adresse; verschwindet danach aus Adresszeile und Verlauf. */
export function takeSso(): string | undefined {
	const result = new URLSearchParams(window.location.search).get("sso");
	if (result === null) return undefined;
	const hash = result === "confirmed" ? sessionStorage.getItem(RETURN) ?? "" : window.location.hash;
	sessionStorage.removeItem(RETURN);
	window.history.replaceState(null, "", window.location.pathname + hash);
	return /^[A-Za-z_]{1,40}$/.test(result) ? result : "SSO_REJECTED";
}
const RETURN = "nexora.sso.return";
/** Zum Anbieter wechseln und nach einer Bestätigung zur selben Seite zurückkehren */
export function leaveFor(location: string) {
	sessionStorage.setItem(RETURN, window.location.hash);
	window.location.assign(location);
}
