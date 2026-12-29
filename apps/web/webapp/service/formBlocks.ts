import type { Field } from "../controller/RecordDialog";

/** Felder unter einer gemeinsamen Überschrift; auf Eingabeseiten ein eigener Block (Titel als i18n-Schlüssel) */
export const block = (title: string, fields: Field[]): Field[] => {
	const first = fields.find((f) => f.type !== "strip");
	return fields.map((f) => (f === first ? { ...f, group: title } : f));
};
