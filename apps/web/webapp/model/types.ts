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
	permissions: string[];
}
export interface Site {
	ID?: string; "@odata.etag"?: string; Name: string; Street: string; AddressAddition: string; PostalCode: string; City: string; Country: string;
	FederalState: string | null; Phone: string; AccessNote: string; IsPrimary: boolean; IsBilling: boolean; IsDelivery: boolean;
}
export interface Contact {
	ID?: string; "@odata.etag"?: string; SiteID: string | null; Salutation: string; FirstName: string; LastName: string; JobTitle: string;
	Email: string; Phone: string; Mobile: string; IsPrimary: boolean;
}
export interface Ticket {
	ID: string; "@odata.etag"?: string; Number: string; Type: "incident" | "request"; PartnerID: string; SiteID: string | null; ContactID?: string | null; CategoryID?: string | null;
	AssigneeID?: string | null; Title: string; Description: string; Status: string; Impact: number; Urgency: number; Partner?: { Name: string };
}
export interface SlaPolicy {
	id?: string; version?: number; name: string; isDefault: boolean; hours: Record<string, [string, string][]>; observeHolidays: boolean; closedDays: string[];
	responseMinutes: number[]; resolutionMinutes: number[]; pauseReasons: string[];
}
