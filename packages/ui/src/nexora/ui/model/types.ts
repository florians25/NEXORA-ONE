export interface Session {
	id: string;
	email: string;
	displayName: string;
	language: "de" | "en";
	theme: "auto" | "light" | "dark";
	mfaEnabled: boolean;
	tenant: { id: string; name: string };
	tenants: { id: string; name: string }[];
	external: boolean;
	/** nur für externe Benutzer: das eigene Unternehmen */
	partner?: { id: string; name: string };
	roles: string[];
	permissions: string[];
}
