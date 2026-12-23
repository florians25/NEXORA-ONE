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

async function send(method: string, url: string, body?: object, headers: Record<string, string> = {}): Promise<Response> {
	// Dateien gehen unverändert hinaus, alles andere als JSON
	const raw = body instanceof Blob;
	const isRead = method === "GET";
	if (!isRead && !csrf) {
		const res = await fetch("/api/v1/me", { headers: { "X-CSRF-Token": "Fetch" } });
		csrf = res.headers.get("X-CSRF-Token") ?? undefined;
	}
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

/** Aufruf der REST- und OData-Endpunkte außerhalb von Datenbindungen. Wirft ApiError mit übersetzter Meldung. */
export async function request<T = unknown>(method: string, url: string, body?: object, headers?: Record<string, string>): Promise<T> {
	const res = await send(method, url, body, headers);
	if (res.status === 204) return undefined as T;
	const data = await res.json().catch(() => undefined) as { error?: { code: string; message: string; details?: FieldError[] } } | undefined;
	if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "", data?.error?.message ?? res.statusText, data?.error?.details);
	return data as T;
}
