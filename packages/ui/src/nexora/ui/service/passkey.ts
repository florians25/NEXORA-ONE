import { ApiError } from "./Api";

interface Descriptor { id: string; type: "public-key"; transports?: AuthenticatorTransport[] }
export interface PasskeyRequest { challengeId: string; options: { challenge: string; rpId?: string; timeout?: number; allowCredentials?: Descriptor[]; userVerification?: UserVerificationRequirement } }
export interface PasskeyCreation {
	challengeId: string;
	options: {
		challenge: string; rp: { name: string; id?: string }; user: { id: string; name: string; displayName: string }; pubKeyCredParams: PublicKeyCredentialParameters[]; timeout?: number;
		excludeCredentials?: Descriptor[]; authenticatorSelection?: AuthenticatorSelectionCriteria; attestation?: AttestationConveyancePreference;
	};
}

const bytes = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const text = (value: ArrayBuffer) => btoa(Array.from(new Uint8Array(value), (b) => String.fromCharCode(b)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const list = (items: Descriptor[] = []) => items.map((d) => ({ ...d, id: bytes(d.id) }));

/** Passkeys brauchen einen sicheren Kontext (https oder localhost). */
export const passkeysSupported = () => window.isSecureContext && typeof window.PublicKeyCredential === "function";

async function ask(action: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
	try {
		const credential = await action();
		if (credential) return credential as PublicKeyCredential;
	} catch { /* Abbruch, Zeitablauf und fehlendes Gerät unterscheidet der Browser absichtlich nicht */ }
	throw new ApiError(400, "PASSKEY_ABORTED", "PASSKEY_ABORTED");
}

export async function createPasskey({ challengeId, options }: PasskeyCreation) {
	const credential = await ask(() => navigator.credentials.create({ publicKey: { ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: list(options.excludeCredentials) } }));
	const r = credential.response as AuthenticatorAttestationResponse;
	return { challengeId, response: { id: credential.id, rawId: text(credential.rawId), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: text(r.clientDataJSON), attestationObject: text(r.attestationObject), transports: r.getTransports() } } };
}

export async function usePasskey({ challengeId, options }: PasskeyRequest) {
	const credential = await ask(() => navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge), allowCredentials: list(options.allowCredentials) } }));
	const r = credential.response as AuthenticatorAssertionResponse;
	return {
		challengeId,
		response: { id: credential.id, rawId: text(credential.rawId), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature), ...(r.userHandle ? { userHandle: text(r.userHandle) } : {}) } }
	};
}
