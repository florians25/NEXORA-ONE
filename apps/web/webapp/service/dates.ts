const ZONE = "Europe/Berlin";
const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE, dateStyle: "short", timeStyle: "medium" });

/** Fachlicher Tag in Europe/Berlin, um `days` verschoben, als YYYY-MM-DD; ohne Zeitpunkt von heute aus */
export function berlinDay(days = 0, at?: string): string {
	const today = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE }).format(at ? new Date(at) : new Date());
	return addDays(today, days);
}
export function addDays(day: string, days: number): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
/** Berliner Ortszeit "HH:mm" eines Zeitpunkts */
export const berlinTime = (at: string): string => clock.format(new Date(at)).slice(11, 16);
/** Berliner Tag und Uhrzeit "HH:mm" als UTC-Zeitpunkt, auch an Tagen der Zeitumstellung */
export function berlinAt(day: string, time: string): string {
	const local = Date.parse(`${day}T${time}:00Z`);
	const offset = (t: number) => Date.parse(`${clock.format(t).replace(" ", "T")}Z`) - t;
	return new Date(local - offset(local - offset(local))).toISOString();
}
/** Beginn eines Berliner Kalendertags als UTC-Zeitpunkt */
export const berlinStart = (day: string): string => berlinAt(day, "00:00");
