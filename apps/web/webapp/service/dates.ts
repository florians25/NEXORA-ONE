const ZONE = "Europe/Berlin";
const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE, dateStyle: "short", timeStyle: "medium" });

/** Fachlicher Tag in Europe/Berlin, um `days` verschoben, als YYYY-MM-DD */
export function berlinDay(days = 0): string {
	const today = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE }).format(new Date());
	return addDays(today, days);
}
export function addDays(day: string, days: number): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
/** Beginn eines Berliner Kalendertags als UTC-Zeitpunkt, auch an Tagen der Zeitumstellung. */
export function berlinStart(day: string): string {
	const midnight = Date.parse(`${day}T00:00:00Z`);
	const offset = (t: number) => Date.parse(`${clock.format(t).replace(" ", "T")}Z`) - t;
	const guess = midnight - offset(midnight);
	return new Date(midnight - offset(guess)).toISOString();
}
