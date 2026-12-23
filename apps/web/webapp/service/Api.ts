import Localization from "sap/base/i18n/Localization";

export interface FieldError { code: string; message: string; target: string }

export class ApiError extends Error {
	status: number;
	code: string;
	details: FieldError[];
	constructor(status: number, code: string, message: string, details: FieldError[] = []) {
		super(message);
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

let csrf: string | undefined;

async function token(): Promise<string | undefined> {
	csrf ??= (await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } })).headers.get("X-CSRF-Token") ?? undefined;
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
const failure = (status: number, text: string, data?: ErrorBody) => new ApiError(status, data?.error?.code ?? "", data?.error?.message ?? text, data?.error?.details);

/** Aufruf der REST- und OData-Endpunkte außerhalb von Datenbindungen. Wirft ApiError mit übersetzter Meldung. */
export async function request<T = unknown>(method: string, url: string, body?: object, headers?: Record<string, string>): Promise<T> {
	const res = await send(method, url, body, headers);
	if (res.status === 204) return undefined as T;
	const data = await res.json().catch(() => undefined) as ErrorBody | undefined;
	if (!res.ok) throw failure(res.status, res.statusText, data);
	return data as T;
}

/** Lädt eine Datei mit Fortschritt hoch (fetch meldet keinen). */
export async function upload(url: string, file: File, onProgress: (percent: number) => void): Promise<void> {
	const key = await token();
	await new Promise<void>((done, fail) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url);
		xhr.setRequestHeader("Content-Type", "application/octet-stream");
		xhr.setRequestHeader("Accept-Language", Localization.getLanguage());
		if (key) xhr.setRequestHeader("X-CSRF-Token", key);
		xhr.responseType = "json";
		xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
		xhr.onload = () => { if (xhr.status < 300) done(); else fail(failure(xhr.status, xhr.statusText, (xhr.response ?? undefined) as ErrorBody | undefined)); };
		xhr.onerror = () => { fail(new Error("network")); };
		xhr.send(file);
	});
}
