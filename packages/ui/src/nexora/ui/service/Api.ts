import Localization from "sap/base/i18n/Localization";
import { outageOf, untilBack } from "./maintenance";

export interface FieldError { code: string; message: string; target: string }

export class ApiError extends Error {
	status: number;
	code: string;
	details: FieldError[];
	/** Zusätzliche Angaben neben dem Fehler, z. B. mögliche zweite Faktoren */
	data: Record<string, unknown>;
	constructor(status: number, code: string, message: string, details: FieldError[] = [], data: Record<string, unknown> = {}) {
		super(message);
		this.status = status;
		this.code = code;
		this.details = details;
		this.data = data;
	}
}

let csrf: string | undefined;

async function token(): Promise<string | undefined> {
	if (!csrf) {
		const answer = await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } });
		await answer.arrayBuffer(); // Ungelesen bliebe die Anfrage im Browser offen
		csrf = answer.headers.get("X-CSRF-Token") ?? undefined;
	}
	return csrf;
}

async function send(method: string, url: string, body?: object, headers: Record<string, string> = {}): Promise<Response> {
	// Dateien gehen unverändert hinaus, alles andere als JSON
	const raw = body instanceof Blob;
	const isRead = method === "GET";
	if (!isRead) await token();
	return fetch(url, {
		method,
		headers: {
			Accept: "application/json",
			"Accept-Language": Localization.getLanguage(),
			...(body && !raw ? { "Content-Type": "application/json" } : {}),
			...(!isRead && csrf ? { "X-CSRF-Token": csrf } : {}),
			...headers
		},
		body: raw ? body : body ? JSON.stringify(body) : undefined
	});
}

interface ErrorBody { error?: { code: string; message: string; details?: FieldError[] } }
/** Code eines Fehlers, nach dem dieselbe Aktion noch einmal nötig ist, weil die Anwendung zwischendurch nicht da war */
export const REPEAT = "REPEAT";
async function waited(status: number, code?: string): Promise<boolean> {
	const state = outageOf(status, code);
	if (state) await untilBack(state);
	return state !== undefined;
}
const failure = (status: number, text: string, data?: ErrorBody) => new ApiError(status, outageOf(status, data?.error?.code) ? REPEAT : data?.error?.code ?? "", data?.error?.message ?? text, data?.error?.details, { ...data });

let confirmPerson: (() => Promise<boolean>) | undefined;
/** Meldet den Dialog an, der vor heiklen Aktionen erneut nach Passwort, Code oder Passkey fragt (service/stepUp.ts). */
export const onStepUp = (handler: () => Promise<boolean>) => { confirmPerson = handler; };

/** Aufruf der REST- und OData-Endpunkte außerhalb von Datenbindungen. Wirft ApiError mit übersetzter Meldung. */
export async function request<T = unknown>(method: string, url: string, body?: object, headers?: Record<string, string>): Promise<T> {
	const res = await send(method, url, body, headers);
	if (res.status === 204) return undefined as T;
	const data = await res.json().catch(() => undefined) as ErrorBody | undefined;
	if (!res.ok) {
		const code = data?.error?.code;
		// Wartung oder Störung: abwarten. Lesen wiederholt sich von selbst, Schreiben nie – es könnte schon angekommen sein
		if (await waited(res.status, code) && method === "GET") return request<T>(method, url, body, headers);
		if (code === "STEP_UP_REQUIRED" && confirmPerson) {
			// Dieselbe Anfrage nach der Bestätigung wiederholen; Abbruch bleibt ohne Fehlermeldung
			if (await confirmPerson()) return request<T>(method, url, body, headers);
			throw Object.assign(new Error("canceled"), { canceled: true });
		}
		// Die Übergangsfrist ist abgelaufen, während die Seite offen war
		if (code === "MFA_ENROLL_REQUIRED") window.location.reload();
		throw failure(res.status, res.statusText, data);
	}
	return data as T;
}

/** Datei als Antwort auf eine Anfrage mit Rumpf, z. B. wenn ein Geheimnis nicht in die Adresse darf */
export async function requestFile(url: string, body: object): Promise<Blob> {
	const res = await send("POST", url, body);
	if (!res.ok) {
		const data = await res.json().catch(() => undefined) as ErrorBody | undefined;
		await waited(res.status, data?.error?.code);
		throw failure(res.status, res.statusText, data);
	}
	return res.blob();
}

/** Lädt eine Datei mit Fortschritt hoch (fetch meldet keinen). */
export async function upload(url: string, file: File, onProgress: (percent: number) => void, headers: Record<string, string> = {}): Promise<void> {
	const key = await token();
	await new Promise<void>((done, fail) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url);
		xhr.setRequestHeader("Content-Type", "application/octet-stream");
		xhr.setRequestHeader("Accept-Language", Localization.getLanguage());
		if (key) xhr.setRequestHeader("X-CSRF-Token", key);
		for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
		xhr.responseType = "json";
		xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
		xhr.onload = () => { 
			if (xhr.status < 300) { done(); return; }
			const data = (xhr.response ?? undefined) as ErrorBody | undefined;
			void waited(xhr.status, data?.error?.code).then(() => { fail(failure(xhr.status, xhr.statusText, data)); });
		};
		xhr.onerror = () => { fail(new Error("network")); };
		xhr.send(file);
	});
}
