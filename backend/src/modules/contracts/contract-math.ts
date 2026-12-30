import type {
  ContractStatus,
  LicenseStatus,
  PaymentStatus,
  QuotationStatus,
} from '../../generated/prisma/enums.js';

export const CONTRACT_TRANSITIONS: Record<ContractStatus, readonly ContractStatus[]> = {
  DRAFT: ['PENDING_APPROVAL', 'APPROVED', 'TERMINATED'],
  PENDING_APPROVAL: ['APPROVED', 'DRAFT', 'TERMINATED'],
  APPROVED: ['ACTIVE', 'TERMINATED'],
  ACTIVE: ['EXPIRING_SOON', 'EXPIRED', 'SUSPENDED', 'RENEWAL_PENDING', 'RENEWED', 'TERMINATED'],
  EXPIRING_SOON: ['EXPIRED', 'SUSPENDED', 'RENEWAL_PENDING', 'RENEWED', 'TERMINATED'],
  EXPIRED: ['RENEWAL_PENDING', 'RENEWED', 'SUSPENDED', 'TERMINATED'],
  SUSPENDED: ['ACTIVE', 'TERMINATED'],
  TERMINATED: [],
  RENEWAL_PENDING: ['RENEWED', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'TERMINATED'],
  RENEWED: [],
};

export const QUOTATION_TRANSITIONS: Record<QuotationStatus, readonly QuotationStatus[]> = {
  DRAFT: ['SENT', 'REJECTED', 'EXPIRED'],
  SENT: ['ACCEPTED', 'REJECTED', 'EXPIRED'],
  ACCEPTED: ['CONVERTED_TO_CONTRACT', 'REJECTED', 'EXPIRED'],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED_TO_CONTRACT: [],
};

export const LICENSE_TRANSITIONS: Record<LicenseStatus, readonly LicenseStatus[]> = {
  CREATED: ['PENDING_ACTIVATION', 'ACTIVE', 'REVOKED'],
  PENDING_ACTIVATION: ['ACTIVE', 'REVOKED'],
  ACTIVE: ['EXPIRING_SOON', 'EXPIRED', 'SUSPENDED', 'REVOKED'],
  EXPIRING_SOON: ['ACTIVE', 'EXPIRED', 'SUSPENDED', 'REVOKED'],
  EXPIRED: ['ACTIVE', 'SUSPENDED', 'REVOKED'],
  SUSPENDED: ['ACTIVE', 'REVOKED'],
  REVOKED: [],
};

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  SUBMITTED: ['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED'],
  PENDING_VERIFICATION: ['VERIFIED', 'REJECTED'],
  VERIFIED: ['PARTIALLY_REFUNDED', 'REFUNDED'],
  REJECTED: [],
  PARTIALLY_REFUNDED: ['PARTIALLY_REFUNDED', 'REFUNDED'],
  REFUNDED: [],
};

export interface MonetaryLine {
  quantity: number;
  unitPricePaise: bigint;
}

export interface GstBreakdown {
  taxablePaise: bigint;
  rateBps: number;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  taxAmountPaise: bigint;
  finalPayablePaise: bigint;
}

/** Exact integer paise arithmetic — zero floating point anywhere. */
export function sumLineItemsPaise(items: MonetaryLine[]): bigint {
  let total = 0n;
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new Error('Line item quantity must be a positive integer.');
    }
    if (item.unitPricePaise < 0n) {
      throw new Error('Line item unit price cannot be negative.');
    }
    total += BigInt(item.quantity) * item.unitPricePaise;
  }
  return total;
}

export function calculateGstPaise(params: {
  subtotalPaise: bigint;
  discountPaise: bigint;
  gstEnabled: boolean;
  rateBps: number;
  sellerStateCode: string;
  placeOfSupplyStateCode: string;
}): GstBreakdown {
  if (params.discountPaise < 0n || params.discountPaise > params.subtotalPaise) {
    throw new Error('Discount must be between 0 and subtotal.');
  }
  const taxablePaise = params.subtotalPaise - params.discountPaise;
  if (!params.gstEnabled || params.rateBps <= 0 || taxablePaise === 0n) {
    return {
      taxablePaise,
      rateBps: 0,
      cgstPaise: 0n,
      sgstPaise: 0n,
      igstPaise: 0n,
      taxAmountPaise: 0n,
      finalPayablePaise: taxablePaise,
    };
  }
  // Round half-up using exact integer arithmetic: floor((taxable * bps + 5000) / 10000)
  const taxAmountPaise = (taxablePaise * BigInt(params.rateBps) + 5000n) / 10_000n;
  const intraState = params.sellerStateCode.trim() === params.placeOfSupplyStateCode.trim();
  if (intraState) {
    const cgstPaise = taxAmountPaise / 2n;
    const sgstPaise = taxAmountPaise - cgstPaise;
    return {
      taxablePaise,
      rateBps: params.rateBps,
      cgstPaise,
      sgstPaise,
      igstPaise: 0n,
      taxAmountPaise,
      finalPayablePaise: taxablePaise + taxAmountPaise,
    };
  }
  return {
    taxablePaise,
    rateBps: params.rateBps,
    cgstPaise: 0n,
    sgstPaise: 0n,
    igstPaise: taxAmountPaise,
    taxAmountPaise,
    finalPayablePaise: taxablePaise + taxAmountPaise,
  };
}

export interface BalanceSummary {
  finalPayablePaise: bigint;
  creditNotesPaise: bigint;
  netPayablePaise: bigint;
  verifiedPaidPaise: bigint;
  refundedPaise: bigint;
  netCollectedPaise: bigint;
  outstandingPaise: bigint;
  overpaymentPaise: bigint;
  paymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | 'OVERPAID';
}

export function calculateContractBalance(params: {
  finalPayablePaise: bigint;
  verifiedPaidPaise: bigint;
  refundedPaise: bigint;
  creditNotesPaise: bigint;
}): BalanceSummary {
  const netPayablePaise = params.finalPayablePaise > params.creditNotesPaise
    ? params.finalPayablePaise - params.creditNotesPaise
    : 0n;
  const netCollectedPaise = params.verifiedPaidPaise > params.refundedPaise
    ? params.verifiedPaidPaise - params.refundedPaise
    : 0n;
  const outstandingPaise = netPayablePaise > netCollectedPaise
    ? netPayablePaise - netCollectedPaise
    : 0n;
  const overpaymentPaise = netCollectedPaise > netPayablePaise
    ? netCollectedPaise - netPayablePaise
    : 0n;
  const paymentStatus: BalanceSummary['paymentStatus'] = overpaymentPaise > 0n
    ? 'OVERPAID'
    : outstandingPaise === 0n
      ? 'PAID'
      : netCollectedPaise > 0n
        ? 'PARTIALLY_PAID'
        : 'UNPAID';
  return {
    finalPayablePaise: params.finalPayablePaise,
    creditNotesPaise: params.creditNotesPaise,
    netPayablePaise,
    verifiedPaidPaise: params.verifiedPaidPaise,
    refundedPaise: params.refundedPaise,
    netCollectedPaise,
    outstandingPaise,
    overpaymentPaise,
    paymentStatus,
  };
}

/**
 * Date-only calendar arithmetic avoiding timezone/DST ambiguity.
 * e.g. start='2027-01-01', durationMonths=12 => end='2027-12-31'.
 */
export function computeEndDateIso(startDateIso: string, durationMonths: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDateIso);
  if (!m) throw new Error('startDate must be YYYY-MM-DD.');
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const target = new Date(Date.UTC(y, mo + durationMonths, d));
  // Inclusive end date: subtract 1 calendar day.
  target.setUTCDate(target.getUTCDate() - 1);
  return target.toISOString().slice(0, 10);
}

export function formatDocNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
}

export function paiseToJson(value: bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('Monetary value exceeds safe JS integer range.');
  }
  return Number(value);
}

export function formatInrFromPaise(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const rupees = abs / 100n;
  const frac = abs % 100n;
  const formatted = new Intl.NumberFormat('en-IN').format(rupees);
  return `${neg ? '-' : ''}₹${formatted}${frac > 0n ? `.${String(frac).padStart(2, '0')}` : ''}`;
}
