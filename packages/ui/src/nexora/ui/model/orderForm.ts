export interface FormField {
	key: string; label: string; type: string; required: boolean; help: string; options: string[];
	showIf: { field: string; equals: string } | null;
}
export interface Choice { id: string; name: string; number?: string }
export interface Choices { sites: Choice[]; devices: Choice[] }

/** Sichtbare Felder nach derselben Regel wie der Server: Bedingung auf ein früheres, sichtbares Feld. */
export function visibleKeys(fields: FormField[], answers: Record<string, string>): Set<string> {
	const visible = new Set<string>();
	for (const f of fields)
		if (!f.showIf || (visible.has(f.showIf.field) && (answers[f.showIf.field] ?? "") === f.showIf.equals)) visible.add(f.key);
	return visible;
}
