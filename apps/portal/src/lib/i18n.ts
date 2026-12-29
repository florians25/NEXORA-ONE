import german from "../i18n/i18n.properties?raw";
import english from "../i18n/i18n_en.properties?raw";
import Localization from "./localization";

const parse = (file: string) => new Map(file.split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => {
  const at = l.indexOf("=");
  return [l.slice(0, at).trim(), l.slice(at + 1).trim().replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))] as const;
}));
const files = { de: parse(german), en: parse(english) };
/** Ergänzt oder ersetzt Texte, damit apps/pos die Bausteine des Portals mit eigenen Worten nutzen kann */
export function addTexts(de: string, en: string) { for (const [k, v] of parse(de)) files.de.set(k, v); for (const [k, v] of parse(en)) files.en.set(k, v); }
const texts = () => (Localization.getLanguage() === "en" ? files.en : files.de);

export const hasText = (key: string) => texts().has(key);
/** Text zum Schlüssel; {0}, {1} … werden durch die Werte ersetzt. */
export function t(key: string, args: readonly (string | number)[] = []): string {
  const text = texts().get(key);
  return text === undefined ? key : text.replace(/\{(\d)\}/g, (all, n: string) => String(args[Number(n)] ?? all));
}
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
export const lookup = (prefix: string, value: string | null | undefined) => (value ? (hasText(prefix + value) ? t(prefix + value) : value) : "");
/** Texte der Carbon-Auswahllisten */
const LIST_BOX: Record<string, string> = { "close.menu": "por.closeList", "open.menu": "por.openList", "clear.all": "por.clearChoice", "clear.selection": "por.clearChoice" };
export const listBoxTexts = (id: string) => t(LIST_BOX[id] ?? id);
