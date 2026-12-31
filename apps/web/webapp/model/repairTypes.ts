import type { RepairVisit } from "../service/repairVisit";
import type { Overrun } from "../service/estimateOverrun";
import type { Signature } from "../service/Signing";
export interface Transition { to: string; issues: string[] }
export interface Part { id: string; version: number; productId: string; productNumber: string; tracking: string; name: string; unit: string; quantity: string; unitPrice: string | null; reserved: string; issued: string; requested: string; missing: string; unused: string; unusedReason: string; orders: { id: string; number: string; status: string; open: string; expectedOn: string | null }[] }
export interface Movement { id: string; kind: string; productId: string; productName: string; quantity: string; unit: string; location: string; locationId: string; serial: string | null; batch: string | null; returned: string }
export interface Check { id: string; version: number; phase: string; title: string; unit: string; minValue: string | null; maxValue: string | null; measured: string | null; result: string; note: string }
export interface OldPart { id: string; version: number; name: string; serialNumber: string; hasData: boolean; disposition: string; settledAt: string | null }
export interface Rma { id: string; version: number; supplierId: string; rmaNumber: string; itemName: string; serialNumber: string; reason: string; status: string; advance: boolean; packages: number; returnDueOn: string | null; carrier: string; trackingNumber: string; shippedOn: string | null; expectedOn: string | null; receivedOn: string | null; reaction: string | null; replacementSerial: string; creditInvoiceId: string | null; costBearer: string | null; costAmount: string | null; costNote: string }
export interface Loan { id: string; version: number; serial: string; productName: string; returnedOn: string | null }
export interface Erasure { id: string; version: number; action: string; subject: string; method: string; status: string }
export interface Estimate { signature: Signature; signatureText?: string; id: string; revision: number; status: string; sha256: string; net: string; tax: string; gross: string; items: { kind: string; productId: string | null; number: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; net: string; taxClass: string; stocked: boolean }[] }
interface Earlier { id: string; number: string; finishedOn: string }
export interface Repair {
	id: string; version: number; number: string; status: string; outcome: string | null; partnerId: string; partnerName: string; partnerNumber: string; siteAddress: string | null; contactPhone: string; contactEmail: string; ciId: string | null; ciManaged: boolean | null; walkIn: boolean; taskId: string | null; taskNumber: string | null; taskStatus: string | null; contractId: string | null; siteId: string | null; contactId: string | null; assigneeId: string | null; faultCodeId: string | null;
	deviceName: string; manufacturer: string; model: string; serialNumber: string; serialMissingReason: string; ownerName: string; symptom: string; accessories: string; condition: string; backupDuty: string | null; accessDuty: string | null; vaultReference: string; internalNote: string; priority: number; storagePlace: string; customerOrderNo: string; customerUser: string; customerCostCenter: string;
	desiredOn: string | null; promisedOn: string | null; diagnosis: string; workSummary: string; billing: string; billingReason: string; flatPrice: string | null; diagnosisFee: string; feeCredited: boolean; budgetLimit: string | null; estimateBilling: string | null; receivedAt: string | null; finishedAt: string | null;
	costLines: { name: string; quantity: string; unit: string; net: string }[];
	billables?: { id: string; name: string; quantity: string; unit: string; net: string; status: string; blockReason: string; invoiceId?: string | null; invoiceNumber?: string | null }[];
	reworkOf: Earlier | null; reworkCandidate: Earlier | null; pickupRemindedAt: string | null; pickupReminders: number;
	transitions: Transition[]; signer: { name: string; email: string }; remoteSignature: boolean; approval: { limit: string | null; total: string; authorised: boolean; overBudget: boolean }; overrun: Overrun | null; estimateState: EstimateState | null; net: string; checks: Check[]; parts: Part[]; movements: Movement[]; oldParts: OldPart[]; estimates: Estimate[]; rmas: Rma[]; visits: RepairVisit[]; loans: Loan[]; erasures: Erasure[];
	labor: { id: string; version: number; timeEntryId: string | null }[]; charges: { id: string; version: number }[]; files: { id: string; customerVisible: boolean }[]; exchange: object | null; handover: object | null; state?: string;
}
/** Angenommener Voranschlag gegen den Stand der Reparatur */
export interface EstimateState { revision: number; mode: "agreed" | "agreed_plus" | "effort"; plannedMinutes: number | null; bookedMinutes: number; excessMinutes: number; agreed: string; current: string; rows: { kind: string; agreed: string; current: string; over: boolean }[] }
export interface MaintenanceRow { ID: string; Version: number; Title: string; Number: string; Status: string; DueOn: string; HasProtocol: boolean }
