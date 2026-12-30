import { apiBlob } from '@/lib/api'

export type ContractStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'TERMINATED'
  | 'RENEWAL_PENDING'
  | 'RENEWED'

export type QuotationStatus =
  | 'DRAFT'
  | 'SENT'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CONVERTED_TO_CONTRACT'

export type LicenseStatus =
  | 'CREATED'
  | 'PENDING_ACTIVATION'
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'REVOKED'

export type PaymentStatus =
  | 'SUBMITTED'
  | 'PENDING_VERIFICATION'
  | 'VERIFIED'
  | 'REJECTED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'

export type PaymentMethod =
  | 'UPI'
  | 'BANK_TRANSFER'
  | 'CASH'
  | 'CHEQUE'
  | 'NEFT'
  | 'RTGS'
  | 'IMPS'
  | 'RAZORPAY_ONLINE'

export const MANUAL_PAYMENT_METHODS: Exclude<PaymentMethod, 'RAZORPAY_ONLINE'>[] = [
  'UPI',
  'BANK_TRANSFER',
  'CASH',
  'CHEQUE',
  'NEFT',
  'RTGS',
  'IMPS',
]

export type BadgeTone = 'good' | 'waiting' | 'alert' | 'off'

export function contractTone(status: ContractStatus): BadgeTone {
  if (status === 'ACTIVE' || status === 'APPROVED' || status === 'RENEWED') return 'good'
  if (status === 'EXPIRING_SOON' || status === 'PENDING_APPROVAL' || status === 'RENEWAL_PENDING') return 'waiting'
  if (status === 'SUSPENDED' || status === 'EXPIRED' || status === 'TERMINATED') return 'alert'
  return 'off'
}

export function quotationTone(status: QuotationStatus): BadgeTone {
  if (status === 'ACCEPTED' || status === 'CONVERTED_TO_CONTRACT') return 'good'
  if (status === 'SENT') return 'waiting'
  if (status === 'REJECTED' || status === 'EXPIRED') return 'alert'
  return 'off'
}

export function licenseTone(status: LicenseStatus): BadgeTone {
  if (status === 'ACTIVE') return 'good'
  if (status === 'EXPIRING_SOON' || status === 'PENDING_ACTIVATION') return 'waiting'
  if (status === 'SUSPENDED' || status === 'EXPIRED' || status === 'REVOKED') return 'alert'
  return 'off'
}

export function paymentTone(status: PaymentStatus): BadgeTone {
  if (status === 'VERIFIED') return 'good'
  if (status === 'SUBMITTED' || status === 'PENDING_VERIFICATION' || status === 'PARTIALLY_REFUNDED') return 'waiting'
  if (status === 'REJECTED' || status === 'REFUNDED') return 'alert'
  return 'off'
}

export function formatPaise(paise: number | null | undefined, currency = 'INR'): string {
  const value = paise ?? 0
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: value % 100 === 0 ? 0 : 2,
  }).format(value / 100)
}

export function labelize(value: string): string {
  return value.toLowerCase().replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export async function downloadAuthedFile(path: string, fileName: string, clinicId?: string): Promise<void> {
  const blob = await apiBlob(path, clinicId ? { clinicId } : undefined)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface ServicePackage {
  id: string
  code: string
  name: string
  description: string | null
  pricingTier: string
  baseAnnualFeePaise: number
  includedDoctors: number | null
  includedBranches: number | null
  includedStaff: number | null
  includedAppointments: number | null
  includedMessages: number | null
  includedStorageMb: number | null
  whatsappAddonFeePaise: number
  calendarAddonFeePaise: number
  isActive: boolean
  features?: { id: string; featureKey: string; featureLabel: string; isEnabled: boolean; limitValue: number | null; addonPaise: number }[]
}

export interface TaxConfig {
  id: string
  code: string
  name: string
  gstEnabled: boolean
  rateBps: number
  sellerState: string
  sellerStateCode: string
  hsnSacCode: string | null
  isDefault: boolean
  isActive: boolean
}

export interface BillingProfile {
  id: string
  legalBusinessName: string
  gstin: string | null
  billingAddress: string
  state: string
  stateCode: string
  email: string | null
  phone: string | null
  bankDetails: string | null
  invoicePrefix: string
}

export interface ContractItem {
  id: string
  description: string
  itemKind: string
  quantity: number
  unitPricePaise: number
  totalPaise: number
}

export interface ContractBalance {
  finalPayablePaise?: number
  verifiedPaidPaise?: number
  refundedPaise?: number
  outstandingPaise: number
  overpaymentPaise?: number
  paymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | 'OVERPAID'
}

export interface ClinicContract {
  id: string
  tenantId: string
  contractNumber: string
  clinicLegalName: string
  clinicAddress: string
  clinicGstin: string | null
  placeOfSupplyState: string
  placeOfSupplyStateCode: string
  authorizedRepresentative: string
  contactEmail: string
  contactPhone: string
  startDate: string
  endDate: string
  durationMonths: number
  currency: string
  subtotalPaise: number
  discountPaise: number
  taxablePaise: number
  taxRateBps: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  taxAmountPaise: number
  finalPayablePaise: number
  paymentTerms: string | null
  status: ContractStatus
  pricingType: string
  licenseReference: string | null
  signedDocumentId: string | null
  internalNotes: string | null
  clinic?: { name: string; slug: string }
  items?: ContractItem[]
  documents?: { id: string; kind: string; fileName: string; mimeType: string; sizeBytes: number; createdAt: string }[]
  renewalRequests?: RenewalRequest[]
  balance: ContractBalance
  history?: ContractHistoryEntry[]
}

export interface ContractHistoryEntry {
  id: string
  fromStatus: ContractStatus | null
  toStatus: ContractStatus
  action: string
  actorName: string | null
  reason: string | null
  createdAt: string
}

export interface Quotation {
  id: string
  tenantId: string
  quotationNumber: string
  clinicLegalName: string
  placeOfSupplyStateCode: string
  durationMonths: number
  basePricePaise: number
  addonTotalPaise: number
  discountPaise: number
  taxablePaise: number
  taxRateBps: number
  taxAmountPaise: number
  totalPaise: number
  validUntil: string
  terms: string | null
  status: QuotationStatus
  contractId: string | null
}

export interface PaymentRecord {
  id: string
  tenantId: string
  contractId: string
  channel: 'MANUAL' | 'RAZORPAY'
  method: PaymentMethod
  status: PaymentStatus
  amountPaise: number
  currency: string
  paymentDate: string
  transactionReference: string | null
  bankReference: string | null
  utrNumber: string | null
  chequeReference: string | null
  proofDocumentId: string | null
  razorpayOrderId: string | null
  razorpayPaymentId: string | null
  recordedRole: string
  notes: string | null
  contract?: { contractNumber: string; clinicLegalName: string }
  receipt?: { id: string; receiptNumber: string } | null
}

export interface InvoiceRecord {
  id: string
  tenantId: string
  contractId: string
  invoiceNumber: string
  contractNumber?: string
  clinicName?: string
  kind: string
  status: string
  invoiceDate: string
  servicePeriodStart: string
  servicePeriodEnd: string
  clinicLegalName: string
  gstin: string | null
  subtotalPaise: number
  discountPaise: number
  taxablePaise: number
  taxRateBps: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  taxAmountPaise: number
  totalPayablePaise: number
  creditNotes?: { id: string; creditNoteNumber: string; amountPaise: number; reason?: string }[]
}

export interface ReceiptRecord {
  id: string
  tenantId: string
  contractId: string
  paymentId: string
  receiptNumber: string
  clinicName?: string
  clinicLegalName: string
  contractNumber: string
  amountReceivedPaise: number
  remainingBalancePaise: number
  paymentMethod: PaymentMethod
  transactionReference: string | null
  paymentDate: string
  receivedBy: string | null
}

export interface ClinicLicense {
  id: string
  tenantId: string
  contractId: string
  licenseReference: string
  licenseType: string
  clinicName?: string
  contractNumber?: string
  contractStatus?: ContractStatus
  validFrom: string
  validUntil: string
  doctorLimit: number | null
  branchLimit: number | null
  staffLimit: number | null
  storageLimitMb: number | null
  messageAllowance: number | null
  appointmentLimit: number | null
  status: LicenseStatus
  suspensionReason: string | null
  usage?: { doctors: number; branches: number; staff: number; appointments: number; patients: number }
  preSuspensionSummary?: {
    contractStatus: ContractStatus
    outstandingPaise: number
    paymentStatus: string
    activeCounts: { doctors: number; branches: number; staff: number; appointments: number; patients: number }
    notice: string
  }
}

export interface RenewalRequest {
  id: string
  tenantId: string
  contractId: string
  clinicName?: string
  contractNumber?: string
  contractStatus?: ContractStatus
  contractEndDate?: string
  contractAmountPaise?: number
  requestedDurationM: number
  notes: string | null
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'QUOTED' | 'COMPLETED'
  reviewNote: string | null
  createdAt: string
}

export interface RevenueReport {
  totalContracts: number
  activeContracts: number
  expiringSoonContracts: number
  expiredContracts: number
  suspendedContracts: number
  contractValuePaise: number
  invoicedPaise: number
  totalTaxInvoicedPaise: number
  grossCollectedPaise: number
  totalRefundedPaise: number
  totalCreditsPaise: number
  netCollectedPaise: number
  outstandingPaise: number
  pendingVerificationCount: number
  pendingVerificationPaise: number
  contractStatusCounts: Record<string, number>
  licenseStatusCounts: Record<string, number>
  monthlyCollections: { month: string; amountPaise: number }[]
  disclaimer: string
}
