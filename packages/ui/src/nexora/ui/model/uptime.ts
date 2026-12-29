/** Stufe eines Tages: ganz erreichbar, kurz gestört (unter einem Prozent des Tages, rund 14 Minuten), länger ausgefallen oder nicht gemessen */
export type UptimeLevel = "full" | "brief" | "long" | "none";
export const uptimeLevel = (percent: number | null): UptimeLevel => (percent === null ? "none" : percent >= 100 ? "full" : percent >= 99 ? "brief" : "long");
/** Anzeige in der Sprache der Oberfläche; gerundet hat schon der Server, und zwar nach unten */
export const uptimePercent = (percent: number | null, lang: string) => (percent === null ? "–" : `${new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(percent)}\u00a0%`);
