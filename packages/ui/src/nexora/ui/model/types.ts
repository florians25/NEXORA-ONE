export interface Session {
	id: string;
	email: string;
	displayName: string;
	language: "de" | "en";
	theme: "auto" | "light" | "dark";
	mfaEnabled: boolean;
	/** irgendein zweiter Faktor: Authenticator-App oder Passkey */
	secondFactor: boolean;
	/** Pflicht ohne eingerichteten Faktor: bis dahin geht die Arbeit weiter */
	mfaDeadline: string | null;
	/** Frist abgelaufen, nur noch die Einrichtung ist möglich */
	mfaEnroll: boolean;
	features: string[];
	/** Namen eigener Rollen nach Schlüssel */
	roleNames: Record<string, string>;
	tenant: { id: string; name: string };
	tenants: { id: string; name: string }[];
	external: boolean;
	/** nur für externe Benutzer: das eigene Unternehmen */
	partner?: { id: string; name: string };
	roles: string[];
	permissions: string[];
}
