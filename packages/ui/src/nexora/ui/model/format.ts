import DateFormat from "sap/ui/core/format/DateFormat";
import FileSizeFormat from "sap/ui/core/format/FileSizeFormat";

/** Ausgabe ohne Texte: hängt nur von Sprache und Zeitzone ab und passt für beide Oberflächen. */
export const dateTime = (value: string | null) => (value ? DateFormat.getDateTimeInstance({ style: "medium/short" }).format(new Date(value)) : "–");
export const relative = (value: string) => DateFormat.getDateTimeInstance({ relative: true, relativeScale: "auto", relativeStyle: "short" } as object).format(new Date(value));
/** Kalendertag YYYY-MM-DD in der Sprache der Oberfläche */
export const day = (value: string | null) => (value ? DateFormat.getDateInstance({ style: "medium", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : "–");
export const time = (value: string | Date) => DateFormat.getTimeInstance({ style: "short" }).format(new Date(value));
export const dayTime = (value: string | null) => (value ? DateFormat.getDateTimeInstance({ pattern: "EEE, dd.MM.yyyy HH:mm" }).format(new Date(value)) : "–");
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
export const span = (from: string | null, to: string | null) => (from && to ? `${dayTime(from)} – ${sameDay(from, to) ? time(to) : dayTime(to)}` : "–");
/** Termin in Berliner Ortszeit, auch wenn das Gerät in einer anderen Zeitzone steht */
export const berlinSpan = (from: string, to: string) => {
	const wall = (value: string) => new Date(`${new Date(value).toLocaleString("sv-SE", { timeZone: "Europe/Berlin" }).replace(" ", "T")}Z`), [a, b] = [wall(from), wall(to)];
	const full = DateFormat.getDateTimeInstance({ pattern: "EEE, dd.MM.yyyy HH:mm", UTC: true });
	return `${full.format(a)} – ${a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10) ? DateFormat.getTimeInstance({ pattern: "HH:mm", UTC: true }).format(b) : full.format(b)}`;
};
export const address = (street: string | null, postalCode: string | null, city: string | null, country: string | null) =>
	[street, [postalCode, city].filter(Boolean).join(" "), country === "DE" ? "" : country].filter(Boolean).join(", ");
export const size = (bytes: number | null | undefined) =>
	(bytes === null || bytes === undefined ? "" : FileSizeFormat.getInstance({ binaryFilesize: false, maxFractionDigits: 1 } as object).format(bytes));
