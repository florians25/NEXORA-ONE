export interface Appointment {
	ID: string; "@odata.etag"?: string; OrderID: string; StartsAt: string; EndsAt: string; Status: string; Note: string; CancelReason: string; OverrideReason?: string; CustomerState: string; CustomerName: string; CustomerNote: string;
	ProposedStartsAt: string | null; ProposedEndsAt: string | null; Technicians?: { ID: string; UserID?: string; Name: string }[];
}
export interface OrderItem { ID: string; "@odata.etag"?: string; Title: string; Required: boolean; State: string; Result: string }
export interface Position { ID: string; "@odata.etag"?: string; Kind: string; Description: string; Quantity: string; Unit: string; Cost: string | null; Billable: boolean; IncurredOn: string }
export interface Report { ID: string; Number: string; ReportVersion: number; Sha256: string; Confirmation: { Name: string; Channel: string; CreatedAt: string } | null }
export interface OrderNote { ID: string; "@odata.etag"?: string; Body: string; Pinned: boolean; CreatedByName: string; CreatedAt: string }
export interface Order { RepairID?: string | null;
	ID: string; "@odata.etag"?: string; Number: string; Type: string; PartnerID: string; SiteID: string | null; ContactID: string | null; TicketID: string | null; Title: string; Description: string; Status: string;
	InternalNote?: string; Priority?: number; LeadID?: string | null; PlannedMinutes?: number; DueOn: string | null; WorkSummary: string; CustomerOrderNo: string; CustomerUser: string; CustomerCostCenter: string; Notes?: OrderNote[]; Partner?: { Name: string };
	Items?: OrderItem[]; Positions?: Position[]; Appointments?: Appointment[]; Reports?: Report[]; Assets?: { ID: string; "@odata.etag"?: string; CiID: string; Ci: { Name: string; Number: string } }[];
	Qualifications?: { ID: string; "@odata.etag"?: string; QualificationID: string; Qualification: { Name: string } }[];
}
export interface TimeSegment { id: string; kind: string; startedAt: string; endedAt: string | null; reason: string; void: boolean; valid: boolean; correctsId: string | null; createdByName: string }
export interface TimeEntry {
	id: string; version: number; userId: string; orderId: string | null; taskId: string | null; activityTypeId: string; description: string; internalNote: string; billable: boolean; status: string; source: string; day: string;
	workSeconds: number; travelSeconds: number; breakSeconds: number; billableMinutes: number | null; implausible: boolean; corrected: boolean; late: boolean; segments: TimeSegment[]; userName: string; orderNumber: string | null; ticketNumber: string | null; partner: string | null;
	projectId: string | null; projectItemId: string | null; costCenterId: string | null; projectNumber: string | null; projectTitle: string | null; projectItemName: string | null; costCenterName: string | null;
}
