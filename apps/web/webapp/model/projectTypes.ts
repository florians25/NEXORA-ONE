export interface PlanItem {
	id: string; etag: string; parentId: string | null; kind: "phase" | "package" | "task" | "milestone"; position: number; name: string; description: string; status: string; statusNote: string; progress: number; priority: number; assigneeId: string | null; assignee: string | null;
	effortMinutes: number; actualMinutes: number; durationDays: number; notBefore: string | null; start: string | null; end: string | null; slack: number | null; critical: boolean; acceptanceRequired: boolean; portalVisible: boolean; acceptance: string | null;
}
export interface PlanRow extends PlanItem { depth: number; number: string; late: boolean; before: string; children: number; difference: string; daysLate: number }
export interface Dependency { id: string; etag: string; fromId: string; toId: string; type: string; lagDays: number }
export interface Plan { start: string; due: string | null; plannedEnd: string | null; today: string; freeDays: string[]; items: PlanItem[]; dependencies: Dependency[] }
export interface Baseline { id: string; number: number; name: string; createdAt: string }
export interface ComparedItem { id: string; kind: string; name: string; change: "added" | "removed" | "moved" | "same"; baseStart: string | null; baseEnd: string | null; days: number | null }
export interface Comparison { days: number | null; moved: number; added: number; removed: number; items: ComparedItem[] }
export interface ProjectHead {
	ID: string; "@odata.etag": string; Number: string; Title: string; Description: string; InternalNote: string; Template: boolean; PartnerID: string | null; SiteID: string | null; ContactID: string | null; LeadID: string | null; Status: string; StatusNote: string; BillingType: string; StartDate: string;
	DueDate: string | null; PlannedEnd: string | null; Health: string; HealthReason: string; Progress: number; CostCenterID: string | null; WarnPercent?: number; AcceptanceRequired: boolean; PortalVisible: boolean; PortalNote: string;
	Partner?: { Name: string } | null; Site?: { Name: string } | null; Contact?: { FirstName: string | null; LastName: string } | null; Lead?: { DisplayName: string } | null;
}
export interface Acceptance { id: string; itemId: string | null; subject: string; result: string; note: string; name: string; channel: string; recordedBy: string; createdAt: string; signed: boolean; latest: boolean }
export interface Report { id: string; number: number; health: string; summary: string; portalVisible: boolean; createdBy: string; createdAt: string }
export interface ProjectLink { id: string; etag: string; type: string; targetId: string; number: string; title: string; status: string; itemName: string | null }
export interface Overview {
	etag: string; status: string; billingType: string; template: boolean; partnerId: string | null; sourceId: string | null; sourceNumber: string | null; sourceKind: string | null; timeItemId: string | null; timeItemName: string | null; costCenter: string | null; transitions: string[]; delayDays: number | null;
	counts: Record<string, number>; acceptances: Acceptance[]; reports: Report[]; links: ProjectLink[];
}
export interface Rate {
	id: string; etag: string; itemId: string; name: string; percent: string | null; status: string; milestone: string; milestoneStatus: string; date: string | null; acceptanceRequired: boolean; acceptance: string | null; salesItem: string | null; billedAt: string | null; billedBy: string; billableStatus: string | null; amount?: string;
}
export interface BudgetRow {
	phaseId: string | null; name: string; etag: string | null; plannedMinutes: number; actualMinutes: number; remainingMinutes: number; planned: Record<"labour" | "material" | "external", string>; spent: Record<"labour" | "material" | "external", string>; ordered: Record<"material" | "external", string>;
	revenue: string; plan: string; actual: string; committed: string; forecast: string; state: string;
}
export interface TaskCard {
	id: string; etag: string; name: string; status: string; statusNote: string; progress: number; priority: number; end: string | null; late: boolean; critical: boolean; assignee: string | null; assigneeId: string | null; effortMinutes: number; actualMinutes: number;
	projectId: string; projectNumber?: string; projectTitle?: string; parent?: string | null; waiting?: number; mine: boolean;
}
export interface Bookable { value: { id: string; number: string; title: string; partner: string | null; tasks: { id: string; name: string; own: boolean }[] }[]; costCenters: { id: string; code: string; name: string }[] }
