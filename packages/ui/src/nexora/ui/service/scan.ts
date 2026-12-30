import { request } from "./Api";

export interface ScanHit { type: string; id: string; number: string }
/** Sieht aus wie ein Strichcode: eine Ziffer, keine Leerzeichen */
export const looksScanned = (text: string) => /^\S*\d\S*$/.test(text) && text.length >= 4;
/** Der eine Vorgang zu einem gescannten Code; undefined, wenn nichts oder mehreres passt */
export async function resolveScan(code: string): Promise<ScanHit | undefined> {
	if (!looksScanned(code)) return undefined;
	const { value } = await request<{ value: ScanHit[] }>("GET", `/api/v1/scan?code=${encodeURIComponent(code.slice(0, 300))}`);
	return value.length === 1 ? value[0] : undefined;
}
