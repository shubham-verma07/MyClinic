import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { ContractDocKind, InvoiceKind, PaymentMethod, QuotationStatus } from '../../generated/prisma/enums.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATE_CODE = /^\d{2}$/;

export const MANUAL_METHODS = ['UPI', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'NEFT', 'RTGS', 'IMPS'] as const;

export class LineItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  itemKind?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  hsnSacCode?: string;

  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;

  @IsInt()
  @Min(0)
  unitPricePaise!: number;
}

export class PackageFeatureDto {
  @IsString()
  @MaxLength(64)
  featureKey!: string;

  @IsString()
  @MaxLength(120)
  featureLabel!: string;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  limitValue?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  addonPaise?: number;
}

export class CreatePackageDto {
  @IsString()
  @Matches(/^[A-Z0-9_-]{2,40}$/)
  code!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsInt()
  @Min(0)
  baseAnnualFeePaise!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedDoctors?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedBranches?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedStaff?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedAppointments?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedMessages?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  includedStorageMb?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  whatsappAddonFeePaise?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  calendarAddonFeePaise?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PackageFeatureDto)
  features?: PackageFeatureDto[];
}

export class UpsertTaxConfigDto {
  @IsString()
  @Matches(/^[A-Z0-9_-]{2,40}$/)
  code!: string;

  @IsString()
  @MaxLength(120)
  name!: string;

  @IsBoolean()
  gstEnabled!: boolean;

  @IsInt()
  @Min(0)
  @Max(5000)
  rateBps!: number;

  @IsString()
  @MaxLength(80)
  sellerState!: string;

  @IsString()
  @Matches(STATE_CODE)
  sellerStateCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  hsnSacCode?: string | null;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpsertBillingProfileDto {
  @IsString()
  @MaxLength(180)
  legalBusinessName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gstin?: string | null;

  @IsString()
  @MaxLength(500)
  billingAddress!: string;

  @IsString()
  @MaxLength(80)
  state!: string;

  @IsString()
  @Matches(STATE_CODE)
  stateCode!: string;

  @IsOptional()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bankDetails?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  invoicePrefix?: string;
}

export class CreateContractDto {
  @IsUUID()
  tenantId!: string;

  @IsOptional()
  @IsUUID()
  packageId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  clinicLegalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  clinicAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  clinicGstin?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  placeOfSupplyState?: string;

  @IsOptional()
  @IsString()
  @Matches(STATE_CODE)
  placeOfSupplyStateCode?: string;

  @IsString()
  @MaxLength(160)
  authorizedRepresentative!: string;

  @IsEmail()
  contactEmail!: string;

  @IsString()
  @MaxLength(24)
  contactPhone!: string;

  @IsString()
  @Matches(ISO_DATE)
  startDate!: string;

  @IsInt()
  @Min(1)
  @Max(60)
  durationMonths!: number;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  endDate?: string;

  @IsOptional()
  @IsString()
  @IsIn(['STANDARD', 'CUSTOM', 'NEGOTIATED', 'DISCOUNTED', 'ENTERPRISE'])
  pricingType?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountPaise?: number;

  @IsOptional()
  @IsBoolean()
  gstEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  taxRateBps?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentTerms?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNotes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  items!: LineItemDto[];
}

export class UpdateDraftContractDto {
  @IsOptional()
  @IsString()
  @MaxLength(180)
  clinicLegalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  clinicAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  clinicGstin?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  authorizedRepresentative?: string;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  contactPhone?: string;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  startDate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  durationMonths?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountPaise?: number;

  @IsOptional()
  @IsBoolean()
  gstEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  taxRateBps?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentTerms?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNotes?: string;
}

export class ReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RenewContractDto {
  @IsString()
  @Matches(ISO_DATE)
  startDate!: string;

  @IsInt()
  @Min(1)
  @Max(60)
  durationMonths!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountPaise?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  paymentTerms?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  items?: LineItemDto[];
}

export class CreateQuotationDto {
  @IsUUID()
  tenantId!: string;

  @IsOptional()
  @IsUUID()
  packageId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  clinicLegalName?: string;

  @IsOptional()
  @IsString()
  @Matches(STATE_CODE)
  placeOfSupplyStateCode?: string;

  @IsInt()
  @Min(1)
  @Max(60)
  durationMonths!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountPaise?: number;

  @IsOptional()
  @IsBoolean()
  gstEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  taxRateBps?: number;

  @IsString()
  @Matches(ISO_DATE)
  validUntil!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  terms?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  items!: LineItemDto[];
}

export class UpdateQuotationStatusDto {
  @IsIn(['SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED'])
  status!: QuotationStatus;
}

export class ConvertQuotationDto {
  @IsString()
  @Matches(ISO_DATE)
  startDate!: string;

  @IsString()
  @MaxLength(160)
  authorizedRepresentative!: string;

  @IsEmail()
  contactEmail!: string;

  @IsString()
  @MaxLength(24)
  contactPhone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  clinicAddress?: string;
}

export class RecordManualPaymentDto {
  @IsUUID()
  contractId!: string;

  @IsInt()
  @Min(1)
  amountPaise!: number;

  @IsIn([...MANUAL_METHODS])
  method!: Exclude<PaymentMethod, 'RAZORPAY_ONLINE'>;

  @IsString()
  @Matches(ISO_DATE)
  paymentDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionReference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankReference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  utrNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  chequeReference?: string;

  @IsOptional()
  @IsUUID()
  proofDocumentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ClinicSubmitPaymentProofDto {
  @IsOptional()
  @IsUUID()
  contractId?: string;

  @IsInt()
  @Min(1)
  amountPaise!: number;

  @IsIn([...MANUAL_METHODS])
  method!: Exclude<PaymentMethod, 'RAZORPAY_ONLINE'>;

  @IsString()
  @Matches(ISO_DATE)
  paymentDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionReference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  utrNumber?: string;

  @IsOptional()
  @IsUUID()
  proofDocumentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class VerifyPaymentDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class RejectPaymentDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  notes!: string;
}

export class RefundPaymentDto {
  @IsInt()
  @Min(1)
  amountPaise!: number;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

export class CreateRazorpayOrderDto {
  @IsOptional()
  @IsUUID()
  contractId?: string;

  @IsInt()
  @Min(100)
  amountPaise!: number;
}

export class VerifyRazorpayCheckoutDto {
  @IsString()
  @MaxLength(80)
  razorpayOrderId!: string;

  @IsString()
  @MaxLength(80)
  razorpayPaymentId!: string;

  @IsString()
  @MaxLength(200)
  razorpaySignature!: string;
}

export class CreateInvoiceDto {
  @IsUUID()
  contractId!: string;

  @IsOptional()
  @IsIn(['ANNUAL_SERVICE', 'CONTRACT', 'ADDITIONAL_SERVICE', 'RENEWAL'])
  kind?: InvoiceKind;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  invoiceDate?: string;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  servicePeriodStart?: string;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  servicePeriodEnd?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountPaise?: number;

  @IsOptional()
  @IsBoolean()
  gstEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  taxRateBps?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LineItemDto)
  items?: LineItemDto[];
}

export class CreateCreditNoteDto {
  @IsUUID()
  contractId!: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string | null;

  @IsInt()
  @Min(1)
  amountPaise!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  taxAmountPaise?: number;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

export class LicenseActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE)
  validUntil?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  doctorLimit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  branchLimit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  staffLimit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  storageLimitMb?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  messageAllowance?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  appointmentLimit?: number | null;
}

export class SubmitRenewalRequestDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  requestedDurationM?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsOptional()
  @IsUUID()
  documentId?: string | null;
}

export class ReviewRenewalDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;
}

export class UploadContractDocDto {
  @IsOptional()
  @IsUUID()
  contractId?: string;

  @IsIn(['SIGNED_CONTRACT', 'PAYMENT_PROOF', 'RENEWAL_DOC', 'OTHER'])
  kind!: ContractDocKind;
}
