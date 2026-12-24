export interface ContractHead {
	"@odata.etag": string; ID: string; Number: string; PartnerID: string; Kind: string; Title: string; Description: string; InternalNote: string; CustomerReference: string; Status: string; StartDate: string; EndDate: string | null; BillingFrom: string;
	MinTermMonths: number; RenewalMonths: number; NoticeCount: number; NoticeUnit: string; NoticeTo: string; SlaPolicyID: string | null; OwnerID: string | null; DevicesOnly: boolean; Consumer: boolean;
	Partner: { Name: string }; Owner?: { DisplayName: string } | null;
	Assets?: { "@odata.etag"?: string; ID: string; CiID: string; Ci: { Name: string; Number: string; Type: string } | null }[];
	Coverages: Coverage[];
}
export interface Coverage { "@odata.etag": string; ID: string; ActivityTypeID: string | null; Mode: string; AccountID: string | null; ChargeSurcharges: boolean; ActivityType: { Name: string } | null; Account: { Name: string } | null }
export interface ContractItem {
	id: string; name: string; description: string; unit: string; unitCode: string; taxClass: string; productId: string | null; productNumber: string | null; productName: string; costCenterId: string | null; addon: boolean; validFrom: string; validTo: string | null; intervalMonths: number; timing: string; alignment: string;
	proration: string; priceModel: string; markupPercent: string; settlement: string; accountId: string | null; accountName: string | null; quantity: string; minQuantity: string; unitPrice: string; discountPercent: string;
	versions: { validFrom: string; quantity: string; unitPrice: string }[]; billed: boolean; supplierId?: string | null; plannedCost?: string | null;
}
export interface ContractAccount {
	id: string; etag: string; name: string; unit: string; validFrom: string; validTo: string | null; plannedAmount: string | null; grantAmount: string | null; grantIntervalMonths: number; overdraftRule: string; overdraftLimit: string; overagePrice: string | null;
	rolloverRule: string; rolloverLimit: string | null; rolloverClause: string; lowBalance: string | null; active: boolean; balance: string; reserved: string; free: string; paid: string; consumed: string; outstanding: string | null;
}
export interface Schedule { itemId: string; name: string; key: string; from: string; to: string; billed: boolean; due: boolean }
export interface ContractLine { id: string; name: string; from: string; to: string; amount: string; settlement: string; runId: string; runNumber: string; withdrawnAt: string | null; billableStatus: string | null }
export interface Booking { id: string; etag: string; accountId: string; unit: string; type: string; amount: string; status: string; documentLabel: string }
export interface TopUp { id: string; accountId: string; accountName: string; unit: string; name: string; amount: string; netAmount: string; status: string; invoiceId: string | null; invoiceNumber: string | null; credited: string }
export interface ContractOverview {
	id: string; etag: string; number: string; status: string; today: string; term: { termEnd: string | null; renewsOn: string | null; noticeBy: string | null; earliestEnd: string }; consumer: boolean; consumerHints: string[]; consumerConfirmedBy: string;
	termination: { receivedOn: string; endsOn: string; by: string; reason: string } | null; monthlyValue: string; yearlyValue: string; remainingValue: string; items: ContractItem[]; pauses: { id: string; from: string; to: string | null; reason: string }[];
	accounts: ContractAccount[]; schedule: Schedule[]; lines: ContractLine[]; settled: object[]; bookings: Booking[]; topUps: TopUp[]; history: object[]; costs: { months: object[]; total: { revenue: string; cost: string; margin: string; marginPercent: string | null }; planned: object[]; allocations: object[] } | null;
}
export interface Entry { ID: string; Type: string; Rule: string; Amount: string; DocumentType: string; DocumentID: string | null }
